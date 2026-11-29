/* ══════════════════════════════════════════════════════════════════════════
   CROSSROADS — console client
   ══════════════════════════════════════════════════════════════════════════ */

(() => {
  'use strict';

  const ACCESS_CODE = 'LS0FNMCK8B4GAJH2SZ6MG8XX';
  const LS_SESSION = 'crossroads.session';
  const LS_TOKEN = 'crossroads.token';
  const LS_PREFS = 'crossroads.prefs';
  const TOMBSTONE_MS = 2 * 60 * 1000;

  const $ = (id) => document.getElementById(id);

  /* ─────────────────────────────── state ─────────────────────────────── */

  const state = {
    uid: '',
    username: '',
    displayName: '',
    name: '',
    bio: '',
    avatar: '',
    avatarZoom: 100,
    avatarX: 50,
    avatarY: 50,
    theme: 'ember',
    background: '',
    bgZoom: 100,
    bgX: 50,
    bgY: 50,
    banner: '',
    bannerZoom: 100,
    bannerX: 50,
    bannerY: 50,
    webhooks: [],
    createdAt: 0,
    messages: [],
    doxes: [],
    online: [],
    ready: false,
  };

  const prefs = {
    sound: false,
    enter: true,
    compact: false,
    motion: false,
  };

  let ws = null;
  let retry = 0;
  let reconnectTimer = null;
  let pendingMedia = '';
  let replyTarget = null;
  let draftAvatar = '';
  let draftFrame = { zoom: 100, x: 50, y: 50 };
  let draftBanner = '';
  let draftBannerFrame = { zoom: 100, x: 50, y: 50 };
  let currentTab = 'chatroom';
  let nameTimer = null;
  let settingsNameTimer = null;
  let settingsNameOk = true;

  /* ───────────────────────────── utilities ───────────────────────────── */

  function initials(name) {
    const value = (name || '').trim();
    if (!value) return '?';
    const parts = value.split(/[\s._-]+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return value.slice(0, 2).toUpperCase();
  }

  function frameOf(source) {
    if (!source) return { zoom: 100, x: 50, y: 50 };
    return {
      zoom: Number.isFinite(Number(source.zoom)) ? Number(source.zoom) : 100,
      x: Number.isFinite(Number(source.x)) ? Number(source.x) : 50,
      y: Number.isFinite(Number(source.y)) ? Number(source.y) : 50,
    };
  }

  /* Avatars render through an <img> child so zoom + pan survive GIF animation
     (a canvas pass would flatten the frames). */
  function paintAvatar(el, avatar, name, frame) {
    if (!el) return;
    const f = frameOf(frame);
    if (avatar) {
      let img = el.querySelector('img.avatar__img');
      if (!img) {
        el.textContent = '';
        img = document.createElement('img');
        img.className = 'avatar__img';
        img.alt = '';
        img.decoding = 'async';
        img.draggable = false;
        el.appendChild(img);
      }
      if (img.getAttribute('src') !== avatar) img.setAttribute('src', avatar);
      img.style.objectPosition = `${f.x}% ${f.y}%`;
      img.style.transform = `scale(${f.zoom / 100})`;
      el.style.backgroundImage = '';
      el.dataset.initials = '';
    } else {
      const img = el.querySelector('img.avatar__img');
      if (img) img.remove();
      el.style.backgroundImage = '';
      el.textContent = initials(name);
      el.dataset.initials = initials(name);
    }
  }

  function timeOf(ts) {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function dateOf(ts) {
    const d = new Date(ts);
    return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function toast(message, kind) {
    const el = document.createElement('div');
    el.className = 'toast' + (kind === 'error' ? ' toast--error' : '');
    el.textContent = message;
    $('toasts').appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity .25s ease, transform .25s ease';
      el.style.opacity = '0';
      el.style.transform = 'translateY(6px)';
      setTimeout(() => el.remove(), 260);
    }, 2600);
  }

  async function api(path, body) {
    const res = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = {};
    try {
      data = await res.json();
    } catch (_) {
      /* ignore */
    }
    if (!res.ok) throw new Error(data.error || 'Request failed.');
    return data;
  }

  /* ─────────────────────────── confirm modal ─────────────────────────── */

  let modalResolve = null;

  function confirmDialog({ title, text, okLabel = 'Confirm', danger = true }) {
    $('modalTitle').textContent = title;
    $('modalText').textContent = text;
    $('modalOk').textContent = okLabel;
    $('modalOk').className = 'btn btn--solid' + (danger ? ' btn--danger' : '');
    $('modal').hidden = false;
    requestAnimationFrame(() => $('modal').classList.add('is-open'));

    return new Promise((resolve) => {
      modalResolve = resolve;
    });
  }

  function closeModal(result) {
    $('modal').classList.remove('is-open');
    setTimeout(() => ($('modal').hidden = true), 180);
    if (modalResolve) {
      const fn = modalResolve;
      modalResolve = null;
      fn(result);
    }
  }

  $('modalCancel').addEventListener('click', () => closeModal(false));
  $('modalOk').addEventListener('click', () => closeModal(true));
  $('modal').addEventListener('click', (event) => {
    if (event.target === $('modal')) closeModal(false);
  });

  /* ──────────────────────────── image prep ───────────────────────────── */

  function fileToImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async function prepareImage(file, maxSize, square, maxBytes) {
    const img = await fileToImage(file);
    let sw = img.width;
    let sh = img.height;
    let sx = 0;
    let sy = 0;

    if (square) {
      const side = Math.min(sw, sh);
      sx = (sw - side) / 2;
      sy = (sh - side) / 2;
      sw = side;
      sh = side;
    }

    let target = Math.min(maxSize, Math.max(sw, sh));
    let quality = 0.86;
    let out = '';

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const canvas = document.createElement('canvas');
      const scale = target / Math.max(sw, sh);
      canvas.width = Math.max(1, Math.round(sw * scale));
      canvas.height = Math.max(1, Math.round(sh * scale));
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      out = canvas.toDataURL('image/jpeg', quality);
      if (out.length <= maxBytes) break;
      quality = Math.max(0.45, quality - 0.14);
      target = Math.round(target * 0.82);
    }

    if (out.length > maxBytes) throw new Error('Image is too large even after compression.');
    return out;
  }

  const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

  function readDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Could not read that file.'));
      reader.readAsDataURL(file);
    });
  }

  /* Animated GIFs must bypass the canvas pipeline — drawing them to a canvas
     flattens the animation into a single frame. We pass the original bytes
     through untouched so the motion survives. */
  function isAnimatedGif(file) {
    return file.type === 'image/gif';
  }

  async function prepareUpload(file, maxSize, square, maxBytes) {
    if (isAnimatedGif(file)) {
      if (file.size > MAX_UPLOAD_BYTES) {
        throw new Error('That GIF is larger than 25 MB.');
      }
      return readDataUrl(file);
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      throw new Error('That image is larger than 25 MB.');
    }
    return prepareImage(file, maxSize, square, maxBytes);
  }

  /* ─────────────────────────── connection ────────────────────────────── */

  function connect() {
    clearTimeout(reconnectTimer);
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}/ws`);

    ws.addEventListener('open', () => {
      retry = 0;
      ws.send(JSON.stringify({ t: 'init', token: localStorage.getItem(LS_TOKEN) || '' }));
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (_) {
        return;
      }
      handle(msg);
    });

    ws.addEventListener('close', () => {
      retry += 1;
      const delay = Math.min(8000, 700 * 2 ** Math.min(retry, 4));
      reconnectTimer = setTimeout(connect, delay);
    });

    ws.addEventListener('error', () => {
      try {
        ws.close();
      } catch (_) {
        /* ignore */
      }
    });
  }

  function send(payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      toast('Not connected — retrying.', 'error');
      connect();
      return false;
    }
    ws.send(JSON.stringify(payload));
    return true;
  }

  /* ──────────────────────────── protocol ─────────────────────────────── */

  function handle(msg) {
    switch (msg.t) {
      case 'ready':
        break;

      case 'auth-required':
        signOutLocal();
        break;

      case 'state': {
        state.ready = true;
        state.messages = msg.messages || [];
        state.doxes = msg.doxes || [];
        state.online = msg.online || [];
        state.webhooks = Array.isArray(msg.webhooks) ? msg.webhooks : [];
        if (msg.you) applyProfile(msg.you);
        state.messages.forEach((m) => {
          if (m.deleted && m.deletedAt) scheduleRemoval(m.id, m.deletedAt);
        });
        renderAll();
        renderWebhooks();
        break;
      }

      case 'msg':
        state.messages.push(msg.message);
        if (state.messages.length > 400) state.messages.shift();
        renderChat({ scroll: true });
        renderMembers();
        updateCounts();
        if (msg.message.uid !== state.uid) chime();
        break;

      case 'msg-edit': {
        const m = state.messages.find((x) => x.id === msg.id);
        if (m) {
          m.text = msg.text;
          m.editedAt = msg.editedAt;
          renderChat();
        }
        break;
      }

      case 'msg-del': {
        const m = state.messages.find((x) => x.id === msg.id);
        if (m) {
          m.deleted = true;
          m.deletedAt = msg.deletedAt || Date.now();
          m.text = '';
          m.media = '';
          scheduleRemoval(m.id, m.deletedAt);
          renderChat();
        }
        break;
      }

      case 'msg-remove': {
        const ids = new Set(msg.ids || []);
        state.messages = state.messages.filter((m) => !ids.has(m.id));
        renderChat();
        updateCounts();
        break;
      }

      case 'dox':
        state.doxes.push(msg.entry);
        renderDoxes();
        updateCounts();
        if (msg.entry.uid !== state.uid) toast(`${msg.entry.name} submitted an entry.`);
        break;

      case 'dox-del':
        state.doxes = state.doxes.filter((d) => d.id !== msg.id);
        renderDoxes();
        updateCounts();
        break;

      case 'presence':
        state.online = msg.online || [];
        renderPeople();
        renderMembers();
        updateCounts();
        break;

      case 'profile': {
        state.online = state.online.map((u) =>
          u.uid === msg.uid
            ? {
                ...u,
                name: msg.name,
                username: msg.username,
                displayName: msg.displayName,
                avatar: msg.avatar,
                avatarZoom: msg.avatarZoom,
                avatarX: msg.avatarX,
                avatarY: msg.avatarY,
              }
            : u
        );
        state.messages.forEach((m) => {
          if (m.uid === msg.uid) {
            m.name = msg.name;
            m.username = msg.username;
            m.avatar = msg.avatar;
          }
        });
        state.doxes.forEach((d) => {
          if (d.uid === msg.uid) {
            d.name = msg.name;
            d.username = msg.username;
            d.avatar = msg.avatar;
          }
        });
        if (msg.uid === state.uid) applyProfile(msg);
        renderChat();
        renderPeople();
        renderMembers();
        renderDoxes();
        break;
      }

      case 'profile-ok':
        applyProfile(msg.profile);
        $('profileSaved').textContent = 'Saved';
        break;

      case 'theme-ok':
        applyTheme(msg.theme, false);
        if ($('themeSaved')) $('themeSaved').textContent = 'Saved';
        break;

      case 'appearance-ok':
        state.background = msg.background || '';
        state.bgZoom = msg.bgZoom || 100;
        state.bgX = msg.bgX == null ? 50 : msg.bgX;
        state.bgY = msg.bgY == null ? 50 : msg.bgY;
        applyBackground(state.background, { zoom: state.bgZoom, x: state.bgX, y: state.bgY });
        syncBackgroundUI();
        break;

      case 'webhook-created':
        state.webhooks.push(msg.webhook);
        renderWebhooks();
        toast('Webhook created.');
        break;

      case 'webhook-regenerated':
        state.webhooks = state.webhooks.map((h) => (h.token === msg.oldToken ? msg.webhook : h));
        renderWebhooks();
        toast('Webhook URL regenerated.');
        break;

      case 'webhook-deleted':
        state.webhooks = state.webhooks.filter((h) => h.token !== msg.token);
        renderWebhooks();
        toast('Webhook removed.');
        break;

      case 'password-ok':
        $('pwCurrent').value = '';
        $('pwNext').value = '';
        $('pwConfirm').value = '';
        setFormMsg('pwMsg', 'Password updated.', 'ok');
        toast('Password updated.');
        break;

      case 'password-fail':
        setFormMsg('pwMsg', msg.message || 'Could not update password.', 'error');
        break;

      case 'error':
        toast(msg.message || 'Something went wrong.', 'error');
        break;

      default:
        break;
    }
  }

  function applyProfile(profile) {
    if (!profile) return;
    state.uid = profile.uid || state.uid;
    state.username = profile.username || state.username;
    state.displayName = profile.displayName || '';
    state.name = profile.name || state.displayName || state.username;
    state.bio = profile.bio || '';
    state.avatar = profile.avatar || '';
    state.avatarZoom = profile.avatarZoom || 100;
    state.avatarX = profile.avatarX == null ? 50 : profile.avatarX;
    state.avatarY = profile.avatarY == null ? 50 : profile.avatarY;
    state.theme = profile.theme || state.theme || 'ember';
    state.background = profile.background || '';
    state.bgZoom = profile.bgZoom || 100;
    state.bgX = profile.bgX == null ? 50 : profile.bgX;
    state.bgY = profile.bgY == null ? 50 : profile.bgY;
    state.banner = profile.banner || '';
    state.bannerZoom = profile.bannerZoom || 100;
    state.bannerX = profile.bannerX == null ? 50 : profile.bannerX;
    state.bannerY = profile.bannerY == null ? 50 : profile.bannerY;
    if (profile.createdAt) state.createdAt = profile.createdAt;

    applyTheme(state.theme, false);
    applyBackground(state.background, { zoom: state.bgZoom, x: state.bgX, y: state.bgY });
    syncBackgroundUI();
    paintAvatar($('meAvatar'), state.avatar, state.name, {
      zoom: state.avatarZoom,
      x: state.avatarX,
      y: state.avatarY,
    });
    $('meName').textContent = state.name;
    if ($('sessionUser')) $('sessionUser').textContent = state.username;
    if ($('sessionUid')) $('sessionUid').textContent = (state.uid || '').toUpperCase();
  }

  /* ───────────────────────────── screens ─────────────────────────────── */

  function showScreen(which) {
    document.documentElement.classList.remove('is-restoring');
    $('screenAuth').hidden = which !== 'auth';
    $('screenSetup').hidden = which !== 'setup';
    $('app').hidden = which !== 'app';
    document.body.classList.toggle('is-locked', which !== 'app');
  }

  function enterConsole() {
    showScreen('app');
    $('meName').textContent = state.name || state.username;
    paintAvatar($('meAvatar'), state.avatar, state.name || state.username, avatarFrame());
    connect();
    setTimeout(() => $('messageInput') && $('messageInput').focus(), 320);
  }

  /* ────────────────────────────── auth ───────────────────────────────── */

  const field = $('field');
  const codeInput = $('code');
  const authMsg = $('authMsg');

  function setAuthMessage(text, kind) {
    authMsg.textContent = text;
    authMsg.className = 'auth__msg' + (text ? ' is-visible' : '') + (kind ? ` is-${kind}` : '');
  }

  codeInput.addEventListener('input', () => {
    $('codeCount').textContent = `${codeInput.value.length} / 25`;
    field.classList.remove('is-error', 'is-ok');
    setAuthMessage('');
  });

  $('authForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const value = codeInput.value.replace(/\s+/g, '').toUpperCase();

    if (!value) {
      field.classList.add('is-error');
      setAuthMessage('Enter the access code to continue.', 'error');
      codeInput.focus();
      return;
    }

    if (value !== ACCESS_CODE) {
      field.classList.remove('is-ok');
      void field.offsetWidth;
      field.classList.add('is-error');
      setAuthMessage('Access denied — code not recognised.', 'error');
      codeInput.select();
      return;
    }

    field.classList.remove('is-error');
    field.classList.add('is-ok');
    setAuthMessage('Code accepted — opening session.', 'ok');
    $('authBtn').disabled = true;

    setTimeout(() => {
      localStorage.setItem(LS_SESSION, 'granted');
      showScreen('setup');
      setTimeout(() => $('setupName').focus(), 200);
    }, 520);
  });

  /* ─────────────────────────── identity setup ────────────────────────── */

  const setupName = $('setupName');
  const setupDisplay = $('setupDisplay');
  const setupNameState = $('setupNameState');

  document.querySelectorAll('.switch__btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.switch__btn').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', String(on));
      });
      const register = btn.dataset.mode === 'register';
      $('paneRegister').hidden = !register;
      $('paneLogin').hidden = register;
      setTimeout(() => (register ? setupName : $('loginName')).focus(), 60);
    });
  });

  document.querySelectorAll('.pw__toggle').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = $(btn.dataset.for);
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'hide' : 'show';
    });
  });

  function setNameState(text, kind) {
    setupNameState.textContent = text;
    setupNameState.className = 'hint hint--state' + (kind ? ` is-${kind}` : '');
  }

  setupName.addEventListener('input', () => {
    $('setupCount').textContent = `${setupName.value.length} / 15`;
    paintAvatar($('setupAvatar'), draftAvatar, setupName.value || setupDisplay.value, draftFrame);

    clearTimeout(nameTimer);
    const value = setupName.value.trim();
    if (value.length < 2) {
      setNameState('2–15 characters. Letters, numbers, dot, dash or underscore.');
      return;
    }
    setNameState('Checking availability…', 'pending');
    nameTimer = setTimeout(async () => {
      try {
        const result = await api('/api/username-check', { username: value });
        if (setupName.value.trim() !== value) return;
        if (result.available) setNameState('Available.', 'ok');
        else setNameState(result.reason || 'That username is taken.', 'error');
      } catch (_) {
        setNameState('Could not check that username.', 'error');
      }
    }, 380);
  });

  setupDisplay.addEventListener('input', () => {
    $('setupDisplayCount').textContent = `${setupDisplay.value.length} / 24`;
    paintAvatar($('setupAvatar'), draftAvatar, setupDisplay.value || setupName.value, draftFrame);
  });

  $('pickAvatar').addEventListener('click', () => $('avatarFile').click());
  $('avatarFile').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const src = await prepareUpload(file, 720, false, 900 * 1024);
      /* Frame first, upload second. Nothing is committed until Apply. */
      openEditor({
        src,
        title: 'Scale your profile picture',
        zoom: 100,
        x: 50,
        y: 50,
        onApply(frame) {
          draftAvatar = src;
          draftFrame = frame;
          paintAvatar($('setupAvatar'), draftAvatar, setupDisplay.value || setupName.value, draftFrame);
          toast('Profile picture ready.');
        },
      });
    } catch (err) {
      toast(err.message || 'Could not read that image.', 'error');
    }
  });

  $('clearAvatar').addEventListener('click', () => {
    draftAvatar = '';
    draftFrame = { zoom: 100, x: 50, y: 50 };
    paintAvatar($('setupAvatar'), '', setupDisplay.value || setupName.value);
  });

  function setFormMsg(id, text, kind) {
    const el = $(id);
    el.textContent = text;
    el.className = 'form-msg' + (text ? ' is-visible' : '') + (kind ? ` is-${kind}` : '');
  }

  $('setupForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = setupName.value.trim();
    const displayName = setupDisplay.value.trim();
    const pass = $('setupPass').value;
    const pass2 = $('setupPass2').value;

    if (username.length < 2) {
      setFormMsg('setupMsg', 'Choose a username of at least 2 characters.', 'error');
      setupName.focus();
      return;
    }
    if (pass.length < 6) {
      setFormMsg('setupMsg', 'Password needs at least 6 characters.', 'error');
      $('setupPass').focus();
      return;
    }
    if (pass !== pass2) {
      setFormMsg('setupMsg', 'Passwords do not match.', 'error');
      $('setupPass2').focus();
      return;
    }

    $('setupSubmit').disabled = true;
    setFormMsg('setupMsg', 'Creating identity…', 'pending');
    try {
      const result = await api('/api/register', {
        username,
        password: pass,
        displayName,
        avatar: draftAvatar,
        avatarZoom: draftFrame.zoom,
        avatarX: draftFrame.x,
        avatarY: draftFrame.y,
      });
      localStorage.setItem(LS_TOKEN, result.token);
      localStorage.setItem(LS_SESSION, 'granted');
      applyProfile(result.profile);
      state.createdAt = Date.now();
      enterConsole();
    } catch (err) {
      setFormMsg('setupMsg', err.message, 'error');
      $('setupSubmit').disabled = false;
    }
  });

  $('loginForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = $('loginName').value.trim();
    const pass = $('loginPass').value;

    if (!username || !pass) {
      setFormMsg('loginMsg', 'Enter your username and password.', 'error');
      return;
    }

    $('loginSubmit').disabled = true;
    setFormMsg('loginMsg', 'Signing in…', 'pending');
    try {
      const result = await api('/api/login', { username, password: pass });
      localStorage.setItem(LS_TOKEN, result.token);
      localStorage.setItem(LS_SESSION, 'granted');
      applyProfile(result.profile);
      enterConsole();
    } catch (err) {
      setFormMsg('loginMsg', err.message, 'error');
      $('loginSubmit').disabled = false;
    }
  });

  /* ─────────────────────────────── tabs ──────────────────────────────── */

  const tabs = [...document.querySelectorAll('.tab')];

  function activate(name) {
    currentTab = name;
    tabs.forEach((tab) => {
      const on = tab.dataset.tab === name;
      tab.classList.toggle('is-active', on);
      tab.setAttribute('aria-selected', String(on));
    });
    document.querySelectorAll('.panel').forEach((panel) => {
      const on = panel.id === `panel-${name}`;
      panel.classList.remove('is-leaving');
      panel.classList.toggle('is-active', on);
      panel.hidden = !on;
      if (on) {
        // restart the entrance animation so every switch feels deliberate
        panel.classList.remove('panel-enter');
        void panel.offsetWidth;
        panel.classList.add('panel-enter');
      }
    });
    if (name === 'chatroom') renderChat({ scroll: true });
    if (name === 'doxes') renderDoxes();
    if (name === 'members') renderMembers();
    if (name === 'settings') fillSettings();
  }

  tabs.forEach((tab) => tab.addEventListener('click', () => activate(tab.dataset.tab)));
  $('meBtn').addEventListener('click', () => activate('settings'));
  $('meAvatar').addEventListener('click', (event) => {
    event.stopPropagation();
    openProfileCard({
      uid: state.uid,
      username: state.username,
      displayName: state.displayName,
      name: state.name,
      avatar: state.avatar,
      avatarZoom: state.avatarZoom,
      avatarX: state.avatarX,
      avatarY: state.avatarY,
      bio: state.bio,
      banner: state.banner,
      bannerZoom: state.bannerZoom,
      bannerX: state.bannerX,
      bannerY: state.bannerY,
      createdAt: state.createdAt,
    });
  });

  /* ───────────────────────────── members sidebar toggle ───────────────────────────── */

  const LS_SIDE = 'crossroads.sidebar';

  function applySidebar(hidden, persist) {
    const chat = document.querySelector('.chat');
    if (!chat) return;
    chat.classList.toggle('is-side-hidden', hidden);
    const btn = $('sideToggle');
    if (btn) {
      btn.setAttribute('aria-pressed', hidden ? 'true' : 'false');
      btn.title = hidden ? 'Show members list' : 'Hide members list';
      btn.setAttribute('aria-label', btn.title);
    }
    const reopen = $('sideReopen');
    if (reopen) reopen.hidden = !hidden;
    if (persist) {
      try { localStorage.setItem(LS_SIDE, hidden ? 'hidden' : 'shown'); } catch (_) {}
    }
  }

  let sideHidden = false;
  try { sideHidden = localStorage.getItem(LS_SIDE) === 'hidden'; } catch (_) {}
  applySidebar(sideHidden, false);
  function toggleSidebar() {
    sideHidden = !sideHidden;
    applySidebar(sideHidden, true);
  }

  if ($('sideToggle')) $('sideToggle').addEventListener('click', toggleSidebar);
  if ($('sideReopen')) $('sideReopen').addEventListener('click', toggleSidebar);

  /* ──────────────────────────── chat render ──────────────────────────── */

  const messagesEl = $('messages');

  function nearBottom() {
    return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 120;
  }

  function renderChat(opts = {}) {
    const stick = opts.scroll || nearBottom();
    messagesEl.textContent = '';

    if (!state.messages.length) {
      const empty = document.createElement('div');
      empty.className = 'messages__empty';
      empty.innerHTML = '<div><p>No messages yet.</p><span>Start the conversation</span></div>';
      messagesEl.appendChild(empty);
      updateCounts();
      return;
    }

    let lastUid = null;
    let lastAt = 0;
    const GAP = 10 * 60 * 1000;

    state.messages.forEach((m) => {
      if (!lastAt || m.at - lastAt >= GAP) {
        messagesEl.appendChild(buildTimeDivider(m.at));
        lastUid = null;
      }
      const grouped = m.uid === lastUid && m.at - lastAt < 5 * 60 * 1000;
      messagesEl.appendChild(buildMessage(m, grouped));
      lastUid = m.uid;
      lastAt = m.at;
    });

    if (stick) requestAnimationFrame(() => (messagesEl.scrollTop = messagesEl.scrollHeight));
    updateCounts();
  }

  function dayLabel(ts) {
    const d = new Date(ts);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    const yesterday = new Date(now.getTime() - 86400000).toDateString() === d.toDateString();
    if (sameDay) return 'Today';
    if (yesterday) return 'Yesterday';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function buildTimeDivider(ts) {
    const wrap = document.createElement('div');
    wrap.className = 'msg-divider';
    const line = document.createElement('span');
    line.className = 'msg-divider__line';
    const label = document.createElement('span');
    label.className = 'msg-divider__label';
    label.textContent = `${dayLabel(ts)} · ${timeOf(ts)}`;
    wrap.append(line, label, line.cloneNode());
    return wrap;
  }

  function buildMessage(m, grouped) {
    const row = document.createElement('article');
    row.className = 'msg' + (grouped ? ' msg--grouped' : '') + (m.deleted ? ' msg--deleted' : '');
    row.dataset.id = m.id;

    const avatarWrap = document.createElement('div');
    avatarWrap.className = 'msg__avatar';
    const av = document.createElement('button');
    av.type = 'button';
    av.className = 'avatar avatar--md avatar--btn';
    av.title = 'View profile';
    paintAvatar(av, m.avatar, m.name, { zoom: m.avatarZoom, x: m.avatarX, y: m.avatarY });
    av.addEventListener('click', () => openProfileCard({
      uid: m.uid,
      username: m.username,
      displayName: m.name && m.name !== m.username ? m.name : '',
      name: m.name,
      avatar: m.avatar,
      avatarZoom: m.avatarZoom,
      avatarX: m.avatarX,
      avatarY: m.avatarY,
      bio: m.bio,
      banner: m.banner,
      bannerZoom: m.bannerZoom,
      bannerX: m.bannerX,
      bannerY: m.bannerY,
    }));
    avatarWrap.appendChild(av);

    const body = document.createElement('div');
    body.className = 'msg__body';

    const head = document.createElement('div');
    head.className = 'msg__head';

    /* Display name (when the person set one) leads the row, then the
       @handle, then the timestamp. Either name opens the mini profile. */
    const displayName = m.name && m.name !== m.username ? m.name : '';

    const openCard = () => openProfileCard({
      uid: m.uid,
      username: m.username,
      displayName,
      name: m.name,
      avatar: m.avatar,
      avatarZoom: m.avatarZoom,
      avatarX: m.avatarX,
      avatarY: m.avatarY,
      bio: m.bio,
      banner: m.banner,
      bannerZoom: m.bannerZoom,
      bannerX: m.bannerX,
      bannerY: m.bannerY,
    });

    if (displayName) {
      const dn = document.createElement('button');
      dn.type = 'button';
      dn.className = 'msg__display';
      dn.textContent = displayName;
      dn.title = 'View profile';
      dn.addEventListener('click', openCard);
      head.appendChild(dn);
    }

    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'msg__name';
    name.textContent = '@' + (m.username || m.name || 'unknown');
    name.title = 'View profile';
    name.addEventListener('click', openCard);
    head.appendChild(name);

    const time = document.createElement('span');
    time.className = 'msg__time';
    time.textContent = timeOf(m.at);
    head.appendChild(time);
    if (m.editedAt) {
      const edited = document.createElement('span');
      edited.className = 'msg__edited';
      edited.textContent = 'edited';
      head.appendChild(edited);
    }

    const text = document.createElement('div');
    text.className = 'msg__text';
    if (m.deleted) {
      text.textContent = 'This message was deleted.';
      const note = document.createElement('span');
      note.className = 'msg__fade';
      note.textContent = 'Removing shortly';
      text.appendChild(note);
    } else {
      appendLinkified(text, m.text);
    }

    if (m.reply && !m.deleted) {
      const quote = document.createElement('button');
      quote.type = 'button';
      quote.className = 'msg__reply';
      const qName = document.createElement('span');
      qName.className = 'msg__reply-name';
      qName.textContent = m.reply.name || 'Unknown';
      const qText = document.createElement('span');
      qText.className = 'msg__reply-text';
      qText.textContent = m.reply.text || 'Message';
      quote.append(qName, qText);
      quote.addEventListener('click', () => jumpToMessage(m.reply.id));
      body.append(head, quote, text);
    } else {
      body.append(head, text);
    }

    if (m.media && !m.deleted) {
      /* Stored media comes back as a `/blob/...` URL, so the explicit kind
       * recorded at send time is the reliable signal; fall back to sniffing. */
      const isVideo = m.mediaKind === 'video' || /^data:video\//i.test(m.media);
      if (isVideo) {
        const video = document.createElement('video');
        video.className = 'msg__video';
        video.src = m.media;
        video.controls = true;
        video.playsInline = true;
        video.preload = 'metadata';
        video.setAttribute('aria-label', 'Video from ' + (m.name || 'a member'));
        body.appendChild(video);
      } else {
        const img = document.createElement('img');
        img.className = 'msg__media';
        img.src = m.media;
        img.alt = 'Attachment from ' + m.name;
        img.loading = 'lazy';
        img.addEventListener('click', () => openLightbox(m.media));
        body.appendChild(img);
      }
    }

    if (!m.deleted) {
      const actions = document.createElement('div');
      actions.className = 'msg__actions';
      actions.append(
        actionButton('reply', 'Reply to message', '<path d="M6 3L2 7l4 4M2 7h7a5 5 0 015 5v1"/>', () => startReply(m))
      );
      if (m.uid === state.uid) actions.append(
        actionButton('edit', 'Edit message', '<path d="M9.5 2.5l4 4L5 15H1v-4z"/>', () => startEdit(row, m)),
        actionButton('delete', 'Delete message', '<path d="M2 4h12M6 4V2h4v2M4 4l1 10h6l1-10"/>', async () => {
          const ok = await confirmDialog({
            title: 'Delete this message for everyone?',
            text: 'Everyone will see a deletion notice for two minutes, then the message disappears entirely.',
            okLabel: 'Delete for everyone',
          });
          if (ok) send({ t: 'del', id: m.id });
        })
      );
      body.appendChild(actions);
    }

    row.append(avatarWrap, body);
    return row;
  }

  function actionButton(kind, label, path, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'msg__action' + (kind === 'delete' ? ' msg__action--danger' : '');
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${path}</svg>`;
    btn.addEventListener('click', onClick);
    return btn;
  }

  function scheduleRemoval(id, deletedAt) {
    const wait = Math.max(0, deletedAt + TOMBSTONE_MS - Date.now());
    setTimeout(() => {
      const before = state.messages.length;
      state.messages = state.messages.filter((m) => m.id !== id);
      if (state.messages.length !== before) {
        renderChat();
        updateCounts();
      }
    }, wait + 120);
  }

  function startEdit(row, m) {
    const body = row.querySelector('.msg__body');
    if (body.querySelector('.msg__edit')) return;

    const wrap = document.createElement('div');
    wrap.className = 'msg__edit';
    const area = document.createElement('textarea');
    area.value = m.text;
    area.maxLength = 2000;
    const actions = document.createElement('div');
    actions.className = 'msg__edit-actions';

    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'btn btn--solid';
    save.textContent = 'Save';
    save.addEventListener('click', () => {
      const value = area.value.trim();
      if (!value && !m.media) {
        toast('Message cannot be empty.', 'error');
        return;
      }
      send({ t: 'edit', id: m.id, text: value });
      wrap.remove();
    });

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn btn--quiet';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => wrap.remove());

    area.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        save.click();
      }
      if (event.key === 'Escape') wrap.remove();
    });

    actions.append(save, cancel);
    wrap.append(area, actions);
    body.appendChild(wrap);
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  }

  /* ───────────────────────────── composer ────────────────────────────── */

  const input = $('messageInput');
  const preview = $('mediaPreview');
  const previewImg = $('mediaPreviewImg');

  function resizeInput() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 160) + 'px';
  }

  input.addEventListener('input', () => {
    resizeInput();
    $('composerCount').textContent = `${input.value.length} / 2000`;
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && prefs.enter) {
      event.preventDefault();
      submitMessage();
    }
  });

  $('sendBtn').addEventListener('click', submitMessage);

  const replyBar = $('replyBar');

  function startReply(m) {
    replyTarget = { id: m.id, name: m.name, text: (m.text || (m.media ? 'Image' : '')).slice(0, 160) };
    $('replyName').textContent = m.name;
    $('replyText').textContent = replyTarget.text || 'Image';
    replyBar.hidden = false;
    input.focus();
  }

  function clearReply() {
    replyTarget = null;
    replyBar.hidden = true;
    $('replyName').textContent = '';
    $('replyText').textContent = '';
  }

  $('replyClear').addEventListener('click', clearReply);

  function jumpToMessage(id) {
    const target = messagesEl.querySelector(`[data-id="${id}"]`);
    if (!target) {
      toast('That message is no longer here.');
      return;
    }
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.remove('msg--flash');
    void target.offsetWidth;
    target.classList.add('msg--flash');
    setTimeout(() => target.classList.remove('msg--flash'), 1400);
  }

  function submitMessage() {
    const text = input.value.trim();
    if (!text && !pendingMedia) return;
    if (!send({ t: 'msg', text, media: pendingMedia, replyTo: replyTarget ? replyTarget.id : '' })) return;
    input.value = '';
    pendingMedia = '';
    preview.hidden = true;
    previewImg.removeAttribute('src');
    preview.classList.remove('is-video');
    clearReply();
    resizeInput();
    $('composerCount').textContent = '0 / 2000';
  }

  $('attachBtn').addEventListener('click', () => $('mediaFile').click());

  $('mediaFile').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      if (file.type.startsWith('video/')) {
        /* Videos go through untouched — re-encoding in the browser would
           either fail or destroy the clip. The server caps them at 25 MB. */
        if (file.size > MAX_UPLOAD_BYTES) throw new Error('That video is larger than 25 MB.');
        pendingMedia = await readDataUrl(file);
        previewImg.removeAttribute('src');
        previewImg.hidden = true;
        preview.dataset.kind = 'video';
        preview.classList.add('is-video');
        toast('Video attached.');
      } else {
        pendingMedia = await prepareUpload(file, 1200, false, 1100 * 1024);
        previewImg.hidden = false;
        previewImg.src = pendingMedia;
        preview.dataset.kind = 'image';
        preview.classList.remove('is-video');
        toast('Image attached.');
      }
      preview.hidden = false;
    } catch (err) {
      toast(err.message || 'Could not read that file.', 'error');
    }
  });

  $('mediaClear').addEventListener('click', () => {
    pendingMedia = '';
    preview.hidden = true;
    previewImg.removeAttribute('src');
    preview.classList.remove('is-video');
  });

  /* ────────────────────────── people / members ───────────────────────── */

  function renderPeople() {
    const list = $('peopleList');
    list.textContent = '';
    state.online.forEach((u) => {
      const li = document.createElement('li');
      li.className = 'person' + (u.uid === state.uid ? ' person--you' : '');
      const av = document.createElement('div');
      av.className = 'avatar avatar--sm';
      paintAvatar(av, u.avatar, u.name, { zoom: u.avatarZoom, x: u.avatarX, y: u.avatarY });
      const name = document.createElement('span');
      name.className = 'person__name';
      name.textContent = u.name;
      const dot = document.createElement('span');
      dot.className = 'person__dot';
      li.append(av, name, dot);
      li.addEventListener('click', () => openProfileCard(u));
      list.appendChild(li);
    });
    $('onlineCount').textContent = String(state.online.length);
  }

  function renderMembers() {
    const list = $('memberList');
    list.textContent = '';

    if (!state.online.length) {
      list.innerHTML = '<div class="empty"><div><p>Nobody else is here yet.</p><span>Share the link</span></div></div>';
      $('membersPill').textContent = '0 online';
      return;
    }

    state.online.forEach((u) => {
      const card = document.createElement('div');
      card.className = 'member';
      const av = document.createElement('div');
      av.className = 'avatar avatar--lg';
      paintAvatar(av, u.avatar, u.name, { zoom: u.avatarZoom, x: u.avatarX, y: u.avatarY });
      const info = document.createElement('div');
      info.className = 'member__info';
      const name = document.createElement('div');
      name.className = 'member__name';
      name.textContent = u.name;
      const meta = document.createElement('div');
      meta.className = 'member__meta';
      meta.textContent = '@' + u.username;
      if (u.uid === state.uid) {
        const you = document.createElement('span');
        you.className = 'member__you';
        you.textContent = 'you';
        meta.appendChild(you);
      }
      info.append(name, meta);
      const dot = document.createElement('span');
      dot.className = 'person__dot';
      card.append(av, info, dot);
      card.addEventListener('click', () => openProfileCard(u));
      list.appendChild(card);
    });

    $('membersPill').textContent = `${state.online.length} online`;
  }

  /* ─────────────────────────────── doxes ─────────────────────────────── */

  function renderDoxes() {
    const list = $('doxList');
    const query = ($('doxSearch').value || '').trim().toLowerCase();
    list.textContent = '';

    const items = [...state.doxes]
      .filter((d) => {
        if (!query) return true;
        return (
          d.title.toLowerCase().includes(query) ||
          d.body.toLowerCase().includes(query) ||
          d.name.toLowerCase().includes(query)
        );
      })
      .sort((a, b) => b.at - a.at);

    if (!items.length) {
      list.innerHTML = `<div class="empty"><div><p>${
        query ? 'No entries match that filter.' : 'No entries submitted yet.'
      }</p><span>${query ? 'Try another term' : 'Use Log Submit to add one'}</span></div></div>`;
      return;
    }

    items.forEach((d, index) => {
      const card = document.createElement('article');
      card.className = 'dox';
      card.style.animationDelay = Math.min(index * 22, 220) + 'ms';

      const head = document.createElement('div');
      head.className = 'dox__head';

      const by = document.createElement('div');
      by.className = 'dox__by';
      const av = document.createElement('div');
      av.className = 'avatar avatar--sm';
      paintAvatar(av, d.avatar, d.name, { zoom: d.avatarZoom, x: d.avatarX, y: d.avatarY });
      const name = document.createElement('span');
      name.className = 'dox__name';
      name.textContent = d.username ? '@' + d.username : d.name;
      const time = document.createElement('span');
      time.className = 'dox__time';
      time.textContent = `${dateOf(d.at)} · ${timeOf(d.at)}`;
      by.append(av, name, time);
      by.addEventListener('click', () => openProfileCard({
        uid: d.uid,
        username: d.username,
        displayName: d.name && d.name !== d.username ? d.name : '',
        name: d.name,
        avatar: d.avatar,
        avatarZoom: d.avatarZoom,
        avatarX: d.avatarX,
        avatarY: d.avatarY,
      }));

      const id = document.createElement('span');
      id.className = 'dox__id';
      id.textContent = d.id.slice(0, 8).toUpperCase();

      head.append(by, id);

      if (d.uid === state.uid) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'dox__del';
        del.title = 'Delete entry';
        del.setAttribute('aria-label', 'Delete entry');
        del.innerHTML = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M2 3.5h10M5 3.5V2h4v1.5M3.5 3.5l.8 8.5h5.4l.8-8.5"/></svg>';
        del.addEventListener('click', async () => {
          const ok = await confirmDialog({
            title: 'Delete this entry for everyone?',
            text: 'The entry will be removed from Doxes for every member immediately.',
            okLabel: 'Delete entry',
          });
          if (ok) send({ t: 'dox-del', id: d.id });
        });
        head.appendChild(del);
      }

      const title = document.createElement('h3');
      title.className = 'dox__title';
      title.textContent = d.title;

      const body = document.createElement('div');
      body.className = 'dox__body';
      body.textContent = d.body;

      card.append(head, title, body);
      list.appendChild(card);
    });
  }

  $('doxSearch').addEventListener('input', renderDoxes);

  /* ───────────────────────────── log submit ──────────────────────────── */

  const doxBody = $('doxBody');
  const doxTitle = $('doxTitle');

  doxBody.addEventListener('input', () => {
    $('doxCount').textContent = `${doxBody.value.length} / 6000`;
    $('submitStatus').textContent = doxBody.value.trim() ? 'Unsaved' : 'Draft';
  });

  $('doxClear').addEventListener('click', () => {
    doxTitle.value = '';
    doxBody.value = '';
    $('doxCount').textContent = '0 / 6000';
    $('submitStatus').textContent = 'Draft';
    doxBody.focus();
  });

  $('doxForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const body = doxBody.value.trim();
    if (body.length < 2) {
      toast('Write something before submitting.', 'error');
      doxBody.focus();
      return;
    }
    if (!send({ t: 'dox', title: doxTitle.value.trim(), body })) return;

    doxTitle.value = '';
    doxBody.value = '';
    $('doxCount').textContent = '0 / 6000';
    $('submitStatus').textContent = 'Submitted';
    toast('Entry submitted — visible in Doxes.');
    activate('doxes');
  });

  /* ────────────────────────────── settings ───────────────────────────── */

  const settingsName = $('settingsName');
  const settingsDisplay = $('settingsDisplay');
  const settingsBio = $('settingsBio');
  const settingsNameState = $('settingsNameState');

  function fillSettings() {
    settingsName.value = state.username;
    settingsDisplay.value = state.displayName;
    settingsBio.value = state.bio || '';
    $('settingsCount').textContent = `${state.username.length} / 15`;
    $('settingsDisplayCount').textContent = `${state.displayName.length} / 24`;
    $('settingsBioCount').textContent = `${(state.bio || '').length} / 280`;
    draftAvatar = state.avatar;
    draftFrame = { zoom: state.avatarZoom, x: state.avatarX, y: state.avatarY };
    draftBanner = state.banner || '';
    draftBannerFrame = { zoom: state.bannerZoom, x: state.bannerX, y: state.bannerY };
    paintAvatar($('settingsAvatar'), draftAvatar, state.displayName || state.username, draftFrame);
    syncBannerUI();
    syncAppearanceUI();
    settingsNameOk = true;
    settingsNameState.textContent = 'Your unique handle. Others can find you by it.';
    settingsNameState.className = 'hint hint--state';
    $('sessionUser').textContent = state.username;
    $('sessionUid').textContent = state.uid ? state.uid.toUpperCase() : '—';
    $('sessionSince').textContent = state.createdAt ? dateOf(state.createdAt) : '—';
    $('profileSaved').textContent = 'Saved';
    setFormMsg('pwMsg', '');
  }

  function checkSettingsName() {
    clearTimeout(settingsNameTimer);
    const value = settingsName.value.trim();
    $('settingsCount').textContent = `${value.length} / 15`;

    if (!value || value.toLowerCase() === state.username.toLowerCase()) {
      settingsNameOk = true;
      settingsNameState.textContent = 'Your unique handle. Others can find you by it.';
      settingsNameState.className = 'hint hint--state';
      return;
    }
    if (value.length < 2) {
      settingsNameOk = false;
      settingsNameState.textContent = 'At least 2 characters.';
      settingsNameState.className = 'hint hint--state is-error';
      return;
    }

    settingsNameState.textContent = 'Checking availability…';
    settingsNameState.className = 'hint hint--state is-pending';
    settingsNameTimer = setTimeout(async () => {
      try {
        const result = await api('/api/username-check', { username: value });
        if (settingsName.value.trim() !== value) return;
        settingsNameOk = Boolean(result.available);
        settingsNameState.textContent = result.available ? 'Available.' : result.reason || 'That username is taken.';
        settingsNameState.className = 'hint hint--state ' + (result.available ? 'is-ok' : 'is-error');
      } catch (_) {
        settingsNameOk = false;
        settingsNameState.textContent = 'Could not check that username.';
        settingsNameState.className = 'hint hint--state is-error';
      }
    }, 380);
  }

  settingsName.addEventListener('input', () => {
    checkSettingsName();
    paintAvatar($('settingsAvatar'), draftAvatar, settingsDisplay.value || settingsName.value, draftFrame);
    $('profileSaved').textContent = 'Unsaved';
  });

  settingsDisplay.addEventListener('input', () => {
    $('settingsDisplayCount').textContent = `${settingsDisplay.value.length} / 24`;
    paintAvatar($('settingsAvatar'), draftAvatar, settingsDisplay.value || settingsName.value, draftFrame);
    $('profileSaved').textContent = 'Unsaved';
  });

  settingsBio.addEventListener('input', () => {
    $('settingsBioCount').textContent = `${settingsBio.value.length} / 280`;
    $('profileSaved').textContent = 'Unsaved';
  });

  $('pickAvatar2').addEventListener('click', () => $('avatarFile2').click());
  $('avatarFile2').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const src = await prepareUpload(file, 720, false, 900 * 1024);
      openEditor({
        src,
        title: 'Scale your profile picture',
        zoom: 100,
        x: 50,
        y: 50,
        onApply(frame) {
          draftAvatar = src;
          draftFrame = frame;
          paintAvatar($('settingsAvatar'), draftAvatar, settingsDisplay.value || settingsName.value, draftFrame);
          $('profileSaved').textContent = 'Unsaved';
          toast('Profile picture ready — save to apply.');
        },
      });
    } catch (err) {
      toast(err.message || 'Could not read that image.', 'error');
    }
  });

  $('clearAvatar2').addEventListener('click', () => {
    draftAvatar = '';
    draftFrame = { zoom: 100, x: 50, y: 50 };
    paintAvatar($('settingsAvatar'), '', settingsDisplay.value || settingsName.value);
    $('profileSaved').textContent = 'Unsaved';
  });

  $('profileForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const username = settingsName.value.trim();
    if (username.length < 2) {
      toast('Username needs at least 2 characters.', 'error');
      return;
    }
    if (!settingsNameOk) {
      toast('That username is not available.', 'error');
      return;
    }
    send({
      t: 'profile',
      username,
      displayName: settingsDisplay.value.trim(),
      bio: settingsBio.value,
      avatar: draftAvatar,
      avatarZoom: draftFrame.zoom,
      avatarX: draftFrame.x,
      avatarY: draftFrame.y,
      banner: draftBanner,
      bannerZoom: draftBannerFrame.zoom,
      bannerX: draftBannerFrame.x,
      bannerY: draftBannerFrame.y,
    });
    $('profileSaved').textContent = 'Saving…';
  });

  $('passwordForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const current = $('pwCurrent').value;
    const next = $('pwNext').value;
    const confirm = $('pwConfirm').value;

    if (!current) {
      setFormMsg('pwMsg', 'Enter your current password.', 'error');
      return;
    }
    if (next.length < 6) {
      setFormMsg('pwMsg', 'New password needs at least 6 characters.', 'error');
      return;
    }
    if (next !== confirm) {
      setFormMsg('pwMsg', 'New passwords do not match.', 'error');
      return;
    }
    setFormMsg('pwMsg', 'Updating…', 'pending');
    send({ t: 'password', current, next });
  });

  /* ───────────────────────────── preferences ─────────────────────────── */

  function loadPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(LS_PREFS) || 'null');
      if (raw && typeof raw === 'object') {
        prefs.sound = Boolean(raw.sound);
        prefs.enter = raw.enter !== false;
        prefs.compact = Boolean(raw.compact);
        prefs.motion = Boolean(raw.motion);
      }
    } catch (_) {
      /* ignore */
    }
    syncPrefSwitches();
    applyPrefs();
  }

  function syncPrefSwitches() {
    const map = { prefSound: prefs.sound, prefEnter: prefs.enter, prefCompact: prefs.compact, prefMotion: prefs.motion };
    Object.keys(map).forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.setAttribute('aria-checked', map[id] ? 'true' : 'false');
      el.classList.toggle('is-on', Boolean(map[id]));
    });
  }

  function savePrefs() {
    localStorage.setItem(LS_PREFS, JSON.stringify(prefs));
    syncPrefSwitches();
    applyPrefs();
  }

  function applyPrefs() {
    document.body.classList.toggle('is-compact', prefs.compact);
    document.body.classList.toggle('is-calm', prefs.motion);
    $('composerHint').textContent = prefs.enter
      ? 'Enter to send · Shift + Enter for a new line'
      : 'Enter adds a new line · Use the Send button';
  }

  function bindSwitch(id, key, after) {
    const el = $(id);
    if (!el) return;
    el.addEventListener('click', (event) => {
      event.preventDefault();
      prefs[key] = !prefs[key];
      savePrefs();
      if (after) after();
    });
  }

  bindSwitch('prefSound', 'sound', () => { if (prefs.sound) chime(true); });
  bindSwitch('prefEnter', 'enter');
  bindSwitch('prefCompact', 'compact');
  bindSwitch('prefMotion', 'motion');

  let audioCtx = null;
  function chime(force) {
    if (!prefs.sound && !force) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 660;
      gain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.06, audioCtx.currentTime + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.16);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.18);
    } catch (_) {
      /* ignore */
    }
  }

  /* ─────────────────────────────── sign out ──────────────────────────── */

  function signOutLocal() {
    localStorage.removeItem(LS_TOKEN);
    localStorage.removeItem(LS_SESSION);
    if (ws) {
      try {
        ws.close();
      } catch (_) {
        /* ignore */
      }
      ws = null;
    }
    showScreen('auth');
    $('authBtn').disabled = false;
    codeInput.value = '';
    $('codeCount').textContent = '0 / 25';
    setAuthMessage('');
  }

  $('signOut').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Sign out of this session?',
      text: 'Your identity and messages stay on the server. Sign back in with your username and password.',
      okLabel: 'Sign out',
      danger: false,
    });
    if (!ok) return;
    const token = localStorage.getItem(LS_TOKEN);
    if (token) api('/api/logout', { token }).catch(() => {});
    signOutLocal();
  });

  /* ────────────────────────────── lightbox ───────────────────────────── */

  function openLightbox(src) {
    $('lightboxImg').src = src;
    $('lightbox').hidden = false;
  }

  function closeLightbox() {
    $('lightbox').hidden = true;
    $('lightboxImg').removeAttribute('src');
  }

  /* ─────────────────────────── linkify + mini profile ─────────────────────────── */

  /* Turn bare URLs inside a message into real anchors without ever touching
     innerHTML, so message text can't inject markup. */
  const URL_RE = /\b((?:https?:\/\/|www\.)[^\s<>"']+)/gi;

  function trimUrl(url) {
    let out = url;
    let tail = '';
    while (out.length && /[.,!?;:)\]}'"]$/.test(out)) {
      tail = out.slice(-1) + tail;
      out = out.slice(0, -1);
    }
    return [out, tail];
  }

  function appendLinkified(target, value) {
    const text = String(value == null ? '' : value);
    if (!text) return;
    let last = 0;
    URL_RE.lastIndex = 0;
    let match;
    while ((match = URL_RE.exec(text))) {
      const [url, tail] = trimUrl(match[0]);
      if (!url) continue;
      if (match.index > last) {
        target.appendChild(document.createTextNode(text.slice(last, match.index)));
      }
      const a = document.createElement('a');
      a.className = 'msg__link';
      a.href = /^www\./i.test(url) ? 'https://' + url : url;
      a.textContent = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer nofollow';
      target.appendChild(a);
      if (tail) target.appendChild(document.createTextNode(tail));
      last = match.index + match[0].length;
    }
    if (last < text.length) target.appendChild(document.createTextNode(text.slice(last)));
  }

  let profileCardUid = '';

  function findMember(uidValue) {
    return state.online.find((u) => u.uid === uidValue) || null;
  }

  function paintBanner(wrap, banner, frame) {
    if (!wrap) return;
    const img = $('pcBannerImg');
    if (!img) return;
    if (banner) {
      const f = frame || { zoom: 100, x: 50, y: 50 };
      wrap.classList.add('has-img');
      img.src = banner;
      img.style.objectPosition = `${f.x == null ? 50 : f.x}% ${f.y == null ? 50 : f.y}%`;
      img.style.transform = `scale(${(f.zoom || 100) / 100})`;
    } else {
      wrap.classList.remove('has-img');
      img.removeAttribute('src');
      img.style.transform = '';
    }
  }

  function renderProfileCard(merged) {
    const username = merged.username || '';
    const display = merged.displayName || (merged.name && merged.name !== username ? merged.name : '');
    const isSelf = Boolean(merged.uid) && merged.uid === state.uid;

    $('pcHandle').textContent = '@' + (username || 'unknown');
    $('pcDisplay').textContent = display || '';
    $('pcDisplay').hidden = !display;
    $('pcHandle').classList.toggle('is-solo', !display);

    paintAvatar($('pcAvatar'), merged.avatar || '', display || username || '?', {
      zoom: merged.avatarZoom,
      x: merged.avatarX,
      y: merged.avatarY,
    });

    const banner = (isSelf ? state.banner : merged.banner) || '';
    paintBanner($('pcBanner'), banner, {
      zoom: isSelf ? state.bannerZoom : merged.bannerZoom,
      x: isSelf ? state.bannerX : merged.bannerX,
      y: isSelf ? state.bannerY : merged.bannerY,
    });

    const bio = (isSelf ? state.bio : merged.bio) || '';
    $('pcBio').textContent = bio || (isSelf ? 'No bio yet — add one in Settings.' : 'No bio set.');
    $('pcBio').classList.toggle('is-empty', !bio);

    const online = Boolean(merged.uid && findMember(merged.uid));
    const status = $('pcStatus');
    status.textContent = '';
    const dot = document.createElement('span');
    dot.className = 'dot' + (online ? '' : ' dot--soft');
    status.appendChild(dot);
    status.appendChild(document.createTextNode(online ? 'Online now' : 'Offline'));
    status.classList.toggle('is-online', online);

    const joined = merged.createdAt || (isSelf ? state.createdAt : 0);
    $('pcJoined').textContent = joined ? 'Joined ' + dateOf(joined) : 'Join date unknown';
    $('pcUid').textContent = merged.uid ? merged.uid.toUpperCase() : '—';

    $('pcMention').hidden = !username || isSelf;
    $('pcCopy').textContent = username ? 'Copy @' + username : 'Copy handle';
  }

  function openProfileCard(person) {
    if (!person) return;
    const live = person.uid ? findMember(person.uid) : null;
    const merged = { ...person, ...(live || {}) };
    const isSelf = Boolean(merged.uid) && merged.uid === state.uid;

    profileCardUid = merged.uid || '';
    if (isSelf) {
      merged.username = state.username || merged.username;
      merged.displayName = state.displayName || merged.displayName;
      merged.name = state.name;
      merged.avatar = state.avatar;
      merged.avatarZoom = state.avatarZoom;
      merged.avatarX = state.avatarX;
      merged.avatarY = state.avatarY;
      merged.bio = state.bio;
      merged.banner = state.banner;
      merged.bannerZoom = state.bannerZoom;
      merged.bannerX = state.bannerX;
      merged.bannerY = state.bannerY;
      merged.createdAt = state.createdAt || merged.createdAt;
    }

    renderProfileCard(merged);
    $('profileCard').hidden = false;
    requestAnimationFrame(() => $('profileCard').classList.add('is-open'));

    /* Pull the current profile so bios and banners edited after a message was
       sent still show on that message's card. */
    if (!merged.uid) return;
    const uidWanted = merged.uid;
    fetch('/api/profile/' + encodeURIComponent(uidWanted), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((fresh) => {
        if (!fresh || profileCardUid !== uidWanted) return;
        if ($('profileCard').hidden) return;
        const liveNow = findMember(uidWanted);
        const combined = { ...merged, ...(liveNow || {}), ...fresh };
        if (uidWanted === state.uid) {
          combined.banner = state.banner || fresh.banner;
          combined.bio = state.bio || fresh.bio;
        }
        renderProfileCard(combined);
      })
      .catch(() => {});
  }

  function closeProfileCard() {
    const card = $('profileCard');
    if (!card || card.hidden) return;
    card.classList.remove('is-open');
    setTimeout(() => {
      if (!card.classList.contains('is-open')) card.hidden = true;
    }, 180);
    profileCardUid = '';
  }

  $('profileCardClose').addEventListener('click', closeProfileCard);
  $('profileCardScrim').addEventListener('click', closeProfileCard);

  $('pcCopy').addEventListener('click', async () => {
    const handle = $('pcHandle').textContent || '';
    try {
      await navigator.clipboard.writeText(handle);
      toast('Copied ' + handle);
    } catch (_) {
      toast('Could not copy the handle.', 'error');
    }
  });

  $('pcMention').addEventListener('click', () => {
    const handle = $('pcHandle').textContent || '';
    if (!handle) return;
    closeProfileCard();
    activate('chatroom');
    const start = input.value.slice(0, input.selectionStart || input.value.length);
    const end = input.value.slice(input.selectionStart || input.value.length);
    const glue = !start || /\s$/.test(start) ? '' : ' ';
    input.value = start + glue + handle + ' ' + end;
    input.focus();
    input.selectionStart = input.selectionEnd = input.value.length;
    resizeInput();
    $('composerCount').textContent = `${input.value.length} / 2000`;
  });

  $('lightboxClose').addEventListener('click', closeLightbox);
  $('lightbox').addEventListener('click', (event) => {
    if (event.target === $('lightbox')) closeLightbox();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!$('lightbox').hidden) closeLightbox();
    if (!$('profileCard').hidden) closeProfileCard();
    if (!$('modal').hidden) closeModal(false);
  });

  /* ──────────────────────────────── counts ───────────────────────────── */

  function updateCounts() {
    const live = state.messages.filter((m) => !m.deleted).length;
    $('countChat').textContent = String(live);
    $('countDox').textContent = String(state.doxes.length);
    $('countMembers').textContent = String(state.online.length);
    $('chatCount').textContent = `${live} ${live === 1 ? 'message' : 'messages'}`;
  }

  function renderAll() {
    renderChat({ scroll: true });
    renderPeople();
    renderMembers();
    renderDoxes();
    updateCounts();
  }

  /* ══════════════════════════════════════════════════════════════════════
     v6 — appearance (themes, background), image framing, webhooks
     ══════════════════════════════════════════════════════════════════════ */

  const THEME_NAMES = {
    ember: 'Ember',
    black: 'Black',
    midnight: 'Midnight',
    forest: 'Forest',
    violet: 'Violet',
  };

  function avatarFrame() {
    return { zoom: state.avatarZoom, x: state.avatarX, y: state.avatarY };
  }

  function applyTheme(name, announce) {
    const theme = THEME_NAMES[name] ? name : 'ember';
    state.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('crossroads.theme', theme);
    } catch (_) {
      /* ignore */
    }
    if ($('themeName')) $('themeName').textContent = THEME_NAMES[theme];
    document.querySelectorAll('#themeGrid .theme').forEach((btn) => {
      const on = btn.dataset.theme === theme;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'black' ? '#000000' : '#08090a');
    if (announce) {
      if ($('themeSaved')) $('themeSaved').textContent = 'Saving…';
      send({ t: 'theme', theme });
    }
  }

  function applyBackground(src, frame) {
    const layer = $('siteBg');
    if (!layer) return;
    const f = frameOf(frame);
    if (!src) {
      layer.classList.add('is-empty');
      layer.style.backgroundImage = '';
      layer.style.transform = 'scale(1)';
      return;
    }
    layer.classList.remove('is-empty');
    layer.style.backgroundImage = `url("${src}")`;
    layer.style.backgroundPosition = `${f.x}% ${f.y}%`;
    layer.style.transform = `scale(${f.zoom / 100})`;
  }

  function syncBackgroundUI() {
    const thumb = $('bgThumb');
    if (!thumb) return;
    if (state.background) {
      thumb.classList.add('has-img');
      thumb.style.backgroundImage = `url("${state.background}")`;
      thumb.style.backgroundPosition = `${state.bgX}% ${state.bgY}%`;
      thumb.style.backgroundSize = 'cover';
      thumb.textContent = '';
      $('bgState').textContent = state.bgZoom > 100 ? `Set · ${Math.round(state.bgZoom)}%` : 'Set';
      $('adjustBg').disabled = false;
      $('clearBg').disabled = false;
    } else {
      thumb.classList.remove('has-img');
      thumb.style.backgroundImage = '';
      thumb.textContent = 'No background';
      $('bgState').textContent = 'None';
      $('adjustBg').disabled = true;
      $('clearBg').disabled = true;
    }
  }

  function syncAppearanceUI() {
    applyTheme(state.theme, false);
    applyBackground(state.background, { zoom: state.bgZoom, x: state.bgX, y: state.bgY });
    syncBackgroundUI();
  }

  function pushAppearance(withImage) {
    const payload = { t: 'appearance', bgZoom: state.bgZoom, bgX: state.bgX, bgY: state.bgY };
    if (withImage) payload.background = state.background;
    send(payload);
    if ($('bgState')) $('bgState').textContent = 'Saving…';
  }

  /* ── image scale / pan editor ───────────────────────────────────────── */

  let editorCtx = null;
  let editorDrag = null;

  function paintEditor() {
    if (!editorCtx) return;
    const f = editorCtx.frame;
    const img = $('editorImg');
    img.style.objectPosition = `${f.x}% ${f.y}%`;
    img.style.transform = `scale(${f.zoom / 100})`;
    $('editorZoomVal').textContent = `${Math.round(f.zoom)}%`;
    $('editorZoom').value = String(Math.round(f.zoom));
  }

  function openEditor(opts) {
    if (!opts || !opts.src) {
      toast('Upload an image first.', 'error');
      return;
    }
    editorCtx = {
      frame: frameOf(opts),
      onApply: opts.onApply || null,
    };
    $('editorTitle').textContent = opts.title || 'Adjust image';
    $('editorStage').classList.toggle('is-wide', Boolean(opts.wide));
    $('editorImg').src = opts.src;
    $('editor').hidden = false;
    paintEditor();
  }

  function closeEditor() {
    $('editor').hidden = true;
    editorCtx = null;
    editorDrag = null;
  }

  $('editorClose').addEventListener('click', closeEditor);
  $('editorCancel').addEventListener('click', closeEditor);
  $('editor').addEventListener('click', (event) => {
    if (event.target === $('editor')) closeEditor();
  });

  $('editorReset').addEventListener('click', () => {
    if (!editorCtx) return;
    editorCtx.frame = { zoom: 100, x: 50, y: 50 };
    paintEditor();
  });

  $('editorZoom').addEventListener('input', () => {
    if (!editorCtx) return;
    editorCtx.frame.zoom = Number($('editorZoom').value) || 100;
    paintEditor();
  });

  $('editorApply').addEventListener('click', () => {
    if (!editorCtx) return;
    const frame = { ...editorCtx.frame };
    const cb = editorCtx.onApply;
    closeEditor();
    if (cb) cb(frame);
  });

  $('editorStage').addEventListener('pointerdown', (event) => {
    if (!editorCtx) return;
    const stage = $('editorStage').getBoundingClientRect();
    editorDrag = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: editorCtx.frame.x,
      originY: editorCtx.frame.y,
      width: stage.width || 1,
      height: stage.height || 1,
    };
    $('editorStage').setPointerCapture(event.pointerId);
  });

  $('editorStage').addEventListener('pointermove', (event) => {
    if (!editorCtx || !editorDrag || editorDrag.id !== event.pointerId) return;
    const dx = event.clientX - editorDrag.startX;
    const dy = event.clientY - editorDrag.startY;
    const nx = editorDrag.originX - (dx / editorDrag.width) * 100;
    const ny = editorDrag.originY - (dy / editorDrag.height) * 100;
    editorCtx.frame.x = Math.min(100, Math.max(0, nx));
    editorCtx.frame.y = Math.min(100, Math.max(0, ny));
    paintEditor();
  });

  const endEditorDrag = (event) => {
    if (!editorDrag || editorDrag.id !== event.pointerId) return;
    editorDrag = null;
  };
  $('editorStage').addEventListener('pointerup', endEditorDrag);
  $('editorStage').addEventListener('pointercancel', endEditorDrag);

  $('editorStage').addEventListener(
    'wheel',
    (event) => {
      if (!editorCtx) return;
      event.preventDefault();
      const next = editorCtx.frame.zoom + (event.deltaY < 0 ? 6 : -6);
      editorCtx.frame.zoom = Math.min(300, Math.max(100, next));
      paintEditor();
    },
    { passive: false }
  );

  /* ── profile banner ──────────────────────────────────────────────── */

  function syncBannerUI() {
    const thumb = $('bannerThumb');
    if (!thumb) return;
    if (draftBanner) {
      thumb.classList.add('has-img');
      thumb.style.backgroundImage = `url("${draftBanner}")`;
      thumb.style.backgroundPosition = `${draftBannerFrame.x}% ${draftBannerFrame.y}%`;
      thumb.style.backgroundSize = 'cover';
      thumb.textContent = '';
      $('bannerState').textContent = draftBannerFrame.zoom > 100 ? `Set \u00b7 ${Math.round(draftBannerFrame.zoom)}%` : 'Set';
      $('adjustBanner').disabled = false;
      $('clearBanner').disabled = false;
    } else {
      thumb.classList.remove('has-img');
      thumb.style.backgroundImage = '';
      thumb.textContent = 'No banner';
      $('bannerState').textContent = 'None';
      $('adjustBanner').disabled = true;
      $('clearBanner').disabled = true;
    }
  }

  $('pickBanner').addEventListener('click', () => $('bannerFile').click());

  $('bannerFile').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const data = await prepareUpload(file, 2000, false, 8 * 1024 * 1024);
      openEditor({
        src: data,
        wide: true,
        title: 'Scale your profile banner',
        zoom: 100,
        x: 50,
        y: 50,
        onApply(frame) {
          draftBanner = data;
          draftBannerFrame = frame;
          syncBannerUI();
          $('profileSaved').textContent = 'Unsaved';
          toast('Banner ready \u2014 save to apply.');
        },
      });
    } catch (err) {
      toast(err.message || 'Could not read that image.', 'error');
    }
  });

  $('adjustBanner').addEventListener('click', () => {
    if (!draftBanner) {
      toast('Upload a banner first.', 'error');
      return;
    }
    openEditor({
      src: draftBanner,
      wide: true,
      title: 'Adjust profile banner',
      zoom: draftBannerFrame.zoom,
      x: draftBannerFrame.x,
      y: draftBannerFrame.y,
      onApply(frame) {
        draftBannerFrame = frame;
        syncBannerUI();
        $('profileSaved').textContent = 'Unsaved';
      },
    });
  });

  $('clearBanner').addEventListener('click', () => {
    draftBanner = '';
    draftBannerFrame = { zoom: 100, x: 50, y: 50 };
    syncBannerUI();
    $('profileSaved').textContent = 'Unsaved';
    toast('Banner cleared \u2014 save to apply.');
  });

  /* ── avatar adjust buttons ──────────────────────────────────────────── */

  function adjustAvatar(which) {
    const src = which === 'settings' ? draftAvatar : draftAvatar;
    if (!src) {
      toast('Upload a profile image first.', 'error');
      return;
    }
    openEditor({
      src,
      title: 'Adjust profile picture',
      zoom: draftFrame.zoom,
      x: draftFrame.x,
      y: draftFrame.y,
      onApply(frame) {
        draftFrame = frame;
        if (which === 'settings') {
          paintAvatar($('settingsAvatar'), draftAvatar, settingsDisplay.value || settingsName.value, draftFrame);
          $('profileSaved').textContent = 'Unsaved';
        } else {
          paintAvatar($('setupAvatar'), draftAvatar, setupName.value || setupDisplay.value, draftFrame);
        }
        toast('Framing applied.');
      },
    });
  }

  $('adjustAvatar').addEventListener('click', () => adjustAvatar('setup'));
  $('adjustAvatar2').addEventListener('click', () => adjustAvatar('settings'));

  /* ── theme picker ───────────────────────────────────────────────────── */

  document.querySelectorAll('#themeGrid .theme').forEach((btn) => {
    btn.addEventListener('click', () => applyTheme(btn.dataset.theme, true));
  });

  /* ── website background ─────────────────────────────────────────────── */

  $('pickBg').addEventListener('click', () => $('bgFile').click());

  $('bgFile').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const data = await prepareUpload(file, 2560, false, 14 * 1024 * 1024);
      openEditor({
        src: data,
        wide: true,
        title: 'Scale your website background',
        zoom: 100,
        x: 50,
        y: 50,
        onApply(frame) {
          state.background = data;
          state.bgZoom = frame.zoom;
          state.bgX = frame.x;
          state.bgY = frame.y;
          applyBackground(state.background, frame);
          syncBackgroundUI();
          pushAppearance(true);
          toast('Background updated.');
        },
      });
    } catch (err) {
      toast(err.message || 'Could not read that image.', 'error');
    }
  });

  $('adjustBg').addEventListener('click', () => {
    if (!state.background) {
      toast('Upload a background first.', 'error');
      return;
    }
    openEditor({
      src: state.background,
      wide: true,
      title: 'Adjust website background',
      zoom: state.bgZoom,
      x: state.bgX,
      y: state.bgY,
      onApply(frame) {
        state.bgZoom = frame.zoom;
        state.bgX = frame.x;
        state.bgY = frame.y;
        applyBackground(state.background, frame);
        syncBackgroundUI();
        pushAppearance(false);
      },
    });
  });

  $('clearBg').addEventListener('click', () => {
    state.background = '';
    state.bgZoom = 100;
    state.bgX = 50;
    state.bgY = 50;
    applyBackground('', null);
    syncBackgroundUI();
    send({ t: 'appearance', background: '', bgZoom: 100, bgX: 50, bgY: 50 });
    toast('Background removed.');
  });

  /* ── webhooks ───────────────────────────────────────────────────────── */

  function webhookSampleUrl() {
    return state.webhooks.length ? state.webhooks[0].url : 'https://crossroadsv1.onrender.com/api/webhook/<token>';
  }

  function webhookSample() {
    return [
      `curl -X POST "${webhookSampleUrl()}" \\`,
      '  -H "Content-Type: application/json" \\',
      `  -d '{"content":"hello from my script","username":"recon-bot"}'`,
    ].join('\n');
  }

  function refreshWebhookSample() {
    const pre = $('webhookSample');
    if (pre) pre.textContent = webhookSample();
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(
        () => true,
        () => false
      );
    }
    return Promise.resolve(false);
  }

  function iconButton(cls, title, svg, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = cls;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.innerHTML = svg;
    btn.addEventListener('click', onClick);
    return btn;
  }

  const ICON_COPY =
    '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="2"/><path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/></svg>';
  const ICON_REGEN =
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.6-3.7"/><path d="M13 2.6V5.4h-2.8"/></svg>';
  const ICON_TRASH =
    '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M2 3.5h10M5 3.5V2h4v1.5M3.5 3.5l.8 8.5h5.4l.8-8.5"/></svg>';

  function renderWebhooks() {
    const list = $('webhookList');
    if (!list) return;
    list.textContent = '';

    if (!state.webhooks.length) {
      const empty = document.createElement('div');
      empty.className = 'webhook-empty';
      empty.innerHTML =
        '<span class="webhook-empty__dot"></span>No webhooks yet — create one and POST to it from any script.';
      list.appendChild(empty);
    }

    state.webhooks.forEach((hook) => {
      const item = document.createElement('article');
      item.className = 'webhook-item';

      const head = document.createElement('div');
      head.className = 'webhook-item__top';

      const ident = document.createElement('div');
      ident.className = 'webhook-item__ident';

      const avatar = document.createElement('span');
      avatar.className = 'webhook-item__avatar';
      if (hook.image) {
        const img = document.createElement('img');
        img.src = hook.image;
        img.alt = '';
        avatar.appendChild(img);
      } else {
        avatar.textContent = (hook.label || 'W').trim().charAt(0).toUpperCase() || 'W';
      }

      const nameWrap = document.createElement('span');
      nameWrap.className = 'webhook-item__name';
      const label = document.createElement('span');
      label.className = 'webhook-item__label';
      label.textContent = hook.label || 'webhook';
      const badge = document.createElement('span');
      badge.className = 'webhook-badge';
      badge.textContent = 'live';
      nameWrap.append(label, badge);

      ident.append(avatar, nameWrap);

      const actions = document.createElement('div');
      actions.className = 'webhook-item__actions';

      actions.appendChild(
        iconButton('webhook-icon', 'Copy webhook URL', ICON_COPY, async () => {
          const ok = await copyText(hook.url);
          toast(ok ? 'Webhook URL copied.' : 'Select the URL and copy it manually.', ok ? undefined : 'error');
        })
      );

      actions.appendChild(
        iconButton('webhook-icon', 'Regenerate webhook URL', ICON_REGEN, async () => {
          const ok = await confirmDialog({
            title: 'Regenerate this webhook URL?',
            text: 'The old URL stops working immediately. Update any script that posts to it.',
            okLabel: 'Regenerate',
            danger: false,
          });
          if (ok) send({ t: 'webhook-regen', token: hook.token });
        })
      );

      actions.appendChild(
        iconButton('webhook-icon webhook-icon--danger', 'Delete webhook', ICON_TRASH, async () => {
          const ok = await confirmDialog({
            title: 'Delete this webhook?',
            text: 'Any script posting to this URL will stop working immediately.',
            okLabel: 'Delete webhook',
          });
          if (ok) send({ t: 'webhook-del', token: hook.token });
        })
      );

      head.append(ident, actions);

      const row = document.createElement('div');
      row.className = 'webhook-item__url';
      const input = document.createElement('input');
      input.type = 'text';
      input.readOnly = true;
      input.value = hook.url;
      input.setAttribute('aria-label', 'Webhook URL');
      input.addEventListener('focus', () => input.select());
      input.addEventListener('click', () => input.select());
      row.appendChild(input);

      const meta = document.createElement('div');
      meta.className = 'webhook-item__meta';
      const created = hook.createdAt ? `Created ${dateOf(hook.createdAt)}` : '';
      const regen = hook.regeneratedAt ? ` · regenerated ${timeOf(hook.regeneratedAt)}` : '';
      meta.textContent = `${created}${regen}`;

      item.append(head, row, meta);
      list.appendChild(item);
    });

    refreshWebhookSample();
  }

  let draftWebhookImage = '';

  function syncWebhookDraft() {
    const thumb = $('webhookThumb');
    if (!thumb) return;
    thumb.textContent = '';
    if (draftWebhookImage) {
      const img = document.createElement('img');
      img.src = draftWebhookImage;
      img.alt = '';
      thumb.appendChild(img);
      thumb.classList.add('has-image');
    } else {
      thumb.innerHTML =
        '<svg viewBox="0 0 20 20"><path d="M3 5.5h14v9H3z"/><path d="M3 12l4-3.5 3.5 3 2.5-2 4 3"/><circle cx="7" cy="8" r="1.2"/></svg>';
      thumb.classList.remove('has-image');
    }
    if ($('webhookImageClear')) $('webhookImageClear').hidden = !draftWebhookImage;
  }

  $('webhookImagePick').addEventListener('click', () => $('webhookImageFile').click());

  $('webhookImageFile').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      draftWebhookImage = await prepareUpload(file, 256, true, 2 * 1024 * 1024);
      syncWebhookDraft();
    } catch (err) {
      toast(err.message || 'That image could not be used.', 'error');
    }
  });

  if ($('webhookImageClear')) {
    $('webhookImageClear').addEventListener('click', () => {
      draftWebhookImage = '';
      syncWebhookDraft();
    });
  }

  syncWebhookDraft();

  $('webhookCreate').addEventListener('click', () => {
    const label = ($('webhookLabel').value || '').trim();
    send({ t: 'webhook-create', label, image: draftWebhookImage });
    $('webhookLabel').value = '';
    draftWebhookImage = '';
    syncWebhookDraft();
  });

  $('webhookLabel').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      $('webhookCreate').click();
    }
  });

  $('webhookToggle').addEventListener('click', () => {
    const body = $('webhookBody');
    const open = body.hidden;
    body.hidden = !open;
    $('webhookToggle').textContent = open ? 'Hide' : 'Show';
    $('webhookToggle').setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  $('webhookCopySample').addEventListener('click', async () => {
    const ok = await copyText($('webhookSample').textContent);
    toast(ok ? 'Sample copied.' : 'Select the sample and copy it manually.', ok ? undefined : 'error');
  });


  /* ───────────────────────────────── boot ────────────────────────────── */

  function boot() {
    loadPrefs();

    /* no native context menu anywhere in the console */
    document.addEventListener('contextmenu', (event) => event.preventDefault());

    const token = localStorage.getItem(LS_TOKEN);
    const granted = localStorage.getItem(LS_SESSION) === 'granted';

    if (token && granted) {
      api('/api/me?token=' + encodeURIComponent(token))
        .then((result) => {
          applyProfile(result.profile);
          enterConsole();
        })
        .catch(() => {
          localStorage.removeItem(LS_TOKEN);
          localStorage.removeItem(LS_SESSION);
          showScreen('auth');
          setTimeout(() => codeInput.focus(), 300);
        });
    } else {
      showScreen('auth');
      setTimeout(() => codeInput.focus(), 400);
    }

    document.addEventListener('keydown', (event) => {
      if (
        $('screenAuth').hidden === false &&
        event.key.length === 1 &&
        document.activeElement !== codeInput
      ) {
        codeInput.focus();
      }
    });

    window.addEventListener('beforeunload', () => {
      if (ws) ws.close();
    });
  }

  boot();
})();
