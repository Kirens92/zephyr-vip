'use strict';
/**
 * Live status (webhook + 60 s poll), Discord/Telegram notifications, chat bot with commands,
 * keyword (chat) giveaways and the blocklist fed by Kick bans.
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DISCORD_RE = /^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/;
const TG_TOKEN_RE = /^\d{6,12}:[\w-]{30,}$/;
const TG_CHAT_RE = /^(?:-?\d{1,20}|@\w{4,64})$/;
const EVENT_KEYS = ['live', 'giveaway_new', 'giveaway_winner', 'claim_expired', 'reroll', 'prediction', 'hunt'];
const DEFAULT_BOT = { enabled: false, prefix: '!', type: 'bot', commands: { points: true, leaderboard: true, giveaway: true, wager: true, hunt: true }, announce: { live: false, giveaway_new: true, giveaway_ending: true, giveaway_winner: true } };

function install(ctx) {
  const { db, q, q1, run, tx, getSetting, setSetting, route, httpErr, sendJson, readJson, requireAdmin, hooks, env, seal, open, kick, monthKey } = ctx;
  const BRAND = env.BRAND;
  const site = (p = '') => `${env.BASE_URL}${p}`;

  db.exec(`CREATE TABLE IF NOT EXISTS blocked_users(
    id INTEGER PRIMARY KEY, kick_id TEXT, username TEXT NOT NULL, username_lc TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'admin',
    created_at INTEGER NOT NULL, expires_at INTEGER);
  CREATE INDEX IF NOT EXISTS idx_blocked ON blocked_users(kick_id, username_lc);`);

  /* ---------- live status ---------- */
  let live = { live: false, title: '', category: '', viewers: 0, startedAt: null, thumbnail: '', updatedAt: 0 };
  try { live = { ...live, ...(JSON.parse(getSetting('live_state', 'null')) || {}) }; } catch { /* default */ }
  function setLive(p) {
    const was = live.live;
    live = { ...live, ...p, updatedAt: Date.now() };
    setSetting('live_state', JSON.stringify(live));
    if (!was && live.live) hooks.emit('live:start', live);
    if (was && !live.live) hooks.emit('live:end', live);
  }
  hooks.liveState = () => live;
  async function poll() {
    if (!kick.channelRow()) return;
    try {
      const c = (await kick.kickApi('GET', '/public/v1/channels', await kick.broadcasterToken())).data?.[0];
      if (!c) return;
      const st = c.stream || {}; const started = st.start_time && !String(st.start_time).startsWith('0001') ? Date.parse(st.start_time) : null;
      setLive({ live: Boolean(st.is_live), title: c.stream_title || live.title, category: c.category?.name || live.category, viewers: st.is_live ? Number(st.viewer_count) || 0 : 0,
        startedAt: st.is_live ? (started || live.startedAt || Date.now()) : null, thumbnail: st.thumbnail || '' });
      setSetting('live_poll_error', '');
    } catch (e) { setSetting('live_poll_error', e.message.slice(0, 160)); }
  }
  setInterval(poll, 60000).unref(); setTimeout(poll, 8000).unref();
  route('GET', /^\/api\/live$/, (req, res) => {
    const ch = kick.channelPublic();
    sendJson(res, 200, { ...live, stale: Date.now() - live.updatedAt > 10 * 60000 && live.live, channel: ch.slug, url: ch.url, embed: `https://player.kick.com/${encodeURIComponent(ch.slug)}` });
  });
  route('GET', /^\/api\/admin\/live$/, (req, res) => { requireAdmin(req, 'mod'); sendJson(res, 200, { live, pollError: getSetting('live_poll_error', ''), connected: Boolean(kick.channelRow()) }); });

  /* ---------- notifications (Discord / Telegram) ---------- */
  const notifyCfg = () => { try { return JSON.parse(open(getSetting('notify_cfg', '')) || '{}'); } catch { return {}; } };
  const saveNotifyCfg = (c) => setSetting('notify_cfg', seal(JSON.stringify(c)));
  const escHtml = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  async function notify(kind, d) {
    const c = notifyCfg();
    const on = { ...Object.fromEntries(EVENT_KEYS.map((k) => [k, true])), ...(c.events || {}) };
    if (!on[kind]) return;
    const jobs = [];
    if (c.discordUrl && DISCORD_RE.test(c.discordUrl)) {
      jobs.push(fetch(c.discordUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ username: BRAND, embeds: [{ title: d.title, description: d.body, url: d.url, color: 0x8b5cf6 }] }) }));
    }
    if (c.telegramToken && c.telegramChat && TG_TOKEN_RE.test(c.telegramToken) && TG_CHAT_RE.test(String(c.telegramChat))) {
      jobs.push(fetch(`https://api.telegram.org/bot${c.telegramToken}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ chat_id: c.telegramChat, text: `<b>${escHtml(d.title)}</b>\n${escHtml(d.body || '')}\n${d.url || ''}`, parse_mode: 'HTML' }) }));
    }
    const out = await Promise.allSettled(jobs);
    const bad = out.find((r) => r.status === 'rejected');
    setSetting('notify_last_error', bad ? String(bad.reason?.message || bad.reason).slice(0, 160) : '');
    return out.length;
  }
  ctx.notify = notify;
  route('GET', /^\/api\/admin\/notify$/, (req, res) => {
    requireAdmin(req); const c = notifyCfg();
    sendJson(res, 200, { discordSet: Boolean(c.discordUrl), telegramSet: Boolean(c.telegramToken), telegramChat: c.telegramChat || '', events: { ...Object.fromEntries(EVENT_KEYS.map((k) => [k, true])), ...(c.events || {}) }, lastError: getSetting('notify_last_error', '') });
  });
  route('PUT', /^\/api\/admin\/notify$/, async (req, res) => {
    requireAdmin(req); const b = await readJson(req, 8192); const c = notifyCfg();
    if (b.clearDiscord) delete c.discordUrl;
    else if (b.discordUrl) { if (!DISCORD_RE.test(String(b.discordUrl).trim())) throw httpErr(400, 'That does not look like a Discord webhook URL (https://discord.com/api/webhooks/...)'); c.discordUrl = String(b.discordUrl).trim(); }
    if (b.clearTelegram) { delete c.telegramToken; delete c.telegramChat; } else {
      if (b.telegramToken) { if (!TG_TOKEN_RE.test(String(b.telegramToken).trim())) throw httpErr(400, 'Invalid Telegram bot token'); c.telegramToken = String(b.telegramToken).trim(); }
      if (b.telegramChat) { if (!TG_CHAT_RE.test(String(b.telegramChat).trim())) throw httpErr(400, 'Invalid Telegram chat id (a number or @channelname)'); c.telegramChat = String(b.telegramChat).trim(); }
    }
    if (b.events && typeof b.events === 'object') c.events = Object.fromEntries(EVENT_KEYS.map((k) => [k, b.events[k] !== false]));
    saveNotifyCfg(c); sendJson(res, 200, { ok: true });
  });
  route('POST', /^\/api\/admin\/notify\/test$/, async (req, res) => {
    requireAdmin(req);
    const n = await notify('live', { title: `${BRAND} test notification`, body: 'Notifications are working.', url: site('/') });
    sendJson(res, 200, { ok: !getSetting('notify_last_error', ''), targets: n || 0, error: getSetting('notify_last_error', '') });
  });

  /* ---------- chat bot ---------- */
  const botCfg = () => { let c = {}; try { c = JSON.parse(getSetting('bot_cfg', '{}')); } catch { /* default */ } return { ...DEFAULT_BOT, ...c, commands: { ...DEFAULT_BOT.commands, ...(c.commands || {}) }, announce: { ...DEFAULT_BOT.announce, ...(c.announce || {}) } }; };
  const queue = []; let draining = false, lastSent = 0;
  async function sendChat(text) {
    const cfg = botCfg(); const row = kick.channelRow();
    if (!row) throw new Error('channel is not connected');
    if (!String(row.scopes || '').includes('chat:write')) throw new Error('the chat:write permission is missing, reconnect the channel in the admin panel');
    await kick.kickApi('POST', '/public/v1/chat', await kick.broadcasterToken(), { content: String(text).slice(0, 480), type: cfg.type === 'user' ? 'user' : 'bot', broadcaster_user_id: Number(row.broadcaster_id) });
  }
  async function drain() {
    draining = true;
    while (queue.length) {
      const wait = Math.max(0, lastSent + 2500 - Date.now()); if (wait) await sleep(wait);
      try { await sendChat(queue.shift()); setSetting('bot_last_error', ''); } catch (e) { setSetting('bot_last_error', e.message.slice(0, 200)); }
      lastSent = Date.now();
    }
    draining = false;
  }
  function say(text, { force = false } = {}) {
    if (!force && !botCfg().enabled) return;
    if (queue.length >= 20) return;
    queue.push(text); if (!draining) drain();
  }
  const left = (ms) => { const m = Math.max(0, Math.round(ms / 60000)); return m >= 1440 ? `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h` : m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; };
  const money = (n) => `$${Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  const person = (p) => (p && !p.is_anonymous && p.user_id != null && p.username ? { id: String(p.user_id), name: String(p.username) } : null);
  const cool = new Map();
  const cooled = (key, ms) => { const now = Date.now(); if (now - (cool.get(key) || 0) < ms) return false; cool.set(key, now); if (cool.size > 5000) cool.clear(); return true; };

  function command(s, text) {
    const cfg = botCfg(); if (!cfg.enabled || !text.startsWith(cfg.prefix)) return;
    const [raw, ...args] = text.slice(cfg.prefix.length).trim().split(/\s+/);
    const cmd = (raw || '').toLowerCase();
    const allowed = { points: 'points', point: 'points', pts: 'points', leaderboard: 'leaderboard', top: 'leaderboard', lb: 'leaderboard', giveaway: 'giveaway', ga: 'giveaway', wager: 'wager', hunt: 'hunt' }[cmd];
    if (!allowed || !cfg.commands[allowed] || !cooled(`${s.id}:${allowed}`, 15000)) return;
    const mk = monthKey(Date.now());
    if (allowed === 'points') {
      const target = (args[0] || '').replace(/^@/, '');
      const row = target ? kick.pointsRow(null, target, false) : kick.pointsRow(s.id, s.name, false);
      const bal = row?.balance ?? 0; const rank = row ? q1('SELECT COUNT(*)+1 r FROM points WHERE balance>?', row.balance).r : null;
      say(`@${s.name} ${target ? `${target} has` : 'you have'} ${bal.toLocaleString('en-US')} points${rank ? ` (rank #${rank})` : ''}. See your profile: ${site('/profile')}`);
    } else if (allowed === 'leaderboard') {
      const top = ctx.casino.standings(mk, 'all', 3);
      say(top.length ? `Top ${top.length} this month: ${top.map((e) => `${e.rank}. ${e.username} ${money(e.wagered)}`).join(' | ')} - ${site('/leaderboard')}` : `The leaderboard is still empty this month - ${site('/leaderboard')}`);
    } else if (allowed === 'giveaway') {
      const g = q1("SELECT * FROM giveaways WHERE status='open' AND ends_at>? ORDER BY ends_at LIMIT 1", Date.now());
      say(!g ? 'No active giveaway right now.' : g.kind === 'keyword' ? `Giveaway: ${g.prize} - type ${g.keyword} in chat to enter! Ends in ${left(g.ends_at - Date.now())}.` : `Giveaway: ${g.prize} - join at ${site('/giveaways')}. Ends in ${left(g.ends_at - Date.now())}.`);
    } else if (allowed === 'wager') {
      const u = q1('SELECT * FROM users WHERE kick_id=?', s.id);
      say(u ? `@${s.name} you have wagered ${money(ctx.casino.linkedWager(u.id, mk))} this month through your linked casino accounts.` : `@${s.name} sign in at ${site('/profile')} and link your casino account to see your wager.`);
    } else if (allowed === 'hunt') {
      const t = ctx.engage?.huntSummary?.();
      say(t || 'There is no bonus hunt running right now.');
    }
  }

  /* ---------- keyword giveaways + blocklist ---------- */
  function ensureUser(id, name) {
    let u = q1('SELECT * FROM users WHERE kick_id=?', id);
    if (!u) { run('INSERT INTO users(kick_id,username,avatar,created_at) VALUES(?,?,NULL,?)', id, name, Date.now()); u = q1('SELECT * FROM users WHERE kick_id=?', id); }
    else if (u.username !== name) { try { run('UPDATE users SET username=? WHERE id=?', name, u.id); u.username = name; } catch { /* keep */ } }
    return u;
  }
  function keywordEntry(s, text) {
    const lc = text.trim().toLowerCase(); if (!lc || lc.length > 60) return;
    for (const g of q("SELECT * FROM giveaways WHERE status='open' AND kind='keyword' AND ends_at>?", Date.now())) {
      if (lc !== g.keyword) continue;
      const u = ensureUser(s.id, s.name);
      if (hooks.isBlocked(u) || ctx.wonThisMonth(u.id, monthKey(Date.now())) || q1('SELECT 1 x FROM entries WHERE giveaway_id=? AND user_id=?', g.id, u.id)) continue;
      try { hooks.entryCheck(u, g); } catch { continue; }
      run("INSERT INTO entries(giveaway_id,user_id,created_at,source) VALUES(?,?,?,'chat')", g.id, u.id, Date.now());
      hooks.emit('join', u, g.id);
    }
  }
  hooks.isBlocked = (u) => Boolean(u && q1('SELECT 1 x FROM blocked_users WHERE (kick_id=? OR username_lc=?) AND (expires_at IS NULL OR expires_at>?)', String(u.kick_id), String(u.username || '').toLowerCase(), Date.now()));

  hooks.on('kick:event', (type, b) => {
    if (type === 'livestream.status.updated') setLive({ live: Boolean(b.is_live), title: b.title || live.title, startedAt: b.is_live ? (Date.parse(b.started_at) || Date.now()) : null, viewers: b.is_live ? live.viewers : 0 });
    else if (type === 'livestream.metadata.updated') setLive({ title: b.metadata?.title || live.title, category: b.metadata?.category?.name || live.category });
    else if (type === 'moderation.banned') {
      const u = person(b.banned_user); if (!u) return;
      const exp = b.metadata?.expires_at ? Date.parse(b.metadata.expires_at) : null;
      run("INSERT INTO blocked_users(kick_id,username,username_lc,reason,source,created_at,expires_at) VALUES(?,?,?,?,'kick',?,?)", u.id, u.name, u.name.toLowerCase(), String(b.metadata?.reason || '').slice(0, 200), Date.now(), Number.isFinite(exp) ? exp : null);
    } else if (type === 'chat.message.sent') {
      const s = person(b.sender); const text = String(b.content || '');
      if (!s || !text) return;
      const row = kick.channelRow();
      if (row && s.id === String(row.broadcaster_id) && botCfg().type === 'user') return; // avoid answering our own messages
      keywordEntry(s, text); command(s, text);
    }
  });

  /* ---------- announcements ---------- */
  hooks.on('live:start', (l) => {
    const ch = kick.channelPublic();
    notify('live', { title: `${BRAND} is live now`, body: `${l.title || 'Stream started'}${l.category ? ` | ${l.category}` : ''}`, url: ch.url });
    if (botCfg().announce.live) say(`${BRAND} is live! Giveaways and leaderboard: ${site('/')}`);
  });
  hooks.on('giveaway:new', (id) => {
    const g = q1('SELECT * FROM giveaways WHERE id=?', id); if (!g) return;
    notify('giveaway_new', { title: `New giveaway: ${g.title}`, body: `Prize: ${g.prize}. Ends ${new Date(g.ends_at).toUTCString()}.${g.kind === 'keyword' ? ` Type "${g.keyword}" in chat to enter.` : ''}`, url: site('/giveaways') });
    if (botCfg().announce.giveaway_new) say(g.kind === 'keyword' ? `New giveaway: ${g.prize}! Type ${g.keyword} in chat to enter. Ends in ${left(g.ends_at - Date.now())}.` : `New giveaway: ${g.prize}! Join at ${site('/giveaways')} - ends in ${left(g.ends_at - Date.now())}.`);
  });
  hooks.on('giveaway:ending', (id) => {
    const g = q1('SELECT * FROM giveaways WHERE id=?', id); if (!g) return;
    if (botCfg().announce.giveaway_ending) say(g.kind === 'keyword' ? `Last call! ${g.prize} giveaway ends in about 5 minutes. Type ${g.keyword} to enter.` : `Last call! ${g.prize} giveaway ends in about 5 minutes: ${site('/giveaways')}`);
  });
  hooks.on('draw', (id, out) => {
    if (out.status !== 'drawn') return;
    const g = q1('SELECT * FROM giveaways WHERE id=?', id);
    notify('giveaway_winner', { title: `Winner: ${out.winner}`, body: `${g.title} (${g.prize}). Check the proof yourself.`, url: site(`/verify/${id}`) });
    if (botCfg().announce.giveaway_winner) say(`Congratulations ${out.winner}! You won ${g.prize} in "${g.title}". Verify the draw: ${site(`/verify/${id}`)}`);
  });
  hooks.on('claim:expired', (id) => { const g = q1('SELECT g.title, g.prize, u.username FROM giveaways g LEFT JOIN users u ON u.id=g.winner_user_id WHERE g.id=?', id); if (g) notify('claim_expired', { title: 'Prize not claimed in time', body: `${g.title} (${g.prize}): ${g.username || 'winner'} did not claim. Re-roll it in the admin panel.`, url: site('/admin') }); });
  hooks.on('reroll', (id, out) => { const g = q1('SELECT * FROM giveaways WHERE id=?', id); if (g) { notify('reroll', { title: `New winner after re-roll: ${out.winner}`, body: `${g.title} (${g.prize}). Proof: re-roll #${out.n}.`, url: site(`/verify/${id}`) }); say(`New winner for "${g.title}": ${out.winner}! Proof: ${site(`/verify/${id}`)}`); } });

  /* ---------- admin: bot + blocklist ---------- */
  route('GET', /^\/api\/admin\/bot$/, (req, res) => {
    requireAdmin(req); const row = kick.channelRow();
    sendJson(res, 200, { cfg: botCfg(), connected: Boolean(row), canWrite: Boolean(row && String(row.scopes || '').includes('chat:write')), lastError: getSetting('bot_last_error', ''), scopes: row?.scopes || '' });
  });
  route('PUT', /^\/api\/admin\/bot$/, async (req, res) => {
    requireAdmin(req); const b = await readJson(req, 4096); const c = botCfg();
    const bools = (src, base) => Object.fromEntries(Object.keys(base).map((k) => [k, src && typeof src[k] === 'boolean' ? src[k] : base[k]]));
    const prefix = String(b.prefix ?? c.prefix).trim();
    const next = { enabled: typeof b.enabled === 'boolean' ? b.enabled : c.enabled, prefix: /^[!?.$%~+\-]$/.test(prefix) ? prefix : c.prefix, type: b.type === 'user' ? 'user' : 'bot', commands: bools(b.commands, c.commands), announce: bools(b.announce, c.announce) };
    setSetting('bot_cfg', JSON.stringify(next)); sendJson(res, 200, { ok: true, cfg: next });
  });
  route('POST', /^\/api\/admin\/bot\/say$/, async (req, res) => {
    requireAdmin(req); const b = await readJson(req, 2048);
    try { await sendChat(String(b.text || 'Bot test message').slice(0, 300)); sendJson(res, 200, { ok: true }); } catch (e) { sendJson(res, 200, { ok: false, error: e.message }); }
  });
  route('GET', /^\/api\/admin\/blocked$/, (req, res) => {
    requireAdmin(req, 'mod');
    sendJson(res, 200, { blocked: q('SELECT id, username, reason, source, created_at, expires_at FROM blocked_users ORDER BY id DESC LIMIT 300') });
  });
  route('POST', /^\/api\/admin\/blocked$/, async (req, res) => {
    requireAdmin(req, 'mod'); const b = await readJson(req, 2048);
    const name = String(b.username || '').trim();
    if (!/^[A-Za-z0-9_\-]{2,40}$/.test(name)) throw httpErr(400, 'Enter a Kick username');
    const u = q1('SELECT kick_id FROM users WHERE lower(username)=lower(?)', name);
    run("INSERT INTO blocked_users(kick_id,username,username_lc,reason,source,created_at) VALUES(?,?,?,?,'admin',?)", u ? u.kick_id : null, name, name.toLowerCase(), String(b.reason || '').slice(0, 200), Date.now());
    sendJson(res, 201, { ok: true });
  });
  route('DELETE', /^\/api\/admin\/blocked\/(\d+)$/, (req, res, m) => { requireAdmin(req, 'mod'); run('DELETE FROM blocked_users WHERE id=?', Number(m[1])); sendJson(res, 200, { ok: true }); });
  ctx.live = { say, notify, setLive, ensureUser };
}
module.exports = { install };
