'use strict';

/**
 * Durable storage for Crossroads.
 *
 * Render's free web services get an ephemeral filesystem — anything written to
 * disk is lost on every deploy, restart or spin-down. To keep accounts, chat
 * history, doxes and profile pictures alive we mirror everything into a private
 * GitHub repository through the Contents API:
 *
 *   state.json      — the whole application state (small, text only)
 *   blobs/<sha256>  — avatars and chat images, content-addressed
 *
 * The local disk is still used as a write-through cache so the app stays fast
 * and keeps working (read-only) if GitHub is briefly unreachable.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = process.env.DATA_REPO || '';
const TOKEN = process.env.DATA_TOKEN || process.env.GITHUB_TOKEN || '';
const BRANCH = process.env.DATA_BRANCH || 'main';

const DIR = path.join(__dirname, 'data');
const BLOB_DIR = path.join(DIR, 'blobs');
const STATE_FILE = path.join(DIR, 'state.json');

const remoteEnabled = Boolean(REPO && TOKEN);

const log = (...args) => console.log('[storage]', ...args);

function apiUrl(filePath) {
  return `https://api.github.com/repos/${REPO}/contents/${filePath}`;
}

function headers(accept) {
  return {
    Authorization: `Bearer ${TOKEN}`,
    Accept: accept || 'application/vnd.github+json',
    'User-Agent': 'crossroads-app',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

async function ghGet(filePath, raw) {
  if (!remoteEnabled) return null;
  const url = `${apiUrl(filePath)}?ref=${encodeURIComponent(BRANCH)}`;
  const res = await fetch(url, { headers: headers(raw ? 'application/vnd.github.raw' : undefined) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GET ${filePath} -> ${res.status}`);
  if (raw) return Buffer.from(await res.arrayBuffer());
  return res.json();
}

async function ghPut(filePath, buffer, message, sha) {
  if (!remoteEnabled) return null;
  const body = { message, content: buffer.toString('base64'), branch: BRANCH };
  if (sha) body.sha = sha;
  const res = await fetch(apiUrl(filePath), {
    method: 'PUT',
    headers: { ...headers(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 409 || res.status === 422) {
    return { conflict: true, status: res.status, text: await res.text() };
  }
  if (!res.ok) throw new Error(`PUT ${filePath} -> ${res.status} ${await res.text()}`);
  return res.json();
}

/* ----------------------------------------------------------------- blobs -- */

const blobId = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 32);

const localBlob = (id) => path.join(BLOB_DIR, id);

function parseDataUrl(value) {
  /* MediaRecorder emits `data:video/webm;codecs=vp8;base64,...`, so both the
   * video MIME family and the optional parameter groups have to be accepted. */
  const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)((?:;[a-z0-9=.+-]+)*);base64,([a-z0-9+/=]+)$/i.exec(value || '');
  if (!match) return null;
  return { type: match[1].toLowerCase(), buffer: Buffer.from(match[3], 'base64') };
}

/**
 * Turn an inline data URL into a stored blob and return its reference.
 * Returns the original value untouched when it is not a data URL.
 */
async function ingest(value) {
  if (typeof value !== 'string' || !value.startsWith('data:')) return value || '';
  const parsed = parseDataUrl(value);
  if (!parsed) return '';
  const id = blobId(parsed.buffer);
  const target = localBlob(id);
  try {
    fs.mkdirSync(BLOB_DIR, { recursive: true });
    if (!fs.existsSync(target)) fs.writeFileSync(target, parsed.buffer);
  } catch (err) {
    log('local blob write failed:', err.message);
  }
  if (remoteEnabled) {
    try {
      const existing = await ghGet(`blobs/${id}`);
      if (!existing) {
        const result = await ghPut(`blobs/${id}`, parsed.buffer, `blob ${id}`);
        if (result && result.conflict) log('blob already present upstream:', id);
      }
    } catch (err) {
      log('blob upload failed:', err.message);
    }
  }
  return `blob:${id}`;
}

/** Resolve a stored reference into a URL the browser can load. */
function present(value) {
  if (typeof value !== 'string' || !value) return '';
  if (value.startsWith('blob:')) return `/blob/${value.slice(5)}`;
  return value;
}

async function readBlob(id) {
  if (!/^[a-f0-9]{16,64}$/.test(id)) return null;
  const target = localBlob(id);
  try {
    if (fs.existsSync(target)) return fs.readFileSync(target);
  } catch (_) {
    /* fall through to remote */
  }
  if (!remoteEnabled) return null;
  try {
    const buffer = await ghGet(`blobs/${id}`, true);
    if (!buffer) return null;
    try {
      fs.mkdirSync(BLOB_DIR, { recursive: true });
      fs.writeFileSync(target, buffer);
    } catch (_) {
      /* cache write is best effort */
    }
    return buffer;
  } catch (err) {
    log('blob fetch failed:', err.message);
    return null;
  }
}

/* ----------------------------------------------------------------- state -- */

let stateSha = null;
let lastPushed = '';
let mergeHandler = null;

/** Called when the remote copy moved underneath us (e.g. during a deploy
 *  overlap). The handler merges remote into the live state and returns the
 *  merged object so we can retry the push without losing anything. */
function setMergeHandler(fn) {
  mergeHandler = fn;
}
let pushChain = Promise.resolve();
let pushTimer = null;
let dirty = null;

function emptyState() {
  return {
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
    settings: {
      lockChat: false,
      lockContent: false,
      registration: true,
      maintenance: false,
      slowmode: 0,
      maxText: 50,
      announcement: '',
    },
  };
}

/* Copy every durable field through on load. This used to keep only messages,
 * doxes, accounts, sessions and webhooks, which meant a restart silently
 * dropped DMs, content posts, badges, admins, bans, mutes, blocks, the audit
 * trail and server settings the next time anything was saved. */
function normalise(raw) {
  const base = emptyState();
  if (!raw || typeof raw !== 'object') return base;
  const arr = (v) => (Array.isArray(v) ? v : []);
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  base.messages = arr(raw.messages);
  base.dms = arr(raw.dms);
  base.doxes = arr(raw.doxes);
  base.accounts = obj(raw.accounts);
  base.sessions = obj(raw.sessions);
  base.webhooks = obj(raw.webhooks);
  base.blocks = obj(raw.blocks);
  base.content = arr(raw.content);
  base.badges = obj(raw.badges);
  base.admins = arr(raw.admins).filter((v) => typeof v === 'string');
  base.banned = obj(raw.banned);
  base.muted = obj(raw.muted);
  base.audit = arr(raw.audit);
  base.settings = { ...base.settings, ...obj(raw.settings) };
  return base;
}

async function load() {
  let loaded = null;

  if (remoteEnabled) {
    try {
      const remote = await ghGet('state.json');
      if (remote && remote.content) {
        const text = Buffer.from(remote.content, 'base64').toString('utf8');
        loaded = JSON.parse(text);
        stateSha = remote.sha;
        log('restored state from GitHub:', REPO, `(${text.length} bytes)`);
      } else {
        log('no remote state yet at', REPO);
      }
    } catch (err) {
      log('remote load failed:', err.message);
    }
  }

  if (!loaded) {
    try {
      if (fs.existsSync(STATE_FILE)) {
        loaded = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        log('restored state from local disk');
      }
    } catch (err) {
      log('local load failed:', err.message);
    }
  }

  const result = normalise(loaded);
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(result));
  } catch (_) {
    /* cache write is best effort */
  }
  return result;
}

function writeLocal(payload) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, payload);
  } catch (err) {
    log('local save failed:', err.message);
  }
}

async function pushState(payload) {
  if (!remoteEnabled) return;
  if (payload === lastPushed) return;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const result = await ghPut('state.json', Buffer.from(payload, 'utf8'), 'state snapshot', stateSha || undefined);
      if (result && result.conflict) {
        const current = await ghGet('state.json');
        stateSha = current ? current.sha : null;
        if (current && current.content && mergeHandler) {
          try {
            const remote = JSON.parse(Buffer.from(current.content, 'base64').toString('utf8'));
            const merged = mergeHandler(remote);
            payload = JSON.stringify(merged);
            continue;
          } catch (err) {
            log('merge failed:', err.message);
          }
        }
        continue;
      }
      stateSha = result && result.content ? result.content.sha : stateSha;
      lastPushed = payload;
      return;
    } catch (err) {
      log('state push failed:', err.message);
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
}

/** Queue a save. Debounced so bursts of activity produce a single commit. */
function save(getState) {
  dirty = getState;
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    const source = dirty;
    dirty = null;
    if (!source) return;
    const payload = JSON.stringify(source());
    writeLocal(payload);
    pushChain = pushChain.then(() => pushState(payload)).catch(() => {});
  }, 2500);
}

async function flush(getState) {
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  if (!getState) return;
  const payload = JSON.stringify(getState());
  writeLocal(payload);
  await pushChain;
  await pushState(payload);
}

async function ensureRepo() {
  if (!remoteEnabled) return;
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}`, { headers: headers() });
    if (res.ok) return;
    if (res.status !== 404) {
      log('repo check failed:', res.status);
      return;
    }
    const name = REPO.split('/')[1];
    const create = await fetch('https://api.github.com/user/repos', {
      method: 'POST',
      headers: { ...headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, private: true, auto_init: true, description: 'Crossroads durable data store' }),
    });
    log('repo create:', create.status);
  } catch (err) {
    log('repo check failed:', err.message);
  }
}

module.exports = {
  enabled: remoteEnabled,
  setMergeHandler,
  repo: REPO,
  load,
  save,
  flush,
  ingest,
  present,
  readBlob,
  ensureRepo,
  parseDataUrl,
};
