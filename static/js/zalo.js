/**
 * zalo.js - Interactive Client Logic for Zalo Web
 * Handles Authentication, Real-time Chat Sync, Voice Note Recording,
 * Image Upload, Code Snippet Display, Profile Updates, Contacts, Tasks,
 * In-chat Search, Conversation Info Panel, Emoji Picker, and Dark Mode.
 */

// Global Application State
const state = {
  currentUser: null,
  conversations: [],
  currentConversationId: null,
  currentConversation: null,
  messages: [],
  lastMessageId: 0,
  syncTimer: null,
  mediaRecorder: null,
  audioChunks: [],
  recordStartTime: null,
  recordTimerInterval: null,
  isRecording: false,
  activeFilter: 'all',       // 'all', 'groups', 'direct', 'unread'
  activeSubTab: 'priority',  // 'priority', 'other'
  activeMainTab: 'messages', // 'messages', 'contacts', 'tasks'
  soundEnabled: true,
  darkMode: false,
  replyingTo: null,          // Message object currently being replied to
  pinnedMessageId: null,     // Currently pinned message ID in active conversation

  // WebSocket & WebRTC Call State (Phase 3: LTM Core)
  chatSocket: null,
  isWsConnected: false,
  typingTimer: null,
  isTypingSent: false,
  localStream: null,
  peerConnection: null,
  callTimerInterval: null,
  callStartTime: null,
  isMicMuted: false,
  isCamOff: false,
  peerMicMuted: false,
  peerCamOff: false,
  isVirtualCam: false,
  isSwappedVideo: false,
  virtualAnimFrame: null,
  iceCandidatesQueue: [],
  callInitiatorId: null,
  callConnected: false,
  currentCallType: 'video', // 'voice' or 'video'
  activeCallConvId: null,
  pendingIncomingSignal: null,
  callRelayActive: false,
  callAudioCtx: null,
  callAudioSource: null,
  callAudioProcessor: null,
  callAudioGain: null,
  callVideoInterval: null,
  remoteAudioCtx: null,
  remoteAudioNextTime: 0,
  rtcConfig: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' }
    ]
  },

  // Phase 4: UI/UX & Network Indicator Additions
  pingInterval: null,
  currentRtt: null,
  activeContextMsgId: null,
  forwardingMsg: null,
  selectedForwardConvIds: new Set(),
  pastedImageFile: null,

  // Phase 5: Advanced Features
  isScreenSharing: false,
  screenStream: null,
  cloudFilterCat: 'all',
  inChatSearchQuery: '',
  inChatSearchMatches: [],
  inChatSearchActiveIndex: -1,
  groupMemberCandidates: [],
  selectedGroupMemberIds: new Set()
};

// Network & Socket Monitor Global Stats (LTM Performance)
const networkStats = {
  packetsSent: 0,
  packetsReceived: 0,
  bytesSent: 0,
  bytesReceived: 0,
  logs: []
};

function formatBytes(bytes) {
  if (bytes === 0 || !bytes) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function logPacket(direction, eventType, payload, byteSize) {
  const now = new Date();
  const timeStr = now.toTimeString().split(' ')[0] + '.' + String(now.getMilliseconds()).padStart(3, '0');
  
  if (direction === 'TX') {
    networkStats.packetsSent++;
    networkStats.bytesSent += byteSize;
  } else {
    networkStats.packetsReceived++;
    networkStats.bytesReceived += byteSize;
  }

  let payloadStr = '';
  try {
    payloadStr = typeof payload === 'string' ? payload : JSON.stringify(payload);
  } catch (e) {
    payloadStr = String(payload);
  }

  networkStats.logs.unshift({
    time: timeStr,
    dir: direction,
    event: eventType || 'frame',
    size: byteSize,
    payload: payloadStr
  });

  if (networkStats.logs.length > 80) {
    networkStats.logs.pop();
  }

  const modal = document.getElementById('networkInspectorModal');
  if (modal && modal.style.display !== 'none') {
    updateNetworkInspectorUI();
  }
}

// Emoji Data Library
const EMOJIS = {
  faces: ['😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '🙃', '😉', '😊', '😇', '🥰', '😍', '🤩', '😘', '😗', '😋', '😛', '😜', '🤪', '😝', '🤗', '🤭', '🤫', '🤔', '🤐', '🤨', '😐', '😑', '😶', '😏', '😒', '🙄', '😬', '🤥', '😌', '😔', '😪', '🤤', '😴', '😷', '🤒', '🤕'],
  gestures: ['👍', '👎', '👌', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉', '👆', '👇', '☝️', '✋', '🤚', '🖐️', '🖖', '👋', '👏', '🙌', '👐', '🤲', '🤝', '🙏', '💪', '🦾', '👂', '👀', '✍️'],
  hearts: ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '❣️', '💕', '💞', '💓', '💗', '💖', '💘', '💝', '💟', '💌'],
  fun: ['🔥', '⭐', '✨', '💥', '💯', '🎉', '🎊', '🚀', '💡', '☕', '💻', '📱', '📚', '🏆', '🥇', '🎯', '🔔', '📌', '💬', '📢', '🎧', '⚡', '🌈', '🍀', '🎓']
};

// ==============================================================================
// UTILITY FUNCTIONS & SOUND & CSRF
// ==============================================================================

function getCookie(name) {
  let cookieValue = null;
  if (document.cookie && document.cookie !== '') {
    const cookies = document.cookie.split(';');
    for (let i = 0; i < cookies.length; i++) {
      const cookie = cookies[i].trim();
      if (cookie.substring(0, name.length + 1) === (name + '=')) {
        cookieValue = decodeURIComponent(cookie.substring(name.length + 1));
        break;
      }
    }
  }
  return cookieValue;
}

function showToast(message) {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = 'zalo-toast';
  toast.innerHTML = `<span>💬</span> <span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(10px)';
    toast.style.transition = 'all 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

function openModal(id) {
  const modal = document.getElementById(id);
  if (modal) modal.classList.add('active');
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (modal) modal.classList.remove('active');
}

function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function makeInitialsAvatar(name) {
  const clean = (name || 'U').trim();
  const words = clean.split(/\s+/);
  let initials = 'U';
  if (words.length >= 2) {
    initials = (words[0][0] + words[words.length - 1][0]).toUpperCase();
  } else if (clean.length >= 2) {
    initials = clean.substring(0, 2).toUpperCase();
  } else if (clean.length === 1) {
    initials = clean.toUpperCase();
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><circle cx="32" cy="32" r="32" fill="#0068ff"/><text x="50%" y="54%" font-family="system-ui, -apple-system, sans-serif" font-size="22" font-weight="700" fill="#ffffff" dominant-baseline="middle" text-anchor="middle">${initials}</text></svg>`;
  try {
    return 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg)));
  } catch (e) {
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
}

// Gentle Web Audio API Notification Sound
function playNotificationSound() {
  if (!state.soundEnabled) return;
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12); // A5

    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch (e) {
    // Audio context may be restricted by autoplay policy
  }
}

// ==============================================================================
// 1. AUTHENTICATION & PROFILE
// ==============================================================================

async function checkCurrentUser() {
  if (window.location.pathname.includes('/auth')) {
    // Đang ở màn hình đăng nhập/đăng ký thì không tải danh sách hội thoại
    return;
  }
  try {
    const res = await fetch('/api/me/');
    const data = await res.json();
    if (data.authenticated && data.user) {
      state.currentUser = data.user;
      updateUserUI();
      await loadConversations();
      refreshFriendRequestsBadge();
    } else {
      // Nếu chưa đăng nhập, chuyển hướng sang màn hình đăng nhập
      window.location.href = '/auth/';
    }
  } catch (err) {
    console.error("Lỗi kiểm tra phiên đăng nhập:", err);
  }
}

function updateUserUI() {
  if (!state.currentUser) return;

  const avatarImg = document.getElementById('railUserAvatarImg');
  if (avatarImg && state.currentUser.avatar_url) {
    avatarImg.src = state.currentUser.avatar_url;
  }
  const modalAvatar = document.getElementById('profileModalAvatar');
  if (modalAvatar && state.currentUser.avatar_url) {
    modalAvatar.src = state.currentUser.avatar_url;
  }
  const popoverAvatar = document.getElementById('popoverUserAvatar');
  if (popoverAvatar && state.currentUser.avatar_url) {
    popoverAvatar.src = state.currentUser.avatar_url;
  }

  const popoverName = document.getElementById('popoverUserName');
  if (popoverName) popoverName.innerText = state.currentUser.display_name;

  const popoverPhone = document.getElementById('popoverUserPhone');
  if (popoverPhone) popoverPhone.innerText = state.currentUser.phone || `@${state.currentUser.username}`;

  // Populate profile form fields
  const profName = document.getElementById('profDisplayName');
  if (profName) profName.value = state.currentUser.display_name || '';

  const profBio = document.getElementById('profBio');
  if (profBio) profBio.value = state.currentUser.bio || '';

  const profPhone = document.getElementById('profPhone');
  if (profPhone) profPhone.value = state.currentUser.phone || '';

  const profGender = document.getElementById('profGender');
  if (profGender) profGender.value = state.currentUser.gender || 'nam';
}

async function quickLogin(username, notify = true) {
  try {
    const res = await fetch('/api/login/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken'),
      },
      body: JSON.stringify({
        username: username,
        password: '123456',
        server_ip: document.getElementById('authServerIp')?.value.trim() || localStorage.getItem('vku_server_ip') || '127.0.0.1',
        server_port: document.getElementById('authServerPort')?.value.trim() || localStorage.getItem('vku_server_port') || '5555'
      })
    });
    const data = await res.json();
    if (res.ok) {
      state.currentUser = data.user;
      if (window.location.pathname.includes('/auth')) {
        window.location.href = '/';
        return;
      }
      updateUserUI();
      closeModal('authModal');
      const popover = document.getElementById('userAccountPopover');
      if (popover) popover.style.display = 'none';

      if (notify) showToast(`Đã chuyển sang tài khoản: ${data.user.display_name}`);
      await loadConversations();
    } else {
      if (notify) showToast(data.error || 'Đăng nhập thất bại!');
    }
  } catch (err) {
    console.error("Lỗi quickLogin:", err);
  }
}

async function handleLogout() {
  try {
    await fetch('/api/logout/', {
      method: 'POST',
      headers: { 'X-CSRFToken': getCookie('csrftoken') }
    });
    state.currentUser = null;
    state.currentConversationId = null;
    state.messages = [];
    if (state.syncTimer) clearInterval(state.syncTimer);
    window.location.href = '/auth/';
  } catch (err) {
    console.error("Lỗi logout:", err);
    window.location.href = '/auth/';
  }
}

function switchAuthTab(tab) {
  const btnLogin = document.getElementById('authTabLogin');
  const btnReg = document.getElementById('authTabRegister');
  const extra = document.getElementById('registerExtraFields');
  const btnSubmit = document.getElementById('btnSubmitAuth');
  const title = document.getElementById('authModalTitle');

  if (tab === 'register') {
    if (btnLogin) btnLogin.classList.remove('active');
    if (btnReg) btnReg.classList.add('active');
    if (extra) extra.style.display = 'flex';
    if (btnSubmit) btnSubmit.innerText = 'Đăng ký tài khoản';
    if (title) title.innerText = 'Đăng ký VKU NetChat';
  } else {
    if (btnReg) btnReg.classList.remove('active');
    if (btnLogin) btnLogin.classList.add('active');
    if (extra) extra.style.display = 'none';
    if (btnSubmit) btnSubmit.innerText = 'Đăng nhập';
    if (title) title.innerText = 'Đăng nhập VKU NetChat';
  }
}

async function handleAuthSubmit() {
  const isRegister = document.getElementById('authTabRegister')?.classList.contains('active');
  const serverIp = document.getElementById('authServerIp')?.value.trim() || '127.0.0.1';
  const serverPort = document.getElementById('authServerPort')?.value.trim() || '5555';
  const username = document.getElementById('authUsername')?.value.trim();
  const password = document.getElementById('authPassword')?.value.trim();

  const alertBox = document.getElementById('authAlertBox');
  function showAlert(msg, isSuccess = false) {
    if (alertBox) {
      alertBox.style.display = 'block';
      alertBox.style.background = isSuccess ? '#e6f7ec' : '#fde8e8';
      alertBox.style.color = isSuccess ? '#0d8a3a' : '#d32f2f';
      alertBox.style.border = isSuccess ? '1px solid #b2e2be' : '1px solid #f8b4b4';
      alertBox.innerText = msg;
    }
    showToast(msg);
  }

  if (!username || !password) {
    showAlert("Vui lòng điền đầy đủ tên đăng nhập và mật khẩu!");
    return;
  }

  if (isRegister && password.length < 4) {
    showAlert("Mật khẩu phải có ít nhất 4 ký tự!");
    return;
  }

  // Lưu cấu hình IP và Port vào LocalStorage
  localStorage.setItem('vku_server_ip', serverIp);
  localStorage.setItem('vku_server_port', serverPort);
  localStorage.setItem('zalo_server_ip', serverIp);
  localStorage.setItem('zalo_server_port', serverPort);

  const csrfToken = getCookie('csrftoken') || document.querySelector('[name=csrfmiddlewaretoken]')?.value || '';

  if (isRegister) {
    const displayName = document.getElementById('regDisplayName')?.value.trim() || username;
    const phone = document.getElementById('regPhone')?.value.trim() || '';
    const avatarInput = document.getElementById('regAvatarInput');

    const formData = new FormData();
    formData.append('username', username);
    formData.append('password', password);
    formData.append('display_name', displayName);
    formData.append('phone', phone);
    formData.append('server_ip', serverIp);
    formData.append('server_port', serverPort);
    if (avatarInput && avatarInput.files && avatarInput.files.length > 0) {
      formData.append('avatar', avatarInput.files[0]);
    }

    try {
      showAlert("Đang đăng ký tài khoản...", true);
      const res = await fetch('/api/register/', {
        method: 'POST',
        headers: { 'X-CSRFToken': csrfToken },
        body: formData
      });
      const data = await res.json();
      if (res.ok) {
        state.currentUser = data.user;
        showAlert("Đăng ký thành công! Đang chuyển hướng vào VKU NetChat...", true);
        setTimeout(() => {
          window.location.href = '/';
        }, 500);
      } else {
        showAlert(data.error || "Đăng ký thất bại!");
      }
    } catch (err) {
      showAlert("Lỗi kết nối máy chủ khi đăng ký: " + err.message);
    }
  } else {
    try {
      showAlert("Đang đăng nhập...", true);
      const res = await fetch('/api/login/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrfToken,
        },
        body: JSON.stringify({ username, password, server_ip: serverIp, server_port: serverPort })
      });
      const data = await res.json();
      if (res.ok) {
        state.currentUser = data.user;
        showAlert(`Đăng nhập thành công: ${data.user.display_name}! Đang vào VKU NetChat...`, true);
        setTimeout(() => {
          window.location.href = '/';
        }, 500);
      } else {
        showAlert(data.error || "Sai tên đăng nhập hoặc mật khẩu!");
      }
    } catch (err) {
      showAlert("Lỗi kết nối máy chủ khi đăng nhập: " + err.message);
    }
  }
}

async function saveProfile() {
  const formData = new FormData();
  formData.append('display_name', document.getElementById('profDisplayName')?.value.trim() || '');
  formData.append('bio', document.getElementById('profBio')?.value.trim() || '');
  formData.append('phone', document.getElementById('profPhone')?.value.trim() || '');
  formData.append('gender', document.getElementById('profGender')?.value || 'nam');

  const avatarInput = document.getElementById('modalAvatarInput');
  if (avatarInput && avatarInput.files.length > 0) {
    formData.append('avatar', avatarInput.files[0]);
  }

  try {
    const res = await fetch('/api/profile/update/', {
      method: 'POST',
      headers: { 'X-CSRFToken': getCookie('csrftoken') },
      body: formData
    });
    const data = await res.json();
    if (res.ok) {
      state.currentUser = data.user;
      updateUserUI();
      closeModal('profileModal');
      showToast("Đã cập nhật hồ sơ và ảnh đại diện thành công!");
      loadConversations();
    } else {
      showToast("Lỗi cập nhật hồ sơ!");
    }
  } catch (err) {
    showToast("Không thể kết nối cập nhật hồ sơ!");
  }
}

// ==============================================================================
// 2. CONVERSATIONS MANAGEMENT & FILTERS
// ==============================================================================

async function loadConversations(searchQuery = '', forceSelect = false) {
  try {
    state.currentSearchQuery = searchQuery;
    let url = '/api/conversations/';
    if (searchQuery) url += `?q=${encodeURIComponent(searchQuery)}`;
    const res = await fetch(url);
    const data = await res.json();
    state.conversations = data;
    renderConversationsList();

    if (data.length > 0) {
      if (!state.currentConversationId || forceSelect) {
        const defaultConv = data.find(c => c.title.includes('Cloud')) || data[0];
        selectConversation(defaultConv.id);
      } else {
        const exists = data.find(c => c.id === state.currentConversationId);
        if (exists) {
          state.currentConversation = exists;
          const chatTitle = document.getElementById('currentChatTitle');
          if (chatTitle && exists.title) chatTitle.innerText = exists.title;
        } else {
          selectConversation(data[0].id);
        }
      }
    } else if (!state.currentConversationId) {
      // Nếu chưa có hội thoại nào, mở Cloud của tôi
      openMyCloud();
    }
  } catch (err) {
    console.error("Lỗi tải danh sách hội thoại:", err);
  }
}

function renderConversationsList() {
  const container = document.getElementById('conversationsContainer');
  if (!container) return;
  container.innerHTML = '';

  let list = [...state.conversations];

  // Nếu người dùng vừa mở một cuộc hội thoại mới (từ Danh bạ/Tìm kiếm) chưa có trong danh sách
  if (state.currentConversation && !list.some(c => c.id === state.currentConversation.id)) {
    list.unshift({
      id: state.currentConversation.id,
      title: state.currentConversation.title,
      avatar_url: state.currentConversation.avatar_url,
      is_group: state.currentConversation.is_group,
      last_message: { preview: 'Bắt đầu cuộc trò chuyện' },
      time_label: 'Mới',
      unread_count: 0
    });
  }

  // Apply Filter Dropdown
  if (state.activeFilter === 'groups') {
    list = list.filter(c => c.is_group);
  } else if (state.activeFilter === 'direct') {
    list = list.filter(c => !c.is_group && !c.title.includes('Cloud'));
  } else if (state.activeFilter === 'unread') {
    list = list.filter(c => c.unread_count > 0);
  }

  // Apply SubTab Filter (Ưu tiên / Khác)
  if (state.activeSubTab === 'other') {
    list = list.filter(c => c.is_priority === false);
  } else {
    list = list.filter(c => c.is_priority !== false);
  }

  if (list.length === 0) {
    const isOtherTab = state.activeSubTab === 'other';
    const emptyIcon = isOtherTab ? '📁' : '💬';
    const emptyTitle = isOtherTab ? 'Mục "Khác" đang trống' : 'Chưa có cuộc trò chuyện nào';
    const emptyDesc = isOtherTab
      ? 'Bạn có thể chuyển các hội thoại từ người lạ hoặc ít quan trọng vào mục Khác.'
      : 'Vào mục <b>Danh bạ</b> hoặc tìm kiếm bạn bè để bắt đầu nhắn tin!';

    let searchPromptHtml = '';
    if (state.currentSearchQuery && state.currentSearchQuery.trim()) {
      const qVal = state.currentSearchQuery.trim();
      searchPromptHtml = `
        <div class="conversation-item" style="background:#e8f2ff; border-left:3px solid #0068ff; cursor:pointer; text-align:left; margin-bottom:12px; padding:10px 12px; border-radius:6px;" onclick="openNewChatModalWithQuery('${escapeHtml(qVal)}')">
          <div style="display:flex; align-items:center; gap:10px;">
            <div style="background:#0068ff; color:#fff; width:38px; height:38px; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:16px;">🔍</div>
            <div>
              <div style="color:#0068ff; font-weight:700; font-size:13.5px;">Tìm bạn: "${escapeHtml(qVal)}"</div>
              <div style="color:#555; font-size:11.5px;">Bấm để tìm qua SĐT hoặc kết bạn mới</div>
            </div>
          </div>
        </div>
      `;
    }

    container.innerHTML = `
      ${searchPromptHtml}
      <div style="padding: 28px 16px; text-align: center; color: var(--zalo-text-muted); font-size: 13px;">
        <div style="font-size: 28px; margin-bottom: 8px;">${emptyIcon}</div>
        <div style="font-weight: 600; margin-bottom: 4px; color: var(--zalo-text-main);">${emptyTitle}</div>
        <div>${emptyDesc}</div>
      </div>
    `;
    return;
  }

  // Nếu đang tìm kiếm và có cuộc hội thoại, vẫn đưa gợi ý tìm kiếm người dùng mới lên đầu
  if (state.currentSearchQuery && state.currentSearchQuery.trim()) {
    const qVal = state.currentSearchQuery.trim();
    const promptItem = document.createElement('div');
    promptItem.className = 'conversation-item';
    promptItem.style.background = '#e8f2ff';
    promptItem.style.borderLeft = '3px solid #0068ff';
    promptItem.style.cursor = 'pointer';
    promptItem.style.padding = '10px 12px';
    promptItem.style.marginBottom = '4px';
    promptItem.innerHTML = `
      <div style="display:flex; align-items:center; gap:10px;">
        <div style="background:#0068ff; color:#fff; width:38px; height:38px; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:16px;">🔍</div>
        <div>
          <div style="color:#0068ff; font-weight:700; font-size:13.5px;">Tìm người dùng: "${escapeHtml(qVal)}"</div>
          <div style="color:#555; font-size:11.5px;">Bấm để tìm qua SĐT hoặc kết bạn mới</div>
        </div>
      </div>
    `;
    promptItem.onclick = () => openNewChatModalWithQuery(qVal);
    container.appendChild(promptItem);
  }

  list.forEach(conv => {
    const isActive = conv.id === state.currentConversationId;
    const isPinned = conv.is_pinned === true;
    const isMuted = conv.is_muted === true;
    const pinBadge = isPinned ? `<span class="pinned-badge-icon" title="Đã ghim">📌</span>` : '';
    const muteBadge = isMuted ? `<span class="muted-badge-icon" title="Đã tắt chuông">🔕</span>` : '';

    const item = document.createElement('div');
    item.className = `conversation-item ${isActive ? 'active' : ''} ${isPinned ? 'is-pinned' : ''}`;
    item.dataset.convId = String(conv.id);
    item.onclick = () => selectConversation(conv.id);

    const convTitle = conv.title || conv.name || 'Hội thoại';
    const fallbackAv = makeInitialsAvatar(convTitle);
    const avUrl = conv.avatar_url || fallbackAv;

    let snippetText = 'Bắt đầu cuộc trò chuyện';
    if (conv.last_message) {
      if (typeof conv.last_message === 'object') {
        snippetText = conv.last_message.preview || conv.last_message.content || 'Tin nhắn mới';
      } else {
        snippetText = String(conv.last_message);
      }
    }
    const unreadHtml = conv.unread_count > 0 ? `<div class="unread-badge">${conv.unread_count}</div>` : '';
    const groupBadge = conv.is_group ? `<span class="group-badge-icon">👥</span>` : '';

    item.innerHTML = `
      <div class="item-avatar-wrapper">
        <img src="${avUrl}" onerror="this.onerror=null; this.src='${fallbackAv}';" alt="">
        ${groupBadge}
      </div>
      <div class="item-details">
        <div class="item-top-row">
          <div class="item-name" title="${escapeHtml(convTitle)}">${escapeHtml(convTitle)}${pinBadge}${muteBadge}</div>
          <div class="item-time">${conv.time_label || conv.updated_at || ''}</div>
        </div>
        <div class="item-bottom-row">
          <div class="item-snippet" title="${escapeHtml(snippetText)}">${escapeHtml(snippetText)}</div>
          ${unreadHtml}
        </div>
      </div>
    `;
    container.appendChild(item);
  });
}

async function selectConversation(convId) {
  state.currentConversationId = convId;
  cancelReply();
  // Đóng và reset tìm kiếm trong hội thoại cũ khi chuyển cuộc trò chuyện
  const prevSearchBar = document.getElementById('inChatSearchBar');
  const prevSearchInput = document.getElementById('inChatSearchInput');
  if (prevSearchBar) prevSearchBar.style.display = 'none';
  if (prevSearchInput) prevSearchInput.value = '';
  resetInChatSearchUI();
  renderConversationsList();

  try {
    const res = await fetch(`/api/conversations/${convId}/`);
    const conv = await res.json();
    state.currentConversation = conv;

    const convTitle = conv.title || conv.name || 'Hội thoại';
    const fallbackAv = makeInitialsAvatar(convTitle);

    // Update Header
    const chatTitle = document.getElementById('currentChatTitle');
    if (chatTitle) chatTitle.innerText = convTitle;

    const chatAvatar = document.getElementById('currentChatAvatar');
    if (chatAvatar) {
      chatAvatar.src = conv.avatar_url || fallbackAv;
      chatAvatar.onerror = function() { this.onerror = null; this.src = fallbackAv; };
      chatAvatar.alt = "";
    }

    const chatSubtitle = document.getElementById('currentChatSubtitle');
    if (chatSubtitle) {
      const e2eeBadge = `<span class="e2ee-badge" title="Mã hóa đầu cuối AES-256-GCM bảo vệ trên đường truyền Socket TCP" style="display:inline-flex; align-items:center; gap:3px; font-size:11px; margin-left:8px; color:#10b981; font-weight:600; background:rgba(16,185,129,0.12); padding:2px 8px; border-radius:10px;">🛡️ Bảo mật E2EE</span>`;
      chatSubtitle.innerHTML = (conv.is_group
        ? `<span class="online-indicator"></span> ${conv.member_count || 2} thành viên`
        : `<span class="online-indicator"></span> Đang hoạt động`) + e2eeBadge;
    }

    const chatInput = document.getElementById('chatInputText');
    if (chatInput) chatInput.placeholder = `Nhập @, tin nhắn tới ${convTitle}`;

    // Update Pinned Message Banner
    updatePinnedMessageBanner(conv.pinned_message);

    // Update Cloud Storage Banner (My Cloud Drive View)
    const cloudBanner = document.getElementById('cloudStorageBanner');
    if (cloudBanner) {
      const isCloud = conv.is_cloud || convTitle.includes('Cloud');
      if (isCloud) {
        cloudBanner.style.display = 'flex';
        loadCloudStorageMetrics();
      } else {
        cloudBanner.style.display = 'none';
      }
    }
    if (cloudBanner) {
      if (conv.is_cloud || conv.title === 'Cloud của tôi') {
        cloudBanner.style.display = 'flex';
        loadCloudStorageMetrics();
      } else {
        cloudBanner.style.display = 'none';
      }
    }

    // Update Right Info Sidebar if open
    updateConversationInfoPanel(conv);

    await loadMessages(convId);
    connectWebSocket(convId);
    startSync();
  } catch (err) {
    console.error("Lỗi khi chọn hội thoại:", err);
  }
}

// Update the Conversation Information Right Drawer
function updateConversationInfoPanel(conv) {
  const panel = document.getElementById('chatInfoSidebar');
  if (!panel) return;

  const panelAvatar = document.getElementById('infoPanelAvatar');
  if (panelAvatar) panelAvatar.src = conv.avatar_url;

  const panelTitle = document.getElementById('infoPanelTitle');
  if (panelTitle) panelTitle.innerText = conv.title;

  const panelSub = document.getElementById('infoPanelSubtitle');
  if (panelSub) {
    panelSub.innerText = conv.is_group ? `${conv.member_count} thành viên` : 'Hội thoại trực tiếp 1-1';
  }

  // Group Admin buttons
  const isAdmin = (conv.my_role === 'admin');
  const btnAvatar = document.getElementById('btnChangeGroupAvatar');
  if (btnAvatar) btnAvatar.style.display = (conv.is_group && isAdmin) ? 'flex' : 'none';

  const btnEditName = document.getElementById('btnEditGroupName');
  if (btnEditName) btnEditName.style.display = (conv.is_group && isAdmin) ? 'flex' : 'none';

  // Members
  const memberCountSpan = document.getElementById('infoMemberCount');
  if (memberCountSpan) memberCountSpan.innerText = conv.members ? conv.members.length : 0;

  const membersContainer = document.getElementById('infoMembersContainer');
  if (membersContainer && conv.members) {
    membersContainer.innerHTML = '';
    conv.members.forEach(m => {
      const row = document.createElement('div');
      row.className = 'info-member-row';

      let roleLabel = '';
      if (m.role === 'admin') {
        roleLabel = '<span class="role-badge admin">Trưởng nhóm</span>';
      } else if (m.role === 'deputy') {
        roleLabel = '<span class="role-badge deputy">Phó nhóm</span>';
      }

      let adminActions = '';
      if (conv.is_group && isAdmin && m.id !== state.currentUser?.id) {
        adminActions = `
          <div class="member-manage-menu">
            <button class="btn-member-action" onclick="transferGroupAdmin(${m.id}, '${escapeHtml(m.display_name)}')">Chuyển quyền</button>
            <button class="btn-member-action danger" onclick="removeMemberFromGroup(${m.id}, '${escapeHtml(m.display_name)}')">Xóa</button>
          </div>
        `;
      }

      row.innerHTML = `
        <div class="info-member-left">
          <img src="${m.avatar_url}" alt="${escapeHtml(m.display_name)}">
          <span class="info-member-name">${escapeHtml(m.display_name)}</span>
          ${roleLabel}
        </div>
        ${adminActions}
      `;
      membersContainer.appendChild(row);
    });
  }

  // Group Danger Section
  const dangerSection = document.getElementById('groupDangerSection');
  const btnDisband = document.getElementById('btnDisbandGroup');
  if (dangerSection) {
    if (conv.is_group) {
      dangerSection.style.display = 'block';
      if (btnDisband) btnDisband.style.display = isAdmin ? 'flex' : 'none';
    } else {
      dangerSection.style.display = 'none';
    }
  }

  // Media
  const mediaCountSpan = document.getElementById('infoMediaCount');
  if (mediaCountSpan) mediaCountSpan.innerText = conv.shared_media ? conv.shared_media.length : 0;

  const mediaContainer = document.getElementById('infoMediaContainer');
  if (mediaContainer && conv.shared_media) {
    mediaContainer.innerHTML = '';
    conv.shared_media.forEach(m => {
      if (m.type === 'image' && m.url) {
        const img = document.createElement('img');
        img.className = 'info-media-thumb';
        img.src = m.url;
        img.onclick = () => openLightbox(m.url);
        mediaContainer.appendChild(img);
      }
    });
  }

  // Files
  const filesCountSpan = document.getElementById('infoFilesCount');
  if (filesCountSpan) filesCountSpan.innerText = conv.shared_files ? conv.shared_files.length : 0;

  const filesContainer = document.getElementById('infoFilesContainer');
  if (filesContainer && conv.shared_files) {
    filesContainer.innerHTML = '';
    conv.shared_files.forEach(f => {
      const a = document.createElement('a');
      a.className = 'info-file-item';
      a.href = f.url || '#';
      a.target = '_blank';
      a.download = f.name;
      a.innerHTML = `
        <span>📄</span>
        <div style="flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
          <div>${escapeHtml(f.name)}</div>
          <div style="font-size:11px; color:var(--zalo-text-muted);">${f.size || ''}</div>
        </div>
      `;
      filesContainer.appendChild(a);
    });
  }

  // Update quick action buttons state (Pin, Mute, Priority, Add Member)
  const btnPin = document.getElementById('btnPinChat');
  const pinIcon = document.getElementById('pinActionIcon');
  const pinText = document.getElementById('pinActionText');
  if (btnPin) {
    if (conv.is_pinned) {
      btnPin.classList.add('active');
      if (pinText) pinText.innerText = 'Bỏ ghim';
    } else {
      btnPin.classList.remove('active');
      if (pinText) pinText.innerText = 'Ghim';
    }
  }

  const btnMute = document.getElementById('btnMuteNotif');
  const muteIcon = document.getElementById('muteActionIcon');
  const muteText = document.getElementById('muteActionText');
  if (btnMute) {
    if (conv.is_muted) {
      btnMute.classList.add('active');
      if (muteIcon) muteIcon.innerText = '🔕';
      if (muteText) muteText.innerText = 'Bật chuông';
    } else {
      btnMute.classList.remove('active');
      if (muteIcon) muteIcon.innerText = '🔔';
      if (muteText) muteText.innerText = 'Thông báo';
    }
  }

  const btnPriority = document.getElementById('btnTogglePriority');
  const priorityIcon = document.getElementById('priorityActionIcon');
  const priorityText = document.getElementById('priorityActionText');
  if (btnPriority) {
    if (conv.is_priority !== false) {
      btnPriority.classList.add('active');
      if (priorityIcon) priorityIcon.innerText = '⭐';
      if (priorityText) priorityText.innerText = 'Ưu tiên';
    } else {
      btnPriority.classList.remove('active');
      if (priorityIcon) priorityIcon.innerText = '📁';
      if (priorityText) priorityText.innerText = 'Khác';
    }
  }

  const btnAddMember = document.getElementById('btnAddMemberBtn');
  if (btnAddMember) {
    if (!conv.is_group) {
      btnAddMember.style.opacity = '0.4';
      btnAddMember.title = 'Chỉ nhóm chat mới có thể thêm thành viên';
    } else {
      btnAddMember.style.opacity = '1';
      btnAddMember.title = 'Thêm thành viên vào nhóm';
    }
  }
}

// ==============================================================================
// 2.1 CONVERSATION ACTIONS (PIN, MUTE, PRIORITY, ADD MEMBER)
// ==============================================================================

async function togglePinConversation() {
  if (!state.currentConversationId) return;
  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/toggle_pin/`, {
      method: 'POST',
      headers: { 'X-CSRFToken': getCookie('csrftoken') }
    });
    const data = await res.json();
    if (res.ok) {
      if (state.currentConversation) state.currentConversation.is_pinned = data.is_pinned;
      showToast(data.message);
      updateConversationInfoPanel(state.currentConversation);
      await loadConversations();
    }
  } catch (err) {
    showToast("Lỗi khi ghim cuộc trò chuyện!");
  }
}

async function toggleMuteConversation() {
  if (!state.currentConversationId) return;
  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/toggle_mute/`, {
      method: 'POST',
      headers: { 'X-CSRFToken': getCookie('csrftoken') }
    });
    const data = await res.json();
    if (res.ok) {
      if (state.currentConversation) state.currentConversation.is_muted = data.is_muted;
      showToast(data.message);
      updateConversationInfoPanel(state.currentConversation);
      await loadConversations();
    }
  } catch (err) {
    showToast("Lỗi khi thay đổi trạng thái thông báo!");
  }
}

async function togglePriorityConversation() {
  if (!state.currentConversationId) return;
  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/toggle_priority/`, {
      method: 'POST',
      headers: { 'X-CSRFToken': getCookie('csrftoken') }
    });
    const data = await res.json();
    if (res.ok) {
      if (state.currentConversation) state.currentConversation.is_priority = data.is_priority;
      showToast(data.message);
      updateConversationInfoPanel(state.currentConversation);
      await loadConversations();
    }
  } catch (err) {
    showToast("Lỗi khi phân loại hội thoại!");
  }
}

async function openAddMemberModal() {
  if (!state.currentConversation) {
    showToast("Vui lòng chọn một cuộc trò chuyện nhóm trước!");
    return;
  }
  if (!state.currentConversation.is_group) {
    showToast("Tính năng này chỉ áp dụng cho nhóm trò chuyện!");
    return;
  }
  const title = document.getElementById('addMemberModalTitle');
  if (title) title.innerText = `Thêm thành viên vào "${state.currentConversation.title}"`;
  openModal('addMemberModal');
  loadUsersForAddMember();
}

async function loadUsersForAddMember(query = '') {
  const container = document.getElementById('addMemberListContainer');
  if (!container) return;
  container.innerHTML = '<div style="padding:16px; text-align:center; color:var(--zalo-text-muted);">Đang tải danh sách bạn bè...</div>';

  try {
    const url = query ? `/api/users/search/?q=${encodeURIComponent(query)}` : '/api/users/search/';
    const res = await fetch(url);
    const users = await res.json();
    container.innerHTML = '';

    const currentMemberIds = new Set(
      (state.currentConversation?.members || []).map(m => m.id)
    );

    const availableUsers = users.filter(u => !currentMemberIds.has(u.id));

    if (availableUsers.length === 0) {
      container.innerHTML = `
        <div style="padding:24px 16px; text-align:center; color:var(--zalo-text-muted);">
          <div style="font-size:24px; margin-bottom:6px;">👥</div>
          <div>Tất cả bạn bè đã tham gia nhóm này rồi!</div>
        </div>
      `;
      return;
    }

    availableUsers.forEach(u => {
      const card = document.createElement('div');
      card.className = 'contact-item-card';
      card.innerHTML = `
        <div class="contact-item-left">
          <div class="contact-avatar-wrapper">
            <img src="${u.avatar_url}" alt="${escapeHtml(u.display_name)}">
            ${u.is_online ? '<div class="contact-online-dot"></div>' : ''}
          </div>
          <div class="contact-info-text">
            <div class="contact-name">${escapeHtml(u.display_name)}</div>
            <div class="contact-sub">${u.phone || `@${u.username}`}</div>
          </div>
        </div>
        <button class="btn-primary" style="padding: 5px 14px; font-size: 12.5px;">Thêm</button>
      `;
      const btn = card.querySelector('button');
      btn.onclick = async () => {
        btn.disabled = true;
        btn.innerText = 'Đang thêm...';
        await addMemberToCurrentGroup(u.id, u.display_name);
      };
      container.appendChild(card);
    });
  } catch (err) {
    container.innerHTML = '<div style="padding:12px; color:#d32f2f;">Lỗi khi tải danh sách người dùng!</div>';
  }
}

async function addMemberToCurrentGroup(userId, displayName) {
  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/add_member/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken'),
      },
      body: JSON.stringify({ user_id: userId })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message || `Đã thêm ${displayName} vào nhóm!`);
      await selectConversation(state.currentConversationId);
      loadUsersForAddMember();
    } else {
      showToast(data.error || "Thêm thành viên thất bại!");
    }
  } catch (err) {
    showToast("Lỗi kết nối khi thêm thành viên!");
  }
}

// 3. MESSAGES HISTORY & RENDERING
// ==============================================================================

function renderSkeletonTimeline() {
  const timeline = document.getElementById('chatTimeline');
  if (!timeline) return;
  timeline.innerHTML = `
    <div class="skeleton-timeline">
      <div class="skeleton-msg-row other">
        <div class="skeleton-shimmer skeleton-avatar"></div>
        <div class="skeleton-shimmer skeleton-bubble w-med"></div>
      </div>
      <div class="skeleton-msg-row me">
        <div class="skeleton-shimmer skeleton-bubble w-short"></div>
      </div>
      <div class="skeleton-msg-row other">
        <div class="skeleton-shimmer skeleton-avatar"></div>
        <div class="skeleton-shimmer skeleton-bubble w-long"></div>
      </div>
      <div class="skeleton-msg-row me">
        <div class="skeleton-shimmer skeleton-bubble w-med"></div>
      </div>
      <div class="skeleton-msg-row other">
        <div class="skeleton-shimmer skeleton-avatar"></div>
        <div class="skeleton-shimmer skeleton-bubble w-short"></div>
      </div>
    </div>
  `;
}

async function loadMessages(convId, showSkeleton = true) {
  if (showSkeleton && state.messages.length === 0) {
    renderSkeletonTimeline();
  }
  try {
    const res = await fetch(`/api/conversations/${convId}/messages/`);
    const data = await res.json();
    state.messages = data;
    if (data.length > 0) {
      state.lastMessageId = data[data.length - 1].id;
    } else {
      state.lastMessageId = 0;
    }
    renderTimeline();
    scrollChatToBottom();
    if (state.lastMessageId) {
      sendMarkRead(state.lastMessageId);
    }
  } catch (err) {
    console.error("Lỗi tải tin nhắn:", err);
  }
}

function getMessageDateKey(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function formatMessageTime(msg) {
  if (msg.created_at) {
    try {
      const d = new Date(msg.created_at);
      if (!isNaN(d.getTime())) {
        return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
      }
    } catch (e) {}
  }
  return msg.formatted_time || msg.timestamp || '';
}

function formatDateLabel(dateStr) {
  if (!dateStr) return 'Gần đây';
  const d = new Date(dateStr);
  const now = new Date();

  const isToday = d.toDateString() === now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday = d.toDateString() === yesterday.toDateString();

  if (isToday) return 'Hôm nay';
  if (isYesterday) return 'Hôm qua';

  const dayNames = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
  const dayName = dayNames[d.getDay()];
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dayName}, ${dd}/${mm}/${yyyy}`;
}

function _matchesCloudFilter(msg) {
  const isCloud = state.currentConversation?.is_cloud || state.currentConversation?.title === 'Cloud của tôi';
  if (!isCloud || !state.cloudFilterCat || state.cloudFilterCat === 'all') return true;
  if (state.cloudFilterCat === 'image') return msg.message_type === 'image';
  if (state.cloudFilterCat === 'file') return msg.message_type === 'file';
  if (state.cloudFilterCat === 'code') return msg.message_type === 'code';
  if (state.cloudFilterCat === 'voice') return msg.message_type === 'audio';
  if (state.cloudFilterCat === 'link') {
    return msg.content && (msg.content.includes('http://') || msg.content.includes('https://'));
  }
  return true;
}

function buildReactionsRowHtml(msg) {
  if (!msg.reactions || msg.reactions.length === 0) return '';
  const currentUsername = state.currentUser ? state.currentUser.username : '';
  const pills = msg.reactions.map(r => {
    const isMine = r.users && r.users.includes(currentUsername);
    const usersTooltip = escapeHtml((r.users || []).join(', '));
    return `
      <span class="reaction-pill ${isMine ? 'reacted-by-me' : ''}" 
            title="${usersTooltip}" 
            onclick="event.stopPropagation(); toggleReaction(${msg.id}, '${r.emoji}')">
        ${r.emoji} <span class="react-count">${r.count}</span>
      </span>
    `;
  }).join('');
  return `<div class="msg-reactions-row">${pills}</div>`;
}

function buildMessageRowElement(msg) {
  if (msg.message_type === 'system') {
    const sysDiv = document.createElement('div');
    sysDiv.className = 'system-message-row';
    sysDiv.style.cssText = 'display:flex; justify-content:center; margin:8px 0;';
    sysDiv.innerHTML = `<span style="background:rgba(0,0,0,0.06); color:var(--zalo-text-muted); font-size:12px; padding:3px 12px; border-radius:12px;">${escapeHtml(msg.content)}</span>`;
    return sysDiv;
  }

  const isMe = msg.is_me;
  const isRecalled = msg.is_recalled;
  const row = document.createElement('div');
  row.className = `message-row ${isMe ? 'me' : 'other'} ${isRecalled ? 'recalled' : ''}`;
  row.dataset.msgId = msg.id;
  if (msg.created_at) row.dataset.dateKey = getMessageDateKey(msg.created_at);

  let bodyHtml = '';
  const attName = (msg.attachment_name || msg.attachment_url || '').toLowerCase();
  const isImageMsg = (msg.message_type === 'image') ||
    (attName && (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'].some(ext => attName.endsWith(ext)))) ||
    (msg.attachment_url && (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'].some(ext => msg.attachment_url.toLowerCase().endsWith(ext))));
  const isVideoMsg = (!isImageMsg && ((msg.message_type === 'video') ||
    (attName && (['.mp4', '.mov', '.mkv', '.avi', '.flv', '.wmv', '.m4v'].some(ext => attName.endsWith(ext)) || (attName.endsWith('.webm') && !attName.includes('voice'))))));
  const isAudioMsg = (!isImageMsg && !isVideoMsg && ((msg.message_type === 'audio') ||
    (attName && (['.mp3', '.wav', '.ogg', '.m4a'].some(ext => attName.endsWith(ext)) || (attName.endsWith('.webm') && attName.includes('voice'))))));

  if (isRecalled) {
    bodyHtml = `
      <div class="msg-recalled-text">
        <svg viewBox="0 0 24 24" style="width:14px;height:14px;fill:currentColor;"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.42 0-8-3.58-8-8 0-1.85.63-3.55 1.69-4.9L16.9 18.31C15.55 19.37 13.85 20 12 20zm6.31-3.1L7.1 5.69C8.45 4.63 10.15 4 12 4c4.42 0 8 3.58 8 8 0 1.85-.63 3.55-1.69 4.9z"/></svg>
        <span>Tin nhắn đã được thu hồi</span>
      </div>
    `;
  } else if (msg.message_type === 'code') {
    bodyHtml = `
      <div class="code-snippet-box">
        <div class="code-header-bar">
          <span class="code-language-tag">${escapeHtml(msg.code_language || 'CODE')}</span>
          <button class="copy-code-btn" onclick="copyCode(this)">Sao chép mã</button>
        </div>
        <pre><code>${escapeHtml(msg.content)}</code></pre>
      </div>
    `;
  } else if (isImageMsg) {
    const imgUrl = msg.attachment_url || (msg.content && (msg.content.startsWith('/media/') || msg.content.startsWith('http') || msg.content.startsWith('blob:') || msg.content.startsWith('data:')) ? msg.content : '');
    let captionText = (msg.content || '').trim();
    const isSystemOrFileLink = !captionText ||
      captionText === 'Hình ảnh' ||
      captionText === '[Hình ảnh]' ||
      captionText === msg.attachment_name ||
      captionText === msg.attachment_url ||
      captionText.startsWith('Đã gửi ') ||
      captionText.startsWith('/media/') ||
      captionText.startsWith('media/') ||
      captionText.startsWith('attachments/') ||
      captionText.startsWith('/attachments/') ||
      captionText.startsWith('http://') ||
      captionText.startsWith('https://') ||
      captionText.startsWith('blob:') ||
      captionText.startsWith('data:') ||
      captionText.includes('/attachments/') ||
      ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'].some(ext => captionText.toLowerCase().endsWith(ext)) ||
      (msg.attachment_name && captionText.toLowerCase().includes(msg.attachment_name.toLowerCase()));

    bodyHtml = `
      <div class="msg-image-card" onclick="openLightbox('${imgUrl}')">
        <img src="${imgUrl}" alt="Hình ảnh" onload="onTimelineMediaLoaded()" onerror="this.onerror=null; this.src='/static/images/image-placeholder.png';">
      </div>
      ${!isSystemOrFileLink ? `<div class="msg-image-caption" style="margin-top:4px; font-size:13.5px; line-height:1.4;">${escapeHtml(captionText)}</div>` : ''}
    `;
  } else if (isVideoMsg) {
    const vidUrl = msg.attachment_url || '';
    let captionText = (msg.content || '').trim();
    const isSystemOrFileLink = !captionText ||
      captionText === 'Video' ||
      captionText === '[Video]' ||
      captionText === msg.attachment_name ||
      captionText.startsWith('Đã gửi ') ||
      captionText.startsWith('/media/') ||
      captionText.startsWith('media/') ||
      captionText.startsWith('attachments/') ||
      captionText.startsWith('/attachments/') ||
      captionText.startsWith('http') ||
      captionText.includes('/attachments/') ||
      ['.mp4', '.mov', '.mkv', '.avi', '.flv', '.wmv', '.m4v', '.webm'].some(ext => captionText.toLowerCase().endsWith(ext)) ||
      (msg.attachment_name && captionText.toLowerCase().includes(msg.attachment_name.toLowerCase()));

    bodyHtml = `
      <div class="msg-video-card" style="max-width:380px; border-radius:10px; overflow:hidden; background:#000; box-shadow:0 3px 12px rgba(0,0,0,0.18);">
        <video controls preload="metadata" playsinline style="width:100%; max-height:280px; display:block; border-radius:10px; outline:none; background:#000;" src="${vidUrl}">
          Trình duyệt không hỗ trợ phát video.
        </video>
      </div>
      ${!isSystemOrFileLink ? `<div style="margin-top:6px; font-size:13.5px; line-height:1.4;">${escapeHtml(captionText)}</div>` : ''}
    `;
  } else if (isAudioMsg) {
    const audioUrl = msg.attachment_url || '';
    const durLabel = escapeHtml(msg.formatted_duration || '00:00');
    bodyHtml = `
      <div class="msg-audio-card">
        <button class="audio-play-btn" onclick="togglePlayAudio(this, '${audioUrl}')">▶</button>
        <div class="audio-progress-wrap">
          <div class="audio-waveform-canvas">
            <div class="wave-bar"></div>
            <div class="wave-bar" style="height:14px;"></div>
            <div class="wave-bar" style="height:10px;"></div>
            <div class="wave-bar" style="height:18px;"></div>
            <div class="wave-bar" style="height:12px;"></div>
            <div class="wave-bar" style="height:16px;"></div>
            <div class="wave-bar" style="height:8px;"></div>
          </div>
          <div class="audio-progress-track">
            <div class="audio-progress-fill"></div>
          </div>
        </div>
        <span class="audio-duration-label">${durLabel}</span>
      </div>
    `;
  } else if (msg.message_type === 'file') {
    const fileUrl = msg.attachment_url || '#';
    bodyHtml = `
      <a class="msg-file-card" href="${fileUrl}" download="${escapeHtml(msg.attachment_name || 'file')}">
        <div class="file-icon-box">📄</div>
        <div class="file-details">
          <div class="file-name-text">${escapeHtml(msg.attachment_name || 'Tệp đính kèm')}</div>
          <div class="file-size-text">${escapeHtml(msg.attachment_size || 'Tải về')}</div>
        </div>
      </a>
    `;
  } else if (msg.message_type === 'call') {
    const isCallVideo = msg.code_language === 'video';
    const status = msg.call_status || 'completed';
    let callTitle = '';
    let callSubtitle = '';

    if (status === 'completed') {
      callTitle = isMe 
        ? (isCallVideo ? "Cuộc gọi video đi" : "Cuộc gọi thoại đi")
        : (isCallVideo ? "Cuộc gọi video đến" : "Cuộc gọi thoại đến");
      callSubtitle = msg.formatted_duration ? `Thời gian: ${msg.formatted_duration}` : (msg.content || 'Đã kết nối');
    } else if (status === 'missed') {
      callTitle = isMe ? "Cuộc gọi không nhấc máy" : "Cuộc gọi nhỡ";
      callSubtitle = isMe ? "Đối phương không trả lời" : `Bạn đã bỏ lỡ cuộc gọi ${isCallVideo ? 'video' : 'thoại'}`;
    } else if (status === 'rejected') {
      callTitle = isMe ? "Cuộc gọi bị từ chối" : "Đã từ chối cuộc gọi";
      callSubtitle = "Máy bận";
    } else {
      callTitle = isCallVideo ? "Cuộc gọi video" : "Cuộc gọi thoại";
      callSubtitle = msg.content || "Đã kết thúc";
    }

    const iconSvg = isCallVideo
      ? `<svg viewBox="0 0 24 24"><path d="M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z"/></svg>`
      : `<svg viewBox="0 0 24 24"><path d="M20.01 15.38c-1.23 0-2.42-.2-3.53-.56-.35-.12-.74-.03-1.01.24l-1.57 1.97c-2.83-1.35-5.48-3.9-6.89-6.83l1.95-1.66c.27-.28.35-.67.24-1.02-.37-1.11-.56-2.3-.56-3.53 0-.54-.45-.99-.99-.99H4.19C3.65 3 3 3.24 3 3.99 3 13.28 10.73 21 20.01 21c.71 0 .99-.63.99-1.18v-3.45c0-.54-.45-.99-.99-.99z"/></svg>`;

    bodyHtml = `
      <div class="msg-call-card ${status === 'missed' ? 'is-missed' : ''}">
        <div class="call-card-icon-box ${status === 'missed' ? 'missed' : (isMe ? 'outgoing' : 'incoming')}">
          ${iconSvg}
        </div>
        <div class="call-card-info">
          <div class="call-card-title">${escapeHtml(callTitle)}</div>
          <div class="call-card-subtitle">${escapeHtml(callSubtitle)}</div>
        </div>
        <button class="call-card-retry-btn" onclick="startWebRTCCall('${isCallVideo ? 'video' : 'voice'}')" title="Gọi lại">
          Gọi lại
        </button>
      </div>
    `;
  } else if (msg.message_type === 'location') {
    let lat = msg.latitude;
    let lng = msg.longitude;
    let locAddress = msg.location_address || msg.content || 'Vị trí đã chia sẻ';
    if ((!lat || !lng) && msg.code_language && msg.code_language.includes(',')) {
      const parts = msg.code_language.split(',');
      lat = parseFloat(parts[0]);
      lng = parseFloat(parts[1]);
    }
    if (!lat) lat = 15.9753;
    if (!lng) lng = 108.2524;
    const mapPreviewUrl = `/api/map_preview/?lat=${parseFloat(lat).toFixed(6)}&lng=${parseFloat(lng).toFixed(6)}&z=16&w=360&h=185`;
    const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
    const gmapsDirUrl = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
    const coordsShort = `${parseFloat(lat).toFixed(5)}, ${parseFloat(lng).toFixed(5)}`;
    const coordsStr = `${parseFloat(lat).toFixed(6)}, ${parseFloat(lng).toFixed(6)}`;

    bodyHtml = `
      <div class="msg-location-card">
        <a href="${gmapsUrl}" target="_blank" rel="noopener noreferrer" class="loc-card-map-link" title="Mở vị trí trên Google Maps">
          <img src="${mapPreviewUrl}" alt="${escapeHtml(locAddress)}" loading="lazy" class="loc-card-map-img">
          <span class="loc-card-open-pill">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
            Google Maps
          </span>
        </a>
        <div class="loc-card-info">
          <div class="loc-card-title">${escapeHtml(locAddress)}</div>
          <div class="loc-card-coords">${coordsShort}</div>
        </div>
        <div class="loc-card-actions">
          <a href="${gmapsDirUrl}" target="_blank" rel="noopener noreferrer" class="loc-card-action-btn primary">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="3 11 22 2 13 21 11 13 3 11"/></svg>
            <span>Chỉ đường</span>
          </a>
          <div class="loc-card-action-sep"></div>
          <button type="button" class="loc-card-action-btn" onclick="navigator.clipboard.writeText('${coordsStr}'); showToast('Đã sao chép tọa độ: ${coordsStr}');" title="Sao chép tọa độ GPS">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
            <span>Sao chép</span>
          </button>
        </div>
      </div>
    `;
  } else {
    let textContent = msg.content || '';
    if (textContent.startsWith('[ENC:AES-256-GCM]')) {
      textContent = textContent.replace('[ENC:AES-256-GCM]', '');
    }
    bodyHtml = `<div class="msg-text-body">${escapeHtml(textContent)}</div>`;
  }

  let quoteHtml = '';
  if (msg.reply_to_details && !isRecalled) {
    const qSender = escapeHtml(msg.reply_to_details.sender_name || 'Người dùng');
    let qSnippet = msg.reply_to_details.content || '';
    if (msg.reply_to_details.message_type === 'image') qSnippet = '[Hình ảnh]';
    else if (msg.reply_to_details.message_type === 'file') qSnippet = '[Tệp tin]';
    else if (msg.reply_to_details.message_type === 'audio') qSnippet = '[Tin nhắn thoại]';
    else if (msg.reply_to_details.message_type === 'code') qSnippet = '[Đoạn mã code]';
    else if (msg.reply_to_details.message_type === 'location') qSnippet = `[Vị trí] ${msg.reply_to_details.location_address || msg.reply_to_details.content || ''}`;

    quoteHtml = `
      <div class="msg-quote-card" onclick="scrollToMessage(${msg.reply_to_details.id})" title="Nhấp để cuộn tới tin nhắn được trích dẫn">
        <div class="quote-body">
          <div class="quote-sender">${qSender}</div>
          <div class="quote-snippet">${escapeHtml(qSnippet)}</div>
        </div>
      </div>
    `;
  }

  const reactionsHtml = buildReactionsRowHtml(msg);

  const actionsToolbarHtml = `
    <div class="msg-actions-toolbar">
      <div class="quick-reactions">
        <button type="button" class="react-btn" onclick="event.stopPropagation(); toggleReaction(${msg.id}, '❤️')" title="Yêu thích">❤️</button>
        <button type="button" class="react-btn" onclick="event.stopPropagation(); toggleReaction(${msg.id}, '👍')" title="Thích">👍</button>
        <button type="button" class="react-btn" onclick="event.stopPropagation(); toggleReaction(${msg.id}, '😂')" title="Haha">😂</button>
        <button type="button" class="react-btn" onclick="event.stopPropagation(); toggleReaction(${msg.id}, '😮')" title="Wow">😮</button>
        <button type="button" class="react-btn" onclick="event.stopPropagation(); toggleReaction(${msg.id}, '😢')" title="Buồn">😢</button>
        <button type="button" class="react-btn" onclick="event.stopPropagation(); toggleReaction(${msg.id}, '😡')" title="Phẫn nộ">😡</button>
      </div>
      <div class="action-divider"></div>
      <button type="button" class="msg-action-icon-btn" onclick="startReplyMessage(${msg.id})" title="Trả lời">
        <svg viewBox="0 0 24 24"><path d="M10 9V5l-7 7 7 7v-4.1c5 0 8.5 1.6 11 5.1-1-5-4-10-11-11z"/></svg>
      </button>
      <button type="button" class="msg-action-icon-btn" onclick="pinConversationMessage(${msg.id})" title="Ghim tin nhắn">
        <svg viewBox="0 0 24 24"><path d="M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z"/></svg>
      </button>
      <div class="msg-more-dropdown-container">
        <button type="button" class="msg-action-icon-btn btn-more" onclick="toggleMsgMoreMenu(event, ${msg.id})" title="Thao tác khác">
          <svg viewBox="0 0 24 24"><path d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z"/></svg>
        </button>
        <div class="msg-more-menu" id="msgMoreMenu_${msg.id}">
          <div class="msg-more-item" onclick="openForwardModal(${msg.id})"><span>↗️ Chuyển tiếp</span></div>
          ${isMe && !isRecalled ? `<div class="msg-more-item text-danger" onclick="recallMessage(${msg.id})"><span>🚫 Thu hồi</span></div>` : ''}
          <div class="msg-more-item" onclick="deleteMessageForMe(${msg.id})"><span>🗑️ Xóa ở phía tôi</span></div>
          <div class="msg-more-item" onclick="copyMessageContent(${msg.id})"><span>📋 Sao chép tin nhắn</span></div>
        </div>
      </div>
    </div>
  `;

  let statusHtml = '';
  if (isMe && !isRecalled) {
    const members = state.currentConversation?.members || [];
    const otherMembers = members.filter(m => m.id !== (state.currentUser ? state.currentUser.id : null));

    if (state.currentConversation?.is_group) {
      const readers = otherMembers.filter(m => (m.last_read_message_id || 0) >= msg.id);
      if (readers.length > 0) {
        const names = readers.map(r => r.display_name).join(', ');
        const avatarImgs = readers.slice(0, 3).map(r => `<img src="${r.avatar_url}" title="${escapeHtml(r.display_name)} đã xem" />`).join('');
        const moreCount = readers.length > 3 ? `<span style="font-size:10px; margin-left:2px; font-weight:700;">+${readers.length - 3}</span>` : '';
        statusHtml = `
          <div class="msg-status-indicator seen" title="${escapeHtml(names)} đã xem">
            <span class="msg-status-text">Đã xem</span>
            <div class="seen-avatars-cluster">${avatarImgs}${moreCount}</div>
          </div>
        `;
      } else {
        statusHtml = `
          <div class="msg-status-indicator delivered" title="Đã nhận">
            <span class="msg-status-text">Đã nhận</span>
            <span>✓✓</span>
          </div>
        `;
      }
    } else {
      const other = otherMembers[0];
      if (other && (other.last_read_message_id || 0) >= msg.id) {
        statusHtml = `
          <div class="msg-status-indicator seen" title="${escapeHtml(other.display_name)} đã xem">
            <span class="msg-status-text">Đã xem</span>
            <img class="seen-mini-avatar" src="${other.avatar_url}" alt="${escapeHtml(other.display_name)}">
          </div>
        `;
      } else {
        statusHtml = `
          <div class="msg-status-indicator delivered" title="Đã nhận">
            <span class="msg-status-text">Đã nhận</span>
            <span>✓✓</span>
          </div>
        `;
      }
    }
  }

  const sName = msg.sender_name || msg.sender || 'Hệ thống';
  const sFallback = makeInitialsAvatar(sName);
  const sAvatar = msg.sender_avatar || sFallback;

  row.innerHTML = `
    ${actionsToolbarHtml}
    <img class="msg-avatar" src="${sAvatar}" onerror="this.onerror=null; this.src='${sFallback}';" alt="">
    <div class="msg-content-wrapper">
      <span class="msg-sender-name">${escapeHtml(sName)}</span>
      <div class="msg-bubble">
        ${quoteHtml}
        ${bodyHtml}
        <div class="msg-meta-row">
          <span>${formatMessageTime(msg)}</span>
          ${msg.is_encrypted ? '<span title="Được bảo vệ bằng mã hóa đầu cuối E2EE (AES-256-GCM)" style="font-size:10.5px; margin-left:4px; opacity:0.85; cursor:help;">🛡️</span>' : ''}
          ${statusHtml}
        </div>
      </div>
      ${reactionsHtml}
    </div>
  `;
  return row;
}

function appendMessageToTimeline(msg) {
  const timeline = document.getElementById('chatTimeline');
  if (!timeline || !msg) return;
  if (!_matchesCloudFilter(msg)) return;

  const emptyState = timeline.querySelector('.empty-chat-state');
  if (emptyState) timeline.innerHTML = '';

  const msgDateKey = getMessageDateKey(msg.created_at);
  const lastRowWithDate = timeline.querySelector('.message-row:last-of-type');
  const prevDateKey = lastRowWithDate ? lastRowWithDate.dataset.dateKey : '';
  if (msgDateKey && msgDateKey !== prevDateKey) {
    const dateDivider = document.createElement('div');
    dateDivider.className = 'date-divider';
    dateDivider.dataset.dateKey = msgDateKey;
    dateDivider.innerHTML = `<span class="date-pill">${formatDateLabel(msg.created_at)}</span>`;
    timeline.appendChild(dateDivider);
  }

  timeline.appendChild(buildMessageRowElement(msg));
}

function updateMessageRowReactions(msg) {
  if (!msg) return;
  const row = document.querySelector(`.message-row[data-msg-id="${msg.id}"]`) ||
              (msg.temp_id ? document.querySelector(`.message-row[data-msg-id="${msg.temp_id}"]`) : null);
  if (!row) return;
  const wrapper = row.querySelector('.msg-content-wrapper');
  if (!wrapper) return;
  const existing = wrapper.querySelector('.msg-reactions-row');
  const html = buildReactionsRowHtml(msg);
  if (existing) {
    if (html) existing.outerHTML = html;
    else existing.remove();
  } else if (html) {
    wrapper.insertAdjacentHTML('beforeend', html);
  }
}

function updateMessageRowRecalled(msg) {
  if (!msg) return;
  const row = document.querySelector(`.message-row[data-msg-id="${msg.id}"]`);
  if (!row) return;
  const newRow = buildMessageRowElement(msg);
  row.replaceWith(newRow);
}

function renderTimeline() {
  const timeline = document.getElementById('chatTimeline');
  if (!timeline) return;

  let messagesToRender = state.messages;
  const isCloud = state.currentConversation?.is_cloud || state.currentConversation?.title === 'Cloud của tôi';
  if (isCloud && state.cloudFilterCat && state.cloudFilterCat !== 'all') {
    messagesToRender = state.messages.filter(_matchesCloudFilter);
  }

  if (messagesToRender.length === 0) {
    const convTitle = state.currentConversation?.title || 'Cuộc trò chuyện';
    const convAvatar = state.currentConversation?.avatar_url || makeInitialsAvatar(convTitle);
    timeline.innerHTML = `
      <div class="empty-chat-state" style="display:flex; flex-direction:column; align-items:center; justify-content:center; height:100%; text-align:center; padding:32px 16px; color:var(--zalo-text-muted);">
        <img src="${convAvatar}" style="width:72px; height:72px; border-radius:50%; object-fit:cover; margin-bottom:14px; box-shadow:0 4px 12px rgba(0,0,0,0.08);">
        <h4 style="margin:0 0 6px 0; color:var(--zalo-text-main); font-size:16px; font-weight:600;">${escapeHtml(convTitle)}</h4>
        <p style="margin:0; font-size:13px; max-width:320px; line-height:1.5;">${isCloud && state.cloudFilterCat !== 'all' ? 'Không tìm thấy mục nào thuộc danh mục này trong Cloud.' : 'Chưa có tin nhắn nào trong cuộc trò chuyện này.<br>Hãy gửi lời chào hoặc nhập tin nhắn bên dưới để bắt đầu!'}</p>
      </div>
    `;
    return;
  }

  // Tắt animation hàng loạt khi render lại toàn bộ lịch sử để tránh nhấp nháy/giật lag
  timeline.classList.add('no-row-anim');
  const fragment = document.createDocumentFragment();
  let lastDateKey = null;

  messagesToRender.forEach(msg => {
    const msgDateKey = getMessageDateKey(msg.created_at);
    if (msgDateKey && msgDateKey !== lastDateKey) {
      lastDateKey = msgDateKey;
      const dateDivider = document.createElement('div');
      dateDivider.className = 'date-divider';
      dateDivider.dataset.dateKey = msgDateKey;
      dateDivider.innerHTML = `<span class="date-pill">${formatDateLabel(msg.created_at)}</span>`;
      fragment.appendChild(dateDivider);
    }
    fragment.appendChild(buildMessageRowElement(msg));
  });

  timeline.innerHTML = '';
  timeline.appendChild(fragment);
  requestAnimationFrame(() => timeline.classList.remove('no-row-anim'));
}

// --------------------------------------------------------------------------
// PHASE 2 ACTIONS: Reply, Reaction, Pin, Recall, Delete
// --------------------------------------------------------------------------

function startReplyMessage(msgId) {
  const msg = state.messages.find(m => m.id === msgId);
  if (!msg) return;
  state.replyingTo = msg;
  const bar = document.getElementById('replyPreviewBar');
  const senderSpan = document.getElementById('replyQuoteSender');
  const snippetSpan = document.getElementById('replyQuoteSnippet');
  if (bar && senderSpan && snippetSpan) {
    senderSpan.innerText = msg.sender_name;
    let snippet = msg.content;
    if (msg.is_recalled) snippet = 'Tin nhắn đã được thu hồi';
    else if (msg.message_type === 'image') snippet = '[Hình ảnh]';
    else if (msg.message_type === 'file') snippet = `[Tệp tin] ${msg.attachment_name || ''}`;
    else if (msg.message_type === 'audio') snippet = '[Tin nhắn thoại]';
    else if (msg.message_type === 'code') snippet = `[Đoạn mã ${msg.code_language || 'Code'}]`;
    else if (msg.message_type === 'location') snippet = `[Vị trí] ${msg.location_address || msg.content || ''}`;
    snippetSpan.innerText = snippet;
    bar.style.display = 'flex';
  }
  const chatInput = document.getElementById('chatInputText');
  if (chatInput) chatInput.focus();
}

function cancelReply() {
  state.replyingTo = null;
  const bar = document.getElementById('replyPreviewBar');
  if (bar) bar.style.display = 'none';
}

function scrollToMessage(msgId) {
  if (!msgId) return;
  const row = document.querySelector(`.message-row[data-msg-id="${msgId}"]`);
  if (row) {
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const bubble = row.querySelector('.msg-bubble');
    if (bubble) {
      bubble.classList.add('highlight-flash');
      setTimeout(() => bubble.classList.remove('highlight-flash'), 2000);
    }
  } else {
    showToast("Tin nhắn không nằm trong các tin nhắn gần đây.");
  }
}

// Floating reaction burst animation
function triggerFloatingReaction(msgId, emoji) {
  if (!emoji) return;
  const row = document.querySelector(`.message-row[data-msg-id="${msgId}"]`);
  if (!row) return;

  const bubble = row.querySelector('.msg-bubble');
  if (!bubble) return;

  const floating = document.createElement('div');
  floating.className = 'floating-reaction-bubble';
  floating.innerText = emoji;

  const rect = bubble.getBoundingClientRect();
  floating.style.position = 'fixed';
  floating.style.left = `${rect.left + rect.width / 2 - 13}px`;
  floating.style.top = `${rect.top - 12}px`;

  document.body.appendChild(floating);
  setTimeout(() => floating.remove(), 900);
}

// Mark as read (Read receipts)
const lastMarkedReadMap = {};
function sendMarkRead(messageId) {
  if (!messageId || !state.currentConversationId) return;
  const convId = state.currentConversationId;
  const numId = parseInt(messageId);
  if (numId && lastMarkedReadMap[convId] && lastMarkedReadMap[convId] >= numId) {
    return; // Đã đánh dấu xem tin nhắn này rồi, tránh gửi lặp lại
  }
  if (numId) lastMarkedReadMap[convId] = numId;

  // Send via WebSocket (0ms)
  if (state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
    state.chatSocket.send(JSON.stringify({
      type: 'mark_read',
      conversation_id: state.currentConversationId,
      last_message_id: numId || messageId
    }));
  } else {
    // Chỉ fallback gọi API HTTP khi WebSocket chưa kết nối
    fetch(`/api/conversations/${state.currentConversationId}/mark_read/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken')
      },
      body: JSON.stringify({ last_message_id: numId || messageId })
    }).catch(() => {});
  }
}

// Update read statuses in timeline dynamically
function updateTimelineReadStatuses() {
  const members = state.currentConversation?.members || [];
  const otherMembers = members.filter(m => m.id !== (state.currentUser ? state.currentUser.id : null));

  document.querySelectorAll('.message-row.me').forEach(row => {
    const msgId = parseInt(row.dataset.msgId);
    if (!msgId) return;

    const metaRow = row.querySelector('.msg-meta-row');
    if (!metaRow) return;

    let isRead = false;
    let readers = [];
    if (state.currentConversation?.is_group) {
      readers = otherMembers.filter(m => (m.last_read_message_id || 0) >= msgId);
      isRead = readers.length > 0;
    } else {
      const other = otherMembers[0];
      isRead = other && (other.last_read_message_id || 0) >= msgId;
      if (other && isRead) readers = [other];
    }

    if (isRead) {
      const names = readers.map(r => r.display_name).join(', ');
      let newHtml = '';
      if (state.currentConversation?.is_group) {
        const avatarImgs = readers.slice(0, 3).map(r => `<img src="${r.avatar_url}" title="${escapeHtml(r.display_name)} đã xem" />`).join('');
        const moreCount = readers.length > 3 ? `<span style="font-size:10px; margin-left:2px; font-weight:700;">+${readers.length - 3}</span>` : '';
        newHtml = `
          <div class="msg-status-indicator seen" title="${escapeHtml(names)} đã xem">
            <span class="msg-status-text">Đã xem</span>
            <div class="seen-avatars-cluster">${avatarImgs}${moreCount}</div>
          </div>
        `;
      } else {
        const other = readers[0];
        newHtml = `
          <div class="msg-status-indicator seen" title="${escapeHtml(other.display_name)} đã xem">
            <span class="msg-status-text">Đã xem</span>
            <img class="seen-mini-avatar" src="${other.avatar_url}" alt="${escapeHtml(other.display_name)}">
          </div>
        `;
      }

      const existing = metaRow.querySelector('.msg-status-indicator');
      if (existing) {
        existing.outerHTML = newHtml;
      } else {
        metaRow.insertAdjacentHTML('beforeend', newHtml);
      }
    }
  });
}

async function toggleReaction(msgId, emoji) {
  if (!state.currentConversationId) return;

  // Tìm ID thực tế nếu là tin nhắn có temp_id
  const targetMsg = state.messages.find(m => m.id === msgId || m.temp_id === msgId || parseInt(m.id) === parseInt(msgId));
  const effectiveId = (targetMsg && targetMsg.id && targetMsg.id < 1000000000000) ? targetMsg.id : msgId;

  triggerFloatingReaction(effectiveId, emoji);

  // ✨ Hiển thị ngay biểu tượng cảm xúc dưới tin nhắn (0ms Optimistic UI)
  if (targetMsg) {
    if (!targetMsg.reactions) targetMsg.reactions = [];
    const currentUsername = state.currentUser ? state.currentUser.username : '';
    let rObj = targetMsg.reactions.find(r => r.emoji === emoji);
    if (rObj) {
      if (rObj.users && rObj.users.includes(currentUsername)) {
        rObj.users = rObj.users.filter(u => u !== currentUsername);
        rObj.count = rObj.users.length;
        if (rObj.count === 0) {
          targetMsg.reactions = targetMsg.reactions.filter(r => r.emoji !== emoji);
        }
      } else {
        if (!rObj.users) rObj.users = [];
        rObj.users.push(currentUsername);
        rObj.count = rObj.users.length;
      }
    } else {
      targetMsg.reactions.push({
        emoji: emoji,
        count: 1,
        users: [currentUsername],
        has_reacted: true
      });
    }
    updateMessageRowReactions(targetMsg);
  }

  // Gửi duy nhất 1 kênh: Nếu WebSocket đang mở -> gửi qua Socket TCP.
  // Tuyệt đối không gửi trùng lặp cả Socket lẫn HTTP fetch để tránh bị bật rồi tắt lại!
  if (state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
    state.chatSocket.send(JSON.stringify({
      type: 'REACTION',
      message_id: effectiveId,
      emoji: emoji,
      conversation_id: state.currentConversationId
    }));
  } else {
    try {
      const res = await fetch(`/api/messages/${effectiveId}/react/`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': getCookie('csrftoken'),
        },
        body: JSON.stringify({ emoji: emoji, conversation_id: state.currentConversationId })
      });
      const data = await res.json();
      if (res.ok && data.reactions && targetMsg) {
        targetMsg.reactions = data.reactions;
        updateMessageRowReactions(targetMsg);
      }
    } catch (err) {
      console.error("Lỗi thả cảm xúc HTTP:", err);
    }
  }
}

function _openAppDialog({ title = 'Xác nhận', message = '', mode = 'confirm', defaultValue = '', placeholder = '', confirmText = 'Xác nhận', cancelText = 'Hủy', danger = false }) {
  return new Promise((resolve) => {
    const modal = document.getElementById('appDialogModal');
    const titleEl = document.getElementById('appDialogTitle');
    const msgEl = document.getElementById('appDialogMessage');
    const inputWrap = document.getElementById('appDialogInputWrap');
    const inputEl = document.getElementById('appDialogInput');
    const btnOk = document.getElementById('appDialogConfirmBtn');
    const btnCancel = document.getElementById('appDialogCancelBtn');
    const btnClose = document.getElementById('appDialogCloseBtn');

    if (!modal || !btnOk || !btnCancel) {
      resolve(mode === 'prompt' ? null : false);
      return;
    }

    if (titleEl) titleEl.textContent = title;
    if (msgEl) msgEl.textContent = message;
    btnOk.textContent = confirmText;
    btnCancel.textContent = cancelText;
    btnOk.classList.toggle('btn-danger', !!danger);

    if (mode === 'prompt') {
      if (inputWrap) inputWrap.style.display = 'block';
      if (inputEl) {
        inputEl.value = defaultValue || '';
        inputEl.placeholder = placeholder || '';
      }
    } else {
      if (inputWrap) inputWrap.style.display = 'none';
    }

    const finish = (val) => {
      modal.classList.remove('active');
      btnOk.onclick = null;
      btnCancel.onclick = null;
      if (btnClose) btnClose.onclick = null;
      modal.onclick = null;
      document.removeEventListener('keydown', onKey);
      resolve(val);
    };

    const onKey = (e) => {
      if (!modal.classList.contains('active')) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(mode === 'prompt' ? null : false);
      } else if (e.key === 'Enter' && (mode === 'prompt' || document.activeElement !== btnCancel)) {
        e.preventDefault();
        finish(mode === 'prompt' ? (inputEl ? inputEl.value : '') : true);
      }
    };

    btnOk.onclick = () => finish(mode === 'prompt' ? (inputEl ? inputEl.value : '') : true);
    btnCancel.onclick = () => finish(mode === 'prompt' ? null : false);
    if (btnClose) btnClose.onclick = () => finish(mode === 'prompt' ? null : false);
    modal.onclick = (e) => { if (e.target === modal) finish(mode === 'prompt' ? null : false); };
    document.addEventListener('keydown', onKey);

    modal.classList.add('active');
    if (mode === 'prompt' && inputEl) {
      setTimeout(() => { inputEl.focus(); inputEl.select(); }, 40);
    } else {
      setTimeout(() => btnOk.focus(), 40);
    }
  });
}

function showAppConfirm(message, opts = {}) {
  return _openAppDialog({
    mode: 'confirm',
    title: opts.title || 'Xác nhận thao tác',
    message,
    confirmText: opts.confirmText || 'Đồng ý',
    cancelText: opts.cancelText || 'Hủy',
    danger: !!opts.danger
  });
}

function showAppPrompt(message, defaultValue = '', opts = {}) {
  return _openAppDialog({
    mode: 'prompt',
    title: opts.title || 'Nhập thông tin',
    message,
    defaultValue,
    placeholder: opts.placeholder || '',
    confirmText: opts.confirmText || 'Lưu thay đổi',
    cancelText: opts.cancelText || 'Hủy'
  });
}

async function recallMessage(msgId) {
  const ok = await showAppConfirm(
    "Bạn có chắc chắn muốn thu hồi tin nhắn này? Tin nhắn sẽ được thu hồi với tất cả thành viên trong cuộc trò chuyện.",
    { title: "Thu hồi tin nhắn", confirmText: "Thu hồi", danger: true }
  );
  if (!ok) {
    return;
  }

  // Gửi thông điệp thu hồi qua Socket TCP
  if (state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
    state.chatSocket.send(JSON.stringify({
      type: 'RECALL',
      message_id: msgId,
      conversation_id: state.currentConversationId
    }));
  }

  try {
    const res = await fetch(`/api/messages/${msgId}/recall/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken'),
      },
      body: JSON.stringify({ conversation_id: state.currentConversationId })
    });
    const data = await res.json();
    if (res.ok) {
      const msg = state.messages.find(m => m.id === msgId);
      if (msg) {
        msg.is_recalled = true;
        msg.content = 'Tin nhắn đã được thu hồi';
        updateMessageRowRecalled(msg);
      }
      if (state.currentConversation?.pinned_message?.id === msgId) {
        state.currentConversation.pinned_message.snippet = 'Tin nhắn đã được thu hồi';
        updatePinnedMessageBanner(state.currentConversation.pinned_message);
      }
      showToast(data.message || 'Đã thu hồi tin nhắn thành công!');
    } else {
      showToast(data.error || 'Không thể thu hồi tin nhắn này!');
    }
  } catch (err) {
    console.error("Lỗi thu hồi tin nhắn:", err);
  }
}

async function deleteMessageForMe(msgId) {
  const ok = await showAppConfirm(
    "Tin nhắn này sẽ bị ẩn chỉ ở phía bạn. Bạn có muốn tiếp tục?",
    { title: "Xóa ở phía tôi", confirmText: "Xóa", danger: true }
  );
  if (!ok) {
    return;
  }
  try {
    const res = await fetch(`/api/messages/${msgId}/delete/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken'),
      }
    });
    const data = await res.json();
    if (res.ok) {
      state.messages = state.messages.filter(m => m.id !== msgId);
      const row = document.querySelector(`.message-row[data-msg-id="${msgId}"]`);
      if (row) row.remove();
      if (state.messages.length === 0) renderTimeline();
      showToast(data.message || 'Đã xóa tin nhắn ở phía bạn.');
    } else {
      showToast(data.error || 'Không thể xóa tin nhắn!');
    }
  } catch (err) {
    console.error("Lỗi xóa tin nhắn:", err);
  }
}

async function pinConversationMessage(msgId) {
  if (!state.currentConversationId) return;
  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/pin_message/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken'),
      },
      body: JSON.stringify({ message_id: msgId })
    });
    const data = await res.json();
    if (res.ok) {
      if (state.currentConversation) {
        state.currentConversation.pinned_message = data.pinned_message;
      }
      updatePinnedMessageBanner(data.pinned_message);
      showToast(data.message || 'Đã ghim tin nhắn lên đầu hội thoại!');
    } else {
      showToast(data.error || 'Không thể ghim tin nhắn!');
    }
  } catch (err) {
    console.error("Lỗi ghim tin nhắn:", err);
  }
}

async function unpinConversationMessage() {
  if (!state.currentConversationId) return;
  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/pin_message/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken'),
      },
      body: JSON.stringify({ message_id: null })
    });
    const data = await res.json();
    if (res.ok) {
      if (state.currentConversation) {
        state.currentConversation.pinned_message = null;
      }
      updatePinnedMessageBanner(null);
      showToast('Đã bỏ ghim tin nhắn.');
    }
  } catch (err) {
    console.error("Lỗi bỏ ghim tin nhắn:", err);
  }
}

function updatePinnedMessageBanner(pinnedMsg) {
  const banner = document.getElementById('pinnedMessageBanner');
  const senderSpan = document.getElementById('pinnedMessageSender');
  const textSpan = document.getElementById('pinnedMessageText');
  if (!banner) return;

  if (pinnedMsg) {
    state.pinnedMessageId = pinnedMsg.id;
    if (senderSpan) senderSpan.innerText = pinnedMsg.sender_name + ': ';
    if (textSpan) textSpan.innerText = pinnedMsg.snippet;
    banner.style.display = 'flex';
  } else {
    state.pinnedMessageId = null;
    banner.style.display = 'none';
  }
}

function toggleMsgMoreMenu(e, msgId) {
  e.stopPropagation();
  const menu = document.getElementById(`msgMoreMenu_${msgId}`);
  if (!menu) return;
  const isShown = menu.classList.contains('show');
  document.querySelectorAll('.msg-more-menu.show').forEach(m => m.classList.remove('show'));
  if (!isShown) {
    menu.classList.add('show');
  }
}

function copyMessageContent(msgId) {
  const msg = state.messages.find(m => m.id === msgId);
  if (!msg) return;
  const textToCopy = msg.is_recalled ? 'Tin nhắn đã được thu hồi' : (msg.content || '');
  if (textToCopy) {
    navigator.clipboard.writeText(textToCopy).then(() => {
      showToast('Đã sao chép tin nhắn vào bộ nhớ tạm!');
    });
  }
}

let _loadConvTimer = null;
function updateConversationPreviewInPlace(convId, previewText, timeLabel) {
  const cid = parseInt(convId);
  if (!cid) return false;
  const convObj = state.conversations.find(c => parseInt(c.id) === cid);
  if (!convObj) return false;

  if (previewText) {
    if (typeof convObj.last_message === 'object' && convObj.last_message) {
      convObj.last_message.preview = previewText;
    } else {
      convObj.last_message = { preview: previewText, type: 'text' };
    }
  }
  if (timeLabel) {
    convObj.time_label = timeLabel;
    convObj.updated_at = timeLabel;
  }

  const container = document.getElementById('conversationsContainer');
  const itemEl = container?.querySelector(`.conversation-item[data-conv-id="${cid}"]`);
  if (!itemEl) return false;

  const snippetEl = itemEl.querySelector('.item-snippet');
  if (snippetEl && previewText) {
    snippetEl.textContent = previewText;
    snippetEl.title = previewText;
  }
  const timeEl = itemEl.querySelector('.item-time');
  if (timeEl && timeLabel) {
    timeEl.textContent = timeLabel;
  }
  // Đưa lên đầu danh sách (ngay dưới các hội thoại ghim nếu hội thoại này không ghim)
  if (!convObj.is_pinned && container) {
    const firstUnpinned = container.querySelector('.conversation-item:not(.is-pinned)');
    if (firstUnpinned && firstUnpinned !== itemEl) {
      container.insertBefore(itemEl, firstUnpinned);
    }
  }
  return true;
}

function scheduleLoadConversations(newMsgHint = null) {
  if (newMsgHint && newMsgHint.conversation_id) {
    let preview = newMsgHint.content || '';
    if (newMsgHint.message_type === 'image') preview = '[Hình ảnh]';
    else if (newMsgHint.message_type === 'video') preview = '[Video]';
    else if (newMsgHint.message_type === 'audio') preview = '[Tin nhắn thoại]';
    else if (newMsgHint.message_type === 'file') preview = `[Tệp tin] ${newMsgHint.attachment_name || ''}`.trim();
    else if (newMsgHint.message_type === 'location') preview = `[Vị trí] ${newMsgHint.location_address || ''}`.trim();
    else if (preview.startsWith('[ENC:AES-256-GCM]')) preview = preview.replace('[ENC:AES-256-GCM]', '');

    const updated = updateConversationPreviewInPlace(
      newMsgHint.conversation_id,
      preview,
      newMsgHint.formatted_time || ''
    );
    if (updated) return; // Đã cập nhật trực tiếp DOM cực mượt, không cần render lại toàn bộ cột trái!
  }
  if (_loadConvTimer) clearTimeout(_loadConvTimer);
  _loadConvTimer = setTimeout(() => {
    _loadConvTimer = null;
    loadConversations();
  }, 150);
}

let _mediaScrollRaf = null;
function onTimelineMediaLoaded() {
  const timeline = document.getElementById('chatTimeline');
  if (!timeline) return;
  const distFromBottom = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight;
  if (distFromBottom > 320) return;
  if (_mediaScrollRaf) return;
  _mediaScrollRaf = requestAnimationFrame(() => {
    _mediaScrollRaf = null;
    timeline.scrollTop = timeline.scrollHeight;
  });
}

function scrollChatToBottom(smooth = false) {
  const timeline = document.getElementById('chatTimeline');
  if (!timeline) return;

  if (smooth) {
    timeline.scrollTo({ top: timeline.scrollHeight, behavior: 'smooth' });
  } else {
    timeline.scrollTop = timeline.scrollHeight;
  }
  requestAnimationFrame(() => {
    timeline.scrollTop = timeline.scrollHeight;
  });
  setTimeout(() => {
    timeline.scrollTop = timeline.scrollHeight;
  }, 60);
}

function copyCode(btn) {
  const pre = btn.closest('.code-snippet-box')?.querySelector('code');
  if (pre) {
    navigator.clipboard.writeText(pre.innerText).then(() => {
      const original = btn.innerText;
      btn.innerText = 'Đã chép!';
      setTimeout(() => btn.innerText = original, 2000);
    });
  }
}

function openLightbox(url) {
  const modal = document.getElementById('imageLightboxModal');
  const img = document.getElementById('lightboxImg');
  const download = document.getElementById('lightboxDownloadBtn');
  if (img) img.src = url;
  if (download) {
    download.href = url;
    const fname = (url || '').split('/').pop().split('?')[0] || 'vku_netchat_image.jpg';
    download.setAttribute('download', fname);
  }
  if (modal) modal.classList.add('active');
}

function _formatAudioTime(sec) {
  if (!isFinite(sec) || sec < 0) return '00:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function togglePlayAudio(btn, url) {
  let audio = btn._audioInstance;
  const card = btn.closest('.msg-audio-card');
  const bars = card?.querySelectorAll('.wave-bar') || [];
  const fillEl = card?.querySelector('.audio-progress-fill');
  const durEl = card?.querySelector('.audio-duration-label');
  if (durEl && !btn._origDurLabel) btn._origDurLabel = durEl.textContent;

  if (!audio || btn._audioUrl !== url) {
    if (audio) {
      try { audio.pause(); } catch (e) {}
    }
    audio = new Audio(url);
    btn._audioInstance = audio;
    btn._audioUrl = url;
    audio.ontimeupdate = () => {
      if (audio.duration && isFinite(audio.duration)) {
        const pct = Math.min(100, Math.max(0, (audio.currentTime / audio.duration) * 100));
        if (fillEl) fillEl.style.width = `${pct.toFixed(1)}%`;
        if (durEl) durEl.textContent = `${_formatAudioTime(audio.currentTime)} / ${_formatAudioTime(audio.duration)}`;
      }
    };
    audio.onended = () => {
      btn.innerHTML = '▶';
      bars.forEach(b => b.classList.remove('active'));
      if (fillEl) fillEl.style.width = '0%';
      if (durEl && btn._origDurLabel) durEl.textContent = btn._origDurLabel;
    };
  }

  if (audio.paused) {
    audio.play().catch(err => {
      console.warn("Lỗi phát âm thanh:", err);
      showToast("Không thể phát tệp ghi âm này!");
      btn.innerHTML = '▶';
      bars.forEach(b => b.classList.remove('active'));
    });
    btn.innerHTML = '⏸';
    bars.forEach(b => b.classList.add('active'));
  } else {
    audio.pause();
    btn.innerHTML = '▶';
    bars.forEach(b => b.classList.remove('active'));
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const lb = document.getElementById('imageLightboxModal');
    if (lb && lb.classList.contains('active')) {
      closeModal('imageLightboxModal');
    }
  }
});

// ==============================================================================
// 4. SENDING MESSAGES (Text, Image, Audio, Code)
// ==============================================================================

function handleSelectedImageForPreview(file) {
  if (!file) return;
  state.pendingAttachedImage = file;
  const bar = document.getElementById('chatAttachmentPreviewBar');
  const thumb = document.getElementById('attachedImagePreviewThumb');
  const thumbVid = document.getElementById('attachedVideoPreviewThumb');
  const nameEl = document.getElementById('attachedImageName');
  const sizeEl = document.getElementById('attachedImageSize');
  const input = document.getElementById('chatInputText');

  const isVideo = (file.type && file.type.startsWith('video/')) || 
    ['.mp4', '.mov', '.mkv', '.avi', '.webm', '.flv', '.wmv'].some(ext => file.name.toLowerCase().endsWith(ext));

  if (isVideo) {
    if (thumb) thumb.style.display = 'none';
    if (thumbVid) {
      thumbVid.src = URL.createObjectURL(file);
      thumbVid.style.display = 'block';
    }
  } else {
    if (thumbVid) {
      thumbVid.style.display = 'none';
      thumbVid.src = '';
    }
    if (thumb) {
      thumb.src = URL.createObjectURL(file);
      thumb.style.display = 'block';
    }
  }

  if (nameEl) nameEl.innerText = file.name;
  if (sizeEl) sizeEl.innerText = `${(file.size / 1024).toFixed(1)} KB`;
  if (bar) bar.style.display = 'flex';

  if (input) {
    input.placeholder = isVideo ? "Nhập chú thích cho video và nhấn Enter để gửi..." : "Nhập tin nhắn kèm theo ảnh và nhấn Enter để gửi...";
    input.focus();
  }
}

function clearAttachedImagePreview() {
  state.pendingAttachedImage = null;
  const bar = document.getElementById('chatAttachmentPreviewBar');
  const thumb = document.getElementById('attachedImagePreviewThumb');
  const thumbVid = document.getElementById('attachedVideoPreviewThumb');
  const input = document.getElementById('chatInputText');
  if (thumbVid) {
    thumbVid.src = '';
    thumbVid.style.display = 'none';
  }
  if (thumb) thumb.style.display = 'block';
  if (bar) bar.style.display = 'none';
  if (input) {
    const convTitle = state.currentConversation?.title || state.currentConversation?.name || 'hội thoại';
    input.placeholder = `Nhập @, tin nhắn tới ${convTitle}`;
  }
}

async function sendTextMessage() {
  const input = document.getElementById('chatInputText');
  const content = input?.value.trim() || '';

  // 1. Nếu có tệp ảnh hoặc video đang đính kèm chờ gửi -> gửi kèm nội dung tin nhắn (Caption)
  if (state.pendingAttachedImage) {
    const file = state.pendingAttachedImage;
    clearAttachedImagePreview();
    input.value = '';
    input.style.height = 'auto';

    const isVideo = (file.type && file.type.startsWith('video/')) || 
      ['.mp4', '.mov', '.mkv', '.avi', '.webm', '.flv', '.wmv'].some(ext => file.name.toLowerCase().endsWith(ext));

    if (isVideo) {
      await uploadVideoMessage(file, content);
    } else {
      await uploadImageMessage(file, content);
    }
    return;
  }

  // 2. Gửi tin nhắn văn bản thông thường
  if (!content || !state.currentConversationId) return;

  input.value = '';
  input.style.height = 'auto';

  const replyToId = state.replyingTo ? state.replyingTo.id : null;
  cancelReply();

  // Reset typing state
  if (state.isTypingSent && state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
    state.isTypingSent = false;
    state.chatSocket.send(JSON.stringify({ type: 'typing', is_typing: false }));
  }

  // ✨ OPTIMISTIC UI: Hiện tin nhắn + icon ngay tức thì trên màn hình (0ms latency, qua luôn không cần chờ)
  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const tempMsgId = Date.now();
  const optimisticMsg = {
    id: tempMsgId,
    temp_id: tempMsgId,
    conversation_id: state.currentConversationId,
    sender_id: state.currentUser?.id || 0,
    sender_name: state.currentUser?.display_name || state.currentUser?.username || 'Tôi',
    sender_avatar: state.currentUser?.avatar_url || '',
    is_me: true,
    message_type: 'text',
    content: content,
    is_encrypted: true,
    formatted_time: timeStr,
    timestamp: timeStr,
    created_at: now.toISOString(),
    is_recalled: false,
    reactions: []
  };

  state.messages.push(optimisticMsg);
  state.lastMessageId = tempMsgId;
  appendMessageToTimeline(optimisticMsg);
  scrollChatToBottom();
  playNotificationSound();

  // Cập nhật xem trước trong danh sách hội thoại bên trái ngay lập tức
  const currentConv = state.conversations.find(c => c.id === state.currentConversationId);
  if (currentConv) {
    currentConv.last_message = { preview: content, type: 'text', time_ago: timeStr };
    currentConv.time_label = timeStr;
    renderConversationsList();
  }

  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/send/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken'),
      },
      body: JSON.stringify({
        message_type: 'text',
        content: content,
        reply_to_id: replyToId
      })
    });
    const result = await res.json();
    if (!res.ok) {
      showToast(result.error || "Gửi tin nhắn thất bại!");
    } else if (result.id) {
      syncOptimisticMessageId(tempMsgId, result.id, result);
    }
  } catch (err) {
    console.error("Lỗi gửi tin nhắn:", err);
  }
}

async function uploadImageMessage(file, captionText = '') {
  if (!file || !state.currentConversationId) return;

  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const tempMsgId = Date.now();
  const localBlobUrl = URL.createObjectURL(file);
  const optimisticMsg = {
    id: tempMsgId,
    temp_id: tempMsgId,
    conversation_id: state.currentConversationId,
    sender_id: state.currentUser?.id || 0,
    sender_name: state.currentUser?.display_name || state.currentUser?.username || 'Tôi',
    sender_avatar: state.currentUser?.avatar_url || '',
    is_me: true,
    message_type: 'image',
    content: captionText.trim(),
    attachment_url: localBlobUrl,
    attachment_name: file.name,
    formatted_time: timeStr,
    timestamp: timeStr,
    created_at: now.toISOString(),
    is_recalled: false,
    reactions: []
  };

  state.messages.push(optimisticMsg);
  state.lastMessageId = tempMsgId;
  appendMessageToTimeline(optimisticMsg);
  scrollChatToBottom();
  playNotificationSound();

  const formData = new FormData();
  formData.append('message_type', 'image');
  formData.append('attachment', file);
  formData.append('file', file);
  formData.append('content', captionText.trim());

  if (state.replyingTo) {
    formData.append('reply_to_id', state.replyingTo.id);
    cancelReply();
  }

  showToast("Đang gửi hình ảnh...");
  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/send/`, {
      method: 'POST',
      headers: { 'X-CSRFToken': getCookie('csrftoken') },
      body: formData
    });
    const newMsg = await res.json();
    if (res.ok) {
      showToast("Đã gửi ảnh thành công!");
    } else {
      showToast(newMsg.error || "Gửi ảnh thất bại!");
    }
  } catch (err) {
    showToast("Lỗi gửi tệp ảnh!");
  }
}

async function uploadVideoMessage(file, captionText = '') {
  if (!file || !state.currentConversationId) return;

  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const tempMsgId = Date.now();
  const localBlobUrl = URL.createObjectURL(file);
  const optimisticMsg = {
    id: tempMsgId,
    temp_id: tempMsgId,
    conversation_id: state.currentConversationId,
    sender_id: state.currentUser?.id || 0,
    sender_name: state.currentUser?.display_name || state.currentUser?.username || 'Tôi',
    sender_avatar: state.currentUser?.avatar_url || '',
    is_me: true,
    message_type: 'video',
    content: captionText.trim(),
    attachment_url: localBlobUrl,
    attachment_name: file.name,
    formatted_time: timeStr,
    timestamp: timeStr,
    created_at: now.toISOString(),
    is_recalled: false,
    reactions: []
  };

  state.messages.push(optimisticMsg);
  state.lastMessageId = tempMsgId;
  appendMessageToTimeline(optimisticMsg);
  scrollChatToBottom();
  playNotificationSound();

  const formData = new FormData();
  formData.append('message_type', 'video');
  formData.append('attachment', file);
  formData.append('file', file);
  formData.append('content', captionText.trim());

  if (state.replyingTo) {
    formData.append('reply_to_id', state.replyingTo.id);
    cancelReply();
  }

  showToast("Đang gửi video...");
  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/send/`, {
      method: 'POST',
      headers: { 'X-CSRFToken': getCookie('csrftoken') },
      body: formData
    });
    const newMsg = await res.json();
    if (res.ok) {
      showToast("Đã gửi video thành công!");
    } else {
      showToast(newMsg.error || "Gửi video thất bại!");
    }
  } catch (err) {
    showToast("Lỗi gửi tệp video!");
  }
}

async function uploadDocFile(file) {
  if (!file || !state.currentConversationId) return;

  const isImg = (file.type && file.type.startsWith('image/')) ||
    ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'].some(ext => file.name.toLowerCase().endsWith(ext));
  const isVideo = (file.type && file.type.startsWith('video/')) || 
    ['.mp4', '.mov', '.mkv', '.avi', '.webm', '.flv', '.wmv'].some(ext => file.name.toLowerCase().endsWith(ext));

  if (isImg || isVideo) {
    handleSelectedImageForPreview(file);
    return;
  }

  const formData = new FormData();
  formData.append('message_type', 'file');
  formData.append('attachment', file);
  formData.append('file', file);
  formData.append('content', file.name);

  if (state.replyingTo) {
    formData.append('reply_to_id', state.replyingTo.id);
    cancelReply();
  }

  showToast("Đang tải tệp tin lên...");
  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/send/`, {
      method: 'POST',
      headers: { 'X-CSRFToken': getCookie('csrftoken') },
      body: formData
    });
    const newMsg = await res.json();
    if (res.ok) {
      showToast("Đã gửi tệp tin thành công!");
    } else {
      showToast(newMsg.error || "Gửi tệp thất bại!");
    }
  } catch (err) {
    showToast("Lỗi gửi tệp tin!");
  }
}

async function sendCodeSnippet() {
  const language = document.getElementById('codeLanguageSelect')?.value || 'java';
  const code = document.getElementById('codeSnippetText')?.value.trim();

  if (!code || !state.currentConversationId) {
    showToast("Vui lòng nhập nội dung đoạn mã!");
    return;
  }

  const replyToId = state.replyingTo ? state.replyingTo.id : null;
  cancelReply();

  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/send/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken'),
      },
      body: JSON.stringify({
        message_type: 'code',
        content: code,
        code_language: language,
        reply_to_id: replyToId
      })
    });
    const newMsg = await res.json();
    if (res.ok) {
      if (newMsg && newMsg.id) {
        state.messages.push(newMsg);
        state.lastMessageId = newMsg.id;
        appendMessageToTimeline(newMsg);
        scrollChatToBottom();
      }
      closeModal('codeSnippetModal');
      document.getElementById('codeSnippetText').value = '';
      playNotificationSound();
      scheduleLoadConversations();
      showToast("Đã gửi đoạn mã thành công!");
    }
  } catch (err) {
    showToast("Lỗi gửi đoạn mã!");
  }
}

// ==============================================================================
// 4B. LOCATION SHARING (GPS / OpenStreetMap Mini Map)
// ==============================================================================

function openLocationModal() {
  if (!state.currentConversationId) {
    showToast("Vui lòng chọn một cuộc trò chuyện để chia sẻ vị trí!");
    return;
  }
  openModal('locationModal');
  const lat = parseFloat(document.getElementById('locationLatInput')?.value || 15.9753);
  const lng = parseFloat(document.getElementById('locationLngInput')?.value || 108.2524);
  updateLocationPreviewMap(lat, lng);
}

function updateLocationPreviewMap(lat, lng) {
  const mapEl = document.getElementById('locationPreviewMap');
  if (mapEl) {
    const latF = parseFloat(lat);
    const lngF = parseFloat(lng);
    mapEl.src = `/api/map_preview/?lat=${latF.toFixed(6)}&lng=${lngF.toFixed(6)}&z=16&w=440&h=180`;
  }
}

function selectPresetLocation(name, lat, lng) {
  const addrInput = document.getElementById('locationAddressInput');
  const latInput = document.getElementById('locationLatInput');
  const lngInput = document.getElementById('locationLngInput');
  const statusEl = document.getElementById('gpsStatusText');

  if (addrInput) addrInput.value = name;
  if (latInput) latInput.value = parseFloat(lat).toFixed(6);
  if (lngInput) lngInput.value = parseFloat(lng).toFixed(6);
  if (statusEl) statusEl.innerText = `Đã chọn: ${name}`;

  // Update chip active classes
  const chips = document.querySelectorAll('.loc-chip');
  chips.forEach(c => {
    if (c.innerText.includes(name.split(',')[0].slice(0, 8))) {
      c.classList.add('active');
    } else {
      c.classList.remove('active');
    }
  });

  updateLocationPreviewMap(lat, lng);
}

function getCurrentGPSLocation() {
  const statusEl = document.getElementById('gpsStatusText');
  if (!navigator.geolocation) {
    if (statusEl) statusEl.innerText = 'Trình duyệt không hỗ trợ Geolocation.';
    showToast('Trình duyệt của bạn không hỗ trợ định vị GPS!');
    return;
  }

  if (statusEl) statusEl.innerText = 'Đang dò tìm tọa độ GPS...';
  navigator.geolocation.getCurrentPosition(
    (position) => {
      const lat = position.coords.latitude;
      const lng = position.coords.longitude;
      const latInput = document.getElementById('locationLatInput');
      const lngInput = document.getElementById('locationLngInput');
      const addrInput = document.getElementById('locationAddressInput');

      if (latInput) latInput.value = lat.toFixed(6);
      if (lngInput) lngInput.value = lng.toFixed(6);
      if (addrInput) addrInput.value = `Vị trí GPS của tôi (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
      if (statusEl) statusEl.innerText = `Đã lấy tọa độ GPS thành công (±${Math.round(position.coords.accuracy || 10)}m)`;

      // Deselect preset chips
      document.querySelectorAll('.loc-chip').forEach(c => c.classList.remove('active'));

      updateLocationPreviewMap(lat, lng);
      showToast('Đã xác định tọa độ GPS thành công!');
    },
    (err) => {
      console.warn("GPS error:", err);
      let errMsg = "Không thể lấy vị trí GPS (vui lòng cấp quyền hoặc chọn địa điểm mẫu).";
      if (err.code === 1) errMsg = "Bạn đã từ chối quyền truy cập vị trí!";
      else if (err.code === 2) errMsg = "Không thể xác định vị trí vệ tinh GPS!";
      else if (err.code === 3) errMsg = "Quá thời gian lấy tọa độ GPS!";
      if (statusEl) statusEl.innerText = errMsg;
      showToast(errMsg);
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
  );
}

async function sendLocationMessage() {
  if (!state.currentConversationId) {
    showToast("Vui lòng chọn cuộc trò chuyện trước khi gửi vị trí!");
    return;
  }

  const addr = document.getElementById('locationAddressInput')?.value.trim() || 'Vị trí đã chia sẻ';
  const latVal = document.getElementById('locationLatInput')?.value;
  const lngVal = document.getElementById('locationLngInput')?.value;
  const lat = parseFloat(latVal);
  const lng = parseFloat(lngVal);

  if (isNaN(lat) || isNaN(lng)) {
    showToast("Tọa độ vĩ độ hoặc kinh độ không hợp lệ!");
    return;
  }

  const replyToId = state.replyingTo ? state.replyingTo.id : null;
  cancelReply();

  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/send/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken'),
      },
      body: JSON.stringify({
        message_type: 'location',
        content: addr,
        location_address: addr,
        latitude: lat,
        longitude: lng,
        reply_to_id: replyToId
      })
    });
    const newMsg = await res.json();
    if (res.ok) {
      if (newMsg && newMsg.id) {
        state.messages.push(newMsg);
        state.lastMessageId = newMsg.id;
        appendMessageToTimeline(newMsg);
        scrollChatToBottom();
      }
      closeModal('locationModal');
      playNotificationSound();
      scheduleLoadConversations();
      showToast("Đã chia sẻ vị trí thành công! 📍");
    } else {
      showToast(newMsg.error || "Gửi vị trí thất bại!");
    }
  } catch (err) {
    console.error("Lỗi gửi vị trí:", err);
    showToast("Lỗi kết nối khi gửi vị trí!");
  }
}

// ==============================================================================
// 5. VOICE NOTE AUDIO RECORDING (MediaRecorder + WebAudio WAV Fallback for Desktop)
// ==============================================================================

function _encodeWavBlob(floatBuffers, sampleRate) {
  let totalLength = 0;
  for (let i = 0; i < floatBuffers.length; i++) totalLength += floatBuffers[i].length;

  // Giảm mẫu về 16kHz cho giọng nói rõ ràng mà kích thước nhỏ ~3 lần để gửi TCP tức thì
  const targetRate = sampleRate > 20000 ? 16000 : sampleRate;
  let samples;
  if (targetRate !== sampleRate && totalLength > 0) {
    const ratio = sampleRate / targetRate;
    const newLen = Math.max(1, Math.floor(totalLength / ratio));
    samples = new Float32Array(newLen);
    // Nối thẳng thành 1 mảng phẳng trước khi nội suy
    const flat = new Float32Array(totalLength);
    let pos = 0;
    for (let i = 0; i < floatBuffers.length; i++) {
      flat.set(floatBuffers[i], pos);
      pos += floatBuffers[i].length;
    }
    for (let i = 0; i < newLen; i++) {
      const srcIdx = i * ratio;
      const idx0 = Math.floor(srcIdx);
      const idx1 = Math.min(idx0 + 1, totalLength - 1);
      const frac = srcIdx - idx0;
      samples[i] = flat[idx0] * (1 - frac) + flat[idx1] * frac;
    }
  } else {
    samples = new Float32Array(totalLength);
    let pos = 0;
    for (let i = 0; i < floatBuffers.length; i++) {
      samples.set(floatBuffers[i], pos);
      pos += floatBuffers[i].length;
    }
  }

  const pcmBuffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(pcmBuffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
  }
  return new Blob([view], { type: 'audio/wav' });
}

function _cleanupVoiceCapture() {
  try {
    if (state.wavRecorder) {
      state.wavRecorder.processor?.disconnect();
      state.wavRecorder.source?.disconnect();
      state.wavRecorder.gain?.disconnect();
      state.wavRecorder.stream?.getTracks().forEach(t => t.stop());
      state.wavRecorder.ctx?.close().catch(() => {});
    }
  } catch (e) {}
  state.wavRecorder = null;
}

async function startVoiceRecording() {
  if (state.isRecording) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showToast("⚠️ Thiết bị chưa hỗ trợ truy cập Micro!", 5000);
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    state.audioChunks = [];
    state.mediaRecorder = null;
    state.wavRecorder = null;

    let useMediaRecorder = false;
    if (typeof MediaRecorder !== 'undefined') {
      try {
        const mr = new MediaRecorder(stream);
        mr.ondataavailable = e => {
          if (e.data && e.data.size > 0) state.audioChunks.push(e.data);
        };
        mr.onstop = () => {
          stream.getTracks().forEach(track => track.stop());
        };
        mr.start();
        state.mediaRecorder = mr;
        useMediaRecorder = true;
      } catch (mrErr) {
        // WebKit2GTK trên Linux Desktop không hỗ trợ MediaRecorder -> chuyển sang WebAudio WAV
        useMediaRecorder = false;
      }
    }

    if (!useMediaRecorder) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      const gain = ctx.createGain();
      gain.gain.value = 0; // Tắt âm vọng ra loa khi đang thu
      const pcmChunks = [];
      processor.onaudioprocess = e => {
        const input = e.inputBuffer.getChannelData(0);
        pcmChunks.push(new Float32Array(input));
      };
      source.connect(processor);
      processor.connect(gain);
      gain.connect(ctx.destination);
      state.wavRecorder = {
        ctx,
        stream,
        source,
        processor,
        gain,
        pcmChunks,
        sampleRate: ctx.sampleRate || 44100
      };
    }

    state.isRecording = true;
    state.recordStartTime = Date.now();

    const bar = document.getElementById('voiceRecordingBar');
    if (bar) bar.classList.add('active');

    const timer = document.getElementById('recordTimer');
    if (timer) timer.innerText = '00:00';
    state.recordTimerInterval = setInterval(() => {
      const elapsed = Math.floor((Date.now() - state.recordStartTime) / 1000);
      const mins = String(Math.floor(elapsed / 60)).padStart(2, '0');
      const secs = String(elapsed % 60).padStart(2, '0');
      if (timer) timer.innerText = `${mins}:${secs}`;
    }, 1000);

  } catch (err) {
    console.error("Lỗi mở Microphone:", err);
    if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
      showToast("Không thể truy cập Microphone! Vui lòng cấp quyền ghi âm.");
    } else if (err && err.name === 'NotFoundError') {
      showToast("Không tìm thấy thiết bị Micro trên máy tính!");
    } else {
      showToast(`Lỗi ghi âm (${err?.name || 'Error'}): ${err?.message || 'Không thể mở Micro'}`);
    }
  }
}

function cancelVoiceRecording() {
  if (!state.isRecording) return;
  clearInterval(state.recordTimerInterval);
  state.isRecording = false;
  if (state.mediaRecorder) {
    try { state.mediaRecorder.stop(); } catch (e) {}
    state.mediaRecorder = null;
  }
  _cleanupVoiceCapture();
  const bar = document.getElementById('voiceRecordingBar');
  if (bar) bar.classList.remove('active');
  showToast("Đã hủy ghi âm.");
}

async function _uploadRecordedAudioFile(file, durationSec = 0) {
  if (!file || !state.currentConversationId) return;

  // ✨ OPTIMISTIC UI: Hiện ngay đoạn ghi âm lên khung chat không cần chờ server/reload
  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const tempMsgId = Date.now();
  const localBlobUrl = URL.createObjectURL(file);
  const mins = Math.floor(durationSec / 60);
  const secs = String(Math.max(1, durationSec % 60)).padStart(2, '0');
  const formattedDur = `${mins}:${secs}`;

  const optimisticMsg = {
    id: tempMsgId,
    temp_id: tempMsgId,
    conversation_id: state.currentConversationId,
    sender_id: state.currentUser?.id || 0,
    sender_name: state.currentUser?.display_name || state.currentUser?.username || 'Tôi',
    sender_avatar: state.currentUser?.avatar_url || '',
    is_me: true,
    message_type: 'audio',
    content: 'Tin nhắn thoại ghi âm',
    attachment_url: localBlobUrl,
    attachment_name: file.name,
    formatted_duration: formattedDur,
    formatted_time: timeStr,
    timestamp: timeStr,
    created_at: now.toISOString(),
    is_recalled: false,
    reactions: []
  };

  state.messages.push(optimisticMsg);
  state.lastMessageId = tempMsgId;
  appendMessageToTimeline(optimisticMsg);
  scrollChatToBottom();
  playNotificationSound();

  const currentConv = state.conversations.find(c => c.id === state.currentConversationId);
  if (currentConv) {
    currentConv.last_message = { preview: '🎙️ Tin nhắn thoại', type: 'audio', time_ago: timeStr };
    currentConv.time_label = timeStr;
    renderConversationsList();
  }

  const formData = new FormData();
  formData.append('message_type', 'audio');
  formData.append('attachment', file);
  formData.append('file', file);
  formData.append('content', 'Tin nhắn thoại ghi âm');

  if (state.replyingTo) {
    formData.append('reply_to_id', state.replyingTo.id);
    cancelReply();
  }

  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/send/`, {
      method: 'POST',
      headers: { 'X-CSRFToken': getCookie('csrftoken') },
      body: formData
    });
    const newMsg = await res.json();
    if (res.ok) {
      if (newMsg && newMsg.id) {
        syncOptimisticMessageId(tempMsgId, newMsg.id, newMsg);
      }
      showToast("Đã gửi tin nhắn thoại thành công!");
    } else {
      showToast(newMsg?.error || "Gửi bản ghi âm thất bại!");
    }
  } catch (err) {
    showToast("Lỗi khi gửi bản ghi âm!");
  }
}

async function stopAndSendVoiceRecording() {
  if (!state.isRecording) return;
  clearInterval(state.recordTimerInterval);
  const elapsedSec = state.recordStartTime ? Math.max(1, Math.round((Date.now() - state.recordStartTime) / 1000)) : 1;
  state.isRecording = false;
  const bar = document.getElementById('voiceRecordingBar');
  if (bar) bar.classList.remove('active');

  if (state.wavRecorder) {
    const { pcmChunks, sampleRate } = state.wavRecorder;
    _cleanupVoiceCapture();
    const wavBlob = _encodeWavBlob(pcmChunks, sampleRate);
    const file = new File([wavBlob], `voice_${Date.now()}.wav`, { type: 'audio/wav' });
    await _uploadRecordedAudioFile(file, elapsedSec);
    return;
  }

  if (state.mediaRecorder) {
    const recorder = state.mediaRecorder;
    state.mediaRecorder = null;
    recorder.onstop = async () => {
      try { recorder.stream?.getTracks().forEach(t => t.stop()); } catch (e) {}
      const audioBlob = new Blob(state.audioChunks, { type: 'audio/webm' });
      const file = new File([audioBlob], `voice_${Date.now()}.webm`, { type: 'audio/webm' });
      await _uploadRecordedAudioFile(file, elapsedSec);
    };
    recorder.stop();
  }
}

// ==============================================================================
// 6. REAL-TIME SYNCHRONIZATION (Polling every 1.5s)
// ==============================================================================

function startSync() {
  if (state.syncTimer) clearInterval(state.syncTimer);

  state.syncTimer = setInterval(async () => {
    if (!state.currentConversationId || !state.currentUser) return;

    // Khi WebSocket đang kết nối, tin nhắn được đẩy theo thời gian thực (0ms)
    // Ngưng gửi request HTTP polling liên tục
    if (state.isWsConnected) {
      return;
    }

    try {
      const res = await fetch(`/api/conversations/${state.currentConversationId}/sync/?after_id=${state.lastMessageId}`);
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        clearInterval(state.syncTimer);
        state.currentConversationId = null;
        loadConversations();
        return;
      }
      if (res.ok) {
        const newMsgs = await res.json();
        if (newMsgs && newMsgs.length > 0) {
          state.messages.push(...newMsgs);
          state.lastMessageId = newMsgs[newMsgs.length - 1].id;
          renderTimeline();
          scrollChatToBottom();
          playNotificationSound();
          loadConversations();
        }
      }
    } catch (err) {
      // Silent catch
    }
  }, 1500);
}

// ==============================================================================
// 7. CONTACTS (DANH BẠ) & MY CLOUD (CLOUD CỦA TÔI)
// ==============================================================================

function updateContactsBadge(pendingCount) {
  const badge = document.getElementById('railContactsBadge');
  if (!badge) return;
  const cnt = Number(pendingCount) || 0;
  if (cnt > 0) {
    badge.textContent = cnt > 99 ? '99+' : String(cnt);
    badge.style.display = 'flex';
  } else {
    badge.style.display = 'none';
  }
}

async function refreshFriendRequestsBadge() {
  try {
    const res = await fetch('/api/contacts/');
    if (!res.ok) return;
    const data = await res.json();
    const reqs = Array.isArray(data?.friend_requests) ? data.friend_requests : [];
    updateContactsBadge(reqs.length);
  } catch (e) {}
}

async function loadContacts() {
  const container = document.getElementById('contactsContainer');
  if (!container) return;
  container.innerHTML = '<div style="padding:16px; text-align:center; color:var(--zalo-text-muted);">Đang tải danh bạ...</div>';

  try {
    const res = await fetch('/api/contacts/');
    const data = await res.json();
    container.innerHTML = '';

    // Quick Add Friend By Phone Banner
    const addFriendBanner = document.createElement('div');
    addFriendBanner.className = 'contact-add-friend-banner';
    addFriendBanner.innerHTML = `
      <div class="banner-left">
        <div class="banner-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/></svg>
        </div>
        <div class="banner-text">
          <div class="banner-title">Thêm bạn mới</div>
          <div class="banner-sub">Tìm kiếm bạn bè bằng số điện thoại</div>
        </div>
      </div>
      <button class="banner-action-btn">Tìm kiếm</button>
    `;
    addFriendBanner.onclick = openNewChatModal;
    container.appendChild(addFriendBanner);

    // 1. Lời mời kết bạn đang chờ (Incoming Friend Requests)
    const incomingReqs = Array.isArray(data.friend_requests) ? data.friend_requests : [];
    const sentReqs = Array.isArray(data.sent_requests) ? data.sent_requests : [];
    const groupsList = Array.isArray(data.groups) ? data.groups : [];
    const contactsList = Array.isArray(data) ? data : (Array.isArray(data.contacts) ? data.contacts : []);
    updateContactsBadge(incomingReqs.length);

    if (incomingReqs.length > 0) {
      const reqHeading = document.createElement('div');
      reqHeading.className = 'contacts-section-heading';
      reqHeading.innerHTML = `Lời mời kết bạn (${incomingReqs.length})`;
      reqHeading.style.color = '#0068ff';
      container.appendChild(reqHeading);

      incomingReqs.forEach(r => {
        const avSrc = r.sender_avatar || r.avatar_url || makeInitialsAvatar(r.display_name || r.username);
        const card = document.createElement('div');
        card.className = 'contact-item-card friend-req-card';
        card.style.cssText = 'background: rgba(0, 104, 255, 0.06); border-left: 3px solid #0068ff; margin-bottom: 6px;';
        card.innerHTML = `
          <div class="contact-item-left">
            <div class="contact-avatar-wrapper">
              <img src="${avSrc}" alt="${escapeHtml(r.display_name)}">
            </div>
            <div class="contact-info-text">
              <div class="contact-name">${escapeHtml(r.display_name)}</div>
              <div class="contact-sub">${r.phone ? escapeHtml(r.phone) : `@${escapeHtml(r.username)}`} • ${escapeHtml(r.created_at || '')}</div>
            </div>
          </div>
          <div style="display:flex; gap:6px;">
            <button class="contact-chat-btn" style="background:#0068ff; padding:6px 12px; font-weight:600;" onclick="respondFriendRequest(${r.id}, 'accept')">Đồng ý</button>
            <button class="contact-chat-btn" style="background:#64748b; padding:6px 10px;" onclick="respondFriendRequest(${r.id}, 'reject')">Từ chối</button>
          </div>
        `;
        container.appendChild(card);
      });
    }

    // 1.5 Lời mời kết bạn đã gửi (Outgoing Pending Requests)
    if (sentReqs.length > 0) {
      const sentHeading = document.createElement('div');
      sentHeading.className = 'contacts-section-heading';
      sentHeading.innerText = `Lời mời đã gửi (${sentReqs.length})`;
      container.appendChild(sentHeading);

      sentReqs.forEach(r => {
        const avSrc = r.avatar_url || makeInitialsAvatar(r.display_name || r.username);
        const card = document.createElement('div');
        card.className = 'contact-item-card';
        card.style.cssText = 'opacity: 0.9;';
        card.innerHTML = `
          <div class="contact-item-left">
            <div class="contact-avatar-wrapper">
              <img src="${avSrc}" alt="${escapeHtml(r.display_name)}">
            </div>
            <div class="contact-info-text">
              <div class="contact-name">${escapeHtml(r.display_name)}</div>
              <div class="contact-sub">${r.phone ? escapeHtml(r.phone) : `@${escapeHtml(r.username)}`} • Đang chờ xác nhận</div>
            </div>
          </div>
          <button class="contact-chat-btn" style="background:#64748b; padding:5px 10px; font-size:12px;" onclick="respondFriendRequest(${r.id}, 'cancel')">Thu hồi</button>
        `;
        container.appendChild(card);
      });
    }

    // 2. Nhóm đã tham gia (Groups Section)
    if (groupsList.length > 0) {
      const grpHeading = document.createElement('div');
      grpHeading.className = 'contacts-section-heading';
      grpHeading.innerText = `Nhóm đã tham gia (${groupsList.length})`;
      container.appendChild(grpHeading);

      groupsList.forEach(g => {
        const card = document.createElement('div');
        card.className = 'contact-item-card';
        card.innerHTML = `
          <div class="contact-item-left">
            <div class="contact-avatar-wrapper">
              <img src="${g.avatar_url}" alt="${escapeHtml(g.name)}">
            </div>
            <div class="contact-info-text">
              <div class="contact-name">${escapeHtml(g.name)}</div>
              <div class="contact-sub">${g.member_count} thành viên</div>
            </div>
          </div>
          <button class="contact-chat-btn">Vào nhóm</button>
        `;
        card.onclick = () => {
          switchMainTab('messages');
          selectConversation(g.id);
        };
        container.appendChild(card);
      });
    }

    // 3. Danh sách bạn bè (Friends Section)
    const friendHeading = document.createElement('div');
    friendHeading.className = 'contacts-section-heading';
    friendHeading.innerText = `Danh sách bạn bè (${contactsList.length})`;
    container.appendChild(friendHeading);

    if (contactsList.length > 0) {
      contactsList.forEach(u => {
        const card = document.createElement('div');
        card.className = 'contact-item-card';
        const onlineDot = u.is_online ? '<div class="contact-online-dot"></div>' : '';
        card.innerHTML = `
          <div class="contact-item-left">
            <div class="contact-avatar-wrapper">
              <img src="${u.avatar_url}" alt="${escapeHtml(u.display_name)}">
              ${onlineDot}
            </div>
            <div class="contact-info-text">
              <div class="contact-name">${escapeHtml(u.display_name)}</div>
              <div class="contact-sub">${u.phone ? u.phone : `@${u.username}`}</div>
            </div>
          </div>
          <button class="contact-chat-btn">Nhắn tin</button>
        `;
        card.onclick = () => startDirectChatWithUser(u.id);
        container.appendChild(card);
      });
    } else {
      const emptyCard = document.createElement('div');
      emptyCard.style.cssText = 'padding: 28px 16px; text-align: center; color: var(--zalo-text-muted);';
      emptyCard.innerHTML = `
        <div style="font-size: 32px; margin-bottom: 6px;">👥</div>
        <div style="font-weight: 600; color: var(--zalo-text-primary); margin-bottom: 4px;">Chưa có bạn bè trong danh bạ</div>
        <div style="font-size: 13px; line-height: 1.4;">Nhấn vào ô <b>"Thêm bạn mới"</b> ở trên và nhập số điện thoại hoặc tài khoản để kết bạn nhé!</div>
      `;
      container.appendChild(emptyCard);
    }
  } catch (err) {
    container.innerHTML = '<div style="padding:16px; color:#d32f2f;">Lỗi khi tải danh bạ!</div>';
  }
}

async function openCloudConversation() {
  try {
    const res = await fetch('/api/cloud/');
    const data = await res.json();
    switchMainTab('messages');
    await loadConversations();
    selectConversation(data.id);
    showToast("Đã mở Cloud của tôi - Không gian lưu trữ cá nhân.");
  } catch (err) {
    showToast("Không thể mở Cloud của tôi!");
  }
}

// Start 1-1 chat with a user ID
async function startDirectChatWithUser(userId) {
  try {
    const res = await fetch('/api/conversations/create/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken'),
      },
      body: JSON.stringify({ is_group: false, user_id: userId })
    });
    const conv = await res.json();
    switchMainTab('messages');
    closeModal('newChatModal');
    await loadConversations();
    selectConversation(conv.id);
  } catch (err) {
    showToast("Lỗi khi mở cuộc trò chuyện 1-1!");
  }
}

// ==============================================================================
// 8. TO-DO & TASKS MANAGEMENT
// ==============================================================================

async function loadTasks() {
  const container = document.getElementById('tasksBoardContainer');
  if (!container) return;
  container.innerHTML = '<div style="padding:16px; text-align:center;">Đang tải danh sách công việc...</div>';

  try {
    const res = await fetch('/api/tasks/');
    const tasks = await res.json();
    renderTasksList(tasks);
  } catch (err) {
    container.innerHTML = '<div style="color:#d32f2f;">Lỗi tải công việc!</div>';
  }
}

function renderTasksList(tasks) {
  const container = document.getElementById('tasksBoardContainer');
  if (!container) return;
  container.innerHTML = '';

  const total = tasks.length;
  const done = tasks.filter(t => t.done).length;
  const pending = total - done;

  const statTotal = document.getElementById('statTotalTasks');
  if (statTotal) statTotal.innerText = total;

  const statPending = document.getElementById('statPendingTasks');
  if (statPending) statPending.innerText = pending;

  const statDone = document.getElementById('statDoneTasks');
  if (statDone) statDone.innerText = done;

  tasks.forEach(t => {
    const card = document.createElement('div');
    card.className = `task-item-card ${t.done ? 'done' : ''}`;
    const priorityClass = t.priority === 'high' ? 'priority-high' : (t.priority === 'medium' ? 'priority-medium' : 'priority-normal');
    const priorityText = t.priority === 'high' ? 'Cao' : (t.priority === 'medium' ? 'Trung bình' : 'Thường');

    card.innerHTML = `
      <div class="task-left">
        <input type="checkbox" class="task-checkbox" ${t.done ? 'checked' : ''} onchange="toggleTaskDone(${t.id})">
        <div>
          <div class="task-title">${escapeHtml(t.title)}</div>
          <div class="task-due">⏰ Hạn chót: ${escapeHtml(t.due)}</div>
        </div>
      </div>
      <div style="display:flex; align-items:center; gap:10px;">
        <span class="task-priority-badge ${priorityClass}">${priorityText}</span>
        <button class="task-delete-btn" onclick="deleteTask(${t.id})" title="Xóa công việc">&times;</button>
      </div>
    `;
    container.appendChild(card);
  });
}

async function toggleTaskDone(taskId) {
  try {
    const res = await fetch('/api/tasks/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken'),
      },
      body: JSON.stringify({ action: 'toggle', id: taskId })
    });
    const tasks = await res.json();
    renderTasksList(tasks);
  } catch (err) {
    showToast("Lỗi cập nhật công việc!");
  }
}

async function deleteTask(taskId) {
  try {
    const res = await fetch('/api/tasks/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken'),
      },
      body: JSON.stringify({ action: 'delete', id: taskId })
    });
    const tasks = await res.json();
    renderTasksList(tasks);
    showToast("Đã xóa công việc.");
  } catch (err) {
    showToast("Lỗi xóa công việc!");
  }
}

async function submitCreateTask() {
  const title = document.getElementById('newTaskTitle')?.value.trim();
  const due = document.getElementById('newTaskDue')?.value.trim() || 'Sắp tới';
  const priority = document.getElementById('newTaskPriority')?.value || 'medium';

  if (!title) {
    showToast("Vui lòng nhập nội dung công việc!");
    return;
  }

  try {
    const res = await fetch('/api/tasks/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken'),
      },
      body: JSON.stringify({ action: 'create', title, due, priority })
    });
    const tasks = await res.json();
    renderTasksList(tasks);
    closeModal('createTaskModal');
    document.getElementById('newTaskTitle').value = '';
    showToast("Đã thêm công việc mới!");
  } catch (err) {
    showToast("Lỗi tạo công việc!");
  }
}

// ==============================================================================
// 9. NEW 1-1 CHAT & GROUP CREATION MODALS
// ==============================================================================

// --------------------------------------------------------------------------
// 9. ADD FRIEND & SEARCH BY PHONE NUMBER (Zalo Web Style)
// --------------------------------------------------------------------------

async function handleAddFriendRequest(userId, displayName) {
  try {
    const res = await fetch('/api/friends/request/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken'),
      },
      body: JSON.stringify({ user_id: userId })
    });
    const data = await res.json();
    if (data.status === 'success') {
      showToast(data.message || `Đã gửi lời mời kết bạn đến ${displayName}!`);
      const btn = document.getElementById(`btnSendFriendReq-${userId}`);
      if (btn) {
        btn.disabled = true;
        btn.innerText = "⏳ Đã gửi lời mời";
        btn.style.opacity = '0.75';
      }
      await loadContacts();
    } else {
      showToast(data.message || "Không thể gửi lời mời kết bạn.");
    }
  } catch (e) {
    showToast("Lỗi gửi lời mời kết bạn!");
  }
}

async function respondFriendRequest(requestId, action) {
  try {
    const res = await fetch('/api/friends/respond/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken'),
      },
      body: JSON.stringify({ request_id: requestId, action: action })
    });
    const data = await res.json();
    if (data.status === 'success') {
      showToast(data.message);
      await loadContacts();
      if (action === 'accept' && data.conversation_id) {
        await loadConversations();
        selectConversation(data.conversation_id);
      }
    } else {
      showToast(data.message || "Lỗi xử lý lời mời!");
    }
  } catch (e) {
    showToast("Lỗi kết nối máy chủ!");
  }
}

async function searchFriendByPhone(phoneQuery) {
  const input = document.getElementById('friendSearchPhoneInput');
  const resultArea = document.getElementById('friendSearchResultArea');
  if (!resultArea) return;

  const phone = (phoneQuery !== undefined ? phoneQuery : (input ? input.value : '')).trim();
  if (!phone) {
    showToast("Vui lòng nhập số điện thoại hoặc tên tài khoản cần tìm!");
    if (input) input.focus();
    return;
  }

  // Hiển thị vòng xoay đang tìm kiếm
  resultArea.innerHTML = `
    <div class="phone-search-loading">
      <div class="mini-spinner"></div>
      <span>Đang tìm kiếm thông tin người dùng...</span>
    </div>
  `;

  try {
    const res = await fetch(`/api/users/search_by_phone/?phone=${encodeURIComponent(phone)}`);
    const data = await res.json();

    if (data.status === 'found') {
      const u = data.user;
      const onlineDot = u.is_online ? '<div class="contact-online-dot"></div>' : '';

      let actionBtnHtml = '';
      if (u.is_friend) {
        actionBtnHtml = `
          <button class="btn-card-action primary" onclick="startDirectChatWithUser(${u.id})">
            <svg viewBox="0 0 24 24"><path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0-2-.9-2-2V4c0-1.1-.9-2-2-2zm0 14H5.2L4 17.2V4h16v12z"/></svg>
            Nhắn tin (Bạn bè)
          </button>
        `;
      } else if (u.has_sent_request) {
        actionBtnHtml = `
          <button class="btn-card-action primary" onclick="startDirectChatWithUser(${u.id})">
            <svg viewBox="0 0 24 24"><path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0-2-.9-2-2V4c0-1.1-.9-2-2-2zm0 14H5.2L4 17.2V4h16v12z"/></svg>
            Nhắn tin
          </button>
          <button class="btn-card-action secondary" disabled style="opacity:0.75; cursor:default;">
            ⏳ Đã gửi lời mời
          </button>
        `;
      } else if (u.incoming_request_id) {
        actionBtnHtml = `
          <button class="btn-card-action primary" style="background:#16a34a;" onclick="respondFriendRequest(${u.incoming_request_id}, 'accept')">
            ✓ Đồng ý kết bạn
          </button>
        `;
      } else {
        actionBtnHtml = `
          <button class="btn-card-action primary" onclick="startDirectChatWithUser(${u.id})">
            <svg viewBox="0 0 24 24"><path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0-2-.9-2-2V4c0-1.1-.9-2-2-2zm0 14H5.2L4 17.2V4h16v12z"/></svg>
            Nhắn tin
          </button>
          <button class="btn-card-action secondary" id="btnSendFriendReq-${u.id}" onclick="handleAddFriendRequest(${u.id}, '${escapeHtml(u.display_name)}')">
            <svg viewBox="0 0 24 24"><path d="M15 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm-9-2V7H4v3H1v2h3v3h2v-3h3v-2H6zm9 4c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>
            Kết bạn
          </button>
        `;
      }

      resultArea.innerHTML = `
        <div class="found-user-card">
          <div class="user-card-cover"></div>
          <div class="user-card-body">
            <div class="user-card-avatar-wrapper">
              <img src="${u.avatar_url}" alt="${escapeHtml(u.display_name)}">
              ${onlineDot}
            </div>
            <div class="user-card-name">${escapeHtml(u.display_name)}</div>
            <div class="user-card-sub">
              <span class="user-phone-tag">📞 ${escapeHtml(u.phone || phone)}</span>
              <span class="user-username-tag">@${escapeHtml(u.username)}</span>
            </div>
            ${u.bio ? `<div class="user-card-bio">"${escapeHtml(u.bio)}"</div>` : ''}
            <div class="user-card-actions">
              ${actionBtnHtml}
            </div>
          </div>
        </div>
      `;
    } else if (data.status === 'self') {
      const u = data.user;
      resultArea.innerHTML = `
        <div class="friend-search-alert self">
          <div class="alert-icon">👤</div>
          <div class="alert-text">
            <strong>Số điện thoại của chính bạn</strong>
            <div>Tài khoản: <b>${escapeHtml(u.display_name)}</b> (${escapeHtml(u.phone)})</div>
          </div>
        </div>
      `;
    } else {
      // not_found or error
      resultArea.innerHTML = `
        <div class="friend-search-alert not-found">
          <div class="alert-icon">🔍</div>
          <div class="alert-text">
            <strong>Không tìm thấy người dùng</strong>
            <div>Số điện thoại <b>${escapeHtml(phone)}</b> chưa đăng ký tài khoản VKU NetChat hoặc không cho phép tìm kiếm.</div>
          </div>
        </div>
      `;
    }
  } catch (err) {
    resultArea.innerHTML = `
      <div class="friend-search-alert not-found">
        <div class="alert-icon">⚠️</div>
        <div class="alert-text">
          <strong>Lỗi kết nối máy chủ</strong>
          <div>Không thể tra cứu thông tin số điện thoại vào lúc này.</div>
        </div>
      </div>
    `;
  }
}

async function openNewChatModal() {
  openModal('newChatModal');
  const input = document.getElementById('friendSearchPhoneInput');
  const clearBtn = document.getElementById('btnClearPhoneInput');
  const resultArea = document.getElementById('friendSearchResultArea');
  if (input) {
    input.value = '';
    setTimeout(() => input.focus(), 150);
  }
  if (clearBtn) clearBtn.style.display = 'none';
  if (resultArea) {
    resultArea.innerHTML = `
      <div class="phone-search-tip">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg>
        <span>Nhập số điện thoại để tìm kiếm bạn bè trên VKU NetChat</span>
      </div>
    `;
  }
  loadUsersForNewChat();
}

async function openNewChatModalWithQuery(query) {
  openModal('newChatModal');
  const input = document.getElementById('friendSearchPhoneInput');
  const clearBtn = document.getElementById('btnClearPhoneInput');
  if (input) {
    input.value = query;
  }
  if (clearBtn) clearBtn.style.display = 'block';
  searchFriendByPhone(query);
  loadUsersForNewChat(query);
}

async function loadUsersForNewChat(query = '') {
  const container = document.getElementById('newChatUsersList');
  if (!container) return;
  container.innerHTML = '<div style="padding:12px; text-align:center;">Đang tải danh sách người dùng...</div>';

  try {
    const url = query ? `/api/users/search/?q=${encodeURIComponent(query)}` : '/api/users/search/';
    const res = await fetch(url);
    const users = await res.json();
    container.innerHTML = '';

    if (users.length === 0) {
      container.innerHTML = '<div style="padding:12px; text-align:center; color:#888;">Không tìm thấy người dùng phù hợp.</div>';
      return;
    }

    users.forEach(u => {
      const row = document.createElement('div');
      row.className = 'contact-item-card';
      row.innerHTML = `
        <div class="contact-item-left">
          <div class="contact-avatar-wrapper">
            <img src="${u.avatar_url}" alt="${escapeHtml(u.display_name)}">
            ${u.is_online ? '<div class="contact-online-dot"></div>' : ''}
          </div>
          <div class="contact-info-text">
            <div class="contact-name">${escapeHtml(u.display_name)}</div>
            <div class="contact-sub">${u.phone || `@${u.username}`}</div>
          </div>
        </div>
        <button class="contact-chat-btn">Nhắn tin</button>
      `;
      row.onclick = () => startDirectChatWithUser(u.id);
      container.appendChild(row);
    });
  } catch (err) {
    container.innerHTML = '<div style="padding:12px; color:#d32f2f;">Lỗi tìm kiếm người dùng!</div>';
  }
}

function isCloneOrTestUsername(username) {
  if (!username) return false;
  const u = String(username).trim();
  return /^(sim_user_\d+|user_\d+(_[a-z0-9]+)?|test(user|reg)[a-z0-9_]*|socket_user_[a-z0-9]+|desktop_user_[a-z0-9_]+|vku_[0-9a-f]{6,})$/i.test(u);
}

function updateGroupSelectedCountUI() {
  const countEl = document.getElementById('groupSelectedCount');
  if (countEl) {
    countEl.innerText = `Đã chọn ${state.selectedGroupMemberIds.size}`;
  }
}

function renderGroupMemberCandidates(list) {
  const container = document.getElementById('groupMembersList');
  if (!container) return;
  container.innerHTML = '';

  if (!list || list.length === 0) {
    container.innerHTML = `
      <div class="group-members-empty">
        <div style="font-size:24px; margin-bottom:4px;">👥</div>
        <div>Không tìm thấy bạn bè hoặc người đã nhắn tin phù hợp.</div>
      </div>
    `;
    return;
  }

  list.forEach(u => {
    const uid = Number(u.id);
    const isChecked = state.selectedGroupMemberIds.has(uid);
    const dispName = u.display_name || u.username || 'Người dùng';
    const fallbackAv = makeInitialsAvatar(dispName);
    const avUrl = u.avatar_url || fallbackAv;

    let tagHtml = '';
    if (u.relation_type === 'chatted') {
      tagHtml = `<span class="group-member-tag tag-chatted">${escapeHtml(u.relation_label || 'Đã nhắn tin')}</span>`;
    } else if (u.relation_type === 'friend') {
      tagHtml = `<span class="group-member-tag tag-friend">${escapeHtml(u.relation_label || 'Bạn bè')}</span>`;
    } else if (u.relation_type === 'group_member') {
      tagHtml = `<span class="group-member-tag tag-group">${escapeHtml(u.relation_label || 'Cùng nhóm')}</span>`;
    }

    const subText = u.phone ? `${u.phone} • @${u.username}` : `@${u.username}`;

    const row = document.createElement('label');
    row.className = `group-member-item${isChecked ? ' selected' : ''}`;
    row.innerHTML = `
      <input type="checkbox" value="${uid}" class="member-checkbox" ${isChecked ? 'checked' : ''}>
      <div class="group-member-avatar-wrap">
        <img src="${avUrl}" onerror="this.onerror=null; this.src='${fallbackAv}';" alt="">
        ${u.is_online ? '<span class="group-member-online-dot"></span>' : ''}
      </div>
      <div class="group-member-info">
        <div class="group-member-name-row">
          <span class="group-member-name" title="${escapeHtml(dispName)}">${escapeHtml(dispName)}</span>
          ${tagHtml}
        </div>
        <div class="group-member-sub" title="${escapeHtml(subText)}">${escapeHtml(subText)}</div>
      </div>
    `;

    const cb = row.querySelector('.member-checkbox');
    cb.addEventListener('change', () => {
      if (cb.checked) {
        state.selectedGroupMemberIds.add(uid);
        row.classList.add('selected');
      } else {
        state.selectedGroupMemberIds.delete(uid);
        row.classList.remove('selected');
      }
      updateGroupSelectedCountUI();
    });
    container.appendChild(row);
  });
}

let _groupSearchDebounceTimer = null;
async function handleGroupMemberSearchInput(rawQuery) {
  const q = (rawQuery || '').trim().toLowerCase();
  const baseList = state.groupMemberCandidates || [];

  if (!q) {
    renderGroupMemberCandidates(baseList);
    return;
  }

  const localFiltered = baseList.filter(u =>
    (u.display_name || '').toLowerCase().includes(q) ||
    (u.username || '').toLowerCase().includes(q) ||
    (u.phone || '').toLowerCase().includes(q)
  );
  renderGroupMemberCandidates(localFiltered);

  // Tìm bổ sung trên máy chủ nếu từ khóa >= 2 ký tự
  if (_groupSearchDebounceTimer) clearTimeout(_groupSearchDebounceTimer);
  if (q.length >= 2) {
    _groupSearchDebounceTimer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/users/search/?q=${encodeURIComponent(rawQuery.trim())}`);
        if (!res.ok) return;
        const remoteUsers = await res.json();
        const curInput = (document.getElementById('groupMemberSearchInput')?.value || '').trim().toLowerCase();
        if (curInput !== q) return;

        const mergedMap = new Map();
        localFiltered.forEach(u => mergedMap.set(Number(u.id), u));
        (remoteUsers || []).forEach(u => {
          const uid = Number(u.id);
          if (!uid || uid === Number(state.currentUser?.id)) return;
          if (!mergedMap.has(uid)) {
            mergedMap.set(uid, u);
          }
        });
        renderGroupMemberCandidates(Array.from(mergedMap.values()));
      } catch (e) {}
    }, 180);
  }
}

async function openCreateGroupModal() {
  const container = document.getElementById('groupMembersList');
  if (!container) return;

  const nameInput = document.getElementById('newGroupNameInput');
  const searchInput = document.getElementById('groupMemberSearchInput');
  if (nameInput) nameInput.value = '';
  if (searchInput) searchInput.value = '';

  state.selectedGroupMemberIds = new Set();
  updateGroupSelectedCountUI();
  container.innerHTML = '<div class="group-members-empty">Đang tải danh sách bạn bè &amp; người đã nhắn tin...</div>';
  openModal('createGroupModal');

  const myId = Number(state.currentUser?.id || 0);
  const myUsername = (state.currentUser?.username || '').toLowerCase();
  const candidatesMap = new Map();

  // 1. Ưu tiên thu thập những người đã nhắn tin trực tiếp 1-1 từ danh sách hội thoại hiện tại
  let dmRank = 0;
  (state.conversations || []).forEach(conv => {
    if (conv.is_cloud || conv.title === 'Cloud của tôi') return;
    const members = Array.isArray(conv.members) ? conv.members : [];
    members.forEach(m => {
      const uid = Number(m.id || 0);
      const uname = (m.username || '').trim();
      if (!uid || uid === myId || (uname && uname.toLowerCase() === myUsername)) return;
      if (!conv.is_group) {
        if (!candidatesMap.has(uid)) {
          candidatesMap.set(uid, {
            id: uid,
            username: uname || String(uid),
            display_name: m.display_name || conv.title || uname,
            avatar_url: m.avatar_url || conv.avatar_url || '',
            phone: m.phone || '',
            is_online: !!m.is_online,
            has_conversation: true,
            is_friend: false,
            relation_type: 'chatted',
            relation_label: 'Đã nhắn tin',
            _priority: 0,
            _order: dmRank++
          });
        }
      } else if (!isCloneOrTestUsername(uname)) {
        if (!candidatesMap.has(uid)) {
          candidatesMap.set(uid, {
            id: uid,
            username: uname || String(uid),
            display_name: m.display_name || uname,
            avatar_url: m.avatar_url || '',
            phone: m.phone || '',
            is_online: !!m.is_online,
            has_conversation: false,
            is_friend: false,
            relation_type: 'group_member',
            relation_label: 'Cùng nhóm',
            _priority: 2,
            _order: 1000 + candidatesMap.size
          });
        }
      }
    });
  });

  try {
    // 2. Lấy thêm từ API /api/users/search/?scope=group và /api/contacts/ song song
    const [searchRes, contactsRes] = await Promise.all([
      fetch('/api/users/search/?scope=group').catch(() => null),
      fetch('/api/contacts/').catch(() => null)
    ]);

    const contactsPayload = (contactsRes && contactsRes.ok) ? await contactsRes.json() : [];
    const contactsArr = Array.isArray(contactsPayload) ? contactsPayload : (contactsPayload?.contacts || []);
    contactsArr.forEach(c => {
      const uid = Number(c.id || 0);
      if (!uid || uid === myId) return;
      const existing = candidatesMap.get(uid);
      if (existing) {
        existing.is_friend = true;
        if (existing.has_conversation) {
          existing.relation_label = 'Bạn bè • Đã nhắn tin';
        }
        if (c.phone && !existing.phone) existing.phone = c.phone;
        if (c.avatar_url && !existing.avatar_url) existing.avatar_url = c.avatar_url;
      } else {
        candidatesMap.set(uid, {
          id: uid,
          username: c.username || String(uid),
          display_name: c.display_name || c.username,
          avatar_url: c.avatar_url || '',
          phone: c.phone || '',
          is_online: !!c.is_online,
          has_conversation: false,
          is_friend: true,
          relation_type: 'friend',
          relation_label: 'Bạn bè',
          _priority: 1,
          _order: 500 + candidatesMap.size
        });
      }
    });

    const serverUsers = (searchRes && searchRes.ok) ? await searchRes.json() : [];
    (Array.isArray(serverUsers) ? serverUsers : []).forEach((u, idx) => {
      const uid = Number(u.id || 0);
      const uname = (u.username || '').trim();
      if (!uid || uid === myId || (uname && uname.toLowerCase() === myUsername)) return;
      const isDirectOrFriend = !!(u.has_conversation || u.is_friend);
      if (!isDirectOrFriend && isCloneOrTestUsername(uname)) return;

      const existing = candidatesMap.get(uid);
      if (existing) {
        if (u.phone && !existing.phone) existing.phone = u.phone;
        if (u.avatar_url) existing.avatar_url = u.avatar_url;
        if (u.display_name) existing.display_name = u.display_name;
        if (u.is_online !== undefined) existing.is_online = !!u.is_online;
        if (u.is_friend) {
          existing.is_friend = true;
          if (existing.has_conversation) existing.relation_label = 'Bạn bè • Đã nhắn tin';
        }
      } else {
        // Chỉ thêm từ server nếu là người đã nhắn tin / bạn bè / cùng nhóm (hoặc danh sách đang rỗng)
        const relType = u.relation_type || (u.has_conversation ? 'chatted' : (u.is_friend ? 'friend' : (u.in_shared_group ? 'group_member' : 'other')));
        if (relType === 'other' && candidatesMap.size > 0) return;
        const prio = relType === 'chatted' ? 0 : (relType === 'friend' ? 1 : (relType === 'group_member' ? 2 : 3));
        candidatesMap.set(uid, {
          ...u,
          id: uid,
          relation_type: relType,
          relation_label: u.relation_label || (relType === 'chatted' ? 'Đã nhắn tin' : (relType === 'friend' ? 'Bạn bè' : (relType === 'group_member' ? 'Cùng nhóm' : ''))),
          _priority: prio,
          _order: prio === 0 ? (dmRank + idx) : (1000 + idx)
        });
      }
    });

    const sorted = Array.from(candidatesMap.values()).sort((a, b) => {
      if (a._priority !== b._priority) return a._priority - b._priority;
      if (a._order !== b._order) return a._order - b._order;
      return (a.display_name || '').localeCompare(b.display_name || '', 'vi');
    });

    state.groupMemberCandidates = sorted;
    renderGroupMemberCandidates(sorted);
  } catch (err) {
    if (candidatesMap.size > 0) {
      const sorted = Array.from(candidatesMap.values()).sort((a, b) => a._priority - b._priority || a._order - b._order);
      state.groupMemberCandidates = sorted;
      renderGroupMemberCandidates(sorted);
    } else {
      container.innerHTML = '<div class="group-members-empty" style="color:#d32f2f;">Không thể tải danh sách người dùng!</div>';
    }
  }
}

async function submitCreateGroup() {
  const name = document.getElementById('newGroupNameInput')?.value.trim();
  if (!name) {
    showToast("Vui lòng đặt tên nhóm!");
    return;
  }
  const checkedFromDom = Array.from(document.querySelectorAll('.member-checkbox:checked')).map(cb => parseInt(cb.value));
  const memberIds = Array.from(new Set([...Array.from(state.selectedGroupMemberIds), ...checkedFromDom].filter(id => Number.isFinite(id) && id > 0)));

  if (memberIds.length === 0) {
    showToast("Vui lòng chọn ít nhất 1 thành viên để tạo nhóm!");
    return;
  }

  try {
    const res = await fetch('/api/conversations/create/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken'),
      },
      body: JSON.stringify({
        is_group: true,
        name: name,
        members: memberIds
      })
    });
    const data = await res.json();
    if (res.ok) {
      closeModal('createGroupModal');
      showToast(`Đã tạo nhóm: ${name}`);
      await loadConversations();
      selectConversation(data.id);
    } else {
      showToast(data.error || "Không thể tạo nhóm!");
    }
  } catch (err) {
    showToast("Lỗi khi tạo nhóm!");
  }
}

// ==============================================================================
// 10. EMOJI PICKER POPOVER & IN-CHAT SEARCH
// ==============================================================================

function renderEmojiCategory(cat) {
  const grid = document.getElementById('emojiPickerGrid');
  if (!grid) return;
  grid.innerHTML = '';

  const list = EMOJIS[cat] || EMOJIS.faces;
  const input = document.getElementById('chatInputText');

  list.forEach(emoji => {
    const btn = document.createElement('button');
    btn.className = 'emoji-grid-btn';
    btn.innerText = emoji;
    btn.onclick = (e) => {
      e.stopPropagation();
      if (input) {
        input.value += emoji;
        input.focus();
      }
    };
    grid.appendChild(btn);
  });
}

function initEmojiPicker() {
  renderEmojiCategory('faces');

  document.querySelectorAll('.emoji-cat-btn').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      document.querySelectorAll('.emoji-cat-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      renderEmojiCategory(btn.dataset.cat);
    };
  });
}

// In-chat Search Logic (hỗ trợ đồng bộ ID optimistic, tô sáng từ khóa, tự động cuộn & điều hướng kết quả)
let _inChatSearchSeq = 0;
let _inChatSearchTimer = null;

function syncOptimisticMessageId(tempId, realId, extra = {}) {
  if (!tempId || !realId) return;
  const targetMsg = state.messages.find(m =>
    String(m.id) === String(tempId) || (m.temp_id && String(m.temp_id) === String(tempId))
  );
  if (targetMsg) {
    targetMsg.temp_id = targetMsg.temp_id || tempId;
    targetMsg.id = realId;
    if (extra.formatted_time) targetMsg.formatted_time = extra.formatted_time;
    if (extra.attachment_url) targetMsg.attachment_url = extra.attachment_url;
  }
  if (String(state.lastMessageId) === String(tempId)) {
    state.lastMessageId = realId;
  }

  const row = document.querySelector(`.message-row[data-msg-id="${tempId}"]`) ||
              document.querySelector(`.message-row[data-msg-id="${realId}"]`);
  if (row) {
    row.dataset.msgId = String(realId);
    row.dataset.tempId = String(tempId);
    row.querySelectorAll('.react-btn, .reaction-pill, .msg-action-icon-btn, .msg-more-item').forEach(el => {
      const onclickAttr = el.getAttribute('onclick');
      if (onclickAttr && onclickAttr.includes(String(tempId))) {
        el.setAttribute('onclick', onclickAttr.replaceAll(String(tempId), String(realId)));
      }
    });
    const moreMenu = row.querySelector(`#msgMoreMenu_${tempId}`);
    if (moreMenu) moreMenu.id = `msgMoreMenu_${realId}`;
    if (extra.attachment_url) {
      const playBtn = row.querySelector('.audio-play-btn');
      if (playBtn) {
        playBtn.setAttribute('onclick', `togglePlayAudio(this, '${extra.attachment_url}')`);
      }
    }
  }
}

function _clearSearchHighlights(timeline) {
  if (!timeline) return;
  timeline.querySelectorAll('mark.in-chat-search-mark').forEach(mark => {
    const parent = mark.parentNode;
    if (!parent) return;
    parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
    parent.normalize();
  });
}

function _highlightKeywordInRow(row, query) {
  if (!row || !query) return;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escaped})`, 'gi');
  const targets = row.querySelectorAll('.msg-text-body, .file-name, .msg-bubble > div:not(.msg-meta-row):not(.msg-quote-card):not(.code-snippet-box):not(.msg-recalled-text):not(.msg-call-card):not(.msg-location-card)');
  targets.forEach(el => {
    if (el.querySelector('a, img, video, audio, button, pre, code')) return;
    const rawText = el.textContent || '';
    if (!regex.test(rawText)) return;
    regex.lastIndex = 0;
    const parts = rawText.split(regex);
    el.innerHTML = parts.map((part, idx) =>
      idx % 2 === 1
        ? `<mark class="in-chat-search-mark">${escapeHtml(part)}</mark>`
        : escapeHtml(part)
    ).join('');
  });
}

function resetInChatSearchUI() {
  const countSpan = document.getElementById('searchResultCount');
  const navControls = document.getElementById('searchNavControls');
  const timeline = document.getElementById('chatTimeline');

  state.inChatSearchQuery = '';
  state.inChatSearchMatches = [];
  state.inChatSearchActiveIndex = -1;

  if (countSpan) countSpan.innerText = '';
  if (navControls) navControls.style.display = 'none';
  if (!timeline) return;

  // Xóa các phần tử phụ tạo ra trong lúc tìm kiếm
  timeline.querySelectorAll('.in-chat-search-empty, [data-search-injected="1"]').forEach(el => el.remove());
  _clearSearchHighlights(timeline);

  timeline.querySelectorAll('.message-row').forEach(row => {
    row.style.display = 'flex';
    row.style.backgroundColor = '';
    row.classList.remove('search-match-row', 'search-active-row');
  });
  timeline.querySelectorAll('.date-divider').forEach(div => {
    div.style.display = 'flex';
  });
  timeline.querySelectorAll('.system-message-row').forEach(sys => {
    sys.style.display = 'flex';
  });
}

function focusInChatSearchMatch(index) {
  const matches = state.inChatSearchMatches || [];
  const countSpan = document.getElementById('searchResultCount');
  if (matches.length === 0) return;

  const safeIdx = ((index % matches.length) + matches.length) % matches.length;
  state.inChatSearchActiveIndex = safeIdx;

  matches.forEach((row, idx) => {
    row.classList.toggle('search-active-row', idx === safeIdx);
  });

  if (countSpan) {
    countSpan.innerText = matches.length === 1
      ? '1 kết quả'
      : `${safeIdx + 1}/${matches.length} kết quả`;
  }

  const activeRow = matches[safeIdx];
  const timeline = document.getElementById('chatTimeline');
  if (activeRow) {
    requestAnimationFrame(() => {
      if (timeline && timeline.scrollHeight <= timeline.clientHeight) {
        timeline.scrollTop = 0;
      } else {
        activeRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }
}

function navigateInChatSearch(delta) {
  if (!state.inChatSearchMatches || state.inChatSearchMatches.length === 0) return;
  focusInChatSearchMatch(state.inChatSearchActiveIndex + delta);
}

async function handleInChatSearch(query) {
  const trimmed = (query || '').trim();
  const countSpan = document.getElementById('searchResultCount');
  const navControls = document.getElementById('searchNavControls');
  const timeline = document.getElementById('chatTimeline');

  if (!trimmed || !state.currentConversationId) {
    _inChatSearchSeq++;
    resetInChatSearchUI();
    return;
  }

  const reqSeq = ++_inChatSearchSeq;
  const convId = state.currentConversationId;
  state.inChatSearchQuery = trimmed;
  const qLower = trimmed.toLowerCase();

  try {
    let serverResults = [];
    try {
      const res = await fetch(`/api/conversations/${convId}/search/?q=${encodeURIComponent(trimmed)}`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) serverResults = data;
      }
    } catch (fetchErr) {
      console.warn("Lỗi API tìm kiếm tin nhắn, dùng bộ lọc cục bộ:", fetchErr);
    }

    // Hủy nếu người dùng đã nhập truy vấn mới hơn hoặc đổi hội thoại
    if (reqSeq !== _inChatSearchSeq || convId !== state.currentConversationId) return;
    if (!timeline) return;

    // Gộp kết quả từ server và state.messages (đảm bảo khớp cả tin nhắn optimistic vừa gửi)
    const matchedMsgsById = new Map();
    const matchedKeySet = new Set();

    const addMatchKey = (msg) => {
      if (!msg) return;
      if (msg.id !== undefined && msg.id !== null) matchedKeySet.add(String(msg.id));
      if (msg.temp_id !== undefined && msg.temp_id !== null) matchedKeySet.add(String(msg.temp_id));
    };

    const aliasByMsgKey = new Map(); // idKey -> Set(all equivalent id/temp_id strings)

    const registerAliases = (idKey, ids) => {
      if (!aliasByMsgKey.has(idKey)) aliasByMsgKey.set(idKey, new Set());
      const s = aliasByMsgKey.get(idKey);
      ids.forEach(v => {
        if (v !== undefined && v !== null && String(v) !== '') {
          s.add(String(v));
          matchedKeySet.add(String(v));
        }
      });
    };

    serverResults.forEach(r => {
      if (!r || r.is_recalled) return;
      const rKey = String(r.id);
      matchedMsgsById.set(rKey, r);
      const aliases = [r.id, r.temp_id];
      // Liên kết thêm với state.messages trong trường hợp DOM đang giữ temp_id
      const linked = state.messages.find(m =>
        String(m.id) === rKey ||
        (m.temp_id && String(m.temp_id) === rKey) ||
        (m.is_me && m.content && r.content && m.content === r.content && m.id >= 1000000000000)
      );
      if (linked) {
        aliases.push(linked.id, linked.temp_id);
      }
      registerAliases(rKey, aliases);
    });

    state.messages.forEach(m => {
      if (!m || m.is_recalled) return;
      const txt = (m.content || '').toLowerCase();
      const att = (m.attachment_name || '').toLowerCase();
      const loc = (m.location_address || '').toLowerCase();
      if (txt.includes(qLower) || att.includes(qLower) || loc.includes(qLower)) {
        const mKey = String(m.id);
        addMatchKey(m);
        // Nếu đã có bản ghi tương đương từ serverResults (trùng id hoặc temp_id), không thêm trùng
        const alreadyTracked = Array.from(aliasByMsgKey.values()).some(s =>
          s.has(mKey) || (m.temp_id && s.has(String(m.temp_id)))
        );
        if (!alreadyTracked) {
          matchedMsgsById.set(mKey, m);
          registerAliases(mKey, [m.id, m.temp_id]);
        }
      }
    });

    // Dọn trạng thái tìm kiếm cũ trước khi áp dụng kết quả mới
    timeline.querySelectorAll('.in-chat-search-empty, [data-search-injected="1"]').forEach(el => el.remove());
    _clearSearchHighlights(timeline);

    const matchedDomRows = [];
    const matchedDomIdSet = new Set();

    timeline.querySelectorAll('.message-row').forEach(row => {
      const rowId = row.dataset.msgId ? String(row.dataset.msgId) : '';
      const rowTempId = row.dataset.tempId ? String(row.dataset.tempId) : '';
      const isMatch = (rowId && matchedKeySet.has(rowId)) || (rowTempId && matchedKeySet.has(rowTempId));

      if (isMatch) {
        row.style.display = 'flex';
        row.style.backgroundColor = '';
        row.classList.add('search-match-row');
        row.classList.remove('search-active-row');
        _highlightKeywordInRow(row, trimmed);
        matchedDomRows.push(row);
        if (rowId) matchedDomIdSet.add(rowId);
        if (rowTempId) matchedDomIdSet.add(rowTempId);
      } else {
        row.style.display = 'none';
        row.style.backgroundColor = '';
        row.classList.remove('search-match-row', 'search-active-row');
      }
    });

    // Fallback quan trọng: nếu server trả kết quả mà DOM chưa có (ví dụ tin cũ hơn lịch sử đã tải hoặc lệch ID),
    // tự render trực tiếp các tin nhắn khớp vào timeline để KHÔNG BAO GIỜ xảy ra màn hình trống!
    matchedMsgsById.forEach((msg, idKey) => {
      const aliases = aliasByMsgKey.get(idKey) || new Set([idKey]);
      const hasInDom = Array.from(aliases).some(a => matchedDomIdSet.has(a));
      if (!hasInDom) {
        const injectedRow = buildMessageRowElement(msg);
        injectedRow.dataset.searchInjected = '1';
        injectedRow.style.display = 'flex';
        injectedRow.classList.add('search-match-row');
        _highlightKeywordInRow(injectedRow, trimmed);
        timeline.appendChild(injectedRow);
        matchedDomRows.push(injectedRow);
      }
    });

    // Ẩn tin nhắn hệ thống và chỉ giữ lại các date-divider có tin nhắn khớp hiển thị phía sau
    timeline.querySelectorAll('.system-message-row').forEach(sys => {
      sys.style.display = 'none';
    });

    const visibleDateKeys = new Set(
      matchedDomRows.map(r => r.dataset.dateKey).filter(Boolean)
    );
    timeline.querySelectorAll('.date-divider').forEach(div => {
      const dk = div.dataset.dateKey || '';
      div.style.display = (dk && visibleDateKeys.has(dk)) ? 'flex' : 'none';
    });

    state.inChatSearchMatches = matchedDomRows;

    if (matchedDomRows.length === 0) {
      if (countSpan) countSpan.innerText = '0 kết quả';
      if (navControls) navControls.style.display = 'none';
      const emptyEl = document.createElement('div');
      emptyEl.className = 'in-chat-search-empty';
      emptyEl.innerHTML = `
        <div style="font-size:28px;">🔍</div>
        <div>Không tìm thấy tin nhắn nào chứa <strong>"${escapeHtml(trimmed)}"</strong></div>
      `;
      timeline.appendChild(emptyEl);
      timeline.scrollTop = 0;
    } else {
      if (navControls) {
        navControls.style.display = matchedDomRows.length > 1 ? 'inline-flex' : 'none';
      }
      // Mặc định chọn và cuộn tới kết quả mới nhất (cuối danh sách)
      focusInChatSearchMatch(matchedDomRows.length - 1);
    }
  } catch (err) {
    console.error("Lỗi tìm kiếm tin nhắn:", err);
  }
}

// ==============================================================================
// 11. TAB NAVIGATION (Messages, Contacts, Tasks)
// ==============================================================================

function switchMainTab(tab) {
  state.activeMainTab = tab;

  // Update Rail items active state
  document.querySelectorAll('.rail-item').forEach(item => item.classList.remove('active'));
  if (tab === 'messages') document.getElementById('tabMessages')?.classList.add('active');
  if (tab === 'contacts') document.getElementById('tabContacts')?.classList.add('active');
  if (tab === 'tasks') document.getElementById('tabTasks')?.classList.add('active');

  const convContainer = document.getElementById('conversationsContainer');
  const contactsContainer = document.getElementById('contactsContainer');
  const chatMain = document.getElementById('chatMainArea');
  const tasksMain = document.getElementById('tasksMainView');
  const filterRow = document.getElementById('sidebarFilterRow');

  if (tab === 'messages') {
    if (convContainer) convContainer.style.display = 'block';
    if (contactsContainer) contactsContainer.style.display = 'none';
    if (chatMain) chatMain.style.display = 'flex';
    if (tasksMain) tasksMain.style.display = 'none';
    if (filterRow) filterRow.style.display = 'flex';
  } else if (tab === 'contacts') {
    if (convContainer) convContainer.style.display = 'none';
    if (contactsContainer) contactsContainer.style.display = 'flex';
    if (chatMain) chatMain.style.display = 'flex';
    if (tasksMain) tasksMain.style.display = 'none';
    if (filterRow) filterRow.style.display = 'none';
    loadContacts();
  } else if (tab === 'tasks') {
    if (chatMain) chatMain.style.display = 'none';
    if (tasksMain) tasksMain.style.display = 'flex';
    loadTasks();
  }
}

// ==============================================================================
// 10.1 WEBSOCKET PING / PONG & NETWORK LATENCY INDICATOR (LTM Core)
// ==============================================================================

function updateLatencyBadge(rtt) {
  const badge = document.getElementById('networkLatencyBadge');
  const text = document.getElementById('latencyText');
  if (!badge || !text) return;

  if (rtt === null || rtt === undefined) {
    badge.className = 'network-latency-badge';
    badge.title = 'Chưa kết nối WebSocket';
    text.innerText = '-- ms';
    return;
  }

  badge.className = 'network-latency-badge';
  if (rtt < 60) {
    badge.classList.add('latency-fast');
    badge.title = `WebSocket (RFC 6455) - Độ trễ RTT: ${rtt}ms (Rất tốt)`;
  } else if (rtt < 150) {
    badge.classList.add('latency-medium');
    badge.title = `WebSocket (RFC 6455) - Độ trễ RTT: ${rtt}ms (Bình thường)`;
  } else {
    badge.classList.add('latency-slow');
    badge.title = `WebSocket (RFC 6455) - Độ trễ RTT: ${rtt}ms (Đường truyền chậm)`;
  }
  text.innerText = `${rtt}ms`;
}

function startWebSocketPing() {
  stopWebSocketPing();
  if (state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
    state.chatSocket.send(JSON.stringify({
      type: 'ping',
      client_timestamp: Date.now()
    }));
  }
  state.pingInterval = setInterval(() => {
    if (state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
      state.chatSocket.send(JSON.stringify({
        type: 'ping',
        client_timestamp: Date.now()
      }));
    }
  }, 4500);
}

function stopWebSocketPing() {
  if (state.pingInterval) {
    clearInterval(state.pingInterval);
    state.pingInterval = null;
  }
}

function handleIncomingReadReceipt(data) {
  if (!state.currentConversation) return;

  const member = (state.currentConversation.members || []).find(m => m.id === data.user_id);
  if (member) {
    member.last_read_message_id = Math.max(member.last_read_message_id || 0, data.last_read_message_id);
  } else if (state.currentConversation.members) {
    state.currentConversation.members.push({
      id: data.user_id,
      username: data.username,
      display_name: data.display_name,
      avatar_url: data.avatar_url,
      last_read_message_id: data.last_read_message_id
    });
  }

  updateTimelineReadStatuses();
}

// ==============================================================================
// 10.2 CONTEXT MENU, CLIPBOARD PASTE IMAGE & FORWARD MODAL
// ==============================================================================

function initContextMenu() {
  const timeline = document.getElementById('chatTimeline');
  const menu = document.getElementById('zaloContextMenu');
  if (!timeline || !menu) return;

  timeline.addEventListener('contextmenu', (e) => {
    const row = e.target.closest('.message-row');
    if (!row) return;

    e.preventDefault();
    const msgId = parseInt(row.dataset.msgId);
    if (!msgId) return;

    state.activeContextMsgId = msgId;
    const msg = state.messages.find(m => m.id === msgId);
    if (!msg) return;

    const isMe = msg.is_me;
    const isRecalled = msg.is_recalled;

    const ctxRecall = document.getElementById('ctxRecall');
    if (ctxRecall) {
      ctxRecall.style.display = (isMe && !isRecalled) ? 'flex' : 'none';
    }

    const ctxPinText = document.getElementById('ctxPinText');
    if (ctxPinText) {
      const isPinned = state.currentConversation?.pinned_message?.id === msgId;
      ctxPinText.innerText = isPinned ? 'Bỏ ghim tin nhắn' : 'Ghim tin nhắn';
    }

    menu.style.display = 'block';
    const menuWidth = 210;
    const menuHeight = menu.offsetHeight || 220;

    let posX = e.clientX;
    let posY = e.clientY;

    if (posX + menuWidth > window.innerWidth - 10) {
      posX = window.innerWidth - menuWidth - 12;
    }
    if (posY + menuHeight > window.innerHeight - 10) {
      posY = window.innerHeight - menuHeight - 12;
    }

    menu.style.left = `${posX}px`;
    menu.style.top = `${posY}px`;
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#zaloContextMenu')) {
      closeContextMenu();
    }
  });

  timeline.addEventListener('scroll', () => {
    closeContextMenu();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeContextMenu();
    }
  });

  document.getElementById('ctxReply')?.addEventListener('click', () => {
    const id = state.activeContextMsgId;
    closeContextMenu();
    if (id) startReplyMessage(id);
  });

  document.getElementById('ctxForward')?.addEventListener('click', () => {
    const id = state.activeContextMsgId;
    closeContextMenu();
    if (id) openForwardModal(id);
  });

  document.getElementById('ctxCopy')?.addEventListener('click', () => {
    const id = state.activeContextMsgId;
    closeContextMenu();
    if (id) copyMessageContent(id);
  });

  document.getElementById('ctxPin')?.addEventListener('click', () => {
    const id = state.activeContextMsgId;
    closeContextMenu();
    if (id) pinConversationMessage(id);
  });

  document.getElementById('ctxDelete')?.addEventListener('click', () => {
    const id = state.activeContextMsgId;
    closeContextMenu();
    if (id) deleteMessageForMe(id);
  });

  document.getElementById('ctxRecall')?.addEventListener('click', () => {
    const id = state.activeContextMsgId;
    closeContextMenu();
    if (id) recallMessage(id);
  });
}

function closeContextMenu() {
  const menu = document.getElementById('zaloContextMenu');
  if (menu) menu.style.display = 'none';
  state.activeContextMsgId = null;
}

function openForwardModal(msgId) {
  const msg = state.messages.find(m => m.id === msgId);
  if (!msg) return;

  state.forwardingMsg = msg;
  state.selectedForwardConvIds.clear();

  const snippetBox = document.getElementById('forwardPreviewSnippet');
  if (snippetBox) {
    let snippet = msg.content;
    if (msg.message_type === 'image') snippet = '🖼️ [Hình ảnh]';
    else if (msg.message_type === 'audio') snippet = '🎙️ [Tin nhắn thoại]';
    else if (msg.message_type === 'file') snippet = `📄 [Tệp tin] ${msg.attachment_name || ''}`;
    else if (msg.message_type === 'code') snippet = `💻 [Đoạn mã ${msg.code_language || 'Code'}]`;
    else if (msg.message_type === 'location') snippet = `📍 [Vị trí] ${msg.location_address || msg.content || ''}`;
    snippetBox.innerHTML = `<strong>${escapeHtml(msg.sender_name)}:</strong> ${escapeHtml(snippet)}`;
  }

  renderForwardTargets('');

  const searchInput = document.getElementById('forwardSearchInput');
  if (searchInput) {
    searchInput.value = '';
    searchInput.oninput = (e) => renderForwardTargets(e.target.value);
  }

  const btnConfirm = document.getElementById('btnConfirmForward');
  if (btnConfirm) {
    btnConfirm.disabled = true;
    btnConfirm.innerText = 'Chuyển tiếp';
  }

  openModal('forwardMsgModal');
}

function renderForwardTargets(searchQuery = '') {
  const container = document.getElementById('forwardTargetsList');
  if (!container) return;
  container.innerHTML = '';

  const q = searchQuery.toLowerCase().trim();
  const list = (state.conversations || []).filter(c => {
    if (!q) return true;
    return c.title.toLowerCase().includes(q);
  });

  if (list.length === 0) {
    container.innerHTML = '<div style="padding:16px; text-align:center; color:var(--zalo-text-muted); font-size:13px;">Không tìm thấy cuộc trò chuyện nào</div>';
    return;
  }

  list.forEach(conv => {
    const isSelected = state.selectedForwardConvIds.has(conv.id);
    const item = document.createElement('div');
    item.className = `forward-target-item ${isSelected ? 'selected' : ''}`;
    item.innerHTML = `
      <div class="forward-target-left">
        <img class="forward-target-avatar" src="${conv.avatar_url}" alt="Avatar">
        <div>
          <div class="forward-target-name">${escapeHtml(conv.title)}</div>
          <div class="forward-target-sub">${conv.is_group ? `${conv.member_count} thành viên` : 'Trò chuyện 1-1'}</div>
        </div>
      </div>
      <input type="checkbox" class="forward-target-checkbox" ${isSelected ? 'checked' : ''}>
    `;

    item.onclick = () => {
      if (state.selectedForwardConvIds.has(conv.id)) {
        state.selectedForwardConvIds.delete(conv.id);
        item.classList.remove('selected');
        item.querySelector('.forward-target-checkbox').checked = false;
      } else {
        state.selectedForwardConvIds.add(conv.id);
        item.classList.add('selected');
        item.querySelector('.forward-target-checkbox').checked = true;
      }
      const btnConfirm = document.getElementById('btnConfirmForward');
      if (btnConfirm) {
        btnConfirm.disabled = state.selectedForwardConvIds.size === 0;
        btnConfirm.innerText = state.selectedForwardConvIds.size > 0 
          ? `Chuyển tiếp (${state.selectedForwardConvIds.size})`
          : 'Chuyển tiếp';
      }
    };
    container.appendChild(item);
  });
}

async function confirmForwardMessage() {
  if (!state.forwardingMsg || state.selectedForwardConvIds.size === 0) return;
  const btn = document.getElementById('btnConfirmForward');
  if (btn) {
    btn.disabled = true;
    btn.innerText = 'Đang gửi...';
  }

  try {
    const res = await fetch(`/api/messages/${state.forwardingMsg.id}/forward/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken')
      },
      body: JSON.stringify({
        conversation_ids: Array.from(state.selectedForwardConvIds)
      })
    });
    const data = await res.json();
    if (res.ok) {
      closeModal('forwardMsgModal');
      showToast(data.message || 'Đã chuyển tiếp tin nhắn thành công!');
      loadConversations();
      if (state.selectedForwardConvIds.has(state.currentConversationId)) {
        loadMessages(state.currentConversationId);
      }
    } else {
      showToast(data.error || 'Chuyển tiếp tin nhắn thất bại!');
    }
  } catch (err) {
    showToast('Lỗi kết nối khi chuyển tiếp tin nhắn!');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerText = 'Chuyển tiếp';
    }
  }
}

function initClipboardPaste() {
  document.addEventListener('paste', handleClipboardPaste);

  document.getElementById('btnSendPasteImage')?.addEventListener('click', sendPastedImage);
  document.getElementById('pasteImageCaptionInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendPastedImage();
    }
  });
}

function handleClipboardPaste(e) {
  const items = (e.clipboardData || window.clipboardData)?.items;
  if (!items) return;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.type && item.type.indexOf('image') !== -1) {
      e.preventDefault();
      const file = item.getAsFile();
      if (!file) continue;

      state.pastedImageFile = file;

      const reader = new FileReader();
      reader.onload = (event) => {
        const previewImg = document.getElementById('pastePreviewImg');
        if (previewImg) previewImg.src = event.target.result;

        const sizeKb = Math.round(file.size / 1024);
        const metaText = document.getElementById('pasteImageMeta');
        if (metaText) {
          metaText.innerText = `Đã chụp từ bộ nhớ tạm • ${sizeKb > 1024 ? (sizeKb / 1024).toFixed(1) + ' MB' : sizeKb + ' KB'}`;
        }

        const captionInput = document.getElementById('pasteImageCaptionInput');
        if (captionInput) {
          captionInput.value = '';
          setTimeout(() => captionInput.focus(), 150);
        }

        openModal('pasteImagePreviewModal');
      };
      reader.readAsDataURL(file);
      break;
    }
  }
}

async function sendPastedImage() {
  if (!state.pastedImageFile || !state.currentConversationId) {
    showToast('Vui lòng chọn cuộc trò chuyện trước khi gửi ảnh!');
    return;
  }

  const captionInput = document.getElementById('pasteImageCaptionInput');
  const caption = captionInput ? captionInput.value.trim() : '';

  const btn = document.getElementById('btnSendPasteImage');
  if (btn) {
    btn.disabled = true;
    btn.innerText = 'Đang gửi ảnh...';
  }

  const formData = new FormData();
  formData.append('message_type', 'image');
  formData.append('attachment', state.pastedImageFile);
  formData.append('content', caption);

  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/send/`, {
      method: 'POST',
      headers: { 'X-CSRFToken': getCookie('csrftoken') },
      body: formData
    });
    const newMsg = await res.json();
    if (res.ok) {
      closeModal('pasteImagePreviewModal');
      state.pastedImageFile = null;
      if (newMsg && newMsg.id) {
        state.messages.push(newMsg);
        state.lastMessageId = newMsg.id;
        appendMessageToTimeline(newMsg);
        scrollChatToBottom();
      }
      playNotificationSound();
      scheduleLoadConversations();
      showToast('Đã gửi hình ảnh thành công!');
    } else {
      showToast(newMsg.error || 'Gửi ảnh thất bại!');
    }
  } catch (err) {
    showToast('Lỗi kết nối khi gửi ảnh!');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerText = 'Gửi ảnh';
    }
  }
}

// ==============================================================================
// 11. WEBSOCKET REAL-TIME CHAT & WEBRTC P2P VOICE/VIDEO CALLS (Phase 3: LTM Core)
// ==============================================================================

let _wsReconnectTimer = null;
let _wsWasDisconnected = false;

function showTcpReconnectBanner(show, text = '') {
  const banner = document.getElementById('tcpReconnectBanner');
  const txt = document.getElementById('tcpReconnectText');
  if (!banner) return;
  if (show) {
    if (txt && text) txt.textContent = text;
    banner.style.display = 'flex';
  } else {
    banner.style.display = 'none';
  }
}

async function manualReconnectWebSocket() {
  showTcpReconnectBanner(true, 'Đang kết nối lại tới máy chủ TCP...');
  try {
    await fetch('/api/reconnect_tcp/', { method: 'POST' });
  } catch (e) {}
  if (!state.isWsConnected && state.currentConversationId) {
    connectWebSocket(state.currentConversationId);
  }
}

function connectWebSocket(convId) {
  if (_wsReconnectTimer) {
    clearTimeout(_wsReconnectTimer);
    _wsReconnectTimer = null;
  }
  if (state.chatSocket) {
    state.chatSocket._intentionalClose = true;
    try {
      state.chatSocket.close();
    } catch (e) {}
    state.chatSocket = null;
  }
  stopWebSocketPing();

  const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsPort = window.WS_PORT || window.location.port;
  const wsUrl = `${wsProto}//${window.location.hostname}:${wsPort}/ws/chat/${convId}/`;

  try {
    const socket = new WebSocket(wsUrl);
    state.chatSocket = socket;

    // Wrap socket.send for full live packet telemetry (LTM Network Performance)
    const rawSend = socket.send.bind(socket);
    socket.send = (data) => {
      const size = typeof data === 'string' ? new Blob([data]).size : (data.byteLength || 0);
      let parsed = null;
      try { parsed = JSON.parse(data); } catch(e) {}
      logPacket('TX', parsed?.type || parsed?.action || 'json', parsed || data, size);
      return rawSend(data);
    };

    socket.onopen = () => {
      state.isWsConnected = true;
      showTcpReconnectBanner(false);
      if (_wsWasDisconnected) {
        _wsWasDisconnected = false;
        showToast('Đã kết nối lại máy chủ TCP thành công!');
      }
      console.log(`[WebSocket] Đã kết nối kênh chat ws:// cho hội thoại #${convId}`);
      startWebSocketPing();
      if (state.lastMessageId) {
        sendMarkRead(state.lastMessageId);
      }
      const subtitle = document.getElementById('currentChatSubtitle');
      if (subtitle) {
        const dot = subtitle.querySelector('.online-indicator');
        if (dot) dot.style.backgroundColor = '#10b981';
      }
      if (document.getElementById('networkInspectorModal')?.style.display !== 'none') {
        updateNetworkInspectorUI();
      }
    };

    socket.onmessage = (e) => {
      const size = typeof e.data === 'string' ? new Blob([e.data]).size : (e.data.byteLength || 0);
      try {
        const data = JSON.parse(e.data);
        logPacket('RX', data.type || data.action || 'json', data, size);
        handleWebSocketMessage(data);
      } catch (err) {
        logPacket('RX', 'raw', e.data, size);
        console.error("[WebSocket] Lỗi xử lý gói tin:", err);
      }
    };

    socket.onclose = (e) => {
      state.isWsConnected = false;
      stopWebSocketPing();
      updateLatencyBadge(null);
      if (document.getElementById('networkInspectorModal')?.style.display !== 'none') {
        updateNetworkInspectorUI();
      }
      if (!socket._intentionalClose && state.currentConversationId) {
        _wsWasDisconnected = true;
        showTcpReconnectBanner(true, 'Mất kết nối tới máy chủ TCP — đang tự động kết nối lại...');
        _wsReconnectTimer = setTimeout(() => {
          if (!state.isWsConnected && state.currentConversationId) {
            connectWebSocket(state.currentConversationId);
          }
        }, 2500);
      }
      console.log("[WebSocket] Đã đóng kết nối (code:", e.code, ")");
    };

    socket.onerror = (err) => {
      console.warn("[WebSocket] Gặp sự cố kết nối, tự động dự phòng qua HTTP Sync:", err);
      state.isWsConnected = false;
      stopWebSocketPing();
      updateLatencyBadge(null);
      if (!socket._intentionalClose) {
        _wsWasDisconnected = true;
        showTcpReconnectBanner(true, 'Kết nối tạm gián đoạn — đang tự động kết nối lại...');
      }
      if (document.getElementById('networkInspectorModal')?.style.display !== 'none') {
        updateNetworkInspectorUI();
      }
    };
  } catch (err) {
    console.warn("[WebSocket] Không thể khởi tạo kết nối socket:", err);
    state.isWsConnected = false;
    stopWebSocketPing();
    updateLatencyBadge(null);
  }
}

function handleWebSocketMessage(data) {
  const type = data.type;

  if (type === 'chat_message') {
    const newMsg = data.message;
    if (!newMsg) return;

    // 1. Chỉ khớp với tin nhắn trùng ID hoặc tin nhắn optimistic đang chờ (id >= 1000000000000)
    const existingIndex = state.messages.findIndex(m => {
      if (m.id === newMsg.id) return true;
      const isPendingOptimistic = m.is_me && (m.id >= 1000000000000 || (m.temp_id && m.temp_id === m.id));
      if (!isPendingOptimistic) return false;
      if (m.attachment_name && newMsg.attachment_name && m.attachment_name === newMsg.attachment_name) return true;
      if (m.message_type === newMsg.message_type && m.content === newMsg.content &&
          Math.abs(new Date(m.created_at || 0) - new Date(newMsg.created_at || Date.now())) < 20000) {
        return true;
      }
      return false;
    });

    if (existingIndex !== -1) {
      // Cập nhật ID chính thức từ server, đồng thời cập nhật data-msg-id trong DOM (không render lại toàn bộ)
      const oldId = state.messages[existingIndex].id;
      const oldTempId = state.messages[existingIndex].temp_id || oldId;
      state.messages[existingIndex].id = newMsg.id;
      state.messages[existingIndex].temp_id = oldTempId;
      if (newMsg.formatted_time) state.messages[existingIndex].formatted_time = newMsg.formatted_time;
      if (newMsg.attachment_url) state.messages[existingIndex].attachment_url = newMsg.attachment_url;

      syncOptimisticMessageId(oldTempId, newMsg.id, newMsg);
      if (String(oldId) !== String(oldTempId)) {
        syncOptimisticMessageId(oldId, newMsg.id, newMsg);
      }
    } else {
      // 2. Tin nhắn mới từ đối phương hoặc tin nhắn mới chưa có optimistic trong cuộc trò chuyện hiện tại
      if (parseInt(newMsg.conversation_id) === parseInt(state.currentConversationId)) {
        state.messages.push(newMsg);
        state.lastMessageId = newMsg.id;
        appendMessageToTimeline(newMsg);
        scrollChatToBottom();
        if (!newMsg.is_me) {
          playNotificationSound();
          sendMarkRead(newMsg.id);
        }
      }
    }
    scheduleLoadConversations(newMsg);
  } else if (type === 'pong') {
    const now = Date.now();
    const rtt = Math.max(1, now - (data.client_timestamp || now));
    state.currentRtt = rtt;
    updateLatencyBadge(rtt);
  } else if (type === 'read_receipt') {
    handleIncomingReadReceipt(data);
  } else if (type === 'typing') {
    const bar = document.getElementById('typingIndicatorBar');
    const text = document.getElementById('typingIndicatorText');
    if (bar && text) {
      if (data.is_typing) {
        text.innerText = `${data.display_name || data.username} đang soạn tin nhắn...`;
        bar.style.display = 'flex';
        scrollChatToBottom();
      } else {
        bar.style.display = 'none';
      }
    }
  } else if (type === 'reaction_update') {
    const msg = state.messages.find(m => parseInt(m.id) === parseInt(data.message_id));
    if (msg) {
      msg.reactions = data.reactions;
      updateMessageRowReactions(msg);
      if (data.reactions && data.reactions.length > 0) {
        const lastReact = data.reactions[data.reactions.length - 1];
        triggerFloatingReaction(data.message_id, lastReact.emoji);
      }
    }
  } else if (type === 'message_recalled') {
    const msg = state.messages.find(m => parseInt(m.id) === parseInt(data.message_id));
    if (msg) {
      msg.is_recalled = true;
      msg.content = data.content || "Tin nhắn đã được thu hồi";
      updateMessageRowRecalled(msg);
    }
  } else if (type === 'message_pinned') {
    if (state.currentConversation && (!data.conversation_id || parseInt(state.currentConversation.id) === parseInt(data.conversation_id))) {
      state.currentConversation.pinned_message = data.pinned_message;
      updatePinnedMessageBanner(data.pinned_message);
    }
    const c = state.conversations.find(conv => parseInt(conv.id) === parseInt(data.conversation_id));
    if (c) {
      c.pinned_message = data.pinned_message;
    }
  } else if (type === 'conversation_created') {
    const conv = data.conversation;
    if (conv) {
      if (!state.conversations.some(c => parseInt(c.id) === parseInt(conv.id))) {
        state.conversations.unshift(conv);
        renderConversationsList();
        playNotificationSound();
        showToast(`🎉 Bạn vừa được thêm vào nhóm: ${conv.title}`);
      }
    }
  } else if (type === 'group_updated') {
    const conv = data.conversation;
    const convId = (conv && conv.id) || data.conversation_id;
    if (convId) {
      const existing = state.conversations.find(c => parseInt(c.id) === parseInt(convId));
      if (existing && conv) {
        Object.assign(existing, conv);
        renderConversationsList();
      }
      if (state.currentConversationId && parseInt(state.currentConversationId) === parseInt(convId)) {
        if (conv) {
          state.currentConversation = Object.assign(state.currentConversation || {}, conv);
          updateConversationInfoPanel(state.currentConversation);
          const titleElem = document.getElementById('currentChatTitle');
          if (titleElem) titleElem.innerText = conv.title || conv.name;
          const currentAvatar = document.getElementById('currentChatAvatar');
          if (currentAvatar && conv.avatar_url) currentAvatar.src = conv.avatar_url;
        }
      }
    }
  } else if (type === 'group_removed' || type === 'group_disbanded') {
    const convId = data.conversation_id;
    state.conversations = state.conversations.filter(c => parseInt(c.id) !== parseInt(convId));
    renderConversationsList();
    if (state.currentConversationId && parseInt(state.currentConversationId) === parseInt(convId)) {
      state.currentConversationId = null;
      state.currentConversation = null;
      const timeline = document.getElementById('chatTimeline');
      if (timeline) {
        timeline.innerHTML = `
          <div style="display:flex; flex-direction:column; align-items:center; justify-content:center; height:100%; color:var(--zalo-text-muted);">
            <div style="font-size:36px; margin-bottom:8px;">🚪</div>
            <h4>Nhóm chat này đã bị giải tán hoặc bạn không còn là thành viên.</h4>
          </div>
        `;
      }
      const infoSidebar = document.getElementById('chatInfoSidebar');
      if (infoSidebar) infoSidebar.style.display = 'none';
      if (state.conversations.length > 0) {
        selectConversation(state.conversations[0].id);
      }
    }
    showToast(data.message || (type === 'group_disbanded' ? "Nhóm chat đã được giải tán!" : "Bạn đã được xóa khỏi nhóm."));
  } else if (type === 'user_status') {
    console.log(`[Presence] Người dùng ${data.display_name} hiện đang ${data.status}`);
  } else if (type === 'user_update' || type === 'USER_UPDATE') {
    const u = data.user;
    if (u) {
      const cacheBustedAv = u.avatar_url ? `${u.avatar_url}${u.avatar_url.includes('?') ? '&' : '?'}t=${Date.now()}` : '';
      if (state.currentUser && state.currentUser.username === u.username) {
        state.currentUser = { ...state.currentUser, ...u, avatar_url: cacheBustedAv || state.currentUser.avatar_url };
        updateUserUI();
      }
      state.conversations.forEach(c => {
        if (!c.is_group && c.other_username === u.username) {
          if (u.display_name) c.title = u.display_name;
          if (cacheBustedAv) c.avatar_url = cacheBustedAv;
        }
      });
      renderConversationsList();
      if (state.currentConversation && !state.currentConversation.is_group && state.currentConversation.other_username === u.username) {
        if (u.display_name) {
          state.currentConversation.title = u.display_name;
          const chatTitle = document.getElementById('currentChatTitle');
          if (chatTitle) chatTitle.innerText = u.display_name;
        }
        if (cacheBustedAv) {
          state.currentConversation.avatar_url = cacheBustedAv;
          const chatAv = document.getElementById('currentChatAvatar');
          if (chatAv) chatAv.src = cacheBustedAv;
          const infoAv = document.getElementById('infoPanelAvatar');
          if (infoAv) infoAv.src = cacheBustedAv;
          document.querySelectorAll('.message-row.other .msg-avatar').forEach(img => { img.src = cacheBustedAv; });
        }
      }
      const contact = state.contacts.find(ct => ct.username === u.username);
      if (contact) {
        contact.display_name = u.display_name || contact.display_name;
        contact.avatar_url = cacheBustedAv || contact.avatar_url;
        contact.phone = u.phone || contact.phone;
        renderContactsList();
      }
    }
  } else if (type === 'friend_request_received') {
    showToast(`${data.data?.display_name || 'Ai đó'} vừa gửi lời mời kết bạn cho bạn!`, 6000);
    playNotificationSound();
    loadContacts();
    refreshFriendRequestsBadge();
  } else if (type === 'friend_request_accepted') {
    showToast(`${data.data?.display_name || 'Bạn bè'} đã chấp nhận lời mời kết bạn!`, 6000);
    playNotificationSound();
    loadConversations();
    loadContacts();
  } else if (type === 'friend_request_cancelled') {
    loadContacts();
    refreshFriendRequestsBadge();
  } else if (type === 'file_transfer_progress') {
    showFileTransferProgress(data.file_name, data.progress, data.sent_bytes, data.total_bytes);
  } else if (type === 'tcp_status') {
    const hostLabel = data.host ? `${data.host}:${data.port || 5555}` : 'máy chủ TCP';
    const dot = document.querySelector('#currentChatSubtitle .online-indicator');
    if (data.connected) {
      showTcpReconnectBanner(false);
      if (dot) dot.style.backgroundColor = '#10b981';
      showToast(`Đã khôi phục kết nối tới ${hostLabel}!`);
      loadConversations();
    } else {
      showTcpReconnectBanner(true, `Mất kết nối tới ${hostLabel} — đang tự động kết nối lại...`);
      if (dot) dot.style.backgroundColor = '#ef4444';
    }
  } else if (type === 'system_warning') {
    showToast(data.message, 4000);
  } else if (type === 'webrtc_signal') {
    handleWebRTCSignalMessage(data);
  }
}

function showFileTransferProgress(fileName, progress, sentBytes, totalBytes) {
  let bar = document.getElementById('fileTransferProgressBar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'fileTransferProgressBar';
    bar.style.position = 'fixed';
    bar.style.bottom = '80px';
    bar.style.right = '24px';
    bar.style.backgroundColor = 'var(--zalo-bg-panel, #ffffff)';
    bar.style.color = 'var(--zalo-text-main, #333333)';
    bar.style.border = '1px solid var(--zalo-border-light, #e0e0e0)';
    bar.style.boxShadow = '0 6px 18px rgba(0,0,0,0.18)';
    bar.style.borderRadius = '10px';
    bar.style.padding = '12px 18px';
    bar.style.zIndex = '9999';
    bar.style.minWidth = '290px';
    document.body.appendChild(bar);
  }
  bar.style.display = 'block';
  bar.innerHTML = `
    <div style="display:flex; justify-content:space-between; font-size:12px; margin-bottom:6px; font-weight:600;">
      <span>📤 Phân mảnh 64KB & SHA-256</span>
      <span style="color:#0068ff;">${progress}%</span>
    </div>
    <div style="font-size:11.5px; color:var(--zalo-text-muted); margin-bottom:6px; text-overflow:ellipsis; overflow:hidden; white-space:nowrap;">
      ${escapeHtml(fileName || 'Tệp tin')}
    </div>
    <div style="height:6px; background:#e2e8f0; border-radius:3px; overflow:hidden;">
      <div style="height:100%; width:${progress}%; background:#0068ff; transition:width 0.15s ease;"></div>
    </div>
  `;
  if (progress >= 100) {
    setTimeout(() => {
      if (bar) bar.style.display = 'none';
      showToast(`✅ Đã truyền hoàn tất file '${escapeHtml(fileName || '')}' (SHA-256 OK)!`);
    }, 1500);
  }
}

function handleTypingInput() {
  if (!state.chatSocket || state.chatSocket.readyState !== WebSocket.OPEN) return;
  if (!state.isTypingSent) {
    state.isTypingSent = true;
    state.chatSocket.send(JSON.stringify({
      type: 'TYPING',
      conversation_id: state.currentConversationId,
      is_typing: true
    }));
  }
  if (state.typingTimer) clearTimeout(state.typingTimer);
  state.typingTimer = setTimeout(() => {
    state.isTypingSent = false;
    if (state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
      state.chatSocket.send(JSON.stringify({
        type: 'TYPING',
        conversation_id: state.currentConversationId,
        is_typing: false
      }));
    }
  }, 2200);
}

// --------------------------------------------------------------------------
// WEBRTC P2P VOICE & VIDEO CALL IMPLEMENTATION
// --------------------------------------------------------------------------

let ringtoneAudioCtx = null;
let ringtoneOsc = null;

function playIncomingRingtone() {
  if (!state.soundEnabled) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    ringtoneAudioCtx = ctx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(440, ctx.currentTime);
    osc.frequency.setValueAtTime(480, ctx.currentTime + 0.4);
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    ringtoneOsc = osc;
  } catch (e) {}
}

function stopIncomingRingtone() {
  try {
    if (ringtoneOsc) {
      ringtoneOsc.stop();
      ringtoneOsc.disconnect();
      ringtoneOsc = null;
    }
    if (ringtoneAudioCtx) {
      ringtoneAudioCtx.close();
      ringtoneAudioCtx = null;
    }
  } catch (e) {}
}

// ==============================================================================
// 11. WEBRTC P2P VOICE & VIDEO CALL CORE (LTM ADVANCED ARCHITECTURE)
// ==============================================================================

// Creates a virtual video stream from a canvas if physical webcam is busy on the machine
function createVirtualVideoStream(avatarUrl, displayName) {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 480;
  const ctx = canvas.getContext('2d');

  const avatarImg = new Image();
  avatarImg.crossOrigin = 'anonymous';
  avatarImg.src = avatarUrl || makeInitialsAvatar(displayName || 'U');

  let wave = 0;
  function renderFrame() {
    wave += 0.04;
    // Dark modern gradient background
    const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
    grad.addColorStop(0, '#0f172a');
    grad.addColorStop(1, '#1e293b');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const centerX = canvas.width / 2;
    const centerY = canvas.height / 2 - 20;
    const radius = 70;

    // Pulse radar rings
    for (let i = 1; i <= 3; i++) {
      ctx.beginPath();
      const r = radius + ((wave * 25 + i * 28) % 65);
      const alpha = Math.max(0, 1 - (r - radius) / 65) * 0.45;
      ctx.arc(centerX, centerY, r, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(0, 104, 255, ${alpha})`;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }

    // Avatar circle
    ctx.save();
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    if (avatarImg.complete && avatarImg.naturalWidth > 0) {
      ctx.drawImage(avatarImg, centerX - radius, centerY - radius, radius * 2, radius * 2);
    } else {
      ctx.fillStyle = '#0068ff';
      ctx.fillRect(centerX - radius, centerY - radius, radius * 2, radius * 2);
    }
    ctx.restore();

    // Border around avatar
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
    ctx.strokeStyle = '#0068ff';
    ctx.lineWidth = 3.5;
    ctx.stroke();

    // Display Name
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 20px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(displayName || 'Người dùng', centerX, centerY + radius + 40);

    // Virtual badge
    ctx.fillStyle = '#38bdf8';
    ctx.font = '13px "Segoe UI", sans-serif';
    ctx.fillText('Camera Mô Phỏng (1 Máy)', centerX, centerY + radius + 65);

    state.virtualAnimFrame = requestAnimationFrame(renderFrame);
  }
  renderFrame();

  return canvas.captureStream(25);
}

function createSilentAudioTrack() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    const oscillator = ctx.createOscillator();
    const dst = oscillator.connect(ctx.createMediaStreamDestination());
    oscillator.start();
    const track = dst.stream.getAudioTracks()[0];
    track.enabled = false;
    return track;
  } catch (e) {
    return null;
  }
}

// Robust Media Stream Acquirer: Falls back gracefully if physical webcam is locked by another tab on same PC or blocked on insecure HTTP LAN
async function acquireMediaStream(isVideo, user) {
  let stream = null;
  state.isVirtualCam = false;

  const hasMediaDevices = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  if (!hasMediaDevices) {
    console.warn("[WebRTC] navigator.mediaDevices.getUserMedia không khả dụng (do truy cập qua HTTP ngoài localhost mà trình duyệt chặn quyền Camera/Micro).");
    showToast("⚠️ Trình duyệt chặn Camera/Micro trên HTTP! Hãy cấu hình cờ chrome://flags hoặc dùng HTTPS để đàm thoại thực tế.", 7000);
    const virtualStream = createVirtualVideoStream(user?.avatar_url, user?.display_name);
    state.isVirtualCam = true;
    const silentAudio = createSilentAudioTrack();
    const combinedTracks = [...virtualStream.getVideoTracks()];
    if (silentAudio) combinedTracks.push(silentAudio);
    return new MediaStream(combinedTracks);
  }

  if (isVideo) {
    try {
      // 1. Try real physical camera & microphone
      stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: { width: { ideal: 1280 }, height: { ideal: 720 } }
      });
      return stream;
    } catch (camErr) {
      console.warn("[WebRTC] Không thể mở webcam thực tế (có thể do đang mở ở tab khác trên cùng 1 máy tính):", camErr);
      showToast("Webcam đang bận hoặc bị chặn. Hệ thống tự kích hoạt Camera Mô Phỏng để cuộc gọi tiếp tục!");

      // 2. Fall back to real mic + virtual video stream from canvas
      let audioTrack = null;
      try {
        const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        audioTrack = audioStream.getAudioTracks()[0];
      } catch (micErr) {
        console.warn("[WebRTC] Mic cũng không truy cập được:", micErr);
        audioTrack = createSilentAudioTrack();
      }

      const virtualStream = createVirtualVideoStream(user?.avatar_url, user?.display_name);
      state.isVirtualCam = true;

      const combinedTracks = [...virtualStream.getVideoTracks()];
      if (audioTrack) combinedTracks.push(audioTrack);

      stream = new MediaStream(combinedTracks);
      return stream;
    }
  } else {
    // Voice-only call
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    } catch (e) {
      console.warn("[WebRTC] Lỗi mic cho voice call, chuyển sang luồng mô phỏng:", e);
      showToast("Không truy cập được Micro vật lý. Kích hoạt đàm thoại âm thanh ảo.");
      const silentAudio = createSilentAudioTrack();
      const virtualStream = createVirtualVideoStream(user?.avatar_url, user?.display_name);
      const combinedTracks = [];
      if (silentAudio) combinedTracks.push(silentAudio);
      stream = new MediaStream(combinedTracks.length > 0 ? combinedTracks : virtualStream.getTracks());
    }
    return stream;
  }
}

function updateCallStageUI(peerName, peerAvatar, statusText, isRinging = false) {
  const nameEl = document.getElementById('callPeerName');
  const avatarEl = document.getElementById('callPeerAvatar');
  const stageName = document.getElementById('callStagePeerName');
  const stageAvatar = document.getElementById('callStageAvatar');
  const stageStatus = document.getElementById('callStageStatusText');
  const durationText = document.getElementById('callDurationText');
  const liveDot = document.getElementById('callLiveDot');
  const avatarStage = document.getElementById('callAvatarStage');
  const remoteVideo = document.getElementById('remoteVideo');

  if (nameEl) nameEl.innerText = peerName || "Đối phương";
  if (avatarEl && peerAvatar) avatarEl.src = peerAvatar;
  if (stageName) stageName.innerText = peerName || "Đối phương";
  if (stageAvatar && peerAvatar) stageAvatar.src = peerAvatar;
  if (stageStatus) stageStatus.innerText = statusText || "";

  if (isRinging) {
    if (durationText) durationText.innerText = "Đang đổ chuông...";
    if (liveDot) liveDot.style.display = 'none';
    if (avatarStage) avatarStage.style.display = 'flex';
    if (remoteVideo) remoteVideo.style.display = 'none';
  }
}

function getActiveCallConvId() {
  return state.activeCallConvId || state.pendingIncomingSignal?.conversation_id || state.currentConversationId;
}

function stopSocketCallMediaRelay() {
  state.callRelayActive = false;
  if (state.callVideoInterval) {
    clearInterval(state.callVideoInterval);
    state.callVideoInterval = null;
  }
  try {
    state.callAudioProcessor?.disconnect();
    state.callAudioSource?.disconnect();
    state.callAudioGain?.disconnect();
    state.callAudioCtx?.close().catch(() => {});
  } catch (e) {}
  state.callAudioProcessor = null;
  state.callAudioSource = null;
  state.callAudioGain = null;
  state.callAudioCtx = null;

  try {
    state.remoteAudioCtx?.close().catch(() => {});
  } catch (e) {}
  state.remoteAudioCtx = null;
  state.remoteAudioNextTime = 0;

  const relayImg = document.getElementById('remoteRelayVideo');
  if (relayImg) {
    relayImg.style.display = 'none';
    relayImg.removeAttribute('src');
  }
}

function startSocketCallMediaRelay(isVideo) {
  if (state.callRelayActive) return;
  state.callRelayActive = true;
  stopIncomingRingtone();

  const liveDot = document.getElementById('callLiveDot');
  const stageStatus = document.getElementById('callStageStatusText');
  if (liveDot) liveDot.style.display = 'inline-block';
  if (stageStatus) stageStatus.innerText = isVideo ? "Đang gọi Video trực tiếp (Socket TCP)" : "Đang gọi Thoại trực tiếp (Socket TCP)";

  // 1. Thu âm thanh Micro real-time -> Downsample 8kHz Int16 PCM -> gửi qua Socket TCP
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx && state.localStream && state.localStream.getAudioTracks().length > 0) {
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      const source = ctx.createMediaStreamSource(state.localStream);
      const processor = ctx.createScriptProcessor(2048, 1, 1);
      const gain = ctx.createGain();
      gain.gain.value = 0.00001; // Không bị trình duyệt tối ưu tắt onaudioprocess và hoàn toàn im lặng (-100dB)

      const srcRate = ctx.sampleRate || 44100;
      const dstRate = 8000;
      const ratio = srcRate / dstRate;

      processor.onaudioprocess = (ev) => {
        // Luôn xóa sạch outputBuffer để tuyệt đối không phát ngược tiếng mic ra loa máy mình
        try { ev.outputBuffer.getChannelData(0).fill(0); } catch (e) {}
        if (!state.callRelayActive || state.isMicMuted) return;
        if (!state.chatSocket || state.chatSocket.readyState !== WebSocket.OPEN) return;
        const activeConvId = getActiveCallConvId();
        if (!activeConvId) return;

        const input = ev.inputBuffer.getChannelData(0);
        const outLen = Math.max(1, Math.floor(input.length / ratio));
        const pcm16 = new Int16Array(outLen);
        for (let i = 0; i < outLen; i++) {
          const s = Math.max(-1, Math.min(1, input[Math.floor(i * ratio)] || 0));
          pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
        }
        const bytes = new Uint8Array(pcm16.buffer);
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        const b64 = btoa(bin);

        state.chatSocket.send(JSON.stringify({
          type: 'webrtc_signal',
          action: 'media_audio',
          conversation_id: activeConvId,
          pcm: b64,
          sr: dstRate
        }));
      };

      source.connect(processor);
      processor.connect(gain);
      gain.connect(ctx.destination);
      state.callAudioCtx = ctx;
      state.callAudioSource = source;
      state.callAudioProcessor = processor;
      state.callAudioGain = gain;
    }
  } catch (e) {
    console.warn("[Call Relay] Lỗi khởi tạo luồng âm thanh Socket:", e);
  }

  // 2. Luôn khởi chạy vòng lặp nén khung hình JPEG từ localVideo (tự bỏ qua khi isCamOff=true để sẵn sàng bật cam bất cứ lúc nào)
  startSocketVideoRelayLoop();
}

function stopNativeCameraRelay() {
  if (state.nativeCamInterval) {
    clearInterval(state.nativeCamInterval);
    state.nativeCamInterval = null;
    fetch('/api/camera/stop/', { method: 'POST' }).catch(() => {});
  }
  const localCamPreview = document.getElementById('localCamPreviewImg');
  if (localCamPreview) localCamPreview.remove();
}

async function startNativeCameraRelay() {
  if (state.nativeCamInterval || state.isCamOff) return;
  try {
    // Giải phóng video track trình duyệt để GStreamer v4l2src mở được /dev/video0
    if (state.localStream) {
      state.localStream.getVideoTracks().forEach(t => {
        try { t.stop(); } catch (e) {}
      });
    }
    const localVideo = document.getElementById('localVideo');
    if (localVideo) {
      localVideo.srcObject = null;
      localVideo.style.display = 'none';
    }
    const res = await fetch('/api/camera/start/', { method: 'POST' });
    if (!res.ok) return;

    const localPip = document.getElementById('localVideoPip');
    if (localPip) {
      localPip.style.display = 'block';
      let previewImg = document.getElementById('localCamPreviewImg');
      if (!previewImg) {
        previewImg = document.createElement('img');
        previewImg.id = 'localCamPreviewImg';
        previewImg.style.cssText = 'width:100%; height:100%; object-fit:cover; display:block; background:#000;';
        localPip.insertBefore(previewImg, localPip.firstChild);
      }
    }

    let fetchingCam = false;
    state.nativeCamInterval = setInterval(async () => {
      if (!state.callRelayActive || state.isCamOff || state.nativeScreenInterval || fetchingCam) return;
      fetchingCam = true;
      try {
        const fRes = await fetch('/api/camera/frame/');
        const fData = await fRes.json();
        if (fData && fData.frame) {
          const pImg = document.getElementById('localCamPreviewImg');
          if (pImg) pImg.src = fData.frame;
          if (state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
            const activeConvId = getActiveCallConvId();
            if (activeConvId) {
              state.chatSocket.send(JSON.stringify({
                type: 'webrtc_signal',
                action: 'media_video',
                conversation_id: activeConvId,
                frame: fData.frame,
                is_screen: false
              }));
            }
          }
        }
      } catch (e) {
      } finally {
        fetchingCam = false;
      }
    }, 120);
  } catch (e) {}
}

function startSocketVideoRelayLoop() {
  if (state.callVideoInterval) return;
  const relayCanvas = document.createElement('canvas');
  const rCtx = relayCanvas.getContext('2d');
  let camFramesSent = 0;
  let diagSent = false;
  let zeroDimTicks = 0;
  let blackFrameTicks = 0;
  let nativeFallbackTried = false;
  let lastDrawErr = '';

  state.callVideoInterval = setInterval(() => {
    if (!state.callRelayActive) return;
    if (!state.isScreenSharing && state.isCamOff) return;
    if (!state.chatSocket || state.chatSocket.readyState !== WebSocket.OPEN) return;
    if (state.nativeScreenInterval || state.nativeCamInterval) return; // Đang dùng luồng Native Python
    const activeConvId = getActiveCallConvId();
    const localVideo = document.getElementById('localVideo');
    if (!activeConvId || !localVideo) return;

    // Nếu localVideo bị pause hoặc chưa gắn track khi cam đang mở -> tự khôi phục
    if (!state.isCamOff && state.localStream) {
      const liveVTracks = state.localStream.getVideoTracks().filter(t => t.readyState !== 'ended' && t.enabled);
      if (liveVTracks.length > 0) {
        if (!localVideo.srcObject) {
          localVideo.muted = true;
          localVideo.volume = 0;
          localVideo.srcObject = new MediaStream(liveVTracks);
        }
        if (localVideo.paused) {
          localVideo.play().catch(() => {});
        }
      }
    }

    if (localVideo.readyState < 2 || !localVideo.videoWidth || !localVideo.videoHeight) {
      zeroDimTicks++;
      // Tự gắn lại srcObject nếu sau ~1.5s video vẫn chưa có kích thước
      if (zeroDimTicks === 14 && state.localStream) {
        const liveV = state.localStream.getVideoTracks().filter(t => t.readyState !== 'ended');
        if (liveV.length > 0) {
          localVideo.muted = true;
          localVideo.volume = 0;
          localVideo.srcObject = new MediaStream(liveV);
          localVideo.play().catch(() => {});
        }
      }
      if (zeroDimTicks === 24 && !nativeFallbackTried && !state.isScreenSharing) {
        nativeFallbackTried = true;
        startNativeCameraRelay();
      }
      return;
    }

    zeroDimTicks = 0;
    try {
      const targetW = state.isScreenSharing ? 640 : 320;
      const targetH = state.isScreenSharing ? 360 : 240;
      if (relayCanvas.width !== targetW || relayCanvas.height !== targetH) {
        relayCanvas.width = targetW;
        relayCanvas.height = targetH;
      }
      rCtx.drawImage(localVideo, 0, 0, targetW, targetH);

      // Kiểm tra nhanh 10 khung đầu xem canvas.drawImage có bị đọc ra khung đen toàn bộ không -> tự chuyển sang GStreamer v4l2src Native
      if (!state.isScreenSharing && !nativeFallbackTried && camFramesSent < 10) {
        try {
          const px = rCtx.getImageData(0, 0, 64, 48).data;
          let nonZero = 0;
          for (let i = 0; i < px.length; i += 4) {
            if (px[i] > 5 || px[i + 1] > 5 || px[i + 2] > 5) nonZero++;
          }
          if (nonZero === 0) {
            blackFrameTicks++;
            if (blackFrameTicks >= 6) {
              nativeFallbackTried = true;
              state.chatSocket.send(JSON.stringify({
                type: 'webrtc_signal',
                action: 'call_diag',
                conversation_id: activeConvId,
                info: 'Canvas drawImage toàn màu đen -> tự chuyển sang NativeCam GStreamer v4l2src!'
              }));
              startNativeCameraRelay();
              return;
            }
          } else {
            blackFrameTicks = 0;
          }
        } catch (pe) {
          lastDrawErr = String(pe);
        }
      }

      const frameDataUrl = relayCanvas.toDataURL('image/jpeg', state.isScreenSharing ? 0.55 : 0.45);
      camFramesSent++;
      if (!diagSent && camFramesSent === 3) {
        diagSent = true;
        state.chatSocket.send(JSON.stringify({
          type: 'webrtc_signal',
          action: 'call_diag',
          conversation_id: activeConvId,
          info: `CAM_OK vw=${localVideo.videoWidth}x${localVideo.videoHeight}, jpeg=${frameDataUrl.length}B${lastDrawErr ? ', err=' + lastDrawErr : ''}`
        }));
      }
      state.chatSocket.send(JSON.stringify({
        type: 'webrtc_signal',
        action: 'media_video',
        conversation_id: activeConvId,
        frame: frameDataUrl,
        is_screen: !!state.isScreenSharing
      }));
    } catch (e) {
      if (!nativeFallbackTried && !state.isScreenSharing) {
        nativeFallbackTried = true;
        startNativeCameraRelay();
      }
    }
  }, 115);
}

function handleIncomingRelayAudio(data) {
  if (!data || !data.pcm) return;
  if (data.sender && state.currentUser && data.sender === state.currentUser.username) return;
  // Nếu đối phương đang gửi media qua Socket TCP Relay mà máy mình chưa bật Relay -> tự động bật đồng bộ ngay
  if (!state.callRelayActive && state.callConnected) {
    startSocketCallMediaRelay(!state.isCamOff);
  }
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!state.remoteAudioCtx || state.remoteAudioCtx.state === 'closed') {
      state.remoteAudioCtx = new AudioCtx();
      state.remoteAudioNextTime = 0;
    }
    const ctx = state.remoteAudioCtx;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});

    const bin = atob(data.pcm);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const pcm16 = new Int16Array(bytes.buffer);
    const sr = data.sr || 8000;

    const audioBuf = ctx.createBuffer(1, pcm16.length, sr);
    const channel = audioBuf.getChannelData(0);
    for (let i = 0; i < pcm16.length; i++) {
      channel[i] = pcm16[i] / 32768.0;
    }

    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(ctx.destination);

    const now = ctx.currentTime;
    if (state.remoteAudioNextTime < now) {
      state.remoteAudioNextTime = now + 0.04;
    }
    src.start(state.remoteAudioNextTime);
    state.remoteAudioNextTime += audioBuf.duration;
  } catch (e) {}
}

function handleIncomingRelayVideo(data) {
  if (!data || !data.frame) return;
  if (data.sender && state.currentUser && data.sender === state.currentUser.username) return;
  // Nếu đối phương đang gửi video qua Socket TCP Relay mà máy mình chưa bật Relay -> tự động bật đồng bộ ngay
  if (!state.callRelayActive && state.callConnected) {
    startSocketCallMediaRelay(!state.isCamOff);
  }
  // Chỉ bỏ qua khung cam trong 700ms ngay sau khi đối phương bấm tắt cam (để hấp thụ gói còn tồn trên đường truyền).
  // Nếu sau 700ms vẫn có khung mới gửi tới -> cam đối phương ĐANG BẬT -> tự mở hiển thị ngay!
  if (state.peerCamOff && !data.is_screen) {
    if (state.peerCamOffAt && (Date.now() - state.peerCamOffAt) < 700) {
      return;
    }
    state.peerCamOff = false;
  }
  const stage = document.getElementById('callVideoStage');
  const avatarStage = document.getElementById('callAvatarStage');
  const remoteVideo = document.getElementById('remoteVideo');
  if (!stage) return;

  let relayImg = document.getElementById('remoteRelayVideo');
  if (!relayImg) {
    relayImg = document.createElement('img');
    relayImg.id = 'remoteRelayVideo';
    relayImg.style.cssText = 'position:absolute; inset:0; width:100%; height:100%; object-fit:cover; z-index:11; background:#000;';
    stage.insertBefore(relayImg, stage.firstChild);
  }
  relayImg.style.zIndex = '11';
  relayImg.style.objectFit = data.is_screen ? 'contain' : 'cover';
  relayImg.src = data.frame;
  relayImg.style.display = 'block';
  if (remoteVideo) remoteVideo.style.display = 'none';
  if (avatarStage) avatarStage.style.display = 'none';
}

async function logCallRecord(callType, callStatus, duration, callerId) {
  const convId = getActiveCallConvId();
  if (!convId) return;
  const payload = {
    call_type: callType || 'voice',
    call_status: callStatus || 'completed',
    duration: duration || 0,
    caller_id: callerId || state.currentUser?.id
  };

  // 1. Send via WebSocket for instant 0ms broadcast to both clients
  if (state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
    state.chatSocket.send(JSON.stringify({
      type: 'call_log',
      conversation_id: convId,
      ...payload
    }));
  } else {
    // 2. Fallback to REST API
    try {
      await fetch(`/api/conversations/${convId}/log_call/`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': getCookie('csrftoken')
        },
        body: JSON.stringify(payload)
      });
      await loadConversations();
    } catch (e) {
      console.error("Lỗi log cuộc gọi:", e);
    }
  }
}

async function startWebRTCCall(callType) {
  if (!state.currentConversationId) {
    showToast("Vui lòng chọn một cuộc trò chuyện để bắt đầu cuộc gọi!");
    return;
  }
  if (!state.chatSocket || state.chatSocket.readyState !== WebSocket.OPEN) {
    showToast("Đang kết nối lại kênh thời gian thực... Vui lòng thử lại sau giây lát.");
    return;
  }

  state.currentCallType = callType;
  state.activeCallConvId = state.currentConversationId;
  const isVideo = callType === 'video';
  state.peerMicMuted = false;
  state.peerCamOff = false;
  state.isCamOff = !isVideo;
  state.isSwappedVideo = false;
  state.callConnected = false;
  state.callInitiatorId = state.currentUser?.id;

  const camBtnInit = document.getElementById('btnToggleCam');
  const camOnInit = document.getElementById('camIconOn');
  const camOffInit = document.getElementById('camIconOff');
  if (camBtnInit) camBtnInit.classList.toggle('off', state.isCamOff);
  if (camOnInit) camOnInit.style.display = state.isCamOff ? 'none' : 'block';
  if (camOffInit) camOffInit.style.display = state.isCamOff ? 'block' : 'none';

  const modal = document.getElementById('activeCallModal');
  const typeBadge = document.getElementById('callTypeBadge');
  const localPip = document.getElementById('localVideoPip');

  if (typeBadge) typeBadge.innerText = isVideo ? "Cuộc gọi video P2P" : "Cuộc gọi thoại P2P";
  if (localPip) localPip.style.display = isVideo ? 'block' : 'none';
  if (modal) modal.style.display = 'flex';

  const peerName = state.currentConversation?.title || "Đối phương";
  const peerAvatar = state.currentConversation?.avatar_url || makeInitialsAvatar(peerName);
  updateCallStageUI(peerName, peerAvatar, "Đang đổ chuông...", true);

  try {
    // Mở khóa AudioContext phát loa ngay trong thao tác bấm nút (user gesture) để Chrome/Edge Windows không chặn âm thanh đến
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        if (!state.remoteAudioCtx || state.remoteAudioCtx.state === 'closed') {
          state.remoteAudioCtx = new AudioCtx();
          state.remoteAudioNextTime = 0;
        }
        if (state.remoteAudioCtx.state === 'suspended') state.remoteAudioCtx.resume().catch(() => {});
      }
    } catch (ae) {}

    const stream = await acquireMediaStream(isVideo, state.currentUser);
    state.localStream = stream;
    const localVideo = document.getElementById('localVideo');
    if (localVideo) {
      // Chỉ gắn video track vào localVideo (KHÔNG gắn audio track) + muted=true để tuyệt đối không tự phát tiếng mic ra loa máy mình
      localVideo.muted = true;
      localVideo.volume = 0;
      const vTracks = stream.getVideoTracks();
      localVideo.srcObject = vTracks.length > 0 ? new MediaStream(vTracks) : null;
      localVideo.play().catch(() => {});
    }

    // Gửi yêu cầu gọi qua WebSocket tới peer kèm cờ hỗ trợ WebRTC
    state.chatSocket.send(JSON.stringify({
      type: 'webrtc_signal',
      action: 'call_request',
      conversation_id: state.activeCallConvId,
      call_type: callType,
      supports_webrtc: (typeof RTCPeerConnection !== 'undefined'),
      sender_id: state.currentUser?.id,
      sender_name: state.currentUser?.display_name || "Bạn bè VKU NetChat",
      sender_avatar: state.currentUser?.avatar_url || ""
    }));
    playIncomingRingtone();
  } catch (err) {
    console.error("Lỗi khởi tạo cuộc gọi:", err);
    showToast("Không thể truy cập Microphone hoặc Camera! Vui lòng kiểm tra thiết bị.");
    endWebRTCCall(false);
  }
}

function handleIncomingCallSignal(signal) {
  state.pendingIncomingSignal = signal;
  state.activeCallConvId = signal.conversation_id || state.currentConversationId;
  const modal = document.getElementById('incomingCallModal');
  const callerName = document.getElementById('incomingCallerName');
  const callerAvatar = document.getElementById('incomingCallerAvatar');
  const callSub = document.getElementById('incomingCallSub');

  if (callerName) callerName.innerText = signal.sender_name || "Bạn bè VKU NetChat";
  if (callerAvatar && signal.sender_avatar) callerAvatar.src = signal.sender_avatar;
  if (callSub) callSub.innerText = signal.call_type === 'video' ? "Cuộc gọi video đến..." : "Cuộc gọi thoại đến...";

  if (modal) modal.style.display = 'flex';
  playIncomingRingtone();
}

async function acceptIncomingCall() {
  stopIncomingRingtone();
  const modal = document.getElementById('incomingCallModal');
  if (modal) modal.style.display = 'none';

  const signal = state.pendingIncomingSignal;
  if (!signal) return;

  const isVideo = signal.call_type === 'video';
  state.currentCallType = signal.call_type;
  state.activeCallConvId = signal.conversation_id || state.currentConversationId;
  state.peerMicMuted = false;
  state.peerCamOff = false;
  state.isCamOff = !isVideo;
  state.isSwappedVideo = false;
  state.callConnected = true;
  state.callInitiatorId = signal.sender_id;

  const camBtnAcc = document.getElementById('btnToggleCam');
  const camOnAcc = document.getElementById('camIconOn');
  const camOffAcc = document.getElementById('camIconOff');
  if (camBtnAcc) camBtnAcc.classList.toggle('off', state.isCamOff);
  if (camOnAcc) camOnAcc.style.display = state.isCamOff ? 'none' : 'block';
  if (camOffAcc) camOffAcc.style.display = state.isCamOff ? 'block' : 'none';

  const callModal = document.getElementById('activeCallModal');
  const typeBadge = document.getElementById('callTypeBadge');
  const localPip = document.getElementById('localVideoPip');

  if (typeBadge) typeBadge.innerText = isVideo ? "Cuộc gọi video" : "Cuộc gọi thoại";
  if (localPip) localPip.style.display = isVideo ? 'block' : 'none';
  if (callModal) callModal.style.display = 'flex';

  const callerName = signal.sender_name || "Đối phương";
  const callerAvatar = signal.sender_avatar || makeInitialsAvatar(callerName);
  updateCallStageUI(callerName, callerAvatar, "Đang kết nối...", false);

  try {
    // Mở khóa AudioContext phát loa ngay trong thao tác bấm nút (user gesture) để Chrome/Edge Windows không chặn âm thanh đến
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        if (!state.remoteAudioCtx || state.remoteAudioCtx.state === 'closed') {
          state.remoteAudioCtx = new AudioCtx();
          state.remoteAudioNextTime = 0;
        }
        if (state.remoteAudioCtx.state === 'suspended') state.remoteAudioCtx.resume().catch(() => {});
      }
    } catch (ae) {}

    const stream = await acquireMediaStream(isVideo, state.currentUser);
    state.localStream = stream;
    const localVideo = document.getElementById('localVideo');
    if (localVideo) {
      // Chỉ gắn video track vào localVideo (KHÔNG gắn audio track) + muted=true để tuyệt đối không tự phát tiếng mic ra loa máy mình
      localVideo.muted = true;
      localVideo.volume = 0;
      const vTracks = stream.getVideoTracks();
      localVideo.srcObject = vTracks.length > 0 ? new MediaStream(vTracks) : null;
      localVideo.play().catch(() => {});
    }

    const myHasWebRTC = (typeof RTCPeerConnection !== 'undefined');
    const peerHasWebRTC = (signal.supports_webrtc !== false);
    const useWebRTC = myHasWebRTC && peerHasWebRTC;

    // Gửi tín hiệu chấp nhận cuộc gọi về ĐÚNG hội thoại của cuộc gọi
    const activeConvId = getActiveCallConvId();
    state.chatSocket.send(JSON.stringify({
      type: 'webrtc_signal',
      action: 'call_accept',
      conversation_id: activeConvId,
      supports_webrtc: useWebRTC
    }));

    if (!useWebRTC) {
      // Linux PyWebView WebKit2GTK không có RTCPeerConnection -> bật truyền thoại/video real-time qua Socket TCP
      startSocketCallMediaRelay(isVideo);
    }

    startCallTimer();
  } catch (err) {
    console.error("Lỗi thiết bị media khi nhận cuộc gọi:", err);
    showToast("Không thể khởi động thiết bị Microphone / Camera!");
    declineIncomingCall();
  }
}

function declineIncomingCall() {
  stopIncomingRingtone();
  const modal = document.getElementById('incomingCallModal');
  if (modal) modal.style.display = 'none';

  const signal = state.pendingIncomingSignal;
  const callType = signal?.call_type || state.currentCallType || 'voice';
  const callerId = signal?.sender_id || state.callInitiatorId;
  const activeConvId = getActiveCallConvId();

  if (state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
    state.chatSocket.send(JSON.stringify({
      type: 'webrtc_signal',
      action: 'call_reject',
      conversation_id: activeConvId
    }));
  }

  // Lưu lịch sử cuộc gọi bị từ chối
  logCallRecord(callType, 'rejected', 0, callerId);

  state.pendingIncomingSignal = null;
  state.activeCallConvId = null;
}

function createPeerConnection() {
  if (typeof RTCPeerConnection === 'undefined') return null;
  if (state.peerConnection) return state.peerConnection;

  const pc = new RTCPeerConnection(state.rtcConfig);
  state.peerConnection = pc;

  if (state.localStream) {
    state.localStream.getTracks().forEach(track => {
      pc.addTrack(track, state.localStream);
    });
  }

  // Đảm bảo luôn có sẵn Transceiver hai chiều cho Audio và Video
  try {
    const transceivers = pc.getTransceivers();
    const hasAudio = transceivers.some(t => t.receiver?.track?.kind === 'audio');
    const hasVideo = transceivers.some(t => t.receiver?.track?.kind === 'video');
    if (!hasAudio) pc.addTransceiver('audio', { direction: 'sendrecv' });
    if (!hasVideo) pc.addTransceiver('video', { direction: 'sendrecv' });
  } catch (te) {
    console.warn("[WebRTC] addTransceiver:", te);
  }

  pc.ontrack = (event) => {
    console.log("[WebRTC] Đã nhận remote stream track:", event.track.kind);
    const remoteVideo = document.getElementById('remoteVideo');
    const avatarStage = document.getElementById('callAvatarStage');

    if (remoteVideo) {
      if (event.streams && event.streams[0]) {
        remoteVideo.srcObject = event.streams[0];
      } else {
        if (!remoteVideo.srcObject) remoteVideo.srcObject = new MediaStream();
        remoteVideo.srcObject.addTrack(event.track);
      }

      remoteVideo.onplay = () => {
        if (avatarStage) avatarStage.style.display = 'none';
        remoteVideo.style.display = 'block';
      };

      remoteVideo.play().catch(e => console.warn("[WebRTC] Autoplay remoteVideo:", e));

      if (event.track.kind === 'video') {
        state.peerCamOff = false;
        remoteVideo.style.display = 'block';
        if (avatarStage) avatarStage.style.display = 'none';
      }
    }
  };

  pc.onicecandidate = (event) => {
    if (event.candidate && state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
      const activeConvId = getActiveCallConvId();
      state.chatSocket.send(JSON.stringify({
        type: 'webrtc_signal',
        action: 'ice_candidate',
        conversation_id: activeConvId,
        candidate: event.candidate
      }));
    }
  };

  pc.onconnectionstatechange = () => {
    console.log("[WebRTC] Trạng thái kết nối:", pc.connectionState);
    const liveDot = document.getElementById('callLiveDot');
    const stageStatus = document.getElementById('callStageStatusText');

    if (pc.connectionState === 'connected') {
      stopIncomingRingtone();
      if (liveDot) liveDot.style.display = 'inline-block';
      if (stageStatus) stageStatus.innerText = "Đang đàm thoại WebRTC P2P";
    } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
      endWebRTCCall(false);
    }
  };

  return pc;
}

async function addIceCandidateSafely(candidate) {
  if (!state.peerConnection) return;
  if (state.peerConnection.remoteDescription && state.peerConnection.remoteDescription.type) {
    try {
      await state.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
    } catch (e) {
      console.warn("[WebRTC] Lỗi addIceCandidate:", e);
    }
  } else {
    state.iceCandidatesQueue.push(candidate);
  }
}

async function flushIceCandidatesQueue() {
  if (!state.peerConnection || !state.peerConnection.remoteDescription) return;
  while (state.iceCandidatesQueue.length > 0) {
    const cand = state.iceCandidatesQueue.shift();
    try {
      await state.peerConnection.addIceCandidate(new RTCIceCandidate(cand));
    } catch (e) {
      console.warn("[WebRTC] Lỗi flush candidate:", e);
    }
  }
}

async function handleWebRTCSignalMessage(data) {
  const action = data.action;

  if (action === 'media_audio') {
    handleIncomingRelayAudio(data);
    return;
  } else if (action === 'media_video') {
    handleIncomingRelayVideo(data);
    return;
  }

  if (action === 'call_request') {
    handleIncomingCallSignal(data);
  } else if (action === 'call_accept') {
    state.callConnected = true;
    if (data.conversation_id) state.activeCallConvId = data.conversation_id;
    stopIncomingRingtone();
    const stageStatus = document.getElementById('callStageStatusText');
    const activeConvId = getActiveCallConvId();
    const useWebRTC = (typeof RTCPeerConnection !== 'undefined') && (data.supports_webrtc !== false);

    if (useWebRTC) {
      if (stageStatus) stageStatus.innerText = "Đối phương đã nhận lời, đang thiết lập kênh P2P...";
      const pc = createPeerConnection();
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      state.chatSocket.send(JSON.stringify({
        type: 'webrtc_signal',
        action: 'offer',
        conversation_id: activeConvId,
        sdp: pc.localDescription
      }));
    } else {
      startSocketCallMediaRelay(state.currentCallType === 'video');
    }
    startCallTimer();
  } else if (action === 'call_reject') {
    stopIncomingRingtone();
    showToast("Đối phương đã từ chối cuộc gọi.");
    endWebRTCCall(false);
  } else if (action === 'offer') {
    if (typeof RTCPeerConnection === 'undefined') {
      startSocketCallMediaRelay(state.currentCallType === 'video');
      return;
    }
    const activeConvId = data.conversation_id || getActiveCallConvId();
    state.activeCallConvId = activeConvId;
    const pc = createPeerConnection();
    await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
    await flushIceCandidatesQueue();

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    state.chatSocket.send(JSON.stringify({
      type: 'webrtc_signal',
      action: 'answer',
      conversation_id: activeConvId,
      sdp: pc.localDescription
    }));
  } else if (action === 'answer') {
    if (state.peerConnection) {
      await state.peerConnection.setRemoteDescription(new RTCSessionDescription(data.sdp));
      await flushIceCandidatesQueue();
    }
  } else if (action === 'ice_candidate') {
    if (data.candidate) {
      await addIceCandidateSafely(data.candidate);
    }
  } else if (action === 'peer_mic_toggle') {
    state.peerMicMuted = data.is_muted;
    const badge = document.getElementById('callPeerMicBadge');
    if (badge) badge.style.display = state.peerMicMuted ? 'flex' : 'none';
    showToast(`Đối phương đã ${state.peerMicMuted ? 'tắt' : 'bật'} mic.`);
  } else if (action === 'peer_cam_toggle') {
    state.peerCamOff = !!data.is_cam_off;
    state.peerCamOffAt = state.peerCamOff ? Date.now() : 0;
    const remoteVideo = document.getElementById('remoteVideo');
    const relayImg = document.getElementById('remoteRelayVideo');
    const avatarStage = document.getElementById('callAvatarStage');
    const stageStatus = document.getElementById('callStageStatusText');

    if (state.peerCamOff) {
      if (remoteVideo) remoteVideo.style.display = 'none';
      if (relayImg) relayImg.style.display = 'none';
      if (avatarStage) avatarStage.style.display = 'flex';
      if (stageStatus) stageStatus.innerText = "Đối phương đã tắt camera";
    } else {
      if (relayImg) {
        relayImg.style.display = 'block';
        if (remoteVideo) remoteVideo.style.display = 'none';
      } else if (remoteVideo && !state.callRelayActive && typeof RTCPeerConnection !== 'undefined') {
        remoteVideo.style.display = 'block';
      }
      if (avatarStage) avatarStage.style.display = 'none';
    }
    showToast(`Đối phương đã ${state.peerCamOff ? 'tắt' : 'bật'} camera.`);
  } else if (action === 'screen_share_start') {
    const remoteVideo = document.getElementById('remoteVideo');
    const relayImg = document.getElementById('remoteRelayVideo');
    const avatarStage = document.getElementById('callAvatarStage');
    if (state.isSwappedVideo) {
      toggleSwapVideo();
    }
    state.peerCamOff = false;
    if (relayImg && state.callRelayActive) {
      relayImg.style.objectFit = 'contain';
      relayImg.style.display = 'block';
    } else if (remoteVideo) {
      remoteVideo.classList.add('screen-share');
      remoteVideo.style.display = 'block';
      remoteVideo.play().catch(e => {});
    }
    if (avatarStage) avatarStage.style.display = 'none';

    showToast(`🖥️ ${data.sender_name || 'Đối phương'} đang chia sẻ toàn bộ màn hình.`);
    if (!document.getElementById('remoteScreenSharePill')) {
      const videoStage = document.getElementById('callVideoStage');
      if (videoStage) {
        const pill = document.createElement('div');
        pill.id = 'remoteScreenSharePill';
        pill.className = 'screen-share-indicator-pill';
        pill.innerHTML = `<span class="pulse-dot"></span> Đang xem màn hình của ${escapeHtml(data.sender_name || 'đối phương')}`;
        videoStage.appendChild(pill);
      }
    }
  } else if (action === 'screen_share_stop') {
    const remoteVideo = document.getElementById('remoteVideo');
    const relayImg = document.getElementById('remoteRelayVideo');
    const pill = document.getElementById('remoteScreenSharePill');
    if (pill) pill.remove();
    if (remoteVideo) remoteVideo.classList.remove('screen-share');
    if (relayImg) relayImg.style.objectFit = 'cover';
    showToast("Đối phương đã dừng chia sẻ màn hình.");
  } else if (action === 'call_end') {
    showToast("Cuộc gọi đã kết thúc.");
    endWebRTCCall(false);
  }
}

function startCallTimer() {
  state.callStartTime = Date.now();
  if (state.callTimerInterval) clearInterval(state.callTimerInterval);
  const liveDot = document.getElementById('callLiveDot');
  if (liveDot) liveDot.style.display = 'inline-block';

  state.callTimerInterval = setInterval(() => {
    const elapsed = Math.floor((Date.now() - state.callStartTime) / 1000);
    const mins = String(Math.floor(elapsed / 60)).padStart(2, '0');
    const secs = String(elapsed % 60).padStart(2, '0');
    const timerText = document.getElementById('callDurationText');
    if (timerText) timerText.innerText = `${mins}:${secs}`;
  }, 1000);
}

function toggleCallMic() {
  state.isMicMuted = !state.isMicMuted;
  if (state.callAudioCtx && state.callAudioCtx.state === 'suspended') {
    state.callAudioCtx.resume().catch(() => {});
  }
  if (state.remoteAudioCtx && state.remoteAudioCtx.state === 'suspended') {
    state.remoteAudioCtx.resume().catch(() => {});
  }

  // 1. Mute/unmute all local audio tracks
  if (state.localStream) {
    state.localStream.getAudioTracks().forEach(track => {
      track.enabled = !state.isMicMuted;
    });
  }

  // 2. Mute/unmute all RTCRtpSender tracks
  if (state.peerConnection) {
    state.peerConnection.getSenders().forEach(sender => {
      if (sender.track && sender.track.kind === 'audio') {
        sender.track.enabled = !state.isMicMuted;
      }
    });
  }

  // 3. Update Mic Button UI
  const btn = document.getElementById('btnToggleMic');
  const iconOn = document.getElementById('micIconOn');
  const iconOff = document.getElementById('micIconOff');
  const pipBadge = document.getElementById('pipMicBadge');

  if (btn) btn.classList.toggle('off', state.isMicMuted);
  if (iconOn) iconOn.style.display = state.isMicMuted ? 'none' : 'block';
  if (iconOff) iconOff.style.display = state.isMicMuted ? 'block' : 'none';
  if (pipBadge) pipBadge.style.display = state.isMicMuted ? 'inline' : 'none';

  // 4. Notify peer through WebSocket signaling
  if (state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
    const activeConvId = getActiveCallConvId();
    state.chatSocket.send(JSON.stringify({
      type: 'webrtc_signal',
      action: 'peer_mic_toggle',
      conversation_id: activeConvId,
      is_muted: state.isMicMuted
    }));
  }

  if (state.isMicMuted) {
    showToast("Đã tắt mic của bạn. (Lưu ý: Nếu đang thử 2 tab trên cùng 1 máy tính, hãy tắt mic cả 2 tab để tránh micro tab kia thu tiếng)");
  } else {
    showToast("Đã bật mic của bạn.");
  }
}

async function toggleCallCam() {
  state.isCamOff = !state.isCamOff;

  // 1. Nếu mở lại camera mà localStream chưa có video track vật lý (hoặc đã bị giải phóng):
  if (!state.isCamOff) {
    let videoTrack = state.localStream ? state.localStream.getVideoTracks().find(t => t.readyState !== 'ended') : null;

    if (!videoTrack) {
      try {
        const camStream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 } }
        });
        videoTrack = camStream.getVideoTracks()[0];
        if (state.localStream) {
          state.localStream.addTrack(videoTrack);
        } else {
          state.localStream = camStream;
        }
      } catch (e) {
        console.warn("Không thể kích hoạt webcam thực tế, kích hoạt camera mô phỏng:", e);
        const virtualStream = createVirtualVideoStream(state.currentUser?.avatar_url, state.currentUser?.display_name);
        videoTrack = virtualStream.getVideoTracks()[0];
        if (state.localStream) {
          state.localStream.addTrack(videoTrack);
        } else {
          state.localStream = virtualStream;
        }
      }
    }

    if (videoTrack) {
      videoTrack.enabled = true;
      if (state.peerConnection) {
        const transceivers = state.peerConnection.getTransceivers ? state.peerConnection.getTransceivers() : [];
        const videoTransceiver = transceivers.find(t => t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video');
        const videoSender = videoTransceiver ? videoTransceiver.sender : state.peerConnection.getSenders().find(s => s.track && s.track.kind === 'video');

        if (videoSender) {
          try {
            await videoSender.replaceTrack(videoTrack);
          } catch (rte) {
            console.warn("replaceTrack error:", rte);
          }
        } else {
          state.peerConnection.addTrack(videoTrack, state.localStream);
        }
      }
    }

    const localPipOn = document.getElementById('localVideoPip');
    const localVideo = document.getElementById('localVideo');
    if (localPipOn) localPipOn.style.display = 'block';
    if (localVideo) {
      localVideo.muted = true;
      localVideo.volume = 0;
      localVideo.style.display = 'block';
      const vTracks = state.localStream ? state.localStream.getVideoTracks() : [];
      localVideo.srcObject = vTracks.length > 0 ? new MediaStream(vTracks) : null;
      localVideo.play().catch(() => {});
    }

    // Nếu đang gọi qua Socket TCP Relay (hoặc bắt đầu từ cuộc gọi thoại) -> đảm bảo bật vòng lặp gửi khung video ngay
    const pcConnectedCam = state.peerConnection &&
      (state.peerConnection.iceConnectionState === 'connected' || state.peerConnection.iceConnectionState === 'completed');
    if (state.callRelayActive || !pcConnectedCam) {
      if (!state.callRelayActive) {
        startSocketCallMediaRelay(true);
      } else {
        startSocketVideoRelayLoop();
      }
    }
  } else {
    // Tắt camera: dừng NativeCam (nếu đang chạy) & disable all video tracks
    stopNativeCameraRelay();
    if (state.localStream) {
      state.localStream.getVideoTracks().forEach(track => {
        track.enabled = false;
      });
    }
  }

  // 2. Mute/unmute all RTCRtpSender video tracks
  if (state.peerConnection) {
    state.peerConnection.getSenders().forEach(sender => {
      if (sender.track && sender.track.kind === 'video') {
        sender.track.enabled = !state.isCamOff;
      }
    });
  }

  // 3. Update Cam Button UI
  const btn = document.getElementById('btnToggleCam');
  const iconOn = document.getElementById('camIconOn');
  const iconOff = document.getElementById('camIconOff');
  const localPip = document.getElementById('localVideoPip');

  if (btn) btn.classList.toggle('off', state.isCamOff);
  if (iconOn) iconOn.style.display = state.isCamOff ? 'none' : 'block';
  if (iconOff) iconOff.style.display = state.isCamOff ? 'block' : 'none';
  if (localPip) localPip.style.opacity = state.isCamOff ? '0.4' : '1';

  // 4. Notify peer through WebSocket signaling
  if (state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
    const activeConvId = getActiveCallConvId();
    state.chatSocket.send(JSON.stringify({
      type: 'webrtc_signal',
      action: 'peer_cam_toggle',
      conversation_id: activeConvId,
      is_cam_off: state.isCamOff
    }));
  }

  showToast(state.isCamOff ? "Đã tắt camera của bạn." : "Đã bật camera của bạn.");
}

function toggleSwapVideo() {
  const remoteVideo = document.getElementById('remoteVideo');
  const localVideo = document.getElementById('localVideo');
  const avatarStage = document.getElementById('callAvatarStage');
  const labelText = document.getElementById('pipLabelText');
  if (!remoteVideo || !localVideo) return;

  state.isSwappedVideo = !state.isSwappedVideo;
  const temp = remoteVideo.srcObject;
  remoteVideo.srcObject = localVideo.srcObject;
  localVideo.srcObject = temp;

  remoteVideo.play().catch(e => {});
  localVideo.play().catch(e => {});

  if (state.isSwappedVideo) {
    if (labelText) labelText.innerText = state.currentConversation?.title || "Đối phương";
    if (avatarStage) avatarStage.style.display = 'none';
    remoteVideo.style.display = 'block';
  } else {
    if (labelText) labelText.innerText = "Bạn";
    if (state.peerCamOff) {
      remoteVideo.style.display = 'none';
      if (avatarStage) avatarStage.style.display = 'flex';
    } else {
      remoteVideo.style.display = 'block';
      if (avatarStage) avatarStage.style.display = 'none';
    }
  }
}

function toggleFullscreenCall() {
  const card = document.getElementById('callWindowCard');
  if (!card) return;
  card.classList.toggle('fullscreen');
}

function endWebRTCCall(sendSignal = true) {
  stopIncomingRingtone();
  stopSocketCallMediaRelay();
  clearInterval(state.callTimerInterval);
  state.callTimerInterval = null;

  if (state.virtualAnimFrame) {
    cancelAnimationFrame(state.virtualAnimFrame);
    state.virtualAnimFrame = null;
  }

  // Tính thời gian đàm thoại và lưu lịch sử cuộc gọi
  let duration = 0;
  if (state.callStartTime && state.callConnected) {
    duration = Math.max(1, Math.floor((Date.now() - state.callStartTime) / 1000));
  }
  const callStatus = state.callConnected ? 'completed' : 'missed';

  if (sendSignal) {
    const activeConvId = getActiveCallConvId();
    if (state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
      state.chatSocket.send(JSON.stringify({
        type: 'webrtc_signal',
        action: 'call_end',
        conversation_id: activeConvId
      }));
    }
    // Ghi nhận lịch sử cuộc gọi vào hội thoại
    logCallRecord(
      state.currentCallType || 'voice',
      callStatus,
      duration,
      state.callInitiatorId || state.currentUser?.id
    );
  }

  state.callStartTime = null;
  state.callConnected = false;
  state.activeCallConvId = null;
  state.pendingIncomingSignal = null;

  if (state.peerConnection) {
    state.peerConnection.close();
    state.peerConnection = null;
  }

  if (state.nativeScreenInterval) {
    clearInterval(state.nativeScreenInterval);
    state.nativeScreenInterval = null;
    fetch('/api/screen/stop/', { method: 'POST' }).catch(() => {});
  }
  stopNativeCameraRelay();
  const localScreenPreview = document.getElementById('localScreenPreviewImg');
  if (localScreenPreview) localScreenPreview.remove();
  if (state.screenStream) {
    state.screenStream.getTracks().forEach(t => t.stop());
    state.screenStream = null;
  }
  state.isScreenSharing = false;
  document.getElementById('btnToggleScreenShare')?.classList.remove('screen-share-active');
  document.getElementById('screenShareIndicatorPill')?.remove();
  document.getElementById('remoteScreenSharePill')?.remove();

  if (state.localStream) {
    state.localStream.getTracks().forEach(t => t.stop());
    state.localStream = null;
  }

  const remoteVideo = document.getElementById('remoteVideo');
  if (remoteVideo) remoteVideo.srcObject = null;
  const localVideo = document.getElementById('localVideo');
  if (localVideo) localVideo.srcObject = null;

  const modal = document.getElementById('activeCallModal');
  if (modal) modal.style.display = 'none';

  // Reset controls state
  state.isMicMuted = false;
  state.isCamOff = false;
  state.peerMicMuted = false;
  state.peerCamOff = false;
  state.isVirtualCam = false;
  state.isSwappedVideo = false;
  state.iceCandidatesQueue = [];

  const btnMic = document.getElementById('btnToggleMic');
  if (btnMic) btnMic.classList.remove('off');
  const micOn = document.getElementById('micIconOn');
  const micOff = document.getElementById('micIconOff');
  if (micOn) micOn.style.display = 'block';
  if (micOff) micOff.style.display = 'none';

  const btnCam = document.getElementById('btnToggleCam');
  if (btnCam) btnCam.classList.remove('off');
  const camOn = document.getElementById('camIconOn');
  const camOff = document.getElementById('camIconOff');
  if (camOn) camOn.style.display = 'block';
  if (camOff) camOff.style.display = 'none';

  const pipBadge = document.getElementById('pipMicBadge');
  if (pipBadge) pipBadge.style.display = 'none';
  const peerMicBadge = document.getElementById('callPeerMicBadge');
  if (peerMicBadge) peerMicBadge.style.display = 'none';

  if (state.screenStream) {
    state.screenStream.getTracks().forEach(t => t.stop());
    state.screenStream = null;
  }
  state.isScreenSharing = false;
  const btnScreen = document.getElementById('btnToggleScreenShare');
  if (btnScreen) btnScreen.classList.remove('screen-share-active');
  const screenPill = document.getElementById('screenShareIndicatorPill');
  if (screenPill) screenPill.remove();

  const card = document.getElementById('callWindowCard');
  if (card) card.classList.remove('fullscreen');
}

// ==============================================================================
// 11.4 WEBRTC SCREEN SHARING, GROUP MANAGEMENT & NETWORK INSPECTOR FUNCTIONS
// ==============================================================================

// 1. WebRTC & Socket TCP Relay Screen Sharing (2.1)
async function toggleScreenShare() {
  if (!state.peerConnection && !state.callRelayActive && !state.callConnected) {
    showToast("Cuộc gọi chưa được kết nối!");
    return;
  }

  const btn = document.getElementById('btnToggleScreenShare');
  const videoStage = document.getElementById('callVideoStage');
  const localVideo = document.getElementById('localVideo');
  const localPip = document.getElementById('localVideoPip');

  if (state.isScreenSharing) {
    // Stop sharing (cả WebRTC / getDisplayMedia lẫn Native Python Screen Capture)
    if (state.nativeScreenInterval) {
      clearInterval(state.nativeScreenInterval);
      state.nativeScreenInterval = null;
      fetch('/api/screen/stop/', { method: 'POST' }).catch(() => {});
    }
    const localPreviewImg = document.getElementById('localScreenPreviewImg');
    if (localPreviewImg) localPreviewImg.remove();
    if (localVideo) localVideo.style.display = 'block';

    if (state.screenStream) {
      state.screenStream.getTracks().forEach(t => t.stop());
      state.screenStream = null;
    }
    state.isScreenSharing = false;
    if (btn) btn.classList.remove('screen-share-active');
    const existingPill = document.getElementById('screenShareIndicatorPill');
    if (existingPill) existingPill.remove();

    // Revert video track to camera track (WebRTC & Socket Relay)
    if (state.localStream) {
      if (state.peerConnection) {
        const camTrack = state.localStream.getVideoTracks()[0];
        const videoSender = state.peerConnection.getSenders().find(s => s.track && s.track.kind === 'video');
        if (videoSender && camTrack) {
          await videoSender.replaceTrack(camTrack);
        }
      }
      if (localVideo) {
        localVideo.muted = true;
        localVideo.volume = 0;
        const vTracks = state.localStream.getVideoTracks();
        localVideo.srcObject = vTracks.length > 0 ? new MediaStream(vTracks) : null;
        localVideo.play().catch(() => {});
      }
    }

    if (state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
      const activeConvId = getActiveCallConvId();
      state.chatSocket.send(JSON.stringify({
        type: 'webrtc_signal',
        action: 'screen_share_stop',
        conversation_id: activeConvId
      }));
    }
    showToast("Đã dừng chia sẻ màn hình.");
  } else {
    // Start screen sharing:
    // Trong ứng dụng Desktop PyWebView (Windows dùng PIL.ImageGrab, Ubuntu Wayland dùng XDG Portal + PipeWire),
    // ưu tiên gọi Native Python Screen Capture (/api/screen/start/) để tránh lỗi màn hình đen của WebView2 / WebKit2GTK.
    // Trên trình duyệt thường (Chrome/Edge), dùng getDisplayMedia.
    let startedWithBrowser = false;
    const preferNativeDesktop = (typeof window.pywebview !== 'undefined') || (typeof RTCPeerConnection === 'undefined');
    if (!preferNativeDesktop && navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) {
      try {
        const screenStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: false
        });
        state.screenStream = screenStream;
        const screenTrack = screenStream.getVideoTracks()[0];

        screenTrack.onended = () => {
          if (state.isScreenSharing) {
            toggleScreenShare();
          }
        };

        if (state.peerConnection) {
          const videoSender = state.peerConnection.getSenders().find(s => s.track && s.track.kind === 'video');
          if (videoSender) {
            await videoSender.replaceTrack(screenTrack);
          } else {
            state.peerConnection.addTrack(screenTrack, screenStream);
          }
        }

        if (localPip) localPip.style.display = 'block';
        if (localVideo) {
          localVideo.muted = true;
          localVideo.volume = 0;
          localVideo.style.display = 'block';
          localVideo.srcObject = screenStream;
          localVideo.play().catch(() => {});
        }
        startedWithBrowser = true;
      } catch (err) {
        console.warn("getDisplayMedia không khả dụng, chuyển sang chia sẻ màn hình Native Python:", err);
      }
    }

    // Fallback: Native Python Screen Capture (PIL trên Windows/X11, XDG Portal + PipeWire trên Ubuntu Wayland)
    if (!startedWithBrowser) {
      try {
        showToast("🖥️ Đang mở bộ chọn chia sẻ màn hình hệ thống...");
        const startRes = await fetch('/api/screen/start/', { method: 'POST' });
        const startData = await startRes.json();
        if (!startRes.ok) {
          showToast(startData.error || "Không thể khởi động chia sẻ màn hình!");
          return;
        }

        if (localPip) localPip.style.display = 'block';
        if (localVideo) localVideo.style.display = 'none';
        let localPreviewImg = document.getElementById('localScreenPreviewImg');
        if (!localPreviewImg && localPip) {
          localPreviewImg = document.createElement('img');
          localPreviewImg.id = 'localScreenPreviewImg';
          localPreviewImg.style.cssText = 'width:100%; height:100%; object-fit:contain; background:#000; display:block;';
          localPip.insertBefore(localPreviewImg, localPip.firstChild);
        }

        let fetchingFrame = false;
        state.nativeScreenInterval = setInterval(async () => {
          if (!state.isScreenSharing || fetchingFrame) return;
          fetchingFrame = true;
          try {
            const fRes = await fetch('/api/screen/frame/');
            const fData = await fRes.json();
            if (fData && fData.frame) {
              const pImg = document.getElementById('localScreenPreviewImg');
              if (pImg) pImg.src = fData.frame;
              if (state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
                const activeConvId = getActiveCallConvId();
                if (activeConvId) {
                  state.chatSocket.send(JSON.stringify({
                    type: 'webrtc_signal',
                    action: 'media_video',
                    conversation_id: activeConvId,
                    frame: fData.frame,
                    is_screen: true
                  }));
                }
              }
            }
          } catch (fe) {
          } finally {
            fetchingFrame = false;
          }
        }, 150);
      } catch (nativeErr) {
        showToast("Không thể chia sẻ màn hình: " + (nativeErr.message || nativeErr));
        return;
      }
    }

    state.isScreenSharing = true;
    if (btn) btn.classList.add('screen-share-active');

    // Nếu đang dùng getDisplayMedia mà không có kết nối WebRTC trực tiếp (hoặc đang chạy Socket Relay) -> bật vòng lặp gửi khung từ localVideo
    const pcConnected = state.peerConnection &&
      (state.peerConnection.iceConnectionState === 'connected' || state.peerConnection.iceConnectionState === 'completed');
    if (startedWithBrowser && (state.callRelayActive || !pcConnected)) {
      if (!state.callRelayActive) {
        startSocketCallMediaRelay(true);
      } else {
        startSocketVideoRelayLoop();
      }
    }

    if (state.chatSocket && state.chatSocket.readyState === WebSocket.OPEN) {
      const activeConvId = getActiveCallConvId();
      state.chatSocket.send(JSON.stringify({
        type: 'webrtc_signal',
        action: 'screen_share_start',
        conversation_id: activeConvId,
        sender_name: state.currentUser?.display_name || 'Đối phương'
      }));
    }

    if (videoStage && !document.getElementById('screenShareIndicatorPill')) {
      const pill = document.createElement('div');
      pill.id = 'screenShareIndicatorPill';
      pill.className = 'screen-share-indicator-pill';
      pill.innerHTML = '<span class="pulse-dot"></span> Đang chia sẻ màn hình máy tính';
      videoStage.appendChild(pill);
    }

    showToast("🖥️ Đang chia sẻ màn hình của bạn!");
  }
}

// 2. Group Management Functions (2.3)
async function editGroupName() {
  if (!state.currentConversation || !state.currentConversation.is_group) return;
  const currentTitle = state.currentConversation.title || '';
  const newName = await showAppPrompt(
    "Nhập tên mới cho nhóm trò chuyện:",
    currentTitle,
    { title: "Đổi tên nhóm", placeholder: "Nhập tên nhóm mới...", confirmText: "Lưu tên nhóm" }
  );
  if (!newName || !newName.trim() || newName.trim() === currentTitle) return;

  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/update_group/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken')
      },
      body: JSON.stringify({ name: newName.trim() })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message || "Đã đổi tên nhóm thành công!");
      state.currentConversation.title = data.title || newName.trim();
      const titleElem = document.getElementById('currentChatTitle');
      if (titleElem) titleElem.innerText = state.currentConversation.title;
      const infoTitleElem = document.getElementById('infoPanelTitle');
      if (infoTitleElem) infoTitleElem.innerText = state.currentConversation.title;
      loadConversations();
    } else {
      showToast(data.error || "Không thể cập nhật tên nhóm!");
    }
  } catch (err) {
    showToast("Lỗi kết nối khi đổi tên nhóm!");
  }
}

async function handleGroupAvatarSelected(e) {
  const file = e.target.files?.[0];
  if (!file || !state.currentConversationId) return;

  const formData = new FormData();
  formData.append('avatar', file);

  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/update_group/`, {
      method: 'POST',
      headers: {
        'X-CSRFToken': getCookie('csrftoken')
      },
      body: formData
    });
    const data = await res.json();
    if (res.ok) {
      showToast("Đã đổi ảnh đại diện nhóm!");
      if (data.avatar_url) {
        state.currentConversation.avatar_url = data.avatar_url;
        const currentAvatar = document.getElementById('currentChatAvatar');
        if (currentAvatar) currentAvatar.src = data.avatar_url;
        const infoAvatar = document.getElementById('infoPanelAvatar');
        if (infoAvatar) infoAvatar.src = data.avatar_url;
      }
      loadConversations();
    } else {
      showToast(data.error || "Không thể cập nhật ảnh nhóm!");
    }
  } catch (err) {
    showToast("Lỗi tải lên ảnh nhóm!");
  } finally {
    e.target.value = '';
  }
}

async function removeMemberFromGroup(userId, memberName) {
  if (!state.currentConversationId) return;
  const ok = await showAppConfirm(
    `Bạn có chắc muốn xóa thành viên "${memberName}" khỏi nhóm?`,
    { title: "Xóa thành viên", confirmText: "Xóa khỏi nhóm", danger: true }
  );
  if (!ok) return;

  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/remove_member/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken')
      },
      body: JSON.stringify({ user_id: userId })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message || `Đã xóa ${memberName} khỏi nhóm!`);
      selectConversation(state.currentConversationId);
    } else {
      showToast(data.error || "Không thể xóa thành viên!");
    }
  } catch (err) {
    showToast("Lỗi khi xóa thành viên!");
  }
}

async function transferGroupAdmin(userId, memberName) {
  if (!state.currentConversationId) return;
  const ok = await showAppConfirm(
    `Bạn có chắc muốn chuyển quyền Trưởng nhóm cho "${memberName}"?`,
    { title: "Chuyển quyền trưởng nhóm", confirmText: "Chuyển quyền" }
  );
  if (!ok) return;

  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/change_role/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCookie('csrftoken')
      },
      body: JSON.stringify({ user_id: userId, role: 'admin' })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message || "Đã chuyển quyền Trưởng nhóm!");
      selectConversation(state.currentConversationId);
    } else {
      showToast(data.error || "Không thể chuyển quyền trưởng nhóm!");
    }
  } catch (err) {
    showToast("Lỗi khi chuyển quyền trưởng nhóm!");
  }
}

async function leaveCurrentGroup() {
  if (!state.currentConversation || !state.currentConversationId) return;
  const ok = await showAppConfirm(
    `Bạn có chắc muốn rời khỏi nhóm "${state.currentConversation.title}"?`,
    { title: "Rời khỏi nhóm", confirmText: "Rời nhóm", danger: true }
  );
  if (!ok) return;

  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/leave/`, {
      method: 'POST',
      headers: { 'X-CSRFToken': getCookie('csrftoken') }
    });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message || "Đã rời khỏi nhóm!");
      state.currentConversationId = null;
      state.currentConversation = null;
      document.getElementById('chatInfoSidebar').style.display = 'none';
      await loadConversations();
      if (state.conversations && state.conversations.length > 0) {
        selectConversation(state.conversations[0].id);
      }
    } else {
      showToast(data.error || "Không thể rời nhóm!");
    }
  } catch (err) {
    showToast("Lỗi khi rời khỏi nhóm!");
  }
}

async function disbandCurrentGroup() {
  if (!state.currentConversation || !state.currentConversationId) return;
  const ok = await showAppConfirm(
    `CẢNH BÁO: Bạn có chắc muốn GIẢI TÁN nhóm "${state.currentConversation.title}"? Tất cả thành viên sẽ bị xóa khỏi nhóm và không thể hoàn tác.`,
    { title: "Giải tán nhóm", confirmText: "Giải tán nhóm", danger: true }
  );
  if (!ok) return;

  try {
    const res = await fetch(`/api/conversations/${state.currentConversationId}/disband/`, {
      method: 'POST',
      headers: { 'X-CSRFToken': getCookie('csrftoken') }
    });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message || "Nhóm đã được giải tán!");
      state.currentConversationId = null;
      state.currentConversation = null;
      document.getElementById('chatInfoSidebar').style.display = 'none';
      await loadConversations();
      if (state.conversations && state.conversations.length > 0) {
        selectConversation(state.conversations[0].id);
      }
    } else {
      showToast(data.error || "Không thể giải tán nhóm!");
    }
  } catch (err) {
    showToast("Lỗi khi giải tán nhóm!");
  }
}

// 3. My Cloud Drive View Metrics & Category Chips (2.4)
async function loadCloudStorageMetrics() {
  try {
    const res = await fetch('/api/cloud/');
    const data = await res.json();
    if (res.ok) {
      const metricText = document.getElementById('cloudStorageMetric');
      const progressFill = document.getElementById('cloudProgressFill');
      if (metricText) {
        metricText.innerText = `Đã dùng ${data.storage_used_mb || 0} MB / ${data.storage_limit_mb || 1024} MB (${data.storage_percent || 0}%)`;
      }
      if (progressFill) {
        progressFill.style.width = `${Math.min(100, data.storage_percent || 0)}%`;
      }
    }
  } catch (e) {
    console.warn("Could not load cloud storage metrics:", e);
  }
}

function initCloudCategoryChips() {
  const chips = document.querySelectorAll('.cloud-cat-chip');
  chips.forEach(chip => {
    chip.addEventListener('click', () => {
      chips.forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      state.cloudFilterCat = chip.getAttribute('data-cat') || 'all';
      renderTimeline();
    });
  });
}

// 4. Network & Socket Inspector (2.5 - LTM Monitoring)
function openNetworkInspectorModal() {
  updateNetworkInspectorUI();
  openModal('networkInspectorModal');
}

function updateNetworkInspectorUI() {
  const latencyElem = document.getElementById('netInspectorLatency');
  const statusElem = document.getElementById('netInspectorStatus');
  const packetsElem = document.getElementById('netInspectorPackets');
  const bytesElem = document.getElementById('netInspectorBytes');
  const iceElem = document.getElementById('netInspectorIceState');
  const tbody = document.getElementById('packetLogTableBody');

  if (latencyElem) {
    latencyElem.innerText = state.currentRtt !== null ? `${state.currentRtt} ms` : '-- ms';
    if (state.currentRtt !== null && state.currentRtt > 150) {
      latencyElem.className = 'net-card-val text-red';
    } else {
      latencyElem.className = 'net-card-val text-green';
    }
  }

  if (statusElem) {
    if (state.chatSocket) {
      const states = ['CONNECTING (0)', 'OPEN (1)', 'CLOSING (2)', 'CLOSED (3)'];
      statusElem.innerText = `WebSocket ${states[state.chatSocket.readyState] || 'UNKNOWN'}`;
    } else {
      statusElem.innerText = 'WebSocket Disconnected';
    }
  }

  if (packetsElem) {
    packetsElem.innerText = `${networkStats.packetsSent} / ${networkStats.packetsReceived}`;
  }

  if (bytesElem) {
    bytesElem.innerText = `${formatBytes(networkStats.bytesSent)} / ${formatBytes(networkStats.bytesReceived)}`;
  }

  if (iceElem) {
    const pcState = state.peerConnection ? state.peerConnection.iceConnectionState : 'idle';
    iceElem.innerText = pcState.charAt(0).toUpperCase() + pcState.slice(1);
    if (pcState === 'connected' || pcState === 'completed') {
      iceElem.className = 'net-card-val text-green';
    } else {
      iceElem.className = 'net-card-val text-blue';
    }
  }

  if (tbody) {
    if (networkStats.logs.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; color:#94a3b8; padding:18px;">Chưa có gói tin nào được ghi nhận. Bấm "Ping Test RTT" để phát gói tin.</td></tr>';
    } else {
      tbody.innerHTML = networkStats.logs.slice(0, 50).map(pkt => `
        <tr>
          <td>${pkt.time}</td>
          <td><span class="${pkt.dir === 'TX' ? 'pkt-dir-tx' : 'pkt-dir-rx'}">${pkt.dir} ${pkt.dir === 'TX' ? '↑' : '↓'}</span></td>
          <td><span class="pkt-event">${escapeHtml(pkt.event)}</span></td>
          <td>${formatBytes(pkt.size)}</td>
          <td><div class="pkt-payload-preview" title="${escapeHtml(pkt.payload)}">${escapeHtml(pkt.payload)}</div></td>
        </tr>
      `).join('');
    }
  }
}

function sendManualPing() {
  if (!state.chatSocket || state.chatSocket.readyState !== WebSocket.OPEN) {
    showToast("WebSocket chưa kết nối! Hãy chọn một hội thoại.");
    return;
  }
  state.chatSocket.send(JSON.stringify({
    type: 'ping',
    client_timestamp: Date.now()
  }));
  showToast("📡 Đã phát gói tin Ping tới WebSocket server!");
}

function clearNetworkLogs() {
  networkStats.logs = [];
  updateNetworkInspectorUI();
  showToast("Đã xóa nhật ký gói tin.");
}

// ==============================================================================
// 12. EVENT LISTENERS INITIALIZATION
// ==============================================================================

document.addEventListener('DOMContentLoaded', () => {
  function updateThemeIcons(isDark) {
    const sun = document.getElementById('railThemeIconSun');
    const moon = document.getElementById('railThemeIconMoon');
    if (sun && moon) {
      sun.style.display = isDark ? 'block' : 'none';
      moon.style.display = isDark ? 'none' : 'block';
    }
    const darkToggle = document.getElementById('toggleDarkMode');
    if (darkToggle) darkToggle.checked = isDark;
  }

  // Theme check
  const savedTheme = localStorage.getItem('zalo_dark_mode');
  if (savedTheme === 'true') {
    document.body.classList.add('dark-theme');
    state.darkMode = true;
    updateThemeIcons(true);
  } else {
    updateThemeIcons(false);
  }

  // 1-Click Dark Mode Toggle from Navigation Rail
  document.getElementById('railThemeToggleBtn')?.addEventListener('click', () => {
    state.darkMode = !state.darkMode;
    document.body.classList.toggle('dark-theme', state.darkMode);
    localStorage.setItem('zalo_dark_mode', state.darkMode ? 'true' : 'false');
    updateThemeIcons(state.darkMode);
  });

  // Dark mode toggle listener (Inside Settings Modal)
  const darkToggle = document.getElementById('toggleDarkMode');
  if (darkToggle) {
    darkToggle.onchange = (e) => {
      state.darkMode = e.target.checked;
      document.body.classList.toggle('dark-theme', state.darkMode);
      localStorage.setItem('zalo_dark_mode', state.darkMode ? 'true' : 'false');
      updateThemeIcons(state.darkMode);
    };
  }

  // Sound toggle listener
  const soundToggle = document.getElementById('toggleSound');
  if (soundToggle) {
    soundToggle.onchange = (e) => {
      state.soundEnabled = e.target.checked;
    };
  }

  // Check user session
  checkCurrentUser();

  // Rail Navigation Items
  document.getElementById('tabMessages')?.addEventListener('click', () => switchMainTab('messages'));
  document.getElementById('tabContacts')?.addEventListener('click', () => switchMainTab('contacts'));
  document.getElementById('tabTasks')?.addEventListener('click', () => switchMainTab('tasks'));
  document.getElementById('tabCloud')?.addEventListener('click', openCloudConversation);

  // Rail Avatar click -> opens Profile modal
  document.getElementById('railUserAvatarBtn')?.addEventListener('click', () => {
    updateUserUI();
    openModal('profileModal');
  });

  // Rail Auth click -> toggles User Account Popover
  document.getElementById('railAuthBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const popover = document.getElementById('userAccountPopover');
    if (popover) {
      popover.style.display = popover.style.display === 'none' ? 'block' : 'none';
    }
  });

  // Account Popover items
  document.getElementById('popoverBtnProfile')?.addEventListener('click', () => {
    document.getElementById('userAccountPopover').style.display = 'none';
    openModal('profileModal');
  });
  document.getElementById('popoverBtnSettings')?.addEventListener('click', () => {
    document.getElementById('userAccountPopover').style.display = 'none';
    openModal('settingsModal');
  });
  document.getElementById('popoverBtnLogout')?.addEventListener('click', () => {
    document.getElementById('userAccountPopover').style.display = 'none';
    handleLogout();
  });

  // Rail Settings click
  document.getElementById('railSettingsBtn')?.addEventListener('click', () => {
    openModal('settingsModal');
  });

  // Close Popovers when clicking outside
  document.addEventListener('click', (e) => {
    const popover = document.getElementById('userAccountPopover');
    if (popover && !popover.contains(e.target) && !document.getElementById('railAuthBtn')?.contains(e.target)) {
      popover.style.display = 'none';
    }

    const emojiPopover = document.getElementById('emojiPickerPopover');
    if (emojiPopover && !emojiPopover.contains(e.target) && !document.getElementById('btnEmojiTool')?.contains(e.target)) {
      emojiPopover.style.display = 'none';
    }

    const filterMenu = document.getElementById('filterDropdownMenu');
    if (filterMenu && !filterMenu.contains(e.target) && !document.getElementById('btnFilterDropdown')?.contains(e.target)) {
      filterMenu.style.display = 'none';
    }
  });

  // Filter Dropdown
  const btnFilter = document.getElementById('btnFilterDropdown');
  const filterMenu = document.getElementById('filterDropdownMenu');
  if (btnFilter && filterMenu) {
    btnFilter.addEventListener('click', (e) => {
      e.stopPropagation();
      filterMenu.style.display = filterMenu.style.display === 'none' ? 'block' : 'none';
    });

    document.querySelectorAll('.filter-menu-item').forEach(item => {
      item.addEventListener('click', () => {
        document.querySelectorAll('.filter-menu-item').forEach(i => i.classList.remove('active'));
        item.classList.add('active');
        state.activeFilter = item.dataset.filter;
        document.getElementById('filterLabelText').innerText = item.innerText;
        filterMenu.style.display = 'none';
        renderConversationsList();
      });
    });
  }

  // Priority vs Other Tabs
  document.getElementById('tabPriority')?.addEventListener('click', () => {
    document.getElementById('tabPriority').classList.add('active');
    document.getElementById('tabOther')?.classList.remove('active');
    state.activeSubTab = 'priority';
    renderConversationsList();
  });
  document.getElementById('tabOther')?.addEventListener('click', () => {
    document.getElementById('tabOther').classList.add('active');
    document.getElementById('tabPriority')?.classList.remove('active');
    state.activeSubTab = 'other';
    renderConversationsList();
  });

  // In-Chat Search
  document.getElementById('btnSearchMessages')?.addEventListener('click', () => {
    const searchBar = document.getElementById('inChatSearchBar');
    if (searchBar) {
      const willOpen = searchBar.style.display === 'none';
      searchBar.style.display = willOpen ? 'flex' : 'none';
      if (willOpen) {
        document.getElementById('inChatSearchInput')?.focus();
      } else {
        const inp = document.getElementById('inChatSearchInput');
        if (inp) inp.value = '';
        handleInChatSearch('');
      }
    }
  });

  document.getElementById('btnCloseSearch')?.addEventListener('click', () => {
    const searchBar = document.getElementById('inChatSearchBar');
    if (searchBar) searchBar.style.display = 'none';
    const inp = document.getElementById('inChatSearchInput');
    if (inp) inp.value = '';
    handleInChatSearch('');
  });

  document.getElementById('inChatSearchInput')?.addEventListener('input', (e) => {
    const val = e.target.value.trim();
    if (_inChatSearchTimer) clearTimeout(_inChatSearchTimer);
    if (!val) {
      handleInChatSearch('');
      return;
    }
    _inChatSearchTimer = setTimeout(() => handleInChatSearch(val), 120);
  });

  document.getElementById('inChatSearchInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      navigateInChatSearch(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape') {
      document.getElementById('btnCloseSearch')?.click();
    }
  });

  document.getElementById('btnSearchPrev')?.addEventListener('click', () => navigateInChatSearch(-1));
  document.getElementById('btnSearchNext')?.addEventListener('click', () => navigateInChatSearch(1));

  // Group Member Search Input inside Create Group Modal
  document.getElementById('groupMemberSearchInput')?.addEventListener('input', (e) => {
    handleGroupMemberSearchInput(e.target.value);
  });

  // Conversation Info Drawer Toggle
  document.getElementById('btnToggleInfo')?.addEventListener('click', () => {
    const sidebar = document.getElementById('chatInfoSidebar');
    if (sidebar) {
      sidebar.style.display = sidebar.style.display === 'none' ? 'flex' : 'none';
    }
  });

  document.getElementById('btnCloseInfoSidebar')?.addEventListener('click', () => {
    const sidebar = document.getElementById('chatInfoSidebar');
    if (sidebar) sidebar.style.display = 'none';
  });

  // Emoji Popover Toggle & Setup
  initEmojiPicker();
  document.getElementById('btnEmojiTool')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const popover = document.getElementById('emojiPickerPopover');
    if (popover) {
      popover.style.display = popover.style.display === 'none' ? 'block' : 'none';
    }
  });

  // New Chat & Friend Search Modal
  document.getElementById('btnNewChat')?.addEventListener('click', openNewChatModal);
  document.getElementById('newChatSearchInput')?.addEventListener('input', (e) => {
    loadUsersForNewChat(e.target.value.trim());
  });

  const phoneInput = document.getElementById('friendSearchPhoneInput');
  const btnSearchPhone = document.getElementById('btnSearchFriendByPhone');
  const btnClearPhone = document.getElementById('btnClearPhoneInput');

  if (phoneInput) {
    phoneInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        searchFriendByPhone();
      }
    });
    phoneInput.addEventListener('input', (e) => {
      if (btnClearPhone) {
        btnClearPhone.style.display = e.target.value.trim() ? 'block' : 'none';
      }
    });
  }

  if (btnClearPhone) {
    btnClearPhone.addEventListener('click', () => {
      if (phoneInput) {
        phoneInput.value = '';
        phoneInput.focus();
      }
      btnClearPhone.style.display = 'none';
      const resultArea = document.getElementById('friendSearchResultArea');
      if (resultArea) {
        resultArea.innerHTML = `
          <div class="phone-search-tip">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg>
            <span>Nhập số điện thoại để tìm kiếm bạn bè trên VKU NetChat</span>
          </div>
        `;
      }
    });
  }

  if (btnSearchPhone) {
    btnSearchPhone.addEventListener('click', () => searchFriendByPhone());
  }

  // Quick sample phone chips in modal
  document.querySelectorAll('.quick-phone-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const p = chip.dataset.phone;
      if (phoneInput) {
        phoneInput.value = p;
        if (btnClearPhone) btnClearPhone.style.display = 'block';
      }
      searchFriendByPhone(p);
    });
  });

  // Save Profile & Auth
  document.getElementById('btnSaveProfile')?.addEventListener('click', saveProfile);
  document.getElementById('btnSubmitAuth')?.addEventListener('click', handleAuthSubmit);

  // Avatar Preview
  document.getElementById('modalAvatarInput')?.addEventListener('change', (e) => {
    if (e.target.files.length > 0) {
      const reader = new FileReader();
      reader.onload = ev => {
        document.getElementById('profileModalAvatar').src = ev.target.result;
      };
      reader.readAsDataURL(e.target.files[0]);
    }
  });

  // Conversation Search input
  const convSearchInput = document.getElementById('conversationSearchInput');
  if (convSearchInput) {
    convSearchInput.addEventListener('input', (e) => {
      loadConversations(e.target.value.trim());
    });
    convSearchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const val = convSearchInput.value.trim();
        if (val) {
          openNewChatModalWithQuery(val);
        }
      }
    });
  }

  // Chat input Enter to send & Ctrl+V Paste Images
  const chatInput = document.getElementById('chatInputText');
  if (chatInput) {
    chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendTextMessage();
      }
    });

    // Paste image from Clipboard (Ctrl + V / Snipping Tool)
    chatInput.addEventListener('paste', (e) => {
      const clipboardData = e.clipboardData || window.clipboardData;
      if (!clipboardData) return;
      const items = clipboardData.items;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.startsWith('image/')) {
          const file = items[i].getAsFile();
          if (file) {
            e.preventDefault();
            handleSelectedImageForPreview(file);
            return;
          }
        }
      }
    });
  }

  // Drag & Drop Files and Images onto Chat Area
  const chatMainArea = document.getElementById('chatMainArea');
  const dragOverlay = document.getElementById('chatDragOverlay');
  let dragCounter = 0;

  if (chatMainArea) {
    chatMainArea.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragCounter++;
      if (dragOverlay) dragOverlay.style.display = 'flex';
    });

    chatMainArea.addEventListener('dragover', (e) => {
      e.preventDefault();
    });

    chatMainArea.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dragCounter--;
      if (dragCounter <= 0) {
        dragCounter = 0;
        if (dragOverlay) dragOverlay.style.display = 'none';
      }
    });

    chatMainArea.addEventListener('drop', (e) => {
      e.preventDefault();
      dragCounter = 0;
      if (dragOverlay) dragOverlay.style.display = 'none';

      if (!state.currentConversationId) {
        showToast("Vui lòng chọn một cuộc trò chuyện để gửi tệp tin!");
        return;
      }

      const files = e.dataTransfer?.files;
      if (files && files.length > 0) {
        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          if (file.type && (file.type.startsWith('image/') || file.type.startsWith('video/'))) {
            handleSelectedImageForPreview(file);
          } else {
            uploadDocFile(file);
          }
        }
      }
    });
  }

  document.getElementById('btnSendMessage')?.addEventListener('click', sendTextMessage);

  // Attachments
  document.getElementById('imageFileInput')?.addEventListener('change', (e) => {
    if (e.target.files.length > 0) {
      handleSelectedImageForPreview(e.target.files[0]);
      e.target.value = '';
    }
  });

  document.getElementById('btnCancelAttachedImage')?.addEventListener('click', clearAttachedImagePreview);

  document.getElementById('docFileInput')?.addEventListener('change', (e) => {
    if (e.target.files.length > 0) {
      uploadDocFile(e.target.files[0]);
      e.target.value = '';
    }
  });

  // Voice Note Recording
  document.getElementById('btnRecordVoice')?.addEventListener('click', startVoiceRecording);
  document.getElementById('btnCancelRecord')?.addEventListener('click', cancelVoiceRecording);
  document.getElementById('btnSendRecord')?.addEventListener('click', stopAndSendVoiceRecording);

  // Code Snippet
  document.getElementById('btnOpenCodeModal')?.addEventListener('click', () => openModal('codeSnippetModal'));
  document.getElementById('btnSendCodeSnippet')?.addEventListener('click', sendCodeSnippet);

  // Group Creation
  document.getElementById('btnNewGroup')?.addEventListener('click', openCreateGroupModal);
  document.getElementById('btnSubmitCreateGroup')?.addEventListener('click', submitCreateGroup);
  
  // Add Member to Group
  document.getElementById('btnAddMemberBtn')?.addEventListener('click', openAddMemberModal);
  document.getElementById('addMemberSearchInput')?.addEventListener('input', (e) => {
    loadUsersForAddMember(e.target.value.trim());
  });

  // Pin & Mute & Priority Actions (Database Persisted)
  document.getElementById('btnPinChat')?.addEventListener('click', togglePinConversation);
  document.getElementById('btnMuteNotif')?.addEventListener('click', toggleMuteConversation);
  document.getElementById('btnTogglePriority')?.addEventListener('click', togglePriorityConversation);

  // Tasks / Reminders
  document.getElementById('btnReminder')?.addEventListener('click', () => openModal('createTaskModal'));
  document.getElementById('btnOpenCreateTask')?.addEventListener('click', () => openModal('createTaskModal'));
  document.getElementById('btnSubmitCreateTask')?.addEventListener('click', submitCreateTask);

  // Location Sharing (GPS / Mini Map)
  document.getElementById('btnLocation')?.addEventListener('click', openLocationModal);
  document.getElementById('btnGetGPSLocation')?.addEventListener('click', getCurrentGPSLocation);
  document.getElementById('btnConfirmSendLocation')?.addEventListener('click', sendLocationMessage);
  document.getElementById('locationLatInput')?.addEventListener('input', () => {
    const lat = document.getElementById('locationLatInput')?.value;
    const lng = document.getElementById('locationLngInput')?.value;
    if (lat && lng) updateLocationPreviewMap(lat, lng);
  });
  document.getElementById('locationLngInput')?.addEventListener('input', () => {
    const lat = document.getElementById('locationLatInput')?.value;
    const lng = document.getElementById('locationLngInput')?.value;
    if (lat && lng) updateLocationPreviewMap(lat, lng);
  });

  // Phase 3: Typing Indicator Listener
  document.getElementById('chatInputText')?.addEventListener('input', handleTypingInput);

  // Phase 3: WebRTC Voice & Video Call Buttons
  document.getElementById('btnCallVoice')?.addEventListener('click', () => startWebRTCCall('voice'));
  document.getElementById('btnCallVideo')?.addEventListener('click', () => startWebRTCCall('video'));

  // WebRTC Active Call Modal Controls
  document.getElementById('btnToggleMic')?.addEventListener('click', toggleCallMic);
  document.getElementById('btnToggleCam')?.addEventListener('click', toggleCallCam);
  document.getElementById('btnEndCall')?.addEventListener('click', () => endWebRTCCall(true));
  document.getElementById('btnMinimizeCall')?.addEventListener('click', () => {
    document.getElementById('activeCallModal').style.display = 'none';
  });
  document.getElementById('btnSwapVideo')?.addEventListener('click', toggleSwapVideo);
  document.getElementById('localVideoPip')?.addEventListener('click', (e) => {
    if (!e.target.closest('#btnSwapVideo')) toggleSwapVideo();
  });
  document.getElementById('remoteVideo')?.addEventListener('dblclick', toggleFullscreenCall);
  document.getElementById('btnToggleFullscreen')?.addEventListener('click', toggleFullscreenCall);

  // WebRTC Incoming Call Modal Controls
  document.getElementById('btnAcceptCall')?.addEventListener('click', acceptIncomingCall);
  document.getElementById('btnDeclineCall')?.addEventListener('click', declineIncomingCall);

  // Phase 2: Reply & Pinned Message Banner Events
  document.getElementById('btnCancelReply')?.addEventListener('click', cancelReply);
  document.getElementById('btnJumpToPinned')?.addEventListener('click', () => scrollToMessage(state.pinnedMessageId));
  document.getElementById('pinnedMessageContent')?.addEventListener('click', () => scrollToMessage(state.pinnedMessageId));
  document.getElementById('btnUnpinMessage')?.addEventListener('click', unpinConversationMessage);

  // Close message more menu on outside click
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.msg-more-dropdown-container')) {
      document.querySelectorAll('.msg-more-menu.show').forEach(m => m.classList.remove('show'));
    }
  });

  // Phase 4: Custom Context Menu, Clipboard Paste Image, Forward Modal
  initContextMenu();
  initClipboardPaste();
  document.getElementById('btnConfirmForward')?.addEventListener('click', confirmForwardMessage);

  // Phase 5: WebRTC Screen Sharing, Group Management, Cloud Filters, and Network Inspector
  document.getElementById('btnToggleScreenShare')?.addEventListener('click', toggleScreenShare);
  document.getElementById('btnChangeGroupAvatar')?.addEventListener('click', () => document.getElementById('groupAvatarFileInput')?.click());
  document.getElementById('groupAvatarFileInput')?.addEventListener('change', handleGroupAvatarSelected);
  document.getElementById('btnEditGroupName')?.addEventListener('click', editGroupName);
  document.getElementById('btnLeaveGroup')?.addEventListener('click', leaveCurrentGroup);
  document.getElementById('btnDisbandGroup')?.addEventListener('click', disbandCurrentGroup);
  initCloudCategoryChips();
  document.getElementById('btnOpenNetworkInspector')?.addEventListener('click', openNetworkInspectorModal);
  document.getElementById('networkLatencyBadge')?.addEventListener('click', openNetworkInspectorModal);
  document.getElementById('btnSendManualPing')?.addEventListener('click', sendManualPing);
  document.getElementById('btnClearNetLogs')?.addEventListener('click', clearNetworkLogs);

  // Khôi phục Cấu hình IP và Port đã lưu (Luôn giữ mặc định Socket TCP là 5555)
  const savedIp = localStorage.getItem('vku_server_ip') || localStorage.getItem('zalo_server_ip') || '127.0.0.1';
  let savedPort = localStorage.getItem('vku_server_port') || localStorage.getItem('zalo_server_port');
  if (!savedPort || savedPort === '48000' || savedPort === '8000' || savedPort === window.location.port) {
    savedPort = '5555';
  }
  if (document.getElementById('authServerIp')) document.getElementById('authServerIp').value = savedIp;
  if (document.getElementById('authServerPort')) document.getElementById('authServerPort').value = savedPort;
});


