/* ═══════════════════════════════════════════════════════════════
   CROSSROADS — console client
   ═══════════════════════════════════════════════════════════════ */

(() => {
  'use strict';

  const ACCESS_CODE = 'LS0FNMCK8B4GAJH2SZ6MG8XX';
  const LS_SESSION = 'crossroads.session';
  const LS_PROFILE = 'crossroads.profile';

  const $ = (id) => document.getElementById(id);

  /* ───────────────────────────── state ───────────────────────────── */

  const state = {
    uid: '',
    name: '',
    avatar: '',
    messages: [],
    doxes: [],
    online: [],
    ready: false,
  };

  let ws = null;
  let retry = 0;
  let reconnectTimer = null;
  let pendingMedia = '';
  let pendingAvatar = '';
  let draftAvatar = '';
  let currentTab = 'chatroom';

  /* ─────────────────────────── utilities ─────────────────────────── */

  const hex = (n) =>
    Array.from(crypto.getRandomValues(new Uint8Array(n)))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

  function ensureUid() {
    let uid = localStorage.getItem('crossroads.uid');
    if (!uid || !/^[a-f0-9]{6,40}$/.test(uid)) {
      uid = hex(6);
      localStorage.setItem('crossroads.uid', uid);
    }
    return uid;
  }

  function initials(name) {
    const clean = (name || '').trim();
    if (!clean) return '?';
    const parts = clean.split(/[\s._-]+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return clean.slice(0, 2).toUpperCase();
  }

  function paintAvatar(el, avatar, name) {
    if (!el) return;
    if (avatar) {
      el.style.backgroundImage = `url("${avatar}")`;
      el.textContent = '';
      el.dataset.initials = '';
    } else {
      el.style.backgroundImage = '';
      el.textContent = initials(name);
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

  /* ─────────────────────────── image prep ─────────────────────────── */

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

  /* ─────────────────────────── connection ─────────────────────────── */

  function setLive(mode, label) {
    const el = $('liveState');
    if (!el) return;
    el.dataset.state = mode;
    $('liveText').textContent = label;
  }

  function connect() {
    clearTimeout(reconnectTimer);
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

    setLive('connecting', retry ? 'Reconnecting' : 'Connecting');

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}/ws`);

    ws.addEventListener('open', () => {
      retry = 0;
      setLive('live', 'Live');
      ws.send(
        JSON.stringify({
          t: 'init',
          uid: state.uid,
          name: state.name,
          avatar: state.avatar,
        })
      );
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
      setLive('down', 'Offline');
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

  /* ─────────────────────────── protocol ─────────────────────────── */

  function handle(msg) {
    switch (msg.t) {
      case 'ready':
        break;

      case 'state': {
        state.ready = true;
        state.messages = msg.messages || [];
        state.doxes = msg.doxes || [];
        state.online = msg.online || [];
        if (msg.you) {
          state.uid = msg.you.uid;
          state.name = msg.you.name;
          state.avatar = msg.you.avatar || '';
          saveProfile();
          paintAvatar($('meAvatar'), state.avatar, state.name);
          $('meName').textContent = state.name;
          $('sessionUid').textContent = state.uid.toUpperCase();
          $('sessionSince').textContent = dateOf(Date.now()) + ' · ' + timeOf(Date.now());
        }
        renderAll();
        break;
      }

      case 'msg':
        state.messages.push(msg.message);
        if (state.messages.length > 400) state.messages.shift();
        renderChat({ scroll: true });
        renderMembers();
        updateCounts();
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
          m.text = '';
          m.media = '';
          renderChat();
        }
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
          u.uid === msg.uid ? { ...u, name: msg.name, avatar: msg.avatar } : u
        );
        state.messages.forEach((m) => {
          if (m.uid === msg.uid) {
            m.name = msg.name;
            m.avatar = msg.avatar;
          }
        });
        state.doxes.forEach((d) => {
          if (d.uid === msg.uid) {
            d.name = msg.name;
            d.avatar = msg.avatar;
          }
        });
        renderChat();
        renderPeople();
        renderMembers();
        renderDoxes();
        break;
      }

      case 'error':
        toast(msg.message || 'Something went wrong.', 'error');
        break;

      default:
        break;
    }
  }

  function saveProfile() {
    localStorage.setItem(LS_PROFILE, JSON.stringify({ name: state.name, avatar: state.avatar }));
  }

  function loadProfile() {
    try {
      const raw = JSON.parse(localStorage.getItem(LS_PROFILE) || 'null');
      if (raw && typeof raw.name === 'string') {
        state.name = raw.name.slice(0, 15);
        state.avatar = typeof raw.avatar === 'string' ? raw.avatar : '';
        return true;
      }
    } catch (_) {
      /* ignore */
    }
    return false;
  }

  /* ─────────────────────────── screens ─────────────────────────── */

  function showScreen(which) {
    $('screenAuth').hidden = which !== 'auth';
    $('screenSetup').hidden = which !== 'setup';
    $('app').hidden = which !== 'app';
    document.body.classList.toggle('is-locked', which !== 'app');
  }

  function enterConsole() {
    showScreen('app');
    $('meName').textContent = state.name;
    paintAvatar($('meAvatar'), state.avatar, state.name);
    connect();
    setTimeout(() => $('messageInput') && $('messageInput').focus(), 320);
  }

  /* ─────────────────────────── auth ─────────────────────────── */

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
      state.uid = ensureUid();
      if (loadProfile()) {
        enterConsole();
      } else {
        showScreen('setup');
        setTimeout(() => $('setupName').focus(), 200);
      }
    }, 520);
  });

  /* ─────────────────────────── setup ─────────────────────────── */

  const setupName = $('setupName');
  const setupCount = $('setupCount');

  setupName.addEventListener('input', () => {
    setupCount.textContent = `${setupName.value.length} / 15`;
    paintAvatar($('setupAvatar'), draftAvatar, setupName.value);
  });

  $('pickAvatar').addEventListener('click', () => $('avatarFile').click());
  $('avatarFile').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      draftAvatar = await prepareImage(file, 512, true, 700 * 1024);
      paintAvatar($('setupAvatar'), draftAvatar, setupName.value);
      toast('Image ready.');
    } catch (err) {
      toast(err.message || 'Could not read that image.', 'error');
    }
  });

  $('clearAvatar').addEventListener('click', () => {
    draftAvatar = '';
    paintAvatar($('setupAvatar'), '', setupName.value);
  });

  $('setupForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const name = setupName.value.trim();
    if (name.length < 2) {
      toast('Username needs at least 2 characters.', 'error');
      setupName.focus();
      return;
    }
    state.name = name.slice(0, 15);
    state.avatar = draftAvatar;
    saveProfile();
    enterConsole();
  });

  /* ─────────────────────────── tabs ─────────────────────────── */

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
      panel.classList.toggle('is-active', on);
      panel.hidden = !on;
    });
    if (name === 'chatroom') renderChat({ scroll: true });
    if (name === 'doxes') renderDoxes();
    if (name === 'members') renderMembers();
    if (name === 'settings') fillSettings();
  }

  tabs.forEach((tab) => tab.addEventListener('click', () => activate(tab.dataset.tab)));
  $('meBtn').addEventListener('click', () => activate('settings'));

  /* ─────────────────────────── chat render ─────────────────────────── */

  const messagesEl = $('messages');

  function nearBottom() {
    return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 120;
  }

  function renderChat(opts = {}) {
    const stick = opts.scroll || nearBottom();
    const visible = state.messages;

    messagesEl.textContent = '';

    if (!visible.length) {
      const empty = document.createElement('div');
      empty.className = 'messages__empty';
      empty.innerHTML = '<div><p>No messages yet.</p><span>Start the conversation</span></div>';
      messagesEl.appendChild(empty);
      updateCounts();
      return;
    }

    let lastUid = null;
    let lastAt = 0;

    visible.forEach((m) => {
      const grouped = m.uid === lastUid && m.at - lastAt < 5 * 60 * 1000;
      messagesEl.appendChild(buildMessage(m, grouped));
      lastUid = m.uid;
      lastAt = m.at;
    });

    if (stick) requestAnimationFrame(() => (messagesEl.scrollTop = messagesEl.scrollHeight));
    updateCounts();
  }

  function buildMessage(m, grouped) {
    const row = document.createElement('article');
    row.className = 'msg' + (grouped ? ' msg--grouped' : '') + (m.deleted ? ' msg--deleted' : '');
    row.dataset.id = m.id;

    const avatarWrap = document.createElement('div');
    avatarWrap.className = 'msg__avatar';
    const av = document.createElement('div');
    av.className = 'avatar avatar--md';
    paintAvatar(av, m.avatar, m.name);
    avatarWrap.appendChild(av);

    const body = document.createElement('div');
    body.className = 'msg__body';

    const head = document.createElement('div');
    head.className = 'msg__head';
    const name = document.createElement('span');
    name.className = 'msg__name';
    name.textContent = m.uid === state.uid ? `${m.name} (you)` : m.name;
    const time = document.createElement('span');
    time.className = 'msg__time';
    time.textContent = timeOf(m.at);
    head.append(name, time);
    if (m.editedAt) {
      const edited = document.createElement('span');
      edited.className = 'msg__edited';
      edited.textContent = 'edited';
      head.appendChild(edited);
    }

    const text = document.createElement('div');
    text.className = 'msg__text';
    if (m.deleted) text.textContent = 'This message was deleted.';
    else text.textContent = m.text;

    body.append(head, text);

    if (m.media && !m.deleted) {
      const img = document.createElement('img');
      img.className = 'msg__media';
      img.src = m.media;
      img.alt = 'Attachment from ' + m.name;
      img.loading = 'lazy';
      img.addEventListener('click', () => openLightbox(m.media));
      body.appendChild(img);
    }

    if (m.uid === state.uid && !m.deleted) {
      const actions = document.createElement('div');
      actions.className = 'msg__actions';
      actions.append(
        actionButton('edit', 'Edit message', '<path d="M9.5 2.5l4 4L5 15H1v-4z"/>', () => startEdit(row, m)),
        actionButton('delete', 'Delete message', '<path d="M2 4h12M6 4V2h4v2M4 4l1 10h6l1-10"/>', () => {
          if (confirm('Delete this message for everyone?')) send({ t: 'del', id: m.id });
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

  /* ─────────────────────────── composer ─────────────────────────── */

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
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submitMessage();
    }
  });

  $('sendBtn').addEventListener('click', submitMessage);

  function submitMessage() {
    const text = input.value.trim();
    if (!text && !pendingMedia) return;
    if (!send({ t: 'msg', text, media: pendingMedia })) return;
    input.value = '';
    pendingMedia = '';
    preview.hidden = true;
    previewImg.removeAttribute('src');
    resizeInput();
    $('composerCount').textContent = '0 / 2000';
  }

  $('attachBtn').addEventListener('click', () => $('mediaFile').click());

  $('mediaFile').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      pendingMedia = await prepareImage(file, 1200, false, 1100 * 1024);
      previewImg.src = pendingMedia;
      preview.hidden = false;
      toast('Image attached.');
    } catch (err) {
      toast(err.message || 'Could not read that image.', 'error');
    }
  });

  $('mediaClear').addEventListener('click', () => {
    pendingMedia = '';
    preview.hidden = true;
    previewImg.removeAttribute('src');
  });

  /* ─────────────────────────── people / members ─────────────────────────── */

  function renderPeople() {
    const list = $('peopleList');
    list.textContent = '';
    state.online.forEach((u) => {
      const li = document.createElement('li');
      li.className = 'person' + (u.uid === state.uid ? ' person--you' : '');
      const av = document.createElement('div');
      av.className = 'avatar avatar--sm';
      paintAvatar(av, u.avatar, u.name);
      const name = document.createElement('span');
      name.className = 'person__name';
      name.textContent = u.name;
      const dot = document.createElement('span');
      dot.className = 'person__dot';
      li.append(av, name, dot);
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
      paintAvatar(av, u.avatar, u.name);
      const info = document.createElement('div');
      info.className = 'member__info';
      const name = document.createElement('div');
      name.className = 'member__name';
      name.textContent = u.name + (u.uid === state.uid ? ' (you)' : '');
      const meta = document.createElement('div');
      meta.className = 'member__meta';
      meta.textContent = u.uid.slice(0, 8).toUpperCase();
      info.append(name, meta);
      const dot = document.createElement('span');
      dot.className = 'person__dot';
      card.append(av, info, dot);
      list.appendChild(card);
    });

    $('membersPill').textContent = `${state.online.length} online`;
  }

  /* ─────────────────────────── doxes ─────────────────────────── */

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
      paintAvatar(av, d.avatar, d.name);
      const name = document.createElement('span');
      name.className = 'dox__name';
      name.textContent = d.name;
      const time = document.createElement('span');
      time.className = 'dox__time';
      time.textContent = `${dateOf(d.at)} · ${timeOf(d.at)}`;
      by.append(av, name, time);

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
        del.addEventListener('click', () => {
          if (confirm('Delete this entry for everyone?')) send({ t: 'dox-del', id: d.id });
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

  /* ─────────────────────────── log submit ─────────────────────────── */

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

  /* ─────────────────────────── settings ─────────────────────────── */

  const settingsName = $('settingsName');

  function fillSettings() {
    settingsName.value = state.name;
    $('settingsCount').textContent = `${state.name.length} / 15`;
    paintAvatar($('settingsAvatar'), state.avatar, state.name);
    draftAvatar = state.avatar;
    $('sessionUid').textContent = state.uid ? state.uid.toUpperCase() : '—';
  }

  settingsName.addEventListener('input', () => {
    $('settingsCount').textContent = `${settingsName.value.length} / 15`;
    paintAvatar($('settingsAvatar'), draftAvatar, settingsName.value);
    $('profileSaved').textContent = 'Unsaved';
  });

  $('pickAvatar2').addEventListener('click', () => $('avatarFile2').click());
  $('avatarFile2').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      draftAvatar = await prepareImage(file, 512, true, 700 * 1024);
      paintAvatar($('settingsAvatar'), draftAvatar, settingsName.value);
      $('profileSaved').textContent = 'Unsaved';
    } catch (err) {
      toast(err.message || 'Could not read that image.', 'error');
    }
  });

  $('clearAvatar2').addEventListener('click', () => {
    draftAvatar = '';
    paintAvatar($('settingsAvatar'), '', settingsName.value);
    $('profileSaved').textContent = 'Unsaved';
  });

  $('profileForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const name = settingsName.value.trim();
    if (name.length < 2) {
      toast('Username needs at least 2 characters.', 'error');
      return;
    }
    state.name = name.slice(0, 15);
    state.avatar = draftAvatar;
    saveProfile();
    paintAvatar($('meAvatar'), state.avatar, state.name);
    $('meName').textContent = state.name;
    send({ t: 'profile', name: state.name, avatar: state.avatar });
    $('profileSaved').textContent = 'Saved';
    toast('Profile updated for everyone.');
  });

  $('signOut').addEventListener('click', () => {
    if (!confirm('Leave the session? Your profile stays saved on this device.')) return;
    localStorage.removeItem(LS_SESSION);
    if (ws) {
      try {
        ws.close();
      } catch (_) {
        /* ignore */
      }
    }
    location.reload();
  });

  /* ─────────────────────────── lightbox ─────────────────────────── */

  function openLightbox(src) {
    $('lightboxImg').src = src;
    $('lightbox').hidden = false;
  }

  function closeLightbox() {
    $('lightbox').hidden = true;
    $('lightboxImg').removeAttribute('src');
  }

  $('lightboxClose').addEventListener('click', closeLightbox);
  $('lightbox').addEventListener('click', (event) => {
    if (event.target === $('lightbox')) closeLightbox();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('lightbox').hidden) closeLightbox();
  });

  /* ─────────────────────────── counts ─────────────────────────── */

  function updateCounts() {
    const live = state.messages.filter((m) => !m.deleted).length;
    $('countChat').textContent = String(live);
    $('countDox').textContent = String(state.doxes.length);
    $('countMembers').textContent = String(state.online.length);
    $('chatCount').textContent = `${live} ${live === 1 ? 'message' : 'messages'}`;
    $('chatSub').textContent =
      state.online.length > 1
        ? `${state.online.length} members connected — messages appear live`
        : 'Shared room — everyone sees this live';
  }

  function renderAll() {
    renderChat({ scroll: true });
    renderPeople();
    renderMembers();
    renderDoxes();
    updateCounts();
  }

  /* ─────────────────────────── boot ─────────────────────────── */

  function boot() {
    state.uid = ensureUid();
    loadProfile();

    if (localStorage.getItem(LS_SESSION) === 'granted') {
      if (state.name) {
        enterConsole();
      } else {
        showScreen('setup');
      }
    } else {
      showScreen('auth');
      setTimeout(() => codeInput.focus(), 400);
    }

    document.addEventListener('keydown', (event) => {
      if (!localStorage.getItem(LS_SESSION) && event.key.length === 1 && document.activeElement !== codeInput) {
        codeInput.focus();
      }
    });

    window.addEventListener('beforeunload', () => {
      if (ws) ws.close();
    });
  }

  boot();
})();
