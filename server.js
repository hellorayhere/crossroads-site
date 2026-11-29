'use strict';

const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

const LIMITS = {
  name: 15,
  text: 2000,
  doxTitle: 80,
  doxBody: 6000,
  avatar: 900 * 1024,
  media: 1200 * 1024,
  messages: 400,
  doxes: 250,
};

/* ---------------------------------------------------------------- state -- */

let state = { messages: [], doxes: [], profiles: {} };

try {
  if (fs.existsSync(STATE_FILE)) {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (raw && typeof raw === 'object') {
      state.messages = Array.isArray(raw.messages) ? raw.messages : [];
      state.doxes = Array.isArray(raw.doxes) ? raw.doxes : [];
      state.profiles = raw.profiles && typeof raw.profiles === 'object' ? raw.profiles : {};
    }
  }
} catch (err) {
  console.error('state load failed:', err.message);
}

let saveTimer = null;
function persist() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(STATE_FILE, JSON.stringify(state));
    } catch (err) {
      console.error('state save failed:', err.message);
    }
  }, 800);
}

/* ------------------------------------------------------------- helpers -- */

const uid = () => crypto.randomBytes(9).toString('hex');
const clean = (value, max) => {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
};
const isDataImage = (value) =>
  typeof value === 'string' && /^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i.test(value);

/* ------------------------------------------------------------- sockets -- */

const server = http.createServer();
const app = express();

app.disable('x-powered-by');
app.use(express.static(path.join(ROOT, 'site'), { extensions: ['html'], maxAge: '1h' }));
app.get('/healthz', (_req, res) => res.json({ ok: true, clients: sockets.size }));

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 2 * 1024 * 1024 });

/** ws -> { uid, name, avatar, joinedAt, hits: [] } */
const sockets = new Map();

function online() {
  const seen = new Map();
  for (const meta of sockets.values()) {
    if (!meta.uid) continue;
    const prev = seen.get(meta.uid);
    if (prev) prev.connections += 1;
    else
      seen.set(meta.uid, {
        uid: meta.uid,
        name: meta.name,
        avatar: meta.avatar,
        joinedAt: meta.joinedAt,
        connections: 1,
      });
  }
  return [...seen.values()].sort((a, b) => a.joinedAt - b.joinedAt);
}

function send(ws, payload) {
  if (ws.readyState === ws.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch (_) {
      /* ignore */
    }
  }
}

function broadcast(payload, skip) {
  const data = JSON.stringify(payload);
  for (const ws of sockets.keys()) {
    if (ws === skip) continue;
    if (ws.readyState === ws.OPEN) {
      try {
        ws.send(data);
      } catch (_) {
        /* ignore */
      }
    }
  }
}

function snapshot() {
  return {
    t: 'state',
    messages: state.messages.slice(-LIMITS.messages),
    doxes: state.doxes.slice(-LIMITS.doxes),
    online: online(),
    limits: LIMITS,
  };
}

function rateLimited(meta) {
  const now = Date.now();
  meta.hits = meta.hits.filter((t) => now - t < 6000);
  if (meta.hits.length >= 12) return true;
  meta.hits.push(now);
  return false;
}

function touchProfile(meta) {
  if (!meta.uid) return;
  state.profiles[meta.uid] = { name: meta.name, avatar: meta.avatar };
  persist();
}

wss.on('connection', (ws) => {
  const meta = { uid: null, name: '', avatar: '', joinedAt: Date.now(), hits: [] };
  sockets.set(ws, meta);

  ws.on('message', (buffer) => {
    let msg;
    try {
      msg = JSON.parse(buffer.toString());
    } catch (_) {
      return;
    }
    if (!msg || typeof msg.t !== 'string') return;

    /* ---- handshake ---- */
    if (msg.t === 'init') {
      const supplied = clean(msg.uid, 40);
      const known = /^[a-f0-9]{6,40}$/.test(supplied) ? supplied : uid();
      meta.uid = known;
      const saved = state.profiles[known] || {};
      meta.name = clean(msg.name, LIMITS.name) || saved.name || 'anonymous';
      meta.avatar = isDataImage(msg.avatar) && msg.avatar.length <= LIMITS.avatar ? msg.avatar : saved.avatar || '';
      meta.joinedAt = Date.now();
      touchProfile(meta);
      send(ws, { ...snapshot(), you: { uid: meta.uid, name: meta.name, avatar: meta.avatar } });
      broadcast({ t: 'presence', online: online() });
      return;
    }

    if (!meta.uid) return;
    if (rateLimited(meta)) {
      send(ws, { t: 'error', message: 'Slow down — too many actions.' });
      return;
    }

    /* ---- profile ---- */
    if (msg.t === 'profile') {
      const name = clean(msg.name, LIMITS.name);
      if (name.length < 2) {
        send(ws, { t: 'error', message: 'Username needs at least 2 characters.' });
        return;
      }
      meta.name = name;
      if (isDataImage(msg.avatar) && msg.avatar.length <= LIMITS.avatar) meta.avatar = msg.avatar;
      else if (msg.avatar === '') meta.avatar = '';
      touchProfile(meta);
      broadcast({ t: 'profile', uid: meta.uid, name: meta.name, avatar: meta.avatar });
      broadcast({ t: 'presence', online: online() });
      return;
    }

    /* ---- chat ---- */
    if (msg.t === 'msg') {
      const text = clean(msg.text, LIMITS.text);
      const media = isDataImage(msg.media) && msg.media.length <= LIMITS.media ? msg.media : '';
      if (!text && !media) return;
      const entry = {
        id: uid(),
        uid: meta.uid,
        name: meta.name,
        avatar: meta.avatar,
        text,
        media,
        at: Date.now(),
        editedAt: 0,
        deleted: false,
      };
      state.messages.push(entry);
      if (state.messages.length > LIMITS.messages) state.messages = state.messages.slice(-LIMITS.messages);
      persist();
      broadcast({ t: 'msg', message: entry });
      return;
    }

    if (msg.t === 'edit') {
      const entry = state.messages.find((m) => m.id === msg.id);
      if (!entry || entry.uid !== meta.uid || entry.deleted) return;
      const text = clean(msg.text, LIMITS.text);
      if (!text && !entry.media) return;
      entry.text = text;
      entry.editedAt = Date.now();
      persist();
      broadcast({ t: 'msg-edit', id: entry.id, text: entry.text, editedAt: entry.editedAt });
      return;
    }

    if (msg.t === 'del') {
      const entry = state.messages.find((m) => m.id === msg.id);
      if (!entry || entry.uid !== meta.uid) return;
      entry.deleted = true;
      entry.text = '';
      entry.media = '';
      persist();
      broadcast({ t: 'msg-del', id: entry.id });
      return;
    }

    /* ---- doxes ---- */
    if (msg.t === 'dox') {
      const title = clean(msg.title, LIMITS.doxTitle);
      const body = clean(msg.body, LIMITS.doxBody);
      if (body.length < 2) {
        send(ws, { t: 'error', message: 'Entry is too short.' });
        return;
      }
      const entry = {
        id: uid(),
        uid: meta.uid,
        name: meta.name,
        avatar: meta.avatar,
        title: title || 'Untitled entry',
        body,
        at: Date.now(),
      };
      state.doxes.push(entry);
      if (state.doxes.length > LIMITS.doxes) state.doxes = state.doxes.slice(-LIMITS.doxes);
      persist();
      broadcast({ t: 'dox', entry });
      return;
    }

    if (msg.t === 'dox-del') {
      const idx = state.doxes.findIndex((d) => d.id === msg.id);
      if (idx === -1) return;
      if (state.doxes[idx].uid !== meta.uid) return;
      state.doxes.splice(idx, 1);
      persist();
      broadcast({ t: 'dox-del', id: msg.id });
    }
  });

  ws.on('close', () => {
    sockets.delete(ws);
    broadcast({ t: 'presence', online: online() });
  });

  ws.on('error', () => sockets.delete(ws));

  send(ws, { t: 'ready', online: online() });
});

setInterval(() => {
  for (const ws of sockets.keys()) {
    if (ws.readyState === ws.OPEN) {
      try {
        ws.ping();
      } catch (_) {
        /* ignore */
      }
    }
  }
}, 25000);

server.on('request', app);
server.listen(PORT, () => console.log(`crossroads listening on ${PORT}`));
