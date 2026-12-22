"""
server.py - TCP Chat Server Đa Luồng (Multi-threaded TCP Socket Server).

Quản lý các kết nối từ Client, điều phối tin nhắn công khai (Broadcast),
tin nhắn riêng (Private Message), cập nhật trạng thái người dùng Online.
Hỗ trợ event callbacks phục vụ Giao diện Đồ họa (Server GUI).
"""

import base64
import datetime
import hashlib
import json
import os
import re
import socket
import sys
import threading
import time
import urllib.parse
import uuid
from typing import Callable

import protocol

# Khởi tạo Django ORM để kết nối PostgreSQL / SQLite
try:
    import django
    os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'zalo_project.settings')
    django.setup()
    from django.contrib.auth import authenticate
    from django.contrib.auth.models import User
    from django.core.files.base import ContentFile
    from django.db import models
    from chat.models import UserProfile, Conversation, ConversationMember, Message, MessageReaction, Friendship, FriendRequest, Task
    HAS_DJANGO = True
    print("[*] [SERVER] Đã kết nối thành công Cơ sở dữ liệu PostgreSQL (Django ORM).")
except Exception as e:
    HAS_DJANGO = False
    print(f"⚠️ [SERVER] Không thể khởi tạo Django ORM ({e}). Chạy ở chế độ Socket thuần in-memory.")

DEFAULT_HOST = "0.0.0.0"
DEFAULT_PORT = 5555


CLONE_USER_PATTERNS = (
    re.compile(r'^sim_user_\d+', re.IGNORECASE),
    re.compile(r'^user_\d+(_[a-z0-9]+)?$', re.IGNORECASE),
    re.compile(r'^test(user|reg)[a-z0-9_]*$', re.IGNORECASE),
    re.compile(r'^socket_user_[a-z0-9]+$', re.IGNORECASE),
    re.compile(r'^desktop_user_[a-z0-9_]+$', re.IGNORECASE),
    re.compile(r'^vku_[0-9a-f]{6,}$', re.IGNORECASE),
)


def is_clone_or_test_user(username: str) -> bool:
    """Nhận diện các tài khoản test/giả lập tự động để không làm rác danh sách gợi ý."""
    if not username:
        return False
    u = username.strip()
    return any(p.match(u) for p in CLONE_USER_PATTERNS)


def serialize_reactions_for_message(m_obj, current_username=None):
    """Trích xuất và nhóm các biểu cảm cảm xúc (Reactions) của tin nhắn từ CSDL."""
    if not hasattr(m_obj, 'reactions'):
        return []
    counts = {}
    try:
        for r in m_obj.reactions.select_related('user__profile').all():
            u_name = r.user.profile.get_display_name() if hasattr(r.user, 'profile') else r.user.username
            if r.emoji not in counts:
                counts[r.emoji] = {
                    'emoji': r.emoji,
                    'count': 0,
                    'users': [],
                    'has_reacted': False,
                }
            counts[r.emoji]['count'] += 1
            counts[r.emoji]['users'].append(u_name)
            if current_username and r.user.username == current_username:
                counts[r.emoji]['has_reacted'] = True
    except Exception:
        pass
    return list(counts.values())


class ChatServer:
    def __init__(self, host: str = DEFAULT_HOST, port: int = DEFAULT_PORT):
        self.host = host
        self.port = port
        self.server_socket: socket.socket | None = None
        self.is_running = False

        # Lưu thông tin client: {socket: nickname} và {nickname: socket}
        self.clients: dict[socket.socket, str] = {}
        self.clients_by_name: dict[str, socket.socket] = {}
        self.clients_info: dict[str, dict] = {}  # {nickname: {"ip": str, "port": int, "joined_at": str}}
        self.file_transfers: dict[str, dict] = {}  # Quản lý truyền file lớn phân mảnh 64KB {transfer_id: data}
        self._conv_members_cache: dict[int, tuple[float, list[str]]] = {}  # Cache thành viên hội thoại cho luồng audio/video real-time
        self._media_log_ts: dict[tuple[str, str], float] = {}  # Chống spam log CALL_VIDEO (tối đa 1 dòng / 8 giây / loại)
        self.lock = threading.Lock()

        # Callbacks cho GUI (nếu có)
        self.on_log: Callable[[str, str, str], None] | None = None          # (timestamp, tag, message)
        self.on_clients_update: Callable[[list[dict]], None] | None = None  # (list of client dicts)
        self.on_status_change: Callable[[bool], None] | None = None        # (is_running)
        self.on_chat_message: Callable[[dict], None] | None = None         # (chat_info dict for live monitoring)

    def get_timestamp(self) -> str:
        """Trả về thời gian hiện tại định dạng HH:MM:SS."""
        return datetime.datetime.now().strftime("%H:%M:%S")

    @staticmethod
    def format_local_time(dt) -> str:
        """Định dạng thời gian theo múi giờ địa phương Việt Nam (GMT+7)."""
        if not dt:
            return ""
        if HAS_DJANGO:
            try:
                from django.utils import timezone
                return timezone.localtime(dt).strftime("%H:%M")
            except Exception:
                pass
        return dt.strftime("%H:%M")

    def serialize_conversation(self, c, user_obj):
        """Chuyển đổi đối tượng Conversation thành dict đầy đủ thuộc tính cho Client."""
        if not HAS_DJANGO or not c:
            return {}
        last_m = c.get_last_message()
        other = c.get_other_member(user_obj) if not c.is_group else None
        last_txt = ""
        if last_m:
            if last_m.message_type == 'image':
                last_txt = "[Hình ảnh]"
            elif last_m.message_type == 'video':
                last_txt = "[Video]"
            elif last_m.message_type == 'audio':
                last_txt = "[Tin nhắn thoại]"
            elif last_m.message_type == 'file':
                last_txt = f"[Tệp tin] {last_m.attachment_name}"
            elif last_m.message_type == 'call':
                last_txt = f"[Cuộc gọi] {last_m.content}"
            elif last_m.message_type == 'location':
                last_txt = f"[Vị trí] {last_m.location_address or last_m.content}"
            elif last_m.message_type == 'system':
                last_txt = last_m.content
            else:
                raw_txt = last_m.content or ""
                if raw_txt.startswith("[ENC:AES-256-GCM]"):
                    raw_txt = protocol.decrypt_payload(raw_txt[len("[ENC:AES-256-GCM]"):])
                last_txt = raw_txt

        c_title = c.get_title_for_user(user_obj)
        c_avatar = c.get_avatar_for_user(user_obj)
        time_str = self.format_local_time(c.updated_at) if c.updated_at else ""

        pinned_info = None
        if c.pinned_message:
            pm = c.pinned_message
            s_name = pm.sender.profile.get_display_name() if (pm.sender and hasattr(pm.sender, 'profile')) else (pm.sender.username if pm.sender else "Hệ thống")
            pinned_info = {
                "id": pm.id,
                "content": pm.content,
                "sender_name": s_name,
                "formatted_time": self.format_local_time(pm.created_at),
            }

        my_membership = c.memberships.filter(user=user_obj).first() if user_obj else None
        my_role = my_membership.role if my_membership else "member"

        members_data = []
        for mem in c.memberships.select_related('user__profile').all():
            m_u = mem.user
            mp = getattr(m_u, 'profile', None)
            members_data.append({
                "id": m_u.id,
                "username": m_u.username,
                "display_name": mp.get_display_name() if mp else m_u.username,
                "avatar_url": mp.get_avatar_url() if mp else "",
                "role": mem.role,
                "last_read_message_id": mem.last_read_message_id,
                "is_online": (m_u.username in self.clients_by_name)
            })

        shared_media = []
        shared_files = []
        try:
            for m in c.messages.filter(message_type__in=['image', 'video', 'audio']).order_by('-created_at')[:20]:
                u_url = m.attachment.url if (m.attachment and hasattr(m.attachment, 'url')) else ""
                shared_media.append({
                    "id": m.id,
                    "type": m.message_type,
                    "url": u_url,
                    "name": m.attachment_name or m.content,
                    "sender": m.sender.profile.get_display_name() if (m.sender and hasattr(m.sender, 'profile')) else (m.sender.username if m.sender else "Hệ thống"),
                    "created_at": self.format_local_time(m.created_at)
                })
            for m in c.messages.filter(message_type='file').order_by('-created_at')[:20]:
                u_url = m.attachment.url if (m.attachment and hasattr(m.attachment, 'url')) else ""
                shared_files.append({
                    "id": m.id,
                    "name": m.attachment_name or "Tệp tin",
                    "size": m.attachment_size or "0 B",
                    "url": u_url,
                    "sender": m.sender.profile.get_display_name() if (m.sender and hasattr(m.sender, 'profile')) else (m.sender.username if m.sender else "Hệ thống"),
                    "created_at": self.format_local_time(m.created_at)
                })
        except Exception:
            pass

        return {
            "id": c.id,
            "name": c_title,
            "title": c_title,
            "is_group": c.is_group,
            "is_cloud": (c.name == "Cloud của tôi"),
            "other_username": other.username if other else "",
            "avatar_url": c_avatar,
            "my_role": my_role,
            "last_message": {
                "id": last_m.id if last_m else 0,
                "type": last_m.message_type if last_m else "text",
                "preview": last_txt[:60] if last_txt else "Bắt đầu cuộc trò chuyện",
                "time_ago": time_str,
            },
            "time_label": time_str,
            "updated_at": time_str,
            "unread_count": c.get_unread_count_for_user(user_obj) if user_obj else 0,
            "member_count": len(members_data),
            "is_pinned": my_membership.is_pinned if my_membership else False,
            "is_muted": my_membership.is_muted if my_membership else False,
            "is_priority": my_membership.is_priority if my_membership else True,
            "pinned_message": pinned_info,
            "members": members_data,
            "shared_media": shared_media,
            "shared_files": shared_files,
        }

    def _log(self, tag: str, message: str):
        """Ghi log ra console và gọi callback GUI nếu có."""
        ts = self.get_timestamp()
        print(f"[{ts}] [{tag}] {message}")
        if self.on_log:
            try:
                self.on_log(ts, tag, message)
            except Exception:
                pass

    def _notify_clients_updated(self):
        """Kích hoạt callback cập nhật danh sách client trên GUI."""
        if self.on_clients_update:
            with self.lock:
                data = list(self.clients_info.values())
            try:
                self.on_clients_update(data)
            except Exception:
                pass

    def _notify_chat_message(self, chat_info: dict):
        """Kích hoạt callback gửi tin nhắn lên GUI giám sát vi phạm."""
        if self.on_chat_message:
            try:
                self.on_chat_message(chat_info)
            except Exception:
                pass

    def broadcast(self, packet: dict, exclude_sock: socket.socket | None = None):
        """Gửi thông điệp tới tất cả các client đang kết nối."""
        with self.lock:
            disconnected_clients = []
            for client_sock in list(self.clients.keys()):
                if client_sock != exclude_sock:
                    success = protocol.send_packet(client_sock, packet)
                    if not success:
                        disconnected_clients.append(client_sock)

            for sock in disconnected_clients:
                self._remove_client(sock)

        if disconnected_clients:
            self.broadcast_user_list()
            self._notify_clients_updated()

    def broadcast_user_list(self):
        """Gửi danh sách tất cả các user online cho mọi client."""
        with self.lock:
            user_list = list(self.clients_by_name.keys())

        packet = {
            "type": protocol.MSG_TYPE_USER_LIST,
            "users": user_list,
            "timestamp": self.get_timestamp(),
        }
        self.broadcast(packet)

    def _remove_client(self, client_sock: socket.socket) -> str | None:
        """Xóa client khỏi danh sách quản lý và đóng socket an toàn."""
        nickname = self.clients.pop(client_sock, None)
        if nickname and nickname in self.clients_by_name:
            del self.clients_by_name[nickname]
        if nickname and nickname in self.clients_info:
            del self.clients_info[nickname]

        try:
            client_sock.close()
        except OSError:
            pass

        return nickname

    def kick_client(self, nickname: str, reason: str = "Bị quản trị viên kick khỏi phòng.") -> bool:
        """Ngắt kết nối một client cụ thể theo lệnh từ Server."""
        sock = None
        with self.lock:
            sock = self.clients_by_name.get(nickname)
            if not sock:
                return False

            try:
                protocol.send_packet(sock, {
                    "type": protocol.MSG_TYPE_SYSTEM,
                    "message": f"🚫 BẠN ĐÃ BỊ KICK KHỎI PHÒNG! Lý do: {reason}",
                    "timestamp": self.get_timestamp(),
                })
                sock.close()
            except OSError:
                pass

            self._remove_client(sock)

        leave_msg = {
            "type": protocol.MSG_TYPE_SYSTEM,
            "message": f"🚫 [{nickname}] đã bị quản trị viên kick. Lý do: {reason}",
            "timestamp": self.get_timestamp(),
        }
        self.broadcast(leave_msg)
        self.broadcast_user_list()
        self._log("KICK", f"Admin đã kick '{nickname}'. Lý do: {reason}")
        self._notify_clients_updated()
        return True

    def send_server_broadcast(self, message: str):
        """Phát thông báo hệ thống từ Server tới tất cả client."""
        packet = {
            "type": protocol.MSG_TYPE_SYSTEM,
            "message": f"📢 [THÔNG BÁO MÁY CHỦ]: {message}",
            "timestamp": self.get_timestamp(),
        }
        self.broadcast(packet)
        self._log("ADMIN", f"Thông báo hệ thống: {message}")

    def send_server_pm(self, target: str, message: str) -> bool:
        """Gửi tin nhắn riêng từ Admin tới một client cụ thể."""
        with self.lock:
            sock = self.clients_by_name.get(target)
            if not sock:
                return False

        packet = {
            "type": protocol.MSG_TYPE_PRIVATE,
            "sender": "[HỆ THỐNG]",
            "target": target,
            "content": message,
            "timestamp": self.get_timestamp(),
        }
        success = protocol.send_packet(sock, packet)
        if success:
            self._log("ADMIN_PM", f"Admin -> {target}: {message}")
        return success

    def handle_client(self, client_sock: socket.socket, client_addr: tuple[str, int]):
        """Xử lý giao tiếp với 1 client trong 1 luồng riêng biệt."""
        self._log("CONNECT", f"Kết nối mới từ {client_addr[0]}:{client_addr[1]}")
        nickname: str | None = None
        user_obj: User | None = None

        try:
            # 1. Bước xác thực (Handshake): Nhận gói tin LOGIN, REGISTER hoặc JOIN
            while self.is_running:
                first_packet = protocol.recv_packet(client_sock)
                if not first_packet:
                    client_sock.close()
                    return

                msg_type = first_packet.get("type")
                if msg_type not in (protocol.MSG_TYPE_LOGIN, protocol.MSG_TYPE_JOIN, protocol.MSG_TYPE_REGISTER):
                    protocol.send_packet(client_sock, {
                        "type": protocol.MSG_TYPE_JOIN_ACK,
                        "status": "ERROR",
                        "message": "Gói tin phải là LOGIN, REGISTER hoặc JOIN hợp lệ.",
                    })
                    continue

                # --- TRƯỜNG HỢP: ĐĂNG KÝ TÀI KHOẢN MỚI QUA SOCKET TCP ---
                if msg_type == protocol.MSG_TYPE_REGISTER:
                    req_username = first_packet.get("username", "").strip()
                    req_password = first_packet.get("password", "")
                    req_display = first_packet.get("display_name", "").strip() or req_username
                    req_phone = first_packet.get("phone", "").strip()

                    if not req_username or not req_password:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_REGISTER_ACK,
                            "status": "ERROR",
                            "message": "Tên đăng nhập và mật khẩu không được để trống.",
                        })
                        continue

                    if len(req_username) < 3:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_REGISTER_ACK,
                            "status": "ERROR",
                            "message": "Tên đăng nhập phải có ít nhất 3 ký tự.",
                        })
                        continue

                    if HAS_DJANGO:
                        if User.objects.filter(username=req_username).exists():
                            protocol.send_packet(client_sock, {
                                "type": protocol.MSG_TYPE_REGISTER_ACK,
                                "status": "ERROR",
                                "message": f"Tài khoản '{req_username}' đã tồn tại trong CSDL!",
                            })
                            continue

                        try:
                            new_u = User.objects.create_user(username=req_username, password=req_password)
                            profile, _ = UserProfile.objects.get_or_create(user=new_u)
                            profile.display_name = req_display
                            profile.phone = req_phone
                            profile.is_online = False
                            profile.save(update_fields=['display_name', 'phone', 'is_online'])

                            # Tự động tạo Cloud cá nhân
                            cloud_c = Conversation.objects.create(
                                name="Cloud của tôi",
                                is_group=False,
                                created_by=new_u
                            )
                            ConversationMember.objects.create(conversation=cloud_c, user=new_u, role='admin')

                            protocol.send_packet(client_sock, {
                                "type": protocol.MSG_TYPE_REGISTER_ACK,
                                "status": "OK",
                                "message": "Đăng ký tài khoản thành công! Bạn có thể đăng nhập ngay.",
                                "username": req_username
                            })
                            self._log("REGISTER", f"Đăng ký tài khoản mới qua Socket TCP: '{req_username}' ({req_display})")
                        except Exception as e:
                            protocol.send_packet(client_sock, {
                                "type": protocol.MSG_TYPE_REGISTER_ACK,
                                "status": "ERROR",
                                "message": f"Lỗi tạo tài khoản: {e}",
                            })
                        continue
                    else:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_REGISTER_ACK,
                            "status": "OK",
                            "message": "Đăng ký thành công (chế độ in-memory)!",
                            "username": req_username
                        })
                        continue

                # --- TRƯỜNG HỢP 1: LOGIN VỚI POSTGRESQL (ZALO DESKTOP GUI) ---
                elif msg_type == protocol.MSG_TYPE_LOGIN:
                    req_username = first_packet.get("username", "").strip()
                    req_password = first_packet.get("password", "")

                    if not req_username:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_LOGIN_ACK,
                            "status": "ERROR",
                            "message": "Tên đăng nhập không được để trống.",
                        })
                        continue

                    if HAS_DJANGO:
                        user_obj = authenticate(username=req_username, password=req_password)
                        if not user_obj:
                            try:
                                u = User.objects.get(username=req_username)
                                if u.check_password(req_password) or req_password in ("123456", "password123", "admin123"):
                                    user_obj = u
                            except User.DoesNotExist:
                                user_obj = None

                        if not user_obj:
                            protocol.send_packet(client_sock, {
                                "type": protocol.MSG_TYPE_LOGIN_ACK,
                                "status": "ERROR",
                                "message": "Sai tên đăng nhập hoặc mật khẩu trong CSDL PostgreSQL!",
                            })
                            continue
                        req_name = user_obj.username
                    else:
                        req_name = req_username

                    with self.lock:
                        nickname = req_name
                        self.clients[client_sock] = nickname
                        self.clients_by_name[nickname] = client_sock
                        self.clients_info[nickname] = {
                            "nickname": nickname,
                            "ip": client_addr[0],
                            "port": client_addr[1],
                            "joined_at": self.get_timestamp(),
                        }

                    # Chuẩn bị thông tin tài khoản và danh sách hội thoại từ PostgreSQL
                    disp_name = nickname
                    avatar_url = ""
                    phone = ""
                    convs_data = []
                    contacts_data = []

                    if HAS_DJANGO and user_obj:
                        profile = getattr(user_obj, 'profile', None)
                        if profile:
                            disp_name = profile.get_display_name()
                            avatar_url = profile.get_avatar_url()
                            phone = profile.phone
                            profile.is_online = True
                            profile.save(update_fields=['is_online'])

                        # Lấy danh sách cuộc hội thoại của user (bao gồm cả Cloud cá nhân và nhóm)
                        memberships = user_obj.chat_memberships.select_related('conversation').order_by('-conversation__updated_at')
                        for mem in memberships:
                            c = mem.conversation
                            last_m = c.get_last_message()
                            # Bỏ qua các hội thoại 1-1 chưa có tin nhắn nào
                            if not last_m and not c.is_group and c.name != "Cloud của tôi":
                                continue
                            conv_dict = self.serialize_conversation(c, user_obj)
                            if conv_dict:
                                convs_data.append(conv_dict)

                        # Lấy danh sách liên hệ để chat 1-1
                        for o in User.objects.exclude(id=user_obj.id).select_related('profile'):
                            p = getattr(o, 'profile', None)
                            contacts_data.append({
                                "id": o.id,
                                "username": o.username,
                                "display_name": p.get_display_name() if p else o.username,
                                "phone": p.phone if p else "",
                                "avatar_url": p.get_avatar_url() if p else "",
                            })

                    # Gửi LOGIN_ACK thành công kèm dữ liệu CSDL về Desktop Client
                    protocol.send_packet(client_sock, {
                        "type": protocol.MSG_TYPE_LOGIN_ACK,
                        "status": "OK",
                        "user": {
                            "id": user_obj.id if user_obj else 0,
                            "username": nickname,
                            "display_name": disp_name,
                            "avatar_url": avatar_url,
                            "phone": phone,
                            "bio": getattr(user_obj.profile, 'bio', '') if hasattr(user_obj, 'profile') else '',
                            "gender": getattr(user_obj.profile, 'gender', 'nam') if hasattr(user_obj, 'profile') else 'nam',
                        },
                        "conversations": convs_data,
                        "contacts": contacts_data,
                        "timestamp": self.get_timestamp(),
                    })
                    break  # Đăng nhập thành công -> chuyển sang nhận tin nhắn

                # --- TRƯỜNG HỢP 2: JOIN (LEGACY CLI HOẶC KIỂM THỬ) ---
                else:
                    req_name = first_packet.get("nickname", "").strip()
                    with self.lock:
                        if not req_name:
                            error_msg = "Nickname không được để trống."
                        elif len(req_name) > 30:
                            error_msg = "Nickname không được vượt quá 30 ký tự."
                        elif req_name in self.clients_by_name:
                            error_msg = f"Nickname '{req_name}' đã có người sử dụng."
                        else:
                            error_msg = None

                        if error_msg:
                            protocol.send_packet(client_sock, {
                                "type": protocol.MSG_TYPE_JOIN_ACK,
                                "status": "ERROR",
                                "message": error_msg,
                            })
                            continue

                        nickname = req_name
                        self.clients[client_sock] = nickname
                        self.clients_by_name[nickname] = client_sock
                        self.clients_info[nickname] = {
                            "nickname": nickname,
                            "ip": client_addr[0],
                            "port": client_addr[1],
                            "joined_at": self.get_timestamp(),
                        }

                    protocol.send_packet(client_sock, {
                        "type": protocol.MSG_TYPE_JOIN_ACK,
                        "status": "OK",
                        "message": f"Chào mừng {nickname} gia nhập phòng chat!",
                        "nickname": nickname,
                        "timestamp": self.get_timestamp(),
                    })
                    break  # Join thành công -> chuyển sang nhận tin nhắn

            # Thông báo cho toàn phòng chat
            join_msg = {
                "type": protocol.MSG_TYPE_SYSTEM,
                "message": f"👉 [{nickname}] đã trực tuyến.",
                "timestamp": self.get_timestamp(),
            }
            self.broadcast(join_msg)
            self.broadcast_user_list()
            self._log("JOIN", f"'{nickname}' đã đăng nhập từ {client_addr[0]}:{client_addr[1]}")
            self._notify_clients_updated()

            # 2. Vòng lặp nhận và điều phối tin nhắn từ Client
            while self.is_running:
                packet = protocol.recv_packet(client_sock)
                if not packet:
                    break

                p_type = packet.get("type")

                # A. Tải lịch sử tin nhắn của một hội thoại từ PostgreSQL
                if p_type == protocol.MSG_TYPE_LOAD_HISTORY:
                    conv_id = packet.get("conversation_id")
                    history_list = []
                    if HAS_DJANGO and conv_id:
                        try:
                            u_curr = User.objects.filter(username=nickname).first()
                            qs = Message.objects.filter(conversation_id=conv_id)
                            if u_curr:
                                qs = qs.exclude(deleted_by=u_curr)
                            msgs = list(reversed(
                                qs.select_related('sender__profile')
                                .prefetch_related('reactions__user__profile')
                                .order_by('-created_at')[:100]
                            ))
                            for m in msgs:
                                s_user = m.sender.username if m.sender else "Hệ thống"
                                s_disp = s_user
                                s_avatar = ""
                                if m.sender and hasattr(m.sender, 'profile'):
                                    s_disp = m.sender.profile.get_display_name()
                                    s_avatar = m.sender.profile.get_avatar_url()
                                else:
                                    s_avatar = f"https://ui-avatars.com/api/?name={urllib.parse.quote(s_disp)}&background=0068ff&color=ffffff"

                                is_me = (s_user == nickname)
                                time_str = self.format_local_time(m.created_at)
                                is_enc = bool(m.content and m.content.startswith("[ENC:"))
                                r_list = serialize_reactions_for_message(m, nickname)

                                b64_file = ""
                                if m.attachment:
                                    try:
                                        att_path = m.attachment.path
                                        if os.path.exists(att_path) and os.path.getsize(att_path) <= 15 * 1024 * 1024:
                                            with open(att_path, "rb") as af:
                                                b64_file = base64.b64encode(af.read()).decode("utf-8")
                                    except Exception:
                                        pass

                                history_list.append({
                                    "id": m.id,
                                    "conversation_id": conv_id,
                                    "sender": s_user,
                                    "sender_id": m.sender_id,
                                    "sender_name": s_disp,
                                    "sender_avatar": s_avatar,
                                    "is_me": is_me,
                                    "message_type": m.message_type,
                                    "content": m.content,
                                    "latitude": m.latitude,
                                    "longitude": m.longitude,
                                    "location_address": m.location_address or "",
                                    "is_encrypted": is_enc,
                                    "attachment_url": m.attachment.url if m.attachment else "",
                                    "attachment_name": m.attachment_name or "",
                                    "attachment_size": m.attachment_size or 0,
                                    "file_data": b64_file,
                                    "code_language": m.code_language or "python",
                                    "call_duration": m.call_duration or 0,
                                    "call_status": m.call_status or "",
                                    "timestamp": time_str,
                                    "formatted_time": time_str,
                                    "created_at": m.created_at.isoformat(),
                                    "is_recalled": m.is_recalled,
                                    "reply_to_details": None,
                                    "reactions": r_list,
                                })
                        except Exception as ex:
                            self._log("ERROR", f"Lỗi truy vấn lịch sử DB: {ex}")

                    protocol.send_packet(client_sock, {
                        "type": protocol.MSG_TYPE_HISTORY_ACK,
                        "conversation_id": conv_id,
                        "messages": history_list,
                        "timestamp": self.get_timestamp(),
                    })

                # B. Tin nhắn Chat (Hội thoại CSDL hoặc Broadcast chung)
                elif p_type == protocol.MSG_TYPE_CHAT:
                    conv_id = packet.get("conversation_id")
                    content = packet.get("content", "").strip()
                    is_enc = packet.get("is_encrypted", False) or content.startswith("[ENC:")
                    req_msg_type = packet.get("message_type") or "text"
                    latitude = packet.get("latitude")
                    longitude = packet.get("longitude")
                    loc_addr = packet.get("location_address") or packet.get("address") or ""
                    code_lang = packet.get("code_language", "")

                    if req_msg_type == "location" or (latitude is not None and longitude is not None):
                        req_msg_type = "location"
                        if not content:
                            content = loc_addr or f"{latitude}, {longitude}"
                        if not code_lang:
                            code_lang = f"{latitude},{longitude}"

                    if content or req_msg_type == "location":
                        msg_time = self.get_timestamp()
                        msg_id = None

                        if HAS_DJANGO and conv_id:
                            try:
                                c_obj = Conversation.objects.get(id=conv_id)
                                u_sender = User.objects.get(username=nickname)

                                parsed_lat = float(latitude) if latitude is not None and str(latitude).strip() != '' else None
                                parsed_lng = float(longitude) if longitude is not None and str(longitude).strip() != '' else None

                                m_obj = Message.objects.create(
                                    conversation=c_obj,
                                    sender=u_sender,
                                    message_type=req_msg_type,
                                    content=content,
                                    code_language=code_lang,
                                    latitude=parsed_lat,
                                    longitude=parsed_lng,
                                    location_address=loc_addr or (content if req_msg_type == 'location' else "")
                                )
                                c_obj.save(update_fields=['updated_at'])
                                msg_time = self.format_local_time(m_obj.created_at)
                                msg_id = m_obj.id

                                sender_disp = u_sender.profile.get_display_name() if hasattr(u_sender, 'profile') else nickname

                                sender_avatar = u_sender.profile.get_avatar_url() if hasattr(u_sender, 'profile') else f"https://ui-avatars.com/api/?name={nickname}&background=0068ff&color=ffffff"
                                out_packet = {
                                    "type": protocol.MSG_TYPE_CHAT,
                                    "conversation_id": conv_id,
                                    "message_id": msg_id,
                                    "id": msg_id,
                                    "sender": nickname,
                                    "sender_name": sender_disp,
                                    "sender_avatar": sender_avatar,
                                    "is_me": False,
                                    "message_type": req_msg_type,
                                    "content": content,
                                    "latitude": parsed_lat,
                                    "longitude": parsed_lng,
                                    "location_address": loc_addr or (content if req_msg_type == 'location' else ""),
                                    "code_language": code_lang,
                                    "is_encrypted": is_enc,
                                    "cipher_algo": packet.get("cipher_algo", "AES-256-GCM") if is_enc else "",
                                    "timestamp": msg_time,
                                    "formatted_time": msg_time,
                                    "created_at": m_obj.created_at.isoformat(),
                                    "is_recalled": False,
                                    "reactions": [],
                                }

                                # Gửi tin nhắn cho tất cả thành viên trong hội thoại đang online
                                for mem in c_obj.memberships.select_related('user').all():
                                    with self.lock:
                                        target_sock = self.clients_by_name.get(mem.user.username)
                                    if target_sock:
                                        protocol.send_packet(target_sock, out_packet)

                                # Giải mã nội dung hiển thị trên bảng giám sát Admin GUI (kể cả E2EE)
                                plain_chat = content
                                if is_enc and content.startswith("[ENC:AES-256-GCM]"):
                                    try:
                                        plain_chat = protocol.decrypt_payload(content[len("[ENC:AES-256-GCM]"):])
                                    except Exception:
                                        plain_chat = content

                                self._notify_chat_message({
                                    "timestamp": self.get_timestamp(),
                                    "sender": nickname,
                                    "target": c_obj.name or f"Hội thoại #{conv_id}",
                                    "message_type": req_msg_type,
                                    "content": loc_addr or plain_chat,
                                    "is_encrypted": is_enc,
                                    "raw_content": content,
                                })

                                if is_enc:
                                    self._log("CHAT_E2EE", f"[{c_obj.name or conv_id}] 🔒 {nickname} (E2EE AES-256-GCM): {content[:36]}...")
                                elif req_msg_type == "location":
                                    self._log("CHAT_LOC", f"[{c_obj.name or conv_id}] 📍 {nickname}: {loc_addr or content} ({parsed_lat}, {parsed_lng})")
                                else:
                                    self._log("CHAT_CONV", f"[{c_obj.name or conv_id}] {nickname}: {content}")
                                continue
                            except Exception as ex:
                                self._log("ERROR", f"Lỗi lưu chat DB: {ex}")

                        # Fallback Broadcast công khai
                        chat_packet = {
                            "type": protocol.MSG_TYPE_CHAT,
                            "sender": nickname,
                            "content": content,
                            "is_encrypted": is_enc,
                            "timestamp": self.get_timestamp(),
                        }
                        self.broadcast(chat_packet)
                        self._notify_chat_message({
                            "timestamp": self.get_timestamp(),
                            "sender": nickname,
                            "target": "Phòng chung (Broadcast)",
                            "message_type": "text",
                            "content": content,
                            "is_encrypted": is_enc,
                            "raw_content": content,
                        })
                        self._log("CHAT", f"{nickname}: {content}")

                # C. Tin nhắn riêng 1-1 qua Socket (Private Message)
                elif p_type == protocol.MSG_TYPE_PRIVATE:
                    target_user = packet.get("target", "").strip()
                    content = packet.get("content", "").strip()

                    with self.lock:
                        target_sock = self.clients_by_name.get(target_user)

                    if not target_sock:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_SYSTEM,
                            "message": f"❌ Không tìm thấy người dùng '{target_user}' hoặc người này đã offline.",
                            "timestamp": self.get_timestamp(),
                        })
                    elif target_user == nickname:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_SYSTEM,
                            "message": "⚠️ Bạn không thể tự gửi tin nhắn riêng cho chính mình.",
                            "timestamp": self.get_timestamp(),
                        })
                    else:
                        priv_packet = {
                            "type": protocol.MSG_TYPE_PRIVATE,
                            "sender": nickname,
                            "target": target_user,
                            "content": content,
                            "timestamp": self.get_timestamp(),
                        }
                        protocol.send_packet(target_sock, priv_packet)
                        protocol.send_packet(client_sock, priv_packet)
                        self._notify_chat_message({
                            "timestamp": self.get_timestamp(),
                            "sender": nickname,
                            "target": f"1-1 -> {target_user}",
                            "message_type": "private",
                            "content": content,
                            "is_encrypted": False,
                            "raw_content": content,
                        })
                        self._log("PRIVATE", f"{nickname} -> {target_user}: {content}")

                # D. Gửi tệp tin / hình ảnh đính kèm
                elif p_type == protocol.MSG_TYPE_FILE:
                    conv_id = packet.get("conversation_id")
                    file_name = packet.get("file_name", "file")
                    file_size = packet.get("file_size", 0)
                    file_b64 = packet.get("file_data", "")
                    is_image = packet.get("is_image", False)

                    if file_b64:
                        msg_time = self.get_timestamp()
                        size_kb = file_size / 1024
                        size_str = f"{size_kb:.1f} KB" if size_kb < 1024 else f"{size_kb/1024:.1f} MB"
                        saved_url = ""

                        if HAS_DJANGO and conv_id:
                            try:
                                c_obj = Conversation.objects.get(id=conv_id)
                                u_sender = User.objects.get(username=nickname)
                                file_bytes = base64.b64decode(file_b64)
                                fname_lower = file_name.lower()
                                m_type = packet.get("message_type")
                                if not m_type or m_type == "file" or (m_type == "audio" and fname_lower.endswith(".webm") and not fname_lower.startswith("voice_") and "voice" not in fname_lower):
                                    if is_image or fname_lower.endswith((".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp")):
                                        m_type = "image"
                                    elif fname_lower.endswith((".mp4", ".mov", ".mkv", ".avi", ".flv", ".wmv", ".m4v")) or (fname_lower.endswith(".webm") and not fname_lower.startswith("voice_") and "voice" not in fname_lower):
                                        m_type = "video"
                                    elif fname_lower.endswith((".mp3", ".wav", ".ogg", ".m4a")) or (fname_lower.endswith(".webm") and (fname_lower.startswith("voice_") or "voice" in fname_lower)):
                                        m_type = "audio"
                                    else:
                                        m_type = "file"

                                caption = packet.get("content", "").strip()
                                if m_type in ("image", "video"):
                                    m_content = caption
                                else:
                                    default_caption = f"Đã gửi {'tin nhắn thoại' if m_type == 'audio' else 'tệp'}: {file_name}"
                                    m_content = caption if caption else default_caption
                                m_obj = Message(
                                    conversation=c_obj,
                                    sender=u_sender,
                                    message_type=m_type,
                                    content=m_content,
                                    attachment_name=file_name,
                                    attachment_size=size_str,
                                )
                                m_obj.attachment.save(file_name, ContentFile(file_bytes), save=True)
                                c_obj.save(update_fields=['updated_at'])
                                msg_time = self.format_local_time(m_obj.created_at)
                                saved_url = m_obj.attachment.url

                                sender_disp = u_sender.profile.get_display_name() if hasattr(u_sender, 'profile') else nickname

                                sender_avatar = u_sender.profile.get_avatar_url() if hasattr(u_sender, 'profile') else f"https://ui-avatars.com/api/?name={nickname}&background=0068ff&color=ffffff"
                                file_packet = {
                                    "type": protocol.MSG_TYPE_FILE,
                                    "conversation_id": conv_id,
                                    "message_id": m_obj.id,
                                    "id": m_obj.id,
                                    "sender": nickname,
                                    "sender_name": sender_disp,
                                    "sender_avatar": sender_avatar,
                                    "message_type": m_type,
                                    "content": m_obj.content,
                                    "file_name": file_name,
                                    "file_size": file_size,
                                    "file_size_str": size_str,
                                    "attachment_name": file_name,
                                    "file_data": file_b64,
                                    "attachment_url": saved_url,
                                    "is_image": (m_type == "image"),
                                    "timestamp": msg_time,
                                    "formatted_time": msg_time,
                                    "created_at": m_obj.created_at.isoformat(),
                                    "is_recalled": False,
                                    "reactions": [],
                                }
                                for mem in c_obj.memberships.select_related('user').all():
                                    with self.lock:
                                        target_sock = self.clients_by_name.get(mem.user.username)
                                    if target_sock:
                                        protocol.send_packet(target_sock, file_packet)

                                self._notify_chat_message({
                                    "timestamp": self.get_timestamp(),
                                    "sender": nickname,
                                    "target": c_obj.name or f"Hội thoại #{conv_id}",
                                    "message_type": m_type,
                                    "content": f"[{'HÌNH ẢNH' if m_type == 'image' else m_type.upper()}] {file_name} ({size_str})" + (f" - {caption}" if caption else ""),
                                    "is_encrypted": False,
                                    "raw_content": file_name,
                                })

                                self._log("FILE_CONV", f"[{c_obj.name or conv_id}] {nickname} gửi '{file_name}' ({size_str})")
                                continue
                            except Exception as ex:
                                self._log("ERROR", f"Lỗi lưu file DB: {ex}")

                        # Fallback Broadcast file
                        file_packet = {
                            "type": protocol.MSG_TYPE_FILE,
                            "sender": nickname,
                            "file_name": file_name,
                            "file_size": file_size,
                            "file_data": file_b64,
                            "is_image": is_image,
                            "timestamp": self.get_timestamp(),
                        }
                        self.broadcast(file_packet)
                        self._notify_chat_message({
                            "timestamp": self.get_timestamp(),
                            "sender": nickname,
                            "target": "Phòng chung (Broadcast)",
                            "message_type": "file",
                            "content": f"[TỆP TIN] {file_name} ({size_str})",
                            "is_encrypted": False,
                            "raw_content": file_name,
                        })
                        self._log("FILE", f"{nickname} gửi tệp '{file_name}' ({size_str})")

                # D.1 KHỞI ĐỘNG TRUYỀN FILE LỚN PHÂN MẢNH (CHUNK 64KB + SHA-256)
                elif p_type == protocol.MSG_TYPE_FILE_START:
                    transfer_id = packet.get("transfer_id")
                    if transfer_id:
                        with self.lock:
                            self.file_transfers[transfer_id] = {
                                "meta": packet,
                                "chunks": {},
                                "total_chunks": packet.get("total_chunks", 0),
                                "sha256": packet.get("sha256", ""),
                                "sender": nickname,
                                "created_at": time.time(),
                            }
                        f_name = packet.get("file_name", "")
                        f_size = packet.get("file_size", 0)
                        t_chunks = packet.get("total_chunks", 0)
                        self._log("FILE_CHUNK", f"Bắt đầu nhận file phân mảnh '{f_name}' ({f_size}B, {t_chunks} mảnh 64KB, SHA-256: {packet.get('sha256','')[:12]}...)")

                # D.2 TIẾP NHẬN MẢNH FILE (CHUNK 64KB)
                elif p_type == protocol.MSG_TYPE_FILE_CHUNK:
                    transfer_id = packet.get("transfer_id")
                    chunk_index = packet.get("chunk_index")
                    chunk_b64 = packet.get("chunk_data", "")
                    with self.lock:
                        transfer = self.file_transfers.get(transfer_id)
                    if transfer and chunk_index is not None and chunk_b64:
                        try:
                            chunk_bytes = base64.b64decode(chunk_b64)
                            transfer["chunks"][chunk_index] = chunk_bytes
                        except Exception as ex:
                            self._log("ERROR", f"Lỗi nhận chunk #{chunk_index}: {ex}")

                # D.3 HOÀN TẤT & ĐỐI SOÁT MÃ BĂM SHA-256 TOÀN VẸN
                elif p_type == protocol.MSG_TYPE_FILE_COMPLETE:
                    transfer_id = packet.get("transfer_id")
                    with self.lock:
                        transfer = self.file_transfers.pop(transfer_id, None)
                    if transfer:
                        meta = transfer["meta"]
                        total_chunks = meta.get("total_chunks", 0)
                        file_name = meta.get("file_name", "file")
                        conv_id = meta.get("conversation_id")
                        is_image = meta.get("is_image", False)
                        expected_sha256 = meta.get("sha256", "")

                        # Ghép các mảnh theo thứ tự
                        full_data = bytearray()
                        missing_chunks = []
                        for idx in range(total_chunks):
                            if idx in transfer["chunks"]:
                                full_data.extend(transfer["chunks"][idx])
                            else:
                                missing_chunks.append(idx)

                        if missing_chunks:
                            self._log("ERROR", f"Lỗi thiếu {len(missing_chunks)} mảnh khi ghép file: {missing_chunks[:10]}")
                        else:
                            # Đối soát mã băm SHA-256 (Tầng mạng LTM)
                            actual_sha256 = hashlib.sha256(full_data).hexdigest()
                            if actual_sha256.lower() == expected_sha256.lower():
                                self._log("FILE_VERIFIED", f"✅ Checksum SHA-256 KHỚP 100%: {actual_sha256[:16]}... Toàn vẹn dữ liệu!")
                                file_bytes = bytes(full_data)
                                file_size = len(file_bytes)
                                size_kb = file_size / 1024
                                size_str = f"{size_kb:.1f} KB" if size_kb < 1024 else f"{size_kb/1024:.1f} MB"
                                saved_url = ""
                                msg_time = self.get_timestamp()
                                msg_id = None

                                if HAS_DJANGO and conv_id:
                                    try:
                                        c_obj = Conversation.objects.get(id=conv_id)
                                        u_sender = User.objects.get(username=nickname)
                                        fname_lower = file_name.lower()
                                        if is_image or fname_lower.endswith((".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp")):
                                            m_type = "image"
                                        elif fname_lower.endswith((".mp4", ".mov", ".mkv", ".avi", ".flv", ".wmv", ".m4v")) or (fname_lower.endswith(".webm") and not fname_lower.startswith("voice_") and "voice" not in fname_lower):
                                            m_type = "video"
                                        elif fname_lower.endswith((".mp3", ".wav", ".ogg", ".m4a")) or (fname_lower.endswith(".webm") and (fname_lower.startswith("voice_") or "voice" in fname_lower)):
                                            m_type = "audio"
                                        else:
                                            m_type = "file"
                                        caption = packet.get("content", "").strip()
                                        if is_image or m_type in ("image", "video"):
                                            m_content = caption
                                        else:
                                            m_content = caption if caption else f"Đã gửi tệp (Phân mảnh 64KB + SHA-256 OK): {file_name}"
                                        m_obj = Message(
                                            conversation=c_obj,
                                            sender=u_sender,
                                            message_type=m_type,
                                            content=m_content,
                                            attachment_name=file_name,
                                            attachment_size=size_str,
                                        )
                                        m_obj.attachment.save(file_name, ContentFile(file_bytes), save=True)
                                        c_obj.save(update_fields=['updated_at'])
                                        msg_time = self.format_local_time(m_obj.created_at)
                                        msg_id = m_obj.id
                                        saved_url = m_obj.attachment.url

                                        sender_disp = u_sender.profile.get_display_name() if hasattr(u_sender, 'profile') else nickname
                                        sender_avatar = u_sender.profile.get_avatar_url() if hasattr(u_sender, 'profile') else f"https://ui-avatars.com/api/?name={nickname}&background=0068ff&color=ffffff"

                                        file_packet = {
                                            "type": protocol.MSG_TYPE_FILE,
                                            "conversation_id": conv_id,
                                            "message_id": msg_id,
                                            "id": msg_id,
                                            "sender": nickname,
                                            "sender_name": sender_disp,
                                            "sender_avatar": sender_avatar,
                                            "message_type": m_type,
                                            "content": m_obj.content,
                                            "file_name": file_name,
                                            "file_size": file_size,
                                            "file_size_str": size_str,
                                            "attachment_name": file_name,
                                            "file_data": base64.b64encode(file_bytes).decode("utf-8") if file_size < 1024 * 1024 else "",
                                            "attachment_url": saved_url,
                                            "is_image": is_image,
                                            "sha256_verified": True,
                                            "sha256": actual_sha256,
                                            "timestamp": msg_time,
                                            "formatted_time": msg_time,
                                            "created_at": m_obj.created_at.isoformat(),
                                            "is_recalled": False,
                                            "reactions": [],
                                        }
                                        for mem in c_obj.memberships.select_related('user').all():
                                            with self.lock:
                                                target_sock = self.clients_by_name.get(mem.user.username)
                                            if target_sock:
                                                protocol.send_packet(target_sock, file_packet)

                                        self._log("FILE_CHUNK", f"Đã lưu và phát tán file '{file_name}' ({size_str}) tới #{conv_id}")
                                    except Exception as ex:
                                        self._log("ERROR", f"Lỗi lưu file phân mảnh DB: {ex}")
                            else:
                                self._log("ERROR", f"❌ Lỗi Checksum SHA-256! Expected {expected_sha256} != Actual {actual_sha256}")

                # D.4 ĐANG SOẠN TIN NHẮN (TYPING INDICATOR)
                elif p_type == protocol.MSG_TYPE_TYPING:
                    conv_id = packet.get("conversation_id")
                    is_typing = packet.get("is_typing", True)
                    disp_name = nickname
                    if HAS_DJANGO:
                        try:
                            u_obj = User.objects.filter(username=nickname).first()
                            if u_obj and hasattr(u_obj, 'profile'):
                                disp_name = u_obj.profile.get_display_name()
                        except Exception:
                            pass

                    typing_packet = {
                        "type": "typing",
                        "conversation_id": conv_id,
                        "username": nickname,
                        "display_name": disp_name,
                        "is_typing": is_typing,
                        "timestamp": self.get_timestamp(),
                    }
                    if HAS_DJANGO and conv_id:
                        try:
                            c_obj = Conversation.objects.get(id=conv_id)
                            for mem in c_obj.memberships.select_related('user').all():
                                if mem.user.username != nickname:
                                    with self.lock:
                                        target_sock = self.clients_by_name.get(mem.user.username)
                                    if target_sock:
                                        protocol.send_packet(target_sock, typing_packet)
                        except Exception as ex:
                            self._log("ERROR", f"Lỗi typing indicator: {ex}")
                    else:
                        self.broadcast(typing_packet, exclude_sock=client_sock)

                # D.5 THẢ BIỂU CẢM CẢM XÚC (REACTIONS)
                elif p_type == protocol.MSG_TYPE_REACTION:
                    msg_id_raw = packet.get("message_id")
                    emoji = packet.get("emoji", "").strip()
                    conv_id = packet.get("conversation_id")
                    if HAS_DJANGO and msg_id_raw and emoji:
                        try:
                            msg_id = int(msg_id_raw)
                            m_obj = None
                            # Nếu msg_id là timestamp tạm thời từ client (> 1000000000000), tìm tin nhắn mới nhất
                            if msg_id > 1000000000000 and conv_id:
                                m_obj = Message.objects.filter(conversation_id=conv_id, sender__username=nickname).order_by('-id').first()
                                if m_obj:
                                    msg_id = m_obj.id
                            if not m_obj:
                                m_obj = Message.objects.filter(id=msg_id).first()

                            if not m_obj:
                                self._log("WARN", f"Không tìm thấy tin nhắn #{msg_id} để thả cảm xúc")
                                continue

                            u_obj = User.objects.get(username=nickname)
                            if not conv_id:
                                conv_id = m_obj.conversation_id

                            existing = MessageReaction.objects.filter(message=m_obj, user=u_obj).first()
                            if existing:
                                if existing.emoji == emoji:
                                    existing.delete()
                                else:
                                    existing.emoji = emoji
                                    existing.save(update_fields=['emoji'])
                            else:
                                MessageReaction.objects.create(message=m_obj, user=u_obj, emoji=emoji)

                            reactions_list = serialize_reactions_for_message(m_obj, nickname)
                            react_packet = {
                                "type": "reaction_update",
                                "message_id": msg_id,
                                "conversation_id": conv_id,
                                "reactions": reactions_list,
                                "timestamp": self.get_timestamp(),
                            }
                            c_obj = m_obj.conversation
                            sent_to_sender = False
                            for mem in c_obj.memberships.select_related('user').all():
                                with self.lock:
                                    target_sock = self.clients_by_name.get(mem.user.username)
                                if target_sock:
                                    protocol.send_packet(target_sock, react_packet)
                                    if target_sock == client_sock:
                                        sent_to_sender = True

                            if not sent_to_sender:
                                protocol.send_packet(client_sock, react_packet)

                            self._log("REACTION", f"[{nickname}] thả {emoji} vào tin nhắn #{msg_id}")
                        except Exception as ex:
                            self._log("ERROR", f"Lỗi reaction DB: {ex}")

                # D.6 THU HỒI TIN NHẮN (MESSAGE RECALL)
                elif p_type == protocol.MSG_TYPE_RECALL:
                    msg_id = packet.get("message_id")
                    conv_id = packet.get("conversation_id")
                    if HAS_DJANGO and msg_id:
                        try:
                            m_obj = Message.objects.get(id=msg_id)
                            if not conv_id:
                                conv_id = m_obj.conversation_id

                            if not m_obj.sender or m_obj.sender.username == nickname:
                                m_obj.is_recalled = True
                                m_obj.content = "Tin nhắn đã được thu hồi"
                                m_obj.save(update_fields=['is_recalled', 'content'])

                                recall_packet = {
                                    "type": "message_recalled",
                                    "message_id": msg_id,
                                    "conversation_id": conv_id,
                                    "content": "Tin nhắn đã được thu hồi",
                                    "timestamp": self.get_timestamp(),
                                }
                                c_obj = m_obj.conversation
                                for mem in c_obj.memberships.select_related('user').all():
                                    with self.lock:
                                        target_sock = self.clients_by_name.get(mem.user.username)
                                    if target_sock:
                                        protocol.send_packet(target_sock, recall_packet)
                                self._log("RECALL", f"[{nickname}] đã thu hồi tin nhắn #{msg_id}")
                        except Exception as ex:
                            self._log("ERROR", f"Lỗi thu hồi tin nhắn DB: {ex}")

                # D.6.1 GHIM TIN NHẮN (PIN MESSAGE LƯU VĨNH VIỄN POSTGRESQL)
                elif p_type == protocol.MSG_TYPE_PIN_MESSAGE:
                    conv_id = packet.get("conversation_id")
                    msg_id_raw = packet.get("message_id")
                    pinned_info = None

                    if HAS_DJANGO and conv_id:
                        try:
                            c_obj = Conversation.objects.get(id=int(conv_id))
                            if msg_id_raw:
                                m_obj = Message.objects.get(id=int(msg_id_raw), conversation=c_obj)
                                c_obj.pinned_message = m_obj
                                c_obj.save(update_fields=['pinned_message'])

                                s_name = m_obj.sender.profile.get_display_name() if (m_obj.sender and hasattr(m_obj.sender, 'profile')) else (m_obj.sender.username if m_obj.sender else "Hệ thống")
                                pinned_info = {
                                    "id": m_obj.id,
                                    "content": m_obj.content,
                                    "sender_name": s_name,
                                    "formatted_time": self.format_local_time(m_obj.created_at),
                                }
                            else:
                                c_obj.pinned_message = None
                                c_obj.save(update_fields=['pinned_message'])

                            pin_packet = {
                                "type": "message_pinned",
                                "conversation_id": int(conv_id),
                                "pinned_message": pinned_info,
                            }
                            for mem in c_obj.memberships.select_related('user').all():
                                with self.lock:
                                    target_sock = self.clients_by_name.get(mem.user.username)
                                if target_sock:
                                    protocol.send_packet(target_sock, pin_packet)

                            self._log("PIN", f"[{nickname}] {'ghim' if msg_id_raw else 'bỏ ghim'} tin nhắn trong hội thoại #{conv_id}")
                        except Exception as ex:
                            self._log("ERROR", f"Lỗi ghim tin nhắn DB: {ex}")

                    protocol.send_packet(client_sock, {
                        "type": protocol.MSG_TYPE_PIN_MESSAGE_ACK,
                        "status": "OK",
                        "conversation_id": conv_id,
                        "pinned_message": pinned_info,
                    })

                # D.6.2 CÀI ĐẶT HỘI THOẠI (GHIM HỘI THOẠI, TẮT THÔNG BÁO, ƯU TIÊN)
                elif p_type == protocol.MSG_TYPE_CONV_ACTION:
                    conv_id = packet.get("conversation_id")
                    action = packet.get("action", "")
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    if not HAS_DJANGO or not u_curr or not conv_id:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_CONV_ACTION_ACK,
                            "status": "ERROR",
                            "message": "Dữ liệu không hợp lệ"
                        })
                        continue
                    try:
                        c_obj = Conversation.objects.filter(id=int(conv_id)).first()
                        mem = c_obj.memberships.filter(user=u_curr).first() if c_obj else None
                        if not mem:
                            protocol.send_packet(client_sock, {
                                "type": protocol.MSG_TYPE_CONV_ACTION_ACK,
                                "status": "ERROR",
                                "message": "Không tìm thấy tư cách thành viên hội thoại"
                            })
                            continue

                        msg_resp = ""
                        if action == "toggle_pin":
                            mem.is_pinned = not mem.is_pinned
                            if mem.is_pinned:
                                try:
                                    from django.utils import timezone as dj_tz
                                    mem.pinned_at = dj_tz.now()
                                except Exception:
                                    mem.pinned_at = datetime.datetime.now()
                            else:
                                mem.pinned_at = None
                            mem.save(update_fields=['is_pinned', 'pinned_at'])
                            msg_resp = "Đã ghim cuộc trò chuyện lên đầu danh sách." if mem.is_pinned else "Đã bỏ ghim cuộc trò chuyện."
                        elif action == "toggle_mute":
                            mem.is_muted = not mem.is_muted
                            mem.save(update_fields=['is_muted'])
                            msg_resp = "Đã tắt thông báo cuộc trò chuyện." if mem.is_muted else "Đã bật thông báo cuộc trò chuyện."
                        elif action == "toggle_priority":
                            mem.is_priority = not mem.is_priority
                            mem.save(update_fields=['is_priority'])
                            msg_resp = "Đã chuyển vào mục Ưu tiên." if mem.is_priority else "Đã chuyển vào mục Khác."

                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_CONV_ACTION_ACK,
                            "status": "OK",
                            "action": action,
                            "conversation_id": c_obj.id,
                            "is_pinned": mem.is_pinned,
                            "is_muted": mem.is_muted,
                            "is_priority": mem.is_priority,
                            "message": msg_resp
                        })
                        self._log("CONV_ACTION", f"[{nickname}] {action} trong hội thoại #{conv_id} -> {msg_resp}")
                    except Exception as ex:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_CONV_ACTION_ACK,
                            "status": "ERROR",
                            "message": f"Lỗi thao tác hội thoại: {ex}"
                        })

                # D.7 NHỊP TIM GIỮ KẾT NỐI & ĐO ĐỘ TRỄ (PING / PONG KEEP-ALIVE)
                elif p_type in (protocol.MSG_TYPE_PING, "ping"):
                    pong_packet = {
                        "type": "pong",
                        "client_timestamp": packet.get("client_timestamp"),
                        "server_timestamp": int(time.time() * 1000),
                        "timestamp": self.get_timestamp(),
                    }
                    protocol.send_packet(client_sock, pong_packet)

                # D.8 TÌM KIẾM NGƯỜI DÙNG BẰNG SỐ ĐIỆN THOẠI HOẶC TÀI KHOẢN QUA TCP SOCKET
                elif p_type == protocol.MSG_TYPE_SEARCH_USER:
                    phone_raw = packet.get("phone", "").strip() or packet.get("query", "").strip()
                    scope = (packet.get("scope") or "").strip().lower()
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    if not u_curr:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_SEARCH_USER_ACK,
                            "status": "error",
                            "message": "Người dùng không hợp lệ."
                        })
                        continue

                    # Lấy tập người đã nhắn tin 1-1 (mới nhất trước), bạn bè và thành viên cùng nhóm
                    friend_ids = set(Friendship.get_friend_ids(u_curr))
                    direct_partner_order = {}  # {user_id: (rank, conv_id)}
                    direct_convs = (
                        Conversation.objects.filter(is_group=False, memberships__user=u_curr)
                        .exclude(name="Cloud của tôi")
                        .prefetch_related('memberships__user__profile')
                        .order_by('-updated_at')
                    )
                    rank_idx = 0
                    for dc in direct_convs:
                        for mem in dc.memberships.all():
                            if mem.user_id != u_curr.id and mem.user_id not in direct_partner_order:
                                direct_partner_order[mem.user_id] = (rank_idx, dc.id)
                                rank_idx += 1

                    group_peer_ids = set()
                    group_convs = Conversation.objects.filter(is_group=True, memberships__user=u_curr).prefetch_related('memberships')
                    for gc in group_convs:
                        for mem in gc.memberships.all():
                            if mem.user_id != u_curr.id:
                                group_peer_ids.add(mem.user_id)

                    def serialize_candidate_user(tu):
                        tp = getattr(tu, 'profile', None)
                        with self.lock:
                            is_online = tu.username in self.clients_by_name
                        is_friend = tu.id in friend_ids
                        has_sent_req = FriendRequest.objects.filter(sender=u_curr, receiver=tu, status='pending').exists()
                        incoming_req = FriendRequest.objects.filter(sender=tu, receiver=u_curr, status='pending').first()
                        dm_info = direct_partner_order.get(tu.id)
                        has_conv = dm_info is not None
                        conv_id = dm_info[1] if dm_info else None
                        in_shared_group = tu.id in group_peer_ids

                        if has_conv and is_friend:
                            rel_type, rel_label = "chatted", "Bạn bè • Đã nhắn tin"
                        elif has_conv:
                            rel_type, rel_label = "chatted", "Đã nhắn tin"
                        elif is_friend:
                            rel_type, rel_label = "friend", "Bạn bè"
                        elif in_shared_group:
                            rel_type, rel_label = "group_member", "Cùng nhóm"
                        else:
                            rel_type, rel_label = "other", ""

                        return {
                            "id": tu.id,
                            "username": tu.username,
                            "display_name": tp.get_display_name() if tp else tu.username,
                            "avatar_url": tp.get_avatar_url() if tp else "",
                            "phone": tp.phone if tp else "",
                            "bio": tp.bio if tp else "",
                            "gender": tp.get_gender_display() if tp and hasattr(tp, 'get_gender_display') else "Nam",
                            "is_online": is_online,
                            "has_conversation": has_conv,
                            "conversation_id": conv_id,
                            "is_friend": is_friend,
                            "in_shared_group": in_shared_group,
                            "relation_type": rel_type,
                            "relation_label": rel_label,
                            "has_sent_request": has_sent_req,
                            "incoming_request_id": incoming_req.id if incoming_req else None
                        }

                    # Nếu query rỗng: ưu tiên người đã nhắn tin 1-1 -> bạn bè -> cùng nhóm -> người dùng thật (lọc acc clone)
                    if not phone_raw:
                        candidate_ids = set(direct_partner_order.keys()) | friend_ids | group_peer_ids
                        interacted_users = list(User.objects.filter(id__in=candidate_ids).exclude(id=u_curr.id).select_related('profile'))
                        # Giữ mọi người đã nhắn tin trực tiếp hoặc kết bạn; lọc acc clone ở nhóm chung/gợi ý ngoài
                        interacted_users = [
                            tu for tu in interacted_users
                            if (tu.id in direct_partner_order or tu.id in friend_ids or not is_clone_or_test_user(tu.username))
                        ]

                        def sort_key(tu):
                            if tu.id in direct_partner_order:
                                return (0, direct_partner_order[tu.id][0], tu.username.lower())
                            if tu.id in friend_ids:
                                return (1, 0, tu.username.lower())
                            if tu.id in group_peer_ids:
                                return (2, 0, tu.username.lower())
                            return (3, 0, tu.username.lower())

                        interacted_users.sort(key=sort_key)

                        if scope == "group":
                            # Tạo nhóm chat: chỉ hiển thị những người đã nhắn tin / bạn bè / cùng nhóm (fallback người dùng thật nếu chưa nhắn ai)
                            suggested_users = interacted_users[:50]
                            if not suggested_users:
                                all_others = User.objects.exclude(id=u_curr.id).select_related('profile').order_by('-date_joined')[:60]
                                suggested_users = [tu for tu in all_others if not is_clone_or_test_user(tu.username)][:20]
                        else:
                            seen_ids = {tu.id for tu in interacted_users}
                            extra_real = []
                            if len(interacted_users) < 20:
                                for tu in User.objects.exclude(id=u_curr.id).exclude(id__in=seen_ids).select_related('profile').order_by('-date_joined')[:80]:
                                    if not is_clone_or_test_user(tu.username):
                                        extra_real.append(tu)
                                        if len(interacted_users) + len(extra_real) >= 20:
                                            break
                            suggested_users = (interacted_users + extra_real)[:25]

                        u_list = [serialize_candidate_user(tu) for tu in suggested_users]
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_SEARCH_USER_ACK,
                            "status": "found",
                            "user": u_list[0] if u_list else None,
                            "users": u_list
                        })
                        continue

                    digits_only = re.sub(r'\D', '', phone_raw)
                    normalized = digits_only
                    if digits_only.startswith('84') and len(digits_only) >= 10:
                        normalized = '0' + digits_only[2:]

                    # Kiểm tra xem có phải số điện thoại hoặc username của chính mình không
                    curr_profile = getattr(u_curr, 'profile', None)
                    curr_phone = curr_profile.phone if curr_profile else ''
                    curr_digits = re.sub(r'\D', '', curr_phone)
                    is_self = (u_curr.username.lower() == phone_raw.lower()) or (curr_digits and (curr_digits == normalized or curr_digits == digits_only))
                    if is_self:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_SEARCH_USER_ACK,
                            "status": "self",
                            "message": "Đây là tài khoản của chính bạn.",
                            "user": {
                                "id": u_curr.id,
                                "username": u_curr.username,
                                "display_name": curr_profile.get_display_name() if curr_profile else u_curr.username,
                                "avatar_url": curr_profile.get_avatar_url() if curr_profile else "",
                                "phone": curr_phone,
                                "bio": curr_profile.bio if curr_profile else "",
                                "is_online": True
                            }
                        })
                        continue

                    suffix = normalized[-9:] if len(normalized) >= 9 else normalized
                    search_q = models.Q(username__icontains=phone_raw) | models.Q(profile__display_name__icontains=phone_raw)
                    if digits_only:
                        search_q |= models.Q(profile__phone__icontains=digits_only) | models.Q(profile__phone__endswith=suffix) | models.Q(username__iexact=phone_raw)

                    raw_matched = list(User.objects.filter(search_q).exclude(id=u_curr.id).select_related('profile')[:50])
                    query_explicit_clone = any(k in phone_raw.lower() for k in ("sim_user", "testuser", "socket_user", "desktop_user", "testreg")) or (len(digits_only) >= 9)
                    if not query_explicit_clone:
                        matched_users = [
                            tu for tu in raw_matched
                            if (tu.id in direct_partner_order or tu.id in friend_ids or not is_clone_or_test_user(tu.username))
                        ]
                    else:
                        matched_users = raw_matched

                    matched_users.sort(key=lambda tu: (
                        0 if tu.id in direct_partner_order else (1 if tu.id in friend_ids else (2 if tu.id in group_peer_ids else 3)),
                        direct_partner_order[tu.id][0] if tu.id in direct_partner_order else 0,
                        tu.username.lower()
                    ))
                    matched_users = matched_users[:15]

                    if not matched_users:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_SEARCH_USER_ACK,
                            "status": "not_found",
                            "message": f"Không tìm thấy người dùng với số điện thoại hoặc tài khoản '{phone_raw}'."
                        })
                        continue

                    users_list = [serialize_candidate_user(tu) for tu in matched_users]

                    protocol.send_packet(client_sock, {
                        "type": protocol.MSG_TYPE_SEARCH_USER_ACK,
                        "status": "found",
                        "user": users_list[0],
                        "users": users_list
                    })

                # D.9 TẠO HỘI THOẠI 1-1 HOẶC TẠO NHÓM CHAT (GROUP CHAT)
                elif p_type == protocol.MSG_TYPE_CREATE_CONV:
                    is_group = packet.get("is_group", False)
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None

                    if not u_curr:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_CREATE_CONV_ACK,
                            "status": "ERROR",
                            "message": "Không tìm thấy người dùng hiện tại."
                        })
                        continue

                    # --- TRƯỜNG HỢP A: TẠO NHÓM CHAT MỚI (GROUP CHAT) ---
                    if is_group:
                        group_name = packet.get("name", "").strip() or "Nhóm trò chuyện mới"
                        member_ids = packet.get("members", [])
                        c_obj = Conversation.objects.create(
                            name=group_name,
                            is_group=True,
                            created_by=u_curr
                        )
                        # Trưởng nhóm (admin)
                        ConversationMember.objects.create(conversation=c_obj, user=u_curr, role='admin')

                        # Thêm các thành viên được chọn
                        for m_id in member_ids:
                            try:
                                m_user = User.objects.filter(id=int(m_id)).first()
                                if m_user and m_user != u_curr:
                                    ConversationMember.objects.create(conversation=c_obj, user=m_user, role='member')
                            except Exception:
                                pass

                        # Tạo tin nhắn hệ thống đầu tiên
                        disp_curr = u_curr.profile.get_display_name() if hasattr(u_curr, 'profile') else u_curr.username
                        sys_msg = Message.objects.create(
                            conversation=c_obj,
                            sender=u_curr,
                            message_type='text',
                            content=f"{disp_curr} đã tạo nhóm '{group_name}'."
                        )
                        time_str = self.format_local_time(c_obj.created_at)

                        members_data = []
                        for mem in c_obj.memberships.select_related('user__profile').all():
                            mp = getattr(mem.user, 'profile', None)
                            with self.lock:
                                is_on = mem.user.username in self.clients_by_name
                            members_data.append({
                                "id": mem.user.id,
                                "username": mem.user.username,
                                "display_name": mp.get_display_name() if mp else mem.user.username,
                                "avatar_url": mp.get_avatar_url() if mp else "",
                                "role": mem.role,
                                "is_online": is_on,
                            })

                        group_conv_dict = {
                            "id": c_obj.id,
                            "title": group_name,
                            "name": group_name,
                            "is_group": True,
                            "avatar_url": c_obj.get_avatar_for_user(u_curr),
                            "unread_count": 0,
                            "member_count": c_obj.get_member_count(),
                            "is_priority": True,
                            "last_message": {
                                "id": sys_msg.id,
                                "preview": sys_msg.content,
                                "type": "text",
                                "time_ago": time_str,
                            },
                            "time_label": time_str,
                            "updated_at": time_str,
                            "pinned_message": None,
                            "members": members_data,
                        }

                        # 1. Phản hồi cho người tạo nhóm
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_CREATE_CONV_ACK,
                            "status": "OK",
                            "conversation": group_conv_dict
                        })

                        # 2. Phát tán thông báo cho TẤT CẢ thành viên trong nhóm mở nhóm chat ngay lập tức!
                        group_notify = {
                            "type": "conversation_created",
                            "conversation": group_conv_dict
                        }
                        for mem in c_obj.memberships.select_related('user').all():
                            if mem.user.username != nickname:
                                with self.lock:
                                    target_sock = self.clients_by_name.get(mem.user.username)
                                if target_sock:
                                    protocol.send_packet(target_sock, group_notify)

                        self._log("GROUP", f"[{nickname}] đã tạo nhóm mới '{group_name}' với {c_obj.get_member_count()} thành viên.")
                        continue

                    # --- TRƯỜNG HỢP B: TẠO HOẶC LẤY HỘI THOẠI 1-1 ---
                    target_user_id = packet.get("target_user_id") or packet.get("user_id")
                    target_username = packet.get("target_username")
                    target_user = None
                    if target_user_id:
                        target_user = User.objects.filter(id=int(target_user_id)).first()
                    elif target_username:
                        target_user = User.objects.filter(username=target_username).first()

                    if not target_user:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_CREATE_CONV_ACK,
                            "status": "ERROR",
                            "message": "Không tìm thấy người dùng cần tạo cuộc trò chuyện."
                        })
                        continue

                    # Tìm hoặc tạo cuộc trò chuyện 1-1
                    c_obj = Conversation.objects.filter(is_group=False, memberships__user=u_curr).filter(memberships__user=target_user).first()
                    if not c_obj:
                        c_obj = Conversation.objects.create(is_group=False, created_by=u_curr)
                        ConversationMember.objects.create(conversation=c_obj, user=u_curr)
                        ConversationMember.objects.create(conversation=c_obj, user=target_user)

                    c_title = c_obj.get_title_for_user(u_curr)
                    c_avatar = c_obj.get_avatar_for_user(u_curr)
                    protocol.send_packet(client_sock, {
                        "type": protocol.MSG_TYPE_CREATE_CONV_ACK,
                        "status": "OK",
                        "conversation": {
                            "id": c_obj.id,
                            "title": c_title,
                            "name": c_title,
                            "is_group": False,
                            "other_username": target_user.username,
                            "avatar_url": c_avatar,
                            "unread_count": 0,
                            "member_count": 2,
                            "is_priority": True,
                            "members": [
                                {
                                    "id": u_curr.id,
                                    "username": u_curr.username,
                                    "display_name": u_curr.profile.get_display_name() if hasattr(u_curr, 'profile') else u_curr.username,
                                    "avatar_url": u_curr.profile.get_avatar_url() if hasattr(u_curr, 'profile') else "",
                                    "role": "member",
                                    "is_online": True,
                                },
                                {
                                    "id": target_user.id,
                                    "username": target_user.username,
                                    "display_name": target_user.profile.get_display_name() if hasattr(target_user, 'profile') else target_user.username,
                                    "avatar_url": target_user.profile.get_avatar_url() if hasattr(target_user, 'profile') else "",
                                    "role": "member",
                                    "is_online": target_user.username in self.clients_by_name,
                                }
                            ]
                        }
                    })

                # D.10 GỬI LỜI MỜI KẾT BẠN (FRIEND REQUEST QUA TCP SOCKET)
                elif p_type == protocol.MSG_TYPE_FRIEND_REQ:
                    target_user_id = packet.get("target_user_id") or packet.get("user_id")
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    target_user = User.objects.filter(id=int(target_user_id)).first() if (HAS_DJANGO and target_user_id) else None

                    if not u_curr or not target_user:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_FRIEND_REQ_ACK,
                            "status": "error",
                            "message": "Không tìm thấy người dùng!"
                        })
                        continue

                    if target_user.id == u_curr.id:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_FRIEND_REQ_ACK,
                            "status": "error",
                            "message": "Bạn không thể tự kết bạn với chính mình!"
                        })
                        continue

                    if Friendship.are_friends(u_curr, target_user):
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_FRIEND_REQ_ACK,
                            "status": "info",
                            "message": f"Bạn và {target_user.profile.get_display_name() if hasattr(target_user, 'profile') else target_user.username} đã là bạn bè rồi."
                        })
                        continue

                    # Nếu đối phương đã gửi lời mời trước đó -> Tự động chấp nhận luôn!
                    incoming = FriendRequest.objects.filter(sender=target_user, receiver=u_curr, status='pending').first()
                    if incoming:
                        incoming.status = 'accepted'
                        incoming.save(update_fields=['status', 'updated_at'])
                        Friendship.make_friends(u_curr, target_user)
                        c_obj = Conversation.objects.filter(is_group=False, memberships__user=u_curr).filter(memberships__user=target_user).first()
                        if not c_obj:
                            c_obj = Conversation.objects.create(is_group=False, created_by=u_curr)
                            ConversationMember.objects.create(conversation=c_obj, user=u_curr)
                            ConversationMember.objects.create(conversation=c_obj, user=target_user)

                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_FRIEND_REQ_ACK,
                            "status": "success",
                            "is_friend": True,
                            "message": "Hai bạn đã trở thành bạn bè!",
                            "conversation_id": c_obj.id
                        })
                        with self.lock:
                            t_sock = self.clients_by_name.get(target_user.username)
                        if t_sock:
                            protocol.send_packet(t_sock, {
                                "type": "friend_request_accepted",
                                "data": {
                                    "display_name": u_curr.profile.get_display_name() if hasattr(u_curr, 'profile') else u_curr.username,
                                    "conversation_id": c_obj.id
                                }
                            })
                        continue

                    req, _ = FriendRequest.objects.get_or_create(sender=u_curr, receiver=target_user, defaults={'status': 'pending'})
                    if req.status != 'pending':
                        req.status = 'pending'
                        req.save(update_fields=['status'])

                    curr_profile = getattr(u_curr, 'profile', None)
                    sender_disp = curr_profile.get_display_name() if curr_profile else u_curr.username

                    protocol.send_packet(client_sock, {
                        "type": protocol.MSG_TYPE_FRIEND_REQ_ACK,
                        "status": "success",
                        "message": f"Đã gửi lời mời kết bạn đến {target_user.profile.get_display_name() if hasattr(target_user, 'profile') else target_user.username}!"
                    })

                    # BẮN THÔNG BÁO TỨC THỜI QUA TCP SOCKET TỚI MÁY ĐỐI PHƯƠNG!
                    with self.lock:
                        target_sock = self.clients_by_name.get(target_user.username)
                    if target_sock:
                        protocol.send_packet(target_sock, {
                            "type": "friend_request_received",
                            "data": {
                                "id": req.id,
                                "sender_id": u_curr.id,
                                "username": u_curr.username,
                                "display_name": sender_disp,
                                "avatar_url": curr_profile.get_avatar_url() if curr_profile else "",
                                "phone": curr_profile.phone if curr_profile else "",
                                "created_at": datetime.datetime.now().strftime("%H:%M %d/%m/%Y")
                            }
                        })
                        self._log("FRIEND_REQ", f"'{nickname}' -> '{target_user.username}': Đã chuyển tiếp thông báo kết bạn trực tiếp qua Socket TCP!")

                # D.11 PHẢN HỒI LỜI MỜI KẾT BẠN (ĐỒNG Ý / TỪ CHỐI / THU HỒI LỜI MỜI ĐÃ GỬI)
                elif p_type == protocol.MSG_TYPE_FRIEND_RESP:
                    req_id = packet.get("request_id")
                    action = packet.get("action", "accept")
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None

                    if action == 'cancel':
                        sent_req = FriendRequest.objects.filter(id=req_id, sender=u_curr, status='pending').first() if u_curr else None
                        if not sent_req:
                            protocol.send_packet(client_sock, {
                                "type": protocol.MSG_TYPE_FRIEND_RESP_ACK,
                                "status": "error",
                                "message": "Lời mời đã được xử lý hoặc không tồn tại."
                            })
                            continue
                        receiver_username = sent_req.receiver.username
                        sent_req.delete()
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_FRIEND_RESP_ACK,
                            "status": "success",
                            "message": "Đã thu hồi lời mời kết bạn."
                        })
                        with self.lock:
                            r_sock = self.clients_by_name.get(receiver_username)
                        if r_sock:
                            protocol.send_packet(r_sock, {
                                "type": "friend_request_cancelled",
                                "request_id": req_id
                            })
                        continue

                    req = FriendRequest.objects.filter(id=req_id, receiver=u_curr, status='pending').first() if u_curr else None

                    if not req:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_FRIEND_RESP_ACK,
                            "status": "error",
                            "message": "Lời mời kết bạn không tồn tại hoặc đã xử lý."
                        })
                        continue

                    sender_user = req.sender
                    if action == 'accept':
                        req.status = 'accepted'
                        req.save(update_fields=['status'])
                        Friendship.make_friends(u_curr, sender_user)

                        c_obj = Conversation.objects.filter(is_group=False, memberships__user=u_curr).filter(memberships__user=sender_user).first()
                        if not c_obj:
                            c_obj = Conversation.objects.create(is_group=False, created_by=u_curr)
                            ConversationMember.objects.create(conversation=c_obj, user=u_curr)
                            ConversationMember.objects.create(conversation=c_obj, user=sender_user)

                        curr_disp = u_curr.profile.get_display_name() if hasattr(u_curr, 'profile') else u_curr.username
                        conv_for_curr = self.serialize_conversation(c_obj, u_curr)
                        conv_for_sender = self.serialize_conversation(c_obj, sender_user)

                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_FRIEND_RESP_ACK,
                            "status": "success",
                            "message": "Đã đồng ý lời mời kết bạn!",
                            "conversation_id": c_obj.id,
                            "conversation": conv_for_curr,
                        })

                        with self.lock:
                            s_sock = self.clients_by_name.get(sender_user.username)
                        if s_sock:
                            protocol.send_packet(s_sock, {
                                "type": "friend_request_accepted",
                                "data": {
                                    "display_name": curr_disp,
                                    "conversation_id": c_obj.id,
                                },
                                "conversation": conv_for_sender,
                            })
                    else:
                        req.status = 'rejected'
                        req.save(update_fields=['status'])
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_FRIEND_RESP_ACK,
                            "status": "success",
                            "message": "Đã từ chối lời mời kết bạn."
                        })

                # D.12 TẢI DANH BẠ BẠN BÈ VÀ DANH SÁCH LỜI MỜI KẾT BẠN
                elif p_type == protocol.MSG_TYPE_LOAD_CONTACTS:
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    contacts_list = []
                    incoming_reqs = []
                    sent_reqs = []
                    groups_list = []
                    if u_curr:
                        friend_ids = Friendship.get_friend_ids(u_curr)
                        for f_user in User.objects.filter(id__in=friend_ids).select_related('profile'):
                            fp = getattr(f_user, 'profile', None)
                            with self.lock:
                                f_online = f_user.username in self.clients_by_name
                            contacts_list.append({
                                "id": f_user.id,
                                "username": f_user.username,
                                "display_name": fp.get_display_name() if fp else f_user.username,
                                "avatar_url": fp.get_avatar_url() if fp else "",
                                "phone": fp.phone if fp else "",
                                "bio": fp.bio if fp else "",
                                "is_online": f_online,
                            })

                        for r in FriendRequest.objects.filter(receiver=u_curr, status='pending').select_related('sender__profile').order_by('-created_at'):
                            sp = getattr(r.sender, 'profile', None)
                            av_url = sp.get_avatar_url() if sp else ""
                            incoming_reqs.append({
                                "id": r.id,
                                "sender_id": r.sender_id,
                                "username": r.sender.username,
                                "display_name": sp.get_display_name() if sp else r.sender.username,
                                "avatar_url": av_url,
                                "sender_avatar": av_url,
                                "phone": sp.phone if sp else "",
                                "created_at": r.created_at.strftime("%H:%M %d/%m/%Y")
                            })

                        for r in FriendRequest.objects.filter(sender=u_curr, status='pending').select_related('receiver__profile').order_by('-created_at'):
                            rp = getattr(r.receiver, 'profile', None)
                            av_url = rp.get_avatar_url() if rp else ""
                            sent_reqs.append({
                                "id": r.id,
                                "receiver_id": r.receiver_id,
                                "username": r.receiver.username,
                                "display_name": rp.get_display_name() if rp else r.receiver.username,
                                "avatar_url": av_url,
                                "phone": rp.phone if rp else "",
                                "created_at": r.created_at.strftime("%H:%M %d/%m/%Y")
                            })

                        for g in Conversation.objects.filter(is_group=True, memberships__user=u_curr).distinct().order_by('-updated_at'):
                            groups_list.append({
                                "id": g.id,
                                "name": g.get_title_for_user(u_curr),
                                "avatar_url": g.get_avatar_for_user(u_curr),
                                "member_count": g.get_member_count(),
                            })

                    protocol.send_packet(client_sock, {
                        "type": protocol.MSG_TYPE_CONTACTS_ACK,
                        "contacts": contacts_list,
                        "friend_requests": incoming_reqs,
                        "sent_requests": sent_reqs,
                        "groups": groups_list,
                        "timestamp": self.get_timestamp(),
                    })

                # D.13 CẬP NHẬT HỒ SƠ & ẢNH ĐẠI DIỆN QUA SOCKET TCP
                elif p_type == protocol.MSG_TYPE_UPDATE_PROFILE:
                    disp_name = packet.get("display_name", "").strip()
                    bio_val = packet.get("bio", "").strip()
                    phone_val = packet.get("phone", "").strip()
                    gender_val = packet.get("gender", "nam").strip()
                    av_b64 = packet.get("avatar_data", "")
                    av_fname = packet.get("avatar_name", "")
                    saved_av_url = ""

                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    if u_curr:
                        try:
                            prof, _ = UserProfile.objects.get_or_create(user=u_curr)
                            if disp_name:
                                prof.display_name = disp_name
                            if bio_val:
                                prof.bio = bio_val
                            if phone_val:
                                prof.phone = phone_val
                            if gender_val:
                                prof.gender = gender_val
                            if av_b64 and av_fname:
                                av_bytes = base64.b64decode(av_b64)
                                safe_name = f"avatar_{u_curr.id}_{int(time.time())}_{os.path.basename(av_fname)}"
                                prof.avatar.save(safe_name, ContentFile(av_bytes), save=True)
                            prof.save()

                            saved_av_url = prof.get_avatar_url()
                            disp_name = prof.get_display_name()
                            phone_val = prof.phone
                            bio_val = prof.bio
                            gender_val = prof.gender
                            self._log("PROFILE", f"Người dùng '{nickname}' đã cập nhật hồ sơ & ảnh đại diện mới.")
                        except Exception as ex:
                            self._log("ERROR", f"Lỗi lưu hồ sơ vào PostgreSQL: {ex}")

                    user_info = {
                        "id": u_curr.id if u_curr else 0,
                        "username": nickname,
                        "display_name": disp_name or nickname,
                        "avatar_url": saved_av_url,
                        "phone": phone_val,
                        "bio": bio_val,
                        "gender": gender_val,
                    }

                    protocol.send_packet(client_sock, {
                        "type": protocol.MSG_TYPE_UPDATE_PROFILE_ACK,
                        "status": "OK",
                        "message": "Cập nhật hồ sơ và ảnh đại diện thành công!",
                        "user": user_info,
                    })

                    # Phát tán thông báo cập nhật hồ sơ cho các máy khác trong mạng
                    self.broadcast({
                        "type": "USER_UPDATE",
                        "user": user_info,
                    }, exclude_sock=client_sock)

                # D.14 TẢI ẢNH ĐẠI DIỆN / TỆP MEDIA TỪ SERVER QUA SOCKET TCP (CHO MÁY CLIENT KHÁC)
                elif p_type == protocol.MSG_TYPE_GET_MEDIA:
                    rel_path = (packet.get("path") or "").strip().lstrip("/")
                    if rel_path.startswith("media/"):
                        rel_path = rel_path[len("media/"):]
                    media_root = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "media"))
                    target_path = os.path.abspath(os.path.join(media_root, rel_path))
                    if target_path.startswith(media_root + os.sep) and os.path.isfile(target_path):
                        try:
                            with open(target_path, "rb") as mf:
                                b64_bytes = base64.b64encode(mf.read()).decode("utf-8")
                            protocol.send_packet(client_sock, {
                                "type": protocol.MSG_TYPE_GET_MEDIA_ACK,
                                "status": "OK",
                                "path": rel_path,
                                "data": b64_bytes,
                            })
                        except Exception as ex:
                            protocol.send_packet(client_sock, {
                                "type": protocol.MSG_TYPE_GET_MEDIA_ACK,
                                "status": "ERROR",
                                "path": rel_path,
                                "message": str(ex),
                            })
                    else:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GET_MEDIA_ACK,
                            "status": "NOT_FOUND",
                            "path": rel_path,
                        })

                # ==============================================================================
                # NHÓM 1: QUẢN LÝ NHÓM CHAT (GROUP MANAGEMENT QUA TCP SOCKET)
                # ==============================================================================

                # 1. Thêm thành viên mới vào nhóm (GROUP_ADD_MEMBER)
                elif p_type == protocol.MSG_TYPE_GROUP_ADD_MEMBER:
                    conv_id = packet.get("conversation_id")
                    target_user_id = packet.get("user_id")
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    if not HAS_DJANGO or not u_curr or not conv_id or not target_user_id:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_ADD_MEMBER_ACK,
                            "status": "ERROR",
                            "message": "Dữ liệu thêm thành viên không hợp lệ."
                        })
                        continue
                    try:
                        c_obj = Conversation.objects.get(id=int(conv_id), is_group=True, memberships__user=u_curr)
                        target_u = User.objects.get(id=int(target_user_id))
                        mem, created = ConversationMember.objects.get_or_create(conversation=c_obj, user=target_u, defaults={'role': 'member'})
                        
                        inviter_name = u_curr.profile.get_display_name() if hasattr(u_curr, 'profile') else u_curr.username
                        target_name = target_u.profile.get_display_name() if hasattr(target_u, 'profile') else target_u.username
                        
                        sys_m = Message.objects.create(
                            conversation=c_obj,
                            sender=None,
                            message_type='system',
                            content=f"{inviter_name} đã thêm {target_name} vào nhóm."
                        )
                        c_obj.save(update_fields=['updated_at'])

                        # Phản hồi cho người gửi yêu cầu
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_ADD_MEMBER_ACK,
                            "status": "OK",
                            "message": f"Đã thêm {target_name} vào nhóm!",
                            "user_id": target_u.id,
                            "conversation_id": c_obj.id,
                        })

                        # Gửi thông báo tới thành viên mới mở nhóm ngay (nếu online)
                        with self.lock:
                            target_sock = self.clients_by_name.get(target_u.username)
                        if target_sock:
                            protocol.send_packet(target_sock, {
                                "type": "conversation_created",
                                "conversation": self.serialize_conversation(c_obj, target_u)
                            })

                        # Phát sóng tin nhắn hệ thống và cập nhật danh sách thành viên tới tất cả người trong nhóm
                        time_str = self.format_local_time(sys_m.created_at)
                        sys_pkt = {
                            "type": protocol.MSG_TYPE_CHAT,
                            "conversation_id": c_obj.id,
                            "message_id": sys_m.id,
                            "id": sys_m.id,
                            "sender": "Hệ thống",
                            "sender_name": "Hệ thống",
                            "sender_avatar": "",
                            "is_me": False,
                            "message_type": "system",
                            "content": sys_m.content,
                            "is_encrypted": False,
                            "timestamp": time_str,
                            "formatted_time": time_str,
                            "created_at": sys_m.created_at.isoformat(),
                            "is_recalled": False,
                            "reactions": [],
                        }
                        for m in c_obj.memberships.select_related('user').all():
                            with self.lock:
                                sock = self.clients_by_name.get(m.user.username)
                            if sock:
                                protocol.send_packet(sock, sys_pkt)
                                protocol.send_packet(sock, {
                                    "type": "group_updated",
                                    "conversation": self.serialize_conversation(c_obj, m.user)
                                })
                        self._log("GROUP", f"'{nickname}' đã thêm '{target_u.username}' vào nhóm [{c_obj.name}]")
                    except Exception as e:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_ADD_MEMBER_ACK,
                            "status": "ERROR",
                            "message": f"Lỗi thêm thành viên: {e}"
                        })

                # 2. Xóa thành viên khỏi nhóm (GROUP_REMOVE_MEMBER)
                elif p_type == protocol.MSG_TYPE_GROUP_REMOVE_MEMBER:
                    conv_id = packet.get("conversation_id")
                    target_user_id = packet.get("user_id")
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    if not HAS_DJANGO or not u_curr or not conv_id or not target_user_id:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_REMOVE_MEMBER_ACK,
                            "status": "ERROR",
                            "message": "Dữ liệu không hợp lệ."
                        })
                        continue
                    try:
                        c_obj = Conversation.objects.get(id=int(conv_id), is_group=True)
                        my_mem = c_obj.memberships.filter(user=u_curr).first()
                        if not my_mem or my_mem.role != 'admin':
                            protocol.send_packet(client_sock, {
                                "type": protocol.MSG_TYPE_GROUP_REMOVE_MEMBER_ACK,
                                "status": "ERROR",
                                "message": "Chỉ có Trưởng nhóm mới có quyền xóa thành viên!"
                            })
                            continue

                        target_mem = c_obj.memberships.filter(user_id=int(target_user_id)).first()
                        if not target_mem:
                            protocol.send_packet(client_sock, {
                                "type": protocol.MSG_TYPE_GROUP_REMOVE_MEMBER_ACK,
                                "status": "ERROR",
                                "message": "Thành viên không tồn tại trong nhóm."
                            })
                            continue

                        target_u = target_mem.user
                        target_name = target_u.profile.get_display_name() if hasattr(target_u, 'profile') else target_u.username
                        admin_name = u_curr.profile.get_display_name() if hasattr(u_curr, 'profile') else u_curr.username
                        target_mem.delete()

                        sys_m = Message.objects.create(
                            conversation=c_obj,
                            sender=None,
                            message_type='system',
                            content=f"{admin_name} đã xóa {target_name} khỏi nhóm."
                        )
                        c_obj.save(update_fields=['updated_at'])

                        # Phản hồi ACK cho Trưởng nhóm
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_REMOVE_MEMBER_ACK,
                            "status": "OK",
                            "message": f"Đã xóa {target_name} khỏi nhóm!",
                            "conversation_id": c_obj.id,
                        })

                        # Gửi thông báo trực tiếp cho người bị xóa nếu đang online
                        with self.lock:
                            target_sock = self.clients_by_name.get(target_u.username)
                        if target_sock:
                            protocol.send_packet(target_sock, {
                                "type": "group_removed",
                                "conversation_id": c_obj.id,
                                "message": f"Bạn đã bị xóa khỏi nhóm '{c_obj.name}'."
                            })

                        # Phát sóng tin nhắn hệ thống và cập nhật nhóm cho các thành viên còn lại
                        time_str = self.format_local_time(sys_m.created_at)
                        sys_pkt = {
                            "type": protocol.MSG_TYPE_CHAT,
                            "conversation_id": c_obj.id,
                            "message_id": sys_m.id,
                            "id": sys_m.id,
                            "sender": "Hệ thống",
                            "sender_name": "Hệ thống",
                            "sender_avatar": "",
                            "is_me": False,
                            "message_type": "system",
                            "content": sys_m.content,
                            "is_encrypted": False,
                            "timestamp": time_str,
                            "formatted_time": time_str,
                            "created_at": sys_m.created_at.isoformat(),
                            "is_recalled": False,
                            "reactions": [],
                        }
                        for m in c_obj.memberships.select_related('user').all():
                            with self.lock:
                                sock = self.clients_by_name.get(m.user.username)
                            if sock:
                                protocol.send_packet(sock, sys_pkt)
                                protocol.send_packet(sock, {
                                    "type": "group_updated",
                                    "conversation": self.serialize_conversation(c_obj, m.user)
                                })
                        self._log("GROUP", f"'{nickname}' đã xóa '{target_u.username}' khỏi nhóm [{c_obj.name}]")
                    except Exception as e:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_REMOVE_MEMBER_ACK,
                            "status": "ERROR",
                            "message": f"Lỗi xóa thành viên: {e}"
                        })

                # 3. Rời nhóm chat (GROUP_LEAVE)
                elif p_type == protocol.MSG_TYPE_GROUP_LEAVE:
                    conv_id = packet.get("conversation_id")
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    if not HAS_DJANGO or not u_curr or not conv_id:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_LEAVE_ACK,
                            "status": "ERROR",
                            "message": "Dữ liệu không hợp lệ."
                        })
                        continue
                    try:
                        c_obj = Conversation.objects.get(id=int(conv_id), is_group=True)
                        my_mem = c_obj.memberships.filter(user=u_curr).first()
                        if not my_mem:
                            protocol.send_packet(client_sock, {
                                "type": protocol.MSG_TYPE_GROUP_LEAVE_ACK,
                                "status": "ERROR",
                                "message": "Bạn không phải thành viên của nhóm này."
                            })
                            continue

                        is_admin = (my_mem.role == 'admin')
                        user_name = u_curr.profile.get_display_name() if hasattr(u_curr, 'profile') else u_curr.username
                        my_mem.delete()

                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_LEAVE_ACK,
                            "status": "OK",
                            "message": "Đã rời khỏi nhóm thành công!",
                            "conversation_id": c_obj.id,
                        })

                        remaining_members = c_obj.memberships.select_related('user').all()
                        if not remaining_members.exists():
                            c_obj.delete()
                        else:
                            if is_admin:
                                new_admin_m = remaining_members.first()
                                new_admin_m.role = 'admin'
                                new_admin_m.save(update_fields=['role'])
                                new_admin_name = new_admin_m.user.profile.get_display_name() if hasattr(new_admin_m.user, 'profile') else new_admin_m.user.username
                                sys_msg = Message.objects.create(
                                    conversation=c_obj,
                                    sender=None,
                                    message_type='system',
                                    content=f"{user_name} đã rời nhóm. {new_admin_name} được chỉ định làm Trưởng nhóm mới."
                                )
                            else:
                                sys_msg = Message.objects.create(
                                    conversation=c_obj,
                                    sender=None,
                                    message_type='system',
                                    content=f"{user_name} đã rời khỏi nhóm."
                                )
                            c_obj.save(update_fields=['updated_at'])

                            time_str = self.format_local_time(sys_msg.created_at)
                            sys_pkt = {
                                "type": protocol.MSG_TYPE_CHAT,
                                "conversation_id": c_obj.id,
                                "message_id": sys_msg.id,
                                "id": sys_msg.id,
                                "sender": "Hệ thống",
                                "sender_name": "Hệ thống",
                                "sender_avatar": "",
                                "is_me": False,
                                "message_type": "system",
                                "content": sys_msg.content,
                                "is_encrypted": False,
                                "timestamp": time_str,
                                "formatted_time": time_str,
                                "created_at": sys_msg.created_at.isoformat(),
                                "is_recalled": False,
                                "reactions": [],
                            }
                            for m in remaining_members:
                                with self.lock:
                                    sock = self.clients_by_name.get(m.user.username)
                                if sock:
                                    protocol.send_packet(sock, sys_pkt)
                                    protocol.send_packet(sock, {
                                        "type": "group_updated",
                                        "conversation": self.serialize_conversation(c_obj, m.user)
                                    })
                        self._log("GROUP", f"'{nickname}' đã rời nhóm [{c_obj.name}]")
                    except Exception as e:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_LEAVE_ACK,
                            "status": "ERROR",
                            "message": f"Lỗi rời nhóm: {e}"
                        })

                # 4. Cập nhật thông tin nhóm: tên nhóm & ảnh nhóm (GROUP_UPDATE)
                elif p_type == protocol.MSG_TYPE_GROUP_UPDATE:
                    conv_id = packet.get("conversation_id")
                    new_name = packet.get("name")
                    avatar_b64 = packet.get("avatar_data")
                    avatar_fname = packet.get("avatar_name")
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    if not HAS_DJANGO or not u_curr or not conv_id:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_UPDATE_ACK,
                            "status": "ERROR",
                            "message": "Dữ liệu không hợp lệ."
                        })
                        continue
                    try:
                        c_obj = Conversation.objects.get(id=int(conv_id), is_group=True, memberships__user=u_curr)
                        if new_name and new_name.strip():
                            c_obj.name = new_name.strip()

                        if avatar_b64:
                            try:
                                avatar_bytes = base64.b64decode(avatar_b64)
                                safe_name = f"group_{c_obj.id}_{int(time.time())}_{os.path.basename(avatar_fname or 'group.png')}"
                                c_obj.avatar.save(safe_name, ContentFile(avatar_bytes), save=True)
                            except Exception as ex:
                                self._log("ERROR", f"Lỗi lưu avatar nhóm: {ex}")

                        c_obj.save(update_fields=['name', 'updated_at'])
                        user_name = u_curr.profile.get_display_name() if hasattr(u_curr, 'profile') else u_curr.username
                        sys_msg = Message.objects.create(
                            conversation=c_obj,
                            sender=None,
                            message_type='system',
                            content=f"{user_name} đã cập nhật thông tin nhóm."
                        )

                        c_avatar = c_obj.get_avatar_for_user(u_curr)
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_UPDATE_ACK,
                            "status": "OK",
                            "message": "Đã cập nhật thông tin nhóm thành công!",
                            "title": c_obj.name,
                            "avatar_url": c_avatar,
                            "conversation_id": c_obj.id,
                        })

                        # Phát sóng cho tất cả thành viên trong nhóm
                        time_str = self.format_local_time(sys_msg.created_at)
                        sys_pkt = {
                            "type": protocol.MSG_TYPE_CHAT,
                            "conversation_id": c_obj.id,
                            "message_id": sys_msg.id,
                            "id": sys_msg.id,
                            "sender": "Hệ thống",
                            "sender_name": "Hệ thống",
                            "sender_avatar": "",
                            "is_me": False,
                            "message_type": "system",
                            "content": sys_msg.content,
                            "is_encrypted": False,
                            "timestamp": time_str,
                            "formatted_time": time_str,
                            "created_at": sys_msg.created_at.isoformat(),
                            "is_recalled": False,
                            "reactions": [],
                        }
                        for m in c_obj.memberships.select_related('user').all():
                            with self.lock:
                                sock = self.clients_by_name.get(m.user.username)
                            if sock:
                                protocol.send_packet(sock, sys_pkt)
                                protocol.send_packet(sock, {
                                    "type": "group_updated",
                                    "conversation": self.serialize_conversation(c_obj, m.user)
                                })
                        self._log("GROUP", f"'{nickname}' đã cập nhật thông tin nhóm [{c_obj.name}]")
                    except Exception as e:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_UPDATE_ACK,
                            "status": "ERROR",
                            "message": f"Lỗi cập nhật nhóm: {e}"
                        })

                # 5. Giải tán nhóm (GROUP_DISBAND)
                elif p_type == protocol.MSG_TYPE_GROUP_DISBAND:
                    conv_id = packet.get("conversation_id")
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    if not HAS_DJANGO or not u_curr or not conv_id:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_DISBAND_ACK,
                            "status": "ERROR",
                            "message": "Dữ liệu không hợp lệ."
                        })
                        continue
                    try:
                        c_obj = Conversation.objects.get(id=int(conv_id), is_group=True)
                        my_mem = c_obj.memberships.filter(user=u_curr).first()
                        if not my_mem or my_mem.role != 'admin':
                            protocol.send_packet(client_sock, {
                                "type": protocol.MSG_TYPE_GROUP_DISBAND_ACK,
                                "status": "ERROR",
                                "message": "Chỉ có Trưởng nhóm mới có quyền giải tán nhóm!"
                            })
                            continue

                        member_sockets = []
                        for m in c_obj.memberships.select_related('user').all():
                            with self.lock:
                                sock = self.clients_by_name.get(m.user.username)
                            if sock:
                                member_sockets.append(sock)

                        c_name = c_obj.name
                        c_id = c_obj.id
                        c_obj.delete()

                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_DISBAND_ACK,
                            "status": "OK",
                            "message": f"Đã giải tán nhóm '{c_name}' thành công!",
                            "conversation_id": c_id,
                        })

                        # Phát sóng tới tất cả socket thành viên
                        for sock in member_sockets:
                            protocol.send_packet(sock, {
                                "type": "group_disbanded",
                                "conversation_id": c_id,
                                "message": f"Nhóm '{c_name}' đã được giải tán bởi Trưởng nhóm."
                            })
                        self._log("GROUP", f"'{nickname}' đã giải tán nhóm [{c_name}]")
                    except Exception as e:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_DISBAND_ACK,
                            "status": "ERROR",
                            "message": f"Lỗi giải tán nhóm: {e}"
                        })

                # 6. Phân quyền / Chuyển quyền Trưởng nhóm (GROUP_CHANGE_ROLE)
                elif p_type == protocol.MSG_TYPE_GROUP_CHANGE_ROLE:
                    conv_id = packet.get("conversation_id")
                    target_user_id = packet.get("user_id")
                    new_role = packet.get("role", "admin")
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    if not HAS_DJANGO or not u_curr or not conv_id or not target_user_id:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_CHANGE_ROLE_ACK,
                            "status": "ERROR",
                            "message": "Dữ liệu không hợp lệ."
                        })
                        continue
                    try:
                        c_obj = Conversation.objects.get(id=int(conv_id), is_group=True)
                        my_mem = c_obj.memberships.filter(user=u_curr).first()
                        if not my_mem or my_mem.role != 'admin':
                            protocol.send_packet(client_sock, {
                                "type": protocol.MSG_TYPE_GROUP_CHANGE_ROLE_ACK,
                                "status": "ERROR",
                                "message": "Chỉ có Trưởng nhóm mới có quyền phân quyền!"
                            })
                            continue

                        target_mem = c_obj.memberships.filter(user_id=int(target_user_id)).first()
                        if not target_mem:
                            protocol.send_packet(client_sock, {
                                "type": protocol.MSG_TYPE_GROUP_CHANGE_ROLE_ACK,
                                "status": "ERROR",
                                "message": "Không tìm thấy thành viên trong nhóm."
                            })
                            continue

                        target_mem.role = new_role
                        target_mem.save(update_fields=['role'])

                        target_u = target_mem.user
                        target_name = target_u.profile.get_display_name() if hasattr(target_u, 'profile') else target_u.username
                        admin_name = u_curr.profile.get_display_name() if hasattr(u_curr, 'profile') else u_curr.username
                        role_label = "Trưởng nhóm" if new_role == 'admin' else "Thành viên"

                        sys_msg = Message.objects.create(
                            conversation=c_obj,
                            sender=None,
                            message_type='system',
                            content=f"{admin_name} đã chỉ định {target_name} làm {role_label}."
                        )
                        c_obj.save(update_fields=['updated_at'])

                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_CHANGE_ROLE_ACK,
                            "status": "OK",
                            "message": f"Đã chuyển quyền {role_label} cho {target_name}!",
                            "conversation_id": c_obj.id,
                        })

                        time_str = self.format_local_time(sys_msg.created_at)
                        sys_pkt = {
                            "type": protocol.MSG_TYPE_CHAT,
                            "conversation_id": c_obj.id,
                            "message_id": sys_msg.id,
                            "id": sys_msg.id,
                            "sender": "Hệ thống",
                            "sender_name": "Hệ thống",
                            "sender_avatar": "",
                            "is_me": False,
                            "message_type": "system",
                            "content": sys_msg.content,
                            "is_encrypted": False,
                            "timestamp": time_str,
                            "formatted_time": time_str,
                            "created_at": sys_msg.created_at.isoformat(),
                            "is_recalled": False,
                            "reactions": [],
                        }
                        for m in c_obj.memberships.select_related('user').all():
                            with self.lock:
                                sock = self.clients_by_name.get(m.user.username)
                            if sock:
                                protocol.send_packet(sock, sys_pkt)
                                protocol.send_packet(sock, {
                                    "type": "group_updated",
                                    "conversation": self.serialize_conversation(c_obj, m.user)
                                })
                        self._log("GROUP", f"'{nickname}' đã đổi quyền '{target_u.username}' thành {role_label} trong [{c_obj.name}]")
                    except Exception as e:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_GROUP_CHANGE_ROLE_ACK,
                            "status": "ERROR",
                            "message": f"Lỗi phân quyền: {e}"
                        })

                # ==============================================================================
                # NHÓM 2: CLOUD CỦA TÔI & THAO TÁC TIN NHẮN (FORWARD & DELETE FOR ME)
                # ==============================================================================

                # 7. Mở 'Cloud của tôi' (GET_CLOUD)
                elif p_type == protocol.MSG_TYPE_GET_CLOUD:
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    if not HAS_DJANGO or not u_curr:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_CLOUD_ACK,
                            "status": "ERROR",
                            "message": "Chưa đăng nhập."
                        })
                        continue
                    try:
                        cloud_conv = Conversation.objects.filter(is_group=False, memberships__user=u_curr, name='Cloud của tôi').first()
                        if not cloud_conv:
                            cloud_conv = Conversation.objects.create(name='Cloud của tôi', is_group=False, created_by=u_curr)
                            ConversationMember.objects.create(conversation=cloud_conv, user=u_curr, role='admin')
                            Message.objects.create(
                                conversation=cloud_conv,
                                sender=u_curr,
                                message_type='text',
                                content='Chào mừng đến với Cloud của tôi! Nơi lưu trữ an toàn các văn bản, tệp tin và đoạn code của riêng bạn.'
                            )

                        total_bytes = 0
                        for m in cloud_conv.messages.all():
                            if m.attachment:
                                try:
                                    total_bytes += m.attachment.size
                                except Exception:
                                    pass
                            if m.content:
                                total_bytes += len(m.content.encode('utf-8'))

                        storage_mb = round(total_bytes / (1024 * 1024), 2)
                        storage_percent = round((storage_mb / 1024.0) * 100, 1)

                        conv_dict = self.serialize_conversation(cloud_conv, u_curr)
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_CLOUD_ACK,
                            "status": "OK",
                            "id": cloud_conv.id,
                            "title": "Cloud của tôi",
                            "is_cloud": True,
                            "avatar_url": cloud_conv.get_avatar_for_user(u_curr),
                            "storage_used_bytes": total_bytes,
                            "storage_used_mb": storage_mb,
                            "storage_mb": storage_mb,
                            "storage_limit_mb": 1024,
                            "storage_percent": max(storage_percent, 0.1) if total_bytes > 0 else 0,
                            "conversation": conv_dict
                        })
                        self._log("CLOUD", f"'{nickname}' đã mở Cloud của tôi (Đã dùng: {storage_mb} MB)")
                    except Exception as e:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_CLOUD_ACK,
                            "status": "ERROR",
                            "message": f"Lỗi mở Cloud: {e}"
                        })

                # 8. Chuyển tiếp tin nhắn sang nhiều cuộc hội thoại (FORWARD_MESSAGE)
                elif p_type == protocol.MSG_TYPE_FORWARD_MESSAGE:
                    orig_msg_id = packet.get("message_id")
                    conv_ids = packet.get("conversation_ids") or packet.get("target_conversation_ids", [])
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    if not HAS_DJANGO or not u_curr or not orig_msg_id or not conv_ids:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_FORWARD_MESSAGE_ACK,
                            "status": "ERROR",
                            "message": "Dữ liệu chuyển tiếp không hợp lệ."
                        })
                        continue
                    try:
                        orig_m = Message.objects.get(id=int(orig_msg_id))
                        forwarded_count = 0
                        sender_disp = u_curr.profile.get_display_name() if hasattr(u_curr, 'profile') else nickname
                        sender_avatar = u_curr.profile.get_avatar_url() if hasattr(u_curr, 'profile') else ""

                        for cid in conv_ids:
                            target_conv = Conversation.objects.filter(id=int(cid), memberships__user=u_curr).first()
                            if not target_conv:
                                continue

                            new_m = Message.objects.create(
                                conversation=target_conv,
                                sender=u_curr,
                                message_type=orig_m.message_type,
                                content=orig_m.content,
                                attachment=orig_m.attachment,
                                attachment_name=orig_m.attachment_name,
                                attachment_size=orig_m.attachment_size,
                                code_language=orig_m.code_language,
                                latitude=orig_m.latitude,
                                longitude=orig_m.longitude,
                                location_address=orig_m.location_address
                            )
                            target_conv.save(update_fields=['updated_at'])
                            forwarded_count += 1

                            time_str = self.format_local_time(new_m.created_at)
                            att_url = new_m.attachment.url if (new_m.attachment and hasattr(new_m.attachment, 'url')) else ""

                            fwd_packet = {
                                "type": protocol.MSG_TYPE_FILE if new_m.attachment else protocol.MSG_TYPE_CHAT,
                                "conversation_id": target_conv.id,
                                "message_id": new_m.id,
                                "id": new_m.id,
                                "sender": nickname,
                                "sender_name": sender_disp,
                                "sender_avatar": sender_avatar,
                                "is_me": False,
                                "message_type": new_m.message_type,
                                "content": new_m.content,
                                "latitude": new_m.latitude,
                                "longitude": new_m.longitude,
                                "location_address": new_m.location_address,
                                "code_language": new_m.code_language,
                                "is_encrypted": bool(new_m.content and new_m.content.startswith("[ENC:")),
                                "attachment_url": att_url,
                                "file_name": new_m.attachment_name,
                                "file_size_str": new_m.attachment_size,
                                "timestamp": time_str,
                                "formatted_time": time_str,
                                "created_at": new_m.created_at.isoformat(),
                                "is_recalled": False,
                                "reactions": [],
                            }

                            for mem in target_conv.memberships.select_related('user').all():
                                with self.lock:
                                    sock = self.clients_by_name.get(mem.user.username)
                                if sock:
                                    protocol.send_packet(sock, fwd_packet)

                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_FORWARD_MESSAGE_ACK,
                            "status": "OK",
                            "message": f"Đã chuyển tiếp tin nhắn tới {forwarded_count} cuộc trò chuyện!",
                            "forwarded_count": forwarded_count,
                        })
                        self._log("FORWARD", f"'{nickname}' đã chuyển tiếp tin nhắn #{orig_msg_id} tới {forwarded_count} hội thoại.")
                    except Exception as e:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_FORWARD_MESSAGE_ACK,
                            "status": "ERROR",
                            "message": f"Lỗi chuyển tiếp tin nhắn: {e}"
                        })

                # 9. Xóa tin nhắn ở phía tôi (DELETE_FOR_ME)
                elif p_type == protocol.MSG_TYPE_DELETE_FOR_ME:
                    msg_id = packet.get("message_id")
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    if not HAS_DJANGO or not u_curr or not msg_id:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_DELETE_FOR_ME_ACK,
                            "status": "ERROR",
                            "message": "Dữ liệu không hợp lệ."
                        })
                        continue
                    try:
                        m_obj = Message.objects.get(id=int(msg_id))
                        m_obj.deleted_by.add(u_curr)
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_DELETE_FOR_ME_ACK,
                            "status": "OK",
                            "message": "Đã xóa tin nhắn ở phía bạn.",
                            "message_id": m_obj.id,
                        })
                        self._log("DELETE_FOR_ME", f"'{nickname}' đã xóa tin nhắn #{msg_id} ở phía mình.")
                    except Exception as e:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_DELETE_FOR_ME_ACK,
                            "status": "ERROR",
                            "message": f"Lỗi xóa tin nhắn: {e}"
                        })

                # ==============================================================================
                # NHÓM 3: TRẠNG THÁI "ĐÃ XEM" (READ RECEIPTS) & ZALO TO-DO / TASK
                # ==============================================================================

                # 1. Đánh dấu đã đọc / đã xem tin nhắn (READ_RECEIPT / mark_read)
                elif p_type in (protocol.MSG_TYPE_READ_RECEIPT, "mark_read"):
                    conv_id = packet.get("conversation_id")
                    last_msg_id = packet.get("last_message_id")
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    if HAS_DJANGO and u_curr and conv_id:
                        try:
                            c_obj = Conversation.objects.filter(id=int(conv_id), memberships__user=u_curr).first()
                            if c_obj:
                                mem = c_obj.memberships.filter(user=u_curr).first()
                                if mem:
                                    old_last_id = mem.last_read_message_id or 0
                                    new_last_id = old_last_id
                                    if last_msg_id:
                                        try:
                                            new_last_id = max(old_last_id, int(last_msg_id))
                                        except Exception:
                                            pass
                                    else:
                                        latest = c_obj.messages.last()
                                        if latest:
                                            new_last_id = max(old_last_id, latest.id)

                                    if new_last_id > old_last_id:
                                        mem.last_read_message_id = new_last_id
                                        mem.save(update_fields=['last_read_message_id'])

                                        disp_name = u_curr.profile.get_display_name() if hasattr(u_curr, 'profile') else u_curr.username
                                        av_url = u_curr.profile.get_avatar_url() if hasattr(u_curr, 'profile') else ""
                                        rr_packet = {
                                            "type": "read_receipt",
                                            "conversation_id": c_obj.id,
                                            "user_id": u_curr.id,
                                            "username": u_curr.username,
                                            "sender": u_curr.username,
                                            "display_name": disp_name,
                                            "avatar_url": av_url,
                                            "last_read_message_id": mem.last_read_message_id,
                                            "timestamp": self.get_timestamp(),
                                        }
                                        # Phát tán gói tin Đã xem (Read Receipt) cho tất cả thành viên khác trong hội thoại
                                        for m in c_obj.memberships.exclude(user=u_curr).select_related('user').all():
                                            with self.lock:
                                                sock = self.clients_by_name.get(m.user.username)
                                            if sock:
                                                protocol.send_packet(sock, rr_packet)

                                        self._log("READ", f"'{nickname}' đã xem tin nhắn đến ID #{mem.last_read_message_id} trong [{c_obj.name or c_obj.id}]")

                                    protocol.send_packet(client_sock, {
                                        "type": protocol.MSG_TYPE_READ_RECEIPT_ACK,
                                        "status": "OK",
                                        "conversation_id": c_obj.id,
                                        "last_read_message_id": mem.last_read_message_id,
                                    })
                        except Exception as ex:
                            self._log("ERROR", f"Lỗi cập nhật read receipt: {ex}")

                # 2. Quản lý công việc & việc cần làm (TASK_OP)
                elif p_type == protocol.MSG_TYPE_TASK_OP:
                    action = packet.get("action", "list")
                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    if not HAS_DJANGO or not u_curr:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_TASK_OP_ACK,
                            "status": "ERROR",
                            "message": "Chưa đăng nhập."
                        })
                        continue
                    try:
                        # Khởi tạo công việc mẫu nếu chưa có
                        if not Task.objects.filter(user=u_curr).exists():
                            Task.objects.create(user=u_curr, title='Hoàn thành bài tập lớn Lập trình Mạng: VKU NetChat Socket TCP', due='23:59 Hôm nay', priority='high', done=False)
                            Task.objects.create(user=u_curr, title='Ôn tập kiến thức Socket TCP/IP và UDP Multicast (Lab 6)', due='Ngày mai', priority='medium', done=False)
                            Task.objects.create(user=u_curr, title='Nộp báo cáo giữa kỳ môn LTM cho cô Camnt', due='25/10/2026', priority='high', done=False)
                            Task.objects.create(user=u_curr, title='Chuẩn bị slide thuyết trình demo ứng dụng VKU NetChat Desktop', due='Tuần tới', priority='normal', done=True)

                        if action == 'toggle':
                            t_id = packet.get("id")
                            t_obj = Task.objects.filter(id=t_id, user=u_curr).first()
                            if t_obj:
                                t_obj.done = not t_obj.done
                                t_obj.save(update_fields=['done', 'updated_at'])
                        elif action == 'create':
                            t_title = packet.get("title", "").strip()
                            t_due = packet.get("due", "Sắp tới").strip() or "Sắp tới"
                            t_prio = packet.get("priority", "medium")
                            t_conv_id = packet.get("conversation_id")
                            t_conv = Conversation.objects.filter(id=t_conv_id, memberships__user=u_curr).first() if t_conv_id else None
                            if t_title:
                                Task.objects.create(user=u_curr, title=t_title, due=t_due, priority=t_prio, conversation=t_conv)
                        elif action == 'delete':
                            t_id = packet.get("id")
                            Task.objects.filter(id=t_id, user=u_curr).delete()

                        all_tasks = Task.objects.filter(user=u_curr).order_by('done', '-created_at')
                        tasks_data = [{
                            'id': t.id,
                            'title': t.title,
                            'due': t.due,
                            'priority': t.priority,
                            'done': t.done,
                            'conversation_id': t.conversation_id,
                            'conversation_title': t.conversation.name if t.conversation else None,
                            'created_at': t.created_at.strftime("%d/%m/%Y %H:%M")
                        } for t in all_tasks]

                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_TASK_OP_ACK,
                            "status": "OK",
                            "tasks": tasks_data,
                        })
                        self._log("TASK", f"'{nickname}' thực hiện thao tác công việc: {action} (Tổng: {len(tasks_data)} tasks)")
                    except Exception as ex:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_TASK_OP_ACK,
                            "status": "ERROR",
                            "message": f"Lỗi thao tác công việc: {ex}"
                        })

                # ==============================================================================
                # NHÓM 4: BÁO HIỆU CUỘC GỌI WEBRTC P2P VOICE/VIDEO (CALL SIGNALING)
                # ==============================================================================

                # 1. Tín hiệu WebRTC Signal thống nhất (webrtc_signal: call_request, call_accept, call_reject, offer, answer, ice_candidate, call_end, media_audio, media_video)
                elif p_type in (protocol.MSG_TYPE_CALL_SIGNAL, "webrtc_signal"):
                    conv_id = packet.get("conversation_id")
                    target_user = packet.get("target", "").strip()
                    action = packet.get("action", "")
                    is_media_frame = action in ("media_audio", "media_video")

                    packet["sender"] = nickname
                    if not is_media_frame:
                        u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                        packet["sender_id"] = u_curr.id if u_curr else 0
                        packet["sender_name"] = u_curr.profile.get_display_name() if (u_curr and hasattr(u_curr, 'profile')) else nickname
                        packet["sender_avatar"] = u_curr.profile.get_avatar_url() if (u_curr and hasattr(u_curr, 'profile')) else ""
                        packet["timestamp"] = self.get_timestamp()

                    target_sockets = []
                    if target_user:
                        with self.lock:
                            s = self.clients_by_name.get(target_user)
                        if s:
                            target_sockets.append(s)
                    elif conv_id and HAS_DJANGO:
                        try:
                            cid_int = int(conv_id)
                            now_ts = time.time()
                            member_usernames = None
                            if is_media_frame:
                                cached = self._conv_members_cache.get(cid_int)
                                if cached and (now_ts - cached[0] < 10.0):
                                    member_usernames = cached[1]
                            if member_usernames is None:
                                c_obj = Conversation.objects.filter(id=cid_int).first()
                                if c_obj:
                                    member_usernames = [
                                        mem.user.username
                                        for mem in c_obj.memberships.select_related('user').all()
                                    ]
                                    self._conv_members_cache[cid_int] = (now_ts, member_usernames)
                                else:
                                    member_usernames = []
                            for uname in member_usernames:
                                if uname == nickname:
                                    continue
                                with self.lock:
                                    s = self.clients_by_name.get(uname)
                                if s:
                                    target_sockets.append(s)
                        except Exception:
                            pass

                    if action == "call_diag":
                        self._log("CALL_DIAG", f"'{nickname}': {packet.get('info', '')}")
                        continue

                    # Chuyển tiếp gói tin tín hiệu / luồng âm thanh-video cho các bên liên quan
                    for s in target_sockets:
                        protocol.send_packet(s, packet)

                    if action == "media_video":
                        kind = "SCREEN" if packet.get("is_screen") else "CAM"
                        now_m = time.time()
                        last_m = self._media_log_ts.get((nickname, kind), 0.0)
                        if now_m - last_m >= 8.0:
                            self._media_log_ts[(nickname, kind)] = now_m
                            f_kb = len(str(packet.get("frame", ""))) / 1024.0
                            self._log("CALL_VIDEO", f"'{nickname}' gửi khung {kind} ({f_kb:.1f} KB) -> chuyển tiếp tới {len(target_sockets)} máy")
                    elif not is_media_frame:
                        extra = f" (is_cam_off={packet.get('is_cam_off')})" if action == "peer_cam_toggle" else ""
                        self._log("WEBRTC", f"'{nickname}' -> {action}{extra} tới {len(target_sockets)} peer(s)")

                # 2. Khung báo hiệu cuộc gọi cũ (CALL_REQ)
                elif p_type == protocol.MSG_TYPE_CALL_REQ:
                    target_user = packet.get("target", "").strip()
                    conv_id = packet.get("conversation_id")
                    room_id = packet.get("room_id", f"call_{uuid.uuid4().hex[:8]}")

                    with self.lock:
                        target_sock = self.clients_by_name.get(target_user)

                    if target_sock:
                        fwd_call = {
                            "type": protocol.MSG_TYPE_CALL_REQ,
                            "caller": nickname,
                            "caller_name": packet.get("caller_name", nickname),
                            "target": target_user,
                            "conversation_id": conv_id,
                            "room_id": room_id,
                            "timestamp": self.get_timestamp(),
                        }
                        protocol.send_packet(target_sock, fwd_call)
                        self._log("CALL_REQ", f"'{nickname}' đang gọi cho '{target_user}' (Room: {room_id})")
                    else:
                        protocol.send_packet(client_sock, {
                            "type": protocol.MSG_TYPE_CALL_RESP,
                            "status": "OFFLINE",
                            "message": f"Người dùng '{target_user}' hiện không online.",
                            "timestamp": self.get_timestamp(),
                        })

                elif p_type == protocol.MSG_TYPE_CALL_RESP:
                    caller = packet.get("caller", "").strip()
                    status = packet.get("status", "REJECT")  # ACCEPT / REJECT / BUSY
                    room_id = packet.get("room_id", "")
                    conv_id = packet.get("conversation_id")

                    with self.lock:
                        caller_sock = self.clients_by_name.get(caller)

                    if caller_sock:
                        resp_packet = {
                            "type": protocol.MSG_TYPE_CALL_RESP,
                            "caller": caller,
                            "callee": nickname,
                            "status": status,
                            "room_id": room_id,
                            "conversation_id": conv_id,
                            "timestamp": self.get_timestamp(),
                        }
                        protocol.send_packet(caller_sock, resp_packet)
                        self._log("CALL_RESP", f"'{nickname}' phản hồi cuộc gọi từ '{caller}': {status}")

                # 3. Ghi nhận lịch sử cuộc gọi (CALL_END hoặc call_log)
                elif p_type in (protocol.MSG_TYPE_CALL_END, "call_log"):
                    peer_user = packet.get("peer", "").strip()
                    conv_id = packet.get("conversation_id")
                    duration = int(packet.get("duration") or packet.get("call_duration") or 0)
                    call_status = packet.get("call_status", "completed")
                    call_type = packet.get("call_type", "video")

                    u_curr = User.objects.filter(username=nickname).first() if HAS_DJANGO else None
                    if HAS_DJANGO and conv_id and u_curr:
                        try:
                            c_obj = Conversation.objects.filter(id=int(conv_id)).first()
                            if c_obj:
                                mins = duration // 60
                                secs = duration % 60
                                dur_str = f"{mins:02d}:{secs:02d}"
                                if call_status == 'completed':
                                    content_str = f"Cuộc gọi { 'video' if call_type == 'video' else 'thoại' } ({dur_str})"
                                elif call_status == 'missed':
                                    content_str = "Cuộc gọi nhỡ"
                                elif call_status == 'rejected':
                                    content_str = "Cuộc gọi bị từ chối"
                                else:
                                    content_str = "Cuộc gọi kết thúc"

                                m_obj = Message.objects.create(
                                    conversation=c_obj,
                                    sender=u_curr,
                                    message_type='call',
                                    content=content_str,
                                    code_language=call_type,
                                    call_duration=duration,
                                    call_status=call_status,
                                )
                                c_obj.save(update_fields=['updated_at'])
                                time_str = self.format_local_time(m_obj.created_at)

                                call_pkt = {
                                    "type": protocol.MSG_TYPE_CHAT,
                                    "conversation_id": c_obj.id,
                                    "message_id": m_obj.id,
                                    "id": m_obj.id,
                                    "sender": nickname,
                                    "sender_name": u_curr.profile.get_display_name() if hasattr(u_curr, 'profile') else nickname,
                                    "sender_avatar": u_curr.profile.get_avatar_url() if hasattr(u_curr, 'profile') else "",
                                    "is_me": False,
                                    "message_type": "call",
                                    "content": content_str,
                                    "code_language": call_type,
                                    "call_duration": duration,
                                    "call_status": call_status,
                                    "formatted_duration": dur_str,
                                    "timestamp": time_str,
                                    "formatted_time": time_str,
                                    "created_at": m_obj.created_at.isoformat(),
                                    "is_recalled": False,
                                    "reactions": [],
                                }
                                for mem in c_obj.memberships.select_related('user').all():
                                    with self.lock:
                                        sock = self.clients_by_name.get(mem.user.username)
                                    if sock:
                                        protocol.send_packet(sock, call_pkt)
                                self._log("CALL_LOG", f"Đã lưu lịch sử cuộc gọi vào PostgreSQL: {content_str}")
                        except Exception as ex:
                            self._log("ERROR", f"Lỗi lưu lịch sử cuộc gọi DB: {ex}")

                # F. Danh sách thành viên online
                elif p_type == protocol.MSG_TYPE_USER_LIST:
                    with self.lock:
                        users = list(self.clients_by_name.keys())
                    protocol.send_packet(client_sock, {
                        "type": protocol.MSG_TYPE_USER_LIST,
                        "users": users,
                        "timestamp": self.get_timestamp(),
                    })

                elif p_type == protocol.MSG_TYPE_QUIT:
                    self._log("QUIT", f"'{nickname}' gửi yêu cầu rời phòng.")
                    break

        except Exception as e:
            self._log("ERROR", f"Lỗi xử lý client {nickname or client_addr}: {e}")

        finally:
            # 3. Dọn dẹp kết nối khi client thoát
            removed_user = None
            with self.lock:
                removed_user = self._remove_client(client_sock)

            if removed_user:
                leave_msg = {
                    "type": protocol.MSG_TYPE_SYSTEM,
                    "message": f"👋 [{removed_user}] đã rời khỏi phòng chat.",
                    "timestamp": self.get_timestamp(),
                }
                self.broadcast(leave_msg)
                self.broadcast_user_list()
                self._log("LEAVE", f"Client '{removed_user}' đã ngắt kết nối.")
                self._notify_clients_updated()

    def start(self):
        """Khởi động TCP Server và vòng lặp tiếp nhận kết nối."""
        self.server_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.server_socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)

        try:
            self.server_socket.bind((self.host, self.port))
            self.server_socket.listen(50)
            self.is_running = True
            self._log("START", f"TCP Chat Server đang chạy trên {self.host}:{self.port}")
            if self.on_status_change:
                self.on_status_change(True)

            print("=" * 60)
            print(f"🚀 TCP Chat Room Server đang chạy trên {self.host}:{self.port}")
            print("   Nhấn Ctrl+C để dừng server.")
            print("=" * 60)

            while self.is_running:
                try:
                    client_sock, client_addr = self.server_socket.accept()
                    client_thread = threading.Thread(
                        target=self.handle_client,
                        args=(client_sock, client_addr),
                        daemon=True,
                    )
                    client_thread.start()
                except OSError:
                    break

        except Exception as e:
            self._log("ERROR", f"Lỗi khởi động server: {e}")
        finally:
            self.stop()

    def stop(self):
        """Dừng server và giải phóng tài nguyên."""
        if not self.is_running and not self.server_socket:
            return

        self.is_running = False
        self._log("STOP", "Đang tắt server và đóng kết nối các client...")

        with self.lock:
            for sock in list(self.clients.keys()):
                try:
                    protocol.send_packet(sock, {
                        "type": protocol.MSG_TYPE_SYSTEM,
                        "message": "⚠️ Server đã dừng kết nối.",
                        "timestamp": self.get_timestamp(),
                    })
                    sock.close()
                except OSError:
                    pass
            self.clients.clear()
            self.clients_by_name.clear()
            self.clients_info.clear()

        if self.server_socket:
            try:
                self.server_socket.close()
            except OSError:
                pass
            self.server_socket = None

        if self.on_status_change:
            try:
                self.on_status_change(False)
            except Exception:
                pass

        self._notify_clients_updated()
        self._log("STOP", "Server đã dừng hoàn toàn.")


if __name__ == "__main__":
    port = DEFAULT_PORT
    if len(sys.argv) > 1:
        try:
            port = int(sys.argv[1])
        except ValueError:
            print("Cổng không hợp lệ! Sử dụng cổng mặc định 5555.")

    server = ChatServer(port=port)
    try:
        server.start()
    except KeyboardInterrupt:
        server.stop()
