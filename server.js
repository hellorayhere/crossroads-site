'use strict';

const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const storage = require('./storage');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

const LIMITS = {
  username: 15,
  display: 24,
  password: 72,
  text: 2000,
  doxTitle: 80,
  doxBody: 6000,
  avatar: 25 * 1024 * 1024,
  media: 25 * 1024 * 1024,
  reply: 160,
  messages: 400,
  doxes: 250,
};

const TOMBSTONE_MS = 2 * 60 * 1000;

/* ---------------------------------------------------------------- state -- */

let state = { messages: [], doxes: [], accounts: {}, sessions: {} };

/* Everything is mirrored to durable storage (a private GitHub repo) because
   Render's free tier wipes the local disk on every deploy and restart. */
function persist() {
  storage.save(() => state);
}

/* Union two copies of the state so a deploy overlap (old instance still
   running while the new one boots) can never drop messages or accounts. */
function mergeStates(local, remote) {
  const merged = {
    messages: [], doxes: [], accounts: {}, sessions: {},
  };
  const byId = (a, b) => (a.at || 0) - (b.at || 0);

  const messages = new Map();
  for (const entry of [...(remote.messages || []), ...(local.messages || [])]) {
    if (entry && entry.id) messages.set(entry.id, entry);
  }
  merged.messages = [...messages.values()].sort(byId).slice(-LIMITS.messages);

  const doxes = new Map();
  for (const entry of [...(remote.doxes || []), ...(local.doxes || [])]) {
    if (entry && entry.id) doxes.set(entry.id, entry);
  }
  merged.doxes = [...doxes.values()].sort(byId).slice(-LIMITS.doxes);

  merged.accounts = { ...(remote.accounts || {}), ...(local.accounts || {}) };
  merged.sessions = { ...(remote.sessions || {}), ...(local.sessions || {}) };
  return merged;
}

/* ------------------------------------------------------------- helpers -- */

const uid = () => crypto.randomBytes(9).toString('hex');
const token = () => crypto.randomBytes(24).toString('hex');

const clean = (value, max) => {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
};

const isDataImage = (value) =>
  typeof value === 'string' && /^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i.test(value);

const USERNAME_RE = /^[a-zA-Z0-9._-]{2,15}$/;

function usernameKey(name) {
  return String(name || '').toLowerCase();
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function makePassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: hashPassword(password, salt) };
}

function verifyPassword(password, account) {
  if (!account || !account.salt || !account.hash) return false;
  const candidate = Buffer.from(hashPassword(password, account.salt), 'hex');
  const known = Buffer.from(account.hash, 'hex');
  if (candidate.length !== known.length) return false;
  return crypto.timingSafeEqual(candidate, known);
}

function publicProfile(account) {
  return {
    uid: account.uid,
    username: account.username,
    displayName: account.displayName || '',
    name: account.displayName || account.username,
    avatar: storage.present(account.avatar || ''),
  };
}

function accountByUid(uidValue) {
  for (const key of Object.keys(state.accounts)) {
    if (state.accounts[key].uid === uidValue) return state.accounts[key];
  }
  return null;
}

function accountByToken(value) {
  if (!value || typeof value !== 'string') return null;
  const key = state.sessions[value];
  if (!key) return null;
  return state.accounts[key] || null;
}

/* ------------------------------------------------------------- sockets -- */

const server = http.createServer();
const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '40mb' }));

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 40 * 1024 * 1024 });

/** ws -> { uid, account, joinedAt, hits: [] } */
const sockets = new Map();

function online() {
  const seen = new Map();
  for (const meta of sockets.values()) {
    if (!meta.account) continue;
    const acc = meta.account;
    const prev = seen.get(acc.uid);
    if (prev) prev.connections += 1;
    else
      seen.set(acc.uid, {
        uid: acc.uid,
        username: acc.username,
        displayName: acc.displayName || '',
        name: acc.displayName || acc.username,
        avatar: storage.present(acc.avatar || ''),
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

function presentMessage(entry) {
  return { ...entry, avatar: storage.present(entry.avatar || ''), media: storage.present(entry.media || '') };
}

function presentDox(entry) {
  return { ...entry, avatar: storage.present(entry.avatar || '') };
}

function snapshot() {
  return {
    t: 'state',
    messages: state.messages.slice(-LIMITS.messages).map(presentMessage),
    doxes: state.doxes.slice(-LIMITS.doxes).map(presentDox),
    online: online(),
    limits: LIMITS,
  };
}

function rateLimited(meta) {
  const now = Date.now();
  meta.hits = meta.hits.filter((t) => now - t < 6000);
  if (meta.hits.length >= 16) return true;
  meta.hits.push(now);
  return false;
}

/* --------------------------------------------------------------- routes -- */

app.get('/healthz', (_req, res) =>
  res.json({ ok: true, clients: sockets.size, durable: storage.enabled, store: storage.enabled ? storage.repo : '' })
);

app.post('/api/username-check', (req, res) => {
  const username = clean(req.body && req.body.username, LIMITS.username);
  if (!USERNAME_RE.test(username)) {
    return res.json({
      available: false,
      reason: '2–15 characters. Letters, numbers, dot, dash or underscore.',
    });
  }
  const taken = Boolean(state.accounts[usernameKey(username)]);
  res.json({ available: !taken, reason: taken ? 'That username is already taken.' : '' });
});

app.post('/api/register', async (req, res) => {
  const body = req.body || {};
  const username = clean(body.username, LIMITS.username);
  const password = typeof body.password === 'string' ? body.password : '';
  const displayName = clean(body.displayName, LIMITS.display);
  let avatar = isDataImage(body.avatar) && body.avatar.length <= LIMITS.avatar ? body.avatar : '';
  if (avatar) avatar = await storage.ingest(avatar);

  if (!USERNAME_RE.test(username)) {
    return res.status(400).json({ error: 'Username must be 2–15 characters, letters, numbers, dot, dash or underscore.' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password needs at least 6 characters.' });
  }
  if (password.length > LIMITS.password) {
    return res.status(400).json({ error: 'Password is too long.' });
  }
  if (state.accounts[usernameKey(username)]) {
    return res.status(409).json({ error: 'That username is already taken.' });
  }

  const { salt, hash } = makePassword(password);
  const account = {
    uid: uid(),
    username,
    displayName,
    salt,
    hash,
    avatar,
    createdAt: Date.now(),
  };
  state.accounts[usernameKey(username)] = account;

  const sessionToken = token();
  state.sessions[sessionToken] = usernameKey(username);
  persist();

  res.json({ token: sessionToken, profile: publicProfile(account) });
});

app.post('/api/login', (req, res) => {
  const body = req.body || {};
  const username = clean(body.username, LIMITS.username);
  const password = typeof body.password === 'string' ? body.password : '';
  const account = state.accounts[usernameKey(username)];

  if (!account || !verifyPassword(password, account)) {
    return res.status(401).json({ error: 'Username or password is incorrect.' });
  }

  const sessionToken = token();
  state.sessions[sessionToken] = usernameKey(username);
  persist();
  res.json({ token: sessionToken, profile: publicProfile(account) });
});

app.post('/api/logout', (req, res) => {
  const value = req.body && req.body.token;
  if (value && state.sessions[value]) {
    delete state.sessions[value];
    persist();
  }
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const account = accountByToken(req.query.token);
  if (!account) return res.status(401).json({ error: 'Session expired.' });
  res.json({ profile: publicProfile(account) });
});

app.get('/blob/:id', async (req, res) => {
  try {
    const buffer = await storage.readBlob(req.params.id);
    if (!buffer) return res.status(404).end();
    res.setHeader('Content-Type', 'image/*');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(buffer);
  } catch (err) {
    console.error('blob route failed:', err.message);
    res.status(500).end();
  }
});

app.use(express.static(path.join(ROOT, 'site'), { extensions: ['html'], maxAge: '1h' }));

/* ---------------------------------------------------------------- socket -- */

wss.on('connection', (ws) => {
  const meta = { uid: null, account: null, joinedAt: Date.now(), hits: [] };
  sockets.set(ws, meta);

  ws.on('message', async (buffer) => {
    let msg;
    try {
      msg = JSON.parse(buffer.toString());
    } catch (_) {
      return;
    }
    if (!msg || typeof msg.t !== 'string') return;

    /* ---- handshake ---- */
    if (msg.t === 'init') {
      const account = accountByToken(msg.token);
      if (!account) {
        send(ws, { t: 'auth-required' });
        return;
      }
      meta.account = account;
      meta.uid = account.uid;
      meta.joinedAt = Date.now();
      send(ws, { ...snapshot(), you: publicProfile(account) });
      broadcast({ t: 'presence', online: online() });
      return;
    }

    if (!meta.account) {
      send(ws, { t: 'auth-required' });
      return;
    }

    const account = meta.account;

    /* ---- profile ---- */
    if (msg.t === 'profile') {
      const displayName = clean(msg.displayName, LIMITS.display);
      let username = account.username;

      if (typeof msg.username === 'string' && msg.username.trim()) {
        const next = clean(msg.username, LIMITS.username);
        if (!USERNAME_RE.test(next)) {
          send(ws, { t: 'error', message: 'Username must be 2–15 characters.' });
          return;
        }
        if (usernameKey(next) !== usernameKey(account.username)) {
          const holder = state.accounts[usernameKey(next)];
          if (holder && holder.uid !== account.uid) {
            send(ws, { t: 'error', message: 'That username is already taken.' });
            return;
          }
          delete state.accounts[usernameKey(account.username)];
          username = next;
        } else {
          username = next;
        }
      }

      account.username = username;
      account.displayName = displayName;
      if (isDataImage(msg.avatar) && msg.avatar.length <= LIMITS.avatar) {
        account.avatar = await storage.ingest(msg.avatar);
      } else if (msg.avatar === '') {
        account.avatar = '';
      }

      state.accounts[usernameKey(username)] = account;
      persist();

      const profile = publicProfile(account);
      broadcast({ t: 'profile', ...profile });
      broadcast({ t: 'presence', online: online() });
      send(ws, { t: 'profile-ok', profile });
      return;
    }

    if (msg.t === 'password') {
      const current = typeof msg.current === 'string' ? msg.current : '';
      const next = typeof msg.next === 'string' ? msg.next : '';
      if (!verifyPassword(current, account)) {
        send(ws, { t: 'password-fail', message: 'Current password is incorrect.' });
        return;
      }
      if (next.length < 6) {
        send(ws, { t: 'password-fail', message: 'New password needs at least 6 characters.' });
        return;
      }
      const { salt, hash } = makePassword(next);
      account.salt = salt;
      account.hash = hash;
      persist();
      send(ws, { t: 'password-ok' });
      return;
    }

    if (rateLimited(meta)) {
      send(ws, { t: 'error', message: 'Slow down — too many actions.' });
      return;
    }

    /* ---- chat ---- */
    if (msg.t === 'msg') {
      const text = clean(msg.text, LIMITS.text);
      let media = isDataImage(msg.media) && msg.media.length <= LIMITS.media ? msg.media : '';
      if (media) media = await storage.ingest(media);
      if (!text && !media) return;

      /* optional reply — snapshot the quoted line so it survives edits */
      let reply = null;
      if (typeof msg.replyTo === 'string' && msg.replyTo) {
        const target = state.messages.find((m) => m.id === msg.replyTo);
        if (target && !target.deleted) {
          reply = {
            id: target.id,
            uid: target.uid,
            name: target.name,
            text: (target.text || (target.media ? 'Image' : '')).slice(0, LIMITS.reply),
          };
        }
      }

      const entry = {
        id: uid(),
        uid: account.uid,
        username: account.username,
        name: account.displayName || account.username,
        avatar: account.avatar || '',
        text,
        media,
        reply,
        at: Date.now(),
        editedAt: 0,
        deleted: false,
        deletedAt: 0,
      };
      state.messages.push(entry);
      if (state.messages.length > LIMITS.messages) state.messages = state.messages.slice(-LIMITS.messages);
      persist();
      broadcast({ t: 'msg', message: presentMessage(entry) });
      return;
    }

    if (msg.t === 'edit') {
      const entry = state.messages.find((m) => m.id === msg.id);
      if (!entry || entry.uid !== account.uid || entry.deleted) return;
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
      if (!entry || entry.uid !== account.uid || entry.deleted) return;
      entry.deleted = true;
      entry.deletedAt = Date.now();
      entry.text = '';
      entry.media = '';
      persist();
      broadcast({ t: 'msg-del', id: entry.id, deletedAt: entry.deletedAt });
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
        uid: account.uid,
        username: account.username,
        name: account.displayName || account.username,
        avatar: account.avatar || '',
        title: title || 'Untitled entry',
        body,
        at: Date.now(),
      };
      state.doxes.push(entry);
      if (state.doxes.length > LIMITS.doxes) state.doxes = state.doxes.slice(-LIMITS.doxes);
      persist();
      broadcast({ t: 'dox', entry: presentDox(entry) });
      return;
    }

    if (msg.t === 'dox-del') {
      const idx = state.doxes.findIndex((d) => d.id === msg.id);
      if (idx === -1) return;
      if (state.doxes[idx].uid !== account.uid) return;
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

  send(ws, { t: 'ready' });
});

/* ------------------------------------------------------- tombstone sweep -- */

setInterval(() => {
  const now = Date.now();
  const expired = state.messages.filter((m) => m.deleted && m.deletedAt && now - m.deletedAt >= TOMBSTONE_MS);
  if (!expired.length) return;
  const ids = new Set(expired.map((m) => m.id));
  state.messages = state.messages.filter((m) => !ids.has(m.id));
  persist();
  broadcast({ t: 'msg-remove', ids: [...ids] });
}, 15000);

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

/* ---------------------------------------------------------------- boot -- */

async function migrateInlineImages() {
  let changed = false;
  for (const account of Object.values(state.accounts)) {
    if (account.avatar && account.avatar.startsWith('data:')) {
      account.avatar = await storage.ingest(account.avatar);
      changed = true;
    }
  }
  for (const entry of [...state.messages, ...state.doxes]) {
    if (entry.avatar && entry.avatar.startsWith('data:')) {
      entry.avatar = await storage.ingest(entry.avatar);
      changed = true;
    }
    if (entry.media && entry.media.startsWith('data:')) {
      entry.media = await storage.ingest(entry.media);
      changed = true;
    }
  }
  if (changed) {
    persist();
    console.log('migrated inline images into blob storage');
  }
}

async function boot() {
  storage.setMergeHandler((remote) => {
    state = mergeStates(state, remote);
    return state;
  });
  await storage.ensureRepo();
  state = await storage.load();
  server.listen(PORT, () => {
    console.log(`crossroads listening on ${PORT}`);
    console.log(`durable storage: ${storage.enabled ? storage.repo : 'local disk only'}`);
  });
  migrateInlineImages().catch((err) => console.error('migration failed:', err.message));
}

async function shutdown(signal) {
  console.log(`${signal} received, flushing state`);
  try {
    await storage.flush(() => state);
  } catch (err) {
    console.error('flush failed:', err.message);
  }
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

boot().catch((err) => {
  console.error('boot failed:', err);
  process.exit(1);
});
