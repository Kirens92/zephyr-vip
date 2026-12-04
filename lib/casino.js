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

const pad = (n) => String(n).padStart(2, '0');

function monthWindow(mk) {
  const [y, m] = mk.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const start = Date.UTC(y, m - 1, 1), end = Date.UTC(y, m, 1) - 1;
  return { year: String(y), month: pad(m), startDate: `${mk}-01`, endDate: `${mk}-${pad(lastDay)}`, start, end };
}
const prevMonthKey = (mk) => { const [y, m] = mk.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`; };
function fillUrl(tpl, mk) {
  const w = monthWindow(mk);
  const map = {
    month_key: mk, year: w.year, month: w.month, month_start: w.startDate, month_end: w.endDate,
    start_ms: w.start, end_ms: w.end, start_s: Math.floor(w.start / 1000), end_s: Math.floor(w.end / 1000),
    start_iso: new Date(w.start).toISOString(), end_iso: new Date(w.end).toISOString(),
  };
  return String(tpl).replace(/\{([a-z_]+)\}/g, (m0, k) => (k in map ? encodeURIComponent(String(map[k])) : m0));
}
function getPath(obj, p) {
  if (p == null || p === '') return obj;
  let cur = obj;
  for (const part of String(p).split('.')) { if (cur == null) return undefined; cur = cur[part]; }
  return cur;
}
const toNumber = (v) => (typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, '')));

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v === '::1' || v === '::') return true;
  if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
  return v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb');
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

  const casinoNames = () => new Map([[0, 'Manual'], ...q('SELECT id, name FROM casinos').map((c) => [c.id, c.name])]);
  const prizeList = () => { try { const p = JSON.parse(getSetting('prizes', '[]')); return Array.isArray(p) ? p.map(String) : []; } catch { return []; } };
  const MK = /^\d{4}-(0[1-9]|1[0-2])$/;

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
    const pr = prizeList();
    return list.map((g, i) => ({ rank: i + 1, ...g, wagered: Math.round(g.wagered * 100) / 100, prize: casino === 'all' ? pr[i] || '' : '' }));
  }
  function createSnapshot(mk, auto = 0) {
    const entries = standings(mk, 'all', 100);
    run(`INSERT INTO snapshots(month_key,scope,created_at,prize_pool,prizes_json,data_json,auto) VALUES(?,?,?,?,?,?,?)
         ON CONFLICT(month_key,scope) DO UPDATE SET created_at=excluded.created_at, prize_pool=excluded.prize_pool, prizes_json=excluded.prizes_json, data_json=excluded.data_json, auto=excluded.auto`,
    mk, 'all', Date.now(), Number(getSetting('prize_pool', '0')), JSON.stringify(prizeList()), JSON.stringify(entries), auto);
    return entries.length;
  }
  function autoSnapshots() {
    const cur = monthKey(Date.now());
    for (const { m } of q('SELECT DISTINCT month_key m FROM wagers WHERE month_key<?', cur)) {
      if (!q1('SELECT 1 x FROM snapshots WHERE month_key=? AND scope=?', m, 'all')) createSnapshot(m, 1);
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
  async function assertSafeUrl(u) {
    const url = new URL(u);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('only http(s) URLs are allowed');
    if (process.env.SYNC_ALLOW_PRIVATE === '1' || (!env.PROD && process.env.SYNC_ALLOW_PRIVATE !== '0')) return url;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
    if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error('private or local addresses are blocked');
    return url;
  }
  async function fetchRows(cfg, mk) {
    if (!cfg.url) throw new Error('no URL configured');
    const target = await assertSafeUrl(fillUrl(cfg.url, mk));
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 20000);
    try {
      const res = await fetch(target, { headers: { Accept: 'application/json', 'User-Agent': 'zephyr-sync/1.0', ...cfg.headers }, redirect: 'manual', signal: ctl.signal });
      if (res.status >= 300 && res.status < 400) throw new Error(`redirect (${res.status}) not followed, use the final URL`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (text.length > 5 * 1024 * 1024) throw new Error('response is larger than 5 MB');
      let json; try { json = JSON.parse(text); } catch { throw new Error('response is not valid JSON'); }
      return parseRows(json, cfg);
    } catch (e) { throw new Error(e.name === 'AbortError' ? 'request timed out after 20 s' : e.message); } finally { clearTimeout(timer); }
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
      const now = Date.now(), cur = monthKey(now), prev = prevMonthKey(cur);
      for (const c of q("SELECT * FROM casinos WHERE sync_enabled=1 AND sync_type='json' AND sync_url<>''")) {
        // one final pass over the finished month so the archive is not 30 minutes stale
        if (getSetting(`sync_final_${c.id}`, '') !== prev) { await syncOne(c, prev); setSetting(`sync_final_${c.id}`, prev); }
        if ((c.last_sync_at || 0) + Math.max(5, c.sync_interval_min) * 60000 <= now) await syncOne(c, cur);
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
    const cur = monthKey(Date.now());
    let mk = url.searchParams.get('month') || cur; if (!MK.test(mk) || mk > cur) mk = cur;
    const cp = url.searchParams.get('casino') || 'all';
    const casino = cp === 'all' ? 'all' : Number(cp);
    if (casino !== 'all' && !Number.isInteger(casino)) throw httpErr(400, 'Invalid casino');
    let entries = null, frozen = false, pool = Number(getSetting('prize_pool', '10000'));
    if (casino === 'all' && mk < cur) {
      const snap = q1("SELECT data_json, prize_pool FROM snapshots WHERE month_key=? AND scope='all'", mk);
      if (snap) { entries = JSON.parse(snap.data_json); frozen = true; if (snap.prize_pool != null) pool = snap.prize_pool; }
    }
    if (!entries) entries = standings(mk, casino, 100);
    const casinos = q('SELECT id,name,logo,sync_type,sync_enabled,last_sync_at FROM casinos WHERE active=1 ORDER BY sort,id')
      .map((c) => ({ id: c.id, name: c.name, logo: c.logo, auto: Boolean(c.sync_enabled && c.sync_type === 'json'), lastSyncAt: c.last_sync_at || null }));
    if (q1('SELECT 1 x FROM wagers WHERE casino_id=0 LIMIT 1')) casinos.push({ id: 0, name: 'Manual', logo: '', auto: false, lastSyncAt: null });
    const months = [...new Set([cur, ...q('SELECT DISTINCT month_key m FROM wagers').map((r) => r.m), ...q('SELECT month_key m FROM snapshots').map((r) => r.m)])].sort().reverse();
    const upd = casino === 'all' ? q1('SELECT MAX(updated_at) u FROM wagers WHERE month_key=?', mk) : q1('SELECT MAX(updated_at) u FROM wagers WHERE month_key=? AND casino_id=?', mk, casino);
    sendJson(res, 200, {
      month: mk, current: cur, months, casino, casinos, frozen, updatedAt: upd?.u || null,
      prizePool: pool, prizes: prizeList(), endsAt: mk === cur ? monthEndsAt() : null, entries,
    });
  });
  route('GET', /^\/api\/wager$/, (req, res, m, url) => {
    rateLimit(req, 'wager', 40, 60000);
    const name = (url.searchParams.get('username') || '').trim().toLowerCase().slice(0, 40);
    const casino = Number(url.searchParams.get('casino'));
    if (!name || !Number.isInteger(casino)) throw httpErr(400, 'Choose a casino and enter a username');
    const mk = monthKey(Date.now());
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
    sendJson(res, 200, await syncOne(c));
  });

  /* ---------- admin: wagers import / inspect ---------- */
  route('POST', /^\/api\/admin\/casinos\/(\d+)\/wagers\/import$/, async (req, res, m) => {
    requireAdmin(req); const id = Number(m[1]);
    if (id !== 0 && !casinoById(id)) throw httpErr(404, 'Casino not found');
    const b = await readJson(req, 2 * 1024 * 1024);
    const mk = MK.test(String(b.month || '')) ? b.month : monthKey(Date.now());
    const rows = parseCsv(b.csv);
    if (!rows.length) throw httpErr(400, 'No valid rows found. Use one "username, wagered" pair per line.');
    storeRows(id, mk, rows, b.mode === 'merge' ? 'merge' : 'replace');
    if (id) run('UPDATE casinos SET last_sync_at=?, last_sync_status=?, last_sync_count=? WHERE id=?', Date.now(), 'manual import', rows.length, id);
    sendJson(res, 200, { ok: true, imported: rows.length, month: mk });
  });
  route('GET', /^\/api\/admin\/casinos\/(\d+)\/wagers$/, (req, res, m, url) => {
    requireAdmin(req);
    const mk = MK.test(url.searchParams.get('month') || '') ? url.searchParams.get('month') : monthKey(Date.now());
    sendJson(res, 200, { month: mk, total: q1('SELECT COUNT(*) c, COALESCE(SUM(wagered),0) s FROM wagers WHERE casino_id=? AND month_key=?', Number(m[1]), mk), rows: q('SELECT username, wagered, updated_at FROM wagers WHERE casino_id=? AND month_key=? ORDER BY wagered DESC LIMIT 100', Number(m[1]), mk) });
  });
  route('DELETE', /^\/api\/admin\/casinos\/(\d+)\/wagers$/, (req, res, m, url) => {
    requireAdmin(req);
    const mk = MK.test(url.searchParams.get('month') || '') ? url.searchParams.get('month') : monthKey(Date.now());
    run('DELETE FROM wagers WHERE casino_id=? AND month_key=?', Number(m[1]), mk);
    sendJson(res, 200, { ok: true });
  });

  /* ---------- admin: leaderboard config, snapshots, links ---------- */
  route('GET', /^\/api\/admin\/leaderboard\/config$/, (req, res) => {
    requireAdmin(req);
    sendJson(res, 200, { prizePool: Number(getSetting('prize_pool', '10000')), prizes: prizeList(), autoApproveLinks: getSetting('auto_approve_links', '0') === '1' });
  });
  route('PUT', /^\/api\/admin\/leaderboard\/config$/, async (req, res) => {
    requireAdmin(req); const b = await readJson(req);
    if (Number.isFinite(Number(b.prizePool)) && Number(b.prizePool) >= 0) setSetting('prize_pool', Number(b.prizePool));
    if (Array.isArray(b.prizes)) setSetting('prizes', JSON.stringify(b.prizes.map((p) => String(p).trim().slice(0, 40)).filter(Boolean).slice(0, 100)));
    if (typeof b.autoApproveLinks === 'boolean') setSetting('auto_approve_links', b.autoApproveLinks ? '1' : '0');
    sendJson(res, 200, { ok: true });
  });
  route('GET', /^\/api\/admin\/snapshots$/, (req, res) => {
    requireAdmin(req);
    sendJson(res, 200, { snapshots: q('SELECT id, month_key, scope, created_at, prize_pool, auto, json_array_length(data_json) players FROM snapshots ORDER BY month_key DESC'), months: q('SELECT DISTINCT month_key m FROM wagers ORDER BY m DESC').map((r) => r.m) });
  });
  route('POST', /^\/api\/admin\/snapshots$/, async (req, res) => {
    requireAdmin(req); const b = await readJson(req);
    if (!MK.test(String(b.month || ''))) throw httpErr(400, 'Choose a month');
    if (b.month >= monthKey(Date.now())) throw httpErr(400, 'Only finished months can be archived. The current month is always live.');
    sendJson(res, 200, { ok: true, players: createSnapshot(b.month, 0) });
  });
  route('DELETE', /^\/api\/admin\/snapshots\/(\d+)$/, (req, res, m) => { requireAdmin(req); run('DELETE FROM snapshots WHERE id=?', Number(m[1])); sendJson(res, 200, { ok: true }); });
  route('GET', /^\/api\/admin\/leaderboard\.csv$/, (req, res, m, url) => {
    requireAdmin(req);
    const mk = MK.test(url.searchParams.get('month') || '') ? url.searchParams.get('month') : monthKey(Date.now());
    const cp = url.searchParams.get('casino') || 'all'; const casino = cp === 'all' ? 'all' : Number(cp);
    const cell = (v) => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const rows = standings(mk, casino, 100000);
    const body = ['rank,username,wagered,prize,breakdown', ...rows.map((r) => [r.rank, r.username, r.wagered, r.prize, r.breakdown.map((b) => `${b.casino}: ${b.wagered}`).join(' | ')].map(cell).join(','))].join('\n');
    send(res, 200, body, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="leaderboard-${mk}.csv"`, 'Cache-Control': 'no-store' });
  });
  route('GET', /^\/api\/admin\/links$/, (req, res, m, url) => {
    requireAdmin(req);
    const st = url.searchParams.get('status'); const names = casinoNames(); const mk = monthKey(Date.now());
    const rows = q(`SELECT l.*, u.username kick_name FROM account_links l JOIN users u ON u.id=l.user_id ${st === 'pending' || st === 'approved' ? 'WHERE l.status=?' : ''} ORDER BY (l.status='pending') DESC, l.id DESC LIMIT 300`, ...(st === 'pending' || st === 'approved' ? [st] : []));
    sendJson(res, 200, { links: rows.map((l) => ({ id: l.id, kickName: l.kick_name, casino: names.get(l.casino_id) || 'Unknown', casinoUsername: l.casino_username, status: l.status, createdAt: l.created_at, wagered: linkWager(l, mk).wagered })), pending: q1("SELECT COUNT(*) c FROM account_links WHERE status='pending'").c });
  });
  route('POST', /^\/api\/admin\/links\/(\d+)\/approve$/, (req, res, m) => { requireAdmin(req); run("UPDATE account_links SET status='approved' WHERE id=?", Number(m[1])); sendJson(res, 200, { ok: true }); });
  route('DELETE', /^\/api\/admin\/links\/(\d+)$/, (req, res, m) => { requireAdmin(req); run('DELETE FROM account_links WHERE id=?', Number(m[1])); sendJson(res, 200, { ok: true }); });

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
