'use strict';
/**
 * ZEPHYR.VIP – giveaway & leaderboard platform
 * Zero-dependency Node.js (>=22) server: HTTP + SQLite (node:sqlite) + Kick OAuth 2.1 (PKCE).
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { PERMISSIONS, staffPermissions } = require('./lib/admin-access');

// ---------- config ----------
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadEnv(path.join(__dirname, '.env'));

const E = process.env;
const PROD = E.NODE_ENV === 'production';
const PORT = Number(E.PORT || 3000);
const BASE_URL = (E.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const KICK_ID = E.KICK_CLIENT_ID || '';
const KICK_SECRET = E.KICK_CLIENT_SECRET || '';
const KICK_ON = Boolean(KICK_ID && KICK_SECRET);
const DEV_LOGIN = !KICK_ON && !PROD;
const TZ = E.SITE_TIMEZONE || 'Europe/Warsaw';
const BRAND = E.BRAND_NAME || 'ZEPHYR';
const KICK_CHANNEL = E.KICK_CHANNEL || 'zephyr';
const KICK_API = (E.KICK_API_BASE || 'https://api.kick.com').replace(/\/$/, '');
const KICK_ID_URL = (E.KICK_ID_BASE || 'https://id.kick.com').replace(/\/$/, '');
let ADMIN_TOKEN = E.ADMIN_TOKEN || '';
if (!ADMIN_TOKEN) {
  if (PROD) { console.error('ADMIN_TOKEN is required in production'); process.exit(1); }
  ADMIN_TOKEN = 'admin';
  console.warn('[dev] ADMIN_TOKEN not set – using "admin"');
}
const SECURE_COOKIE = BASE_URL.startsWith('https://');
const SESSION_TTL = 30 * 24 * 3600 * 1000;
const OAUTH_STATE_TTL = 10 * 60 * 1000;

// ---------- db ----------
fs.mkdirSync(path.join(__dirname, 'data'), { recursive: true });
const DB_FILE = E.DB_FILE || path.join(__dirname, 'data', 'zephyr.db');
const db = new DatabaseSync(DB_FILE);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, kick_id TEXT UNIQUE NOT NULL, username TEXT NOT NULL,
  avatar TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_users_username ON users(lower(username));
CREATE TABLE IF NOT EXISTS sessions(
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_states(
  state TEXT PRIMARY KEY, verifier TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS giveaways(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, prize TEXT NOT NULL, description TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',            -- open | drawn | cancelled
  ends_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
  seed_hash TEXT NOT NULL, server_seed TEXT NOT NULL, seed_revealed INTEGER NOT NULL DEFAULT 0,
  drawn_at INTEGER, month_key TEXT, winner_user_id INTEGER REFERENCES users(id),
  entries_json TEXT, entries_hash TEXT, draw_hmac TEXT, draw_index INTEGER, note TEXT);
CREATE TABLE IF NOT EXISTS entries(
  id INTEGER PRIMARY KEY, giveaway_id INTEGER NOT NULL REFERENCES giveaways(id),
  user_id INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL,
  UNIQUE(giveaway_id, user_id));
CREATE INDEX IF NOT EXISTS idx_winner_month ON giveaways(winner_user_id, month_key);
CREATE TABLE IF NOT EXISTS leaderboard(
  id INTEGER PRIMARY KEY, month_key TEXT NOT NULL, username TEXT NOT NULL,
  wagered REAL NOT NULL DEFAULT 0, prize TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS casinos(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, logo TEXT DEFAULT '', url TEXT NOT NULL,
  bonus TEXT DEFAULT '', code TEXT DEFAULT '', description TEXT DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, day TEXT NOT NULL, type TEXT NOT NULL,   -- view | click
  ref_id INTEGER, visitor TEXT NOT NULL, path TEXT, referrer TEXT);
CREATE INDEX IF NOT EXISTS idx_events_day ON events(day, type);
CREATE INDEX IF NOT EXISTS idx_events_ref ON events(type, ref_id);
`);
fs.mkdirSync(path.join(__dirname, 'data', 'uploads'), { recursive: true });
function addColumn(table, col, ddl) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
}
addColumn('oauth_states', 'kind', "TEXT NOT NULL DEFAULT 'login'");
addColumn('giveaways', 'require_follow', 'INTEGER NOT NULL DEFAULT 1');
addColumn('giveaways', 'min_points', 'INTEGER NOT NULL DEFAULT 0');
addColumn('giveaways', 'min_wager', 'REAL NOT NULL DEFAULT 0');
for (const [c, d] of [['kind', "TEXT NOT NULL DEFAULT 'standard'"], ['keyword', "TEXT NOT NULL DEFAULT ''"], ['weighted', 'INTEGER NOT NULL DEFAULT 0'], ['draw_version', 'INTEGER NOT NULL DEFAULT 1'],
  ['draw_ticket', 'INTEGER'], ['claim_status', "TEXT NOT NULL DEFAULT 'none'"], ['claim_deadline', 'INTEGER'], ['claim_details', "TEXT NOT NULL DEFAULT ''"],
  ['paid_note', "TEXT NOT NULL DEFAULT ''"], ['paid_at', 'INTEGER'], ['rerolls_json', "TEXT NOT NULL DEFAULT '[]'"], ['warned', 'INTEGER NOT NULL DEFAULT 0']]) addColumn('giveaways', c, d);
for (const [c, d] of [['ip_hash', 'TEXT'], ['excluded', 'INTEGER NOT NULL DEFAULT 0'], ['exclude_reason', "TEXT NOT NULL DEFAULT ''"], ['source', "TEXT NOT NULL DEFAULT 'web'"]]) addColumn('entries', c, d);
for (const [c, d] of [['license', "TEXT NOT NULL DEFAULT ''"], ['min_deposit', "TEXT NOT NULL DEFAULT ''"], ['wagering', "TEXT NOT NULL DEFAULT ''"], ['payout_speed', "TEXT NOT NULL DEFAULT ''"],
  ['kyc', "TEXT NOT NULL DEFAULT ''"], ['rating', 'REAL NOT NULL DEFAULT 0'], ['pros', "TEXT NOT NULL DEFAULT ''"], ['cons', "TEXT NOT NULL DEFAULT ''"], ['details', "TEXT NOT NULL DEFAULT ''"],
  ['blocked_countries', "TEXT NOT NULL DEFAULT ''"], ['sub_param', "TEXT NOT NULL DEFAULT ''"], ['postback_secret', "TEXT NOT NULL DEFAULT ''"]]) addColumn('casinos', c, d);
addColumn('users', 'promo_optout', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'ref_code', 'TEXT');

const q = (sql, ...p) => db.prepare(sql).all(...p);
const q1 = (sql, ...p) => db.prepare(sql).get(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);
const tx = (fn) => {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
};
const getSetting = (k, d) => q1('SELECT value FROM settings WHERE key=?', k)?.value ?? d;
const setSetting = (k, v) => run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, String(v));

// ---------- time / month helpers ----------
const monthFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit' });
const monthKey = (ms) => {
  const p = monthFmt.formatToParts(new Date(ms));
  return `${p.find((x) => x.type === 'year').value}-${p.find((x) => x.type === 'month').value}`;
};
function monthEndsAt(now = Date.now()) {
  const cur = monthKey(now);
  let lo = now, hi = now + 33 * 86400000;
  while (hi - lo > 1000) { const mid = Math.floor((lo + hi) / 2); monthKey(mid) === cur ? (lo = mid) : (hi = mid); }
  return hi;
}

// ---------- crypto helpers ----------
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hmac256 = (key, msg) => crypto.createHmac('sha256', key).update(msg).digest('hex');
const rnd = (n = 32) => crypto.randomBytes(n).toString('base64url');
const safeEq = (a, b) => {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
};

// ---------- business logic ----------
const wonThisMonth = (userId, mk) =>
  q1("SELECT id, title, drawn_at FROM giveaways WHERE winner_user_id=? AND month_key=? AND status='drawn'", userId, mk);

function createGiveaway({ title, prize, description = '', endsAt, requireFollow = true, minPoints = 0, minWager = 0, kind = 'standard', keyword = '', weighted = false }) {
  const seed = crypto.randomBytes(32).toString('hex');
  const r = run(
    'INSERT INTO giveaways(title,prize,description,ends_at,created_at,seed_hash,server_seed,require_follow,min_points,min_wager,kind,keyword,weighted) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
    title, prize, description, endsAt, Date.now(), sha256(seed), seed, requireFollow ? 1 : 0, Math.max(0, Math.trunc(minPoints) || 0), Math.max(0, Number(minWager) || 0),
    kind === 'keyword' ? 'keyword' : 'standard', kind === 'keyword' ? String(keyword).trim().toLowerCase().slice(0, 40) : '', weighted ? 1 : 0);
  return Number(r.lastInsertRowid);
}

/**
 * Provably-fair draw.
 *  1. Eligible = entrants who are not excluded/blocked and have NOT won another giveaway this month.
 *  2. Sort eligible by Kick user id (string order).
 *  v1: entries_hash = SHA256(ids.join(',')); index = BigInt(HMAC) mod N.
 *  v2 (weighted): entries_hash = SHA256('id:weight' list); ticket = BigInt(HMAC) mod sum(weights); winner = first entry whose cumulative weight > ticket.
 *  hmac = HMAC_SHA256(key=serverSeed, msg=`${giveawayId}:${entries_hash}`). SHA256(serverSeed) was published at creation.
 */
const claimDays = () => Math.max(1, Math.min(60, Number(getSetting('claim_days', '7')) || 7));
function drawGiveaway(id) {
  const out = tx(() => {
    const g = q1('SELECT * FROM giveaways WHERE id=?', id);
    if (!g) throw httpErr(404, 'Giveaway not found');
    if (g.status !== 'open') throw httpErr(409, 'Giveaway already closed');
    const now = Date.now();
    const mk = monthKey(now);
    const rows = q('SELECT u.id uid, u.kick_id, u.username, e.excluded FROM entries e JOIN users u ON u.id=e.user_id WHERE e.giveaway_id=?', id);
    const weighted = Boolean(g.weighted);
    const eligible = rows.filter((r) => !r.excluded && !wonThisMonth(r.uid, mk) && !(hooks.isBlocked && hooks.isBlocked(r)))
      .map((r) => ({ ...r, w: weighted && hooks.weightFor ? Math.max(1, Math.min(100, Math.trunc(hooks.weightFor(r)) || 1)) : 1 }))
      .sort((a, b) => (a.kick_id < b.kick_id ? -1 : a.kick_id > b.kick_id ? 1 : 0));
    if (!eligible.length) {
      run("UPDATE giveaways SET status='cancelled', drawn_at=?, month_key=?, seed_revealed=1, note=? WHERE id=?", now, mk, 'No eligible entries', id);
      return { status: 'cancelled' };
    }
    let entriesHash, h, idx, ticket = null;
    if (weighted) {
      entriesHash = sha256(eligible.map((r) => `${r.kick_id}:${r.w}`).join(','));
      h = hmac256(g.server_seed, `${id}:${entriesHash}`);
      const total = eligible.reduce((s0, r) => s0 + r.w, 0);
      ticket = Number(BigInt('0x' + h) % BigInt(total));
      let acc = 0; idx = eligible.findIndex((r) => (acc += r.w) > ticket);
    } else {
      entriesHash = sha256(eligible.map((r) => r.kick_id).join(','));
      h = hmac256(g.server_seed, `${id}:${entriesHash}`);
      idx = Number(BigInt('0x' + h) % BigInt(eligible.length));
    }
    const w = eligible[idx];
    run(`UPDATE giveaways SET status='drawn', drawn_at=?, month_key=?, winner_user_id=?, entries_json=?, entries_hash=?, draw_hmac=?, draw_index=?, draw_ticket=?, draw_version=?,
         claim_status='pending', claim_deadline=?, seed_revealed=1 WHERE id=?`,
    now, mk, w.uid, JSON.stringify(eligible.map((r) => ({ k: r.kick_id, u: r.username, w: r.w }))), entriesHash, h, idx, ticket, weighted ? 2 : 1, now + claimDays() * 86400000, id);
    hooks.notifyWin(id, w.uid, g.title);
    return { status: 'drawn', winner: w.username };
  });
  setImmediate(() => hooks.emit('draw', id, out));
  return out;
}

function httpErr(status, message, code) { return Object.assign(new Error(message), { status, code }); }

const hooks = { listeners: {} };
hooks.on = (name, fn) => { (hooks.listeners[name] ||= []).push(fn); };
hooks.emit = (name, ...args) => { for (const fn of hooks.listeners[name] || []) { try { const r = fn(...args); if (r && typeof r.catch === 'function') r.catch((e) => console.error(`[${name}]`, e.message)); } catch (e) { console.error(`[${name}]`, e.message); } } };

// ---------- http helpers ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json' };
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-src https://player.kick.com; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://id.kick.com",
  ...(SECURE_COOKIE ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
};
function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SEC_HEADERS, ...headers });
  res.end(body);
}
const sendJson = (res, status, obj, headers = {}) =>
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });

function readJson(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(httpErr(413, 'Payload too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(httpErr(400, 'Invalid JSON')); } });
    req.on('error', reject);
  });
}
function readRaw(req, limit = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(httpErr(413, 'Payload too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function parseCookies(req) {
  const out = Object.create(null);
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* skip malformed cookies */ }
  }
  return out;
}
const cookie = (name, val, maxAgeSec) =>
  `${name}=${encodeURIComponent(val)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${SECURE_COOKIE ? '; Secure' : ''}`;

function currentUser(req) {
  const sid = parseCookies(req).sid; if (!sid) return null;
  const user = q1(`SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?`, sha256(sid), Date.now());
  return user && !hooks.isAccountSuspended(user.id) ? user : null;
}
function requireUser(req) { const u = currentUser(req); if (!u) throw httpErr(401, 'Please sign in with Kick', 'AUTH_REQUIRED'); return u; }
function clientIp(req) { return (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim(); }
/** level 'owner' (default, safe) or 'mod'. The env ADMIN_TOKEN is always an owner (break-glass). */
function requireAdmin(req, level = 'owner') {
  const t = req.headers['x-admin-token'] || '';
  if (t && safeEq(t, ADMIN_TOKEN)) { req.admin = { name: 'owner (token)', role: 'owner', via: 'token', permissions: PERMISSIONS }; return req.admin; }
  const a = hooks.adminSession ? hooks.adminSession(req) : null;
  if (!a) throw httpErr(401, 'Unauthorized');
  req.admin = a;
  if (a.role !== 'owner' && (level === 'owner' || !staffPermissions(req.routePath, req.method).every((p) => a.permissions.includes(p)))) {
    throw httpErr(403, 'You do not have permission for this action', 'FORBIDDEN');
  }
  return a;
}
function csrfCheck(req) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
  const origin = req.headers.origin;
  if (!origin || origin !== new URL(BASE_URL).origin) {
    // allow same-host in dev (e.g. 127.0.0.1 vs localhost)
    let localDev = false;
    if (origin && !PROD) {
      try {
        const u = new URL(origin);
        localDev = u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && u.port === String(PORT);
      } catch { /* reject malformed origins below */ }
    }
    if (!localDev) throw httpErr(403, 'Bad origin');
  }
}
const buckets = new Map();
function rateLimit(req, key, max, windowMs) {
  const ip = clientIp(req);
  const k = `${key}:${ip}`, now = Date.now();
  const b = buckets.get(k) || { n: 0, t: now + windowMs };
  if (now > b.t) { b.n = 0; b.t = now + windowMs; }
  if (++b.n > max) throw httpErr(429, 'Too many requests, please try again later');
  buckets.set(k, b);
}
setInterval(() => { const n = Date.now(); for (const [k, b] of buckets) if (n > b.t) buckets.delete(k); }, 60000).unref();

function newSession(userId) {
  const sid = rnd(32);
  run('INSERT INTO sessions(id,user_id,expires_at) VALUES(?,?,?)', sha256(sid), userId, Date.now() + SESSION_TTL);
  return sid;
}
function upsertUser(kickId, username, avatar) {
  run(`INSERT INTO users(kick_id,username,avatar,created_at) VALUES(?,?,?,?)
       ON CONFLICT(kick_id) DO UPDATE SET username=excluded.username, avatar=COALESCE(excluded.avatar, users.avatar)`,
    String(kickId), username, avatar || null, Date.now());
  return q1('SELECT * FROM users WHERE kick_id=?', String(kickId));
}

// ---------- serializers ----------
const pubUser = (u) => u && ({ username: u.username, avatar: u.avatar });
function serializeGiveaway(g, me, mk) {
  const entries = q1('SELECT COUNT(*) c FROM entries WHERE giveaway_id=?', g.id).c;
  const winner = g.winner_user_id ? q1('SELECT username, avatar FROM users WHERE id=?', g.winner_user_id) : null;
  return {
    id: g.id, title: g.title, prize: g.prize, description: g.description, status: g.status,
    endsAt: g.ends_at, drawnAt: g.drawn_at, entries, seedHash: g.seed_hash,
    winner: pubUser(winner),
    joined: me ? Boolean(q1('SELECT 1 x FROM entries WHERE giveaway_id=? AND user_id=?', g.id, me.id)) : false,
    kind: g.kind, keyword: g.kind === 'keyword' ? g.keyword : '', weighted: Boolean(g.weighted),
    requirements: { follow: Boolean(g.require_follow), minPoints: g.min_points, minWager: g.min_wager },
    checks: me && g.status === 'open' && hooks.entryStatus ? hooks.entryStatus(me, g) : undefined,
  };
}

// ---------- routes ----------
const routes = [];
const route = (method, re, fn) => routes.push({ method, re, fn });

route('GET', /^\/api\/state$/, (req, res) => {
  const me = currentUser(req); const mk = monthKey(Date.now());
  const win = me ? wonThisMonth(me.id, mk) : null;
  const ex = hooks.stateExtras ? hooks.stateExtras(me) : {};
  sendJson(res, 200, {
    brand: BRAND, kickChannel: KICK_CHANNEL, kickLogin: KICK_ON, devLogin: DEV_LOGIN, timezone: TZ, month: mk, channel: ex.channel,
    me: me ? { ...pubUser(me), wonThisMonth: win ? { giveaway: win.title, at: win.drawn_at } : null, ...(ex.me || {}) } : null,
    stats: {
      members: q1('SELECT COUNT(*) c FROM users').c,
      drawn: q1("SELECT COUNT(*) c FROM giveaways WHERE status='drawn'").c,
      entries: q1('SELECT COUNT(*) c FROM entries').c,
    },
  });
});

route('GET', /^\/api\/giveaways$/, (req, res) => {
  const me = currentUser(req); const mk = monthKey(Date.now());
  const open = q("SELECT * FROM giveaways WHERE status='open' ORDER BY ends_at ASC");
  const past = q("SELECT * FROM giveaways WHERE status='drawn' ORDER BY drawn_at DESC LIMIT 12");
  sendJson(res, 200, {
    now: Date.now(),
    eligible: me ? !wonThisMonth(me.id, mk) : null,
    open: open.map((g) => serializeGiveaway(g, me, mk)),
    past: past.map((g) => serializeGiveaway(g, me, mk)),
  });
});

route('POST', /^\/api\/giveaways\/(\d+)\/join$/, (req, res, m) => {
  rateLimit(req, 'join', 30, 60000);
  const me = requireUser(req); const id = Number(m[1]);
  const mk = monthKey(Date.now());
  const result = tx(() => {
    const g = q1('SELECT * FROM giveaways WHERE id=?', id);
    if (!g) throw httpErr(404, 'Giveaway not found');
    if (g.status !== 'open' || g.ends_at <= Date.now()) throw httpErr(409, 'Entries are closed', 'CLOSED');
    const won = wonThisMonth(me.id, mk);
    if (won) throw httpErr(403, `You already won this month (${won.title}). You can enter again next month.`, 'ALREADY_WON_THIS_MONTH');
    if (q1('SELECT 1 x FROM entries WHERE giveaway_id=? AND user_id=?', id, me.id)) throw httpErr(409, 'You have already entered', 'ALREADY_JOINED');
    if (g.kind === 'keyword') throw httpErr(409, `This is a chat giveaway. Type "${g.keyword}" in the stream chat to enter.`, 'CHAT_ONLY');
    if (hooks.isBlocked && hooks.isBlocked(me)) throw httpErr(403, 'You are not eligible for giveaways on this channel.', 'BLOCKED');
    if (hooks.entryCheck) hooks.entryCheck(me, g);
    run('INSERT INTO entries(giveaway_id,user_id,created_at,ip_hash,source) VALUES(?,?,?,?,?)', id, me.id, Date.now(), sha256(`${clientIp(req)}|${g.seed_hash}`).slice(0, 16), 'web');
    return q1('SELECT COUNT(*) c FROM entries WHERE giveaway_id=?', id).c;
  });
  setImmediate(() => hooks.emit('join', me, id));
  sendJson(res, 200, { ok: true, entries: result });
});

route('GET', /^\/api\/eligibility$/, (req, res, m, url) => {
  rateLimit(req, 'elig', 40, 60000);
  const name = (url.searchParams.get('username') || '').trim().slice(0, 64);
  if (!name) throw httpErr(400, 'Enter a Kick username');
  const mk = monthKey(Date.now());
  const u = q1('SELECT * FROM users WHERE lower(username)=lower(?)', name);
  const won = u ? wonThisMonth(u.id, mk) : null;
  sendJson(res, 200, {
    username: u ? u.username : name, month: mk, known: Boolean(u), eligible: !won,
    win: won ? { giveaway: won.title, at: won.drawn_at } : null,
    nextEligibleAt: won ? monthEndsAt() : null,
  });
});

route('GET', /^\/api\/winners$/, (req, res) => {
  const rows = q(`SELECT g.id, g.title, g.prize, g.drawn_at, u.username, u.avatar FROM giveaways g
                  JOIN users u ON u.id=g.winner_user_id WHERE g.status='drawn' ORDER BY g.drawn_at DESC LIMIT 30`);
  sendJson(res, 200, { winners: rows.map((r) => ({ id: r.id, title: r.title, prize: r.prize, drawnAt: r.drawn_at, username: r.username, avatar: r.avatar })) });
});

route('GET', /^\/api\/giveaways\/(\d+)\/proof$/, (req, res, m) => {
  const g = q1('SELECT * FROM giveaways WHERE id=?', Number(m[1]));
  if (!g) throw httpErr(404, 'Giveaway not found');
  const base = { id: g.id, title: g.title, prize: g.prize, status: g.status, seedHash: g.seed_hash, endsAt: g.ends_at };
  if (g.status === 'open') return sendJson(res, 200, base);
  const winner = g.winner_user_id ? q1('SELECT username, kick_id FROM users WHERE id=?', g.winner_user_id) : null;
  sendJson(res, 200, {
    ...base, drawnAt: g.drawn_at, month: g.month_key, note: g.note, serverSeed: g.server_seed,
    entries: g.entries_json ? JSON.parse(g.entries_json) : [], entriesHash: g.entries_hash,
    hmac: g.draw_hmac, index: g.draw_index, version: g.draw_version || 1, ticket: g.draw_ticket, rerolls: JSON.parse(g.rerolls_json || '[]'),
    winner: winner && { username: winner.username, kickId: winner.kick_id },
    drawWinner: g.entries_json && g.draw_index != null ? (() => { const e = JSON.parse(g.entries_json)[g.draw_index]; return e && { username: e.u, kickId: e.k }; })() : null,
  });
});

// ----- auth -----
const kickStateCookie = (kind) => kind === 'channel' ? 'kick_channel_state' : 'kick_login_state';
function beginKickOAuth(kind, scope) {
  const state = rnd(24), verifier = rnd(48), now = Date.now();
  run('DELETE FROM oauth_states WHERE created_at<=?', now - OAUTH_STATE_TTL);
  run('INSERT INTO oauth_states(state,verifier,created_at,kind) VALUES(?,?,?,?)', state, verifier, now, kind);
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const url = new URL(`${KICK_ID_URL}/oauth/authorize`);
  url.search = new URLSearchParams({
    client_id: KICK_ID, response_type: 'code', redirect_uri: `${BASE_URL}/auth/kick/callback`,
    scope, code_challenge: challenge, code_challenge_method: 'S256', state,
  }).toString();
  return { url: url.toString(), stateCookie: cookie(kickStateCookie(kind), state, OAUTH_STATE_TTL / 1000) };
}

route('GET', /^\/auth\/kick\/login$/, (req, res) => {
  if (!KICK_ON) throw httpErr(503, 'Kick OAuth is not configured');
  rateLimit(req, 'login', 30, 60000);
  const { url, stateCookie } = beginKickOAuth('login', 'user:read');
  send(res, 302, '', { Location: url, 'Set-Cookie': stateCookie, 'Cache-Control': 'no-store' });
});

route('GET', /^\/auth\/kick\/callback$/, async (req, res, m, url) => {
  if (!KICK_ON) throw httpErr(503, 'Kick OAuth is not configured');
  const code = url.searchParams.get('code'), state = url.searchParams.get('state');
  const kind = state && q1('SELECT kind FROM oauth_states WHERE state=?', state)?.kind;
  const cookieName = kickStateCookie(kind);
  if (!state || !kind || !safeEq(parseCookies(req)[cookieName] || '', state)) {
    return send(res, 302, '', { Location: '/?login=error', 'Cache-Control': 'no-store' });
  }
  const st = q1('DELETE FROM oauth_states WHERE state=? AND created_at>? RETURNING verifier,kind', state, Date.now() - OAUTH_STATE_TTL);
  const cleared = cookie(cookieName, '', 0);
  res.setHeader('Set-Cookie', cleared);
  res.setHeader('Cache-Control', 'no-store');
  if (!code || !st) return send(res, 302, '', { Location: kind === 'channel' ? '/admin?channel=error' : '/?login=error' });
  if (st.kind === 'channel' && hooks.channelCallback) return hooks.channelCallback(res, code, st.verifier);
  try {
    const tokenResponse = await fetch(`${KICK_ID_URL}/oauth/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({
        grant_type: 'authorization_code', client_id: KICK_ID, client_secret: KICK_SECRET,
        redirect_uri: `${BASE_URL}/auth/kick/callback`, code_verifier: st.verifier, code,
      }),
    });
    if (!tokenResponse.ok) throw new Error(`token request failed (${tokenResponse.status})`);
    const tok = await tokenResponse.json();
    if (!tok.access_token) throw new Error('no token');
    const userResponse = await fetch(`${KICK_API}/public/v1/users`, {
      headers: { Authorization: `Bearer ${tok.access_token}` }, signal: AbortSignal.timeout(10000),
    });
    if (!userResponse.ok) throw new Error(`user request failed (${userResponse.status})`);
    const info = await userResponse.json();
    const k = info?.data?.[0];
    if (!k?.user_id || !k?.name) throw new Error('no user');
    const avatar = typeof k.profile_picture === 'string' && k.profile_picture.startsWith('https://') ? k.profile_picture : null;
    const isNew = !q1('SELECT 1 x FROM users WHERE kick_id=?', String(k.user_id));
    const user = upsertUser(k.user_id, k.name, avatar);
    if (hooks.isAccountSuspended(user.id)) return send(res, 302, '', { Location: '/?login=suspended' });
    const sid = newSession(user.id);
    const extra = hooks.afterLogin ? hooks.afterLogin(req, user, isNew) : [];
    send(res, 302, '', { Location: '/?login=ok', 'Set-Cookie': [cleared, cookie('sid', sid, SESSION_TTL / 1000), ...extra] });
  } catch (e) {
    console.error('[kick oauth]', e.message);
    send(res, 302, '', { Location: '/?login=error' });
  }
});

route('POST', /^\/auth\/dev-login$/, async (req, res) => {
  if (!DEV_LOGIN) throw httpErr(404, 'Not found');
  const { username } = await readJson(req);
  if (!/^[A-Za-z0-9_]{2,25}$/.test(username || '')) throw httpErr(400, 'Invalid username');
  const existing = q1('SELECT * FROM users WHERE lower(username)=lower(?)', username);
  const user = existing || upsertUser('dev-' + username.toLowerCase(), username, null);
  if (hooks.isAccountSuspended(user.id)) throw httpErr(403, 'This account is suspended', 'ACCOUNT_SUSPENDED');
  const extra = hooks.afterLogin ? hooks.afterLogin(req, user, !existing) : [];
  sendJson(res, 200, { ok: true }, { 'Set-Cookie': [cookie('sid', newSession(user.id), SESSION_TTL / 1000), ...extra] });
});

route('POST', /^\/auth\/logout$/, (req, res) => {
  const sid = parseCookies(req).sid;
  if (sid) run('DELETE FROM sessions WHERE id=?', sha256(sid));
  sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie('sid', '', 0) });
});

// ----- admin -----
route('GET', /^\/api\/admin\/giveaways$/, (req, res) => {
  requireAdmin(req, 'mod');
  const rows = q('SELECT * FROM giveaways ORDER BY id DESC LIMIT 100');
  sendJson(res, 200, { giveaways: rows.map((g) => ({ ...serializeGiveaway(g, null), serverSeed: g.status === 'open' ? undefined : g.server_seed, note: g.note })) });
});
route('POST', /^\/api\/admin\/giveaways$/, async (req, res) => {
  requireAdmin(req, 'mod');
  const b = await readJson(req);
  const title = String(b.title || '').trim().slice(0, 120), prize = String(b.prize || '').trim().slice(0, 120);
  const description = String(b.description || '').trim().slice(0, 500);
  const endsAt = Number(b.endsAt);
  if (!title || !prize) throw httpErr(400, 'Title and prize are required');
  if (!Number.isFinite(endsAt) || endsAt <= Date.now() + 10000) throw httpErr(400, 'End date must be in the future');
  if (b.kind === 'keyword' && !/^[\p{L}\p{N}!_\-]{2,40}$/u.test(String(b.keyword || '').trim())) throw httpErr(400, 'Enter a keyword of 2-40 letters or numbers');
  const newId = tx(() => {
    const id = createGiveaway({ title, prize, description, endsAt, requireFollow: b.requireFollow !== false, minPoints: Number(b.minPoints) || 0, minWager: Number(b.minWager) || 0, kind: b.kind === 'keyword' ? 'keyword' : 'standard', keyword: String(b.keyword || ''), weighted: Boolean(b.weighted) });
    hooks.notifyGiveaway(id, title);
    return id;
  });
  setImmediate(() => hooks.emit('giveaway:new', newId));
  sendJson(res, 201, { id: newId });
});
route('POST', /^\/api\/admin\/giveaways\/(\d+)\/draw$/, (req, res, m) => {
  requireAdmin(req, 'mod'); sendJson(res, 200, drawGiveaway(Number(m[1])));
});
route('POST', /^\/api\/admin\/giveaways\/(\d+)\/cancel$/, (req, res, m) => {
  requireAdmin(req, 'mod');
  const r = run("UPDATE giveaways SET status='cancelled', seed_revealed=1, drawn_at=?, note='Cancelled by admin' WHERE id=? AND status='open'", Date.now(), Number(m[1]));
  if (!r.changes) throw httpErr(409, 'Cannot cancel this giveaway');
  sendJson(res, 200, { ok: true });
});

// ---------- partners (casinos) + analytics ----------
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const dayKey = (ms) => dayFmt.format(new Date(ms));
const BOT_RE = /bot|crawl|spider|slurp|headless|preview|curl|wget|python-requests|monitor|facebookexternalhit/i;
const TRACK_PATHS = new Set(['/', '/leaderboard', '/giveaways', '/partners', '/winners', '/fair-play', '/faq', '/profile', '/hunts', '/shop', '/community', '/schedule', '/responsible-gambling', '/casino', '/verify', '/terms', '/privacy']);

// Privacy-friendly visitor id: salted daily hash of IP+UA. Raw IP is never stored.
function visitorId(req) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();
  return sha256(`${ADMIN_TOKEN}|${dayKey(Date.now())}|${ip}|${req.headers['user-agent'] || ''}`).slice(0, 16);
}
const isBot = (req) => !req.headers['user-agent'] || BOT_RE.test(req.headers['user-agent']);
function logEvent(req, type, refId, pagePath, referrer, campaignId = null) {
  const now = Date.now();
  return Number(run('INSERT INTO events(ts,day,type,ref_id,visitor,path,referrer,campaign_id) VALUES(?,?,?,?,?,?,?,?)',
    now, dayKey(now), type, refId ?? null, visitorId(req), pagePath ?? null, referrer ?? null, campaignId).lastInsertRowid);
}

// ---------- geo + responsible-gambling gating for casino promotions ----------
function countryOf(req) {
  for (const h of ['cf-ipcountry', 'x-vercel-ip-country', 'cloudfront-viewer-country', 'x-country-code', 'x-geo-country']) {
    const v = String(req.headers[h] || '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(v) && v !== 'XX' && v !== 'T1') return v;
  }
  return '';
}
const csvCodes = (v) => String(v || '').toUpperCase().split(/[\s,;]+/).filter((x) => /^[A-Z]{2}$/.test(x));
/** Returns 'optout' | 'region' | null. Country comes from a CDN/proxy header (e.g. Cloudflare CF-IPCountry). */
function promoBlock(req, user, casino) {
  if (user && user.promo_optout) return 'optout';
  const cc = countryOf(req);
  if (cc && csvCodes(getSetting('restricted_countries', '')).includes(cc)) return 'region';
  if (casino && cc && csvCodes(casino.blocked_countries).includes(cc)) return 'region';
  return null;
}

function cleanCasino(b) {
  const name = String(b.name || '').trim().slice(0, 60);
  const url = String(b.url || '').trim().slice(0, 2000);
  let logo = String(b.logo || '').trim().slice(0, 500);
  const termsUrl = String(b.termsUrl ?? b.terms_url ?? '').trim().slice(0, 2000);
  if (!name) throw httpErr(400, 'Name is required');
  try { const u = new URL(url); if (!['http:', 'https:'].includes(u.protocol)) throw 0; } catch { throw httpErr(400, 'Referral link must be a valid http(s) URL'); }
  if (logo && !/^\/uploads\/[a-f0-9]{16,}\.(png|jpg|webp)$/.test(logo)) {
    try { if (new URL(logo).protocol !== 'https:') throw 0; } catch { throw httpErr(400, 'Logo: upload a file or provide an https URL'); }
  }
  if (termsUrl) {
    try { const u = new URL(termsUrl); if (u.protocol !== 'https:' || u.username || u.password) throw 0; }
    catch { throw httpErr(400, 'Operator terms must use an HTTPS URL'); }
  }
  return {
    name, url, logo, termsUrl, keepTermsUrl: b.termsUrl === undefined && b.terms_url === undefined,
    bonus: String(b.bonus || '').trim().slice(0, 120), code: String(b.code || '').trim().slice(0, 40),
    description: String(b.description || '').trim().slice(0, 300), sort: Math.trunc(Number(b.sort)) || 0, active: b.active === false || b.active === 0 ? 0 : 1,
    license: String(b.license || '').trim().slice(0, 120), min_deposit: String(b.minDeposit ?? b.min_deposit ?? '').trim().slice(0, 60), wagering: String(b.wagering || '').trim().slice(0, 120),
    payout_speed: String(b.payoutSpeed ?? b.payout_speed ?? '').trim().slice(0, 80), kyc: String(b.kyc || '').trim().slice(0, 120),
    rating: Math.min(5, Math.max(0, Math.round((Number(b.rating) || 0) * 10) / 10)), pros: String(b.pros || '').trim().slice(0, 1000), cons: String(b.cons || '').trim().slice(0, 1000),
    details: String(b.details || '').trim().slice(0, 6000), blocked_countries: csvCodes(b.blockedCountries ?? b.blocked_countries).join(','),
    sub_param: /^[A-Za-z0-9_\-]{0,30}$/.test(String(b.subParam ?? b.sub_param ?? '').trim()) ? String(b.subParam ?? b.sub_param ?? '').trim() : '',
  };
}

route('POST', /^\/api\/track$/, async (req, res) => {
  rateLimit(req, 'track', 120, 60000);
  const b = await readJson(req, 4096);
  const p = String(b.path || '').replace(/^\/verify\/\d+$/, '/verify').replace(/^\/casino\/\d+$/, '/casino').replace(/(.)\/$/, '$1');
  if (!isBot(req) && TRACK_PATHS.has(p)) {
    let ref = '';
    try { const h = new URL(String(b.referrer || '')).host; if (h && h !== new URL(BASE_URL).host) ref = h.slice(0, 80); } catch { /* none */ }
    logEvent(req, 'view', null, p, ref);
  }
  sendJson(res, 200, { ok: true });
});

route('GET', /^\/api\/casinos$/, (req, res) => {
  const me = currentUser(req);
  const global = promoBlock(req, me, null);
  const offers = global ? null : hooks.partnerOffers();
  const rows = global ? [] : q('SELECT id,name,logo,bonus,code,description,rating,license,min_deposit,payout_speed,blocked_countries FROM casinos WHERE active=1 ORDER BY sort ASC, id ASC')
    .filter((c) => !promoBlock(req, me, c)).map(({ blocked_countries, ...c }) => ({
      ...c, campaigns: (offers.get(c.id) || []).map(({ id, title, code, endsAt }) => ({ id, title, code, endsAt })),
    }));
  sendJson(res, 200, { casinos: rows, blocked: global, country: countryOf(req) });
});
route('GET', /^\/api\/casinos\/(\d+)$/, (req, res, m) => {
  const c = q1('SELECT id,name,logo,bonus,code,description,rating,license,min_deposit,wagering,payout_speed,kyc,pros,cons,details,blocked_countries,profile_updated_at,terms_url FROM casinos WHERE id=? AND active=1', Number(m[1]));
  if (!c) throw httpErr(404, 'Casino not found');
  const blocked = promoBlock(req, currentUser(req), c);
  if (blocked) return sendJson(res, 200, { blocked });
  const { blocked_countries, ...pub } = c;
  sendJson(res, 200, { casino: {
    ...pub, pros: pub.pros.split('\n').filter(Boolean), cons: pub.cons.split('\n').filter(Boolean),
    restrictedCountries: csvCodes(blocked_countries), campaigns: hooks.partnerOffers().get(c.id) || [],
  } });
});
function handleGo(req, res, id, campaign = null) {
  const c = q1('SELECT url, blocked_countries, sub_param FROM casinos WHERE id=? AND active=1', id);
  if (!c) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
  if (promoBlock(req, currentUser(req), c)) return send(res, 302, '', { Location: '/partners?blocked=1', 'Cache-Control': 'no-store' });
  const clickId = isBot(req) ? null : logEvent(req, 'click', id, null, null, campaign?.id ?? null);
  let dest = campaign?.target || c.url;
  if (c.sub_param && clickId) { try { const u = new URL(dest); u.searchParams.set(c.sub_param, String(clickId)); dest = u.toString(); } catch { /* keep plain url */ } }
  send(res, 302, '', { Location: dest, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
}

// ----- admin: casinos -----
route('GET', /^\/api\/admin\/casinos$/, (req, res) => {
  requireAdmin(req);
  const since = dayKey(Date.now() - 29 * 86400000);
  const rows = q(`SELECT c.*,
      (SELECT COUNT(*) FROM events e WHERE e.type='click' AND e.ref_id=c.id) clicks_total,
      (SELECT COUNT(*) FROM events e WHERE e.type='click' AND e.ref_id=c.id AND e.day>=?) clicks_30d
    FROM casinos c ORDER BY sort ASC, id ASC`, since);
  sendJson(res, 200, { casinos: rows.map(({ sync_headers_enc, ...r }) => ({ ...r, sync_headers_set: Boolean(sync_headers_enc) })) });
});
route('POST', /^\/api\/admin\/casinos$/, async (req, res) => {
  requireAdmin(req);
  const c = cleanCasino(await readJson(req));
  const now = Date.now();
  const r = run(`INSERT INTO casinos(name,logo,url,bonus,code,description,sort,active,created_at,license,min_deposit,wagering,payout_speed,kyc,rating,pros,cons,details,blocked_countries,sub_param,postback_secret,terms_url,profile_updated_at)
                 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  c.name, c.logo, c.url, c.bonus, c.code, c.description, c.sort, c.active, now, c.license, c.min_deposit, c.wagering, c.payout_speed, c.kyc, c.rating, c.pros, c.cons, c.details, c.blocked_countries, c.sub_param, rnd(18), c.termsUrl, now);
  sendJson(res, 201, { id: Number(r.lastInsertRowid) });
});
route('PUT', /^\/api\/admin\/casinos\/(\d+)$/, async (req, res, m) => {
  requireAdmin(req);
  const c = cleanCasino(await readJson(req));
  const r = run(`UPDATE casinos SET name=?,logo=?,url=?,bonus=?,code=?,description=?,sort=?,active=?,license=?,min_deposit=?,wagering=?,payout_speed=?,kyc=?,rating=?,pros=?,cons=?,details=?,blocked_countries=?,sub_param=?,terms_url=COALESCE(?,terms_url),profile_updated_at=? WHERE id=?`,
    c.name, c.logo, c.url, c.bonus, c.code, c.description, c.sort, c.active, c.license, c.min_deposit, c.wagering, c.payout_speed, c.kyc, c.rating, c.pros, c.cons, c.details, c.blocked_countries, c.sub_param, c.keepTermsUrl ? null : c.termsUrl, Date.now(), Number(m[1]));
  if (!r.changes) throw httpErr(404, 'Not found');
  sendJson(res, 200, { ok: true });
});
route('DELETE', /^\/api\/admin\/casinos\/(\d+)$/, (req, res, m) => {
  requireAdmin(req);
  const id = Number(m[1]);
  tx(() => { run("DELETE FROM events WHERE type='click' AND ref_id=?", id); run('DELETE FROM casinos WHERE id=?', id); if (hooks.onCasinoDeleted) hooks.onCasinoDeleted(id); });
  sendJson(res, 200, { ok: true });
});

// logo upload: JSON {data: <base64>}; type is detected from magic bytes (png/jpg/webp only, no SVG)
route('POST', /^\/api\/admin\/upload$/, async (req, res) => {
  requireAdmin(req);
  const b = await readJson(req, 3 * 1024 * 1024);
  const buf = Buffer.from(String(b.data || '').replace(/^data:[^,]*,/, ''), 'base64');
  if (!buf.length || buf.length > 1.5 * 1024 * 1024) throw httpErr(400, 'File must be up to 1.5 MB');
  let ext = null;
  if (buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) ext = 'png';
  else if (buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) ext = 'jpg';
  else if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') ext = 'webp';
  if (!ext) throw httpErr(400, 'Allowed formats: PNG, JPG, WEBP');
  const name = `${crypto.randomBytes(12).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(__dirname, 'data', 'uploads', name), buf);
  sendJson(res, 201, { path: `/uploads/${name}` });
});

// ----- admin: analytics -----
route('GET', /^\/api\/admin\/stats$/, (req, res, m, url) => {
  requireAdmin(req, 'mod');
  const days = Math.min(90, Math.max(1, Number(url.searchParams.get('days')) || 30));
  const now = Date.now();
  const since = dayKey(now - (days - 1) * 86400000);
  const sinceMs = now - days * 86400000;
  const byDay = new Map(q(`SELECT day,
      SUM(type='view') views, COUNT(DISTINCT CASE WHEN type='view' THEN visitor END) uniques, SUM(type='click') clicks
      FROM events WHERE day>=? GROUP BY day`, since).map((r) => [r.day, r]));
  const series = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = dayKey(now - i * 86400000), r = byDay.get(d);
    series.push({ day: d, views: r?.views || 0, uniques: r?.uniques || 0, clicks: r?.clicks || 0 });
  }
  const sum = (k) => series.reduce((a, s) => a + s[k], 0);
  const today = series[series.length - 1];
  sendJson(res, 200, {
    days, series,
    totals: {
      views: sum('views'), uniques: sum('uniques'), clicks: sum('clicks'),
      newUsers: q1('SELECT COUNT(*) c FROM users WHERE created_at>=?', sinceMs).c,
      joins: q1('SELECT COUNT(*) c FROM entries WHERE created_at>=?', sinceMs).c,
      todayViews: today.views, todayUniques: today.uniques,
    },
    topCasinos: q(`SELECT c.id, c.name, COUNT(*) clicks, COUNT(DISTINCT e.visitor) visitors FROM events e JOIN casinos c ON c.id=e.ref_id
                   WHERE e.type='click' AND e.day>=? GROUP BY c.id ORDER BY clicks DESC LIMIT 10`, since),
    topReferrers: q(`SELECT referrer name, COUNT(*) n FROM events WHERE type='view' AND day>=? AND referrer<>'' GROUP BY referrer ORDER BY n DESC LIMIT 10`, since),
    topPages: q(`SELECT path name, COUNT(*) n FROM events WHERE type='view' AND day>=? GROUP BY path ORDER BY n DESC LIMIT 10`, since),
  });
});

// ---------- feature modules ----------
const ctx = {
  db, q, q1, run, tx, getSetting, setSetting, route, httpErr, send, sendJson, readJson, readRaw, requireAdmin, requireUser, currentUser, rateLimit, beginKickOAuth,
  monthKey, monthEndsAt, dayKey, sha256, rnd, safeEq, upsertUser, addColumn, wonThisMonth, hooks, DB_FILE, clientIp, parseCookies, cookie, countryOf, promoBlock, csvCodes, createGiveaway, drawGiveaway, logEvent, isBot, MIME,
  env: { BRAND, PROD, BASE_URL, TZ, KICK_ID, KICK_SECRET, KICK_ON, KICK_API, KICK_ID_URL, KICK_CHANNEL, secret: () => E.SECRET_KEY || ADMIN_TOKEN },
};
require('./lib/kick').install(ctx);
require('./lib/casino').install(ctx);
require('./lib/campaigns').install(ctx);
require('./lib/live').install(ctx);
require('./lib/engage').install(ctx);
require('./lib/hunt-center').install(ctx);
require('./lib/prizes').install(ctx);
require('./lib/trust').install(ctx);
require('./lib/schedule').install(ctx);
require('./lib/account').install(ctx);
require('./lib/notifications').install(ctx);
require('./lib/streamer').install(ctx);
require('./lib/admin-pro').install(ctx);

// ---------- static + server-side page templates ----------
const PUB = path.join(__dirname, 'public');
const VIEWS = path.join(__dirname, 'views');
const PAGES = {
  '/': 'home', '/leaderboard': 'leaderboard', '/giveaways': 'giveaways', '/partners': 'partners', '/winners': 'winners',
  '/schedule': 'schedule', '/hunts/archive': 'hunts', '/report': 'report',
  '/streamer': 'streamer', '/streamer/dashboard': 'streamer', '/streamer/overlays': 'streamer',
  '/account': 'profile', '/account/profile': 'profile', '/account/activity': 'profile',
  '/account/points': 'profile', '/account/achievements': 'profile', '/account/settings': 'profile', '/account/notifications': 'profile',
  '/fair-play': 'fair-play', '/faq': 'faq', '/profile': 'profile', '/hunts': 'hunts', '/shop': 'shop', '/community': 'community', '/responsible-gambling': 'responsible', '/overlay': 'overlay', '/verify': 'verify', '/terms': 'terms', '/privacy': 'privacy', '/admin': 'admin',
};
const tplCache = new Map();
function renderPage(name) {
  if (PROD && tplCache.has(name)) return tplCache.get(name);
  let html = fs.readFileSync(path.join(VIEWS, `${name}.html`), 'utf8');
  html = html.replace(/<!--#include ([a-z-]+)-->/g, (m, n) => fs.readFileSync(path.join(VIEWS, 'partials', `${n}.html`), 'utf8'));
  html = html.replace('<!--#dev-login-->', DEV_LOGIN ? fs.readFileSync(path.join(VIEWS, 'partials', 'dev-login.html'), 'utf8') : '');
  html = html.replace(/\{\{BRAND\}\}/g, BRAND.replace(/[<>&"']/g, ''));
  html = html.replace(/\{\{BASE_URL\}\}/g, String(BASE_URL || '').replace(/\/$/, '').replace(/[<>&"']/g, ''));
  html = html.replace(/\{\{BRAND_HTML\}\}/g, (() => { const b = BRAND.replace(/[<>&"']/g, ''); const m = /^(.*?)(hub)$/i.exec(b); return m && m[1] ? `${m[1]}<em>${m[2]}</em>` : b; })());
  if (PROD) tplCache.set(name, html);
  return html;
}
function serveStatic(req, res, pathname, query) {
  const clean = pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;
  const publicProfile = clean.match(/^\/user\/([a-z0-9_-]+)$/);
  if (publicProfile && hooks.hasPublicProfile(publicProfile[1])) {
    return send(res, 200, renderPage('public-profile'), { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
  }
  const huntDetail = clean.match(/^\/hunts\/(\d+)$/);
  if (huntDetail && Number.isSafeInteger(Number(huntDetail[1])) && q1('SELECT id FROM hunts WHERE id=?', Number(huntDetail[1]))) {
    return send(res, 200, renderPage('hunt-detail'), { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
  }
  const view = PAGES[clean] || (/^\/verify\/\d+$/.test(clean) ? 'verify' : /^\/casino\/\d+$/.test(clean) ? 'casino' : null);
  if (view) {
    const headers = { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' };
    const csp = SEC_HEADERS['Content-Security-Policy'];
    if (view === 'streamer') headers['Content-Security-Policy'] = csp.replace("frame-src ", "frame-src 'self' ");
    if (view === 'overlay' && query.get('preview') === '1') {
      headers['X-Frame-Options'] = 'SAMEORIGIN';
      headers['Content-Security-Policy'] = csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'");
    }
    return send(res, 200, renderPage(view), headers);
  }
  const full = path.normalize(path.join(PUB, clean.slice(1)));
  if (!full.startsWith(PUB + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
    return send(res, 404, renderPage404(), { 'Content-Type': MIME['.html'] });
  }
  const ext = path.extname(full);
  const st = fs.statSync(full);
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const immutable = ext === '.woff2';
  if (req.headers['if-none-match'] === etag) return send(res, 304, '', { ETag: etag, 'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' });
  send(res, 200, fs.readFileSync(full), {
    'Content-Type': MIME[ext] || (immutable ? 'font/woff2' : 'application/octet-stream'),
    // fonts never change; everything else is revalidated with an ETag so deploys show up immediately
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    ETag: etag,
  });
}
function renderPage404() {
  return renderPage('home').replace(/<main>[\s\S]*<\/main>/, `<main><section class="page-hero"><div class="container"><h1>404</h1><p>Page not found.</p><div class="cta" style="justify-content:center;margin-top:24px"><a class="btn btn-primary" href="/">Back to home</a></div></div></section></main>`);
}

const isAdminWrite = (req, p) => req.admin && !req.auditRecorded && req.method !== 'GET' && (p.startsWith('/api/admin/') || p.startsWith('/api/streamer/'));
const server = http.createServer(async (req, res) => {
  let pathname = '';
  try {
    const url = new URL(req.url, BASE_URL);
    pathname = url.pathname;
    req.routePath = pathname;
    if (pathname.startsWith('/api/')) {
      const start = Date.now();
      res.once('finish', () => hooks.recordApiStatus(res.statusCode, Date.now() - start));
    }
    let gm;
    if (req.method === 'GET' && pathname === '/healthz') { q1('SELECT 1 x'); return sendJson(res, 200, { ok: true }); }
    if (req.method === 'GET' && (gm = pathname.match(/^\/go\/(\d+)$/))) return handleGo(req, res, Number(gm[1]));
    if (req.method === 'GET' && (gm = pathname.match(/^\/go\/offer\/(\d+)$/))) {
      const campaign = hooks.activeCampaign(Number(gm[1]));
      if (!campaign) return send(res, 404, 'Offer unavailable', { 'Cache-Control': 'no-store' });
      return handleGo(req, res, campaign.casino_id, campaign);
    }
    if (req.method === 'GET' && (gm = pathname.match(/^\/r\/([A-Za-z0-9]{4,20})$/)) && hooks.referral) return hooks.referral(req, res, gm[1]);
    if (req.method === 'GET' && (gm = pathname.match(/^\/uploads\/([a-f0-9]{16,}\.(png|jpg|webp))$/))) {
      const f = path.join(__dirname, 'data', 'uploads', gm[1]);
      if (!fs.existsSync(f)) return send(res, 404, 'Not found');
      return send(res, 200, fs.readFileSync(f), { 'Content-Type': MIME['.' + gm[2]], 'Cache-Control': 'public, max-age=86400' });
    }
    if (req.method === 'POST' && pathname === '/webhooks/kick' && hooks.webhook) return await hooks.webhook(req, res);
    if (pathname.startsWith('/postback/')) { // casino server-to-server callbacks: authenticated by a per-casino secret, no browser origin
      for (const r of routes) { if (r.method !== req.method) continue; const m = pathname.match(r.re); if (m) return await r.fn(req, res, m, url); }
      return sendJson(res, 404, { error: 'Not found' });
    }
    if (pathname.startsWith('/api/') || pathname.startsWith('/auth/')) {
      csrfCheck(req);
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = pathname.match(r.re);
        if (m) { await r.fn(req, res, m, url); if (isAdminWrite(req, pathname) && hooks.audit) hooks.audit(req, pathname, res.statusCode); return; }
      }
      return sendJson(res, 404, { error: 'Not found' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    serveStatic(req, res, pathname, url.searchParams);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (isAdminWrite(req, pathname) && hooks.audit) { try { hooks.audit(req, pathname, status); } catch { /* ignore */ } }
    if (!res.headersSent) sendJson(res, status, { error: status === 500 ? 'Server error' : e.message, code: e.code });
  }
});

// auto-draw expired giveaways
setInterval(() => {
  try {
    for (const g of q("SELECT id FROM giveaways WHERE status='open' AND ends_at<=?", Date.now())) drawGiveaway(g.id);
    run('DELETE FROM sessions WHERE expires_at<?', Date.now());
  } catch (e) { console.error('[auto-draw]', e.message); }
}, 5000).unref();

// ---------- demo seed ----------
function seedDemo() {
  if (q1('SELECT COUNT(*) c FROM giveaways').c || PROD) return;
  console.log('[seed] creating demo data');
  const names = ['AceHunter', 'LunaBets', 'ViperX', 'NightOwl', 'KrakenSlots', 'BigWinBen', 'SpinDoctor', 'Hexa', 'Fenix', 'Wolfie', 'CasinoKid', 'Rogue77'];
  const users = names.map((n, i) => upsertUser(`demo-${i}`, n, null));
  const prizes = [['Weekly $500 Cash Drop', '$500'], ['Kick Sub Pack x25', '25 subs'], ['$250 Bonus Buy Giveaway', '$250']];
  prizes.forEach(([title, prize], i) => {
    const id = createGiveaway({ title, prize, description: 'Provably fair draw with public verification.', endsAt: Date.now() + 3600000 });
    users.slice(0, 8 + i).forEach((u) => run('INSERT OR IGNORE INTO entries(giveaway_id,user_id,created_at) VALUES(?,?,?)', id, u.id, Date.now()));
    drawGiveaway(id);
  });
  createGiveaway({ title: '$1,000 Monthly Mega Giveaway', prize: '$1,000', description: 'Main prize of the month. One win per user per month.', endsAt: Date.now() + 6 * 86400000, minPoints: 1000 });
  createGiveaway({ title: 'Weekend Slot Battle Prize', prize: '$300', description: 'Join and win a weekend bonus.', endsAt: Date.now() + 2 * 86400000 + 5 * 3600000, minWager: 10000 });
}
seedDemo();
if (!PROD && !q1('SELECT COUNT(*) c FROM casinos').c) {
  [['Royal Spin', '/img/demo-1.svg', '200% up to $1,000 + 100 FS', 'ZEPHYR', 'Fast payouts and thousands of slots.'],
   ['Lucky Orbit', '/img/demo-2.svg', '$50 no-deposit bonus', 'ORBIT50', 'Crypto casino with instant deposits.'],
   ['Nordic Vegas', '/img/demo-3.svg', '100 free spins', 'NORD100', 'Big selection of live games and tournaments.']]
    .forEach(([n, l, b, c, d], i) => run('INSERT INTO casinos(name,logo,url,bonus,code,description,sort,active,created_at) VALUES(?,?,?,?,?,?,?,1,?)',
      n, l, 'https://example.com/?ref=demo' + (i + 1), b, c, d, i, Date.now()));
}

if (hooks.seedDemo) hooks.seedDemo();

server.listen(PORT, () => {
  console.log(`${BRAND}.VIP running on ${BASE_URL}`);
  console.log(`Kick OAuth: ${KICK_ON ? 'enabled' : DEV_LOGIN ? 'DEV MODE (mock login)' : 'DISABLED'}  |  Admin: ${BASE_URL}/admin`);
});
