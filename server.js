'use strict';

const express = require('express');
const http = require('http');
const https = require('https');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const storage = require('./storage');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const PUBLIC_URL = (process.env.PUBLIC_URL || 'https://crossroadsv1.onrender.com').replace(/\/$/, '');
const BUILD = '7.30.0';
const STARTED_AT = Date.now();

/* A username may only be changed once every 24 hours. The timestamp lives on
 * the account so it survives restarts and every device sees the same lock. */
const USERNAME_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/** "23h 58m" — short, human, and never shows a bare 0. */
function formatCooldown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${total % 60}s`;
  return `${total}s`;
}

const LIMITS = {
  username: 15,
  display: 10,
  password: 72,
  text: 50,
  dm: 50,
  bio: 85,
  doxTitle: 80,
  doxBody: 6000,
  avatar: 25 * 1024 * 1024,
  media: 25 * 1024 * 1024,
  video: 25 * 1024 * 1024,
  background: 25 * 1024 * 1024,
  banner: 25 * 1024 * 1024,
  reply: 160,
  messages: 400,
  dms: 5000,
  doxes: 250,
  webhooks: 20,
  webhookLabel: 40,
  webhookImage: 8 * 1024 * 1024,
  file: 250 * 1024 * 1024,
  content: 300,
  audit: 400,
  badgeName: 24,
  badgeIcon: 8,
};

const TOMBSTONE_MS = 2 * 60 * 1000;
/* A deleted direct message keeps its tombstone for one minute, then the row is
   dropped from the thread entirely. */
const DM_TOMBSTONE_MS = 60 * 1000;

const THEMES = ['ember', 'black', 'midnight', 'forest', 'violet'];
const DEFAULT_THEME = 'ember';
const STATUSES = ['online', 'idle', 'dnd', 'offline'];

/* --------------------------------------------------------------- admin --
 * The owner (the @route account) is always an admin. Everyone else gets in
 * with the access code below, or by being whitelisted by another admin.
 */
const ADMIN_CODE = 'W5UOXNH7H2CBV3X1SJJN0D6K';
const OWNER_HANDLE = 'route';

/* ------------------------------------------------------------- purge list --
 * The owner asked for a batch of throwaway test messages and the synthetic
 * accounts that produced them to be removed. We keep the identifiers here so
 * the cleanup is applied on boot, on every merge and on every save. That way
 * a deploy overlap (an old instance still holding the test rows in memory)
 * can never resurrect them. Real accounts are never touched — matching is by
 * immutable uid, not by username.
 */
const PURGE_MESSAGE_IDS = new Set([
  '2710c60ad815f918e6',
  '454d794cb8fd46b181',
  '2dcc88b1a0eb37b1cb',
  'fb2e48c61080ad8a63',
  '9a38d20ce7b8494393',
  '3ef3dc86359a89e7e2',
  '5532ea7bd5bc15104b',
  'ca21ae0182e9e67f3b',
  '1f7a2ff4d36ab151c7',
  'ee4d4baae42d71d7f1',
  '46b1b3b02b33b441a8',
  '0799bc897635ec91b6',
  '6b6ad93bfa756c6ff9',
]);

const PURGE_ACCOUNT_UIDS = new Set([
  '799eeaa73539fa754f', // alpha5
  '993c9893e851935ab9', // bravo5
  '3746ddd96ab7bc6fb7', // alpha2739
  '9e40b53e195a6639e8', // bravo2739
  '44f2e18cc4f61099a0', // alpha3616
  '08a9d3ef72aff3c780', // bravo3616
  'c6bb2fb7b6a01dbabc', // alpha7172
  '3a3dd94504da039268', // bravo7172
  'e4ddb66d70d5de4eaa', // durable1
  '50378c5b67007c40a5', // prod1
  '5f2b78a0ca3460e905', // alpha3937
  'af851e9d2470660dfd', // bravo3937
  '5a8fb6d193452e6ac6', // alpha9642
  'bd6ec093c79bb4819b', // bravo9642
  'af1b6f813bb3c8bf9c', // kade
  'a62418e2a0d4913e11', // rin
  '4c4c9bb2bbd90162ca', // tomb1
  'fd23126c4f35425927', // tomb2
  '35055f1b52ac18167f', // voss
]);

/* Entries the owner asked to be removed. Matched by immutable id so a stale
 * instance can never bring them back. */
const PURGE_DOX_IDS = new Set([
  '128de78f2cb3af65d6', // Entry 002 — Lagos node
]);

/* ---------------------------------------------------------------- state -- */

let state = {
  messages: [],
  dms: [],
  doxes: [],
  accounts: {},
  sessions: {},
  webhooks: {},
  blocks: {},
  content: [],
  badges: {},
  admins: [],
  banned: {},
  muted: {},
  audit: [],
  settings: { lockChat: false, lockContent: false, registration: true, maintenance: false, slowmode: 0, maxText: 50, announcement: '' },
};

const ACCENT_RE = /^#[0-9a-f]{6}$/i;

/** The member's chosen profile colour, or '' to inherit the theme accent. */
function accentOf(account) {
  return account && ACCENT_RE.test(account.accent || '') ? account.accent : '';
}

/** The @route account is the permanent owner. */
function isOwner(account) {
  return Boolean(account) && usernameKey(account.username) === OWNER_HANDLE;
}

/** Owner, whitelisted admin, or holder of the access code. */
function isAdmin(account) {
  if (!account) return false;
  if (isOwner(account)) return true;
  return Array.isArray(state.admins) && state.admins.includes(account.uid);
}

/** Public badge record for a member, or null. */
function badgeOf(uidValue) {
  const badge = state.badges && state.badges[uidValue];
  if (!badge || !badge.name) return null;
  return {
    name: badge.name,
    icon: badge.icon || '',
    image: storage.present(badge.image || ''),
    at: badge.at || 0,
  };
}

/* Every badge map that leaves the server goes through here. Blob refs are
 * stored as `blob:<id>` and only become a fetchable `/blob/<id>` URL after
 * `storage.present()`. Sending the raw map meant a badge picture showed once
 * (from the `badge` event) and then broke on the next full state sync. */
function presentedBadges() {
  const out = {};
  for (const [uidValue, badge] of Object.entries(state.badges || {})) {
    const presented = badgeOf(uidValue);
    if (presented) out[uidValue] = presented;
  }
  return out;
}

function isBanned(account) {
  if (!account) return false;
  if (isOwner(account)) return false;
  return Boolean(state.banned && state.banned[account.uid]);
}

function isMuted(account) {
  if (!account) return false;
  if (isOwner(account)) return false;
  return Boolean(state.muted && state.muted[account.uid]);
}

function auditLog(actor, action, detail) {
  if (!Array.isArray(state.audit)) state.audit = [];
  state.audit.push({
    id: uid(),
    at: Date.now(),
    by: actor ? actor.username : 'system',
    byUid: actor ? actor.uid : '',
    action,
    detail: String(detail || '').slice(0, 200),
  });
  if (state.audit.length > LIMITS.audit) state.audit = state.audit.slice(-LIMITS.audit);
}

/** Friend edges are stored per account as { [uid]: { status, at } } where
 *  status is 'out' (request sent), 'in' (request received) or 'accepted'. */
function friendsOf(account) {
  const out = {};
  const src = account && account.friends;
  if (!src || typeof src !== 'object') return out;
  for (const [uidValue, rec] of Object.entries(src)) {
    if (!rec || typeof rec !== 'object') continue;
    const status =
      rec.status === 'accepted' ? 'accepted' : rec.status === 'in' ? 'in' : rec.status === 'out' ? 'out' : '';
    if (!status) continue;
    out[uidValue] = { status, at: Number(rec.at) || 0 };
  }
  return out;
}

function sanitizeState(target) {
  if (!target || typeof target !== 'object') return { removed: 0 };
  if (!Array.isArray(target.messages)) target.messages = [];
  if (!Array.isArray(target.dms)) target.dms = [];
  if (!Array.isArray(target.doxes)) target.doxes = [];
  if (!target.accounts || typeof target.accounts !== 'object') target.accounts = {};
  if (!target.sessions || typeof target.sessions !== 'object') target.sessions = {};
  if (!target.webhooks || typeof target.webhooks !== 'object') target.webhooks = {};
  if (!target.blocks || typeof target.blocks !== 'object') target.blocks = {};
  if (!Array.isArray(target.content)) target.content = [];
  if (!target.badges || typeof target.badges !== 'object') target.badges = {};
  if (!Array.isArray(target.admins)) target.admins = [];
  if (!target.banned || typeof target.banned !== 'object') target.banned = {};
  if (!target.muted || typeof target.muted !== 'object') target.muted = {};
  if (!Array.isArray(target.audit)) target.audit = [];
  if (!target.settings || typeof target.settings !== 'object') target.settings = {};
  target.settings = {
    lockChat: Boolean(target.settings.lockChat),
    lockContent: Boolean(target.settings.lockContent),
    registration: target.settings.registration !== false,
    maintenance: Boolean(target.settings.maintenance),
    slowmode: clampNum(target.settings.slowmode, 0, 300, 0),
    maxText: clampNum(target.settings.maxText, 10, 500, 50),
    announcement: typeof target.settings.announcement === 'string' ? target.settings.announcement.slice(0, 200) : '',
  };
  target.admins = target.admins.filter((v) => typeof v === 'string');
  /* A post is valid with a picture, a caption, or both. Requiring `media`
   * here silently deleted every text-only post on the next save. */
  target.content = target.content.filter((c) => c && c.id && c.uid && (c.media || c.caption));

  target.dms = target.dms.filter((m) => m && m.id && m.from && m.to);
  for (const key of Object.keys(target.blocks)) {
    if (!Array.isArray(target.blocks[key])) delete target.blocks[key];
    else target.blocks[key] = target.blocks[key].filter((v) => typeof v === 'string');
  }

  const before = target.messages.length;
  const doxBefore = target.doxes.length;
  target.messages = target.messages.filter((m) => m && !PURGE_MESSAGE_IDS.has(m.id));
  target.doxes = target.doxes.filter((d) => d && !PURGE_DOX_IDS.has(d.id));

  for (const entry of target.doxes) {
    if (!Array.isArray(entry.likes)) entry.likes = [];
    else entry.likes = entry.likes.filter((v) => typeof v === 'string');
    if (!Array.isArray(entry.dislikes)) entry.dislikes = [];
    else entry.dislikes = entry.dislikes.filter((v) => typeof v === 'string');
  }

  for (const key of Object.keys(target.accounts)) {
    const acc = target.accounts[key];
    if (!acc || PURGE_ACCOUNT_UIDS.has(acc.uid)) {
      delete target.accounts[key];
      continue;
    }
    acc.friends = friendsOf(acc);
  }
  /* Drop friend edges that point at accounts which no longer exist. */
  const live = new Set(Object.values(target.accounts).map((a) => a && a.uid));
  for (const acc of Object.values(target.accounts)) {
    if (!acc || !acc.friends) continue;
    for (const uidValue of Object.keys(acc.friends)) {
      if (!live.has(uidValue) || uidValue === acc.uid) delete acc.friends[uidValue];
    }
  }
  for (const tokenKey of Object.keys(target.sessions)) {
    if (!target.accounts[target.sessions[tokenKey]]) delete target.sessions[tokenKey];
  }
  const owners = new Set(Object.values(target.accounts).map((a) => a.uid));
  for (const key of Object.keys(target.badges)) if (!owners.has(key)) delete target.badges[key];
  for (const key of Object.keys(target.banned)) if (!owners.has(key)) delete target.banned[key];
  for (const key of Object.keys(target.muted)) if (!owners.has(key)) delete target.muted[key];
  target.admins = target.admins.filter((v) => owners.has(v));
  target.content = target.content.filter((c) => owners.has(c.uid));
  /* The owner can never be banned, muted or demoted. */
  for (const acc of Object.values(target.accounts)) {
    if (!acc || !acc.uid) continue;
    if (usernameKey(acc.username) === OWNER_HANDLE) {
      delete target.banned[acc.uid];
      delete target.muted[acc.uid];
    }
  }
  for (const tokenKey of Object.keys(target.webhooks)) {
    const hook = target.webhooks[tokenKey];
    if (!hook || !owners.has(hook.uid)) delete target.webhooks[tokenKey];
  }
  return {
    removed: before - target.messages.length,
    doxRemoved: doxBefore - target.doxes.length,
  };
}

/* Everything is mirrored to durable storage (a private GitHub repo) because
   Render's free tier wipes the local disk on every deploy and restart. */
function persist() {
  sanitizeState(state);
  storage.save(() => state);
}

/* Union two copies of the state so a deploy overlap (old instance still
   running while the new one boots) can never drop messages or accounts. */
function mergeStates(local, remote) {
  const merged = {
    messages: [], dms: [], doxes: [], accounts: {}, sessions: {}, webhooks: {}, blocks: {},
    content: [], badges: {}, admins: [], banned: {}, muted: {}, audit: [],
    settings: { lockChat: false, lockContent: false, registration: true, maintenance: false, slowmode: 0, maxText: 50, announcement: '' },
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

  const dms = new Map();
  for (const entry of [...(remote.dms || []), ...(local.dms || [])]) {
    if (entry && entry.id) dms.set(entry.id, entry);
  }
  merged.dms = [...dms.values()].sort(byId).slice(-LIMITS.dms);

  merged.accounts = { ...(remote.accounts || {}), ...(local.accounts || {}) };
  merged.sessions = { ...(remote.sessions || {}), ...(local.sessions || {}) };
  merged.webhooks = { ...(remote.webhooks || {}), ...(local.webhooks || {}) };
  merged.blocks = { ...(remote.blocks || {}) };
  for (const key of Object.keys(local.blocks || {})) {
    merged.blocks[key] = [...new Set([...(merged.blocks[key] || []), ...(local.blocks[key] || [])])];
  }

  const content = new Map();
  for (const entry of [...(remote.content || []), ...(local.content || [])]) {
    if (entry && entry.id) content.set(entry.id, entry);
  }
  merged.content = [...content.values()].sort(byId).slice(-LIMITS.content);

  merged.badges = { ...(remote.badges || {}), ...(local.badges || {}) };
  merged.banned = { ...(remote.banned || {}), ...(local.banned || {}) };
  merged.muted = { ...(remote.muted || {}), ...(local.muted || {}) };
  merged.admins = [...new Set([...(remote.admins || []), ...(local.admins || [])])];
  const audit = new Map();
  for (const entry of [...(remote.audit || []), ...(local.audit || [])]) {
    if (entry && entry.id) audit.set(entry.id, entry);
  }
  merged.audit = [...audit.values()].sort(byId).slice(-LIMITS.audit);
  merged.settings = { ...(remote.settings || {}), ...(local.settings || {}) };
  sanitizeState(merged);
  return merged;
}

/* ------------------------------------------------------------- helpers -- */

const uid = () => crypto.randomBytes(9).toString('hex');
/* Public user IDs are 12-digit numbers so they are easy to read out and
   search for. Existing accounts keep their original IDs. */
function newUserUid() {
  for (let i = 0; i < 50; i += 1) {
    const candidate = String(crypto.randomInt(0, 1000000000000)).padStart(12, '0');
    if (!accountByUid(candidate)) return candidate;
  }
  return String(Date.now()).slice(-12).padStart(12, '0');
}
const token = () => crypto.randomBytes(24).toString('hex');
const webhookToken = () => crypto.randomBytes(12).toString('hex');

const clean = (value, max) => {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
};

/* Data URLs can carry parameters before the payload — a MediaRecorder blob
 * often reports `video/webm;codecs=vp8`, so the codec list has to be allowed. */
const isDataImage = (value) =>
  typeof value === 'string' &&
  /^data:image\/(png|jpe?g|webp|gif)(;[a-z0-9=.+-]+)*;base64,[a-z0-9+/=]+$/i.test(value);

const isDataVideo = (value) =>
  typeof value === 'string' &&
  /^data:video\/(mp4|webm|quicktime|ogg|x-matroska)(;[a-z0-9=.+-]+)*;base64,[a-z0-9+/=]+$/i.test(value);

const isDataMedia = (value) => isDataImage(value) || isDataVideo(value);

/* Stored blobs are referenced as `blob:<id>` so large uploads can be sent by
 * reference instead of being re-encoded into the websocket frame. */
const isBlobRef = (value) => typeof value === 'string' && /^blob:[a-f0-9]{16,64}$/i.test(value);
/* Uploads come back from /api/upload as `/blob/<id>` so the browser can load
 * them directly. Accept that shape too and normalise it to the stored ref. */
const isBlobUrl = (value) => typeof value === 'string' && /^\/blob\/[a-f0-9]{16,64}$/i.test(value);
const toBlobRef = (value) => (isBlobUrl(value) ? 'blob:' + value.slice(6) : value);
const DM_PREFS = { requests: true, receipts: true, sounds: true, embeds: true, media: true };
function dmPrefsOf(account) {
  return { ...DM_PREFS, ...((account && account.dmPrefs) || {}) };
}

const USERNAME_RE = /^[a-zA-Z0-9._-]{2,15}$/;

function usernameKey(name) {
  return String(name || '').toLowerCase();
}

function clampNum(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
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

/* The status a viewer should see: a manual offline status or an away
   session (tab left open but hidden for 3+ minutes) both read as offline. */
function effectiveStatus(account) {
  if (!account) return 'offline';
  if (account.away) return 'offline';
  return STATUSES.includes(account.status) ? account.status : 'online';
}

function publicProfile(account) {
  return {
    uid: account.uid,
    username: account.username,
    displayName: account.displayName || '',
    name: account.displayName || account.username,
    bio: account.bio || '',
    avatar: storage.present(account.avatar || ''),
    avatarGif: blobIsGif(account.avatar || ''),
    avatarZoom: account.avatarZoom || 100,
    avatarX: account.avatarX == null ? 50 : account.avatarX,
    avatarY: account.avatarY == null ? 50 : account.avatarY,
    theme: THEMES.includes(account.theme) ? account.theme : DEFAULT_THEME,
    accent: accentOf(account),
    background: storage.present(account.background || ''),
    bgZoom: account.bgZoom || 100,
    banner: storage.present(account.banner || ''),
    bannerZoom: account.bannerZoom || 100,
    bannerX: account.bannerX == null ? 50 : account.bannerX,
    bannerY: account.bannerY == null ? 50 : account.bannerY,
    bgX: account.bgX == null ? 50 : account.bgX,
    bgY: account.bgY == null ? 50 : account.bgY,
    createdAt: account.createdAt || 0,
    status: effectiveStatus(account),
    device: effectiveStatus(account) === 'offline' ? '' : (account.device === 'mobile' ? 'mobile' : (account.device === 'desktop' ? 'desktop' : '')),
    completenessHidden: Boolean(account.completenessHidden),
    badge: badgeOf(account.uid),
    owner: isOwner(account),
    admin: isAdmin(account),
    banned: isBanned(account),
    usernameChangedAt: account.usernameChangedAt || 0,
    usernameNextChangeAt: account.usernameChangedAt ? account.usernameChangedAt + USERNAME_COOLDOWN_MS : 0,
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

function webhookUrl(value) {
  return `${PUBLIC_URL}/api/webhook/${value}`;
}

function publicWebhook(hook) {
  return {
    token: hook.token,
    label: hook.label || '',
    createdAt: hook.createdAt || 0,
    regeneratedAt: hook.regeneratedAt || 0,
    image: hook.image || '',
    url: webhookUrl(hook.token),
  };
}

/* ------------------------------------------------------------- sockets -- */

const server = http.createServer();
const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '40mb' }));

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 40 * 1024 * 1024 });

/** ws -> { uid, account, joinedAt, hits: [] } */
const sockets = new Map();

/** uid|scope|peer -> last time we relayed a typing pulse. Keeps a fast typist
 *  from turning every keystroke into a broadcast. */
const typingPulses = new Map();

function online() {
  const seen = new Map();
  for (const meta of sockets.values()) {
    if (!meta.account) continue;
    const acc = meta.account;
    if (acc.hidden) continue;
    if (effectiveStatus(acc) === 'offline') continue;
    const prev = seen.get(acc.uid);
    if (prev) prev.connections += 1;
    else
      seen.set(acc.uid, {
        uid: acc.uid,
        username: acc.username,
        displayName: acc.displayName || '',
        name: acc.displayName || acc.username,
        bio: acc.bio || '',
        avatar: storage.present(acc.avatar || ''),
        avatarGif: blobIsGif(acc.avatar || ''),
        avatarZoom: acc.avatarZoom || 100,
        avatarX: acc.avatarX == null ? 50 : acc.avatarX,
        avatarY: acc.avatarY == null ? 50 : acc.avatarY,
        banner: storage.present(acc.banner || ''),
        bannerZoom: acc.bannerZoom || 100,
        bannerX: acc.bannerX == null ? 50 : acc.bannerX,
        bannerY: acc.bannerY == null ? 50 : acc.bannerY,
        accent: accentOf(acc),
        createdAt: acc.createdAt || 0,
        status: effectiveStatus(acc),
        device: acc.device === 'mobile' ? 'mobile' : (acc.device === 'desktop' ? 'desktop' : ''),
        badge: badgeOf(acc.uid),
        owner: isOwner(acc),
        admin: isAdmin(acc),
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

/* A message, DM, dox or content card is stored with a copy of the author's
 * identity taken at the moment it was created. That copy goes stale the
 * instant the person changes their picture, banner, framing or display name,
 * so every presenter below re-reads the live account and overlays the current
 * values. The stored copy is only a fallback for an author whose account no
 * longer exists. This is what keeps a reload, a fresh tab or a client that was
 * offline during the change from ever showing an old picture. */
function liveIdentity(uidValue) {
  const account = uidValue ? accountByUid(uidValue) : null;
  if (!account) return null;
  return {
    username: account.username,
    name: account.displayName || account.username,
    avatar: storage.present(account.avatar || ''),
    avatarGif: blobIsGif(account.avatar || ''),
    avatarZoom: account.avatarZoom || 100,
    avatarX: account.avatarX == null ? 50 : account.avatarX,
    avatarY: account.avatarY == null ? 50 : account.avatarY,
    banner: storage.present(account.banner || ''),
    bannerZoom: account.bannerZoom || 100,
    bannerX: account.bannerX == null ? 50 : account.bannerX,
    bannerY: account.bannerY == null ? 50 : account.bannerY,
    badge: badgeOf(account.uid),
  };
}

function presentMessage(entry) {
  const out = { ...entry, avatar: storage.present(entry.avatar || ''), media: storage.present(entry.media || '') };
  const who = liveIdentity(entry.uid);
  if (who) {
    out.username = who.username;
    out.name = who.name;
    out.avatar = who.avatar;
    out.avatarZoom = who.avatarZoom;
    out.avatarX = who.avatarX;
    out.avatarY = who.avatarY;
    out.banner = who.banner;
    out.bannerZoom = who.bannerZoom;
    out.bannerX = who.bannerX;
    out.bannerY = who.bannerY;
    out.badge = who.badge;
  }
  if (out.reply && out.reply.media) out.reply = { ...out.reply, media: storage.present(out.reply.media) };
  return out;
}

function presentDm(entry) {
  const out = { ...entry, avatar: storage.present(entry.avatar || ''), media: storage.present(entry.media || '') };
  const from = liveIdentity(entry.from);
  if (from) {
    out.fromUsername = from.username;
    out.fromName = from.name;
    out.fromAvatar = from.avatar;
    out.fromAvatarZoom = from.avatarZoom;
    out.fromAvatarX = from.avatarX;
    out.fromAvatarY = from.avatarY;
  }
  const to = liveIdentity(entry.to);
  if (to) {
    out.toUsername = to.username;
    out.toName = to.name;
    out.toAvatar = to.avatar;
    out.toAvatarZoom = to.avatarZoom;
    out.toAvatarX = to.avatarX;
    out.toAvatarY = to.avatarY;
  }
  if (out.reply && out.reply.media) out.reply = { ...out.reply, media: storage.present(out.reply.media) };
  return out;
}

function sendToUid(uidValue, payload) {
  for (const [socket, meta] of sockets.entries()) {
    if (meta.account && meta.account.uid === uidValue) send(socket, payload);
  }
}

function blockedBetween(a, b) {
  const ab = state.blocks[a] || [];
  const ba = state.blocks[b] || [];
  return ab.includes(b) || ba.includes(b);
}

function presentDox(entry) {
  const out = {
    ...entry,
    avatar: storage.present(entry.avatar || ''),
    likes: Array.isArray(entry.likes) ? entry.likes.slice() : [],
    dislikes: Array.isArray(entry.dislikes) ? entry.dislikes.slice() : [],
  };
  const who = liveIdentity(entry.uid);
  if (who) {
    out.username = who.username;
    out.name = who.name;
    out.avatar = who.avatar;
    out.avatarZoom = who.avatarZoom;
    out.avatarX = who.avatarX;
    out.avatarY = who.avatarY;
    out.banner = who.banner;
    out.bannerZoom = who.bannerZoom;
    out.bannerX = who.bannerX;
    out.bannerY = who.bannerY;
    out.badge = who.badge;
  }
  return out;
}

function snapshot(account) {
  const hooks = account
    ? Object.values(state.webhooks || {})
        .filter((h) => h.uid === account.uid)
        .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
        .map(publicWebhook)
    : [];
  return {
    t: 'state',
    messages: state.messages.slice(-LIMITS.messages).map(presentMessage),
    dms: account
      ? state.dms.filter((m) => m.from === account.uid || m.to === account.uid).slice(-LIMITS.dms).map(presentDm)
      : [],
    blocks: account ? state.blocks[account.uid] || [] : [],
    friends: account ? friendsOf(account) : {},
    dmPrefs: dmPrefsOf(account),
    hidden: Boolean(account && account.hidden),
    status: account && STATUSES.includes(account.status) ? account.status : 'online',
    away: Boolean(account && account.away),
    device: account ? (account.device === 'mobile' ? 'mobile' : (account.device === 'desktop' ? 'desktop' : '')) : '',
    doxes: state.doxes.slice(-LIMITS.doxes).map(presentDox),
    online: online(),
    webhooks: hooks,
    content: state.content.slice(-LIMITS.content).map(presentContent),
    settings: {
      lockChat: Boolean(state.settings.lockChat),
      lockContent: Boolean(state.settings.lockContent),
      slowmode: state.settings.slowmode || 0,
      maxText: state.settings.maxText || 50,
      announcement: state.settings.announcement || '',
    },
    admin: isAdmin(account),
    owner: isOwner(account),
    badges: presentedBadges(),
    limits: LIMITS,
  };
}

function adminSnapshot(account) {
  const onlineSet = new Set(online().map((u) => u.uid));
  const users = Object.values(state.accounts)
    .filter((a) => a && a.uid)
    .map((a) => ({
      uid: a.uid,
      username: a.username,
      displayName: a.displayName || '',
      name: a.displayName || a.username,
      avatar: storage.present(a.avatar || ''),
      createdAt: a.createdAt || 0,
      online: onlineSet.has(a.uid),
      status: STATUSES.includes(a.status) ? a.status : 'online',
      device: a.device === 'mobile' ? 'mobile' : (a.device === 'desktop' ? 'desktop' : ''),
      hidden: Boolean(a.hidden),
      bio: a.bio || '',
      banned: Boolean(state.banned[a.uid]),
      banReason: (state.banned[a.uid] || {}).reason || '',
      muted: Boolean(state.muted[a.uid]),
      admin: isAdmin(a),
      owner: isOwner(a),
      badge: badgeOf(a.uid),
    }))
    .sort((a, b) => (b.owner ? 1 : 0) - (a.owner ? 1 : 0) || (b.admin ? 1 : 0) - (a.admin ? 1 : 0) || a.username.localeCompare(b.username));

  return {
    t: 'admin-data',
    you: { uid: account.uid, username: account.username, owner: isOwner(account) },
    users,
    stats: {
      users: users.length,
      online: onlineSet.size,
      hidden: users.filter((u) => u.hidden).length,
      admins: users.filter((u) => u.admin).length,
      banned: Object.keys(state.banned || {}).length,
      muted: Object.keys(state.muted || {}).length,
      messages: state.messages.length,
      content: state.content.length,
      doxes: state.doxes.length,
      badges: Object.keys(state.badges || {}).length,
      accountsToday: users.filter((u) => u.createdAt && Date.now() - u.createdAt < 86400000).length,
      accountsWeek: users.filter((u) => u.createdAt && Date.now() - u.createdAt < 604800000).length,
    },
    server: {
      build: BUILD,
      node: process.version,
      uptime: Math.round(process.uptime()),
      memory: Math.round(process.memoryUsage().rss / 1048576),
      sockets: sockets.size,
      startedAt: STARTED_AT,
    },
    messages: state.messages.slice(-LIMITS.messages).map(presentMessage),
    content: state.content.slice(-LIMITS.content).map(presentContent),
    doxes: state.doxes.slice(-LIMITS.doxes).map(presentDox),
    badges: presentedBadges(),
    admins: state.admins.slice(),
    banned: state.banned,
    muted: state.muted,
    audit: state.audit.slice(-LIMITS.audit).reverse(),
    settings: state.settings,
    limits: LIMITS,
  };
}

function toastAllAdmins(message) {
  for (const [socket, meta] of sockets.entries()) {
    if (meta.account && isAdmin(meta.account)) send(socket, { t: 'admin-toast', message });
  }
}

function presentContent(entry) {
  const out = {
    ...entry,
    avatar: storage.present(entry.avatar || ''),
    media: storage.present(entry.media || ''),
    badge: badgeOf(entry.uid),
  };
  const who = liveIdentity(entry.uid);
  if (who) {
    out.username = who.username;
    out.name = who.name;
    out.avatar = who.avatar;
    out.avatarZoom = who.avatarZoom;
    out.avatarX = who.avatarX;
    out.avatarY = who.avatarY;
    out.banner = who.banner;
    out.bannerZoom = who.bannerZoom;
    out.bannerX = who.bannerX;
    out.bannerY = who.bannerY;
    out.badge = who.badge;
  }
  return out;
}

function rateLimited(meta) {
  const now = Date.now();
  meta.hits = meta.hits.filter((t) => now - t < 6000);
  if (meta.hits.length >= 16) return true;
  meta.hits.push(now);
  return false;
}

/* --------------------------------------------------------- webhook rate -- */

const webhookHits = new Map();
function webhookLimited(tokenValue) {
  const now = Date.now();
  const hits = (webhookHits.get(tokenValue) || []).filter((t) => now - t < 60000);
  if (hits.length >= 60) return true;
  hits.push(now);
  webhookHits.set(tokenValue, hits);
  return false;
}

/* --------------------------------------------------------------- routes -- */

app.get('/healthz', (_req, res) =>
  res.json({
    ok: true,
    clients: sockets.size,
    durable: storage.enabled,
    store: storage.enabled ? storage.repo : '',
    build: BUILD,
  })
);

app.post('/api/username-check', (req, res) => {
  const username = clean(req.body && req.body.username, LIMITS.username);
  if (!USERNAME_RE.test(username)) {
    return res.json({
      available: false,
      reason: '2\u201315 characters. Letters, numbers, dot, dash or underscore.',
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
  const bio = clean(body.bio, LIMITS.bio);
  let avatar = isDataImage(body.avatar) && body.avatar.length <= LIMITS.avatar ? body.avatar : '';
  if (avatar) avatar = await storage.ingest(avatar);

  if (state.settings && state.settings.registration === false) {
    return res.status(403).json({ error: 'Registration is closed right now.' });
  }
  if (!USERNAME_RE.test(username)) {
    return res.status(400).json({ error: 'Username must be 2\u201315 characters, letters, numbers, dot, dash or underscore.' });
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
    uid: newUserUid(),
    username,
    displayName,
    bio,
    salt,
    hash,
    avatar,
    avatarZoom: clampNum(body.avatarZoom, 100, 300, 100),
    avatarX: clampNum(body.avatarX, 0, 100, 50),
    avatarY: clampNum(body.avatarY, 0, 100, 50),
    theme: THEMES.includes(body.theme) ? body.theme : DEFAULT_THEME,
    accent: ACCENT_RE.test(body.accent || '') ? String(body.accent) : '',
    hidden: false,
    status: 'online',
    device: '',
    away: false,
    friends: {},
    background: '',
    bgZoom: 100,
    bgX: 50,
    bgY: 50,
    banner: '',
    bannerZoom: 100,
    bannerX: 50,
    bannerY: 50,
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

/* ---- webhook ingest (called from the user's own code) ------------------ */

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
}

app.options('/api/webhook/:token', (_req, res) => {
  cors(res);
  res.status(204).end();
});

app.post('/api/webhook/:token', express.raw({ type: () => true, limit: '40mb' }), (req, res) => {
  cors(res);
  const key = String(req.params.token || '');
  const hook = state.webhooks[key];
  if (!hook) return res.status(404).json({ ok: false, error: 'Unknown webhook.' });
  if (webhookLimited(key)) return res.status(429).json({ ok: false, error: 'Too many requests.' });

  let payload = req.body;
  if (Buffer.isBuffer(payload)) {
    const text = payload.toString('utf8');
    if (!text) payload = {};
    else {
      try {
        payload = JSON.parse(text);
      } catch (_) {
        payload = text;
      }
    }
  }
  if (payload == null) payload = {};

  const owner = accountByUid(hook.uid) || {};
  let title = '';
  let bodyText = '';
  let displayName = '';

  /* Discord-compatible shape: { content, username, avatar_url, embeds: [...] } */
  const embedText = (embed) => {
    if (!embed || typeof embed !== 'object') return '';
    const bits = [];
    if (embed.title) bits.push(`**${String(embed.title)}**`);
    if (embed.description) bits.push(String(embed.description));
    if (Array.isArray(embed.fields)) {
      embed.fields.forEach((f) => {
        if (!f) return;
        bits.push(`${f.name || 'field'}: ${f.value == null ? '' : f.value}`);
      });
    }
    if (embed.footer && embed.footer.text) bits.push(`_${embed.footer.text}_`);
    return bits.join('\n');
  };

  if (payload && typeof payload === 'object') {
    title = clean(payload.title || payload.subject || payload.name || '', LIMITS.doxTitle);
    displayName = clean(payload.username || payload.display_name || '', LIMITS.display);
    const candidate =
      payload.body !== undefined ? payload.body
      : payload.message !== undefined ? payload.message
      : payload.content !== undefined ? payload.content
      : payload.text !== undefined ? payload.text
      : payload.data;
    if (typeof candidate === 'string') bodyText = candidate;
    else if (candidate !== undefined) bodyText = JSON.stringify(candidate, null, 2);

    const embeds = Array.isArray(payload.embeds) ? payload.embeds : payload.embed ? [payload.embed] : [];
    if (embeds.length) {
      const rendered = embeds.map(embedText).filter(Boolean).join('\n\n');
      if (rendered) bodyText = bodyText ? `${bodyText}\n\n${rendered}` : rendered;
      if (!title && embeds[0] && embeds[0].title) title = clean(embeds[0].title, LIMITS.doxTitle);
    }
    if (!bodyText) bodyText = JSON.stringify(payload, null, 2);
  } else if (typeof payload === 'string') {
    bodyText = payload;
  }
  bodyText = clean(bodyText, LIMITS.doxBody);
  if (bodyText.length < 2) bodyText = '(empty payload)';

  const entry = {
    id: uid(),
    uid: hook.uid,
    username: owner.username || '',
    name: displayName || owner.displayName || owner.username || 'Webhook',
    avatar: hook.image || owner.avatar || '',
    avatarZoom: hook.image ? 100 : (owner.avatarZoom || 100),
    avatarX: hook.image ? 50 : (owner.avatarX == null ? 50 : owner.avatarX),
    avatarY: hook.image ? 50 : (owner.avatarY == null ? 50 : owner.avatarY),
    title: title || (hook.label ? `Webhook \u00b7 ${hook.label}` : 'Webhook payload'),
    body: bodyText,
    at: Date.now(),
    source: 'webhook',
    webhook: hook.label || '',
    likes: [],
    dislikes: [],
  };
  state.doxes.push(entry);
  if (state.doxes.length > LIMITS.doxes) state.doxes = state.doxes.slice(-LIMITS.doxes);
  persist();
  broadcast({ t: 'dox', entry: presentDox(entry) });
  res.json({ ok: true, id: entry.id });
});

/* Fresh public profile for the mini profile card. Message rows only carry the
 * snapshot taken when they were sent, so a banner or bio change would not show
 * up on old rows without this lookup. */
app.get('/api/profile/:uid', (req, res) => {
  const account = accountByUid(req.params.uid);
  if (!account) return res.status(404).json({ error: 'No such member.' });
  res.setHeader('Cache-Control', 'no-store');
  res.json(publicProfile(account));
});

/* Resolve an @handle to a profile so mentions can open a card even when the
 * person is offline. */
app.get('/api/profile-name/:username', (req, res) => {
  const account = state.accounts[usernameKey(req.params.username)];
  if (!account) return res.status(404).json({ error: 'No such member.' });
  res.setHeader('Cache-Control', 'no-store');
  res.json(publicProfile(account));
});

/* ------------------------------------------------------------- directory -- */

/* Search every registered account, not just the ones currently connected.
 * The DM picker used to read the presence list, which is why people with a
 * valid account never showed up unless they happened to be online. */
app.get('/api/members', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const self = String(req.query.self || '');
  const live = new Set(online().map((u) => u.uid));
  const me = self ? accountByUid(self) : null;
  const myFriends = me ? friendsOf(me) : {};
  const members = Object.values(state.accounts)
    .filter((a) => a && a.uid && a.uid !== self)
    .filter((a) => {
      if (!q) return true;
      return (
        String(a.username || '').toLowerCase().includes(q) ||
        String(a.displayName || '').toLowerCase().includes(q) ||
        String(a.uid || '').toLowerCase().includes(q)
      );
    })
    .map((a) => ({
      uid: a.uid,
      username: a.username,
      displayName: a.displayName || '',
      name: a.displayName || a.username,
      bio: String(a.bio || '').slice(0, 180),
      avatar: storage.present(a.avatar || ''),
      avatarZoom: a.avatarZoom || 100,
      avatarX: a.avatarX == null ? 50 : a.avatarX,
      avatarY: a.avatarY == null ? 50 : a.avatarY,
      createdAt: a.createdAt || 0,
      accent: accentOf(a),
      online: live.has(a.uid),
      status: live.has(a.uid) ? effectiveStatus(a) : 'offline',
      device: live.has(a.uid) && effectiveStatus(a) !== 'offline' ? (a.device === 'mobile' ? 'mobile' : (a.device === 'desktop' ? 'desktop' : '')) : '',
      accepting: dmPrefsOf(a).requests !== false,
      friend: myFriends[a.uid] ? myFriends[a.uid].status : '',
    }))
    .sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0) || String(a.name).localeCompare(String(b.name)))
    .slice(0, 80);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ members });
});

/* --------------------------------------------------------------- version -- */

app.get('/api/version', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ version: BUILD });
});

/* ---------------------------------------------------------------- uploads -- */

/* Attachments are posted as raw bytes so a 250 MB file never has to be
 * base64-inflated into a websocket frame. */
app.post('/api/upload', express.raw({ type: () => true, limit: '260mb' }), async (req, res) => {
  const name = String(req.query.name || 'file').replace(/[\r\n"]/g, '').slice(0, 120) || 'file';
  const type = String(req.query.type || req.headers['content-type'] || 'application/octet-stream').slice(0, 120);
  const body = req.body;
  if (!Buffer.isBuffer(body) || !body.length) return res.status(400).json({ ok: false, error: 'Empty upload.' });
  if (body.length > LIMITS.file) return res.status(413).json({ ok: false, error: 'That file is larger than 250 MB.' });
  try {
    const ref = await storage.ingest(`data:${type};base64,${body.toString('base64')}`);
    if (!ref) return res.status(500).json({ ok: false, error: 'Could not store that file.' });
    const kind = /^image\//i.test(type) ? 'image' : /^video\//i.test(type) ? 'video' : 'file';
    res.json({ ok: true, url: storage.present(ref), kind, name, size: body.length, type });
  } catch (err) {
    console.error('upload failed:', err.message);
    res.status(500).json({ ok: false, error: 'Could not store that file.' });
  }
});

/* ---------------------------------------------------------- link previews -- */

const previewCache = new Map();
const PREVIEW_TTL = 30 * 60 * 1000;

function decodeEntities(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, '/');
}

function metaContent(html, keys) {
  for (const key of keys) {
    const re = new RegExp(
      `<meta[^>]+(?:property|name)=["']${key}["'][^>]*content=["']([^"']*)["']`,
      'i'
    );
    const alt = new RegExp(
      `<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${key}["']`,
      'i'
    );
    const match = html.match(re) || html.match(alt);
    if (match && match[1]) return decodeEntities(match[1]).trim();
  }
  return '';
}

app.get('/api/link-preview', async (req, res) => {
  const raw = typeof req.query.url === 'string' ? req.query.url : '';
  let target;
  try {
    target = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw);
  } catch (_) {
    return res.status(400).json({ error: 'Invalid URL.' });
  }
  if (!/^https?:$/.test(target.protocol)) return res.status(400).json({ error: 'Invalid URL.' });
  const host = target.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === '::1' ||
    host.endsWith('.internal')
  ) {
    return res.status(400).json({ error: 'That host is not allowed.' });
  }

  const key = target.href;
  const cached = previewCache.get(key);
  if (cached && Date.now() - cached.at < PREVIEW_TTL) return res.json(cached.data);

  const fallback = {
    url: key,
    site: target.hostname.replace(/^www\./i, ''),
    title: target.hostname.replace(/^www\./i, ''),
    description: '',
    image: '',
  };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const response = await fetch(key, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CrossroadsPreview/1.0)',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    clearTimeout(timer);
    if (!response.ok) throw new Error('status ' + response.status);
    const type = response.headers.get('content-type') || '';
    if (!/text\/html|application\/xhtml/i.test(type)) {
      previewCache.set(key, { at: Date.now(), data: fallback });
      return res.json(fallback);
    }
    const html = (await response.text()).slice(0, 250000);
    const title =
      metaContent(html, ['og:title', 'twitter:title']) ||
      decodeEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').trim() ||
      fallback.title;
    const description = metaContent(html, ['og:description', 'twitter:description', 'description']).slice(0, 260);
    let image = metaContent(html, ['og:image', 'twitter:image', 'og:image:url']);
    if (image && !/^https?:\/\//i.test(image)) {
      try { image = new URL(image, key).href; } catch (_) { image = ''; }
    }
    const site = metaContent(html, ['og:site_name']) || fallback.site;
    const data = { url: key, site: site.slice(0, 60), title: title.slice(0, 160), description, image };
    previewCache.set(key, { at: Date.now(), data });
    if (previewCache.size > 500) previewCache.delete(previewCache.keys().next().value);
    res.setHeader('Cache-Control', 'public, max-age=1800');
    res.json(data);
  } catch (_) {
    previewCache.set(key, { at: Date.now(), data: fallback });
    res.json(fallback);
  }
});

/* The UI is layered as 18 stylesheets. Eighteen render-blocking requests cost
 * half a second of first paint on a cold connection, so they are concatenated
 * once at boot (same order as index.html, so the cascade is identical) and
 * served as a single cached file. Individual files stay in the repo and remain
 * directly fetchable for debugging. */
const CSS_LAYERS = [
  'styles.css', 'v6.css', 'v6.2.css', 'v6.3.css', 'v6.4.css', 'v7.css',
  'v7.4.css', 'v7.5.css', 'v7.6.css', 'v7.7.css', 'v7.8.css', 'v7.9.css',
  'v7.12.css', 'v7.13.css', 'v7.14.css', 'v7.15.css', 'v7.16.css', 'v7.17.css',
];
let cssBundle = null;
function buildCssBundle() {
  const parts = [];
  for (const name of CSS_LAYERS) {
    try {
      parts.push(`/* ---- ${name} ---- */\n${fs.readFileSync(path.join(ROOT, 'site', name), 'utf8')}`);
    } catch (err) {
      console.error('css bundle skipped', name, err.message);
    }
  }
  return parts.join('\n');
}
app.get('/bundle.css', (req, res) => {
  if (cssBundle === null) cssBundle = buildCssBundle();
  res.setHeader('Content-Type', 'text/css; charset=UTF-8');
  /* The URL carries the build version, so this can be cached hard. */
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.send(cssBundle);
});

app.get('/blob/:id', async (req, res) => {
  try {
    const buffer = await storage.readBlob(req.params.id);
    if (!buffer) return res.status(404).end();
    res.setHeader('Content-Type', sniffImageType(buffer));
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(buffer);
  } catch (err) {
    console.error('blob route failed:', err.message);
    res.status(500).end();
  }
});

/* Does this stored reference point at an animated GIF? The browser needs to
 * know before it paints an avatar: GIFs must be frozen to their first frame
 * everywhere except the open profile card. Answering here (from the blob's
 * magic bytes) means the client never has to issue a HEAD request per avatar,
 * which used to flood the server and make avatars pop in late. */
const BLOB_GIF_CACHE = new Map();
function blobIsGif(ref) {
  if (typeof ref !== 'string' || !ref.startsWith('blob:')) return false;
  const id = ref.slice(5);
  if (BLOB_GIF_CACHE.has(id)) return BLOB_GIF_CACHE.get(id);
  let gif = false;
  try {
    const fd = fs.openSync(path.join(DATA_DIR, 'blobs', id), 'r');
    const head = Buffer.alloc(3);
    fs.readSync(fd, head, 0, 3, 0);
    fs.closeSync(fd);
    gif = head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46;
  } catch (_) {
    /* Blob not on local disk yet — leave it unresolved so the client can
       fall back to sniffing the content type itself. */
    return undefined;
  }
  BLOB_GIF_CACHE.set(id, gif);
  return gif;
}

function sniffImageType(buffer) {
  if (!buffer || buffer.length < 4) return 'application/octet-stream';
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) return 'image/gif';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return 'image/jpeg';
  if (buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  // WebM / Matroska open with the EBML magic bytes.
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) return 'video/webm';
  // MP4 and QuickTime carry an `ftyp` box at offset 4.
  if (buffer.slice(4, 8).toString('ascii') === 'ftyp') return 'video/mp4';
  if (buffer.slice(0, 4).toString('ascii') === 'OggS') return 'video/ogg';
  return 'application/octet-stream';
}

app.use(express.static(path.join(ROOT, 'site'), {
  extensions: ['html'],
  maxAge: '1h',
  setHeaders(res, filePath) {
    // Never let HTML/JS/CSS go stale across deploys — that caused the
    // "auth screen flash" and old-UI-after-update reports.
    if (/\.(html|js|css|webmanifest)$/i.test(filePath) || filePath.endsWith('/')) {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    }
  },
}));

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
      send(ws, { ...snapshot(account), you: publicProfile(account) });
      broadcast({ t: 'presence', online: online() });
      return;
    }

    if (!meta.account) {
      send(ws, { t: 'auth-required' });
      return;
    }

    const account = meta.account;

    if (isBanned(account)) {
      send(ws, { t: 'banned', reason: (state.banned[account.uid] || {}).reason || '' });
      return;
    }

    /* ---- profile ---- */
    if (msg.t === 'profile') {
      const displayName = clean(msg.displayName, LIMITS.display);
      let username = account.username;

      if (typeof msg.username === 'string' && msg.username.trim()) {
        const next = clean(msg.username, LIMITS.username);
        if (!USERNAME_RE.test(next)) {
          send(ws, { t: 'error', message: 'Username must be 2\u201315 characters.' });
          return;
        }
        if (usernameKey(next) !== usernameKey(account.username)) {
          /* One rename per 24 hours. Checked before the availability lookup so
           * a locked account always gets the countdown message, not a
           * misleading "already taken". */
          const lastChange = account.usernameChangedAt || 0;
          const remaining = lastChange + USERNAME_COOLDOWN_MS - Date.now();
          if (lastChange && remaining > 0) {
            send(ws, {
              t: 'error',
              message: `You can change your username again in ${formatCooldown(remaining)}.`,
              code: 'username-cooldown',
              nextChangeAt: lastChange + USERNAME_COOLDOWN_MS,
            });
            return;
          }
          const holder = state.accounts[usernameKey(next)];
          if (holder && holder.uid !== account.uid) {
            send(ws, { t: 'error', message: 'That username is already taken.' });
            return;
          }
          delete state.accounts[usernameKey(account.username)];
          username = next;
          account.usernameChangedAt = Date.now();
        } else {
          username = next;
        }
      }

      account.username = username;
      account.displayName = displayName;
      if (msg.bio !== undefined) account.bio = clean(msg.bio, LIMITS.bio);
      if (isDataImage(msg.avatar) && msg.avatar.length <= LIMITS.avatar) {
        account.avatar = await storage.ingest(msg.avatar);
      } else if (msg.avatar === '') {
        account.avatar = '';
      }
      if (msg.avatarZoom !== undefined) account.avatarZoom = clampNum(msg.avatarZoom, 100, 300, account.avatarZoom || 100);
      if (msg.avatarX !== undefined) account.avatarX = clampNum(msg.avatarX, 0, 100, account.avatarX == null ? 50 : account.avatarX);
      if (msg.avatarY !== undefined) account.avatarY = clampNum(msg.avatarY, 0, 100, account.avatarY == null ? 50 : account.avatarY);

      /* Profile banner — the wide strip behind the avatar on the mini profile. */
      if (isDataImage(msg.banner) && msg.banner.length <= LIMITS.banner) {
        account.banner = await storage.ingest(msg.banner);
      } else if (msg.banner === '') {
        account.banner = '';
      }
      if (msg.bannerZoom !== undefined) account.bannerZoom = clampNum(msg.bannerZoom, 100, 300, account.bannerZoom || 100);
      if (msg.bannerX !== undefined) account.bannerX = clampNum(msg.bannerX, 0, 100, account.bannerX == null ? 50 : account.bannerX);
      if (msg.bannerY !== undefined) account.bannerY = clampNum(msg.bannerY, 0, 100, account.bannerY == null ? 50 : account.bannerY);

      state.accounts[usernameKey(username)] = account;
      persist();

      const profile = publicProfile(account);
      broadcast({ t: 'profile', ...profile });
      broadcast({ t: 'presence', online: online() });
      send(ws, { t: 'profile-ok', profile });
      return;
    }

    /* ---- dismiss / restore the profile completeness nudge ---- */
    /* Kept separate from the profile handler so toggling it can never blank
     * a display name or bio: this message touches exactly one flag. */
    if (msg.t === 'completeness') {
      if (typeof msg.hidden === 'boolean') account.completenessHidden = msg.hidden;
      persist();
      const profile = publicProfile(account);
      broadcast({ t: 'profile', ...profile });
      send(ws, { t: 'profile-ok', profile });
      return;
    }

    /* ---- avatar framing only (no re-upload) ---- */
    if (msg.t === 'avatar-frame') {
      account.avatarZoom = clampNum(msg.zoom, 100, 300, account.avatarZoom || 100);
      account.avatarX = clampNum(msg.x, 0, 100, account.avatarX == null ? 50 : account.avatarX);
      account.avatarY = clampNum(msg.y, 0, 100, account.avatarY == null ? 50 : account.avatarY);
      persist();
      const profile = publicProfile(account);
      broadcast({ t: 'profile', ...profile });
      broadcast({ t: 'presence', online: online() });
      send(ws, { t: 'profile-ok', profile });
      return;
    }

    /* ---- direct message preferences ---- */
    if (msg.t === 'dm-prefs') {
      const next = dmPrefsOf(account);
      ['requests', 'receipts', 'sounds', 'embeds', 'media'].forEach((key) => {
        if (typeof msg[key] === 'boolean') next[key] = msg[key];
      });
      account.dmPrefs = next;
      state.accounts[usernameKey(account.username)] = account;
      persist();
      send(ws, { t: 'dm-prefs', prefs: next });
      return;
    }

    /* ---- hide online status (invisible mode) ---- */
    if (msg.t === 'presence-pref') {
      account.hidden = Boolean(msg.hidden);
      state.accounts[usernameKey(account.username)] = account;
      persist();
      send(ws, { t: 'presence-pref', hidden: account.hidden });
      broadcast({ t: 'presence', online: online() });
      return;
    }

    /* ---- presence status (online / idle / dnd / offline) ---- */
    if (msg.t === 'status-pref') {
      const status = STATUSES.includes(msg.status) ? msg.status : 'online';
      account.status = status;
      if (msg.away !== undefined) account.away = Boolean(msg.away);
      if (msg.device === 'mobile' || msg.device === 'desktop' || msg.device === '') {
        account.device = msg.device;
      }
      state.accounts[usernameKey(account.username)] = account;
      persist();
      send(ws, { t: 'status-pref', status: account.status, device: account.device, away: Boolean(account.away) });
      broadcast({ t: 'presence', online: online() });
      return;
    }

    /* ---- theme ---- */
    if (msg.t === 'theme') {
      const theme = THEMES.includes(msg.theme) ? msg.theme : DEFAULT_THEME;
      account.theme = theme;
      if (msg.accent !== undefined) {
        account.accent = ACCENT_RE.test(msg.accent || '') ? String(msg.accent).toLowerCase() : '';
      }
      persist();
      send(ws, { t: 'theme-ok', theme, accent: accentOf(account) });
      return;
    }

    /* ---- friends ---- */
    if (msg.t === 'friend') {
      const target = typeof msg.uid === 'string' ? accountByUid(msg.uid) : null;
      if (!target || target.uid === account.uid) return;
      const mine = friendsOf(account);
      const theirs = friendsOf(target);
      account.friends = mine;
      target.friends = theirs;
      const edge = mine[target.uid];
      const action = msg.action;
      if (action === 'request') {
        if (edge && (edge.status === 'accepted' || edge.status === 'out')) {
          sendToUid(account.uid, { t: 'friends', friends: mine });
          return;
        }
        if (blockedBetween(account.uid, target.uid)) {
          send(ws, { t: 'error', message: 'You cannot add someone you have blocked.' });
          return;
        }
        const at = Date.now();
        if (edge && edge.status === 'in') {
          mine[target.uid] = { status: 'accepted', at };
          theirs[account.uid] = { status: 'accepted', at };
        } else {
          mine[target.uid] = { status: 'out', at };
          theirs[account.uid] = { status: 'in', at };
        }
      } else if (action === 'accept') {
        if (!edge || edge.status !== 'in') return;
        const at = Date.now();
        mine[target.uid] = { status: 'accepted', at };
        theirs[account.uid] = { status: 'accepted', at };
      } else if (action === 'decline' || action === 'remove') {
        delete mine[target.uid];
        delete theirs[account.uid];
      } else {
        return;
      }
      persist();
      /* Every session of both people needs the new edge, not just the tab that
       * pressed the button, otherwise a second window keeps a stale list. */
      sendToUid(account.uid, { t: 'friends', friends: mine });
      sendToUid(target.uid, { t: 'friends', friends: theirs });
      return;
    }

    /* ---- website background ---- */
    if (msg.t === 'appearance') {
      if (typeof msg.background === 'string' && msg.background.startsWith('data:')) {
        if (msg.background.length > LIMITS.background * 1.4) {
          send(ws, { t: 'error', message: 'That background is larger than 25 MB.' });
          return;
        }
        if (!isDataImage(msg.background)) {
          send(ws, { t: 'error', message: 'Background must be a PNG, JPG, WEBP or GIF.' });
          return;
        }
        account.background = await storage.ingest(msg.background);
      } else if (msg.background === '') {
        account.background = '';
      }
      if (msg.bgZoom !== undefined) account.bgZoom = clampNum(msg.bgZoom, 100, 300, account.bgZoom || 100);
      if (msg.bgX !== undefined) account.bgX = clampNum(msg.bgX, 0, 100, account.bgX == null ? 50 : account.bgX);
      if (msg.bgY !== undefined) account.bgY = clampNum(msg.bgY, 0, 100, account.bgY == null ? 50 : account.bgY);
      persist();
      send(ws, {
        t: 'appearance-ok',
        background: storage.present(account.background || ''),
        bgZoom: account.bgZoom || 100,
        bgX: account.bgX == null ? 50 : account.bgX,
        bgY: account.bgY == null ? 50 : account.bgY,
      });
      return;
    }

    /* ---- webhooks ---- */
    if (msg.t === 'webhook-create') {
      const mine = Object.values(state.webhooks).filter((h) => h.uid === account.uid);
      if (mine.length >= LIMITS.webhooks) {
        send(ws, { t: 'error', message: `You can have up to ${LIMITS.webhooks} webhooks.` });
        return;
      }
      const key = webhookToken();
      const hook = {
        token: key,
        uid: account.uid,
        label: clean(msg.label, LIMITS.webhookLabel) || `hook-${mine.length + 1}`,
        createdAt: Date.now(),
      };
      if (isDataImage(msg.image) && msg.image.length <= LIMITS.webhookImage) {
        hook.image = msg.image;
      }
      state.webhooks[key] = hook;
      persist();
      send(ws, { t: 'webhook-created', webhook: publicWebhook(hook) });
      return;
    }

    if (msg.t === 'webhook-del') {
      const hook = state.webhooks[msg.token];
      if (!hook || hook.uid !== account.uid) return;
      delete state.webhooks[msg.token];
      persist();
      send(ws, { t: 'webhook-deleted', token: msg.token });
      return;
    }

    if (msg.t === 'webhook-regen') {
      const hook = state.webhooks[msg.token];
      if (!hook || hook.uid !== account.uid) return;
      const nextKey = webhookToken();
      delete state.webhooks[msg.token];
      hook.token = nextKey;
      hook.regeneratedAt = Date.now();
      state.webhooks[nextKey] = hook;
      persist();
      send(ws, { t: 'webhook-regenerated', oldToken: msg.token, webhook: publicWebhook(hook) });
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


    /* ---------------------------------------------------------- admin -- */
    if (msg.t === 'admin-auth') {
      const code = typeof msg.code === 'string' ? msg.code.trim() : '';
      if (!isAdmin(account) && code !== ADMIN_CODE) {
        send(ws, { t: 'admin-denied', message: 'That access code is not valid.' });
        return;
      }
      if (!isAdmin(account)) {
        state.admins.push(account.uid);
        auditLog(account, 'admin-join', 'unlocked the admin panel with the access code');
        persist();
      }
      send(ws, adminSnapshot(account));
      return;
    }

    if (msg.t === 'admin') {
      if (!isAdmin(account)) {
        send(ws, { t: 'admin-denied', message: 'You are not an admin.' });
        return;
      }
      const action = typeof msg.action === 'string' ? msg.action : '';
      const target = typeof msg.uid === 'string' ? accountByUid(msg.uid) : null;
      const reason = clean(msg.reason, 120);
      let changed = false;
      let note = '';

      switch (action) {
        case 'del-msg': {
          const entry = state.messages.find((m) => m.id === msg.id);
          if (entry && !entry.deleted) {
            entry.deleted = true;
            entry.deletedAt = Date.now();
            entry.text = '';
            entry.media = '';
            broadcast({ t: 'msg-del', id: entry.id, deletedAt: entry.deletedAt });
            note = `deleted a message from @${entry.username || 'unknown'}`;
            changed = true;
          }
          break;
        }
        case 'purge-user-msgs': {
          if (!target) break;
          let n = 0;
          for (const entry of state.messages) {
            if (entry.uid === target.uid && !entry.deleted) {
              entry.deleted = true;
              entry.deletedAt = Date.now();
              entry.text = '';
              entry.media = '';
              broadcast({ t: 'msg-del', id: entry.id, deletedAt: entry.deletedAt });
              n += 1;
            }
          }
          note = `deleted ${n} message(s) from @${target.username}`;
          changed = n > 0;
          break;
        }
        case 'ban': {
          if (!target || isOwner(target)) { send(ws, { t: 'error', message: 'The owner cannot be banned.' }); break; }
          state.banned[target.uid] = { at: Date.now(), by: account.username, reason };
          for (const [socket, meta2] of sockets.entries()) {
            if (meta2.account && meta2.account.uid === target.uid) {
              send(socket, { t: 'banned', reason });
              try { socket.close(); } catch (_) {}
            }
          }
          note = `banned @${target.username}${reason ? ' (' + reason + ')' : ''}`;
          changed = true;
          break;
        }
        case 'unban': {
          if (!target) break;
          delete state.banned[target.uid];
          note = `unbanned @${target.username}`;
          changed = true;
          break;
        }
        case 'mute':
        case 'unmute': {
          if (!target || isOwner(target)) break;
          if (action === 'mute') state.muted[target.uid] = { at: Date.now(), by: account.username };
          else delete state.muted[target.uid];
          note = `${action === 'mute' ? 'muted' : 'unmuted'} @${target.username}`;
          changed = true;
          break;
        }
        case 'whitelist': {
          if (!target) break;
          if (!state.admins.includes(target.uid)) state.admins.push(target.uid);
          note = `whitelisted @${target.username} for the admin panel`;
          changed = true;
          break;
        }
        case 'unwhitelist': {
          if (!target) break;
          if (isOwner(target)) { send(ws, { t: 'error', message: 'The owner cannot be removed.' }); break; }
          state.admins = state.admins.filter((v) => v !== target.uid);
          note = `removed @${target.username} from the admin list`;
          changed = true;
          break;
        }
        case 'badge-set': {
          if (!target) break;
          const name = clean(msg.name, LIMITS.badgeName);
          if (!name) { send(ws, { t: 'error', message: 'Give the badge a name.' }); break; }
          const badge = {
            name,
            icon: clean(msg.icon, LIMITS.badgeIcon),
            at: Date.now(),
            by: account.username,
          };
          if (typeof msg.image === 'string' && msg.image.startsWith('data:') && isDataImage(msg.image) && msg.image.length <= LIMITS.webhookImage) {
            badge.image = await storage.ingest(msg.image);
          }
          /* A badge is a mark first: without an image or an icon there is
           * nothing to render under the handle. */
          if (!badge.image && !badge.icon) {
            send(ws, { t: 'error', message: 'Add a badge image or icon first.' });
            break;
          }
          state.badges[target.uid] = badge;
          broadcast({ t: 'badge', uid: target.uid, badge: badgeOf(target.uid) });
          note = `gave @${target.username} the "${name}" badge`;
          changed = true;
          break;
        }
        case 'badge-clear': {
          if (!target) break;
          delete state.badges[target.uid];
          broadcast({ t: 'badge', uid: target.uid, badge: null });
          note = `removed the badge from @${target.username}`;
          changed = true;
          break;
        }
        case 'clear-bio': {
          if (!target) break;
          target.bio = '';
          state.accounts[usernameKey(target.username)] = target;
          broadcast({ t: 'profile', ...publicProfile(target) });
          note = `cleared the bio of @${target.username}`;
          changed = true;
          break;
        }
        case 'reset-avatar': {
          if (!target) break;
          target.avatar = '';
          state.accounts[usernameKey(target.username)] = target;
          broadcast({ t: 'profile', ...publicProfile(target) });
          note = `reset the avatar of @${target.username}`;
          changed = true;
          break;
        }
        case 'reset-banner': {
          if (!target) break;
          target.banner = '';
          state.accounts[usernameKey(target.username)] = target;
          broadcast({ t: 'profile', ...publicProfile(target) });
          note = `reset the banner of @${target.username}`;
          changed = true;
          break;
        }
        case 'rename': {
          if (!target) break;
          const next = clean(msg.username, LIMITS.username);
          if (!USERNAME_RE.test(next)) { send(ws, { t: 'error', message: 'Username must be 2-15 characters.' }); break; }
          if (isOwner(target)) { send(ws, { t: 'error', message: 'The owner handle cannot be changed.' }); break; }
          const holder = state.accounts[usernameKey(next)];
          if (holder && holder.uid !== target.uid) { send(ws, { t: 'error', message: 'That username is taken.' }); break; }
          const oldName = target.username;
          delete state.accounts[usernameKey(oldName)];
          target.username = next;
          state.accounts[usernameKey(next)] = target;
          broadcast({ t: 'profile', ...publicProfile(target) });
          note = `renamed @${oldName} to @${next}`;
          changed = true;
          break;
        }
        case 'kick': {
          if (!target) break;
          for (const tokenKey of Object.keys(state.sessions)) {
            if (state.sessions[tokenKey] === usernameKey(target.username)) delete state.sessions[tokenKey];
          }
          for (const [socket, meta2] of sockets.entries()) {
            if (meta2.account && meta2.account.uid === target.uid) {
              send(socket, { t: 'auth-required' });
              try { socket.close(); } catch (_) {}
            }
          }
          note = `signed @${target.username} out of every session`;
          changed = true;
          break;
        }
        case 'clear-dms': {
          if (!target) break;
          let n = 0;
          for (const entry of state.dms) {
            if ((entry.from === target.uid || entry.to === target.uid) && !entry.deleted) {
              entry.deleted = true;
              entry.deletedAt = Date.now();
              entry.text = '';
              entry.media = '';
              sendToUid(entry.from, { t: 'dm-del', id: entry.id, deletedAt: entry.deletedAt });
              sendToUid(entry.to, { t: 'dm-del', id: entry.id, deletedAt: entry.deletedAt });
              n += 1;
            }
          }
          note = `cleared ${n} direct message(s) for @${target.username}`;
          changed = n > 0;
          break;
        }
        case 'del-dox': {
          const idx = state.doxes.findIndex((d) => d.id === msg.id);
          if (idx !== -1) {
            const [removed] = state.doxes.splice(idx, 1);
            broadcast({ t: 'dox-del', id: removed.id });
            note = `deleted a dox entry by @${removed.username || 'unknown'}`;
            changed = true;
          }
          break;
        }
        case 'del-content': {
          const idx = state.content.findIndex((c) => c.id === msg.id);
          if (idx !== -1) {
            const [removed] = state.content.splice(idx, 1);
            broadcast({ t: 'content-del', id: removed.id });
            note = `deleted a content post by @${removed.username || 'unknown'}`;
            changed = true;
          }
          break;
        }
        case 'announce': {
          const text = clean(msg.text, 200);
          if (!text) break;
          state.settings.announcement = text;
          broadcast({ t: 'announcement', text, at: Date.now() });
          note = `set the announcement to "${text}"`;
          changed = true;
          break;
        }
        case 'lock-chat':
        case 'lock-content':
        case 'registration':
        case 'maintenance': {
          const key = action === 'lock-chat' ? 'lockChat' : action === 'lock-content' ? 'lockContent' : action;
          state.settings[key] = Boolean(msg.value);
          broadcast({ t: 'settings', settings: state.settings });
          note = `${key} set to ${state.settings[key]}`;
          changed = true;
          break;
        }
        case 'slowmode': {
          state.settings.slowmode = clampNum(msg.value, 0, 300, 0);
          broadcast({ t: 'settings', settings: state.settings });
          note = `slowmode set to ${state.settings.slowmode}s`;
          changed = true;
          break;
        }
        case 'max-text': {
          state.settings.maxText = clampNum(msg.value, 10, 500, 50);
          broadcast({ t: 'settings', settings: state.settings });
          note = `message limit set to ${state.settings.maxText}`;
          changed = true;
          break;
        }
        case 'export': {
          send(ws, { t: 'admin-export', json: JSON.stringify(state) });
          note = 'exported the state file';
          changed = false;
          break;
        }
        default:
          send(ws, { t: 'error', message: 'Unknown admin action.' });
          return;
      }

      if (note) auditLog(account, action, note);
      if (changed) persist();
      send(ws, adminSnapshot(account));
      if (note) toastAllAdmins(note);
      return;
    }

    if (rateLimited(meta)) {
      send(ws, { t: 'error', message: 'Slow down \u2014 too many actions.' });
      return;
    }

    /* ---- chat ---- */
    if (msg.t === 'msg') {
      if (state.settings.lockChat) {
        send(ws, { t: 'error', message: 'The chatroom is locked by an admin.' });
        return;
      }
      if (isMuted(account)) {
        send(ws, { t: 'error', message: 'You are muted and cannot post right now.' });
        return;
      }
      if (state.settings.slowmode > 0) {
        const last = meta.lastMsgAt || 0;
        const wait = state.settings.slowmode * 1000 - (Date.now() - last);
        if (wait > 0) {
          send(ws, { t: 'error', message: `Slowmode is on \u2014 wait ${Math.ceil(wait / 1000)}s.` });
          return;
        }
      }
      const text = clean(msg.text, state.settings.maxText || LIMITS.text);
      let media = '';
      const incoming = toBlobRef(typeof msg.media === 'string' ? msg.media : '');
      if (isDataMedia(incoming) && incoming.length <= LIMITS.media) {
        media = await storage.ingest(incoming);
      } else if (isBlobRef(incoming)) {
        media = incoming;
      }
      const kindHint = msg.mediaKind === 'file' || msg.mediaKind === 'video' || msg.mediaKind === 'image' ? msg.mediaKind : '';
      const mediaKind = media ? kindHint || (isDataVideo(media) ? 'video' : 'image') : '';
      const fileName = media && mediaKind === 'file' ? clean(msg.fileName, 120) : '';
      const fileSize = media && mediaKind === 'file' ? clampNum(msg.fileSize, 0, LIMITS.file, 0) : 0;
      if (!text && !media) return;

      /* optional reply \u2014 snapshot the quoted line so it survives edits */
      let reply = null;
      if (typeof msg.replyTo === 'string' && msg.replyTo) {
        const target = state.messages.find((m) => m.id === msg.replyTo);
        if (target && !target.deleted) {
          reply = {
            id: target.id,
            uid: target.uid,
            name: target.name,
            text: (target.text || (target.media ? (target.mediaKind === 'file' ? 'File attachment' : target.mediaKind === 'video' ? 'Video attachment' : 'Image attachment') : '')).slice(0, LIMITS.reply),
            avatar: target.avatar || '',
            avatarZoom: target.avatarZoom || 100,
            avatarX: target.avatarX == null ? 50 : target.avatarX,
            avatarY: target.avatarY == null ? 50 : target.avatarY,
            accent: accentOf(accountByUid(target.uid) || {}),
            username: target.username || '',
            media: target.media || '',
            mediaKind: target.mediaKind || '',
            fileName: target.fileName || '',
            fileSize: target.fileSize || 0,
          };
        }
      }

      const entry = {
        id: uid(),
        uid: account.uid,
        username: account.username,
        name: account.displayName || account.username,
        avatar: account.avatar || '',
        avatarZoom: account.avatarZoom || 100,
        avatarX: account.avatarX == null ? 50 : account.avatarX,
        avatarY: account.avatarY == null ? 50 : account.avatarY,
        text,
        media,
        mediaKind,
        fileName,
        fileSize,
        reply,
        /* Echoed straight back so the sender can swap its optimistic row for
           the real one instead of waiting on the round trip to see its own
           message appear. */
        cid: typeof msg.cid === 'string' ? clean(msg.cid, 40) : '',
        at: Date.now(),
        editedAt: 0,
        deleted: false,
        deletedAt: 0,
      };
      meta.lastMsgAt = Date.now();
      state.messages.push(entry);
      if (state.messages.length > LIMITS.messages) state.messages = state.messages.slice(-LIMITS.messages);
      persist();
      broadcast({ t: 'msg', message: presentMessage(entry) });
      return;
    }

    /* ---- content posts (image / gif / video, no text) ---- */
    if (msg.t === 'content') {
      /* Content is a curated feed: only the owner @route posts to it. Everyone
       * else can watch, open and scroll, but cannot add, reply or edit. */
      if (!isOwner(account)) {
        send(ws, { t: 'error', message: 'Only @route can post in Content.' });
        return;
      }
      if (state.settings.lockContent) {
        send(ws, { t: 'error', message: 'The content feed is locked by an admin.' });
        return;
      }
      if (isMuted(account)) {
        send(ws, { t: 'error', message: 'You are muted and cannot post right now.' });
        return;
      }
      const source = toBlobRef(typeof msg.media === 'string' ? msg.media : '');
      const caption = clean(msg.caption, 600);
      let media = '';
      if (isDataMedia(source) && source.length <= LIMITS.media) {
        media = await storage.ingest(source);
      } else if (isBlobRef(source)) {
        media = source;
      }
      /* A post is a caption, a picture, or both. Text-only posts are allowed
       * so the owner can actually write in the feed, not just upload. */
      if (!media && !caption) {
        send(ws, { t: 'error', message: 'Write a caption or attach an image, GIF or video.' });
        return;
      }
      if (!media) {
        const entry = {
          id: uid(),
          uid: account.uid,
          username: account.username,
          name: account.displayName || account.username,
          avatar: account.avatar || '',
          avatarZoom: account.avatarZoom || 100,
          avatarX: account.avatarX == null ? 50 : account.avatarX,
          avatarY: account.avatarY == null ? 50 : account.avatarY,
          media: '',
          mediaKind: 'text',
          caption,
          fileName: '',
          fileSize: 0,
          at: Date.now(),
        };
        state.content.push(entry);
        if (state.content.length > LIMITS.content) state.content = state.content.slice(-LIMITS.content);
        persist();
        broadcast({ t: 'content', entry: presentContent(entry) });
        return;
      }
      const kind = msg.mediaKind === 'video' ? 'video' : 'image';
      /* Images, GIFs and videos are all allowed. The stored kind stays
       * `image` or `video` so older clients keep rendering the card the same
       * way; the mime check only guards against a non-media payload. */
      const looksMedia =
        kind === 'video' ||
        /^data:image\//i.test(source) ||
        /\.(gif|png|jpe?g|webp|avif)($|\?)/i.test(source) ||
        /\.(gif|png|jpe?g|webp|avif)($|\?)/i.test(media);
      if (!looksMedia) {
        send(ws, { t: 'error', message: 'Only images, GIFs and videos can be posted to Content.' });
        return;
      }
      const entry = {
        id: uid(),
        uid: account.uid,
        username: account.username,
        name: account.displayName || account.username,
        avatar: account.avatar || '',
        avatarZoom: account.avatarZoom || 100,
        avatarX: account.avatarX == null ? 50 : account.avatarX,
        avatarY: account.avatarY == null ? 50 : account.avatarY,
        media,
        mediaKind: kind,
        caption,
        fileName: clean(msg.fileName, 120),
        fileSize: clampNum(msg.fileSize, 0, LIMITS.file, 0),
        at: Date.now(),
      };
      state.content.push(entry);
      if (state.content.length > LIMITS.content) state.content = state.content.slice(-LIMITS.content);
      persist();
      broadcast({ t: 'content', entry: presentContent(entry) });
      return;
    }

    if (msg.t === 'content-del') {
      const idx = state.content.findIndex((c) => c.id === msg.id);
      if (idx === -1) return;
      /* Owner-only, matching who is allowed to post. */
      if (!isOwner(account)) {
        send(ws, { t: 'error', message: 'Only @route can manage Content.' });
        return;
      }
      state.content.splice(idx, 1);
      persist();
      broadcast({ t: 'content-del', id: msg.id });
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

    /* ---- direct messages ---- */
    if (msg.t === 'typing') {
      const scope = msg.scope === 'dm' ? 'dm' : 'chat';
      const peerUid = scope === 'dm' && typeof msg.to === 'string' ? msg.to : '';
      if (scope === 'dm' && !peerUid) return;

      const pulseKey = account.uid + '|' + scope + '|' + peerUid;
      const now = Date.now();
      const last = typingPulses.get(pulseKey) || 0;
      if (now - last < 1200) return;
      typingPulses.set(pulseKey, now);
      if (typingPulses.size > 4000) typingPulses.clear();

      const payload = {
        t: 'typing',
        uid: account.uid,
        username: account.username,
        name: account.displayName || account.username,
        avatar: storage.present(account.avatar || ''),
        scope,
        to: peerUid,
        at: now,
      };

      if (scope === 'dm') {
        const peer = accountByUid(peerUid);
        if (!peer) return;
        if (blockedBetween(account.uid, peer.uid)) return;
        sendToUid(peer.uid, payload);
        return;
      }

      broadcast(payload, ws);
      return;
    }

    if (msg.t === 'dm') {
      if (isMuted(account)) {
        send(ws, { t: 'error', message: 'You are muted and cannot send messages right now.' });
        return;
      }
      const to = typeof msg.to === 'string' ? accountByUid(msg.to) : null;
      if (!to || to.uid === account.uid) {
        send(ws, { t: 'error', message: 'That member could not be found.' });
        return;
      }
      if (blockedBetween(account.uid, to.uid)) {
        send(ws, { t: 'error', message: 'This conversation is blocked.' });
        return;
      }
      if (dmPrefsOf(to).requests === false) {
        const known = state.dms.some(
          (m) => (m.from === account.uid && m.to === to.uid) || (m.from === to.uid && m.to === account.uid)
        );
        if (!known) {
          send(ws, { t: 'error', message: `${to.displayName || to.username} is not accepting new messages.` });
          return;
        }
      }
      const text = clean(msg.text, LIMITS.dm);
      let media = '';
      const incoming = toBlobRef(typeof msg.media === 'string' ? msg.media : '');
      if (isDataMedia(incoming) && incoming.length <= LIMITS.media) {
        media = await storage.ingest(incoming);
      } else if (isBlobRef(incoming)) {
        media = incoming;
      }
      const kindHint = msg.mediaKind === 'file' || msg.mediaKind === 'video' || msg.mediaKind === 'image' ? msg.mediaKind : '';
      const mediaKind = media ? kindHint || (isDataVideo(media) ? 'video' : 'image') : '';
      const fileName = media && mediaKind === 'file' ? clean(msg.fileName, 120) : '';
      const fileSize = media && mediaKind === 'file' ? clampNum(msg.fileSize, 0, LIMITS.file, 0) : 0;
      if (!text && !media) return;

      /* Optional reply — snapshot the quoted line so it survives edits/deletes. */
      let reply = null;
      if (typeof msg.replyTo === 'string' && msg.replyTo) {
        const target = state.dms.find((m) => m.id === msg.replyTo);
        const sameThread =
          target &&
          ((target.from === account.uid && target.to === to.uid) ||
            (target.from === to.uid && target.to === account.uid));
        if (sameThread && !target.deleted) {
          const targetMine = target.from === account.uid;
          const fallback = target.media
            ? target.mediaKind === 'file'
              ? 'File attachment'
              : target.mediaKind === 'video'
                ? 'Video attachment'
                : 'Image attachment'
            : '';
          reply = {
            id: target.id,
            from: target.from,
            name: targetMine
              ? account.displayName || account.username
              : to.displayName || to.username,
            username: targetMine ? account.username : to.username,
            text: (target.text || fallback).slice(0, LIMITS.reply),
            media: target.media || '',
            mediaKind: target.mediaKind || '',
            fileName: target.fileName || '',
            fileSize: target.fileSize || 0,
          };
        }
      }

      const entry = {
        id: uid(),
        from: account.uid,
        to: to.uid,
        fromName: account.displayName || account.username,
        fromUsername: account.username,
        fromAvatar: account.avatar || '',
        fromAvatarZoom: account.avatarZoom || 100,
        fromAvatarX: account.avatarX == null ? 50 : account.avatarX,
        fromAvatarY: account.avatarY == null ? 50 : account.avatarY,
        toName: to.displayName || to.username,
        toUsername: to.username,
        toAvatar: to.avatar || '',
        toAvatarZoom: to.avatarZoom || 100,
        toAvatarX: to.avatarX == null ? 50 : to.avatarX,
        toAvatarY: to.avatarY == null ? 50 : to.avatarY,
        text,
        media,
        mediaKind,
        fileName,
        fileSize,
        reply,
        at: Date.now(),
        deleted: false,
        deletedAt: 0,
      };
      state.dms.push(entry);
      if (state.dms.length > LIMITS.dms) state.dms = state.dms.slice(-LIMITS.dms);
      persist();
      const payload = { t: 'dm', message: presentDm(entry) };
      sendToUid(account.uid, payload);
      sendToUid(to.uid, payload);
      return;
    }

    if (msg.t === 'dm-edit') {
      const entry = state.dms.find((m) => m.id === msg.id);
      if (!entry || entry.from !== account.uid || entry.deleted) return;
      const text = clean(msg.text, LIMITS.dm);
      if (!text && !entry.media) return;
      entry.text = text;
      entry.editedAt = Date.now();
      persist();
      const payload = { t: 'dm-edit', id: entry.id, text: entry.text, editedAt: entry.editedAt };
      sendToUid(entry.from, payload);
      sendToUid(entry.to, payload);
      return;
    }

    if (msg.t === 'dm-del') {
      const entry = state.dms.find((m) => m.id === msg.id);
      if (!entry || entry.from !== account.uid || entry.deleted) return;
      entry.deleted = true;
      entry.deletedAt = Date.now();
      entry.text = '';
      entry.media = '';
      persist();
      const payload = { t: 'dm-del', id: entry.id, deletedAt: entry.deletedAt };
      sendToUid(entry.from, payload);
      sendToUid(entry.to, payload);
      return;
    }

    if (msg.t === 'dm-block') {
      const target = typeof msg.uid === 'string' ? accountByUid(msg.uid) : null;
      if (!target || target.uid === account.uid) return;
      const list = new Set(state.blocks[account.uid] || []);
      if (msg.blocked) list.add(target.uid);
      else list.delete(target.uid);
      state.blocks[account.uid] = [...list];
      if (msg.blocked) {
        const mine = friendsOf(account);
        const theirs = friendsOf(target);
        delete mine[target.uid];
        delete theirs[account.uid];
        account.friends = mine;
        target.friends = theirs;
        sendToUid(target.uid, { t: 'friends', friends: theirs });
      }
      persist();
      send(ws, { t: 'dm-blocks', blocks: state.blocks[account.uid] });
      send(ws, { t: 'friends', friends: friendsOf(account) });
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
        avatarZoom: account.avatarZoom || 100,
        avatarX: account.avatarX == null ? 50 : account.avatarX,
        avatarY: account.avatarY == null ? 50 : account.avatarY,
        title: title || 'Untitled entry',
        body,
        at: Date.now(),
        source: 'manual',
        likes: [],
        dislikes: [],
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
      return;
    }

    if (msg.t === 'dox-vote') {
      const entry = state.doxes.find((d) => d.id === msg.id);
      if (!entry) return;
      if (!Array.isArray(entry.likes)) entry.likes = [];
      if (!Array.isArray(entry.dislikes)) entry.dislikes = [];
      const vote = msg.vote === 'like' ? 'like' : msg.vote === 'dislike' ? 'dislike' : '';
      entry.likes = entry.likes.filter((u) => u !== account.uid);
      entry.dislikes = entry.dislikes.filter((u) => u !== account.uid);
      if (vote === 'like') entry.likes.push(account.uid);
      if (vote === 'dislike') entry.dislikes.push(account.uid);
      persist();
      broadcast({ t: 'dox-vote', id: entry.id, likes: entry.likes, dislikes: entry.dislikes });
      return;
    }
  });

  ws.on('close', () => {
    sockets.delete(ws);
    broadcast({ t: 'presence', online: online() });
  });

  ws.on('error', () => sockets.delete(ws));

  send(ws, { t: 'ready' });
});

/* ------------------------------------------------------------ keep-alive -- */

/* Free Render instances sleep after 15 minutes with no inbound traffic, which
 * turns the next visit into a 30-60s cold start. Pinging our own public
 * /healthz well inside that window keeps the process warm, so the site never
 * goes idle in the first place. Set KEEPALIVE=off to disable, or KEEPALIVE_MS
 * to change the interval (default 10 minutes). */
const KEEPALIVE_MS = Math.max(60000, Number(process.env.KEEPALIVE_MS) || 10 * 60 * 1000);

function startKeepAlive() {
  if (String(process.env.KEEPALIVE || '').toLowerCase() === 'off') return;
  if (!/^https?:\/\//i.test(PUBLIC_URL)) return;

  const target = `${PUBLIC_URL}/healthz`;
  const lib = target.startsWith('https:') ? https : http;
  let failures = 0;

  const tick = () => {
    const req = lib.get(target, { timeout: 20000 }, (res) => {
      res.resume();
      if (res.statusCode >= 200 && res.statusCode < 400) {
        failures = 0;
      } else if (++failures === 3) {
        console.warn(`keep-alive: ${target} answered ${res.statusCode}`);
      }
    });
    req.on('timeout', () => req.destroy());
    req.on('error', (err) => {
      if (++failures === 3) console.warn(`keep-alive: ${err.message}`);
    });
  };

  const timer = setInterval(tick, KEEPALIVE_MS);
  timer.unref();
  console.log(`keep-alive: pinging ${target} every ${Math.round(KEEPALIVE_MS / 60000)} min`);
}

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
  const now = Date.now();
  const expired = state.dms.filter((m) => m.deleted && m.deletedAt && now - m.deletedAt >= DM_TOMBSTONE_MS);
  if (!expired.length) return;
  const ids = new Set(expired.map((m) => m.id));
  state.dms = state.dms.filter((m) => !ids.has(m.id));
  persist();
  const told = new Set();
  for (const entry of expired) {
    for (const who of [entry.from, entry.to]) {
      if (!who || told.has(who)) continue;
      told.add(who);
      sendToUid(who, { t: 'dm-remove', ids: expired.filter((m) => m.from === who || m.to === who).map((m) => m.id) });
    }
  }
}, 10000);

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

/* Keep the purge list authoritative even if an old instance pushes stale
   state during a deploy overlap. */
setInterval(() => {
  const result = sanitizeState(state);
  if (result && (result.removed > 0 || result.doxRemoved > 0)) persist();
}, 20000);

server.on('request', app);

/* ---------------------------------------------------------------- boot -- */

async function migrateInlineImages() {
  let changed = false;
  for (const account of Object.values(state.accounts)) {
    if (account.avatar && account.avatar.startsWith('data:')) {
      account.avatar = await storage.ingest(account.avatar);
      changed = true;
    }
    if (account.background && account.background.startsWith('data:')) {
      account.background = await storage.ingest(account.background);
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

/* ── User ID migration ───────────────────────────────────────────────────────
   Public IDs are 12-digit numbers. Accounts created before that rule still
   carry the old hex id, so on boot we hand them a fresh numeric id and rewrite
   every place that stored the old value: message rows, DMs, dox entries and
   votes, content posts, friend edges, blocks, badges, admin/ban/mute lists,
   audit rows and webhook owners. Nothing is deleted — only the id changes. */
const NUMERIC_UID_RE = /^\d{12}$/;

function numericUid(target, taken) {
  for (let i = 0; i < 200; i += 1) {
    const candidate = String(crypto.randomInt(0, 1000000000000)).padStart(12, '0');
    if (taken.has(candidate)) continue;
    if (Object.values(target.accounts).some((a) => a && a.uid === candidate)) continue;
    taken.add(candidate);
    return candidate;
  }
  return '';
}

function migrateUserIds(target) {
  const accounts = Object.values(target.accounts || {}).filter(Boolean);
  const taken = new Set(accounts.filter((a) => NUMERIC_UID_RE.test(a.uid || '')).map((a) => a.uid));
  const remap = new Map();

  for (const acc of accounts) {
    if (NUMERIC_UID_RE.test(acc.uid || '')) continue;
    const next = numericUid(target, taken);
    if (!next) continue;
    remap.set(acc.uid || '', next);
    acc.uid = next;
  }
  if (!remap.size) return 0;

  const m = (v) => (typeof v === 'string' && remap.has(v) ? remap.get(v) : v);
  const mList = (list) => (Array.isArray(list) ? list.map(m) : list);
  const mKeys = (obj) => {
    if (!obj || typeof obj !== 'object') return obj;
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[m(k)] = v;
    return out;
  };

  for (const entry of target.messages || []) if (entry) entry.uid = m(entry.uid);
  for (const entry of target.dms || []) {
    if (!entry) continue;
    entry.from = m(entry.from);
    entry.to = m(entry.to);
  }
  for (const entry of target.doxes || []) {
    if (!entry) continue;
    entry.uid = m(entry.uid);
    entry.likes = mList(entry.likes);
    entry.dislikes = mList(entry.dislikes);
  }
  for (const entry of target.content || []) if (entry) entry.uid = m(entry.uid);
  for (const hook of Object.values(target.webhooks || {})) if (hook) hook.uid = m(hook.uid);

  for (const acc of accounts) {
    if (acc.friends && typeof acc.friends === 'object') acc.friends = mKeys(acc.friends);
  }

  target.blocks = mKeys(target.blocks);
  for (const key of Object.keys(target.blocks || {})) {
    target.blocks[key] = mList(target.blocks[key]);
  }
  target.badges = mKeys(target.badges);
  target.banned = mKeys(target.banned);
  target.muted = mKeys(target.muted);
  target.admins = mList(target.admins || []);
  for (const row of target.audit || []) {
    if (!row) continue;
    if (row.byUid !== undefined) row.byUid = m(row.byUid);
    if (row.targetUid !== undefined) row.targetUid = m(row.targetUid);
  }

  return remap.size;
}

async function boot() {
  storage.setMergeHandler((remote) => {
    state = mergeStates(state, remote);
    if (migrateUserIds(state)) persist();
    return state;
  });
  await storage.ensureRepo();
  state = await storage.load();
  const renamed = migrateUserIds(state);
  if (renamed) {
    console.log(`migrated ${renamed} account id(s) to 12-digit numbers`);
    persist();
  }
  const result = sanitizeState(state);
  if (result && (result.removed > 0 || result.doxRemoved > 0)) {
    console.log(`purged ${result.removed} message(s) and ${result.doxRemoved} dox entr(ies)`);
    persist();
  }
  server.listen(PORT, () => {
    console.log(`crossroads listening on ${PORT}`);
    console.log(`durable storage: ${storage.enabled ? storage.repo : 'local disk only'}`);
    startKeepAlive();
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
