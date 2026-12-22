# VKU NetChat — Ứng dụng Nhắn tin & Gọi Video Desktop qua Socket TCP

Đồ án môn **Lập Trình Mạng (LTM)** — Trường ĐH CNTT & TT Việt - Hàn (VKU)  
**Nhóm thực hiện:** Phạm Huỳnh Quân (`24IT220`) & Lê Phú Bảo (`24IT018`)

---

## 1. Kiến trúc hệ thống (Client–Server 3 lớp)

```text
┌──────────────────────────────┐        TCP Socket :5555        ┌─────────────────────────────┐
│   VKU NetChat Desktop Client │  <==========================>  │  VKU NetChat Server GUI     │
│   (client_desktop.py)        │   4-Byte Length Framing (!I)   │  (server_gui.py + server.py)│
│                              │   JSON UTF-8 + AES-256-GCM     │                             │
│  • Cửa sổ PyWebView độc lập  │   64KB Chunking + SHA-256      │  • PyQt6 Server Dashboard   │
│  • Local HTTP/WS Bridge      │   WebRTC / TCP Media Relay     │  • Multi-threaded TCP       │
│  • Native Screen/Cam/Map     │   GET_MEDIA + Heartbeat RTT    │  • Live Moderation & Kick   │
└──────────────────────────────┘                                └──────────────┬──────────────┘
                                                                               │ Django ORM
                                                                               ▼
                                                                   ┌───────────────────────┐
                                                                   │ PostgreSQL (zalo_chat)│
                                                                   └───────────────────────┘
```

- **Máy Server** chạy `python3 server_gui.py` (kết nối PostgreSQL, lắng nghe cổng TCP **`5555`** trên toàn bộ mạng LAN).
- **Máy Client** chạy `python3 client_desktop.py` (mở cửa sổ Desktop độc lập bằng `pywebview`, nhập **Server IP** trong mạng LAN và cổng **`5555`** — không cần cài PostgreSQL ở máy Client).

---

## 2. Tính năng nổi bật

- **Tầng Giao thức & Mạng ([protocol.py](protocol.py), [server.py](server.py)):**
  - Giao thức TCP (`AF_INET`, `SOCK_STREAM`) đa luồng *Thread-per-Client* kèm khóa an toàn theo từng socket (`_SOCK_LOCKS`).
  - Đóng gói **Length-Prefixed Framing 4-byte (`!I`)** chống dính gói và phân mảnh TCP.
  - Mã hóa đầu cuối **E2EE AES-256-GCM** (dẫn xuất khóa SHA-256, Nonce 96-bit ngẫu nhiên).
  - Truyền tệp lớn **phân mảnh 64 KB** kèm đối soát toàn vẹn **SHA-256**.
  - **Heartbeat Ping/Pong** đo độ trễ mạng **RTT (ms)** trực tiếp và tự động kết nối lại (**Auto-Reconnect**).
  - Đồng bộ ảnh đại diện & tệp media giữa nhiều máy qua gói `GET_MEDIA` (có kiểm tra chống *Path Traversal*).
- **Nhắn tin, Nhóm chat & Tiện ích ([client_desktop.py](client_desktop.py), [static/js/zalo.js](static/js/zalo.js)):**
  - Chat 1-1 & Nhóm chat trọn vòng đời (tạo nhóm, thêm/xóa thành viên, đổi tên/ảnh nhóm, chuyển quyền trưởng nhóm, rời nhóm, giải tán nhóm).
  - Gửi văn bản, đoạn code lập trình, hình ảnh, video, tệp tài liệu, **ghi âm thoại (WAV 16 kHz)**, **chia sẻ vị trí GPS kèm bản đồ thu nhỏ Carto/OSM**.
  - Tương tác thời gian thực: Đang soạn tin (*Typing*), Trạng thái *Đã xem (Read Receipts)*, Thả biểu cảm (*Reaction*), Trả lời trích dẫn, Ghim tin nhắn vĩnh viễn vào DB, Thu hồi, Chuyển tiếp, Xóa ở phía tôi.
  - Kết bạn theo số điện thoại/tài khoản (badge thông báo lời mời đến, đồng ý/từ chối, thu hồi lời mời đã gửi).
  - **Cloud của tôi** (kèm thống kê dung lượng), **Quản lý công việc (To-Do)**, chế độ **Sáng / Tối (Dark Mode)**.
- **Gọi Thoại, Gọi Video & Chia sẻ Màn hình:**
  - Báo hiệu cuộc gọi qua TCP `:5555` (`CALL_SIGNAL`), hỗ trợ tự động cả **WebRTC P2P** và **Socket TCP Media Relay** (âm thanh PCM 8 kHz + khung hình JPEG) để hoạt động ổn định 2 chiều trên Ubuntu Linux (`PyWebView` / Wayland XDG Portal + PipeWire + GStreamer `v4l2src`) lẫn Windows.
- **Bảng quản trị Máy chủ ([server_gui.py](server_gui.py)):**
  - Sao chép IP LAN 1 chạm, bật/tắt TCP Server, xem danh sách Client online, đếm tổng tin nhắn, **giám sát tin nhắn trực tiếp (giải mã E2EE phát hiện từ khóa vi phạm)**, **Kick Client** ngay lập tức, phát thông báo toàn hệ thống và xuất nhật ký log.

---

## 3. Cấu trúc thư mục

```text
BaiTapGK/
├── server_gui.py        # Giao diện Quản trị Máy chủ TCP (PyQt6)
├── server.py            # Máy chủ TCP Socket :5555 đa luồng + PostgreSQL ORM
├── client_desktop.py    # Ứng dụng Desktop Client (PyWebView + Local Bridge + Native Capture)
├── protocol.py          # Giao thức Framing 4-byte, E2EE AES-256-GCM, Chunking 64KB
├── templates/           # Giao diện HTML (auth.html, index.html)
├── static/              # CSS, JavaScript, tài nguyên tĩnh
├── chat/                # Models & Migrations PostgreSQL (Django ORM)
├── zalo_project/        # Cấu hình kết nối PostgreSQL
├── database/            # Schema SQL (schema.sql, zalo_chat.sql)
├── docs/                # Báo cáo đồ án (.docx)
├── tests/               # Bộ kiểm thử mô phỏng tự động 50 bước
├── manage.py            # Công cụ chạy migrate CSDL
└── requirements.txt     # Danh sách thư viện Python
```

---

## 4. Hướng dẫn cài đặt & Chạy trên 2 máy (LAN)

### Bước 1: Cài thư viện
- **Trên Ubuntu / Linux:**
  ```bash
  sudo apt update
  sudo apt install -y python3-gi python3-gi-cairo gir1.2-gtk-3.0 gir1.2-webkit2-4.1 gstreamer1.0-tools gstreamer1.0-pipewire gstreamer1.0-plugins-good
  pip install -r requirements.txt
  ```
- **Trên Windows:**
  ```bash
  pip install -r requirements.txt
  ```

### Bước 2: Khởi tạo CSDL PostgreSQL *(chỉ cần trên máy Server)*
Đảm bảo PostgreSQL đang chạy trên cổng `5432` với database `zalo_chat` (mặc định `postgres/postgres`), sau đó chạy:
```bash
python3 manage.py migrate
```

### Bước 3: Chạy chương trình
1. **Trên máy Server:**
   ```bash
   python3 server_gui.py
   ```
   Bấm **▶ Khởi Động Server TCP** và nhấn nút **Copy** ở thẻ **IP MÁY CHỦ (LAN)** để lấy địa chỉ IP.

2. **Trên máy Client (máy bạn hoặc máy khác cùng Wi-Fi/LAN):**
   ```bash
   python3 client_desktop.py
   ```
   Nhập **Server IP** (địa chỉ LAN máy Server, hoặc `127.0.0.1` nếu chạy cùng máy), giữ **Port `5555`**, kiểm tra đèn xanh **Sẵn sàng** và đăng nhập.

---

## 5. Kiểm thử tự động

Chạy bộ mô phỏng toàn bộ hệ thống (50 bước từ TCP Framing, E2EE, Chunking 64KB, Nhóm chat, Cloud, To-Do, Vị trí đến Báo hiệu Cuộc gọi):
```bash
python3 tests/test_full_system_simulation.py
```
