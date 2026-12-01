/* ══════════════════════════════════════════════════════════════════════════
   CROSSROADS — console client
   ══════════════════════════════════════════════════════════════════════════ */

(() => {
  'use strict';

  const ACCESS_CODE = 'LS0FNMCK8B4GAJH2SZ6MG8XX';
  const LS_SESSION = 'crossroads.session';
  const LS_TOKEN = 'crossroads.token';
  const LS_PREFS = 'crossroads.prefs';
  const LS_TAB = 'crossroads.tab';
  const TOMBSTONE_MS = 2 * 60 * 1000;
  const DM_TOMBSTONE_MS = 60 * 1000;

  const $ = (id) => document.getElementById(id);

  /* ───────────────────────────── presence status ───────────────────────────── */
  const STATUS_META = {
    online: { label: 'Online', icon: 'img/online.png' },
    idle: { label: 'Idle', icon: 'img/idle.png' },
    dnd: { label: 'Do not disturb', icon: 'img/do_not_disturb.png' },
    offline: { label: 'Offline', icon: 'img/offline.png' },
  };
  const DEVICE_META = {
    desktop: { label: 'On desktop', icon: 'img/dnd_desktop.png' },
    mobile: { label: 'On mobile', icon: 'img/dnd_mobile.png' },
  };
  const LS_STATUS = 'crossroads.status';
  const LS_WEBHOOK = 'crossroads.webhooksOpen';

  function applyWebhookOpen(open) {
    const body = $('webhookBody');
    if (!body) return;
    body.hidden = !open;
    const btn = $('webhookToggle');
    if (btn) {
      btn.textContent = open ? 'Hide' : 'Show';
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
  }

  function restoreWebhookOpen() {
    let open = true;
    try {
      const saved = localStorage.getItem(LS_WEBHOOK);
      if (saved === '0') open = false;
      else if (saved === '1') open = true;
    } catch (_) {}
    applyWebhookOpen(open);
  }

  function detectDevice() {
    const ua = navigator.userAgent || '';
    if (/Android|iPhone|iPod|iPad|Mobile|Windows Phone|BlackBerry|Opera Mini|IEMobile|Silk/i.test(ua)) return 'mobile';
    const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    const narrow = Math.min(window.innerWidth || 0, window.innerHeight || 0) < 820;
    return coarse && narrow ? 'mobile' : 'desktop';
  }

  function statusIcon(status) {
    return (STATUS_META[status] || STATUS_META.online).icon;
  }

  function paintStatus(el, status) {
    if (!el) return;
    const s = STATUS_META[status] ? status : 'online';
    el.setAttribute('data-status', s);
    el.style.backgroundImage = `url("${STATUS_META[s].icon}")`;
    el.title = STATUS_META[s].label;
  }

  function paintPreviewStatus(status) {
    const el = $('ppStatus');
    if (!el) return;
    const s = STATUS_META[status] ? status : 'online';
    el.textContent = '\u25cf ' + STATUS_META[s].label;
    el.setAttribute('data-status', s);
  }

  function deviceBadge(device, status) {
    const span = document.createElement('span');
    const kind = status === 'offline' ? '' : (DEVICE_META[device] ? device : '');
    span.className = 'devicebadge' + (kind ? ' devicebadge--' + kind : '');
    if (kind) {
      span.style.backgroundImage = `url("${DEVICE_META[kind].icon}")`;
      span.title = DEVICE_META[kind].label;
      span.setAttribute('aria-label', DEVICE_META[kind].label);
    } else {
      span.hidden = true;
    }
    return span;
  }

  /* ─────────────────────────────── state ─────────────────────────────── */

  const state = {
    uid: '',
    username: '',
    usernameNextChangeAt: 0,
    displayName: '',
    name: '',
    bio: '',
    avatar: '',
    avatarZoom: 100,
    avatarX: 50,
    avatarY: 50,
    theme: 'ember',
    accent: '',
    friends: {},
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
    completenessHidden: false,
    messages: [],
    dms: [],
    blocks: [],
    dmPrefs: { requests: true, receipts: true, sounds: true, embeds: true, media: true },
    doxes: [],
    online: [],
    content: [],
    badges: {},
    settings: { lockChat: false, lockContent: false, slowmode: 0, maxText: 50, announcement: '' },
    admin: false,
    owner: false,
    hidden: false,
    status: 'online',
    device: '',
    away: false,
    ready: false,
  };

  const prefs = {
    sound: false,
    enter: true,
    compact: false,
    motion: false,
    hidden: false,
  };

  let ws = null;
  let retry = 0;
  let reconnectTimer = null;
  let pendingMedia = '';
  let pendingMediaKind = '';
  let replyTarget = null;
  let draftAvatar = '';
  let draftFrame = { zoom: 100, x: 50, y: 50 };
  let draftBanner = '';
  let draftBannerFrame = { zoom: 100, x: 50, y: 50 };
  let currentTab = 'chatroom';
  let tabRestored = false;
  let nameTimer = null;
  let settingsNameTimer = null;
  let settingsNameOk = true;

  /* ── direct messages ── */
  const LS_DM_OPEN = 'crossroads.dmOpen';
  const LS_DM_UNREAD = 'crossroads.dmUnread';
  let dmOpen = [];
  let dmUnread = {};
  let dmActive = '';
  let dmReplyTo = '';
  let dmPeerCache = {};
  let pendingDmMedia = '';
  let pendingDmMediaKind = '';
  let pendingDmFileName = '';
  let pendingDmFileSize = 0;
  let pendingFileName = '';
  let pendingFileSize = 0;
  let dmPickerQuery = '';
  let dmPickerFilter = 'all';
  let dmPickerResults = [];
  let dmPickerLoading = false;
  let dmPickerTimer = null;
  const BUILD_VERSION = '7.30.0';
  try {
    const raw = JSON.parse(localStorage.getItem(LS_DM_OPEN) || '[]');
    if (Array.isArray(raw)) dmOpen = raw.filter((v) => typeof v === 'string');
  } catch (_) {}
  try {
    const raw = JSON.parse(localStorage.getItem(LS_DM_UNREAD) || '{}');
    if (raw && typeof raw === 'object') dmUnread = raw;
  } catch (_) {}

  function saveDmState() {
    try {
      localStorage.setItem(LS_DM_OPEN, JSON.stringify(dmOpen));
      localStorage.setItem(LS_DM_UNREAD, JSON.stringify(dmUnread));
    } catch (_) {}
  }

  /* ── boot loader ──
   * The loader is only on screen while a stored session is being restored, and
   * that round-trip can finish in a few milliseconds on a warm connection — too
   * fast to see the ring spin or the bar slide. Hold it for a short minimum so
   * the animation always plays, and restart the animations every time it opens
   * so a second visit animates too. */
  const BOOT_MIN_MS = 1100;
  let bootShownAt = 0;
  let bootHideTimer = null;

  function showBoot(text) {
    const el = $('boot');
    if (!el) return;
    if (text) $('bootStatus').textContent = text;
    clearTimeout(bootHideTimer);
    bootHideTimer = null;
    bootShownAt = Date.now();
    el.hidden = false;
    document.body.classList.add('is-booting');
    /* Re-trigger the CSS animations from the top on every open. */
    el.classList.remove('is-animating');
    void el.offsetWidth;
    el.classList.add('is-animating');
  }

  function hideBoot() {
    const el = $('boot');
    if (!el) return;
    const wait = Math.max(0, BOOT_MIN_MS - (Date.now() - bootShownAt));
    clearTimeout(bootHideTimer);
    bootHideTimer = setTimeout(() => {
      el.hidden = true;
      el.classList.remove('is-animating');
      document.body.classList.remove('is-booting');
      document.documentElement.classList.remove('is-restoring');
      /* Fade the shell in behind the loader instead of cutting to it. */
      document.body.classList.add('is-booted');
      bootHideTimer = null;
    }, wait);
  }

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

  /* ───────────────────────── animated avatars ─────────────────────────
     An animated GIF avatar should only move while that member's profile is
     open. Everywhere else (chat rows, member list, DMs, the top bar) we paint
     the first frame as a still image. The first frame is extracted once per
     URL and cached, so scrolling a busy room never re-decodes a GIF. */

  const TRANSPARENT_PX = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const AVATAR_META_CACHE = new Map();
  const AVATAR_META_PENDING = new Map();

  /* url -> true when the picture is an animated GIF. The server stamps every
     payload with `avatarGif`, so this map is filled before anything paints and
     a normal (non-GIF) avatar can be set straight on the <img> with no HEAD
     request and no placeholder flash. */
  const AVATAR_GIF = new Map();

  const AVATAR_PAIRS = [
    ['avatar', 'avatarGif'],
    ['fromAvatar', 'fromAvatarGif'],
    ['toAvatar', 'toAvatarGif'],
  ];

  function harvestAvatarTypes(value, depth) {
    if (!value || typeof value !== 'object' || depth > 4) return;
    if (Array.isArray(value)) {
      for (const item of value) harvestAvatarTypes(item, depth + 1);
      return;
    }
    for (const [urlKey, gifKey] of AVATAR_PAIRS) {
      const url = value[urlKey];
      if (typeof url === 'string' && url && typeof value[gifKey] === 'boolean') {
        AVATAR_GIF.set(url, value[gifKey]);
      }
    }
    for (const key of Object.keys(value)) {
      const child = value[key];
      if (child && typeof child === 'object') harvestAvatarTypes(child, depth + 1);
    }
  }

  function firstFrameDataUrl(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        try {
          const w = img.naturalWidth || img.width || 1;
          const h = img.naturalHeight || img.height || 1;
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/png'));
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = reject;
      img.src = url;
    });
  }

  function avatarMeta(url, knownGif) {
    if (AVATAR_META_CACHE.has(url)) return Promise.resolve(AVATAR_META_CACHE.get(url));
    if (AVATAR_META_PENDING.has(url)) return AVATAR_META_PENDING.get(url);
    const job = (async () => {
      let gif = false;
      let unknown = false;
      if (knownGif === true) gif = true;
      else if (knownGif === false) gif = false;
      else if (/^data:image\/gif/i.test(url)) gif = true;
      else if (/^data:/i.test(url)) gif = false;
      else {
        try {
          const res = await fetch(url, { method: 'HEAD', cache: 'force-cache' });
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          gif = ct.indexOf('gif') !== -1;
        } catch (_) {
          /* Could not read the type. Freezing the picture is always safe:
             a still frame of a static image looks identical to the image. */
          unknown = true;
        }
      }
      const meta = { gif: gif || unknown, staticSrc: url };
      if (gif || unknown) {
        try {
          meta.staticSrc = await firstFrameDataUrl(url);
        } catch (_) {
          meta.staticSrc = url;
        }
      }
      AVATAR_META_CACHE.set(url, meta);
      AVATAR_META_PENDING.delete(url);
      return meta;
    })();
    AVATAR_META_PENDING.set(url, job);
    return job;
  }

  /* Avatars render through an <img> child so zoom + pan survive GIF animation
     (a canvas pass would flatten the frames). `options.animate` is only set by
     the open profile card, which is the one place a GIF is allowed to play. */
  function paintAvatar(el, avatar, name, frame, options) {
    if (!el) return;
    const f = frameOf(frame);
    const animate = Boolean(options && options.animate);
    if (avatar) {
      let img = el.querySelector('img.avatar__img');
      if (!img) {
        img = document.createElement('img');
        img.className = 'avatar__img';
        img.alt = '';
        img.decoding = 'async';
        img.draggable = false;
        el.appendChild(img);
      }
      img.dataset.avatarUrl = avatar;
      const applySrc = (src) => {
        if (!src) return;
        if (img.getAttribute('src') !== src) img.setAttribute('src', src);
      };
      if (animate) {
        applySrc(avatar);
      } else {
        const known = AVATAR_GIF.get(avatar);
        const cached = AVATAR_META_CACHE.get(avatar);
        if (cached) {
          applySrc(cached.staticSrc || avatar);
        } else if (known === false) {
          /* Definitely not a GIF — paint it immediately. This is the common
             case and it is what makes the lists feel instant. */
          applySrc(avatar);
        } else if (known === undefined && /^data:/i.test(avatar) && !/^data:image\/gif/i.test(avatar)) {
          applySrc(avatar);
        } else {
          /* Either a known GIF or a picture we have no type for yet: hold the
             initials for a beat, then swap in the still first frame. */
          applySrc(TRANSPARENT_PX);
          avatarMeta(avatar, known).then((meta) => {
            if (img.isConnected && img.dataset.avatarUrl === avatar) {
              applySrc(meta.staticSrc || avatar);
            }
          });
        }
      }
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

  function confirmDialog({ title, text, detail = '', okLabel = 'Confirm', danger = true }) {
    $('modalTitle').textContent = title;
    $('modalText').textContent = text;
    const detailEl = $('modalDetail');
    if (detailEl) {
      detailEl.textContent = detail;
      detailEl.hidden = !detail;
    }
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

  /* Badge marks sit on top of banners, avatars and dark panels, so a badge
     photo with a white square behind it looks like a sticker. We knock the
     flat background out with a flood fill from the border, which keeps white
     *inside* the mark (eyes, highlights, lettering) while clearing the ring
     around it. The result is always a PNG so the alpha survives. */
  function stripBadgeBackground(imageData, size) {
    const d = imageData.data;
    const at = (x, y) => (y * size + x) * 4;

    const border = [];
    for (let x = 0; x < size; x += 1) border.push(at(x, 0), at(x, size - 1));
    for (let y = 0; y < size; y += 1) border.push(at(0, y), at(size - 1, y));

    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (const i of border) {
      if (d[i + 3] < 16) continue;
      r += d[i];
      g += d[i + 1];
      b += d[i + 2];
      n += 1;
    }
    if (!n) return; // already transparent
    r /= n;
    g /= n;
    b /= n;

    /* A busy border means this is a photo, not a logo on a flat backdrop.
       Stripping there would eat the subject, so leave it alone. */
    let spread = 0;
    for (const i of border) {
      if (d[i + 3] < 16) continue;
      spread += Math.abs(d[i] - r) + Math.abs(d[i + 1] - g) + Math.abs(d[i + 2] - b);
    }
    spread /= n;
    if (spread > 96) return;

    const tol = 64;
    const dist = (i) => {
      const dr = d[i] - r;
      const dg = d[i + 1] - g;
      const db = d[i + 2] - b;
      return Math.sqrt(dr * dr + dg * dg + db * db);
    };
    const matches = (i) => d[i + 3] < 16 || dist(i) <= tol;

    const seen = new Uint8Array(size * size);
    const stack = [];
    for (const i of border) {
      const p = i / 4;
      if (!seen[p] && matches(i)) {
        seen[p] = 1;
        stack.push(p);
      }
    }
    while (stack.length) {
      const p = stack.pop();
      d[p * 4 + 3] = 0;
      const x = p % size;
      const y = (p - x) / size;
      if (x > 0) {
        const q = p - 1;
        if (!seen[q] && matches(q * 4)) { seen[q] = 1; stack.push(q); }
      }
      if (x < size - 1) {
        const q = p + 1;
        if (!seen[q] && matches(q * 4)) { seen[q] = 1; stack.push(q); }
      }
      if (y > 0) {
        const q = p - size;
        if (!seen[q] && matches(q * 4)) { seen[q] = 1; stack.push(q); }
      }
      if (y < size - 1) {
        const q = p + size;
        if (!seen[q] && matches(q * 4)) { seen[q] = 1; stack.push(q); }
      }
    }

    /* Soften the cut edge so the mark does not get a hard, jagged outline. */
    const edge = [];
    for (let p = 0; p < size * size; p += 1) {
      if (d[p * 4 + 3] === 0) continue;
      const x = p % size;
      const y = (p - x) / size;
      const touchesClear =
        (x > 0 && d[(p - 1) * 4 + 3] === 0) ||
        (x < size - 1 && d[(p + 1) * 4 + 3] === 0) ||
        (y > 0 && d[(p - size) * 4 + 3] === 0) ||
        (y < size - 1 && d[(p + size) * 4 + 3] === 0);
      if (touchesClear) edge.push(p);
    }
    for (const p of edge) {
      const i = p * 4;
      const ratio = Math.min(1, dist(i) / tol);
      d[i + 3] = Math.round(255 * Math.max(0.25, ratio));
    }
  }

  async function prepareBadgeImage(file) {
    if (isAnimatedGif(file)) {
      if (file.size > MAX_UPLOAD_BYTES) throw new Error('That GIF is larger than 25 MB.');
      return readDataUrl(file);
    }
    if (file.size > MAX_UPLOAD_BYTES) throw new Error('That image is larger than 25 MB.');
    const img = await fileToImage(file);
    const side = Math.min(img.width, img.height);
    const sx = (img.width - side) / 2;
    const sy = (img.height - side) / 2;
    let target = Math.min(256, side);
    let out = '';
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const canvas = document.createElement('canvas');
      canvas.width = target;
      canvas.height = target;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.clearRect(0, 0, target, target);
      ctx.drawImage(img, sx, sy, side, side, 0, 0, target, target);
      const data = ctx.getImageData(0, 0, target, target);
      stripBadgeBackground(data, target);
      ctx.putImageData(data, 0, 0);
      out = canvas.toDataURL('image/png');
      if (out.length <= 512 * 1024) break;
      target = Math.max(48, Math.round(target * 0.8));
    }
    if (out.length > 512 * 1024) throw new Error('That badge image is too large.');
    return out;
  }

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

  /* The status everyone else should see. When the tab has been hidden for
     three minutes we report offline, but the chosen status is kept so it can
     be restored the moment the user comes back. */
  function effectiveStatus() {
    if (state.away) return 'offline';
    return STATUS_META[state.status] ? state.status : 'online';
  }

  function paintSelfStatus() {
    const eff = effectiveStatus();
    paintStatus($('meStatus'), eff);
    paintStatus($('statusBtnIcon'), eff);
    const label = $('statusBtnLabel');
    if (label) label.textContent = (STATUS_META[eff] || STATUS_META.online).label;
    paintPreviewStatus(state.status);
    syncStatusMenu();
    const dev = $('statusDevice');
    if (dev) {
      const show = eff !== 'offline' && Boolean(DEVICE_META[state.device]);
      dev.hidden = !show;
      dev.textContent = show ? DEVICE_META[state.device].label : '';
      dev.className = 'statuspick__device' + (show ? ' statuspick__device--' + state.device : '');
      dev.style.backgroundImage = show ? `url("${DEVICE_META[state.device].icon}")` : '';
    }
    if (!$('profileCard').hidden && profileCardUid === state.uid) renderProfileCard({ ...state });
  }

  function loadLocalStatus() {
    try {
      const saved = localStorage.getItem(LS_STATUS);
      if (STATUS_META[saved]) state.status = saved;
    } catch (_) {}
    state.device = detectDevice();
    paintSelfStatus();
  }

  function syncStatusMenu() {
    const menu = $('statusMenu');
    if (!menu) return;
    menu.querySelectorAll('[data-status]').forEach((li) => {
      const on = li.getAttribute('data-status') === state.status;
      li.classList.toggle('is-active', on);
      li.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  function setStatus(status, opts) {
    const s = STATUS_META[status] ? status : 'online';
    state.status = s;
    state.away = false;
    try { localStorage.setItem(LS_STATUS, s); } catch (_) {}
    paintSelfStatus();
    sendStatus(s, state.device || detectDevice(), false);
    if (!opts || opts.toast !== false) toast(`Status set to ${STATUS_META[s].label}.`, 'ok');
  }

  function sendStatus(status, device, away) {
    const payload = { t: 'status-pref', status, device: device || '', away: Boolean(away) };
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    pendingPrefs.status = payload;
    connect();
    return false;
  }

  /* ── away after three minutes ─────────────────────────────────────────
     Switching tabs, minimising or locking the screen does not mean the
     user signed out, so the chosen status is kept. After three minutes
     away we report offline to everyone; the moment the tab is visible
     again the status they picked is pushed straight back. */
  const AWAY_AFTER_MS = 3 * 60 * 1000;
  let awayTimer = null;

  function goAway() {
    clearTimeout(awayTimer);
    awayTimer = setTimeout(() => {
      if (document.visibilityState === 'visible') return;
      if (state.away) return;
      state.away = true;
      sendStatus(state.status, state.device || detectDevice(), true);
      paintSelfStatus();
    }, AWAY_AFTER_MS);
  }

  function returnFromAway() {
    clearTimeout(awayTimer);
    if (document.visibilityState === 'hidden') return;
    if (!state.away) return;
    state.away = false;
    sendStatus(state.status, state.device || detectDevice(), false);
    paintSelfStatus();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') goAway();
    else returnFromAway();
  });
  window.addEventListener('blur', goAway);
  window.addEventListener('focus', returnFromAway);
  window.addEventListener('pagehide', () => {
    if (!state.ready || state.away) return;
    state.away = true;
    sendStatus(state.status, state.device, true);
  });
  window.addEventListener('pageshow', returnFromAway);

  function connect() {
    clearTimeout(reconnectTimer);
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}/ws`);

    ws.addEventListener('open', () => {
      retry = 0;
      ws.send(JSON.stringify({ t: 'init', token: localStorage.getItem(LS_TOKEN) || '' }));
      /* Announce which kind of device this session is on, and re-assert the
         status the user picked so it survives reconnects. */
      state.device = detectDevice();
      ws.send(JSON.stringify({ t: 'status-pref', status: state.status || 'online', device: state.device, away: state.away }));
      /* Anything the user changed while the socket was down is replayed here,
         so a reset or a toggle can never be silently dropped. */
      flushPendingPrefs();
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
      if (!state.ready && $('boot') && !$('boot').hidden) {
        /* A free-tier host sleeps when idle, so the first connection after a
           quiet spell can take a while. Say so instead of looking broken. */
        $('bootStatus').textContent =
          retry >= 2
            ? 'Waking the server — this can take up to a minute…'
            : 'Connection lost — retrying…';
      }
      const delay = Math.min(6000, 350 * 2 ** Math.min(retry, 4));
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

  /* Preferences that live on the account (presence + DM switches) can only be
     saved over the socket. If the socket is down when the user changes them,
     remember the intent and replay it on the next `open` — otherwise the server
     keeps the old values and pushes them back, which looks like the setting
     "reverting" on its own. */
  const pendingPrefs = { presence: null, dm: {}, status: null };

  function flushPendingPrefs() {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (pendingPrefs.presence !== null) {
      const hidden = pendingPrefs.presence;
      pendingPrefs.presence = null;
      ws.send(JSON.stringify({ t: 'presence-pref', hidden }));
    }
    if (pendingPrefs.status) {
      const payload = pendingPrefs.status;
      pendingPrefs.status = null;
      ws.send(JSON.stringify(payload));
    }
    const dmKeys = Object.keys(pendingPrefs.dm);
    if (dmKeys.length) {
      const payload = { t: 'dm-prefs' };
      dmKeys.forEach((key) => { payload[key] = pendingPrefs.dm[key]; });
      pendingPrefs.dm = {};
      ws.send(JSON.stringify(payload));
    }
  }

  function sendPrefs(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    if (payload.t === 'presence-pref') {
      pendingPrefs.presence = Boolean(payload.hidden);
    } else if (payload.t === 'status-pref') {
      pendingPrefs.status = { t: 'status-pref', status: payload.status, device: payload.device, away: Boolean(payload.away) };
    } else if (payload.t === 'dm-prefs') {
      ['requests', 'receipts', 'sounds', 'embeds', 'media'].forEach((key) => {
        if (typeof payload[key] === 'boolean') pendingPrefs.dm[key] = payload[key];
      });
    }
    connect();
    return false;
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

  /* ────────────────────────────── typing ──────────────────────────────
     Two small maps of who is mid-sentence: one for the open room, one for the
     direct message thread that is on screen. Entries carry their own timestamp
     and are swept by a one-second tick, so an indicator can never get stuck on
     when somebody closes their laptop mid-word. */

  const typingPeers = new Map();   /* uid -> { name, at }  (room) */
  const typingDmPeers = new Map(); /* uid -> { name, at }  (direct messages) */
  const TYPING_TTL = 4200;
  let typingSentAt = 0;
  let typingDmSentAt = 0;

  function sendTyping(scope) {
    const now = Date.now();
    if (scope === 'dm') {
      if (!dmActive) return;
      if (now - typingDmSentAt < 1400) return;
      typingDmSentAt = now;
      send({ t: 'typing', scope: 'dm', to: dmActive });
      return;
    }
    if (now - typingSentAt < 1400) return;
    typingSentAt = now;
    send({ t: 'typing', scope: 'chat' });
  }

  function typingSentence(names, verb) {
    if (names.length === 1) return names[0] + ' ' + verb + ' typing\u2026';
    if (names.length === 2) return names[0] + ' and ' + names[1] + ' are typing\u2026';
    return 'Several people are typing\u2026';
  }

  function renderChatTyping() {
    const el = $('chatTyping');
    if (!el) return;
    const now = Date.now();
    const names = [];
    typingPeers.forEach((rec, key) => {
      if (now - rec.at > TYPING_TTL) typingPeers.delete(key);
      else names.push(rec.name);
    });
    if (!names.length) {
      if (!el.hidden) el.hidden = true;
      return;
    }
    const text = $('chatTypingText');
    if (text) text.textContent = typingSentence(names, 'is');
    if (el.hidden) el.hidden = false;
  }

  function renderDmTyping() {
    const el = $('dmTyping');
    if (!el) return;
    const now = Date.now();
    let rec = null;
    typingDmPeers.forEach((entry, key) => {
      if (now - entry.at > TYPING_TTL) typingDmPeers.delete(key);
      else if (key === dmActive) rec = entry;
    });
    if (!rec) {
      if (!el.hidden) el.hidden = true;
      return;
    }
    const text = $('dmTypingText');
    if (text) text.textContent = rec.name + ' is typing\u2026';
    if (el.hidden) el.hidden = false;
  }

  function clearTypingFor(uidValue) {
    typingPeers.delete(uidValue);
    typingDmPeers.delete(uidValue);
    renderChatTyping();
    renderDmTyping();
  }

  setInterval(() => {
    renderChatTyping();
    renderDmTyping();
  }, 1000);


  /* ──────────────────────────── protocol ─────────────────────────────── */

  function handle(msg) {
    /* Learn which pictures are animated before anything paints them. */
    harvestAvatarTypes(msg, 0);
    switch (msg.t) {
      case 'ready':
        break;

      case 'auth-required':
        signOutLocal();
        break;

      case 'state': {
        state.ready = true;
        state.messages = msg.messages || [];
        state.dms = Array.isArray(msg.dms) ? msg.dms : [];
        state.blocks = Array.isArray(msg.blocks) ? msg.blocks : [];
        if (msg.dmPrefs) state.dmPrefs = { ...state.dmPrefs, ...msg.dmPrefs };
        if (msg.friends && typeof msg.friends === 'object') state.friends = msg.friends;
        state.doxes = msg.doxes || [];
        state.online = msg.online || [];
        state.content = Array.isArray(msg.content) ? msg.content : [];
        state.badges = msg.badges && typeof msg.badges === 'object' ? msg.badges : {};
        if (msg.settings && typeof msg.settings === 'object') state.settings = { ...state.settings, ...msg.settings };
        if (typeof msg.admin === 'boolean') state.admin = msg.admin;
        if (typeof msg.owner === 'boolean') state.owner = msg.owner;
        state.webhooks = Array.isArray(msg.webhooks) ? msg.webhooks : [];
        if (typeof msg.hidden === 'boolean' && pendingPrefs.presence === null) {
          state.hidden = msg.hidden;
          prefs.hidden = msg.hidden;
          syncPrefSwitches();
        }
        if (msg.you) applyProfile(msg.you);
        if (STATUS_META[msg.status]) {
          state.status = msg.status;
          try { localStorage.setItem(LS_STATUS, msg.status); } catch (_) {}
        }
        if (msg.device) state.device = msg.device;
        if (typeof msg.away === 'boolean') state.away = msg.away;
        paintSelfStatus();
        state.messages.forEach((m) => {
          if (m.deleted && m.deletedAt) scheduleRemoval(m.id, m.deletedAt);
        });
        renderAll();
        renderWebhooks();
        renderDms();
        renderContent();
        if (!tabRestored) {
          tabRestored = true;
          try {
            const savedTab = localStorage.getItem(LS_TAB);
            if (savedTab && TAB_BRAND[savedTab] && savedTab !== currentTab) activate(savedTab);
          } catch (_) {
            /* ignore */
          }
        }
        applyComposerLimits();
        hideBoot();
        break;
      }

      case 'dm': {
        const m = msg.message;
        if (!m) break;
        state.dms.push(m);
        if (state.dms.length > 5000) state.dms.shift();
        const peer = m.from === state.uid ? m.to : m.from;
        if (!dmOpen.includes(peer)) {
          dmOpen.push(peer);
          saveDmState();
        }
        if (peer !== dmActive) {
          dmUnread[peer] = (dmUnread[peer] || 0) + 1;
          saveDmState();
          if (m.from !== state.uid && state.dmPrefs.sounds !== false) chime();
        }
        if (m.from !== state.uid) clearTypingFor(m.from);
        renderDms();
        if (peer === dmActive) renderDmThread({ scroll: true });
        break;
      }

      case 'dm-del': {
        const m = state.dms.find((x) => x.id === msg.id);
        if (m) {
          m.deleted = true;
          m.deletedAt = msg.deletedAt || Date.now();
          m.text = '';
          m.media = '';
          if (dmReplyTo === m.id) clearDmReply();
          scheduleDmRemoval(m.id, m.deletedAt);
          renderDms();
          renderDmThread({ scroll: false });
        }
        break;
      }

      case 'dm-edit': {
        const m = state.dms.find((x) => x.id === msg.id);
        if (m) {
          m.text = msg.text;
          m.editedAt = msg.editedAt;
          renderDmThread({ scroll: false });
        }
        break;
      }

      case 'dm-remove': {
        const ids = new Set(msg.ids || []);
        if (!ids.size) break;
        state.dms = state.dms.filter((m) => !ids.has(m.id));
        renderDms();
        renderDmThread({ scroll: false });
        break;
      }

      case 'friends': {
        state.friends = msg.friends && typeof msg.friends === 'object' ? msg.friends : {};
        pendingFetched.clear();
        renderDms();
        if (!$('friendsPanel').hidden) renderFriends();
        if (!$('profileCard').hidden && profileCardUid) refreshProfileCardActions();
        break;
      }

      case 'dm-prefs': {
        if (msg.prefs) state.dmPrefs = { ...state.dmPrefs, ...msg.prefs };
        syncDmSettings();
        break;
      }

      case 'presence-pref': {
        /* Ignore a late echo while a newer value is still queued to be sent. */
        if (pendingPrefs.presence !== null) break;
        state.hidden = Boolean(msg.hidden);
        prefs.hidden = state.hidden;
        syncPrefSwitches();
        break;
      }

      case 'status-pref': {
        if (pendingPrefs.status) break;
        if (STATUS_META[msg.status]) {
          state.status = msg.status;
          try { localStorage.setItem(LS_STATUS, msg.status); } catch (_) {}
        }
        if (typeof msg.away === 'boolean') state.away = msg.away;
        if (msg.device) state.device = msg.device;
        paintSelfStatus();
        break;
      }

      case 'dm-blocks': {
        state.blocks = Array.isArray(msg.blocks) ? msg.blocks : [];
        renderDms();
        renderDmThread();
        break;
      }

      case 'msg': {
        /* Our own message coming back: drop the optimistic copy first so it is
           never shown twice. */
        if (msg.message.cid) reconcileOptimistic(msg.message.cid);
        const prev = state.messages[state.messages.length - 1];
        state.messages.push(msg.message);
        if (state.messages.length > 400) state.messages.shift();
        /* Append-only fast path: if the DOM tail still matches the previous
           message we can add just the new row instead of rebuilding all 400. */
        if (!appendChatMessage(msg.message, prev)) renderChat({ scroll: true });
        else if (nearBottom()) requestAnimationFrame(() => (messagesEl.scrollTop = messagesEl.scrollHeight));
        renderMembers();
        updateCounts();
        if (msg.message.uid !== state.uid) {
          clearTypingFor(msg.message.uid);
          chime();
        }
        break;
      }

      case 'typing': {
        if (!msg.uid || msg.uid === state.uid) break;
        const who = msg.name || msg.username || 'Someone';
        if (msg.scope === 'dm') {
          if (msg.to !== state.uid) break;
          typingDmPeers.set(msg.uid, { name: who, at: Date.now() });
          renderDmTyping();
        } else {
          typingPeers.set(msg.uid, { name: who, at: Date.now() });
          renderChatTyping();
        }
        break;
      }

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

      case 'dox-vote': {
        const entry = state.doxes.find((d) => d.id === msg.id);
        if (entry) {
          entry.likes = Array.isArray(msg.likes) ? msg.likes : [];
          entry.dislikes = Array.isArray(msg.dislikes) ? msg.dislikes : [];
          renderDoxes();
        }
        break;
      }

      case 'presence':
        state.online = msg.online || [];
        renderPeople();
        renderMembers();
        updateCounts();
        /* Keep an open mini profile honest: if that person just left (or came
           back) the badge has to change with them. */
        if (!$('profileCard').hidden && profileCardUid) {
          const base = { ...(profileCardPerson || {}) };
          const liveNow = findMember(profileCardUid);
          if (liveNow) Object.assign(base, liveNow);
          else base.online = false;
          profileCardPerson = base;
          renderProfileCard(base);
        }
        break;

      case 'profile': {
        if (msg.uid === state.uid) applyProfile(msg);
        syncProfileEverywhere(msg);
        break;
      }

      case 'profile-ok':
        applyProfile(msg.profile);
        if (msg.profile) syncProfileEverywhere(msg.profile);
        $('profileSaved').textContent = 'Saved';
        break;

      case 'theme-ok':
        applyTheme(msg.theme, false);
        if (msg.accent !== undefined) {
          state.accent = msg.accent || '';
          applyAccent(state.accent);
        }
        if ($('themeSaved')) $('themeSaved').textContent = 'Saved';
        syncColorUI();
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

      case 'content': {
        if (!msg.entry) break;
        state.content.push(msg.entry);
        if (state.content.length > 300) state.content.shift();
        renderContent();
        updateCounts();
        if (msg.entry.uid !== state.uid) toast(`${msg.entry.name} posted to Content.`);
        break;
      }

      case 'content-del': {
        state.content = state.content.filter((c) => c.id !== msg.id);
        renderContent();
        updateCounts();
        break;
      }

      case 'badge': {
        if (msg.badge) state.badges[msg.uid] = msg.badge;
        else delete state.badges[msg.uid];
        state.online = state.online.map((u) => (u.uid === msg.uid ? { ...u, badge: msg.badge } : u));
        renderChat();
        renderPeople();
        renderMembers();
        renderContent();
        if (!$('profileCard').hidden && profileCardUid === msg.uid) renderProfileCard({ ...profileCardPerson, badge: msg.badge });
        break;
      }

      case 'settings': {
        if (msg.settings) state.settings = { ...state.settings, ...msg.settings };
        applyComposerLimits();
        renderContent();
        break;
      }

      case 'announcement': {
        showAnnouncement(msg.text);
        break;
      }

      case 'banned': {
        hideBoot();
        showScreen('auth');
        setAuthMessage(msg.reason ? `You have been banned: ${msg.reason}` : 'You have been banned from this console.', 'error');
        try { localStorage.removeItem(LS_TOKEN); localStorage.removeItem(LS_SESSION); } catch (_) {}
        break;
      }

      case 'admin-data': {
        adminState.data = msg;
        renderAdmin();
        break;
      }

      case 'admin-denied': {
        if ($('adminGateMsg')) {
          $('adminGateMsg').textContent = msg.message || 'Access denied.';
          $('adminGateMsg').className = 'admin__gate-msg is-error';
        }
        break;
      }

      case 'admin-toast': {
        toast(msg.message || 'Admin action applied.');
        break;
      }

      case 'admin-export': {
        const blob = new Blob([msg.json || '{}'], { type: 'application/json' });
        const href = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = href;
        a.download = 'crossroads-state-' + new Date().toISOString().slice(0, 10) + '.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(href), 5000);
        break;
      }

      case 'error':
        /* A rejection is almost always the reply to something just sent, so
           roll back the optimistic chat row instead of leaving a ghost. */
        if (optimisticTimers.size) {
          const [oldest] = optimisticTimers.keys();
          failOptimistic(oldest, msg.message || 'That message did not send.');
          break;
        }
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
    if (state.avatar && typeof profile.avatarGif === 'boolean') {
      AVATAR_GIF.set(state.avatar, profile.avatarGif);
    }
    state.avatarZoom = profile.avatarZoom || 100;
    state.avatarX = profile.avatarX == null ? 50 : profile.avatarX;
    state.avatarY = profile.avatarY == null ? 50 : profile.avatarY;
    state.theme = profile.theme || state.theme || 'ember';
    state.accent = profile.accent || '';
    state.background = profile.background || '';
    state.bgZoom = profile.bgZoom || 100;
    state.bgX = profile.bgX == null ? 50 : profile.bgX;
    state.bgY = profile.bgY == null ? 50 : profile.bgY;
    state.banner = profile.banner || '';
    state.bannerZoom = profile.bannerZoom || 100;
    state.bannerX = profile.bannerX == null ? 50 : profile.bannerX;
    state.bannerY = profile.bannerY == null ? 50 : profile.bannerY;
    if (profile.createdAt) state.createdAt = profile.createdAt;
    if (profile.usernameNextChangeAt !== undefined) {
      state.usernameNextChangeAt = Number(profile.usernameNextChangeAt) || 0;
    }
    state.completenessHidden = Boolean(profile.completenessHidden);
    if (STATUS_META[profile.status] && profile.status !== 'offline') state.status = profile.status;
    if (profile.device && profile.status !== 'offline') state.device = profile.device;

    applyTheme(state.theme, false);
    applyAccent(state.accent);
    syncColorUI();
    applyBackground(state.background, { zoom: state.bgZoom, x: state.bgX, y: state.bgY });
    syncBackgroundUI();
    paintAvatar($('meAvatar'), state.avatar, state.name, {
      zoom: state.avatarZoom,
      x: state.avatarX,
      y: state.avatarY,
    });
    $('meName').textContent = state.name;
    if ($('sessionUser')) $('sessionUser').textContent = state.username;
    if ($('sessionUid')) $('sessionUid').textContent = state.uid || '';
    /* The profile packet can land before the state packet; keep the Content
       composer honest about who is signed in. */
    if (String(state.username || '').trim().toLowerCase() === 'route') state.owner = true;
    applyContentLock();
    paintUsernameCooldown();
  }

  /* ───────────────────────────── screens ─────────────────────────────── */

  function showScreen(which) {
    document.documentElement.classList.remove('is-restoring');
    if (which !== 'app') hideBoot();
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
    setTimeout(() => $('messageInput') && $('messageInput').focus(), 120);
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
    $('setupDisplayCount').textContent = `${setupDisplay.value.length} / 10`;
    paintAvatar($('setupAvatar'), draftAvatar, setupDisplay.value || setupName.value, draftFrame);
  });

  $('pickAvatar').addEventListener('click', () => $('avatarFile').click());
  $('avatarFile').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const src = await prepareUpload(file, 1080, false, 1200 * 1024);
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

  const TAB_BRAND = {
    chatroom: { title: 'Crossroads - Chatroom', letter: 'C' },
    dms: { title: 'Crossroads - Direct Messages', letter: 'D' },
    submit: { title: 'Crossroads - Log Submit', letter: 'L' },
    doxes: { title: 'Crossroads - Doxes', letter: 'D' },
    content: { title: 'Crossroads - Content', letter: 'C' },
    members: { title: 'Crossroads - Members', letter: 'M' },
    settings: { title: 'Crossroads - Settings', letter: 'S' },
  };

  function setTabBrand(name) {
    const brand = TAB_BRAND[name] || TAB_BRAND.chatroom;
    document.title = brand.title;
    /* The tab icon is the same mark shown on the loading screen, so every tab
       keeps the Crossroads identity instead of a generated letter. */
    const icon = 'favicon-192.png';
    let link = document.querySelector('link[rel="icon"][data-tab-brand]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      link.type = 'image/png';
      link.setAttribute('data-tab-brand', '1');
      document.head.appendChild(link);
    }
    link.type = 'image/png';
    link.href = icon;
    document.querySelectorAll('link[rel="icon"]:not([data-tab-brand])').forEach((el) => {
      el.parentNode.removeChild(el);
    });
  }

  function activate(name) {
    currentTab = name;
    /* Remember the panel so a refresh, a new tab or a return visit lands on
     * the same place instead of always snapping back to the chatroom. */
    try {
      if (TAB_BRAND[name]) localStorage.setItem(LS_TAB, name);
    } catch (_) {
      /* storage can be unavailable in private mode; the tab still works */
    }
    setTabBrand(name);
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
    if (name === 'content') renderContent();
    if (name === 'dms') renderDms();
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

  /* Append a single new message when the DOM tail already matches the previous
     message. Returns false when a full re-render is required. */
  function appendChatMessage(m, prev) {
    if (messagesEl.querySelector('.messages__empty')) return false;
    const rows = messagesEl.querySelectorAll('.msg');
    if (prev) {
      const tail = rows[rows.length - 1];
      if (!tail || tail.dataset.id !== prev.id) return false;
    } else if (rows.length) {
      return false;
    }
    const GAP = 10 * 60 * 1000;
    if (!prev || m.at - prev.at >= GAP) {
      messagesEl.appendChild(buildTimeDivider(m.at));
      messagesEl.appendChild(buildMessage(m, false));
      return true;
    }
    const grouped = m.uid === prev.uid && m.at - prev.at < 5 * 60 * 1000;
    messagesEl.appendChild(buildMessage(m, grouped));
    /* keep the DOM bounded the same way state is */
    while (messagesEl.querySelectorAll('.msg').length > 400) {
      const first = messagesEl.firstElementChild;
      if (!first) break;
      if (first.classList.contains('msg-divider') && first.nextElementSibling) {
        first.nextElementSibling.remove();
      }
      first.remove();
    }
    return true;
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
    row.className = 'msg' + (grouped ? ' msg--grouped' : '') + (m.deleted ? ' msg--deleted' : '') + (m.pending ? ' msg--pending' : '');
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
      appendRichText(text, m.text);
    }

    if (m.reply && !m.deleted) {
      const quote = document.createElement('button');
      quote.type = 'button';
      quote.className = 'msg__reply';
      quote.title = 'Jump to the original message';

      const rail = document.createElement('span');
      rail.className = 'msg__reply-rail';
      rail.setAttribute('aria-hidden', 'true');

      const qAv = document.createElement('span');
      qAv.className = 'avatar avatar--xs msg__reply-avatar';
      paintAvatar(qAv, m.reply.avatar, m.reply.name || '?', {
        zoom: m.reply.avatarZoom,
        x: m.reply.avatarX,
        y: m.reply.avatarY,
      });

      const qBody = document.createElement('span');
      qBody.className = 'msg__reply-body';
      const qLabel = document.createElement('span');
      qLabel.className = 'msg__reply-label';
      qLabel.textContent = 'Replying to ';
      const qName = document.createElement('b');
      qName.className = 'msg__reply-name';
      qName.textContent = m.reply.name || 'Unknown';
      qLabel.appendChild(qName);
      const qText = document.createElement('span');
      qText.className = 'msg__reply-text';
      qText.textContent = stripMarkdown(m.reply.text) || (m.reply.mediaKind === 'file' ? m.reply.fileName || 'File attachment' : 'Message');
      qBody.append(qLabel, qText);

      quote.append(rail, qAv, qBody);

      if (m.reply.media) {
        const thumb = document.createElement('span');
        thumb.className = 'msg__reply-thumb';
        if (m.reply.mediaKind === 'file') {
          thumb.classList.add('is-file');
          thumb.textContent = (m.reply.fileName || 'File').slice(0, 18);
        } else if (m.reply.mediaKind === 'video') {
          thumb.classList.add('is-video');
          const v = document.createElement('video');
          v.src = m.reply.media;
          v.muted = true;
          v.playsInline = true;
          v.preload = 'metadata';
          thumb.appendChild(v);
        } else {
          const im = document.createElement('img');
          im.src = m.reply.media;
          im.alt = '';
          im.decoding = 'async';
          thumb.appendChild(im);
        }
        quote.appendChild(thumb);
      }

      const jump = document.createElement('span');
      jump.className = 'msg__reply-jump';
      jump.setAttribute('aria-hidden', 'true');
      jump.innerHTML = '<svg viewBox="0 0 16 16"><path d="M6 3l5 5-5 5"/></svg>';
      quote.appendChild(jump);

      quote.addEventListener('click', () => jumpToMessage(m.reply.id));
      body.append(head);
      /* Badge marks live on the profile and mini profile only — the message
       * line stays clean so a busy thread never turns into a row of chips. */
      body.append(quote, text);
    } else {
      body.append(head);
      body.append(text);
    }

    if (m.media && !m.deleted) {
      /* Stored media comes back as a `/blob/...` URL, so the explicit kind
       * recorded at send time is the reliable signal; fall back to sniffing. */
      const isVideo = m.mediaKind === 'video' || /^data:video\//i.test(m.media);
      if (m.mediaKind === 'file') {
        body.appendChild(buildFileCard(m));
      } else if (isVideo) {
        body.appendChild(buildVideoCard(m));
      } else {
        const img = document.createElement('img');
        img.className = 'msg__media';
        img.src = m.media;
        img.alt = 'Attachment from ' + m.name;
        img.loading = 'lazy';
        img.addEventListener('click', () => openLightbox(m.media));
        attachMediaMenu(img, m.media, m.fileName || mediaFileName(m.media, 'image.png'), { image: true });
        body.appendChild(img);
      }
    }

    if (!m.deleted) {
      const url = firstUrl(m.text || '');
      if (url) attachEmbed(body, url);
      if (state.username) {
        const ping = new RegExp('@' + state.username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![a-zA-Z0-9_.-])', 'i');
        if (ping.test(m.text || '')) row.classList.add('msg--mentioned');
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
        actionButton('delete', 'Delete message', '<path d="M2 4h12M6 4V2h4v2M4 4l1 10h6l1-10"/>', async (event) => {
          /* Shift-click is the shortcut: no confirmation, straight to delete.
             A plain click still asks, because deleting is one-way. */
          if (event && event.shiftKey) {
            send({ t: 'del', id: m.id });
            return;
          }
          const ok = await confirmDialog({
            title: 'Delete this message?',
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
    btn.title = kind === 'delete' ? label + ' \u2014 hold Shift to skip the prompt' : label;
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
    area.maxLength = 50;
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

  /* ── @mention autocomplete ── */
  const mentionPop = $('mentionPop');
  const mention = { active: false, start: 0, query: '', index: 0, items: [] };

  function closeMentionPop() {
    mention.active = false;
    mention.items = [];
    mention.index = 0;
    if (mentionPop) {
      mentionPop.hidden = true;
      mentionPop.textContent = '';
    }
  }

  function renderMentionPop() {
    if (!mentionPop) return;
    mentionPop.textContent = '';
    mention.items.forEach((u, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mention-pop__item' + (i === mention.index ? ' is-active' : '');
      const av = document.createElement('span');
      av.className = 'avatar avatar--xs';
      paintAvatar(av, u.avatar, u.name || u.username, { zoom: u.avatarZoom, x: u.avatarX, y: u.avatarY });
      const nm = document.createElement('span');
      nm.className = 'mention-pop__name';
      nm.textContent = u.name || u.username;
      const hd = document.createElement('span');
      hd.className = 'mention-pop__handle';
      hd.textContent = '@' + u.username;
      btn.append(av, nm, hd);
      btn.addEventListener('mousedown', (event) => {
        event.preventDefault();
        insertMention(u);
      });
      mentionPop.appendChild(btn);
    });
    mentionPop.hidden = false;
  }

  function updateMentionPop() {
    if (!mentionPop) return;
    const pos = input.selectionStart || 0;
    const upto = input.value.slice(0, pos);
    const match = /(^|\s)@([a-zA-Z0-9_.-]*)$/.exec(upto);
    if (!match) {
      closeMentionPop();
      return;
    }
    const query = match[2].toLowerCase();
    const items = state.online
      .filter((u) => u.uid !== state.uid)
      .filter((u) => {
        const un = (u.username || '').toLowerCase();
        const nm = (u.name || '').toLowerCase();
        return !query || un.startsWith(query) || nm.startsWith(query);
      })
      .slice(0, 6);
    if (!items.length) {
      closeMentionPop();
      return;
    }
    mention.active = true;
    mention.start = pos - match[2].length - 1;
    mention.query = query;
    mention.items = items;
    if (mention.index >= items.length) mention.index = 0;
    renderMentionPop();
  }

  function insertMention(u) {
    if (!u) return;
    const pos = input.selectionStart || input.value.length;
    const before = input.value.slice(0, mention.start);
    const after = input.value.slice(pos);
    const handle = '@' + u.username + ' ';
    input.value = before + handle + after;
    const caret = (before + handle).length;
    input.selectionStart = input.selectionEnd = caret;
    closeMentionPop();
    resizeInput();
    $('composerCount').textContent = `${input.value.length} / 50`;
    input.focus();
  }

  input.addEventListener('input', () => {
    resizeInput();
    $('composerCount').textContent = `${input.value.length} / 50`;
    updateMentionPop();
    if (input.value.trim()) sendTyping('chat');
  });

  input.addEventListener('click', updateMentionPop);

  input.addEventListener('blur', () => {
    setTimeout(closeMentionPop, 120);
  });

  input.addEventListener('keydown', (event) => {
    if (mention.active) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        mention.index = (mention.index + 1) % mention.items.length;
        renderMentionPop();
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        mention.index = (mention.index - 1 + mention.items.length) % mention.items.length;
        renderMentionPop();
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        insertMention(mention.items[mention.index]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMentionPop();
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && prefs.enter) {
      event.preventDefault();
      submitMessage();
    }
  });

  $('sendBtn').addEventListener('click', submitMessage);

  /* ── "/" focuses the composer from anywhere on the page ── */
  document.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
    const el = document.activeElement;
    const tag = el ? el.tagName : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (el && el.isContentEditable)) return;
    if ($('app').hidden) return;
    event.preventDefault();
    const dmsOpen = !$('panel-dms').hidden;
    if (dmsOpen && dmActive && !$('dmInput').disabled) {
      $('dmInput').focus();
    } else {
      activate('chatroom');
      input.focus();
    }
  });

  const replyBar = $('replyBar');

  function replySnippet(m) {
    if (m.text) return m.text.slice(0, 160);
    if (m.mediaKind === 'file') return m.fileName ? m.fileName : 'File attachment';
    if (m.mediaKind === 'video') return 'Video attachment';
    if (m.media) return 'Image attachment';
    return '';
  }

  function paintReplyThumb(el, media, kind, fileName) {
    if (!el) return;
    el.textContent = '';
    el.className = 'composer__reply-thumb';
    if (!media) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    if (kind === 'file') {
      el.classList.add('is-file');
      el.textContent = (fileName || 'File').slice(0, 18);
      return;
    }
    if (kind === 'video') {
      const v = document.createElement('video');
      v.src = media;
      v.muted = true;
      v.playsInline = true;
      v.preload = 'metadata';
      el.appendChild(v);
      return;
    }
    const img = document.createElement('img');
    img.src = media;
    img.alt = '';
    img.decoding = 'async';
    el.appendChild(img);
  }

  function startReply(m) {
    const snippet = replySnippet(m);
    replyTarget = {
      id: m.id,
      name: m.name,
      text: snippet,
      media: m.media || '',
      mediaKind: m.mediaKind || '',
      fileName: m.fileName || '',
      fileSize: m.fileSize || 0,
    };
    $('replyName').textContent = m.name;
    $('replyText').textContent = stripMarkdown(replyTarget.text) || 'Message';
    const av = $('replyAvatar');
    if (av) paintAvatar(av, m.avatar, m.name || '?', { zoom: m.avatarZoom, x: m.avatarX, y: m.avatarY });
    paintReplyThumb($('replyThumb'), replyTarget.media, replyTarget.mediaKind, replyTarget.fileName);
    replyBar.hidden = false;
    input.focus();
  }

  function clearReply() {
    replyTarget = null;
    replyBar.hidden = true;
    $('replyName').textContent = '';
    $('replyText').textContent = '';
    paintReplyThumb($('replyThumb'), '', '', '');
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

  /* ───────────────────────── optimistic send ─────────────────────────
     Waiting for the server echo made every message feel like it took half a
     second to appear. The row is now painted the instant you hit send and is
     swapped for the server's copy when it arrives (matched by `cid`). If the
     server rejects or never answers, the row is removed and the text is put
     back in the composer so nothing is silently lost. */

  const OPTIMISTIC_TIMEOUT = 20000;
  const optimisticTimers = new Map();

  function optimisticId(cid) {
    return 'tmp-' + cid;
  }

  function reconcileOptimistic(cid) {
    const entry = optimisticTimers.get(cid);
    if (entry) {
      clearTimeout(entry.timer);
      optimisticTimers.delete(cid);
    }
    const id = optimisticId(cid);
    const index = state.messages.findIndex((m) => m.id === id);
    if (index !== -1) state.messages.splice(index, 1);
    const row = messagesEl.querySelector(`[data-id="${id}"]`);
    if (row) row.remove();
  }

  function failOptimistic(cid, reason) {
    const pending = optimisticTimers.get(cid);
    reconcileOptimistic(cid);
    if (pending && pending.text && !input.value.trim()) {
      input.value = pending.text;
      resizeInput();
      $('composerCount').textContent = `${input.value.length} / 50`;
    }
    if (reason) toast(reason, 'error');
  }

  function optimisticMessage(cid, payload) {
    return {
      id: optimisticId(cid),
      cid,
      uid: state.uid,
      username: state.username,
      name: state.name || state.username,
      avatar: state.avatar || '',
      avatarZoom: state.avatarZoom || 100,
      avatarX: state.avatarX == null ? 50 : state.avatarX,
      avatarY: state.avatarY == null ? 50 : state.avatarY,
      text: payload.text,
      media: payload.media,
      mediaKind: payload.mediaKind,
      fileName: payload.fileName,
      fileSize: payload.fileSize,
      reply: payload.reply,
      at: Date.now(),
      editedAt: 0,
      deleted: false,
      deletedAt: 0,
      pending: true,
    };
  }

  function submitMessage() {
    const text = input.value.trim();
    if (!text && !pendingMedia) return;

    const cid = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const payload = {
      text,
      media: pendingMedia,
      mediaKind: pendingMediaKind,
      fileName: pendingFileName,
      fileSize: pendingFileSize,
      reply: replyTarget
        ? {
            id: replyTarget.id,
            name: replyTarget.name,
            text: replyTarget.text,
            media: replyTarget.media || '',
            mediaKind: replyTarget.mediaKind || '',
            fileName: replyTarget.fileName || '',
            fileSize: replyTarget.fileSize || 0,
          }
        : null,
    };

    if (
      !send({
        t: 'msg',
        cid,
        text,
        media: pendingMedia,
        mediaKind: pendingMediaKind,
        fileName: pendingFileName,
        fileSize: pendingFileSize,
        replyTo: replyTarget ? replyTarget.id : '',
      })
    )
      return;

    /* Paint it now, reconcile when the server answers. */
    const optimistic = optimisticMessage(cid, payload);
    const prev = state.messages[state.messages.length - 1];
    state.messages.push(optimistic);
    if (!appendChatMessage(optimistic, prev)) renderChat({ scroll: true });
    else if (nearBottom()) requestAnimationFrame(() => (messagesEl.scrollTop = messagesEl.scrollHeight));
    optimisticTimers.set(cid, {
      text,
      timer: setTimeout(() => {
        if (!optimisticTimers.has(cid)) return;
        failOptimistic(cid, 'That message did not send. It is back in the box.');
      }, OPTIMISTIC_TIMEOUT),
    });

    input.value = '';
    pendingMedia = '';
    pendingMediaKind = '';
    pendingFileName = '';
    pendingFileSize = 0;
    preview.hidden = true;
    previewImg.removeAttribute('src');
    preview.classList.remove('is-video');
    if ($('filePreview')) $('filePreview').hidden = true;
    clearReply();
    resizeInput();
    $('composerCount').textContent = '0 / 50';
  }

  if ($('attachBtn')) {
    $('attachBtn').addEventListener('click', (event) => {
      event.stopPropagation();
      toggleAttachMenu('attachMenu');
    });
  }
  document.querySelectorAll('#attachMenu [data-attach]').forEach((btn) => {
    btn.addEventListener('click', () => {
      hideAttachMenus();
      const kind = btn.dataset.attach;
      const input = kind === 'image' ? $('mediaFileImage') : kind === 'gif' ? $('mediaFileGif') : $('mediaFileAny');
      if (input) input.click();
    });
  });

  ['mediaFileImage', 'mediaFileGif', 'mediaFileAny'].forEach((id) => {
    const field = $(id);
    if (!field) return;
    field.addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file) return;
      try {
        if (file.type === 'image/gif') {
          if (file.size > MAX_UPLOAD_BYTES) throw new Error('That GIF is larger than 25 MB.');
          pendingMedia = await readDataUrl(file);
          pendingMediaKind = 'image';
          pendingFileName = file.name;
          pendingFileSize = file.size;
        } else if (file.type.startsWith('image/')) {
          pendingMedia = await prepareUpload(file, 1920, false, 1500 * 1024);
          pendingMediaKind = 'image';
          pendingFileName = file.name;
          pendingFileSize = file.size;
        } else {
          if (file.size > MAX_FILE_BYTES) throw new Error('That file is larger than 250 MB.');
          toast('Uploading ' + file.name + '…');
          const up = await uploadFile(file);
          pendingMedia = up.url;
          pendingMediaKind = up.kind === 'video' ? 'video' : 'file';
          pendingFileName = up.name;
          pendingFileSize = up.size;
        }
        showChatAttachmentPreview();
        toast('Attachment ready — press Send.');
      } catch (err) {
        toast(err.message || 'That file could not be attached.', 'error');
      }
    });
  });

  if ($('mediaClear')) {
    $('mediaClear').addEventListener('click', () => {
      pendingMedia = '';
      pendingMediaKind = '';
      pendingFileName = '';
      pendingFileSize = 0;
      showChatAttachmentPreview();
    });
  }

  if ($('filePreviewClear')) {
    $('filePreviewClear').addEventListener('click', () => {
      pendingMedia = '';
      pendingMediaKind = '';
      pendingFileName = '';
      pendingFileSize = 0;
      showChatAttachmentPreview();
    });
  }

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
      dot.className = 'person__dot person__dot--status';
      paintStatus(dot, u.status || 'online');
      const dev = deviceBadge(u.device, u.status);
      li.append(av, name, dev, dot);
      li.addEventListener('click', () => openProfileCard(u));
      list.appendChild(li);
    });
    $('onlineCount').textContent = String(state.online.length);
  }

  /* Rebuilding the member list is the single most expensive thing that used to
     happen on every chat message. The roster only changes when someone joins,
     leaves, renames or changes picture, so a cheap signature lets the common
     case (a message arriving) skip the rebuild entirely. */
  let membersSignature = '';

  function renderMembers() {
    const list = $('memberList');
    const signature = state.online
      .map((u) => [u.uid, u.name, u.username, u.avatar, u.avatarZoom, u.avatarX, u.avatarY, u.status, u.device, u.badge].join('~'))
      .join('|');
    if (signature === membersSignature && list.childElementCount) {
      $('membersPill').textContent = `${state.online.length} online`;
      return;
    }
    membersSignature = signature;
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
      const dev = deviceBadge(u.device, u.status);
      if (!dev.hidden) meta.appendChild(dev);
      if (u.uid === state.uid) {
        const you = document.createElement('span');
        you.className = 'member__you';
        you.textContent = 'you';
        meta.appendChild(you);
      }
      info.append(name, meta);
      const dot = document.createElement('span');
      dot.className = 'person__dot person__dot--status';
      paintStatus(dot, u.status || 'online');
      card.append(av, info, dot);
      card.addEventListener('click', () => openProfileCard(u));
      list.appendChild(card);
    });

    $('membersPill').textContent = `${state.online.length} online`;
  }

  /* ─────────────────────────────── doxes ─────────────────────────────── */

  /* ══════════════════════════════════════════════════════════════════════
     DIRECT MESSAGES
     ══════════════════════════════════════════════════════════════════════ */

  const dmMessagesEl = $('dmMessages');

  function dmPeerId(m) {
    if (!m) return '';
    return m.from === state.uid ? m.to : m.from;
  }

  function peerFromMessage(m) {
    const uidValue = dmPeerId(m);
    return {
      uid: uidValue,
      name: m.from === state.uid ? m.toName : m.fromName,
      username: m.from === state.uid ? m.toUsername : m.fromUsername,
      avatar: m.from === state.uid ? m.toAvatar : m.fromAvatar,
      avatarZoom: m.from === state.uid ? m.toAvatarZoom : m.fromAvatarZoom,
      avatarX: m.from === state.uid ? m.toAvatarX : m.fromAvatarX,
      avatarY: m.from === state.uid ? m.toAvatarY : m.fromAvatarY,
    };
  }

  function dmPeerInfo(uidValue) {
    if (!uidValue) return { uid: '', name: 'Unknown', username: 'unknown', avatar: '' };
    const live = findMember(uidValue);
    if (live) {
      dmPeerCache[uidValue] = { ...(dmPeerCache[uidValue] || {}), ...live };
      return dmPeerCache[uidValue];
    }
    if (dmPeerCache[uidValue]) return dmPeerCache[uidValue];
    const last = [...state.dms].reverse().find((m) => dmPeerId(m) === uidValue);
    if (last) {
      const p = peerFromMessage(last);
      dmPeerCache[uidValue] = p;
      return p;
    }
    return { uid: uidValue, name: uidValue.slice(0, 6), username: uidValue.slice(0, 6), avatar: '' };
  }

  function ensurePeer(uidValue) {
    if (!uidValue) return Promise.resolve(null);
    const live = findMember(uidValue);
    if (live) return Promise.resolve(live);
    return fetch('/api/profile/' + encodeURIComponent(uidValue), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((fresh) => {
        if (fresh) {
          dmPeerCache[uidValue] = { ...(dmPeerCache[uidValue] || {}), ...fresh, uid: uidValue };
          if (dmActive === uidValue) renderDmThread();
          renderDms();
        }
        return fresh;
      })
      .catch(() => null);
  }

  function dmConversations() {
    const map = new Map();
    state.dms.forEach((m) => {
      if (!m || m.deleted) return;
      const peer = dmPeerId(m);
      if (!peer) return;
      const existing = map.get(peer);
      if (!existing || (m.at || 0) > (existing.at || 0)) map.set(peer, m);
    });
    /* Keep explicitly-opened but still-empty conversations visible. */
    dmOpen.forEach((uidValue) => {
      if (uidValue && !map.has(uidValue)) map.set(uidValue, null);
    });
    return [...map.entries()]
      .map(([uidValue, last]) => ({ uid: uidValue, last }))
      .sort((a, b) => ((b.last && b.last.at) || 0) - ((a.last && a.last.at) || 0));
  }

  function dmPreview(m) {
    if (!m) return 'No messages yet';
    if (m.deleted) return 'Message deleted';
    const text = stripMarkdown((m.text || '').trim()).replace(/\s+/g, ' ').trim();
    if (text) return text;
    if (m.media) return m.mediaKind === 'video' ? 'Video attachment' : 'Image attachment';
    return 'No messages yet';
  }

  function dmShortTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) {
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    const diff = (now - d) / 86400000;
    if (diff < 7) return d.toLocaleDateString([], { weekday: 'short' });
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  function dmDayLabel(ts) {
    const d = new Date(ts);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return 'Today';
    const y = new Date(now.getTime() - 86400000);
    if (d.toDateString() === y.toDateString()) return 'Yesterday';
    return d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  }

  function renderDms() {
    const list = $('dmList');
    if (!list) return;
    const query = (($('dmSearch') && $('dmSearch').value) || '').trim().toLowerCase();
    list.textContent = '';

    const convos = dmConversations().filter((c) => {
      if (!query) return true;
      const p = dmPeerInfo(c.uid);
      return (
        (p.name || '').toLowerCase().includes(query) ||
        (p.username || '').toLowerCase().includes(query)
      );
    });

    if (!convos.length) {
      const empty = document.createElement('li');
      empty.className = 'dm__list-empty';
      empty.textContent = query ? 'No conversations match.' : 'No conversations yet — start one.';
      list.appendChild(empty);
    }

    convos.forEach((c) => {
      const peer = dmPeerInfo(c.uid);
      const li = document.createElement('li');
      li.className = 'dm__item' + (c.uid === dmActive ? ' is-active' : '') + (isBlocked(c.uid) ? ' is-blocked' : '');
      li.dataset.uid = c.uid;

      const av = document.createElement('span');
      av.className = 'avatar avatar--sm dm__item-avatar';
      paintAvatar(av, peer.avatar, peer.name || peer.username || '?', {
        zoom: peer.avatarZoom,
        x: peer.avatarX,
        y: peer.avatarY,
      });

      const body = document.createElement('span');
      body.className = 'dm__item-body';
      const top = document.createElement('span');
      top.className = 'dm__item-top';
      const name = document.createElement('span');
      name.className = 'dm__item-name';
      name.textContent = peer.name || peer.username || 'Unknown';
      const time = document.createElement('span');
      time.className = 'dm__item-time';
      time.textContent = c.last ? dmShortTime(c.last.at) : '';
      top.append(name, time);

      const bottom = document.createElement('span');
      bottom.className = 'dm__item-bottom';
      const previewEl = document.createElement('span');
      previewEl.className = 'dm__item-preview';
      previewEl.textContent = dmPreview(c.last);
      bottom.appendChild(previewEl);
      if (isBlocked(c.uid)) {
        const blockedTag = document.createElement('span');
        blockedTag.className = 'dm__item-blocked';
        blockedTag.textContent = 'blocked';
        bottom.appendChild(blockedTag);
      }
      const unread = dmUnread[c.uid] || 0;
      if (unread) {
        const badge = document.createElement('span');
        badge.className = 'dm__item-unread';
        badge.textContent = unread > 9 ? '9+' : String(unread);
        bottom.appendChild(badge);
      }

      body.append(top, bottom);
      li.append(av, body);

      li.addEventListener('click', () => openDm(c.uid));
      li.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        openDmContextMenu(c.uid, event.clientX, event.clientY);
      });

      list.appendChild(li);
    });

    renderPending();
    updateCounts();
  }

  const pendingFetched = new Set();

  function pendingFriends() {
    return Object.entries(state.friends || {})
      .filter(([, edge]) => edge && (edge.status === 'in' || edge.status === 'out'))
      .sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
  }

  function renderPending() {
    const wrap = $('dmPending');
    const list = $('dmPendingList');
    if (!wrap || !list) return;
    const items = pendingFriends();
    list.textContent = '';
    if (!items.length) {
      wrap.hidden = true;
      if ($('dmPendingCount')) $('dmPendingCount').textContent = '0';
      return;
    }
    wrap.hidden = false;
    if ($('dmPendingCount')) $('dmPendingCount').textContent = String(items.length);

    items.forEach(([uidValue, edge]) => {
      const peer = dmPeerInfo(uidValue);
      if (!pendingFetched.has(uidValue) && (!peer.username || peer.username === uidValue.slice(0, 6))) {
        pendingFetched.add(uidValue);
        ensurePeer(uidValue);
      }

      const li = document.createElement('li');
      li.className = 'dm__pending-item';
      li.dataset.uid = uidValue;

      const av = document.createElement('span');
      av.className = 'avatar avatar--xs dm__pending-avatar';
      paintAvatar(av, peer.avatar, peer.name || peer.username || '?', {
        zoom: peer.avatarZoom,
        x: peer.avatarX,
        y: peer.avatarY,
      });

      const body = document.createElement('span');
      body.className = 'dm__pending-body';
      const name = document.createElement('span');
      name.className = 'dm__pending-name';
      name.textContent = peer.name || peer.username || 'Unknown';
      const meta = document.createElement('span');
      meta.className = 'dm__pending-meta';
      meta.textContent = edge.status === 'in' ? 'wants to be friends' : 'request sent';
      body.append(name, meta);

      const actions = document.createElement('span');
      actions.className = 'dm__pending-actions';

      if (edge.status === 'in') {
        const accept = document.createElement('button');
        accept.type = 'button';
        accept.className = 'dm__pending-btn is-accept';
        accept.textContent = 'Accept';
        accept.addEventListener('click', (event) => {
          event.stopPropagation();
          send({ t: 'friend', uid: uidValue, action: 'accept' });
          toast('You and ' + (peer.name || peer.username) + ' are now friends.');
        });
        const decline = document.createElement('button');
        decline.type = 'button';
        decline.className = 'dm__pending-btn';
        decline.textContent = 'Decline';
        decline.addEventListener('click', (event) => {
          event.stopPropagation();
          send({ t: 'friend', uid: uidValue, action: 'decline' });
        });
        actions.append(accept, decline);
      } else {
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'dm__pending-btn';
        cancel.textContent = 'Cancel';
        cancel.addEventListener('click', (event) => {
          event.stopPropagation();
          send({ t: 'friend', uid: uidValue, action: 'remove' });
        });
        actions.appendChild(cancel);
      }

      li.append(av, body, actions);
      li.addEventListener('click', () => openProfileCard({ uid: uidValue, ...peer }));
      list.appendChild(li);
    });
  }

  function openDm(uidValue) {
    if (!uidValue) return;
    dmActive = uidValue;
    dmUnread[uidValue] = 0;
    saveDmState();
    if (!dmOpen.includes(uidValue)) {
      dmOpen.push(uidValue);
      saveDmState();
    }
    activate('dms');
    $('dmEmpty').hidden = true;
    $('dmThread').hidden = false;
    renderDms();
    renderDmThread({ scroll: true });
    ensurePeer(uidValue);
    setTimeout(() => $('dmInput') && $('dmInput').focus(), 60);
  }

  function closeDm(uidValue) {
    const target = uidValue || dmActive;
    if (!target) return;
    dmOpen = dmOpen.filter((v) => v !== target);
    delete dmUnread[target];
    saveDmState();
    if (dmActive === target) {
      dmActive = '';
      clearDmReply();
      $('dmThread').hidden = true;
      $('dmEmpty').hidden = false;
    }
    renderDms();
    toast('Conversation closed.');
  }

  function isBlocked(uidValue) {
    return Array.isArray(state.blocks) && state.blocks.includes(uidValue);
  }

  function blockPeer(uidValue) {
    if (!uidValue) return;
    const blocked = isBlocked(uidValue);
    send({ t: 'dm-block', uid: uidValue, blocked: !blocked });
    toast(blocked ? 'Member unblocked.' : 'Member blocked.');
  }

  function dmMessageLabel(m) {
    if ((m.text || '').trim()) return stripMarkdown(m.text);
    if (m.mediaKind === 'file') return 'File attachment';
    if (m.mediaKind === 'video') return 'Video attachment';
    if (m.media) return 'Image attachment';
    return 'Message';
  }

  function scheduleDmRemoval(id, deletedAt) {
    const wait = Math.max(0, deletedAt + DM_TOMBSTONE_MS - Date.now());
    setTimeout(() => {
      const before = state.dms.length;
      state.dms = state.dms.filter((m) => m.id !== id);
      if (state.dms.length !== before) {
        renderDms();
        renderDmThread({ scroll: false });
      }
    }, wait + 150);
  }

  /* Keep the tombstone countdown honest without re-rendering the thread. */
  setInterval(() => {
    const nodes = dmMessagesEl.querySelectorAll('.dm__msg-gone-timer');
    if (!nodes.length) return;
    const now = Date.now();
    nodes.forEach((el) => {
      const until = Number(el.dataset.until) || 0;
      const left = Math.max(0, Math.ceil((until - now) / 1000));
      el.textContent = left > 0 ? 'Removing in ' + left + 's' : 'Removing\u2026';
    });
  }, 1000);

  function scrollToDmMessage(id) {    const target = dmMessagesEl.querySelector('[data-id="' + id + '"]');
    if (!target) return;
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    target.classList.remove('is-flash');
    void target.offsetWidth;
    target.classList.add('is-flash');
    setTimeout(() => target.classList.remove('is-flash'), 1400);
  }

  function setDmReply(id) {
    const m = state.dms.find((x) => x.id === id);
    if (!m || !dmActive) return;
    dmReplyTo = id;
    const peer = dmPeerInfo(dmActive);
    const chip = $('dmReplyChip');
    if (!chip) return;
    $('dmReplyName').textContent = m.from === state.uid ? 'yourself' : peer.name || peer.username || 'this member';
    $('dmReplyPreview').textContent = dmMessageLabel(m).slice(0, 140);
    chip.hidden = false;
    const field = $('dmInput');
    if (field && !field.disabled) field.focus();
  }

  function clearDmReply() {
    dmReplyTo = '';
    const chip = $('dmReplyChip');
    if (chip) chip.hidden = true;
  }

  function startDmEdit(row, m) {
    const body = row.querySelector('.dm__msg-body');
    if (!body || body.querySelector('.dm__edit')) return;
    const original = body.querySelector('.dm__msg-text');
    const wrap = document.createElement('div');
    wrap.className = 'dm__edit';
    const area = document.createElement('textarea');
    area.className = 'dm__edit-area';
    area.value = m.text || '';
    area.maxLength = 50;
    area.rows = 1;
    const bar = document.createElement('div');
    bar.className = 'dm__edit-bar';
    const hint = document.createElement('span');
    hint.className = 'dm__edit-hint';
    hint.textContent = 'Enter to save \u00b7 Esc to cancel';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'dm__edit-btn';
    cancel.textContent = 'Cancel';
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'dm__edit-btn dm__edit-btn--save';
    save.textContent = 'Save';

    const close = () => {
      wrap.remove();
      if (original) original.hidden = false;
    };
    const commit = () => {
      const value = area.value.trim();
      if (!value && !m.media) {
        toast('Message cannot be empty.', 'error');
        area.focus();
        return;
      }
      if (value === (m.text || '')) {
        close();
        return;
      }
      m.text = value;
      m.editedAt = Date.now();
      send({ t: 'dm-edit', id: m.id, text: value });
      close();
      renderDmThread({ scroll: false });
    };

    cancel.addEventListener('click', close);
    save.addEventListener('click', commit);
    area.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        commit();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    });
    area.addEventListener('input', () => {
      area.style.height = 'auto';
      area.style.height = Math.min(area.scrollHeight, 160) + 'px';
    });

    bar.append(hint, cancel, save);
    wrap.append(area, bar);
    if (original) original.hidden = true;
    body.insertBefore(wrap, original ? original.nextSibling : body.firstChild);
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  }

  function buildDmReply(reply) {
    const quote = document.createElement('button');
    quote.type = 'button';
    quote.className = 'dm__quote';
    const bar = document.createElement('span');
    bar.className = 'dm__quote-bar';
    bar.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.className = 'dm__quote-text';
    const who = document.createElement('b');
    who.className = 'dm__quote-name';
    who.textContent = reply.name || reply.username || 'Member';
    const line = document.createElement('span');
    line.className = 'dm__quote-line';
    line.textContent = (stripMarkdown(reply.text) || dmMessageLabel(reply) || '').slice(0, 160);
    text.append(who, line);
    quote.append(bar, text);
    quote.title = 'Jump to the quoted message';
    quote.addEventListener('click', () => scrollToDmMessage(reply.id));
    return quote;
  }

  function renderDmThread(opts) {
    const options = opts || {};
    if (!dmActive) return;
    /* Drop tombstones whose minute is up, even if the removal frame was
       missed while the tab was reloading. */
    const staleDm = state.dms.filter(
      (m) => m.deleted && m.deletedAt && Date.now() - m.deletedAt >= DM_TOMBSTONE_MS
    );
    if (staleDm.length) {
      const staleIds = new Set(staleDm.map((m) => m.id));
      state.dms = state.dms.filter((m) => !staleIds.has(m.id));
    }
    const keepScroll = dmMessagesEl.scrollTop;
    const peer = dmPeerInfo(dmActive);
    paintAvatar($('dmPeerAvatar'), peer.avatar, peer.name || peer.username || '?', {
      zoom: peer.avatarZoom,
      x: peer.avatarX,
      y: peer.avatarY,
    });
    $('dmPeerName').textContent = peer.name || peer.username || 'Unknown';
    $('dmPeerHandle').textContent = '@' + (peer.username || 'unknown');

    const online = Boolean(findMember(dmActive));
    const status = $('dmPeerStatus');
    status.textContent = '';
    const dot = document.createElement('span');
    dot.className = 'dot' + (online ? '' : ' dot--soft');
    status.appendChild(dot);
    status.appendChild(document.createTextNode(online ? 'Online now' : 'Offline'));
    status.classList.toggle('is-online', online);

    const blocked = isBlocked(dmActive);
    $('dmBlockBtn').textContent = blocked ? 'Unblock' : 'Block';
    $('dmBlockBtn').classList.toggle('is-danger', !blocked);
    $('dmInput').disabled = blocked;
    $('dmSend').disabled = blocked;
    $('dmInput').placeholder = blocked ? 'You blocked this member' : 'Message\u2026';
    if (blocked) clearDmReply();

    dmMessagesEl.textContent = '';
    const thread = state.dms
      .filter((m) => dmPeerId(m) === dmActive)
      .sort((a, b) => (a.at || 0) - (b.at || 0));

    if (!thread.length) {
      const empty = document.createElement('div');
      empty.className = 'dm__thread-empty';
      empty.textContent = 'No messages yet. Say hello to ' + (peer.name || peer.username) + '.';
      dmMessagesEl.appendChild(empty);
    }

    let lastDay = '';
    let prev = null;
    thread.forEach((m) => {
      const day = dmDayLabel(m.at);
      if (day !== lastDay) {
        lastDay = day;
        prev = null;
        const divider = document.createElement('div');
        divider.className = 'dm__day';
        divider.textContent = day;
        dmMessagesEl.appendChild(divider);
      }
      const grouped = Boolean(
        prev && prev.from === m.from && !prev.deleted && !m.deleted && (m.at || 0) - (prev.at || 0) < 5 * 60 * 1000
      );
      dmMessagesEl.appendChild(buildDmMessage(m, peer, { grouped }));
      prev = m;
    });

    if (options.scroll) {
      requestAnimationFrame(() => {
        dmMessagesEl.scrollTop = dmMessagesEl.scrollHeight;
      });
    } else {
      dmMessagesEl.scrollTop = keepScroll;
    }
  }

  function buildDmMessage(m, peer, opts) {
    const options = opts || {};
    const mine = m.from === state.uid;
    const row = document.createElement('div');
    row.className = 'dm__msg' + (mine ? ' dm__msg--mine' : '') + (options.grouped ? ' dm__msg--cont' : '');
    row.dataset.id = m.id;

    const av = document.createElement('span');
    av.className = 'avatar avatar--xs dm__msg-avatar';
    const who = mine
      ? { avatar: state.avatar, name: state.name, avatarZoom: state.avatarZoom, avatarX: state.avatarX, avatarY: state.avatarY }
      : peer;
    paintAvatar(av, who.avatar, who.name || who.username || '?', {
      zoom: who.avatarZoom,
      x: who.avatarX,
      y: who.avatarY,
    });

    const body = document.createElement('div');
    body.className = 'dm__msg-body';

    const head = document.createElement('div');
    head.className = 'dm__msg-head';
    const name = document.createElement('span');
    name.className = 'dm__msg-name';
    name.textContent = mine ? 'You' : (peer.name || peer.username || 'Unknown');
    const time = document.createElement('span');
    time.className = 'dm__msg-time';
    time.textContent = timeOf(m.at) + (m.editedAt ? ' \u00b7 edited' : '');
    head.append(name, time);
    body.appendChild(head);

    if (m.deleted) {
      const gone = document.createElement('div');
      gone.className = 'dm__msg-text is-deleted';
      gone.textContent = 'This message was deleted.';
      const left = m.deletedAt ? Math.max(0, m.deletedAt + DM_TOMBSTONE_MS - Date.now()) : 0;
      if (left > 0) {
        const timer = document.createElement('span');
        timer.className = 'dm__msg-gone-timer';
        timer.dataset.until = String(m.deletedAt + DM_TOMBSTONE_MS);
        timer.textContent = 'Removing in ' + Math.max(1, Math.ceil(left / 1000)) + 's';
        gone.appendChild(timer);
      }
      body.appendChild(gone);
    } else {
      if (m.reply) body.appendChild(buildDmReply(m.reply));
      if ((m.text || '').trim()) {
        const text = document.createElement('div');
        text.className = 'dm__msg-text';
        appendRichText(text, m.text);
        body.appendChild(text);
      }
      if (m.media && state.dmPrefs.media === false) {
        const hidden = document.createElement('button');
        hidden.type = 'button';
        hidden.className = 'dm__msg-hiddenmedia';
        hidden.textContent = 'Media hidden \u2014 click to load';
        hidden.addEventListener('click', () => {
          state.dmPrefs.media = true;
          renderDmThread({ scroll: false });
        });
        body.appendChild(hidden);
      } else if (m.media) {
        const isVideo = m.mediaKind === 'video' || /^data:video\//i.test(m.media);
        if (m.mediaKind === 'file') {
          body.appendChild(buildFileCard(m, 'filecard--dm'));
        } else if (isVideo) {
          body.appendChild(buildVideoCard(m));
        } else {
          const img = document.createElement('img');
          img.className = 'dm__msg-media';
          img.src = m.media;
          img.alt = 'Attachment';
          img.loading = 'lazy';
          img.addEventListener('click', () => openLightbox(m.media));
          attachMediaMenu(img, m.media, m.fileName || mediaFileName(m.media, 'image.png'), { image: true });
          body.appendChild(img);
        }
      }
      const url = firstUrl(m.text || '');
      if (url && state.dmPrefs.embeds !== false) attachEmbed(body, url);
    }

    row.append(av, body);

    if (!m.deleted) {
      const actions = document.createElement('div');
      actions.className = 'dm__msg-actions';

      const replyBtn = document.createElement('button');
      replyBtn.type = 'button';
      replyBtn.className = 'dm__msg-act';
      replyBtn.textContent = 'Reply';
      replyBtn.title = 'Reply to this message';
      replyBtn.addEventListener('click', () => setDmReply(m.id));
      actions.appendChild(replyBtn);

      if (mine) {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'dm__msg-act';
        editBtn.textContent = 'Edit';
        editBtn.title = 'Edit this message';
        editBtn.addEventListener('click', () => startDmEdit(row, m));
        actions.appendChild(editBtn);

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'dm__msg-act dm__msg-act--danger';
        del.textContent = 'Delete';
        del.title = 'Delete this message';
        del.addEventListener('click', async () => {
          const ok = await confirmDialog({
            title: 'Delete this message?',
            text: 'It will be removed for both of you within a minute.',
            detail: 'The other member will see that a message was deleted until it disappears.',
            okLabel: 'Delete',
            danger: true,
          });
          if (ok) send({ t: 'dm-del', id: m.id });
        });
        actions.appendChild(del);
      }

      row.appendChild(actions);
    }

    return row;
  }

  function sendDm() {
    const field = $('dmInput');
    if (!field || !dmActive) return;
    const text = field.value.trim();
    if (!text && !pendingDmMedia) return;
    if (isBlocked(dmActive)) {
      toast('You blocked this member. Unblock to send messages.', 'error');
      return;
    }
    const payload = {
      t: 'dm',
      to: dmActive,
      text,
      media: pendingDmMedia,
      mediaKind: pendingDmMediaKind,
      fileName: pendingDmFileName,
      fileSize: pendingDmFileSize,
    };
    if (dmReplyTo) payload.replyTo = dmReplyTo;
    if (!send(payload)) return;
    field.value = '';
    pendingDmMedia = '';
    pendingDmMediaKind = '';
    pendingDmFileName = '';
    pendingDmFileSize = 0;
    clearDmReply();
    if ($('dmFilePreview')) $('dmFilePreview').hidden = true;
    $('dmCount').textContent = '0 / 50';
    field.style.height = 'auto';
    renderDmThread({ scroll: true });
  }

  /* ── new message picker ── */

  /* ── attachments ── */

  const MAX_FILE_BYTES = 250 * 1024 * 1024;

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  function formatDuration(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return m + ':' + String(s).padStart(2, '0');
  }

  function uploadFile(file) {
    const url =
      '/api/upload?name=' +
      encodeURIComponent(file.name || 'file') +
      '&type=' +
      encodeURIComponent(file.type || 'application/octet-stream');
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    }).then((res) =>
      res
        .json()
        .catch(() => ({}))
        .then((data) => {
          if (!res.ok || !data.ok) throw new Error(data.error || 'That file could not be uploaded.');
          return data;
        })
    );
  }

  function hideAttachMenus() {
    ['attachMenu', 'dmAttachMenu'].forEach((id) => {
      const menu = $(id);
      if (menu) menu.hidden = true;
    });
  }

  function toggleAttachMenu(id) {
    const menu = $(id);
    if (!menu) return;
    const wasOpen = !menu.hidden;
    hideAttachMenus();
    menu.hidden = wasOpen;
  }

  function showChatAttachmentPreview() {
    const preview = $('mediaPreview');
    const img = $('mediaPreviewImg');
    const card = $('filePreview');
    if (!preview || !img || !card) return;
    let video = $('mediaPreviewVideo');
    if (!video) {
      video = document.createElement('video');
      video.id = 'mediaPreviewVideo';
      video.className = 'composer__preview-video';
      video.muted = true;
      video.playsInline = true;
      video.loop = true;
      video.autoplay = true;
      preview.insertBefore(video, preview.firstChild);
    }
    if (!pendingMedia) {
      preview.hidden = true;
      card.hidden = true;
      img.hidden = false;
      img.removeAttribute('src');
      video.hidden = true;
      video.removeAttribute('src');
      preview.classList.remove('is-video');
      return;
    }
    if (pendingMediaKind === 'image') {
      video.hidden = true;
      video.removeAttribute('src');
      img.hidden = false;
      img.src = pendingMedia;
      preview.hidden = false;
      card.hidden = true;
      preview.classList.remove('is-video');
      return;
    }
    if (pendingMediaKind === 'video') {
      img.hidden = true;
      img.removeAttribute('src');
      video.hidden = false;
      video.src = pendingMedia;
      preview.hidden = false;
      card.hidden = true;
      preview.classList.add('is-video');
      return;
    }
    preview.hidden = true;
    video.hidden = true;
    video.removeAttribute('src');
    card.hidden = false;
    $('filePreviewName').textContent = pendingFileName || 'File';
    $('filePreviewMeta').textContent =
      'File' +
      (pendingFileSize ? ' \u00b7 ' + formatBytes(pendingFileSize) : '') +
      ' \u00b7 ready to send';
  }

  function showDmAttachmentPreview() {
    const card = $('dmFilePreview');
    if (!card) return;
    if (!pendingDmMedia) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    $('dmFilePreviewName').textContent =
      pendingDmFileName || (pendingDmMediaKind === 'video' ? 'Video' : pendingDmMediaKind === 'image' ? 'Image' : 'File');
    $('dmFilePreviewMeta').textContent =
      (pendingDmMediaKind === 'video' ? 'Video' : pendingDmMediaKind === 'image' ? 'Image' : 'File') +
      (pendingDmFileSize ? ' · ' + formatBytes(pendingDmFileSize) : '') +
      ' · ready to send';
  }

  function downloadAttachment(url, name) {
    if (!url) return;
    fetch(url, { cache: 'force-cache' })
      .then((res) => res.blob())
      .then((blob) => {
        const href = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = href;
        a.download = name || 'attachment';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(href), 5000);
      })
      .catch(() => {
        const a = document.createElement('a');
        a.href = url;
        a.download = name || 'attachment';
        a.target = '_blank';
        a.rel = 'noopener';
        a.click();
      });
  }

  function buildFileCard(m, extraClass) {
    const card = document.createElement('div');
    card.className = 'filecard filecard--msg' + (extraClass ? ' ' + extraClass : '');
    const body = document.createElement('div');
    body.className = 'filecard__body';
    const name = document.createElement('span');
    name.className = 'filecard__name';
    name.textContent = m.fileName || 'Attachment';
    const meta = document.createElement('span');
    meta.className = 'filecard__meta';
    const ext = (m.fileName || '').includes('.') ? (m.fileName || '').split('.').pop().toUpperCase() : 'FILE';
    meta.textContent = ext + (m.fileSize ? ' · ' + formatBytes(m.fileSize) : '');
    body.append(name, meta);
    const dl = document.createElement('button');
    dl.type = 'button';
    dl.className = 'filecard__dl';
    dl.textContent = 'Download';
    dl.addEventListener('click', () => downloadAttachment(m.media, m.fileName || 'attachment'));
    card.append(body, dl);
    return card;
  }

  function buildVideoCard(m) {
    const wrap = document.createElement('div');
    wrap.className = 'videocard';
    const video = document.createElement('video');
    video.src = m.media;
    video.playsInline = true;
    video.preload = 'metadata';
    video.setAttribute('aria-label', 'Video attachment');
    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'videocard__play';
    play.setAttribute('aria-label', 'Play video');
    const playLabel = document.createElement('span');
    playLabel.textContent = 'Play';
    play.appendChild(playLabel);
    const bar = document.createElement('div');
    bar.className = 'videocard__bar';
    const time = document.createElement('span');
    time.className = 'videocard__time';
    time.textContent = '0:00';
    const dl = document.createElement('button');
    dl.type = 'button';
    dl.className = 'videocard__dl';
    dl.textContent = 'Download';
    dl.addEventListener('click', () => downloadAttachment(m.media, m.fileName || 'video.mp4'));
    bar.append(time, dl);
    wrap.append(video, play, bar);
    attachMediaMenu(video, m.media, m.fileName || mediaFileName(m.media, 'video.mp4'));
    attachMediaMenu(wrap, m.media, m.fileName || mediaFileName(m.media, 'video.mp4'));

    video.addEventListener('loadedmetadata', () => {
      time.textContent = formatDuration(video.duration);
    });
    play.addEventListener('click', () => {
      wrap.classList.add('is-playing');
      video.controls = true;
      video.play().catch(() => {});
    });
    video.addEventListener('pause', () => {
      if (video.currentTime === 0) wrap.classList.remove('is-playing');
    });
    return wrap;
  }

  /* ── direct message settings ── */

  function syncDmSettings() {
    Object.keys(state.dmPrefs || {}).forEach((key) => {
      const el = document.querySelector('[data-pref="' + key + '"]');
      if (el) el.checked = !!state.dmPrefs[key];
    });
    const summary = $('dmBlockedSummary');
    if (summary) {
      const blocked = Array.isArray(state.blocks) ? state.blocks : [];
      if (!blocked.length) {
        summary.textContent = 'Nobody is blocked. Open a profile or conversation to block someone.';
      } else {
        const names = blocked.map((uidValue) => {
          const peer = dmPeerInfo(uidValue);
          return '@' + (peer.username || uidValue.slice(0, 6));
        });
        summary.textContent = blocked.length + ' blocked: ' + names.join(', ');
      }
    }
    const all = $('dmUnblockAll');
    if (all) all.disabled = !(state.blocks && state.blocks.length);
  }

  function openDmSettings() {
    syncDmSettings();
    $('dmSettings').hidden = false;
  }

  function closeDmSettings() {
    $('dmSettings').hidden = true;
  }

  function openDmPicker() {
    dmPickerQuery = '';
    dmPickerFilter = 'all';
    document.querySelectorAll('#dmPickerFilters .dm-chip').forEach((chip) => {
      chip.classList.toggle('is-active', chip.dataset.filter === 'all');
    });
    dmPickerResults = [];
    if ($('dmPickerSearch')) $('dmPickerSearch').value = '';
    $('dmPicker').hidden = false;
    renderDmPicker();
    loadMembers('');
    setTimeout(() => $('dmPickerSearch') && $('dmPickerSearch').focus(), 60);
  }

  function closeDmPicker() {
    $('dmPicker').hidden = true;
    clearTimeout(dmPickerTimer);
  }

  function loadMembers(query) {
    dmPickerLoading = true;
    renderDmPicker();
    const url =
      '/api/members?self=' + encodeURIComponent(state.uid || '') + '&q=' + encodeURIComponent(query || '');
    fetch(url, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { members: [] }))
      .then((data) => {
        dmPickerResults = Array.isArray(data.members) ? data.members : [];
        dmPickerLoading = false;
        renderDmPicker();
      })
      .catch(() => {
        dmPickerLoading = false;
        renderDmPicker();
      });
  }

  function dmPickerMatches() {
    const query = dmPickerQuery.trim().toLowerCase();
    return dmPickerResults.filter((u) => {
      if (dmPickerFilter === 'online' && !findMember(u.uid)) return false;
      if (dmPickerFilter === 'friends') {
        const edge = friendEdge(u.uid);
        if (!edge || edge.status !== 'accepted') return false;
      }
      if (!query) return true;
      return (
        String(u.username || '').toLowerCase().includes(query) ||
        String(u.displayName || '').toLowerCase().includes(query) ||
        String(u.uid || '').toLowerCase().includes(query)
      );
    });
  }

  function renderDmPicker() {
    const list = $('dmPickerList');
    if (!list) return;
    list.textContent = '';
    const people = dmPickerMatches();
    const count = $('dmPickerCount');
    if (count) count.textContent = people.length + (people.length === 1 ? ' member' : ' members');
    $('dmPickerEmpty').hidden = people.length > 0 || dmPickerLoading;

    /* The empty state should explain the actual reason, not always blame a search. */
    const emptyEl = $('dmPickerEmpty');
    if (emptyEl && !people.length && !dmPickerLoading) {
      emptyEl.textContent = dmPickerQuery.trim()
        ? 'No members match that search. Try an @handle instead of a display name.'
        : dmPickerFilter === 'friends'
          ? 'No friends yet. Open a member\u2019s profile card and choose Add friend.'
          : dmPickerFilter === 'online'
            ? 'Nobody else is online right now.'
            : 'No one else is here yet. As soon as another account registers it will appear here.';
    }

    if (dmPickerLoading && !people.length) {
      const loading = document.createElement('li');
      loading.className = 'dmpicker__loading';
      loading.textContent = 'Loading members…';
      list.appendChild(loading);
      return;
    }

    people.forEach((u) => {
      const li = document.createElement('li');
      li.className = 'dmpicker__item';

      const av = document.createElement('span');
      av.className = 'avatar avatar--sm';
      paintAvatar(av, u.avatar, u.name || u.username, {
        zoom: u.avatarZoom,
        x: u.avatarX,
        y: u.avatarY,
      });

      const body = document.createElement('span');
      body.className = 'dmpicker__item-body';
      const top = document.createElement('span');
      top.className = 'dmpicker__item-top';
      const nm = document.createElement('span');
      nm.className = 'dmpicker__item-name';
      nm.textContent = u.name || u.username;
      const hd = document.createElement('span');
      hd.className = 'dmpicker__item-handle';
      hd.textContent = '@' + u.username;
      top.append(nm, hd);
      body.appendChild(top);

      if (u.bio) {
        const bio = document.createElement('span');
        bio.className = 'dmpicker__item-bio';
        bio.textContent = stripMarkdown(u.bio);
        body.appendChild(bio);
      }

      const meta = document.createElement('span');
      meta.className = 'dmpicker__item-meta';
      const stateDot = document.createElement('span');
      stateDot.className = 'dot' + (u.online ? '' : ' dot--soft');
      meta.appendChild(stateDot);
      meta.appendChild(document.createTextNode(u.online ? 'Online now' : 'Offline'));
      if (u.accepting === false) {
        const off = document.createElement('span');
        off.className = 'dmpicker__flag';
        off.textContent = 'Requests off';
        meta.appendChild(off);
      }
      if (isBlocked(u.uid)) {
        const blk = document.createElement('span');
        blk.className = 'dmpicker__flag dmpicker__flag--warn';
        blk.textContent = 'Blocked';
        meta.appendChild(blk);
      }
      body.appendChild(meta);

      const go = document.createElement('span');
      go.className = 'dmpicker__item-state';
      go.textContent = dmConversations().some((c) => c.uid === u.uid) ? 'Open' : 'Message';

      li.append(av, body, go);
      li.addEventListener('click', () => {
        closeDmPicker();
        openDm(u.uid);
      });
      list.appendChild(li);
    });
  }

  /* ── context menu ── */

  function closeCtxMenu() {
    const menu = $('ctxMenu');
    if (menu) menu.hidden = true;
  }

  function showCtxMenu(x, y, items) {
    const menu = $('ctxMenu');
    if (!menu) return;
    menu.textContent = '';
    items.forEach((item) => {
      if (item.sep) {
        const sep = document.createElement('div');
        sep.className = 'ctxmenu__sep';
        menu.appendChild(sep);
        return;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ctxmenu__item' + (item.danger ? ' ctxmenu__item--danger' : '');
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        closeCtxMenu();
        item.action();
      });
      menu.appendChild(btn);
    });
    menu.hidden = false;
    const rect = menu.getBoundingClientRect();
    const left = Math.min(x, window.innerWidth - rect.width - 8);
    const top = Math.min(y, window.innerHeight - rect.height - 8);
    menu.style.left = Math.max(8, left) + 'px';
    menu.style.top = Math.max(8, top) + 'px';
  }

  /* Right-clicking a picture, GIF or video offers to save it. The console
     swallows the native context menu everywhere, so media gets its own. */
  function attachMediaMenu(el, url, name, opts) {
    if (!el || !url) return;
    const options = opts || {};
    el.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const items = [];
      if (options.image) {
        items.push({ label: 'Open full size', action: () => openLightbox(url) });
      }
      items.push({
        label: 'Download',
        action: () => downloadAttachment(url, name || options.fallbackName || 'attachment'),
      });
      showCtxMenu(event.clientX, event.clientY, items);
    });
  }

  function mediaFileName(url, fallback) {
    try {
      const clean = String(url).split('?')[0].split('#')[0];
      const last = clean.substring(clean.lastIndexOf('/') + 1);
      if (last && /\.[a-z0-9]{2,5}$/i.test(last)) return last;
    } catch (_) {
      /* fall through */
    }
    return fallback;
  }

  function openDmContextMenu(uidValue, x, y) {
    const peer = dmPeerInfo(uidValue);
    const blocked = isBlocked(uidValue);
    const unread = dmUnread[uidValue] || 0;
    showCtxMenu(x, y, [
      { label: 'Open conversation', action: () => openDm(uidValue) },
      {
        label: unread ? 'Mark as read' : 'Mark as unread',
        action: () => {
          dmUnread[uidValue] = unread ? 0 : 1;
          saveDmState();
          renderDms();
        },
      },
      { label: 'View profile', action: () => openProfileCard(peer) },
      { sep: true },
      { label: blocked ? 'Unblock member' : 'Block member', danger: !blocked, action: () => blockPeer(uidValue) },
      { label: 'Close conversation', danger: true, action: () => closeDm(uidValue) },
    ]);
  }

  /* ── friends panel ── */

  let friendsQuery = '';

  function acceptedFriends() {
    return Object.entries(state.friends || {})
      .filter(([, edge]) => edge && edge.status === 'accepted')
      .sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
  }

  function renderFriends() {
    const list = $('friendsList');
    if (!list) return;
    const all = acceptedFriends();
    const query = friendsQuery.trim().toLowerCase();
    const items = all.filter(([uidValue]) => {
      if (!query) return true;
      const peer = dmPeerInfo(uidValue);
      return (
        String(peer.username || '').toLowerCase().includes(query) ||
        String(peer.name || '').toLowerCase().includes(query)
      );
    });

    list.textContent = '';
    if ($('friendsCount')) {
      $('friendsCount').textContent = all.length + (all.length === 1 ? ' friend' : ' friends');
    }
    if ($('friendsTotal')) $('friendsTotal').textContent = String(all.length);
    if ($('friendsOnline')) {
      const onNow = all.filter(([uidValue]) => Boolean(findMember(uidValue))).length;
      $('friendsOnline').textContent = String(onNow);
    }
    if ($('friendsPending')) {
      const pending = Object.values(state.friends || {}).filter((e) => e && (e.status === 'in' || e.status === 'out')).length;
      $('friendsPending').textContent = String(pending);
    }
    if ($('friendsEmpty')) {
      $('friendsEmpty').hidden = items.length > 0;
      $('friendsEmpty').textContent = all.length
        ? 'No friends match that search.'
        : "You have not added anyone yet. Open a member's profile and choose Add friend.";
    }

    items.forEach(([uidValue]) => {
      const peer = dmPeerInfo(uidValue);
      if (!pendingFetched.has(uidValue) && (!peer.username || peer.username === uidValue.slice(0, 6))) {
        pendingFetched.add(uidValue);
        ensurePeer(uidValue).then(() => {
          if (!$('friendsPanel').hidden) renderFriends();
        });
      }

      const li = document.createElement('li');
      li.className = 'friends__item';

      const av = document.createElement('span');
      av.className = 'avatar avatar--sm';
      paintAvatar(av, peer.avatar, peer.name || peer.username || '?', {
        zoom: peer.avatarZoom,
        x: peer.avatarX,
        y: peer.avatarY,
      });

      const body = document.createElement('span');
      body.className = 'friends__item-body';
      const name = document.createElement('span');
      name.className = 'friends__item-name';
      name.textContent = peer.name || peer.username || 'Unknown';
      const handle = document.createElement('span');
      handle.className = 'friends__item-handle';
      handle.textContent = '@' + (peer.username || uidValue.slice(0, 6));
      body.append(name, handle);

      const stateEl = document.createElement('span');
      stateEl.className = 'friends__item-state';
      const dot = document.createElement('span');
      dot.className = 'dot' + (findMember(uidValue) ? '' : ' dot--soft');
      stateEl.append(dot, document.createTextNode(findMember(uidValue) ? 'Online' : 'Offline'));

      const actions = document.createElement('span');
      actions.className = 'friends__item-actions';
      const msgBtn = document.createElement('button');
      msgBtn.type = 'button';
      msgBtn.className = 'friends__item-btn';
      msgBtn.textContent = 'Message';
      msgBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        closeFriends();
        activate('dms');
        openDm(uidValue);
      });
      const profBtn = document.createElement('button');
      profBtn.type = 'button';
      profBtn.className = 'friends__item-btn';
      profBtn.textContent = 'Profile';
      profBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        closeFriends();
        openProfileCard({ uid: uidValue, ...peer });
      });
      actions.append(msgBtn, profBtn);

      li.append(av, body, stateEl, actions);
      li.addEventListener('click', () => {
        closeFriends();
        openProfileCard({ uid: uidValue, ...peer });
      });
      list.appendChild(li);
    });
  }

  function openFriends() {
    friendsQuery = '';
    if ($('friendsSearch')) $('friendsSearch').value = '';
    $('friendsPanel').hidden = false;
    renderFriends();
  }

  function closeFriends() {
    $('friendsPanel').hidden = true;
  }

  /* ── wiring ── */

  if ($('dmNew')) $('dmNew').addEventListener('click', openDmPicker);
  if ($('friendsBtn')) $('friendsBtn').addEventListener('click', openFriends);
  if ($('friendsFind')) $('friendsFind').addEventListener('click', () => {
    closeFriends();
    openDmPicker();
  });
  if ($('friendsClose')) $('friendsClose').addEventListener('click', closeFriends);
  if ($('friendsScrim')) $('friendsScrim').addEventListener('click', closeFriends);
  if ($('friendsSearch')) {
    $('friendsSearch').addEventListener('input', (event) => {
      friendsQuery = event.target.value || '';
      renderFriends();
    });
  }
  if ($('dmEmptyNew')) $('dmEmptyNew').addEventListener('click', openDmPicker);
  if ($('dmPickerClose')) $('dmPickerClose').addEventListener('click', closeDmPicker);
  if ($('dmPickerScrim')) $('dmPickerScrim').addEventListener('click', closeDmPicker);
  document.querySelectorAll('#dmPickerFilters .dm-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      dmPickerFilter = chip.dataset.filter || 'all';
      document.querySelectorAll('#dmPickerFilters .dm-chip').forEach((c) => {
        c.classList.toggle('is-active', c === chip);
      });
      renderDmPicker();
    });
  });
  if ($('dmPickerSearch')) {
    $('dmPickerSearch').addEventListener('input', (event) => {
      dmPickerQuery = event.target.value || '';
      renderDmPicker();
      clearTimeout(dmPickerTimer);
      dmPickerTimer = setTimeout(() => loadMembers(dmPickerQuery), 180);
    });
  }
  if ($('dmSearch')) {
    $('dmSearch').addEventListener('input', renderDms);
  }
  if ($('dmSend')) $('dmSend').addEventListener('click', sendDm);
  if ($('dmReplyCancel')) $('dmReplyCancel').addEventListener('click', clearDmReply);
  if ($('dmInput')) {
    const dmInput = $('dmInput');
    dmInput.addEventListener('input', () => {
      dmInput.style.height = 'auto';
      dmInput.style.height = Math.min(dmInput.scrollHeight, 120) + 'px';
      $('dmCount').textContent = `${dmInput.value.length} / 50`;
      if (dmInput.value.trim()) sendTyping('dm');
    });
    dmInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && dmReplyTo) {
        event.preventDefault();
        clearDmReply();
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        sendDm();
      }
    });
  }
  if ($('dmPeer')) {
    $('dmPeer').addEventListener('click', () => {
      if (dmActive) openProfileCard(dmPeerInfo(dmActive));
    });
  }
  if ($('dmBlockBtn')) $('dmBlockBtn').addEventListener('click', () => blockPeer(dmActive));
  if ($('dmCloseBtn')) $('dmCloseBtn').addEventListener('click', () => closeDm(dmActive));
  if ($('dmSettingsBtn')) $('dmSettingsBtn').addEventListener('click', openDmSettings);
  if ($('dmSettingsClose')) $('dmSettingsClose').addEventListener('click', closeDmSettings);
  if ($('dmSettingsDone')) $('dmSettingsDone').addEventListener('click', closeDmSettings);
  if ($('dmSettingsScrim')) $('dmSettingsScrim').addEventListener('click', closeDmSettings);
  document.querySelectorAll('[data-pref]').forEach((el) => {
    el.addEventListener('change', () => {
      const key = el.dataset.pref;
      state.dmPrefs[key] = el.checked;
      sendPrefs({ t: 'dm-prefs', [key]: el.checked });
      const saved = $('dmSettingsSaved');
      if (saved) {
        saved.textContent = 'Saving…';
        setTimeout(() => (saved.textContent = 'Saved automatically'), 600);
      }
      if (key === 'media') renderDmThread({ scroll: false });
      if (key === 'embeds') renderDmThread({ scroll: false });
    });
  });
  if ($('dmUnblockAll')) {
    $('dmUnblockAll').addEventListener('click', () => {
      (state.blocks || []).slice().forEach((uidValue) => send({ t: 'dm-block', uid: uidValue, blocked: false }));
      state.blocks = [];
      syncDmSettings();
      renderDms();
    });
  }
  if ($('dmAttachBtn')) {
    $('dmAttachBtn').addEventListener('click', (event) => {
      event.stopPropagation();
      toggleAttachMenu('dmAttachMenu');
    });
  }
  document.querySelectorAll('#dmAttachMenu [data-attach]').forEach((btn) => {
    btn.addEventListener('click', () => {
      hideAttachMenus();
      const kind = btn.dataset.attach;
      const input = kind === 'image' ? $('dmFileImage') : kind === 'gif' ? $('dmFileGif') : $('dmFileAny');
      if (input) input.click();
    });
  });
  ['dmFileImage', 'dmFileGif', 'dmFileAny'].forEach((id) => {
    const field = $(id);
    if (!field) return;
    field.addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file) return;
      try {
        if (file.type === 'image/gif') {
          if (file.size > MAX_UPLOAD_BYTES) throw new Error('That GIF is larger than 25 MB.');
          pendingDmMedia = await readDataUrl(file);
          pendingDmMediaKind = 'image';
          pendingDmFileName = file.name;
          pendingDmFileSize = file.size;
        } else if (file.type.startsWith('image/')) {
          pendingDmMedia = await prepareUpload(file, 1920, false, 1500 * 1024);
          pendingDmMediaKind = 'image';
          pendingDmFileName = file.name;
          pendingDmFileSize = file.size;
        } else {
          if (file.size > MAX_FILE_BYTES) throw new Error('That file is larger than 250 MB.');
          toast('Uploading ' + file.name + '…');
          const up = await uploadFile(file);
          pendingDmMedia = up.url;
          pendingDmMediaKind = up.kind === 'video' ? 'video' : 'file';
          pendingDmFileName = up.name;
          pendingDmFileSize = up.size;
        }
        showDmAttachmentPreview();
        toast('Attachment ready — press Send.');
      } catch (err) {
        toast(err.message || 'That file could not be attached.', 'error');
      }
    });
  });
  if ($('dmFilePreviewClear')) {
    $('dmFilePreviewClear').addEventListener('click', () => {
      pendingDmMedia = '';
      pendingDmMediaKind = '';
      pendingDmFileName = '';
      pendingDmFileSize = 0;
      showDmAttachmentPreview();
    });
  }

  document.addEventListener('click', (event) => {
    const menu = $('ctxMenu');
    if (menu && !menu.hidden && !menu.contains(event.target)) closeCtxMenu();
    if (!event.target.closest('.attachmenu') && !event.target.closest('#attachBtn') && !event.target.closest('#dmAttachBtn')) {
      hideAttachMenus();
    }
  });
  document.addEventListener('scroll', closeCtxMenu, true);
  window.addEventListener('resize', closeCtxMenu);

  const THUMB_UP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10.5V21H4.2A1.2 1.2 0 0 1 3 19.8v-8.1A1.2 1.2 0 0 1 4.2 10.5H7Zm0 0 4.1-7.2a1.6 1.6 0 0 1 2.9 1.2l-.9 4.2h5.2a2 2 0 0 1 1.95 2.5l-1.6 7.4A2.4 2.4 0 0 1 16.3 21H7"/></svg>';
  const THUMB_DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 13.5V3h2.8A1.2 1.2 0 0 1 21 4.2v8.1a1.2 1.2 0 0 1-1.2 1.2H17Zm0 0-4.1 7.2a1.6 1.6 0 0 1-2.9-1.2l.9-4.2H5.7a2 2 0 0 1-1.95-2.5l1.6-7.4A2.4 2.4 0 0 1 7.7 3H17"/></svg>';

  function doxLikes(d) {
    return Array.isArray(d.likes) ? d.likes : [];
  }

  function doxDislikes(d) {
    return Array.isArray(d.dislikes) ? d.dislikes : [];
  }

  function renderDoxes() {
    const list = $('doxList');
    const query = ($('doxSearch').value || '').trim().toLowerCase();
    list.textContent = '';

    const items = [...state.doxes]
      .filter((d) => {
        if (!query) return true;
        return (
          String(d.title || '').toLowerCase().includes(query) ||
          String(d.body || '').toLowerCase().includes(query) ||
          String(d.name || '').toLowerCase().includes(query)
        );
      })
      .sort((a, b) => {
        const diff = doxLikes(b).length - doxLikes(a).length;
        if (diff) return diff;
        return b.at - a.at;
      });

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
      time.textContent = `${dateOf(d.at)} \u00b7 ${timeOf(d.at)}`;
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
      renderMarkdown(body, d.body);

      const likes = doxLikes(d);
      const dislikes = doxDislikes(d);
      const myVote = likes.includes(state.uid) ? 'like' : dislikes.includes(state.uid) ? 'dislike' : '';

      const votes = document.createElement('div');
      votes.className = 'dox__votes';

      const up = document.createElement('button');
      up.type = 'button';
      up.className = 'dox__vote dox__vote--up' + (myVote === 'like' ? ' is-on' : '');
      up.setAttribute('aria-pressed', myVote === 'like' ? 'true' : 'false');
      up.setAttribute('aria-label', 'Like this entry');
      up.title = myVote === 'like' ? 'Remove your like' : 'Like this entry';
      up.innerHTML = THUMB_UP + '<span class="dox__vote-n">' + likes.length + '</span>';
      up.addEventListener('click', () => {
        send({ t: 'dox-vote', id: d.id, vote: myVote === 'like' ? '' : 'like' });
      });

      const down = document.createElement('button');
      down.type = 'button';
      down.className = 'dox__vote dox__vote--down' + (myVote === 'dislike' ? ' is-on' : '');
      down.setAttribute('aria-pressed', myVote === 'dislike' ? 'true' : 'false');
      down.setAttribute('aria-label', 'Dislike this entry');
      down.title = myVote === 'dislike' ? 'Remove your dislike' : 'Dislike this entry';
      down.innerHTML = THUMB_DOWN + '<span class="dox__vote-n">' + dislikes.length + '</span>';
      down.addEventListener('click', () => {
        send({ t: 'dox-vote', id: d.id, vote: myVote === 'dislike' ? '' : 'dislike' });
      });

      const score = document.createElement('span');
      score.className = 'dox__score';
      score.textContent = 'Score ' + (likes.length - dislikes.length);

      votes.append(up, down, score);

      card.append(head, title, body, votes);
      list.appendChild(card);
    });
  }

  $('doxSearch').addEventListener('input', renderDoxes);

  /* ───────────────────────────── log submit ──────────────────────────── */

  const doxBody = $('doxBody');
  const doxTitle = $('doxTitle');

  function syncDoxPreview() {
    const title = doxTitle.value.trim();
    const body = doxBody.value;
    const trimmed = body.trim();
    $('doxCount').textContent = `${body.length} / 6000`;
    $('doxPreviewTitle').textContent = title || 'Untitled entry';
    $('doxPreviewBody').textContent = trimmed || 'Your entry will appear here as you type.';
    $('doxPreview').classList.toggle('is-empty', !trimmed && !title);
    $('doxStatWords').textContent = String(trimmed ? trimmed.split(/\s+/).length : 0);
    $('doxStatChars').textContent = String(body.length);
    $('doxStatLines').textContent = String(body ? body.split(/\n/).length : 0);
    $('submitStatus').textContent = trimmed || title ? 'Unsaved' : 'Draft';
    if (trimmed || title) {
      $('submitDraftTime').textContent =
        'Edited ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
  }

  doxBody.addEventListener('input', syncDoxPreview);
  doxTitle.addEventListener('input', syncDoxPreview);

  $('doxClear').addEventListener('click', () => {
    doxTitle.value = '';
    doxBody.value = '';
    $('submitDraftTime').textContent = 'Not saved yet';
    syncDoxPreview();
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
    $('submitDraftTime').textContent = 'Not saved yet';
    syncDoxPreview();
    $('submitStatus').textContent = 'Submitted';
    toast('Entry submitted — visible in Doxes.');
    activate('doxes');
  });

  /* ────────────────────────────── settings ───────────────────────────── */

  const settingsName = $('settingsName');
  const settingsDisplay = $('settingsDisplay');
  const settingsBio = $('settingsBio');
  const settingsNameState = $('settingsNameState');

  /* ───────────────────── username change cooldown ─────────────────────
     A rename is allowed once every 24 hours. While the lock is on the field
     is read-only and a live countdown ticks down in the hint line. */

  const settingsNameCooldown = $('settingsNameCooldown');
  let cooldownTicker = null;

  function cooldownText(msLeft) {
    const total = Math.max(0, Math.ceil(msLeft / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    if (h > 0) return `${h}h ${pad(m)}m ${pad(s)}s`;
    if (m > 0) return `${m}m ${pad(s)}s`;
    return `${s}s`;
  }

  function usernameLocked() {
    return Number(state.usernameNextChangeAt || 0) > Date.now();
  }

  function paintUsernameCooldown() {
    if (!settingsNameCooldown) return;
    const until = Number(state.usernameNextChangeAt || 0);
    const left = until - Date.now();
    if (left <= 0) {
      settingsNameCooldown.hidden = true;
      settingsNameCooldown.textContent = '';
      if (settingsName.readOnly) settingsName.readOnly = false;
      settingsName.classList.remove('is-locked');
      settingsName.removeAttribute('title');
      if (cooldownTicker) {
        clearInterval(cooldownTicker);
        cooldownTicker = null;
      }
      return;
    }
    settingsNameCooldown.hidden = false;
    settingsNameCooldown.textContent = `Username locked \u2014 next change in ${cooldownText(left)}.`;
    settingsName.readOnly = true;
    settingsName.classList.add('is-locked');
    settingsName.title = 'You can change your username once every 24 hours.';
    if (!cooldownTicker) {
      cooldownTicker = setInterval(paintUsernameCooldown, 1000);
    }
  }

  function fillSettings() {
    settingsName.value = state.username;
    settingsDisplay.value = state.displayName;
    settingsBio.value = state.bio || '';
    $('settingsCount').textContent = `${state.username.length} / 15`;
    $('settingsDisplayCount').textContent = `${state.displayName.length} / 10`;
    $('settingsBioCount').textContent = `${(state.bio || '').length} / 85`;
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
    $('sessionUid').textContent = state.uid ? state.uid : '—';
    $('sessionSince').textContent = state.createdAt ? dateOf(state.createdAt) : '—';
    $('profileSaved').textContent = 'Saved';
    setFormMsg('pwMsg', '');
    paintUsernameCooldown();
    updateProfilePreview();
  }

  /* Live mirror of the mini profile: every field, picture and frame the member
     edits is reflected here before they save, so the card never surprises them. */
  function updateProfilePreview() {
    const nameEl = $('ppName');
    if (!nameEl) return;
    const uname = (settingsName.value || state.username || '').trim();
    const display = (settingsDisplay.value || '').trim();
    nameEl.textContent = display || uname || '\u2014';
    $('ppHandle').textContent = '@' + (uname || '\u2014');

    paintAvatar($('ppAvatar'), draftAvatar, display || uname || '?', draftFrame);

    const banner = $('ppBanner');
    if (draftBanner) {
      banner.classList.add('has-img');
      banner.style.backgroundImage = `url("${draftBanner}")`;
      banner.style.backgroundPosition = `${draftBannerFrame.x}% ${draftBannerFrame.y}%`;
      banner.style.backgroundSize = 'cover';
      banner.textContent = '';
    } else {
      banner.classList.remove('has-img');
      banner.style.backgroundImage = '';
      banner.textContent = 'No banner yet';
    }

    const bio = (settingsBio.value || '').trim();
    const bioEl = $('ppBio');
    if (bio) linkifyInto(bioEl, bio);
    else bioEl.textContent = 'No bio yet \u2014 add a line about yourself.';

    $('ppJoined').textContent = state.createdAt ? 'Member since ' + dateOf(state.createdAt) : 'Member since \u2014';
    $('ppUid').textContent = state.uid ? 'User ID ' + state.uid : 'User ID \u2014';

    const badgeSlot = $('ppBadge');
    if (badgeSlot) {
      badgeSlot.textContent = '';
      const badgeEl = buildBadge(state.uid);
      badgeSlot.hidden = !badgeEl;
      if (badgeEl) badgeSlot.appendChild(badgeEl);
    }

    /* Completeness is a small nudge, not a score: picture, banner, display
       name and bio each carry a quarter. It can be dismissed, and the choice
       is stored on the account so it survives a refresh or a new device. */
    const filled = [Boolean(draftAvatar), Boolean(draftBanner), Boolean(display), Boolean(bio)].filter(Boolean).length;
    const pct = Math.round((filled / 4) * 100);
    if ($('ppMeterFill')) $('ppMeterFill').style.width = pct + '%';
    if ($('ppMeterVal')) $('ppMeterVal').textContent = pct + '%';
    syncCompletenessUI();
  }

  function syncCompletenessUI() {
    const hidden = Boolean(state.completenessHidden);
    if ($('ppMeter')) $('ppMeter').hidden = hidden;
    if ($('ppMeterOff')) $('ppMeterOff').hidden = !hidden;
  }

  function setCompletenessHidden(hidden) {
    state.completenessHidden = hidden;
    syncCompletenessUI();
    send({ t: 'completeness', hidden });
    toast(hidden ? 'Completeness hidden. It stays hidden until you show it again.' : 'Completeness shown again.');
  }

  if ($('ppSkip')) $('ppSkip').addEventListener('click', () => setCompletenessHidden(true));
  if ($('ppShowMeter')) $('ppShowMeter').addEventListener('click', () => setCompletenessHidden(false));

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
    if (usernameLocked()) {
      /* The field is read-only while the 24h lock is on, but keep the state
         line honest if a stale value ever lands here. */
      settingsNameOk = false;
      settingsNameState.textContent = 'Username changes are locked for now.';
      settingsNameState.className = 'hint hint--state is-error';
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
    updateProfilePreview();
  });

  settingsDisplay.addEventListener('input', () => {
    $('settingsDisplayCount').textContent = `${settingsDisplay.value.length} / 10`;
    paintAvatar($('settingsAvatar'), draftAvatar, settingsDisplay.value || settingsName.value, draftFrame);
    $('profileSaved').textContent = 'Unsaved';
    updateProfilePreview();
  });

  settingsBio.addEventListener('input', () => {
    $('settingsBioCount').textContent = `${settingsBio.value.length} / 85`;
    $('profileSaved').textContent = 'Unsaved';
    updateProfilePreview();
  });

  $('pickAvatar2').addEventListener('click', () => $('avatarFile2').click());
  $('avatarFile2').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const src = await prepareUpload(file, 1080, false, 1200 * 1024);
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
          updateProfilePreview();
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
    updateProfilePreview();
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
    if (username.toLowerCase() !== String(state.username || '').toLowerCase() && usernameLocked()) {
      toast(`You can change your username again in ${cooldownText(state.usernameNextChangeAt - Date.now())}.`, 'error');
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
        prefs.hidden = Boolean(raw.hidden);
      }
    } catch (_) {
      /* ignore */
    }
    syncPrefSwitches();
    applyPrefs();
  }

  function syncPrefSwitches() {
    const map = { prefSound: prefs.sound, prefEnter: prefs.enter, prefCompact: prefs.compact, prefMotion: prefs.motion, prefHidden: prefs.hidden };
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
    const hint = $('composerHint');
    if (hint) {
      hint.textContent = prefs.enter
        ? 'Enter to send · Shift + Enter for a new line'
        : 'Enter adds a new line · Use the Send button';
    }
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

  const prefHiddenBtn = $('prefHidden');
  if (prefHiddenBtn) {
    prefHiddenBtn.addEventListener('click', (event) => {
      event.preventDefault();
      prefs.hidden = !prefs.hidden;
      savePrefs();
      sendPrefs({ t: 'presence-pref', hidden: prefs.hidden });
      toast(prefs.hidden ? 'You are now hidden from the online list.' : 'You are visible online again.');
    });
  }

  /* Reset every preference to its factory value. Profile, avatar, banner and
     background are account data, not preferences, so they are untouched. */
  const prefResetBtn = $('prefReset');
  if (prefResetBtn) {
    prefResetBtn.addEventListener('click', async () => {
      if (prefResetBtn.dataset.busy === '1') return;
      prefResetBtn.dataset.busy = '1';
      let ok = false;
      try {
        ok = await confirmDialog({
          title: 'Reset all settings?',
          text: 'Everything goes back to its default: theme, profile colour, notification sound, Enter-to-send, compact messages, reduce motion, online status and every direct-message option.',
          detail: 'Your profile picture, banner picture and any GIF you uploaded are kept exactly as they are.',
          okLabel: 'Reset everything',
        });
      } catch (_) {
        ok = window.confirm('Reset all settings to their defaults?');
      } finally {
        delete prefResetBtn.dataset.busy;
      }
      if (!ok) return;

      /* 1. Local preferences — written straight away so the UI is correct even
            if the socket happens to be reconnecting. */
      prefs.sound = false;
      prefs.enter = true;
      prefs.compact = false;
      prefs.motion = false;
      prefs.hidden = false;
      savePrefs();
      syncPrefSwitches();
      applyPrefs();

      /* Theme + profile colour back to factory. Avatar, banner and background
         (including animated GIFs) are deliberately left untouched. */
      state.theme = 'ember';
      state.accent = '';
      applyTheme('ember', false);
      applyAccent('');
      syncColorUI();
      syncAppearanceUI();
      sendPrefs({ t: 'theme', theme: 'ember', accent: '' });
      try {
        localStorage.removeItem('crossroads.dmOpen');
        localStorage.removeItem('crossroads.dmUnread');
      } catch (_) {}
      dmUnread = {};

      /* 2. Account preferences — always pushed, and queued if the socket is
            down so the server cannot push the old values back later. */
      sendPrefs({ t: 'presence-pref', hidden: false });
      const dmDefaults = { requests: true, receipts: true, sounds: true, embeds: true, media: true };
      sendPrefs({ t: 'dm-prefs', ...dmDefaults });
      state.dmPrefs = { ...(state.dmPrefs || {}), ...dmDefaults };
      if (typeof syncDmSettings === 'function') syncDmSettings();

      /* 3. Re-assert once more after the round trip, in case an in-flight
            `hello` frame carried the previous values. */
      setTimeout(() => {
        if (prefs.hidden !== false) return;
        syncPrefSwitches();
        if (typeof syncDmSettings === 'function') syncDmSettings();
      }, 400);

      toast('All settings reset. Profile and banner pictures kept.');
    });
  }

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
      text: 'You will be returned to the access screen and this device will stop receiving messages.',
      detail:
        'Your identity, messages and direct conversations stay on the server. Sign back in with your username and password to pick up where you left off.',
      okLabel: 'Sign out',
      danger: false,
    });
    if (!ok) return;
    const token = localStorage.getItem(LS_TOKEN);
    if (token) api('/api/logout', { token }).catch(() => {});
    signOutLocal();
  });

  /* ────────────────────────────── lightbox ───────────────────────────── */

  const lbView = { scale: 1, x: 0, y: 0, dragging: false, startX: 0, startY: 0, baseX: 0, baseY: 0, moved: false };

  function applyLightboxView() {
    const img = $('lightboxImg');
    if (!img) return;
    img.style.transform = `translate(${lbView.x}px, ${lbView.y}px) scale(${lbView.scale})`;
    const val = $('lightboxZoomVal');
    if (val) val.textContent = Math.round(lbView.scale * 100) + '%';
  }

  function resetLightboxView() {
    lbView.scale = 1;
    lbView.x = 0;
    lbView.y = 0;
    applyLightboxView();
  }

  function zoomLightbox(factor) {
    const next = Math.min(8, Math.max(1, lbView.scale * factor));
    lbView.scale = next;
    if (next === 1) {
      lbView.x = 0;
      lbView.y = 0;
    }
    applyLightboxView();
  }

  function openLightbox(src) {
    resetLightboxView();
    $('lightboxImg').src = src;
    $('lightbox').hidden = false;
  }

  function closeLightbox() {
    $('lightbox').hidden = true;
    $('lightboxImg').removeAttribute('src');
    resetLightboxView();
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

  const MENTION_RE = /@([a-zA-Z0-9_.-]{2,32})/g;
  const embedCache = new Map();

  function firstUrl(value) {
    const text = String(value == null ? '' : value);
    URL_RE.lastIndex = 0;
    const m = URL_RE.exec(text);
    if (!m) return '';
    const [url] = trimUrl(m[0]);
    return url ? (/^www\./i.test(url) ? 'https://' + url : url) : '';
  }

  function openMentionProfile(handle) {
    if (!handle) return;
    const live = state.online.find(
      (u) => (u.username || '').toLowerCase() === handle.toLowerCase()
    );
    if (live) {
      openProfileCard(live);
      return;
    }
    fetch('/api/profile-name/' + encodeURIComponent(handle), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((fresh) => {
        if (fresh) openProfileCard(fresh);
        else toast('No member found with @' + handle + '.', 'error');
      })
      .catch(() => toast('Could not load that profile.', 'error'));
  }

  /* ───────────────────────── markdown ─────────────────────────
     Messages, bios, captions and doxes accept lightweight markdown.
     Everything is built from DOM nodes (never innerHTML) so a message
     can never inject markup. Supported: **bold**, *italic*, ***both***,
     __bold__, _italic_, ~~strike~~, `code`, fenced code, > quote,
     # headings, - / 1. lists, --- rules, [text](url), bare URLs and
     @mentions. */

  const MD_BLOCK_START = /^\s*(#{1,6}\s|>\s?|[-*+]\s|\d+[.)]\s|```|-{3,}\s*$|\*{3,}\s*$|_{3,}\s*$)/;
  const MD_INLINE_RE = /(\*\*\*[\s\S]+?\*\*\*|(?<![\w])___[\s\S]+?___(?![\w])|\*\*[\s\S]+?\*\*|(?<![\w])__[\s\S]+?__(?![\w])|~~[\s\S]+?~~|`[^`\n]+`|\[[^\]]*\]\([^)\s]+\)|\*[^*\n]+?\*|(?<![\w])_[^_\n]+?_(?![\w])|(?:https?:\/\/|www\.)[^\s<>"']+|@[a-zA-Z0-9_.-]{2,32})/g;

  function mdSafeHref(raw) {
    const value = String(raw || '').trim();
    if (!value) return '';
    if (/^(https?:\/\/|mailto:)/i.test(value)) return value;
    if (/^www\./i.test(value)) return 'https://' + value;
    if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s]*)?$/i.test(value)) return 'https://' + value;
    return '';
  }

  function appendInlineMd(target, value) {
    const text = String(value == null ? '' : value);
    let i = 0;
    while (i < text.length) {
      MD_INLINE_RE.lastIndex = i;
      const m = MD_INLINE_RE.exec(text);
      if (!m) {
        target.appendChild(document.createTextNode(text.slice(i)));
        break;
      }
      if (m.index > i) target.appendChild(document.createTextNode(text.slice(i, m.index)));
      const tok = m[0];
      if (/^\*\*\*/.test(tok) && tok.length > 6) {
        const strong = document.createElement('strong');
        const em = document.createElement('em');
        appendInlineMd(em, tok.slice(3, -3));
        strong.appendChild(em);
        target.appendChild(strong);
      } else if (/^___/.test(tok) && tok.length > 6) {
        const strong = document.createElement('strong');
        const em = document.createElement('em');
        appendInlineMd(em, tok.slice(3, -3));
        strong.appendChild(em);
        target.appendChild(strong);
      } else if (/^\*\*/.test(tok) && tok.length > 4) {
        const strong = document.createElement('strong');
        appendInlineMd(strong, tok.slice(2, -2));
        target.appendChild(strong);
      } else if (/^__/.test(tok) && tok.length > 4) {
        const strong = document.createElement('strong');
        appendInlineMd(strong, tok.slice(2, -2));
        target.appendChild(strong);
      } else if (/^~~/.test(tok) && tok.length > 4) {
        const del = document.createElement('del');
        del.className = 'md-del';
        appendInlineMd(del, tok.slice(2, -2));
        target.appendChild(del);
      } else if (/^`/.test(tok)) {
        const code = document.createElement('code');
        code.className = 'md-code';
        code.textContent = tok.slice(1, -1);
        target.appendChild(code);
      } else if (/^\[/.test(tok)) {
        const link = tok.match(/^\[([^\]]*)\]\(([^)]+)\)$/);
        if (link) {
          const href = mdSafeHref(link[2]);
          if (href) {
            const a = document.createElement('a');
            a.className = 'msg__link md-link';
            a.href = href;
            a.target = '_blank';
            a.rel = 'noopener noreferrer nofollow';
            appendInlineMd(a, link[1] || href);
            target.appendChild(a);
          } else {
            target.appendChild(document.createTextNode(tok));
          }
        } else {
          target.appendChild(document.createTextNode(tok));
        }
      } else if (/^\*/.test(tok) && tok.length > 2) {
        const em = document.createElement('em');
        appendInlineMd(em, tok.slice(1, -1));
        target.appendChild(em);
      } else if (/^_/.test(tok) && tok.length > 2) {
        const em = document.createElement('em');
        appendInlineMd(em, tok.slice(1, -1));
        target.appendChild(em);
      } else if (/^@/.test(tok)) {
        const handle = tok.slice(1);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'msg__mention';
        btn.textContent = '@' + handle;
        btn.title = 'View @' + handle + "'s profile";
        btn.addEventListener('click', () => openMentionProfile(handle));
        target.appendChild(btn);
      } else {
        const [url, tail] = trimUrl(tok);
        if (url) {
          const a = document.createElement('a');
          a.className = 'msg__link';
          a.href = /^www\./i.test(url) ? 'https://' + url : url;
          a.textContent = url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer nofollow';
          target.appendChild(a);
          if (tail) target.appendChild(document.createTextNode(tail));
        } else {
          target.appendChild(document.createTextNode(tok));
        }
      }
      i = m.index + tok.length;
    }
  }

  function renderMarkdown(target, value) {
    const raw = String(value == null ? '' : value).replace(/\r\n?/g, '\n');
    target.textContent = '';
    if (!raw) return;
    if (!/\n/.test(raw) && !MD_BLOCK_START.test(raw)) {
      appendInlineMd(target, raw);
      return;
    }
    const lines = raw.split('\n');
    const frag = document.createDocumentFragment();
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i += 1; continue; }
      if (/^\s*```/.test(line)) {
        const codeLines = [];
        i += 1;
        while (i < lines.length && !/^\s*```/.test(lines[i])) { codeLines.push(lines[i]); i += 1; }
        if (i < lines.length) i += 1;
        const pre = document.createElement('pre');
        pre.className = 'md-pre';
        const code = document.createElement('code');
        code.textContent = codeLines.join('\n');
        pre.appendChild(code);
        frag.appendChild(pre);
        continue;
      }
      const heading = line.match(/^\s*(#{1,6})\s+(.*)$/);
      if (heading) {
        const el = document.createElement('div');
        el.className = 'md-h md-h' + heading[1].length;
        appendInlineMd(el, heading[2]);
        frag.appendChild(el);
        i += 1;
        continue;
      }
      if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        const hr = document.createElement('hr');
        hr.className = 'md-hr';
        frag.appendChild(hr);
        i += 1;
        continue;
      }
      if (/^\s*>\s?/.test(line)) {
        const quote = document.createElement('blockquote');
        quote.className = 'md-quote';
        const parts = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          parts.push(lines[i].replace(/^\s*>\s?/, ''));
          i += 1;
        }
        parts.forEach((part, idx) => {
          if (idx) quote.appendChild(document.createElement('br'));
          appendInlineMd(quote, part);
        });
        frag.appendChild(quote);
        continue;
      }
      if (/^\s*[-*+]\s+/.test(line)) {
        const ul = document.createElement('ul');
        ul.className = 'md-ul';
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          const li = document.createElement('li');
          li.className = 'md-li';
          appendInlineMd(li, lines[i].replace(/^\s*[-*+]\s+/, ''));
          ul.appendChild(li);
          i += 1;
        }
        frag.appendChild(ul);
        continue;
      }
      if (/^\s*\d+[.)]\s+/.test(line)) {
        const ol = document.createElement('ol');
        ol.className = 'md-ol';
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
          const li = document.createElement('li');
          li.className = 'md-li';
          appendInlineMd(li, lines[i].replace(/^\s*\d+[.)]\s+/, ''));
          ol.appendChild(li);
          i += 1;
        }
        frag.appendChild(ol);
        continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !MD_BLOCK_START.test(lines[i])) {
        para.push(lines[i]);
        i += 1;
      }
      const p = document.createElement('div');
      p.className = 'md-p';
      para.forEach((part, idx) => {
        if (idx) p.appendChild(document.createElement('br'));
        appendInlineMd(p, part);
      });
      frag.appendChild(p);
    }
    target.appendChild(frag);
  }

  function stripMarkdown(value) {
    return String(value == null ? '' : value)
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
      .replace(/___([^_]+)___/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/\*([^*\n]+)\*/g, '$1')
      .replace(/_([^_\n]+)_/g, '$1')
      .replace(/\[([^\]]*)\]\(([^)]+)\)/g, '$1')
      .replace(/^\s*#{1,6}\s+/gm, '')
      .replace(/^\s*>\s?/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '')
      .replace(/^\s*\d+[.)]\s+/gm, '');
  }

  /* Rich text entry point: markdown + links + @mentions. */
  function appendRichText(target, value) {
    renderMarkdown(target, value);
  }

  function appendLinkified(target, value) {
    appendRichText(target, value);
  }

  /* Fetch OpenGraph data once and render a compact embed card under a message. */
  function attachEmbed(container, url) {
    if (!url) return;
    const render = (data) => {
      if (!data) return;
      const card = document.createElement('a');
      card.className = 'msg__embed';
      card.href = data.url || url;
      card.target = '_blank';
      card.rel = 'noopener noreferrer nofollow';

      const bar = document.createElement('span');
      bar.className = 'msg__embed-bar';
      card.appendChild(bar);

      const body = document.createElement('span');
      body.className = 'msg__embed-body';
      const site = document.createElement('span');
      site.className = 'msg__embed-site';
      let host = '';
      try {
        host = new URL(card.href).hostname.replace(/^www\./, '');
      } catch (_) {}
      site.textContent = data.site || host || 'link';
      const title = document.createElement('span');
      title.className = 'msg__embed-title';
      title.textContent = data.title || data.url || url;
      body.append(site, title);
      if (data.description) {
        const desc = document.createElement('span');
        desc.className = 'msg__embed-desc';
        desc.textContent = data.description;
        body.appendChild(desc);
      }
      card.appendChild(body);

      if (data.image) {
        const img = document.createElement('img');
        img.className = 'msg__embed-img';
        img.src = data.image;
        img.alt = '';
        img.loading = 'lazy';
        img.addEventListener('error', () => img.remove());
        card.appendChild(img);
      }
      container.appendChild(card);
    };

    if (embedCache.has(url)) {
      render(embedCache.get(url));
      return;
    }
    fetch('/api/link-preview?url=' + encodeURIComponent(url), { cache: 'force-cache' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data || (!data.title && !data.description && !data.image)) return;
        embedCache.set(url, data);
        render(data);
      })
      .catch(() => {});
  }

  let profileCardUid = '';
  let profileCardPerson = null;

  function friendEdge(uidValue) {
    return (state.friends && state.friends[uidValue]) || null;
  }

  function refreshProfileCardActions() {
    if (profileCardPerson && !$('profileCard').hidden) renderProfileCard(profileCardPerson);
  }

  function findMember(uidValue) {
    return state.online.find((u) => u.uid === uidValue) || null;
  }

  /* A profile change has to reach every place that keeps its own copy of that
     member: message rows, DM bubbles, dox entries, content cards, the friends
     and pending lists, the member list and an open mini profile card. Each
     snapshot is patched in place (picture, framing, banner, name, handle) and
     then the visible surfaces repaint, so a new picture or banner shows up
     immediately everywhere instead of waiting for a reload. */
  function syncProfileEverywhere(profile) {
    if (!profile || !profile.uid) return;
    const uidValue = profile.uid;

    const patch = (row) => {
      if (!row) return row;
      if (profile.name !== undefined) row.name = profile.name;
      if (profile.username !== undefined) row.username = profile.username;
      if (profile.displayName !== undefined) row.displayName = profile.displayName;
      if (profile.avatar !== undefined) row.avatar = profile.avatar;
      if (profile.avatarZoom !== undefined) row.avatarZoom = profile.avatarZoom;
      if (profile.avatarX !== undefined) row.avatarX = profile.avatarX;
      if (profile.avatarY !== undefined) row.avatarY = profile.avatarY;
      if (profile.banner !== undefined) row.banner = profile.banner;
      if (profile.bannerZoom !== undefined) row.bannerZoom = profile.bannerZoom;
      if (profile.bannerX !== undefined) row.bannerX = profile.bannerX;
      if (profile.bannerY !== undefined) row.bannerY = profile.bannerY;
      if (profile.bio !== undefined) row.bio = profile.bio;
      if (profile.badge !== undefined) row.badge = profile.badge;
      return row;
    };

    state.online.forEach((u) => {
      if (u.uid === uidValue) patch(u);
    });
    state.messages.forEach((m) => {
      if (m.uid === uidValue) patch(m);
    });
    state.doxes.forEach((d) => {
      if (d.uid === uidValue) patch(d);
    });
    (state.content || []).forEach((c) => {
      if (c.uid === uidValue) patch(c);
    });

    /* DM records freeze a copy of both participants at send time. */
    state.dms.forEach((m) => {
      if (m.from === uidValue) {
        if (profile.name !== undefined) m.fromName = profile.name;
        if (profile.username !== undefined) m.fromUsername = profile.username;
        if (profile.avatar !== undefined) m.fromAvatar = profile.avatar;
        if (profile.avatarZoom !== undefined) m.fromAvatarZoom = profile.avatarZoom;
        if (profile.avatarX !== undefined) m.fromAvatarX = profile.avatarX;
        if (profile.avatarY !== undefined) m.fromAvatarY = profile.avatarY;
      }
      if (m.to === uidValue) {
        if (profile.name !== undefined) m.toName = profile.name;
        if (profile.username !== undefined) m.toUsername = profile.username;
        if (profile.avatar !== undefined) m.toAvatar = profile.avatar;
        if (profile.avatarZoom !== undefined) m.toAvatarZoom = profile.avatarZoom;
        if (profile.avatarX !== undefined) m.toAvatarX = profile.avatarX;
        if (profile.avatarY !== undefined) m.toAvatarY = profile.avatarY;
      }
    });

    /* The peer cache backs the DM list, the thread header, friends and the
       new-message picker, so it is refreshed rather than left behind. */
    dmPeerCache[uidValue] = patch({
      ...(dmPeerCache[uidValue] || {}),
      uid: uidValue,
    });

    renderChat();
    renderPeople();
    renderMembers();
    renderDoxes();
    renderContent();
    renderDms();
    renderPending();
    renderFriends();
    if (dmActive) renderDmThread({ scroll: false });
    if (!$('profileCard').hidden && profileCardUid === uidValue) {
      profileCardPerson = patch({ ...profileCardPerson, ...profile });
      renderProfileCard(profileCardPerson);
    }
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

  function linkifyInto(el, text) {
    /* Bios accept the same markdown as messages, plus clickable links. */
    renderMarkdown(el, text);
  }

  function renderProfileCard(merged) {
    const username = merged.username || '';
    const display = merged.displayName || (merged.name && merged.name !== username ? merged.name : '');
    const isSelf = Boolean(merged.uid) && merged.uid === state.uid;

    const handleEl = $('pcHandle');
    const displayEl = $('pcDisplay');
    handleEl.textContent = '@' + (username || 'unknown');
    displayEl.textContent = display || '';
    displayEl.hidden = !display;
    handleEl.classList.toggle('is-solo', !display);
    /* Both names are copy targets: the username copies without the @. */
    handleEl.title = 'Click to copy the username';
    handleEl.setAttribute('role', 'button');
    handleEl.tabIndex = 0;
    displayEl.title = display ? 'Click to copy the display name' : '';
    if (display) displayEl.setAttribute('role', 'button');
    else displayEl.removeAttribute('role');
    displayEl.tabIndex = display ? 0 : -1;

    const badgeSlot = $('pcBadge');
    if (badgeSlot) {
      badgeSlot.textContent = '';
      const badgeEl = buildBadge(merged.uid);
      badgeSlot.hidden = !badgeEl;
      if (badgeEl) badgeSlot.appendChild(badgeEl);
    }

    /* Presence is the source of truth for other people. A message row or DM
       bubble can carry a status from whenever it was sent, so never trust it:
       if the person is not in the live online list they are offline. */
    const liveMember = !isSelf && merged.uid ? findMember(merged.uid) : null;
    let statusVal;
    if (isSelf) statusVal = effectiveStatus();
    else if (liveMember) statusVal = liveMember.status || merged.status || 'online';
    else statusVal = 'offline';
    const deviceVal = isSelf ? state.device : (liveMember ? liveMember.device : '');
    paintStatus($('pcStatus'), statusVal);
    const devSlot = $('pcDevice');
    if (devSlot) {
      const kind = statusVal === 'offline' ? '' : (DEVICE_META[deviceVal] ? deviceVal : '');
      devSlot.hidden = !kind;
      devSlot.className = 'profilecard__device' + (kind ? ' profilecard__device--' + kind : '');
      if (kind) {
        devSlot.style.backgroundImage = `url("${DEVICE_META[kind].icon}")`;
        devSlot.title = DEVICE_META[kind].label;
        devSlot.setAttribute('aria-label', DEVICE_META[kind].label);
      }
    }

    paintAvatar($('pcAvatar'), merged.avatar || '', display || username || '?', {
      zoom: merged.avatarZoom,
      x: merged.avatarX,
      y: merged.avatarY,
    }, { animate: true });

    /* Remember who this card belongs to so the picture can be opened full size
       with the right name underneath it. */
    const avatarEl = $('pcAvatar');
    if (avatarEl) {
      avatarEl.dataset.zoomSrc = merged.avatar || '';
      avatarEl.dataset.zoomWho = (display || username || '').trim();
      avatarEl.classList.toggle('is-zoomable', Boolean(merged.avatar));
      avatarEl.setAttribute('role', merged.avatar ? 'button' : 'img');
      avatarEl.setAttribute('tabindex', merged.avatar ? '0' : '-1');
      avatarEl.setAttribute('aria-label', merged.avatar
        ? 'View ' + (display || username || 'this member') + '\u2019s picture full size'
        : (display || username || 'Member') + '\u2019s picture');
    }

    const banner = (isSelf ? state.banner : merged.banner) || '';
    paintBanner($('pcBanner'), banner, {
      zoom: isSelf ? state.bannerZoom : merged.bannerZoom,
      x: isSelf ? state.bannerX : merged.bannerX,
      y: isSelf ? state.bannerY : merged.bannerY,
    });

    const bio = (isSelf ? state.bio : merged.bio) || '';
    if (bio) linkifyInto($('pcBio'), bio);
    else $('pcBio').textContent = isSelf ? 'No bio yet \u2014 add one in Settings.' : 'No bio set.';

    const joined = merged.createdAt || (isSelf ? state.createdAt : 0);
    $('pcJoined').textContent = joined ? 'Joined ' + dateOf(joined) : 'Join date unknown';
    $('pcUid').textContent = merged.uid ? merged.uid : '—';

    /* The member's colour fills the whole card. Text, chips and buttons each
       get a contrast-safe surface so the colour never runs behind a label. */
    const card = document.querySelector('.profilecard__card');
    const accent = hexRgb(merged.accent);
    if (card) {
      if (accent) {
        const { r, g, b } = accent;
        const light = luminance(accent) > 0.46;
        const ink = light ? '#14110f' : '#ffffff';
        const inkDim = light ? 'rgba(20, 17, 15, 0.74)' : 'rgba(255, 255, 255, 0.80)';
        const surface = light ? 'rgba(255, 255, 255, 0.52)' : 'rgba(0, 0, 0, 0.32)';
        const surfaceStrong = light ? 'rgba(255, 255, 255, 0.70)' : 'rgba(0, 0, 0, 0.44)';
        const surfaceHover = light ? 'rgba(255, 255, 255, 0.86)' : 'rgba(0, 0, 0, 0.58)';
        const line = light ? 'rgba(20, 17, 15, 0.20)' : 'rgba(255, 255, 255, 0.28)';
        card.classList.add('has-accent');
        card.style.setProperty('--pc-accent', rgbToHex(r, g, b));
        card.style.setProperty('--pc-ink', ink);
        card.style.setProperty('--pc-ink-dim', inkDim);
        card.style.setProperty('--pc-surface', surface);
        card.style.setProperty('--pc-surface-strong', surfaceStrong);
        card.style.setProperty('--pc-surface-hover', surfaceHover);
        card.style.setProperty('--pc-line', line);
        card.style.setProperty('--pc-glow', `rgba(${r}, ${g}, ${b}, 0.30)`);
      } else {
        card.classList.remove('has-accent');
        delete card.dataset.accentDark;
        ['--pc-accent', '--pc-ink', '--pc-ink-dim', '--pc-surface',
         '--pc-surface-strong', '--pc-surface-hover', '--pc-line', '--pc-glow']
          .forEach((p) => card.style.removeProperty(p));
      }
    }

    const friendBtn = $('pcFriend');
    const blockBtn = $('pcBlock');
    const note = $('pcNote');
    if (friendBtn && blockBtn) {
      const edge = merged.uid ? friendEdge(merged.uid) : null;
      const blocked = merged.uid ? isBlocked(merged.uid) : false;
      const hide = isSelf || !merged.uid;
      friendBtn.hidden = hide;
      blockBtn.hidden = hide;
      if ($('pcMessage')) $('pcMessage').hidden = hide;
      if (note) note.hidden = hide;
      if (!hide) {
        if (edge && edge.status === 'accepted') friendBtn.textContent = 'Unfriend';
        else if (edge && edge.status === 'out') friendBtn.textContent = 'Cancel request';
        else if (edge && edge.status === 'in') friendBtn.textContent = 'Accept request';
        else friendBtn.textContent = 'Add friend';
        friendBtn.disabled = blocked;
        friendBtn.classList.toggle('btn--solid', !(edge && edge.status === 'accepted'));
        friendBtn.classList.toggle('btn--quiet', Boolean(edge && edge.status === 'accepted'));
        blockBtn.textContent = blocked ? 'Unblock' : 'Block';
        blockBtn.classList.toggle('is-danger', !blocked);
        if (note) {
          if (blocked) {
            note.hidden = false;
            note.textContent = 'You blocked this member. Unblock to message or add them again.';
          } else if (edge && edge.status === 'in') {
            note.hidden = false;
            note.textContent = 'This member sent you a friend request.';
          } else if (edge && edge.status === 'out') {
            note.hidden = false;
            note.textContent = 'Friend request pending — waiting for them to accept.';
          } else {
            note.hidden = true;
            note.textContent = '';
          }
        }
      }
    }
  }

  function openProfileCard(person) {
    if (!person) return;
    const live = person.uid ? findMember(person.uid) : null;
    const merged = { ...person, ...(live || {}) };
    const isSelf = Boolean(merged.uid) && merged.uid === state.uid;

    profileCardUid = merged.uid || '';
    profileCardPerson = merged;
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
    /* Show and animate in the same frame. Waiting on requestAnimationFrame
       left one painted frame at opacity 0, which read as a lag on click. */
    const card = $('profileCard');
    card.classList.remove('is-open');
    card.hidden = false;
    void card.offsetWidth;
    card.classList.add('is-open');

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
        profileCardPerson = combined;
        renderProfileCard(combined);
      })
      .catch(() => {});
  }

  /* ── copy the User ID ─────────────────────────────────────────────────────
     Click or Enter/Space on the User ID stat puts the 12-digit id on the
     clipboard. The async Clipboard API needs a secure context, so there is a
     selection-based fallback for plain-http and older browsers. */
  function copyText(value) {
    const text = String(value || '').trim();
    if (!text) return Promise.resolve(false);
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => legacyCopy(text));
    }
    return Promise.resolve(legacyCopy(text));
  }

  function legacyCopy(text) {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      area.setSelectionRange(0, area.value.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(area);
      return ok;
    } catch (_) {
      return false;
    }
  }

  let copyFlashTimer = null;

  function copyUserId() {
    const stat = $('pcUidStat');
    const value = $('pcUid') ? $('pcUid').textContent.trim() : '';
    if (!stat || !value || value === '\u2014') return;
    copyText(value).then((ok) => {
      if (!ok) {
        toast('Could not copy the User ID.', 'error');
        return;
      }
      stat.classList.add('is-copied');
      clearTimeout(copyFlashTimer);
      copyFlashTimer = setTimeout(() => stat.classList.remove('is-copied'), 1400);
      toast('User ID copied.');
    });
  }

  if ($('pcUidStat')) {
    $('pcUidStat').addEventListener('click', copyUserId);
    $('pcUidStat').addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      copyUserId();
    });
  }

  /* Clicking either name on the mini profile copies it. The username is
     copied without its leading @ so it can be pasted straight into a handle
     field; the display name is copied exactly as shown. */
  let nameFlashTimer = null;

  function copyProfileName(which) {
    const el = which === 'handle' ? $('pcHandle') : $('pcDisplay');
    if (!el || el.hidden) return;
    let value = (el.textContent || '').trim();
    if (which === 'handle') value = value.replace(/^@/, '');
    if (!value || value === 'unknown') return;
    copyText(value).then((ok) => {
      if (!ok) {
        toast('Could not copy that name.', 'error');
        return;
      }
      el.classList.add('is-copied');
      clearTimeout(nameFlashTimer);
      nameFlashTimer = setTimeout(() => el.classList.remove('is-copied'), 1200);
      toast(which === 'handle' ? 'Username copied.' : 'Display name copied.');
    });
  }

  [['pcHandle', 'handle'], ['pcDisplay', 'display']].forEach(([id, which]) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener('click', () => copyProfileName(which));
    el.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      copyProfileName(which);
    });
  });

  function closeProfileCard() {
    const card = $('profileCard');
    if (!card || card.hidden) return;
    card.classList.remove('is-open');
    setTimeout(() => {
      if (!card.classList.contains('is-open')) card.hidden = true;
    }, 140);
    profileCardUid = '';
  }

  $('profileCardScrim').addEventListener('click', closeProfileCard);

  if ($('pcMessage')) {
    $('pcMessage').addEventListener('click', () => {
      const uidValue = profileCardUid;
      if (!uidValue) return;
      closeProfileCard();
      openDm(uidValue);
    });
  }

  /* ── profile card: picture zoom ── */

  function openAvatarZoom(src, who) {
    const box = $('avatarZoom');
    if (!box || !src) return;
    const img = $('avatarZoomImg');
    if (img) img.src = src;
    if ($('avatarZoomWho')) $('avatarZoomWho').textContent = who ? who : '';
    box.hidden = false;
    /* Let the browser paint the hidden -> visible change before animating. */
    requestAnimationFrame(() => box.classList.add('is-open'));
    document.body.classList.add('is-zooming');
    if ($('avatarZoomClose')) $('avatarZoomClose').focus({ preventScroll: true });
  }

  function closeAvatarZoom() {
    const box = $('avatarZoom');
    if (!box || box.hidden) return;
    box.classList.remove('is-open');
    document.body.classList.remove('is-zooming');
    const done = () => {
      box.hidden = true;
      const img = $('avatarZoomImg');
      if (img) img.removeAttribute('src');
    };
    /* Match the fade; a timeout keeps it working when transitions are off. */
    setTimeout(done, 180);
  }

  if ($('pcAvatar')) {
    $('pcAvatar').addEventListener('click', () => {
      const el = $('pcAvatar');
      const src = el.dataset.zoomSrc || '';
      if (!src) return;
      openAvatarZoom(src, el.dataset.zoomWho || '');
    });
    $('pcAvatar').addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const el = $('pcAvatar');
      if (!el.dataset.zoomSrc) return;
      event.preventDefault();
      openAvatarZoom(el.dataset.zoomSrc, el.dataset.zoomWho || '');
    });
  }

  if ($('avatarZoomScrim')) $('avatarZoomScrim').addEventListener('click', closeAvatarZoom);
  if ($('avatarZoomClose')) $('avatarZoomClose').addEventListener('click', closeAvatarZoom);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeAvatarZoom();
  });

  /* ── profile card: friends + block ── */

  if ($('pcFriend')) {
    $('pcFriend').addEventListener('click', () => {
      const uidValue = profileCardUid;
      if (!uidValue) return;
      const edge = friendEdge(uidValue);
      const handle = ($('pcHandle').textContent || '').replace(/^@/, '');
      if (edge && edge.status === 'accepted') {
        send({ t: 'friend', uid: uidValue, action: 'remove' });
        toast('Removed @' + handle + ' from your friends.');
      } else if (edge && edge.status === 'out') {
        send({ t: 'friend', uid: uidValue, action: 'remove' });
        toast('Friend request cancelled.');
      } else if (edge && edge.status === 'in') {
        send({ t: 'friend', uid: uidValue, action: 'accept' });
        toast('You and @' + handle + ' are now friends.');
      } else {
        send({ t: 'friend', uid: uidValue, action: 'request' });
        toast('Friend request sent to @' + handle + '.');
      }
    });
  }

  if ($('pcBlock')) {
    $('pcBlock').addEventListener('click', async () => {
      const uidValue = profileCardUid;
      if (!uidValue) return;
      const blocked = isBlocked(uidValue);
      const handle = ($('pcHandle').textContent || '').replace(/^@/, '');
      if (!blocked) {
        const ok = await confirmDialog({
          title: 'Block @' + handle + '?',
          text: 'They will not be able to message you or send a friend request. Existing conversations stay on your device but new messages are stopped.',
          detail: 'You can unblock them from this profile or from Direct message settings.',
          okLabel: 'Block member',
          danger: true,
        });
        if (!ok) return;
      }
      send({ t: 'dm-block', uid: uidValue, blocked: !blocked });
      toast(blocked ? 'Unblocked @' + handle + '.' : 'Blocked @' + handle + '.');
    });
  }

  $('lightboxClose').addEventListener('click', closeLightbox);
  $('lightboxIn').addEventListener('click', () => zoomLightbox(1.25));
  $('lightboxOut').addEventListener('click', () => zoomLightbox(1 / 1.25));
  $('lightboxReset').addEventListener('click', resetLightboxView);

  const lbStage = $('lightboxStage');
  const lbImg = $('lightboxImg');

  lbStage.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * 0.0016);
      zoomLightbox(factor);
    },
    { passive: false }
  );

  lbImg.addEventListener('pointerdown', (event) => {
    if (lbView.scale <= 1) return;
    lbView.dragging = true;
    lbView.moved = false;
    lbView.startX = event.clientX;
    lbView.startY = event.clientY;
    lbView.baseX = lbView.x;
    lbView.baseY = lbView.y;
    lbStage.classList.add('is-dragging');
    lbImg.setPointerCapture(event.pointerId);
  });

  lbImg.addEventListener('pointermove', (event) => {
    if (!lbView.dragging) return;
    const dx = event.clientX - lbView.startX;
    const dy = event.clientY - lbView.startY;
    if (Math.abs(dx) + Math.abs(dy) > 3) lbView.moved = true;
    lbView.x = lbView.baseX + dx;
    lbView.y = lbView.baseY + dy;
    applyLightboxView();
  });

  function endLightboxDrag(event) {
    if (!lbView.dragging) return;
    lbView.dragging = false;
    lbStage.classList.remove('is-dragging');
    try {
      lbImg.releasePointerCapture(event.pointerId);
    } catch (_) {}
  }

  lbImg.addEventListener('pointerup', endLightboxDrag);
  lbImg.addEventListener('pointercancel', endLightboxDrag);
  lbImg.addEventListener('dblclick', resetLightboxView);

  /* Clicking anywhere that is not the image closes the viewer — including the
   * stage padding around a zoomed image, which used to swallow the click. */
  $('lightbox').addEventListener('click', (event) => {
    if (event.target === $('lightbox') || event.target === lbStage) closeLightbox();
  });
  lbStage.addEventListener('click', (event) => {
    if (event.target === lbStage) closeLightbox();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (replyTarget) clearReply();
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
    if ($('countContent')) $('countContent').textContent = String((state.content || []).length);
    const unreadTotal = Object.values(dmUnread).reduce((sum, n) => sum + (Number(n) || 0), 0);
    if ($('countDms')) $('countDms').textContent = String(unreadTotal || dmOpen.length);
    if ($('dmSideCount')) $('dmSideCount').textContent = String(dmOpen.length);
  }

  function renderAll() {
    renderChat({ scroll: true });
    renderPeople();
    renderMembers();
    renderDoxes();
    renderDms();
    updateCounts();
    setTabBrand(currentTab);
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

  /* ── profile colour ──
   * A member picks a colour and it becomes their profile colour. The raw hex
   * is kept for the profile card (avatar ring, banner wash, chips) while the
   * UI accent is lifted just enough to stay legible on the dark surface. Text
   * never sits on the accent itself, so contrast is never compromised. */
  function hexRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  function rgbToHex(r, g, b) {
    const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
    return '#' + [clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('');
  }

  function luminance({ r, g, b }) {
    const f = (v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }

  function liftAccent(rgb, target) {
    let { r, g, b } = rgb;
    let guard = 0;
    while (luminance({ r, g, b }) < target && guard < 24) {
      r += (255 - r) * 0.16;
      g += (255 - g) * 0.16;
      b += (255 - b) * 0.16;
      guard += 1;
    }
    return { r, g, b };
  }

  function applyAccent(hex) {
    const root = document.documentElement;
    const rgb = hexRgb(hex);
    const props = [
      '--accent', '--accent-dim', '--accent-soft', '--accent-line', '--accent-1',
      '--accent-2', '--accent-ink', '--glow-1', '--glow-3',
    ];
    if (!rgb) {
      root.removeAttribute('data-accent');
      props.forEach((p) => root.style.removeProperty(p));
      return;
    }
    const ui = liftAccent(rgb, 0.34);
    const soft = liftAccent(rgb, 0.5);
    const dim = liftAccent(rgb, 0.24);
    root.setAttribute('data-accent', 'custom');
    root.style.setProperty('--accent', rgbToHex(ui.r, ui.g, ui.b));
    root.style.setProperty('--accent-dim', rgbToHex(dim.r, dim.g, dim.b));
    root.style.setProperty('--accent-soft', `rgba(${Math.round(soft.r)}, ${Math.round(soft.g)}, ${Math.round(soft.b)}, 0.14)`);
    root.style.setProperty('--accent-line', `rgba(${Math.round(soft.r)}, ${Math.round(soft.g)}, ${Math.round(soft.b)}, 0.36)`);
    root.style.setProperty('--accent-1', rgbToHex(soft.r, soft.g, soft.b));
    root.style.setProperty('--accent-2', rgbToHex(dim.r, dim.g, dim.b));
    root.style.setProperty('--accent-ink', luminance(ui) > 0.5 ? '#16110d' : '#f6f2ee');
    root.style.setProperty('--glow-1', `rgba(${Math.round(soft.r)}, ${Math.round(soft.g)}, ${Math.round(soft.b)}, 0.09)`);
    root.style.setProperty('--glow-3', `rgba(${Math.round(soft.r)}, ${Math.round(soft.g)}, ${Math.round(soft.b)}, 0.05)`);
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
    applyAccent(state.accent);
    if (announce) {
      if ($('themeSaved')) $('themeSaved').textContent = 'Saving…';
      send({ t: 'theme', theme });
    }
  }

  function applyBackground(src, frame) {
    const layer = $('siteBg');
    if (!layer) return;
    const f = frameOf(frame);
    const root = document.documentElement;
    if (!src) {
      layer.classList.add('is-empty');
      layer.style.backgroundImage = '';
      layer.style.transform = 'scale(1)';
      root.style.removeProperty('--site-bg-image');
      root.style.removeProperty('--site-bg-pos');
      document.body.classList.remove('has-site-bg');
      return;
    }
    layer.classList.remove('is-empty');
    layer.style.backgroundImage = `url("${src}")`;
    layer.style.backgroundPosition = `${f.x}% ${f.y}%`;
    layer.style.transform = `scale(${f.zoom / 100})`;
    /* Mirror the same picture onto the full-screen DM surfaces (Direct message
     * settings, Friends, New message) so the personal background follows the
     * user everywhere instead of stopping at the chat shell. */
    root.style.setProperty('--site-bg-image', `url("${src}")`);
    root.style.setProperty('--site-bg-pos', `${f.x}% ${f.y}%`);
    document.body.classList.add('has-site-bg');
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
    applyAccent(state.accent);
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
    document.querySelectorAll('#editorPresets [data-zoom]').forEach((b) => {
      b.classList.toggle('is-active', Number(b.dataset.zoom) === Math.round(f.zoom));
    });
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

  function nudgeZoom(delta) {
    if (!editorCtx) return;
    editorCtx.frame.zoom = Math.min(400, Math.max(100, Math.round(editorCtx.frame.zoom + delta)));
    paintEditor();
  }

  if ($('editorZoomIn')) $('editorZoomIn').addEventListener('click', () => nudgeZoom(10));
  if ($('editorZoomOut')) $('editorZoomOut').addEventListener('click', () => nudgeZoom(-10));

  if ($('editorPresets')) {
    $('editorPresets').addEventListener('click', (event) => {
      const btn = event.target.closest('button');
      if (!btn || !editorCtx) return;
      if (btn.dataset.zoom) {
        editorCtx.frame.zoom = Math.min(400, Math.max(100, Number(btn.dataset.zoom) || 100));
      } else if (btn.dataset.fit) {
        editorCtx.frame = { zoom: 100, x: 50, y: 50 };
      } else if (btn.dataset.center) {
        editorCtx.frame.x = 50;
        editorCtx.frame.y = 50;
      }
      paintEditor();
    });
  }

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
      editorCtx.frame.zoom = Math.min(400, Math.max(100, next));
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
    updateProfilePreview();
  }

  $('pickBanner').addEventListener('click', () => $('bannerFile').click());

  $('bannerFile').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const data = await prepareUpload(file, 1920, false, 8 * 1024 * 1024);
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

  /* ── profile colour ── */

  function hexToHsl(hex) {
    const rgb = hexRgb(hex);
    if (!rgb) return null;
    const r = rgb.r / 255, g = rgb.g / 255, b = rgb.b / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0, s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
      else if (max === g) h = ((b - r) / d + 2) / 6;
      else h = ((r - g) / d + 4) / 6;
    }
    return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
  }

  function hslToHex(h, s, l) {
    const hh = ((h % 360) + 360) % 360 / 360;
    const ss = Math.max(0, Math.min(100, s)) / 100;
    const ll = Math.max(0, Math.min(100, l)) / 100;
    const hue2rgb = (p, q, t) => {
      let tt = t;
      if (tt < 0) tt += 1;
      if (tt > 1) tt -= 1;
      if (tt < 1 / 6) return p + (q - p) * 6 * tt;
      if (tt < 1 / 2) return q;
      if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
      return p;
    };
    let r, g, b;
    if (ss === 0) {
      r = g = b = ll;
    } else {
      const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss;
      const p = 2 * ll - q;
      r = hue2rgb(p, q, hh + 1 / 3);
      g = hue2rgb(p, q, hh);
      b = hue2rgb(p, q, hh - 1 / 3);
    }
    return rgbToHex(r * 255, g * 255, b * 255);
  }

  const wheelState = { h: 24, s: 72, l: 58 };

  function paintWheel() {
    const thumb = $('wheelThumb');
    const wheel = $('accentWheel');
    if (!thumb || !wheel) return;
    const radius = wheelState.s / 100 * 50;
    const rad = (wheelState.h - 90) * (Math.PI / 180);
    const cx = 50 + Math.cos(rad) * radius;
    const cy = 50 + Math.sin(rad) * radius;
    thumb.style.left = cx + '%';
    thumb.style.top = cy + '%';
    thumb.style.background = hslToHex(wheelState.h, wheelState.s, wheelState.l);
    if ($('wheelPreview')) $('wheelPreview').style.background = hslToHex(wheelState.h, wheelState.s, wheelState.l);
    if ($('wheelLight')) $('wheelLight').value = String(wheelState.l);
    if ($('wheelSat')) $('wheelSat').value = String(wheelState.s);
    wheel.setAttribute('aria-valuetext', hslToHex(wheelState.h, wheelState.s, wheelState.l).toUpperCase());
  }

  function wheelHex() {
    return hslToHex(wheelState.h, wheelState.s, wheelState.l);
  }

  function pickFromWheelEvent(event) {
    const wheel = $('accentWheel');
    if (!wheel) return;
    const rect = wheel.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = event.clientX - cx;
    const dy = event.clientY - cy;
    const dist = Math.min(Math.sqrt(dx * dx + dy * dy), rect.width / 2);
    let angle = Math.atan2(dy, dx) * (180 / Math.PI) + 90;
    if (angle < 0) angle += 360;
    wheelState.h = Math.round(angle);
    wheelState.s = Math.round((dist / (rect.width / 2)) * 100);
    paintWheel();
  }

  function syncColorUI() {
    const value = (state.accent || '').toLowerCase();
    document.querySelectorAll('#colorGrid .color').forEach((btn) => {
      const on = (btn.dataset.accent || '').toLowerCase() === value && Boolean(value);
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    if ($('accentHex')) $('accentHex').textContent = value ? value.toUpperCase() : 'Theme default';
    if ($('colorState')) $('colorState').textContent = value ? 'Custom' : 'Theme default';
    if (value) {
      const hsl = hexToHsl(value);
      if (hsl) {
        wheelState.h = hsl.h;
        wheelState.s = hsl.s;
        wheelState.l = hsl.l;
      }
    }
    paintWheel();
  }

  function chooseAccent(hex) {
    state.accent = /^#[0-9a-f]{6}$/i.test(hex || '') ? hex.toLowerCase() : '';
    applyAccent(state.accent);
    syncColorUI();
    if ($('themeSaved')) $('themeSaved').textContent = 'Saving…';
    send({ t: 'theme', theme: state.theme, accent: state.accent });
  }

  document.querySelectorAll('#colorGrid .color').forEach((btn) => {
    btn.addEventListener('click', () => chooseAccent(btn.dataset.accent));
  });

  (function wireWheel() {
    const wheel = $('accentWheel');
    if (!wheel) return;
    let dragging = false;

    wheel.addEventListener('pointerdown', (event) => {
      dragging = true;
      wheel.setPointerCapture(event.pointerId);
      pickFromWheelEvent(event);
      state.accent = wheelHex();
      applyAccent(state.accent);
      if ($('accentHex')) $('accentHex').textContent = state.accent.toUpperCase();
    });

    wheel.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      pickFromWheelEvent(event);
      state.accent = wheelHex();
      applyAccent(state.accent);
      if ($('accentHex')) $('accentHex').textContent = state.accent.toUpperCase();
    });

    const end = (event) => {
      if (!dragging) return;
      dragging = false;
      try { wheel.releasePointerCapture(event.pointerId); } catch (_) {}
      chooseAccent(wheelHex());
    };
    wheel.addEventListener('pointerup', end);
    wheel.addEventListener('pointercancel', end);

    wheel.addEventListener('keydown', (event) => {
      const step = event.shiftKey ? 15 : 4;
      if (event.key === 'ArrowLeft') wheelState.h -= step;
      else if (event.key === 'ArrowRight') wheelState.h += step;
      else if (event.key === 'ArrowUp') wheelState.s = Math.min(100, wheelState.s + step);
      else if (event.key === 'ArrowDown') wheelState.s = Math.max(0, wheelState.s - step);
      else return;
      event.preventDefault();
      paintWheel();
      chooseAccent(wheelHex());
    });

    if ($('wheelLight')) {
      $('wheelLight').addEventListener('input', (event) => {
        wheelState.l = Number(event.target.value) || 0;
        paintWheel();
        state.accent = wheelHex();
        applyAccent(state.accent);
        if ($('accentHex')) $('accentHex').textContent = state.accent.toUpperCase();
      });
      $('wheelLight').addEventListener('change', () => chooseAccent(wheelHex()));
    }
    if ($('wheelSat')) {
      $('wheelSat').addEventListener('input', (event) => {
        wheelState.s = Number(event.target.value) || 0;
        paintWheel();
        state.accent = wheelHex();
        applyAccent(state.accent);
        if ($('accentHex')) $('accentHex').textContent = state.accent.toUpperCase();
      });
      $('wheelSat').addEventListener('change', () => chooseAccent(wheelHex()));
    }
  })();

  /* ── website background ─────────────────────────────────────────────── */

  $('pickBg').addEventListener('click', () => $('bgFile').click());

  $('bgFile').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const data = await prepareUpload(file, 1920, false, 14 * 1024 * 1024);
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
    applyWebhookOpen(open);
    try { localStorage.setItem(LS_WEBHOOK, open ? '1' : '0'); } catch (_) {}
  });

  $('webhookCopySample').addEventListener('click', async () => {
    const ok = await copyText($('webhookSample').textContent);
    toast(ok ? 'Sample copied.' : 'Select the sample and copy it manually.', ok ? undefined : 'error');
  });

  /* ───────────────────────────── status picker ───────────────────────────── */

  if ($('statusBtn')) {
    $('statusBtn').addEventListener('click', (event) => {
      event.stopPropagation();
      const menu = $('statusMenu');
      const open = menu.hidden;
      menu.hidden = !open;
      $('statusBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  if ($('statusMenu')) {
    $('statusMenu').addEventListener('click', (event) => {
      const li = event.target.closest('[data-status]');
      if (!li) return;
      setStatus(li.getAttribute('data-status'));
      $('statusMenu').hidden = true;
      $('statusBtn').setAttribute('aria-expanded', 'false');
    });
    $('statusMenu').addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const li = event.target.closest('[data-status]');
      if (!li) return;
      event.preventDefault();
      setStatus(li.getAttribute('data-status'));
      $('statusMenu').hidden = true;
      $('statusBtn').setAttribute('aria-expanded', 'false');
    });
  }

  document.addEventListener('click', (event) => {
    if (!$('statusPick') || $('statusPick').contains(event.target)) return;
    if ($('statusMenu')) $('statusMenu').hidden = true;
    if ($('statusBtn')) $('statusBtn').setAttribute('aria-expanded', 'false');
  });

  /* ───────────────────────────────── boot ────────────────────────────── */

  /* ── soft update notice ── */

  let updatePoll = null;
  let updateCountdown = null;
  let updateDismissedAt = 0;

  function showUpdateNotice() {
    const bar = $('updateBar');
    if (!bar || !bar.hidden) return;
    if (Date.now() - updateDismissedAt < 10 * 60 * 1000) return;
    bar.hidden = false;
    let left = 20;
    const count = $('updateCount');
    if (count) count.textContent = String(left);
    clearInterval(updateCountdown);
    updateCountdown = setInterval(() => {
      left -= 1;
      if (left <= 0) {
        clearInterval(updateCountdown);
        location.reload();
        return;
      }
      if (count) count.textContent = String(left);
    }, 1000);
  }

  function startUpdateWatch() {
    const check = () =>
      fetch('/api/version', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data && data.version && data.version !== BUILD_VERSION) showUpdateNotice();
        })
        .catch(() => {});
    check();
    clearInterval(updatePoll);
    updatePoll = setInterval(check, 30000);
  }

  if ($('updateNow')) $('updateNow').addEventListener('click', () => location.reload());
  if ($('updateLater')) {
    $('updateLater').addEventListener('click', () => {
      clearInterval(updateCountdown);
      $('updateBar').hidden = true;
      updateDismissedAt = Date.now();
    });
  }


  /* ══════════════════════════════════════════════════════════════════════════
     v7.7 — badges, content feed, composer limits, admin panel
     ══════════════════════════════════════════════════════════════════════════ */

  function badgeFor(uidValue) {
    if (!uidValue) return null;
    if (state.badges && state.badges[uidValue]) return state.badges[uidValue];
    const live = (state.online || []).find((u) => u.uid === uidValue);
    return live && live.badge ? live.badge : null;
  }

  function buildBadge(uidValue) {
    const badge = badgeFor(uidValue);
    if (!badge || !badge.name) return null;
    /* The chip shows only the picture/icon; the name is revealed on hover so
     * the line under the handle stays a single small mark. */
    const wrap = document.createElement('div');
    wrap.className = 'badge';
    wrap.tabIndex = 0;
    wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', badge.name);
    wrap.dataset.badgeName = badge.name;
    if (badge.image) {
      const img = document.createElement('img');
      img.className = 'badge__img';
      img.src = badge.image;
      img.alt = '';
      img.decoding = 'async';
      /* If the picture cannot load, fall back to the icon so the mark never
       * turns into an empty box. */
      img.addEventListener('error', () => {
        if (!img.parentNode) return;
        if (badge.icon) {
          const icon = document.createElement('span');
          icon.className = 'badge__icon';
          icon.textContent = badge.icon;
          img.replaceWith(icon);
        } else {
          /* Nothing left to draw — drop the empty chip rather than show a box. */
          wrap.remove();
        }
      });
      wrap.appendChild(img);
    } else if (badge.icon) {
      const icon = document.createElement('span');
      icon.className = 'badge__icon';
      icon.textContent = badge.icon;
      wrap.appendChild(icon);
    }
    const tip = document.createElement('span');
    tip.className = 'badge__tip';
    tip.textContent = badge.name;
    wrap.appendChild(tip);
    return wrap;
  }

  /* ── content feed ─────────────────────────────────────────────────────── */

  let pendingContentMedia = '';
  let pendingContentKind = '';
  let pendingContentName = '';
  let pendingContentSize = 0;

  function renderContent() {
    const grid = $('contentGrid');
    if (!grid) return;
    grid.textContent = '';
    const items = state.content || [];
    if ($('contentEmpty')) $('contentEmpty').hidden = items.length > 0;
    if ($('contentPill')) $('contentPill').textContent = items.length + (items.length === 1 ? ' post' : ' posts');
    applyContentLock();
    items
      .slice()
      .reverse()
      .forEach((entry) => grid.appendChild(buildContentCard(entry)));
  }

  /* Content is owner-curated: only @route may post, reply or edit. Everyone
     else keeps the feed but loses the composer.

     `state.owner` is the server's word, but a stale session or a state packet
     that arrived before `applyProfile` ran could leave it false for the real
     owner. Fall back to the handle we already know is ours so @route can never
     be locked out of their own feed. */
  const OWNER_HANDLE = 'route';
  function isOwnerClient() {
    if (state.owner) return true;
    return String(state.username || '').trim().toLowerCase() === OWNER_HANDLE;
  }

  function applyContentLock() {
    const composer = $('contentComposer');
    if (!composer) return;
    const locked = !isOwnerClient();
    composer.classList.toggle('is-locked', locked);
    if ($('contentComposerLock')) $('contentComposerLock').hidden = !locked;
    ['contentAttachBtn', 'contentPostBtn'].forEach((id) => {
      const btn = $(id);
      if (btn) btn.disabled = locked;
    });
    const caption = $('contentCaption');
    if (caption) {
      caption.disabled = locked;
      caption.readOnly = locked;
    }
  }

  function buildContentCard(entry) {
    const card = document.createElement('article');
    card.className = 'contentcard';
    card.dataset.id = entry.id;

    const media = document.createElement('div');
    media.className = 'contentcard__media';
    if (!entry.media) {
      /* Text-only post: no media panel at all, just the caption and the foot. */
      media.hidden = true;
    } else if (entry.mediaKind === 'video') {
      const video = document.createElement('video');
      video.src = entry.media;
      video.controls = true;
      video.playsInline = true;
      video.preload = 'metadata';
      media.appendChild(video);
      attachMediaMenu(video, entry.media, entry.fileName || mediaFileName(entry.media, 'video.mp4'));
      attachMediaMenu(media, entry.media, entry.fileName || mediaFileName(entry.media, 'video.mp4'));
    } else {
      const img = document.createElement('img');
      img.src = entry.media;
      img.alt = 'Content from ' + (entry.name || 'member');
      img.loading = 'lazy';
      img.addEventListener('click', () => openLightbox(entry.media));
      attachMediaMenu(img, entry.media, entry.fileName || mediaFileName(entry.media, 'image.png'), { image: true });
      media.appendChild(img);
    }

    const foot = document.createElement('div');
    foot.className = 'contentcard__foot';
    const av = document.createElement('span');
    av.className = 'avatar avatar--xs';
    paintAvatar(av, entry.avatar, entry.name || entry.username, {
      zoom: entry.avatarZoom,
      x: entry.avatarX,
      y: entry.avatarY,
    });
    const who = document.createElement('div');
    who.className = 'contentcard__who';
    const nm = document.createElement('span');
    nm.className = 'contentcard__name';
    nm.textContent = entry.name || entry.username;
    const meta = document.createElement('span');
    meta.className = 'contentcard__meta';
    meta.textContent = '@' + (entry.username || 'unknown') + ' · ' + dateOf(entry.at) + ' ' + timeOf(entry.at);
    who.append(nm, meta);
    foot.append(av, who);

    if (isOwnerClient()) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'contentcard__del';
      del.title = 'Delete post';
      del.textContent = 'Delete';
      del.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Delete this post?',
          text: 'It disappears from the Content feed for everyone.',
          okLabel: 'Delete post',
        });
        if (ok) send({ t: 'content-del', id: entry.id });
      });
      foot.appendChild(del);
    }

    card.append(media, foot);
    if (entry.caption) {
      const cap = document.createElement('p');
      cap.className = 'contentcard__caption';
      renderMarkdown(cap, entry.caption);
      card.insertBefore(cap, foot);
    }
    return card;
  }

  function showContentPreview() {
    const wrap = $('contentPreview');
    if (!wrap) return;
    if (!pendingContentMedia) {
      wrap.hidden = true;
      if ($('contentPreviewImg')) { $('contentPreviewImg').hidden = true; $('contentPreviewImg').removeAttribute('src'); }
      if ($('contentPreviewVideo')) { $('contentPreviewVideo').hidden = true; $('contentPreviewVideo').removeAttribute('src'); }
      return;
    }
    wrap.hidden = false;
    const img = $('contentPreviewImg');
    const video = $('contentPreviewVideo');
    if (pendingContentKind === 'video') {
      img.hidden = true;
      img.removeAttribute('src');
      video.hidden = false;
      video.src = pendingContentMedia;
    } else {
      video.hidden = true;
      video.removeAttribute('src');
      img.hidden = false;
      img.src = pendingContentMedia;
    }
    const kindLabel = pendingContentKind === 'video' ? 'Video' : pendingContentKind === 'gif' ? 'GIF' : 'Image';
    $('contentPreviewName').textContent =
      pendingContentName ||
      (pendingContentKind === 'video' ? 'clip.mp4' : pendingContentKind === 'gif' ? 'animation.gif' : 'image.png');
    $('contentPreviewMeta').textContent =
      kindLabel +
      (pendingContentSize ? ' · ' + formatBytes(pendingContentSize) : '') +
      ' · ready to post';
  }

  function clearContentDraft() {
    pendingContentMedia = '';
    pendingContentKind = '';
    pendingContentName = '';
    pendingContentSize = 0;
    showContentPreview();
  }

  function postContent() {
    if (!isOwnerClient()) {
      toast('Only @route can post in Content.', 'error');
      return;
    }
    const captionEl = $('contentCaption');
    const caption = captionEl ? captionEl.value.trim() : '';
    if (!pendingContentMedia && !caption) {
      toast('Write a caption or attach an image, GIF or video first.', 'error');
      return;
    }
    if (
      !send({
        t: 'content',
        caption,
        media: pendingContentMedia,
        mediaKind: pendingContentKind,
        fileName: pendingContentName,
        fileSize: pendingContentSize,
      })
    )
      return;
    clearContentDraft();
    if (captionEl) captionEl.value = '';
    toast('Posted to Content.');
  }

  if ($('contentAttachBtn')) {
    $('contentAttachBtn').addEventListener('click', (event) => {
      event.stopPropagation();
      const menu = $('contentAttachMenu');
      if (!menu) return;
      const wasOpen = !menu.hidden;
      hideAttachMenus();
      menu.hidden = wasOpen;
    });
  }
  document.querySelectorAll('#contentAttachMenu [data-attach]').forEach((btn) => {
    btn.addEventListener('click', () => {
      hideAttachMenus();
      const kind = btn.dataset.attach;
      const input =
        kind === 'image'
          ? $('contentFileImage')
          : kind === 'gif'
            ? $('contentFileGif')
            : $('contentFileVideo');
      if (input) input.click();
    });
  });
  ['contentFileImage', 'contentFileGif', 'contentFileVideo'].forEach((id) => {
    const field = $(id);
    if (!field) return;
    field.addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file) return;
      try {
        if (file.type === 'image/gif') {
          if (file.size > MAX_UPLOAD_BYTES) throw new Error('That GIF is larger than 25 MB.');
          pendingContentMedia = await readDataUrl(file);
          pendingContentKind = 'gif';
        } else if (file.type.startsWith('image/')) {
          if (file.size > MAX_UPLOAD_BYTES) throw new Error('That image is larger than 25 MB.');
          pendingContentMedia = await prepareUpload(file, 1920, false, 1500 * 1024);
          pendingContentKind = 'image';
        } else if (file.type.startsWith('video/')) {
          if (file.size > MAX_FILE_BYTES) throw new Error('That video is larger than 250 MB.');
          toast('Uploading ' + file.name + '…');
          const up = await uploadFile(file);
          pendingContentMedia = up.url;
          pendingContentKind = 'video';
        } else {
          throw new Error('Content accepts images, GIFs and videos.');
        }
        pendingContentName = file.name;
        pendingContentSize = file.size;
        showContentPreview();
        toast('Ready to post.');
      } catch (err) {
        toast(err.message || 'That file could not be attached.', 'error');
      }
    });
  });
  if ($('contentPreviewClear')) $('contentPreviewClear').addEventListener('click', clearContentDraft);
  if ($('contentPostBtn')) $('contentPostBtn').addEventListener('click', postContent);
  if ($('contentCaption')) {
    $('contentCaption').addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        postContent();
      }
    });
  }

  /* ── composer limits from admin settings ──────────────────────────────── */

  function applyComposerLimits() {
    const max = Number(state.settings && state.settings.maxText) || 50;
    if (input) input.maxLength = max;
    if ($('composerCount')) $('composerCount').textContent = `${input ? input.value.length : 0} / ${max}`;
    if ($('composerHint') && state.settings && state.settings.slowmode > 0) {
      $('composerHint').textContent = `Slowmode ${state.settings.slowmode}s · Enter to send`;
    }
    const lock = Boolean(state.settings && state.settings.lockChat);
    if (input) input.disabled = lock;
    if ($('sendBtn')) $('sendBtn').disabled = lock;
    if (input) input.placeholder = lock ? 'Chatroom locked by an admin' : 'Write a message…  (press / to focus)';
  }

  function showAnnouncement(text) {
    if (!text) return;
    let bar = $('announceBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'announceBar';
      bar.className = 'announce';
      const wrap = document.querySelector('.workspace');
      if (wrap) wrap.insertBefore(bar, wrap.firstChild);
    }
    bar.textContent = text;
    bar.hidden = false;
    clearTimeout(showAnnouncement.timer);
    showAnnouncement.timer = setTimeout(() => {
      bar.hidden = true;
    }, 12000);
  }

  /* ── admin panel ──────────────────────────────────────────────────────── */

  const adminState = { data: null, tab: 'users', badgeImage: '', unlocked: false, busy: false };

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function adminSend(action, extra) {
    if (adminState.busy) return;
    adminState.busy = true;
    setTimeout(() => (adminState.busy = false), 250);
    send({ t: 'admin', action, ...(extra || {}) });
  }

  function openAdmin() {
    const panel = $('adminPanel');
    if (!panel) return;
    panel.hidden = false;
    requestAnimationFrame(() => panel.classList.add('is-open'));
    $('adminGate').hidden = true;
    $('adminBody').hidden = false;
    send({ t: 'admin-auth', code: '' });
    if (!adminState.data) {
      $('adminBody').hidden = true;
      $('adminGate').hidden = false;
    }
  }

  function closeAdmin() {
    const panel = $('adminPanel');
    if (!panel) return;
    panel.classList.remove('is-open');
    setTimeout(() => {
      if (!panel.classList.contains('is-open')) panel.hidden = true;
    }, 160);
  }

  function adminUserRow(user) {
    const row = el('div', 'adminrow');
    const av = el('span', 'avatar avatar--sm');
    paintAvatar(av, user.avatar, user.name || user.username, { zoom: 100, x: 50, y: 50 });
    const info = el('div', 'adminrow__info');
    const top = el('div', 'adminrow__top');
    top.appendChild(el('span', 'adminrow__handle', '@' + user.username));
    const st = el('span', 'adminrow__status');
    paintStatus(st, user.status || 'online');
    top.appendChild(st);
    const dev = deviceBadge(user.device, user.status);
    if (!dev.hidden) top.appendChild(dev);
    if (user.displayName) top.appendChild(el('span', 'adminrow__display', user.displayName));
    if (user.owner) top.appendChild(el('span', 'adminflag adminflag--owner', 'OWNER'));
    if (user.admin && !user.owner) top.appendChild(el('span', 'adminflag', 'ADMIN'));
    if (user.banned) top.appendChild(el('span', 'adminflag adminflag--bad', 'BANNED'));
    if (user.muted) top.appendChild(el('span', 'adminflag adminflag--warn', 'MUTED'));
    if (user.hidden) top.appendChild(el('span', 'adminflag adminflag--warn', 'HIDDEN'));
    if (user.online) top.appendChild(el('span', 'adminflag adminflag--ok', 'ONLINE'));
    if (user.badge) top.appendChild(el('span', 'adminflag', user.badge.name));
    info.appendChild(top);
    const metaBits = [user.uid.toUpperCase()];
    if (user.createdAt) metaBits.push('joined ' + dateOf(user.createdAt));
    if (user.banReason) metaBits.push(user.banReason);
    info.appendChild(el('span', 'adminrow__meta', metaBits.join(' · ')));
    if (user.bio) info.appendChild(el('span', 'adminrow__bio', '“' + user.bio + '”'));

    const acts = el('div', 'adminrow__acts');
    const mk = (label, cls, fn, disabled) => {
      const b = el('button', 'adminbtn ' + (cls || ''), label);
      b.type = 'button';
      if (disabled) b.disabled = true;
      b.addEventListener('click', fn);
      acts.appendChild(b);
    };
    if (!user.owner) {
      mk(user.banned ? 'Unban' : 'Ban', user.banned ? '' : 'adminbtn--danger', () => {
        if (user.banned) adminSend('unban', { uid: user.uid });
        else {
          const reason = window.prompt('Reason for banning @' + user.username + '?', '');
          if (reason !== null) adminSend('ban', { uid: user.uid, reason });
        }
      });
      mk(user.muted ? 'Unmute' : 'Mute', '', () => adminSend(user.muted ? 'unmute' : 'mute', { uid: user.uid }));
      mk(user.admin ? 'Unwhitelist' : 'Whitelist', '', () => adminSend(user.admin ? 'unwhitelist' : 'whitelist', { uid: user.uid }));
    }
    mk('Rename', '', () => {
      const next = window.prompt('New username for @' + user.username, user.username);
      if (next) adminSend('rename', { uid: user.uid, username: next });
    }, user.owner);
    mk('Clear bio', '', () => adminSend('clear-bio', { uid: user.uid }));
    mk('Reset avatar', '', () => adminSend('reset-avatar', { uid: user.uid }));
    mk('Reset banner', '', () => adminSend('reset-banner', { uid: user.uid }));
    mk('Purge msgs', '', () => adminSend('purge-user-msgs', { uid: user.uid }));
    mk('Clear DMs', '', () => adminSend('clear-dms', { uid: user.uid }));
    mk('Sign out', '', () => adminSend('kick', { uid: user.uid }), user.owner);

    row.append(av, info, acts);
    return row;
  }

  function renderAdmin() {
    const data = adminState.data;
    if (!data) return;
    if ($('adminGate')) $('adminGate').hidden = true;
    if ($('adminBody')) $('adminBody').hidden = false;
    if ($('adminWho')) {
      $('adminWho').textContent = data.you && data.you.owner ? 'Owner console · @' + data.you.username : 'Admin console · @' + (data.you ? data.you.username : '');
    }

    /* Overview strip + tab counters, so the console reads at a glance. */
    const counts = {
      users: (data.users || []).length,
      messages: (data.messages || []).length,
      content: (data.content || []).length,
      badges: Object.keys(data.badges || {}).length,
      admins: (data.admins || []).length,
    };
    const statMap = {
      adminStatUsers: counts.users,
      adminStatMessages: counts.messages,
      adminStatContent: counts.content,
      adminStatBadges: counts.badges,
      adminStatOnline: (data.stats && data.stats.online) || 0,
      adminStatBanned: (data.stats && data.stats.banned) || 0,
      adminStatMuted: (data.stats && data.stats.muted) || 0,
      adminStatDoxes: (data.stats && data.stats.doxes) || 0,
    };
    Object.keys(statMap).forEach((id) => {
      if ($(id)) $(id).textContent = String(statMap[id]);
    });

    /* Server health strip */
    const health = $('adminHealth');
    if (health) {
      health.textContent = '';
      const srv = data.server || {};
      const stats = data.stats || {};
      const chip = (k, v, cls) => {
        const c = el('span', 'admin__health-chip' + (cls ? ' ' + cls : ''));
        c.appendChild(el('span', 'admin__health-k', k));
        c.appendChild(el('b', 'admin__health-v', String(v)));
        return c;
      };
      const up = Number(srv.uptime) || 0;
      const upText = up >= 3600 ? `${Math.floor(up / 3600)}h ${Math.floor((up % 3600) / 60)}m` : `${Math.floor(up / 60)}m ${up % 60}s`;
      health.appendChild(chip('Build', srv.build || '—'));
      health.appendChild(chip('Uptime', upText));
      health.appendChild(chip('Memory', (srv.memory || 0) + ' MB'));
      health.appendChild(chip('Sockets', srv.sockets || 0));
      health.appendChild(chip('Node', srv.node || '—'));
      health.appendChild(chip('New today', stats.accountsToday || 0, 'admin__health-chip--ok'));
      health.appendChild(chip('New this week', stats.accountsWeek || 0, 'admin__health-chip--ok'));
      health.appendChild(chip('Hidden', stats.hidden || 0));
    }
    document.querySelectorAll('[data-admin-count]').forEach((node) => {
      const key = node.dataset.adminCount;
      node.textContent = counts[key] == null ? '' : String(counts[key]);
    });

    /* users */
    const users = $('adminUsers');
    if (users) {
      users.textContent = '';
      const head = el('div', 'adminpane__head');
      head.appendChild(el('h3', null, 'Members'));
      head.appendChild(el('span', 'adminpane__count', String((data.users || []).length) + ' accounts'));
      users.appendChild(head);
      (data.users || []).forEach((u) => users.appendChild(adminUserRow(u)));
    }

    /* messages */
    const msgs = $('adminMessages');
    if (msgs) {
      msgs.textContent = '';
      const head = el('div', 'adminpane__head');
      head.appendChild(el('h3', null, 'Recent messages'));
      head.appendChild(el('span', 'adminpane__count', String((data.messages || []).length) + ' rows'));
      msgs.appendChild(head);
      (data.messages || [])
        .slice()
        .reverse()
        .forEach((m) => {
          const row = el('div', 'adminrow adminrow--msg');
          const info = el('div', 'adminrow__info');
          info.appendChild(el('span', 'adminrow__handle', '@' + (m.username || 'unknown')));
          info.appendChild(el('span', 'adminrow__meta', (m.text || (m.media ? '[' + (m.mediaKind || 'media') + ']' : '')) + ' · ' + dateOf(m.at) + ' ' + timeOf(m.at)));
          row.appendChild(info);
          if (!m.deleted) {
            const b = el('button', 'adminbtn adminbtn--danger', 'Delete');
            b.type = 'button';
            b.addEventListener('click', () => adminSend('del-msg', { id: m.id }));
            row.appendChild(b);
          } else {
            row.appendChild(el('span', 'adminflag adminflag--bad', 'DELETED'));
          }
          msgs.appendChild(row);
        });
    }

    /* content */
    const content = $('adminContent');
    if (content) {
      content.textContent = '';
      const head = el('div', 'adminpane__head');
      head.appendChild(el('h3', null, 'Content posts'));
      head.appendChild(el('span', 'adminpane__count', String((data.content || []).length) + ' posts'));
      content.appendChild(head);
      (data.content || [])
        .slice()
        .reverse()
        .forEach((c) => {
          const row = el('div', 'adminrow adminrow--msg');
          const info = el('div', 'adminrow__info');
          info.appendChild(el('span', 'adminrow__handle', '@' + (c.username || 'unknown')));
          info.appendChild(el('span', 'adminrow__meta', (c.mediaKind || 'media') + ' · ' + dateOf(c.at) + ' ' + timeOf(c.at)));
          row.appendChild(info);
          const b = el('button', 'adminbtn adminbtn--danger', 'Delete');
          b.type = 'button';
          b.addEventListener('click', () => adminSend('del-content', { id: c.id }));
          row.appendChild(b);
          content.appendChild(row);
        });
    }

    /* badges */
    const target = $('adminBadgeTarget');
    if (target) {
      const prev = target.value;
      target.textContent = '';
      (data.users || []).forEach((u) => {
        const opt = document.createElement('option');
        opt.value = u.uid;
        opt.textContent = '@' + u.username + (u.badge ? ' (has ' + u.badge.name + ')' : '');
        target.appendChild(opt);
      });
      if (prev) target.value = prev;
    }
    const badges = $('adminBadges');
    if (badges) {
      badges.textContent = '';
      const head = el('div', 'adminpane__head');
      head.appendChild(el('h3', null, 'Active badges'));
      head.appendChild(el('span', 'adminpane__count', String(Object.keys(data.badges || {}).length) + ' given'));
      badges.appendChild(head);
      (data.users || [])
        .filter((u) => u.badge)
        .forEach((u) => {
          const row = el('div', 'adminrow');
          const info = el('div', 'adminrow__info');
          const top = el('div', 'adminrow__top');
          top.appendChild(el('span', 'adminrow__handle', '@' + u.username));
          const b = buildBadge(u.uid);
          if (b) top.appendChild(b);
          info.appendChild(top);
          row.appendChild(info);
          const btn = el('button', 'adminbtn adminbtn--danger', 'Remove badge');
          btn.type = 'button';
          btn.addEventListener('click', () => adminSend('badge-clear', { uid: u.uid }));
          row.appendChild(btn);
          badges.appendChild(row);
        });
    }

    /* admins */
    const admins = $('adminAdmins');
    if (admins) {
      admins.textContent = '';
      const head = el('div', 'adminpane__head');
      head.appendChild(el('h3', null, 'Admin access'));
      head.appendChild(el('span', 'adminpane__count', String((data.admins || []).length) + ' whitelisted'));
      admins.appendChild(head);
      (data.users || [])
        .filter((u) => u.admin || u.owner)
        .forEach((u) => {
          const row = el('div', 'adminrow');
          const info = el('div', 'adminrow__info');
          const top = el('div', 'adminrow__top');
          top.appendChild(el('span', 'adminrow__handle', '@' + u.username));
          top.appendChild(el('span', 'adminflag ' + (u.owner ? 'adminflag--owner' : ''), u.owner ? 'OWNER' : 'ADMIN'));
          info.appendChild(top);
          row.appendChild(info);
          if (!u.owner) {
            const btn = el('button', 'adminbtn adminbtn--danger', 'Remove');
            btn.type = 'button';
            btn.addEventListener('click', () => adminSend('unwhitelist', { uid: u.uid }));
            row.appendChild(btn);
          }
          admins.appendChild(row);
        });
    }

    /* settings */
    const settings = $('adminSettings');
    if (settings) {
      settings.textContent = '';
      const s = data.settings || {};
      const head = el('div', 'adminpane__head');
      head.appendChild(el('h3', null, 'Console settings'));
      head.appendChild(el('span', 'adminpane__count', 'live for everyone'));
      settings.appendChild(head);

      const toggle = (label, key, value, hint) => {
        const row = el('div', 'adminrow');
        const info = el('div', 'adminrow__info');
        info.appendChild(el('span', 'adminrow__handle', label));
        if (hint) info.appendChild(el('span', 'adminrow__meta', hint));
        row.appendChild(info);
        const btn = el('button', 'adminbtn ' + (value ? 'adminbtn--danger' : ''), value ? 'On' : 'Off');
        btn.type = 'button';
        btn.addEventListener('click', () => adminSend(key, { value: !value }));
        row.appendChild(btn);
        settings.appendChild(row);
      };
      toggle('Lock chatroom', 'lock-chat', Boolean(s.lockChat), 'Nobody can post new messages.');
      toggle('Lock content feed', 'lock-content', Boolean(s.lockContent), 'Nobody can post videos or GIFs.');
      toggle('Registration open', 'registration', s.registration !== false, 'Allow new accounts to register.');
      toggle('Maintenance mode', 'maintenance', Boolean(s.maintenance), 'Show a maintenance notice to members.');

      const numberRow = (label, action, value, min, max, hint) => {
        const row = el('div', 'adminrow');
        const info = el('div', 'adminrow__info');
        info.appendChild(el('span', 'adminrow__handle', label));
        if (hint) info.appendChild(el('span', 'adminrow__meta', hint));
        row.appendChild(info);
        const field = document.createElement('input');
        field.type = 'number';
        field.className = 'admininput';
        field.min = String(min);
        field.max = String(max);
        field.value = String(value);
        const btn = el('button', 'adminbtn', 'Save');
        btn.type = 'button';
        btn.addEventListener('click', () => adminSend(action, { value: Number(field.value) }));
        row.append(field, btn);
        settings.appendChild(row);
      };
      numberRow('Slowmode (seconds)', 'slowmode', s.slowmode || 0, 0, 300, '0 turns slowmode off.');
      numberRow('Message length limit', 'max-text', s.maxText || 50, 10, 500, 'Applies to new chat messages.');

      const annRow = el('div', 'adminrow');
      const annInfo = el('div', 'adminrow__info');
      annInfo.appendChild(el('span', 'adminrow__handle', 'Announcement'));
      annInfo.appendChild(el('span', 'adminrow__meta', 'Shown as a banner to everyone.'));
      annRow.appendChild(annInfo);
      const annInput = document.createElement('input');
      annInput.type = 'text';
      annInput.className = 'admininput admininput--wide';
      annInput.maxLength = 200;
      annInput.value = s.announcement || '';
      annInput.placeholder = 'Type an announcement…';
      const annBtn = el('button', 'adminbtn', 'Send');
      annBtn.type = 'button';
      annBtn.addEventListener('click', () => adminSend('announce', { text: annInput.value }));
      annRow.append(annInput, annBtn);
      settings.appendChild(annRow);

      const exportRow = el('div', 'adminrow');
      const exInfo = el('div', 'adminrow__info');
      exInfo.appendChild(el('span', 'adminrow__handle', 'Export state'));
      exInfo.appendChild(el('span', 'adminrow__meta', 'Download a JSON backup of all messages, accounts and settings.'));
      exportRow.appendChild(exInfo);
      const exBtn = el('button', 'adminbtn', 'Download');
      exBtn.type = 'button';
      exBtn.addEventListener('click', () => adminSend('export'));
      exportRow.appendChild(exBtn);
      settings.appendChild(exportRow);
    }

    /* audit */
    const audit = $('adminAudit');
    if (audit) {
      audit.textContent = '';
      const head = el('div', 'adminpane__head');
      head.appendChild(el('h3', null, 'Audit log'));
      head.appendChild(el('span', 'adminpane__count', String((data.audit || []).length) + ' entries'));
      audit.appendChild(head);
      (data.audit || []).forEach((entry) => {
        const row = el('div', 'adminrow adminrow--msg');
        const info = el('div', 'adminrow__info');
        info.appendChild(el('span', 'adminrow__handle', '@' + entry.by + ' · ' + entry.action));
        info.appendChild(el('span', 'adminrow__meta', entry.detail + ' · ' + dateOf(entry.at) + ' ' + timeOf(entry.at)));
        row.appendChild(info);
        audit.appendChild(row);
      });
    }
  }

  if ($('adminOpen')) $('adminOpen').addEventListener('click', openAdmin);
  if ($('adminClose')) $('adminClose').addEventListener('click', closeAdmin);
  if ($('adminScrim')) $('adminScrim').addEventListener('click', closeAdmin);
  if ($('adminUnlock')) {
    $('adminUnlock').addEventListener('click', () => {
      const code = ($('adminCode').value || '').trim();
      if (!code) {
        $('adminGateMsg').textContent = 'Enter the access code.';
        $('adminGateMsg').className = 'admin__gate-msg is-error';
        return;
      }
      adminState.unlocked = true;
      send({ t: 'admin-auth', code });
    });
  }
  if ($('adminCode')) {
    $('adminCode').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') $('adminUnlock').click();
    });
  }
  document.querySelectorAll('#adminTabs [data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      adminState.tab = btn.dataset.adminTab;
      document.querySelectorAll('#adminTabs [data-admin-tab]').forEach((b) => b.classList.toggle('is-active', b === btn));
      document.querySelectorAll('.admin__pane').forEach((pane) => {
        pane.classList.toggle('is-active', pane.dataset.adminPane === adminState.tab);
      });
    });
  });
  /* Live preview of the badge mark: image wins, icon is the fallback. */
  function syncBadgePreview() {
    const box = $('adminBadgePreview');
    if (!box) return;
    const icon = ($('adminBadgeIcon').value || '').trim();
    const image = adminState.badgeImage;
    box.textContent = '';
    if (image) {
      const img = document.createElement('img');
      img.className = 'badge__img';
      img.src = image;
      img.alt = '';
      box.appendChild(img);
    } else if (icon) {
      const span = document.createElement('span');
      span.className = 'badge__icon';
      span.textContent = icon;
      box.appendChild(span);
    } else {
      const span = document.createElement('span');
      span.className = 'badge__icon badge__icon--empty';
      span.textContent = '?';
      box.appendChild(span);
    }
    const tip = document.createElement('span');
    tip.className = 'badge__tip';
    tip.textContent = ($('adminBadgeName').value || '').trim() || 'Badge name';
    box.appendChild(tip);
    box.dataset.empty = image || icon ? 'false' : 'true';
    if ($('adminBadgePreviewName')) {
      $('adminBadgePreviewName').textContent = ($('adminBadgeName').value || '').trim() || 'No name yet';
    }
  }

  if ($('adminBadgeFile')) {
    $('adminBadgeFile').addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file) return;
      try {
        adminState.badgeImage = await prepareBadgeImage(file);
        toast('Badge image ready — background removed.');
      } catch (err) {
        toast(err.message || 'That image could not be used.', 'error');
      }
      syncBadgePreview();
    });
  }
  if ($('adminBadgeIcon')) $('adminBadgeIcon').addEventListener('input', syncBadgePreview);
  if ($('adminBadgeName')) $('adminBadgeName').addEventListener('input', syncBadgePreview);
  document.querySelectorAll('#adminBadgePresets [data-badge-icon]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!$('adminBadgeIcon')) return;
      $('adminBadgeIcon').value = btn.dataset.badgeIcon || '';
      /* Picking an icon clears a previously uploaded image so the preview is
       * honest about which mark will actually be used. */
      adminState.badgeImage = '';
      document.querySelectorAll('#adminBadgePresets .admin__badgepreset').forEach((b) => {
        b.classList.toggle('is-active', b === btn);
      });
      syncBadgePreview();
    });
  });
  if ($('adminBadgeClearMark')) {
    $('adminBadgeClearMark').addEventListener('click', () => {
      adminState.badgeImage = '';
      if ($('adminBadgeIcon')) $('adminBadgeIcon').value = '';
      syncBadgePreview();
    });
  }
  if ($('adminBadgeGive')) {
    $('adminBadgeGive').addEventListener('click', () => {
      const uidValue = $('adminBadgeTarget').value;
      const name = ($('adminBadgeName').value || '').trim();
      const icon = ($('adminBadgeIcon').value || '').trim();
      if (!uidValue) return toast('Pick a member first.', 'error');
      /* A badge is a mark, so the image/icon has to exist before it is given. */
      if (!adminState.badgeImage && !icon) {
        return toast('Add a badge image or icon first.', 'error');
      }
      if (!name) return toast('Give the badge a name.', 'error');
      adminSend('badge-set', { uid: uidValue, name, icon, image: adminState.badgeImage });
      $('adminBadgeName').value = '';
      $('adminBadgeIcon').value = '';
      adminState.badgeImage = '';
      syncBadgePreview();
    });
  }
  syncBadgePreview();

  function boot() {
    loadPrefs();
    loadLocalStatus();
    restoreWebhookOpen();
    startUpdateWatch();

    /* no native context menu anywhere in the console */
    document.addEventListener('contextmenu', (event) => event.preventDefault());

    const token = localStorage.getItem(LS_TOKEN);
    const granted = localStorage.getItem(LS_SESSION) === 'granted';

    if (token && granted) {
      showBoot('Restoring secure session…');
      api('/api/me?token=' + encodeURIComponent(token))
        .then((result) => {
          applyProfile(result.profile);
          enterConsole();
        })
        .catch(() => {
          hideBoot();
          localStorage.removeItem(LS_TOKEN);
          localStorage.removeItem(LS_SESSION);
          showScreen('auth');
          setTimeout(() => codeInput.focus(), 90);
        });
    } else {
      showScreen('auth');
      setTimeout(() => codeInput.focus(), 90);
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

    /* The desktop placeholder is too long for a phone composer, where the
       send button eats most of the row. Swap in a short one below 560px. */
    const composerInput = document.getElementById('messageInput');
    if (composerInput) {
      const shortPlaceholder = 'Write a message\u2026';
      const longPlaceholder = composerInput.placeholder;
      const fitPlaceholder = () => {
        composerInput.placeholder = window.matchMedia('(max-width: 560px)').matches
          ? shortPlaceholder
          : longPlaceholder;
      };
      fitPlaceholder();
      window.addEventListener('resize', fitPlaceholder);
    }

    window.addEventListener('beforeunload', () => {
      if (ws) ws.close();
    });
  }

  boot();
})();
