// Calorie tracker — zero-dependency Node server.
// Serves the static frontend from ./public and a small JSON API backed by a file.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ai = require('./ai');

const PORT = Number(process.env.PORT) || 4100;
const HOST = process.env.HOST || '127.0.0.1';
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const DEFAULT_GOALS = { calories: 2200, protein: 150, carbs: 250, fat: 70 };

// Who is calling: Cloudflare Access puts the signed-in email on every request it
// lets through. The server only listens on localhost, so only cloudflared can
// reach it and the header can be trusted. DEV_USER stands in when running locally.
const DEV_USER = process.env.DEV_USER || '';
// Data from before users existed belongs to OWNER_EMAIL if set, otherwise to
// the first person who signs in.
const OWNER_EMAIL = (process.env.OWNER_EMAIL || '').toLowerCase();

// ---------- storage ----------
// Shape: { entries: [{ user, ... }], users: { [email]: { goals, createdAt } }, legacyGoals? }
function load() {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') {
      console.error('Failed to read data file:', e.message);
      process.exit(1); // don't start (and later overwrite) on a corrupt file
    }
  }
  const db = { entries: raw.entries || [], users: raw.users || {} };
  if (!raw.users && raw.goals) db.legacyGoals = raw.goals; // single-user format
  if (raw.legacyGoals) db.legacyGoals = raw.legacyGoals;
  return db;
}

let db = load();

function save() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE); // atomic replace
}

function currentUser(req) {
  const email = String(req.headers['cf-access-authenticated-user-email'] || DEV_USER).trim().toLowerCase();
  if (!email) return null;
  if (!db.users[email]) {
    db.users[email] = { goals: { ...DEFAULT_GOALS }, createdAt: new Date().toISOString() };
    const isOwner = OWNER_EMAIL ? email === OWNER_EMAIL : Object.keys(db.users).length === 1;
    if (isOwner) {
      let n = 0;
      for (const e of db.entries) if (!e.user) { e.user = email; n++; }
      if (db.legacyGoals) db.users[email].goals = { ...DEFAULT_GOALS, ...db.legacyGoals };
      delete db.legacyGoals;
      console.log(`Assigned ${n} existing entries and goals to ${email}`);
    }
    console.log(`New user: ${email}`);
    save();
  }
  return email;
}

// ---------- helpers ----------
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 10) / 10 : 0;
};

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e5) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Invalid JSON')); }
    });
  });
}

function validateEntry(b) {
  const name = String(b.name || '').trim().slice(0, 100);
  if (!name) return { error: 'Name is required' };
  if (!isDate(b.date)) return { error: 'Invalid date' };
  // When it was eaten; defaults to now if the client doesn't say.
  const eatenAt = b.eatenAt ? new Date(b.eatenAt) : new Date();
  if (Number.isNaN(eatenAt.getTime())) return { error: 'Invalid time' };
  return {
    entry: {
      name, date: b.date, eatenAt: eatenAt.toISOString(),
      calories: num(b.calories), protein: num(b.protein), carbs: num(b.carbs), fat: num(b.fat),
    },
  };
}

// Distinct recently used foods, newest first — powers the "quick add" autocomplete.
function recentFoods(user, limit = 50) {
  const seen = new Map();
  for (let i = db.entries.length - 1; i >= 0 && seen.size < limit; i--) {
    const e = db.entries[i];
    if (e.user !== user) continue;
    const key = e.name.toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, { name: e.name, calories: e.calories, protein: e.protein, carbs: e.carbs, fat: e.fat });
    }
  }
  return [...seen.values()];
}

// ---------- API ----------
async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const user = currentUser(req);
  if (!user) return send(res, 401, { error: 'Not signed in' });
  const goals = db.users[user].goals;

  if (parts[1] === 'me' && req.method === 'GET') return send(res, 200, { email: user });

  if (parts[1] === 'entries' && parts.length === 2) {
    if (req.method === 'GET') {
      const date = url.searchParams.get('date');
      if (!isDate(date)) return send(res, 400, { error: 'Invalid date' });
      const eaten = (e) => e.eatenAt || e.createdAt; // older entries predate eatenAt
      const list = db.entries.filter((e) => e.user === user && e.date === date).sort((a, b) => eaten(a).localeCompare(eaten(b)));
      return send(res, 200, list);
    }
    if (req.method === 'POST') {
      const { entry, error } = validateEntry(await readBody(req));
      if (error) return send(res, 400, { error });
      entry.id = crypto.randomUUID();
      entry.user = user;
      entry.createdAt = new Date().toISOString();
      db.entries.push(entry);
      save();
      return send(res, 201, entry);
    }
  }

  if (parts[1] === 'entries' && parts.length === 3) {
    const idx = db.entries.findIndex((e) => e.id === parts[2] && e.user === user);
    if (idx === -1) return send(res, 404, { error: 'Not found' });
    if (req.method === 'PUT') {
      const { entry, error } = validateEntry(await readBody(req));
      if (error) return send(res, 400, { error });
      db.entries[idx] = { ...db.entries[idx], ...entry };
      save();
      return send(res, 200, db.entries[idx]);
    }
    if (req.method === 'DELETE') {
      db.entries.splice(idx, 1);
      save();
      return send(res, 204);
    }
  }

  if (parts[1] === 'goals' && parts.length === 2) {
    if (req.method === 'GET') return send(res, 200, goals);
    if (req.method === 'PUT') {
      const b = await readBody(req);
      for (const k of Object.keys(DEFAULT_GOALS)) if (k in b) goals[k] = num(b[k]);
      save();
      return send(res, 200, goals);
    }
  }

  if (parts[1] === 'foods' && req.method === 'GET') return send(res, 200, recentFoods(user));

  if (parts[1] === 'lookup' && req.method === 'POST') {
    const b = await readBody(req);
    try {
      return send(res, 200, await ai.lookup(b.query));
    } catch (e) {
      console.error('AI lookup failed:', e.message);
      return send(res, 502, { error: e.message });
    }
  }

  send(res, 404, { error: 'Not found' });
}

// ---------- static ----------
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};

// Asset URLs in index.html get a version stamp (latest mtime in public/) so a
// deploy always busts browser and Cloudflare caches.
function assetVersion() {
  let v = 0;
  for (const f of fs.readdirSync(PUBLIC_DIR)) v = Math.max(v, fs.statSync(path.join(PUBLIC_DIR, f)).mtimeMs);
  return Math.floor(v).toString(36);
}

function serveStatic(req, res, pathname) {
  const file = path.normalize(path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, { error: 'Forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { error: 'Not found' });
    if (file.endsWith('index.html')) {
      const v = assetVersion();
      data = data.toString().replace(/(href|src)="(style\.css|app\.js)"/g, `$1="$2?v=${v}"`);
    }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
      serveStatic(req, res, decodeURIComponent(url.pathname));
    } catch (e) {
      send(res, 400, { error: e.message });
    }
  })
  .listen(PORT, HOST, () => {
    console.log(`Calorie tracker listening on http://${HOST}:${PORT}`);
    console.log(`AI lookup: claude CLI ${ai.findClaude() || 'NOT FOUND (install it or set CLAUDE_BIN)'}`);
  });
