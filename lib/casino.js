'use strict';
/**
 * Casino wager sync, leaderboards, archive snapshots, account links and giveaway entry requirements.
 *
 * Every casino has its own affiliate API, so sync is configurable instead of hard-coded:
 *   URL template + optional headers (API key, encrypted at rest) + JSON paths for the list, the username and the wager.
 * Data can also be pasted as CSV. All numbers end up in one table (wagers), keyed by casino + month + username.
 */
const dns = require('node:dns').promises;
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');

const pad = (n) => String(n).padStart(2, '0');

const DAY = 86400000;
const MK = /^\d{4}-(0[1-9]|1[0-2])$/, WK = /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/, CK = /^T\d{1,9}$/;
const isKey = (k) => typeof k === 'string' && (MK.test(k) || WK.test(k) || CK.test(k));
const prevMonthKey = (mk) => { const [y, m] = mk.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`; };
/** ISO week key (UTC) for a timestamp, e.g. 2026-W49. */
function weekKeyOf(ms) {
  const d = new Date(ms); const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const dow = (new Date(t).getUTCDay() + 6) % 7; const thu = t - dow * DAY + 3 * DAY; const y = new Date(thu).getUTCFullYear();
  return `${y}-W${pad(Math.ceil(((thu - Date.UTC(y, 0, 1)) / DAY + 1) / 7))}`;
}
function weekRange(key) {
  const [y, w] = key.split('-W').map(Number); const jan4 = Date.UTC(y, 0, 4); const dow = (new Date(jan4).getUTCDay() + 6) % 7;
  const start = jan4 - dow * DAY + (w - 1) * 7 * DAY; return { start, end: start + 7 * DAY - 1 };
}
const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);

function getPath(obj, p) {
  if (p == null || p === '') return obj;
  let cur = obj;
  for (const part of String(p).split('.')) { if (cur == null) return undefined; cur = cur[part]; }
  return cur;
}
const toNumber = (v) => (typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, '')));

function ipv4Number(ip) {
  return ip.split('.').reduce((n, part) => (n * 256) + Number(part), 0);
}
function inIpv4Cidr(ip, base, bits) {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipv4Number(ip) & mask) === (ipv4Number(base) & mask);
}
function ipv6Groups(ip) {
  let value = ip.toLowerCase().split('%')[0];
  if (value.includes('.')) {
    const at = value.lastIndexOf(':');
    const v4 = value.slice(at + 1);
    if (!net.isIPv4(v4)) return null;
    const n = ipv4Number(v4);
    value = value.slice(0, at) + ':' + ((n >>> 16).toString(16)) + ':' + ((n & 0xffff).toString(16));
  }
  const halves = value.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const fill = 8 - left.length - right.length;
  if ((halves.length === 1 && fill !== 0) || fill < 0) return null;
  const parts = [...left, ...Array(fill).fill('0'), ...right];
  if (parts.length !== 8 || parts.some((x) => !/^[0-9a-f]{1,4}$/.test(x))) return null;
  return parts.map((x) => parseInt(x, 16));
}
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const blocked = [
      ['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8],
      ['169.254.0.0',16], ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24],
      ['192.88.99.0',24], ['192.168.0.0',16], ['198.18.0.0',15], ['198.51.100.0',24],
      ['203.0.113.0',24], ['224.0.0.0',4], ['240.0.0.0',4],
    ];
    return blocked.some(([base, bits]) => inIpv4Cidr(ip, base, bits));
  }
  if (!net.isIPv6(ip)) return true;
  const g = ipv6Groups(ip);
  if (!g) return true;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    const v4 = [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255].join('.');
    return isPrivateIp(v4);
  }
  // Permit only global-unicast 2000::/3, excluding documentation, protocol,
  // transition and other special-purpose ranges.
  if (g[0] < 0x2000 || g[0] > 0x3fff) return true;
  if (g[0] === 0x2001 && (g[1] <= 0x01ff || g[1] === 0x0db8)) return true;
  // NAT64 can encode an otherwise blocked IPv4 destination inside a global IPv6 prefix.
  if (g[0] === 0x64ff && g[1] === 0x009b && (g[2] === 0 || g[2] === 1)) return true;
  if (g[0] === 0x2002 || (g[0] === 0x3fff && (g[1] & 0xf000) === 0)) return true;
  return false;
}
async function resolvePublicAddresses(host, allowPrivate = false) {
  const clean = host.replace(/^\[|\]$/g, '');
  const literalFamily = net.isIP(clean);
  const addresses = literalFamily ? [{ address: clean, family: literalFamily }] : await dns.lookup(clean, { all: true, verbatim: true });
  if (!addresses.length || (!allowPrivate && addresses.some((a) => isPrivateIp(a.address)))) {
    throw new Error('private, local or special-purpose addresses are blocked');
  }
  return addresses;
}
function requestPinned(url, addresses, headers, signal) {
  const transport = url.protocol === 'https:' ? https : http;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const family = net.isIP(host);
  const options = {
    protocol: url.protocol, hostname: host, port: url.port || undefined,
    path: url.pathname + url.search, method: 'GET', headers,
    signal, agent: false,
    ...(family ? {} : {
      lookup: (_hostname, opts, callback) => {
        if (opts && opts.all) return callback(null, addresses);
        const chosen = addresses.find((a) => !opts?.family || a.family === opts.family) || addresses[0];
        callback(null, chosen.address, chosen.family);
      },
    }),
  };
  return new Promise((resolve, reject) => {
    const req = transport.request(options, (res) => resolve(res));
    req.once('error', reject);
    req.end();
  });
}

function install(ctx) {
  const { db, q, q1, run, tx, getSetting, setSetting, route, httpErr, send, sendJson, readJson, requireAdmin, requireUser, rateLimit, monthKey, monthEndsAt, hooks, env, seal, open, kick } = ctx;

  /* ---------- schema ---------- */
  for (const [col, ddl] of [
    ['sync_type', "TEXT NOT NULL DEFAULT 'manual'"], ['sync_url', "TEXT NOT NULL DEFAULT ''"], ['sync_headers_enc', "TEXT NOT NULL DEFAULT ''"],
    ['sync_list_path', "TEXT NOT NULL DEFAULT ''"], ['sync_user_field', "TEXT NOT NULL DEFAULT 'username'"], ['sync_wager_field', "TEXT NOT NULL DEFAULT 'wagered'"],
    ['sync_multiplier', 'REAL NOT NULL DEFAULT 1'], ['sync_interval_min', 'INTEGER NOT NULL DEFAULT 30'], ['sync_enabled', 'INTEGER NOT NULL DEFAULT 0'],
    ['last_sync_at', 'INTEGER'], ['last_sync_status', "TEXT NOT NULL DEFAULT ''"], ['last_sync_count', 'INTEGER NOT NULL DEFAULT 0'],
  ]) ctx.addColumn('casinos', col, ddl);
  db.exec(`
CREATE TABLE IF NOT EXISTS wagers(
  casino_id INTEGER NOT NULL, month_key TEXT NOT NULL, username_lc TEXT NOT NULL, username TEXT NOT NULL,
  wagered REAL NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(casino_id, month_key, username_lc));
CREATE INDEX IF NOT EXISTS idx_wagers_month ON wagers(month_key, wagered);
CREATE TABLE IF NOT EXISTS snapshots(
  id INTEGER PRIMARY KEY, month_key TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'all', created_at INTEGER NOT NULL,
  prize_pool REAL, prizes_json TEXT, data_json TEXT NOT NULL, auto INTEGER NOT NULL DEFAULT 0, UNIQUE(month_key, scope));
CREATE TABLE IF NOT EXISTS account_links(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), casino_id INTEGER NOT NULL,
  casino_username TEXT NOT NULL, username_lc TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL,
  UNIQUE(casino_id, username_lc), UNIQUE(user_id, casino_id));
`);

  db.exec(`CREATE TABLE IF NOT EXISTS periods(id INTEGER PRIMARY KEY, label TEXT NOT NULL, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL,
    prize_pool REAL NOT NULL DEFAULT 0, prizes_json TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS conversions(id INTEGER PRIMARY KEY, casino_id INTEGER NOT NULL, click_id INTEGER, event TEXT NOT NULL, amount REAL NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT '', tx_id TEXT, ts INTEGER NOT NULL, UNIQUE(casino_id, event, tx_id));
  CREATE INDEX IF NOT EXISTS idx_conv ON conversions(casino_id, ts);`);

  /** Resolve a period key (month 2026-12, ISO week 2026-W49, or custom T<id>) to its time window. */
  function periodWindow(key) {
    let kind, start, end, label;
    if (MK.test(key)) { const [y, m] = key.split('-').map(Number); kind = 'month'; start = Date.UTC(y, m - 1, 1); end = Date.UTC(y, m, 1) - 1; label = key; }
    else if (WK.test(key)) { kind = 'week'; ({ start, end } = weekRange(key)); label = `Week ${key.slice(6)} (${isoDate(start)} to ${isoDate(end)})`; }
    else if (CK.test(key)) { const r = q1('SELECT * FROM periods WHERE id=?', Number(key.slice(1))); if (!r) return null; kind = 'event'; start = r.start_ms; end = r.end_ms; label = r.label; }
    else return null;
    return { key, kind, start, end, label, startDate: isoDate(start), endDate: isoDate(end), year: String(new Date(start).getUTCFullYear()), month: pad(new Date(start).getUTCMonth() + 1) };
  }
  const isFinished = (key) => { const w = periodWindow(key); return Boolean(w && w.end < Date.now()); };
  function fillUrl(tpl, key) {
    const w = periodWindow(key);
    const map = { month_key: key, period_key: key, year: w.year, month: w.month, month_start: w.startDate, month_end: w.endDate, period_start: w.startDate, period_end: w.endDate,
      start_ms: w.start, end_ms: w.end, start_s: Math.floor(w.start / 1000), end_s: Math.floor(w.end / 1000), start_iso: new Date(w.start).toISOString(), end_iso: new Date(w.end).toISOString() };
    return String(tpl).replace(/\{([a-z_]+)\}/g, (m0, k) => (k in map ? encodeURIComponent(String(map[k])) : m0));
  }
  const weeklyOn = () => getSetting('weekly_enabled', '0') === '1';
  const parseList = (v) => { try { const p = JSON.parse(v); return Array.isArray(p) ? p.map(String) : []; } catch { return []; } };
  function prizeConfig(key) {
    if (CK.test(key)) { const r = q1('SELECT prize_pool, prizes_json FROM periods WHERE id=?', Number(key.slice(1))); return { pool: r?.prize_pool || 0, prizes: parseList(r?.prizes_json) }; }
    if (WK.test(key)) return { pool: Number(getSetting('week_pool', '0')), prizes: parseList(getSetting('week_prizes', '[]')) };
    return { pool: Number(getSetting('prize_pool', '10000')), prizes: parseList(getSetting('prizes', '[]')) };
  }
  /** Keys that should be synced now, and keys that ended recently and need one last pass. */
  function activeKeys(now) {
    const keys = [monthKey(now)]; if (weeklyOn()) keys.push(weekKeyOf(now));
    for (const r of q('SELECT id FROM periods WHERE start_ms<=? AND end_ms+?>=?', now, DAY, now)) keys.push(`T${r.id}`);
    return keys;
  }
  function finishedKeys(now) {
    const keys = [prevMonthKey(monthKey(now))]; if (weeklyOn()) keys.push(weekKeyOf(now - 7 * DAY));
    for (const r of q('SELECT id FROM periods WHERE end_ms<? AND end_ms>?', now, now - 4 * DAY)) keys.push(`T${r.id}`);
    return keys;
  }

  const casinoNames = () => new Map([[0, 'Manual'], ...q('SELECT id, name FROM casinos').map((c) => [c.id, c.name])]);
  const prizeList = () => prizeConfig(monthKey(Date.now())).prizes;

  /* ---------- standings ---------- */
  function standings(mk, casino, limit = 100) {
    const rows = casino === 'all'
      ? q('SELECT casino_id, username_lc, username, wagered FROM wagers WHERE month_key=?', mk)
      : q('SELECT casino_id, username_lc, username, wagered FROM wagers WHERE month_key=? AND casino_id=?', mk, casino);
    const approved = q("SELECT l.casino_id, l.username_lc, l.user_id, u.username, u.avatar FROM account_links l JOIN users u ON u.id=l.user_id WHERE l.status='approved'");
    const exact = new Map(approved.map((l) => [`${l.casino_id}|${l.username_lc}`, l]));
    // The same name at another casino is treated as the same person once that person has an approved link.
    const byName = new Map();
    for (const l of approved) { byName.set(l.username_lc, l); byName.set(String(l.username).toLowerCase(), l); }
    const names = casinoNames(); const groups = new Map();
    for (const r of rows) {
      const hit = exact.get(`${r.casino_id}|${r.username_lc}`);
      const l = hit || byName.get(r.username_lc);
      // Unlinked rows with the same username at different casinos are merged into one player.
      const key = l ? `u${l.user_id}` : `n|${r.username_lc}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { username: l ? l.username : r.username, avatar: l?.avatar || null, linked: false, wagered: 0, breakdown: [] }));
      if (hit) g.linked = true;
      g.wagered += r.wagered;
      g.breakdown.push({ casinoId: r.casino_id, casino: names.get(r.casino_id) || 'Unknown', wagered: Math.round(r.wagered * 100) / 100 });
    }
    const list = [...groups.values()].sort((a, b) => b.wagered - a.wagered).slice(0, limit);
    const pr = prizeConfig(mk).prizes;
    return list.map((g, i) => ({ rank: i + 1, ...g, wagered: Math.round(g.wagered * 100) / 100, prize: casino === 'all' ? pr[i] || '' : '' }));
  }
  function createSnapshot(mk, auto = 0) {
    const entries = standings(mk, 'all', 100);
    run(`INSERT INTO snapshots(month_key,scope,created_at,prize_pool,prizes_json,data_json,auto) VALUES(?,?,?,?,?,?,?)
         ON CONFLICT(month_key,scope) DO UPDATE SET created_at=excluded.created_at, prize_pool=excluded.prize_pool, prizes_json=excluded.prizes_json, data_json=excluded.data_json, auto=excluded.auto`,
    mk, 'all', Date.now(), prizeConfig(mk).pool, JSON.stringify(prizeConfig(mk).prizes), JSON.stringify(entries), auto);
    return entries.length;
  }
  function autoSnapshots() {
    for (const { m } of q('SELECT DISTINCT month_key m FROM wagers')) {
      if (isFinished(m) && !q1('SELECT 1 x FROM snapshots WHERE month_key=? AND scope=?', m, 'all')) createSnapshot(m, 1);
    }
  }

  /* ---------- sync ---------- */
  function cfgFromRow(c) {
    let headers = {}; try { headers = JSON.parse(open(c.sync_headers_enc) || '{}'); } catch { /* none */ }
    return { type: c.sync_type, url: c.sync_url, headers, listPath: c.sync_list_path, userField: c.sync_user_field, wagerField: c.sync_wager_field, multiplier: c.sync_multiplier, intervalMin: c.sync_interval_min, enabled: Boolean(c.sync_enabled) };
  }
  function parseRows(json, cfg) {
    const list = getPath(json, cfg.listPath);
    let items;
    if (Array.isArray(list)) items = list.map((it) => ({ name: getPath(it, cfg.userField), val: getPath(it, cfg.wagerField) }));
    else if (list && typeof list === 'object') items = Object.entries(list).map(([k, v]) => (v && typeof v === 'object' ? { name: getPath(v, cfg.userField) ?? k, val: getPath(v, cfg.wagerField) } : { name: k, val: v }));
    else throw new Error(`list path "${cfg.listPath || '(root)'}" did not resolve to an array or object`);
    const out = new Map();
    for (const it of items) {
      const name = String(it.name ?? '').trim().slice(0, 40);
      const val = toNumber(it.val) * (Number(cfg.multiplier) || 1);
      if (!name || !Number.isFinite(val) || val <= 0) continue;
      const lc = name.toLowerCase(); const prev = out.get(lc);
      out.set(lc, { username: name, lc, wagered: (prev?.wagered || 0) + val });
    }
    return [...out.values()];
  }
  async function fetchRows(cfg, mk) {
    if (!cfg.url) throw new Error('no URL configured');
    const target = new URL(fillUrl(cfg.url, mk));
    if (!['http:', 'https:'].includes(target.protocol)) throw new Error('only http(s) URLs are allowed');
    if (target.username || target.password) throw new Error('credentials in sync URLs are not allowed');
    const allowPrivate = process.env.SYNC_ALLOW_PRIVATE === '1' || (!env.PROD && process.env.SYNC_ALLOW_PRIVATE !== '0');
    const host = target.hostname.replace(/^\[|\]$/g, '');
    const addresses = await resolvePublicAddresses(host, allowPrivate);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20000);
    const headers = { Accept: 'application/json', 'User-Agent': 'zephyr-sync/1.0', ...cfg.headers };
    // Connection routing is controlled by the pinned DNS lookup, not by a second DNS query.
    // Never let per-integration headers override the authority or transport framing.
    for (const key of Object.keys(headers)) {
      if (['host', 'connection', 'content-length', 'transfer-encoding'].includes(key.toLowerCase())) delete headers[key];
    }
    try {
      const res = await requestPinned(target, addresses, headers, ctl.signal);
      if (res.statusCode >= 300 && res.statusCode < 400) {
        res.resume();
        throw new Error(`redirect (${res.statusCode}) not followed, use the final URL`);
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        throw new Error(`HTTP ${res.statusCode}`);
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of res) {
        size += chunk.length;
        if (size > 5 * 1024 * 1024) {
          res.destroy();
          throw new Error('response is larger than 5 MB');
        }
        chunks.push(chunk);
      }
      let json;
      try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { throw new Error('response is not valid JSON'); }
      return parseRows(json, cfg);
    } catch (e) {
      throw new Error(e.name === 'AbortError' ? 'request timed out after 20 s' : e.message);
    } finally { clearTimeout(timer); }
  }
  function storeRows(casinoId, mk, rows, mode = 'replace') {
    const now = Date.now();
    tx(() => {
      if (mode === 'replace') run('DELETE FROM wagers WHERE casino_id=? AND month_key=?', casinoId, mk);
      for (const r of rows) {
        run(`INSERT INTO wagers(casino_id,month_key,username_lc,username,wagered,updated_at) VALUES(?,?,?,?,?,?)
             ON CONFLICT(casino_id,month_key,username_lc) DO UPDATE SET username=excluded.username, wagered=${mode === 'merge' ? 'wagers.wagered+excluded.wagered' : 'excluded.wagered'}, updated_at=excluded.updated_at`,
        casinoId, mk, r.lc, r.username, r.wagered, now);
      }
    });
  }
  async function syncOne(c, mk = monthKey(Date.now())) {
    try {
      const rows = await fetchRows(cfgFromRow(c), mk);
      storeRows(c.id, mk, rows);
      if (mk === monthKey(Date.now())) run('UPDATE casinos SET last_sync_at=?, last_sync_status=?, last_sync_count=? WHERE id=?', Date.now(), 'ok', rows.length, c.id);
      else if (getSetting(`sync_err_${c.id}`, '')) setSetting(`sync_err_${c.id}`, '');
      return { ok: true, count: rows.length };
    } catch (e) {
      if (mk === monthKey(Date.now())) run('UPDATE casinos SET last_sync_at=?, last_sync_status=? WHERE id=?', Date.now(), `error: ${e.message}`.slice(0, 200), c.id);
      return { ok: false, error: e.message };
    }
  }
  let busy = false;
  async function syncTick() {
    if (busy) return; busy = true;
    try {
      const now = Date.now(), keys = activeKeys(now), finals = finishedKeys(now);
      for (const c of q("SELECT * FROM casinos WHERE sync_enabled=1 AND sync_type='json' AND sync_url<>''")) {
        // one last pass over a period that just ended, so the archive is not up to one interval stale
        for (const k of finals) { if (!getSetting(`sf_${c.id}_${k}`, '')) { await syncOne(c, k); setSetting(`sf_${c.id}_${k}`, '1'); } }
        if ((c.last_sync_at || 0) + Math.max(5, c.sync_interval_min) * 60000 <= now) for (const k of keys) await syncOne(c, k);
      }
      autoSnapshots();
    } catch (e) { console.error('[sync]', e.message); } finally { busy = false; }
  }
  setInterval(syncTick, 30000).unref();
  setTimeout(syncTick, 4000).unref();

  /* ---------- helpers: CSV / parsing ---------- */
  function parseCsv(text) {
    const out = new Map();
    for (const line of String(text || '').split(/\r?\n/)) {
      const cells = line.split(/[,;\t]/).map((s) => s.trim());
      if (cells.length < 2 || !cells[0]) continue;
      const name = cells[0].replace(/^"|"$/g, '').slice(0, 40); const val = toNumber(cells[1].replace(/^"|"$/g, ''));
      if (!name || !Number.isFinite(val) || val <= 0) continue;
      const lc = name.toLowerCase(); out.set(lc, { username: name, lc, wagered: (out.get(lc)?.wagered || 0) + val });
    }
    return [...out.values()];
  }
  const casinoById = (id) => q1('SELECT * FROM casinos WHERE id=?', id);

  /* ---------- public: leaderboard ---------- */
  route('GET', /^\/api\/leaderboard$/, (req, res, m, url) => {
    const now = Date.now(), cur = monthKey(now);
    let mk = url.searchParams.get('period') || url.searchParams.get('month') || cur;
    let win = isKey(mk) ? periodWindow(mk) : null; if (!win || win.start > now) { mk = cur; win = periodWindow(cur); }
    const cp = url.searchParams.get('casino') || 'all';
    const casino = cp === 'all' ? 'all' : Number(cp);
    if (casino !== 'all' && !Number.isInteger(casino)) throw httpErr(400, 'Invalid casino');
    const cfg = prizeConfig(mk); let entries = null, frozen = false, pool = cfg.pool, prizes = cfg.prizes;
    if (casino === 'all' && win.end < now) {
      const snap = q1("SELECT data_json, prize_pool, prizes_json FROM snapshots WHERE month_key=? AND scope='all'", mk);
      if (snap) { entries = JSON.parse(snap.data_json); frozen = true; if (snap.prize_pool != null) pool = snap.prize_pool; prizes = parseList(snap.prizes_json); }
    }
    if (!entries) entries = standings(mk, casino, 100);
    const casinos = q('SELECT id,name,logo,sync_type,sync_enabled,last_sync_at FROM casinos WHERE active=1 ORDER BY sort,id')
      .map((c) => ({ id: c.id, name: c.name, logo: c.logo, auto: Boolean(c.sync_enabled && c.sync_type === 'json'), lastSyncAt: c.last_sync_at || null }));
    if (q1('SELECT 1 x FROM wagers WHERE casino_id=0 LIMIT 1')) casinos.push({ id: 0, name: 'Manual', logo: '', auto: false, lastSyncAt: null });
    const seen = [...q('SELECT DISTINCT month_key m FROM wagers').map((r) => r.m), ...q('SELECT month_key m FROM snapshots').map((r) => r.m)];
    const months = [...new Set([cur, ...seen.filter((k) => MK.test(k))])].sort().reverse();
    const weeks = [...new Set([...(weeklyOn() ? [weekKeyOf(now)] : []), ...seen.filter((k) => WK.test(k))])].sort().reverse();
    const events = q('SELECT id,label FROM periods WHERE start_ms<=? ORDER BY start_ms DESC', now).map((r) => ({ key: `T${r.id}`, label: r.label }));
    const upd = casino === 'all' ? q1('SELECT MAX(updated_at) u FROM wagers WHERE month_key=?', mk) : q1('SELECT MAX(updated_at) u FROM wagers WHERE month_key=? AND casino_id=?', mk, casino);
    sendJson(res, 200, {
      month: mk, period: { key: mk, kind: win.kind, label: win.label, start: win.start, end: win.end }, current: cur, months, weeks, events, casino, casinos, frozen, updatedAt: upd?.u || null,
      prizePool: pool, prizes, endsAt: win.end >= now && win.start <= now ? (win.kind === 'month' ? monthEndsAt() : win.end + 1) : null, entries,
    });
  });
  route('GET', /^\/api\/wager$/, (req, res, m, url) => {
    rateLimit(req, 'wager', 40, 60000);
    const name = (url.searchParams.get('username') || '').trim().toLowerCase().slice(0, 40);
    const casino = Number(url.searchParams.get('casino'));
    if (!name || !Number.isInteger(casino)) throw httpErr(400, 'Choose a casino and enter a username');
    const pk = url.searchParams.get('period'); const mk = isKey(pk) ? pk : monthKey(Date.now());
    const mine = q1('SELECT username, wagered FROM wagers WHERE casino_id=? AND month_key=? AND username_lc=?', casino, mk, name);
    if (!mine) return sendJson(res, 200, { found: false, month: mk });
    const rank = q1('SELECT COUNT(*)+1 r FROM wagers WHERE casino_id=? AND month_key=? AND wagered>?', casino, mk, mine.wagered).r;
    if (rank > 100) return sendJson(res, 200, { found: true, hidden: true, month: mk, message: 'Outside the public top 100.' });
    const next = rank > 1 ? q1('SELECT MIN(wagered) w FROM wagers WHERE casino_id=? AND month_key=? AND wagered>?', casino, mk, mine.wagered).w : null;
    sendJson(res, 200, { found: true, month: mk, username: mine.username, wagered: Math.round(mine.wagered * 100) / 100, rank, gapToNext: next ? Math.round((next - mine.wagered) * 100) / 100 : 0 });
  });

  /* ---------- profile + links ---------- */
  function linkWager(l, mk) {
    const w = q1('SELECT wagered FROM wagers WHERE casino_id=? AND month_key=? AND username_lc=?', l.casino_id, mk, l.username_lc);
    if (!w) return { wagered: 0, rank: null };
    return { wagered: Math.round(w.wagered * 100) / 100, rank: q1('SELECT COUNT(*)+1 r FROM wagers WHERE casino_id=? AND month_key=? AND wagered>?', l.casino_id, mk, w.wagered).r };
  }
  const linkedWager = (userId, mk) => q1(`SELECT COALESCE(SUM(w.wagered),0) t FROM account_links l JOIN wagers w ON w.casino_id=l.casino_id AND w.username_lc=l.username_lc AND w.month_key=?
                                         WHERE l.user_id=? AND l.status='approved'`, mk, userId).t;
  route('GET', /^\/api\/me$/, (req, res) => {
    const me = requireUser(req); const mk = monthKey(Date.now()); const names = casinoNames();
    const prow = kick.pointsRow(me.kick_id, me.username, false);
    const won = ctx.wonThisMonth(me.id, mk);
    const links = q('SELECT * FROM account_links WHERE user_id=? ORDER BY id', me.id).map((l) => ({
      id: l.id, casinoId: l.casino_id, casino: names.get(l.casino_id) || 'Unknown', username: l.casino_username, status: l.status, ...linkWager(l, mk),
    }));
    sendJson(res, 200, {
      user: { username: me.username, avatar: me.avatar }, month: mk, channel: kick.channelPublic(),
      points: prow?.balance ?? 0, lifetime: prow?.lifetime ?? 0, pointsRank: prow ? q1('SELECT COUNT(*)+1 r FROM points WHERE balance>?', prow.balance).r : null,
      follower: kick.followEnforced() ? kick.isFollower(me) : null, wonThisMonth: won ? { giveaway: won.title, at: won.drawn_at } : null,
      totalWagered: Math.round(linkedWager(me.id, mk) * 100) / 100, links,
      casinos: q('SELECT id,name,logo FROM casinos WHERE active=1 ORDER BY sort,id'), autoApprove: getSetting('auto_approve_links', '0') === '1',
    });
  });
  route('POST', /^\/api\/me\/links$/, async (req, res) => {
    rateLimit(req, 'links', 20, 60000);
    const me = requireUser(req); const b = await readJson(req);
    const casinoId = Number(b.casinoId); const name = String(b.username || '').trim();
    if (!Number.isInteger(casinoId) || casinoId <= 0 || !casinoById(casinoId)?.active) throw httpErr(400, 'Choose a casino');
    if (!/^[A-Za-z0-9_.\-@]{2,40}$/.test(name)) throw httpErr(400, 'Enter the exact username you use at this casino (2-40 characters, no spaces)');
    if (q1('SELECT 1 x FROM account_links WHERE user_id=? AND casino_id=?', me.id, casinoId)) throw httpErr(409, 'You already linked an account for this casino. Remove it first to change it.');
    if (q1('SELECT 1 x FROM account_links WHERE casino_id=? AND username_lc=?', casinoId, name.toLowerCase())) throw httpErr(409, 'This casino account is already claimed by another user.');
    const status = getSetting('auto_approve_links', '0') === '1' ? 'approved' : 'pending';
    const id = Number(run('INSERT INTO account_links(user_id,casino_id,casino_username,username_lc,status,created_at) VALUES(?,?,?,?,?,?)', me.id, casinoId, name, name.toLowerCase(), status, Date.now()).lastInsertRowid);
    sendJson(res, 201, { id, status });
  });
  route('DELETE', /^\/api\/me\/links\/(\d+)$/, (req, res, m) => {
    const me = requireUser(req);
    run('DELETE FROM account_links WHERE id=? AND user_id=?', Number(m[1]), me.id);
    sendJson(res, 200, { ok: true });
  });

  /* ---------- giveaway entry requirements ---------- */
  hooks.entryStatus = (me, g) => {
    const checks = [];
    if (g.require_follow) {
      const enforced = kick.followEnforced();
      checks.push({ key: 'follow', label: `Follow ${kick.channelSlug()} on Kick`, ok: enforced ? kick.isFollower(me) : null, enforced, url: kick.channelPublic().url });
    }
    if (g.min_points > 0) { const have = kick.pointsFor(me); checks.push({ key: 'points', label: `At least ${g.min_points.toLocaleString('en-US')} points`, have, need: g.min_points, ok: have >= g.min_points }); }
    if (g.min_wager > 0) { const have = Math.round(linkedWager(me.id, monthKey(Date.now())) * 100) / 100; checks.push({ key: 'wager', label: `At least $${g.min_wager.toLocaleString('en-US')} wagered this month`, have, need: g.min_wager, ok: have >= g.min_wager }); }
    return { checks, canJoin: checks.every((c) => c.ok !== false) };
  };
  hooks.entryCheck = (me, g) => {
    const bad = hooks.entryStatus(me, g).checks.find((c) => c.ok === false);
    if (!bad) return;
    if (bad.key === 'follow') throw httpErr(403, `Follow ${kick.channelSlug()} on Kick to enter this giveaway. New follows are picked up within seconds.`, 'NOT_FOLLOWING');
    if (bad.key === 'points') throw httpErr(403, `You need at least ${bad.need.toLocaleString('en-US')} points (you have ${bad.have.toLocaleString('en-US')}).`, 'NOT_ENOUGH_POINTS');
    throw httpErr(403, `You need at least $${bad.need.toLocaleString('en-US')} wagered this month through a linked and approved casino account (you have $${bad.have.toLocaleString('en-US')}).`, 'NOT_ENOUGH_WAGER');
  };
  hooks.onCasinoDeleted = (id) => { run('DELETE FROM wagers WHERE casino_id=?', id); run('DELETE FROM account_links WHERE casino_id=?', id); };

  /* ---------- admin: sync config ---------- */
  const publicCfg = (c) => {
    const cfg = cfgFromRow(c);
    return { type: cfg.type, url: cfg.url, headerNames: Object.keys(cfg.headers), headersSet: Boolean(c.sync_headers_enc), listPath: cfg.listPath, userField: cfg.userField, wagerField: cfg.wagerField,
      multiplier: cfg.multiplier, intervalMin: cfg.intervalMin, enabled: cfg.enabled, lastSyncAt: c.last_sync_at, lastStatus: c.last_sync_status, lastCount: c.last_sync_count };
  };
  function readCfg(b, c) {
    const type = b.type === 'json' ? 'json' : 'manual';
    const url = String(b.url || '').trim().slice(0, 2000);
    if (type === 'json') { try { const u = new URL(url.replace(/\{[a-z_]+\}/g, 'x')); if (!['http:', 'https:'].includes(u.protocol)) throw 0; } catch { throw httpErr(400, 'Sync URL must be a valid http(s) address'); } }
    let headers = cfgFromRow(c).headers; let enc = c.sync_headers_enc;
    if (b.clearHeaders) { headers = {}; enc = ''; }
    else if (typeof b.headers === 'string' && b.headers.trim()) {
      let h; try { h = JSON.parse(b.headers); } catch { throw httpErr(400, 'Headers must be a JSON object, e.g. {"Authorization":"Bearer ..."}'); }
      if (!h || typeof h !== 'object' || Array.isArray(h)) throw httpErr(400, 'Headers must be a JSON object');
      headers = {}; for (const [k, v] of Object.entries(h)) { if (!/^[A-Za-z0-9\-]{1,60}$/.test(k) || /^(host|content-length|connection)$/i.test(k)) throw httpErr(400, `Header name not allowed: ${k}`); headers[k] = String(v).slice(0, 2000); }
      enc = seal(JSON.stringify(headers));
    }
    const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
    return { type, url, headers, enc, listPath: String(b.listPath || '').trim().slice(0, 200), userField: String(b.userField || 'username').trim().slice(0, 100) || 'username',
      wagerField: String(b.wagerField || 'wagered').trim().slice(0, 100) || 'wagered', multiplier: num(b.multiplier, 1, 0.000001, 1e9), intervalMin: Math.round(num(b.intervalMin, 30, 5, 1440)), enabled: Boolean(b.enabled) && type === 'json' };
  }
  route('GET', /^\/api\/admin\/casinos\/(\d+)\/sync$/, (req, res, m) => {
    requireAdmin(req); const c = casinoById(Number(m[1])); if (!c) throw httpErr(404, 'Casino not found');
    sendJson(res, 200, { sync: publicCfg(c), placeholders: ['{month_start}', '{month_end}', '{start_ms}', '{end_ms}', '{start_s}', '{end_s}', '{start_iso}', '{end_iso}', '{year}', '{month}', '{month_key}'] });
  });
  route('PUT', /^\/api\/admin\/casinos\/(\d+)\/sync$/, async (req, res, m) => {
    requireAdmin(req); const c = casinoById(Number(m[1])); if (!c) throw httpErr(404, 'Casino not found');
    const x = readCfg(await readJson(req), c);
    run('UPDATE casinos SET sync_type=?, sync_url=?, sync_headers_enc=?, sync_list_path=?, sync_user_field=?, sync_wager_field=?, sync_multiplier=?, sync_interval_min=?, sync_enabled=? WHERE id=?',
      x.type, x.url, x.enc, x.listPath, x.userField, x.wagerField, x.multiplier, x.intervalMin, x.enabled ? 1 : 0, c.id);
    sendJson(res, 200, { ok: true, sync: publicCfg(casinoById(c.id)) });
  });
  route('POST', /^\/api\/admin\/casinos\/(\d+)\/sync\/test$/, async (req, res, m) => {
    requireAdmin(req); const c = casinoById(Number(m[1])); if (!c) throw httpErr(404, 'Casino not found');
    const x = readCfg({ ...(await readJson(req)), type: 'json' }, c);
    try {
      const rows = await fetchRows({ url: x.url, headers: x.headers, listPath: x.listPath, userField: x.userField, wagerField: x.wagerField, multiplier: x.multiplier }, monthKey(Date.now()));
      rows.sort((a, b) => b.wagered - a.wagered);
      sendJson(res, 200, { ok: true, count: rows.length, total: Math.round(rows.reduce((s, r) => s + r.wagered, 0) * 100) / 100, sample: rows.slice(0, 10).map((r) => ({ username: r.username, wagered: Math.round(r.wagered * 100) / 100 })) });
    } catch (e) { sendJson(res, 200, { ok: false, error: e.message }); }
  });
  route('POST', /^\/api\/admin\/casinos\/(\d+)\/sync\/run$/, async (req, res, m) => {
    requireAdmin(req); const c = casinoById(Number(m[1])); if (!c) throw httpErr(404, 'Casino not found');
    if (c.sync_type !== 'json') throw httpErr(400, 'Enable API sync for this casino first');
    let out = null; const cur = monthKey(Date.now());
    for (const k of activeKeys(Date.now())) { const r = await syncOne(c, k); if (k === cur) out = r; }
    sendJson(res, 200, out);
  });

  /* ---------- admin: wagers import / inspect ---------- */
  route('POST', /^\/api\/admin\/casinos\/(\d+)\/wagers\/import$/, async (req, res, m) => {
    requireAdmin(req, 'mod'); const id = Number(m[1]);
    if (id !== 0 && !casinoById(id)) throw httpErr(404, 'Casino not found');
    const b = await readJson(req, 2 * 1024 * 1024);
    const mk = isKey(String(b.month || '')) ? b.month : monthKey(Date.now());
    const rows = parseCsv(b.csv);
    if (!rows.length) throw httpErr(400, 'No valid rows found. Use one "username, wagered" pair per line.');
    storeRows(id, mk, rows, b.mode === 'merge' ? 'merge' : 'replace');
    if (id) run('UPDATE casinos SET last_sync_at=?, last_sync_status=?, last_sync_count=? WHERE id=?', Date.now(), 'manual import', rows.length, id);
    sendJson(res, 200, { ok: true, imported: rows.length, month: mk });
  });
  route('GET', /^\/api\/admin\/casinos\/(\d+)\/wagers$/, (req, res, m, url) => {
    requireAdmin(req, 'mod');
    const mk = isKey(url.searchParams.get('month') || '') ? url.searchParams.get('month') : monthKey(Date.now());
    sendJson(res, 200, { month: mk, total: q1('SELECT COUNT(*) c, COALESCE(SUM(wagered),0) s FROM wagers WHERE casino_id=? AND month_key=?', Number(m[1]), mk), rows: q('SELECT username, wagered, updated_at FROM wagers WHERE casino_id=? AND month_key=? ORDER BY wagered DESC LIMIT 100', Number(m[1]), mk) });
  });
  route('DELETE', /^\/api\/admin\/casinos\/(\d+)\/wagers$/, (req, res, m, url) => {
    requireAdmin(req);
    const mk = isKey(url.searchParams.get('month') || '') ? url.searchParams.get('month') : monthKey(Date.now());
    run('DELETE FROM wagers WHERE casino_id=? AND month_key=?', Number(m[1]), mk);
    sendJson(res, 200, { ok: true });
  });

  /* ---------- admin: leaderboard config, snapshots, links ---------- */
  route('GET', /^\/api\/admin\/leaderboard\/config$/, (req, res) => {
    requireAdmin(req);
    sendJson(res, 200, { prizePool: Number(getSetting('prize_pool', '10000')), prizes: prizeList(), autoApproveLinks: getSetting('auto_approve_links', '0') === '1',
      weeklyEnabled: weeklyOn(), weekPool: Number(getSetting('week_pool', '0')), weekPrizes: parseList(getSetting('week_prizes', '[]')) });
  });
  route('PUT', /^\/api\/admin\/leaderboard\/config$/, async (req, res) => {
    requireAdmin(req); const b = await readJson(req);
    if (Number.isFinite(Number(b.prizePool)) && Number(b.prizePool) >= 0) setSetting('prize_pool', Number(b.prizePool));
    if (Array.isArray(b.prizes)) setSetting('prizes', JSON.stringify(b.prizes.map((p) => String(p).trim().slice(0, 40)).filter(Boolean).slice(0, 100)));
    if (typeof b.autoApproveLinks === 'boolean') setSetting('auto_approve_links', b.autoApproveLinks ? '1' : '0');
    if (typeof b.weeklyEnabled === 'boolean') setSetting('weekly_enabled', b.weeklyEnabled ? '1' : '0');
    if (Number.isFinite(Number(b.weekPool)) && Number(b.weekPool) >= 0) setSetting('week_pool', Number(b.weekPool));
    if (Array.isArray(b.weekPrizes)) setSetting('week_prizes', JSON.stringify(b.weekPrizes.map((p) => String(p).trim().slice(0, 40)).filter(Boolean).slice(0, 100)));
    sendJson(res, 200, { ok: true });
  });
  route('GET', /^\/api\/admin\/periods$/, (req, res) => { requireAdmin(req); sendJson(res, 200, { periods: q('SELECT id, label, start_ms, end_ms, prize_pool, prizes_json, created_at FROM periods ORDER BY start_ms DESC').map((r) => ({ ...r, key: `T${r.id}`, prizes: parseList(r.prizes_json) })) }); });
  route('POST', /^\/api\/admin\/periods$/, async (req, res) => {
    requireAdmin(req); const b = await readJson(req, 4096);
    const label = String(b.label || '').trim().slice(0, 80); const start = Date.parse(`${b.start}T00:00:00Z`), end = Date.parse(`${b.end}T23:59:59.999Z`);
    if (!label || !Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 400 * DAY) throw httpErr(400, 'Enter a name and valid start and end dates (end after start, at most 400 days)');
    const prizes = (Array.isArray(b.prizes) ? b.prizes : String(b.prizes || '').split(/\r?\n/)).map((p) => String(p).trim().slice(0, 40)).filter(Boolean).slice(0, 100);
    sendJson(res, 201, { key: `T${Number(run('INSERT INTO periods(label,start_ms,end_ms,prize_pool,prizes_json,created_at) VALUES(?,?,?,?,?,?)', label, start, end, Math.max(0, Number(b.prizePool) || 0), JSON.stringify(prizes), Date.now()).lastInsertRowid)}` });
  });
  route('DELETE', /^\/api\/admin\/periods\/(\d+)$/, (req, res, m) => { requireAdmin(req); const k = `T${Number(m[1])}`; tx(() => { run('DELETE FROM wagers WHERE month_key=?', k); run('DELETE FROM snapshots WHERE month_key=?', k); run('DELETE FROM periods WHERE id=?', Number(m[1])); }); sendJson(res, 200, { ok: true }); });
  route('GET', /^\/api\/admin\/snapshots$/, (req, res) => {
    requireAdmin(req);
    sendJson(res, 200, { snapshots: q('SELECT id, month_key, scope, created_at, prize_pool, auto, json_array_length(data_json) players FROM snapshots ORDER BY month_key DESC'), months: q('SELECT DISTINCT month_key m FROM wagers ORDER BY m DESC').map((r) => r.m) });
  });
  route('POST', /^\/api\/admin\/snapshots$/, async (req, res) => {
    requireAdmin(req); const b = await readJson(req);
    if (!isKey(String(b.month || ''))) throw httpErr(400, 'Choose a period');
    if (!isFinished(b.month)) throw httpErr(400, 'Only finished periods can be archived. The current period is always live.');
    sendJson(res, 200, { ok: true, players: createSnapshot(b.month, 0) });
  });
  route('DELETE', /^\/api\/admin\/snapshots\/(\d+)$/, (req, res, m) => { requireAdmin(req); run('DELETE FROM snapshots WHERE id=?', Number(m[1])); sendJson(res, 200, { ok: true }); });
  route('GET', /^\/api\/admin\/leaderboard\.csv$/, (req, res, m, url) => {
    requireAdmin(req);
    const mk = isKey(url.searchParams.get('month') || '') ? url.searchParams.get('month') : monthKey(Date.now());
    const cp = url.searchParams.get('casino') || 'all'; const casino = cp === 'all' ? 'all' : Number(cp);
    const cell = (v) => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const rows = standings(mk, casino, 100000);
    const body = ['rank,username,wagered,prize,breakdown', ...rows.map((r) => [r.rank, r.username, r.wagered, r.prize, r.breakdown.map((b) => `${b.casino}: ${b.wagered}`).join(' | ')].map(cell).join(','))].join('\n');
    send(res, 200, body, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="leaderboard-${mk}.csv"`, 'Cache-Control': 'no-store' });
  });
  route('GET', /^\/api\/admin\/links$/, (req, res, m, url) => {
    requireAdmin(req, 'mod');
    const st = url.searchParams.get('status'); const names = casinoNames(); const mk = monthKey(Date.now());
    const rows = q(`SELECT l.*, u.username kick_name FROM account_links l JOIN users u ON u.id=l.user_id ${st === 'pending' || st === 'approved' ? 'WHERE l.status=?' : ''} ORDER BY (l.status='pending') DESC, l.id DESC LIMIT 300`, ...(st === 'pending' || st === 'approved' ? [st] : []));
    sendJson(res, 200, { links: rows.map((l) => ({ id: l.id, kickName: l.kick_name, casino: names.get(l.casino_id) || 'Unknown', casinoUsername: l.casino_username, status: l.status, createdAt: l.created_at, wagered: linkWager(l, mk).wagered })), pending: q1("SELECT COUNT(*) c FROM account_links WHERE status='pending'").c });
  });
  route('POST', /^\/api\/admin\/links\/(\d+)\/approve$/, (req, res, m) => { requireAdmin(req, 'mod'); run("UPDATE account_links SET status='approved' WHERE id=?", Number(m[1])); sendJson(res, 200, { ok: true }); });
  route('DELETE', /^\/api\/admin\/links\/(\d+)$/, (req, res, m) => { requireAdmin(req, 'mod'); run('DELETE FROM account_links WHERE id=?', Number(m[1])); sendJson(res, 200, { ok: true }); });

  /* ---------- affiliate postbacks (registrations, deposits) ---------- */
  const pbSecret = (c) => { if (c.postback_secret) return c.postback_secret; const sec = ctx.rnd(18); run('UPDATE casinos SET postback_secret=? WHERE id=?', sec, c.id); return sec; };
  const EVENTS_OK = new Set(['registration', 'deposit', 'ftd', 'commission', 'other']);
  const pbHandler = (req, res, m, url) => {
    rateLimit(req, 'postback', 300, 60000);
    const c = casinoById(Number(m[1])); const given = String(url.searchParams.get('secret') || '');
    if (!c || !c.postback_secret || !ctx.safeEq(given, c.postback_secret)) throw httpErr(403, 'Forbidden');
    const pick = (...names) => { for (const n of names) { const v = url.searchParams.get(n); if (v) return v; } return ''; };
    const click = Math.trunc(Number(pick('click_id', 'clickid', 'sub_id', 'subid', 'sub', 'aff_sub'))) || null;
    const ev = String(pick('event', 'type', 'status') || 'registration').toLowerCase();
    const event = EVENTS_OK.has(ev) ? ev : 'other';
    const amount = Math.max(0, Number(pick('amount', 'payout', 'commission', 'value')) || 0);
    const txId = pick('tx', 'tx_id', 'transaction_id', 'txid').slice(0, 80) || null;
    const validClick = click && q1("SELECT 1 x FROM events WHERE id=? AND type='click' AND ref_id=?", click, c.id) ? click : null;
    const r = run('INSERT OR IGNORE INTO conversions(casino_id,click_id,event,amount,currency,tx_id,ts) VALUES(?,?,?,?,?,?,?)', c.id, validClick, event, amount, pick('currency').slice(0, 6), txId, Date.now());
    send(res, 200, r.changes ? 'OK' : 'DUPLICATE', { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  };
  route('GET', /^\/postback\/(\d+)$/, pbHandler);
  route('POST', /^\/postback\/(\d+)$/, pbHandler);
  route('GET', /^\/api\/admin\/conversions$/, (req, res, m, url) => {
    requireAdmin(req);
    const days = Math.min(365, Math.max(1, Number(url.searchParams.get('days')) || 30)); const since = Date.now() - days * DAY; const sinceDay = new Date(since).toISOString().slice(0, 10);
    const rows = q('SELECT * FROM casinos ORDER BY sort, id').map((c) => {
      const clicks = q1("SELECT COUNT(*) n FROM events WHERE type='click' AND ref_id=? AND ts>=?", c.id, since).n;
      const by = Object.fromEntries(q('SELECT event, COUNT(*) n, COALESCE(SUM(amount),0) a FROM conversions WHERE casino_id=? AND ts>=? GROUP BY event', c.id, since).map((r) => [r.event, r]));
      const regs = by.registration?.n || 0, deps = (by.deposit?.n || 0) + (by.ftd?.n || 0);
      const revenue = Object.values(by).reduce((s, r) => s + r.a, 0);
      return { id: c.id, name: c.name, subParam: c.sub_param, clicks, registrations: regs, deposits: deps, revenue: Math.round(revenue * 100) / 100, clickToReg: clicks ? Math.round((regs / clicks) * 1000) / 10 : 0, epc: clicks ? Math.round((revenue / clicks) * 100) / 100 : 0,
        postbackUrl: `${env.BASE_URL}/postback/${c.id}?secret=${pbSecret(c)}&click_id={click_id}&event={event}&amount={amount}&tx={transaction_id}` };
    });
    sendJson(res, 200, { days, since: sinceDay, rows });
  });
  route('POST', /^\/api\/admin\/casinos\/(\d+)\/postback-secret$/, (req, res, m) => { requireAdmin(req); run('UPDATE casinos SET postback_secret=? WHERE id=?', ctx.rnd(18), Number(m[1])); sendJson(res, 200, { ok: true }); });
  ctx.casino = { standings, linkedWager, periodWindow, weekKeyOf, isKey };

  /* ---------- demo data (development only) ---------- */
  hooks.seedDemo = () => {
    if (env.PROD || q1('SELECT 1 x FROM wagers LIMIT 1')) return;
    const mk = monthKey(Date.now());
    const cs = q('SELECT id FROM casinos ORDER BY id LIMIT 3').map((c) => c.id);
    if (!cs.length) return;
    const players = [['KrakenSlots', 482310], ['AceHunter', 391200], ['ViperX', 305880], ['LunaBets', 221540], ['NightOwl', 184020], ['BigWinBen', 150900], ['SpinDoctor', 121330], ['Hexa', 98220], ['Fenix', 71400], ['Wolfie', 52150], ['CasinoKid', 31200], ['Rogue77', 18800]];
    const split = [[0.6, 0.4, 0], [0.5, 0.2, 0.3], [0.8, 0, 0.2], [0.3, 0.7, 0], [0, 0.6, 0.4], [1, 0, 0], [0.4, 0.4, 0.2], [0, 1, 0], [0, 0, 1], [0.5, 0.5, 0], [0.7, 0, 0.3], [0, 0.5, 0.5]];
    tx(() => {
      players.forEach(([name, total], i) => cs.forEach((cid, j) => {
        const v = Math.round(total * (split[i][j] || 0));
        if (v > 0) run('INSERT INTO wagers(casino_id,month_key,username_lc,username,wagered,updated_at) VALUES(?,?,?,?,?,?)', cid, mk, name.toLowerCase(), name, v, Date.now() - j * 600000);
      }));
      for (const cid of cs) run('UPDATE casinos SET last_sync_at=?, last_sync_status=?, last_sync_count=? WHERE id=?', Date.now() - 420000, 'manual import', 12, cid);
    });
    setSetting('prize_pool', 10000);
    setSetting('prizes', JSON.stringify(['$3,000', '$1,800', '$1,000', '$600', '$400', '$300', '$200', '$150', '$100', '$50']));
    setSetting('channel_slug', env.KICK_CHANNEL);
    const names = players.map((p) => p[0]);
    names.forEach((n, i) => {
      const u = q1('SELECT * FROM users WHERE username=?', n);
      if (i < 9) kick.upsertFollower(u ? u.kick_id : null, n, 'import');
      kick.award(u ? u.kick_id : null, n, 3200 - i * 260, 'import');
    });
    const ace = q1("SELECT id FROM users WHERE username='AceHunter'");
    if (ace) run("INSERT OR IGNORE INTO account_links(user_id,casino_id,casino_username,username_lc,status,created_at) VALUES(?,?,?,?,'approved',?)", ace.id, cs[0], 'AceHunter', 'acehunter', Date.now());
  };
}
module.exports = { install };
