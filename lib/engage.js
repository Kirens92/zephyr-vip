'use strict';
/**
 * Viewer engagement: points shop, supporters, bonus hunts + big wins, predictions (points only, never money),
 * VIP tiers + badges (tier weight feeds weighted giveaways), referrals and Kick channel-reward mapping.
 */
const DEFAULT_TIERS = [{ name: 'Bronze', min: 0, weight: 1 }, { name: 'Silver', min: 1000, weight: 2 }, { name: 'Gold', min: 5000, weight: 3 }, { name: 'Platinum', min: 15000, weight: 4 }, { name: 'Diamond', min: 40000, weight: 5 }];
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

function install(ctx) {
  const { db, q, q1, run, tx, getSetting, setSetting, route, httpErr, send, sendJson, readJson, requireAdmin, requireUser, currentUser, rateLimit, hooks, env, kick, cookie, parseCookies, rnd } = ctx;

  db.exec(`
CREATE TABLE IF NOT EXISTS shop_items(id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', cost INTEGER NOT NULL, stock INTEGER, per_user INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS shop_orders(id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL, user_id INTEGER NOT NULL, cost INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS supporters(id INTEGER PRIMARY KEY, kick_id TEXT UNIQUE, username TEXT NOT NULL, username_lc TEXT NOT NULL UNIQUE, kicks INTEGER NOT NULL DEFAULT 0,
  subs_gifted INTEGER NOT NULL DEFAULT 0, subs_new INTEGER NOT NULL DEFAULT 0, subs_renew INTEGER NOT NULL DEFAULT 0, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS hunts(id INTEGER PRIMARY KEY, title TEXT NOT NULL, currency TEXT NOT NULL DEFAULT '$', start_balance REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active',
  notes TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, ended_at INTEGER);
CREATE TABLE IF NOT EXISTS hunt_bonuses(id INTEGER PRIMARY KEY, hunt_id INTEGER NOT NULL, pos INTEGER NOT NULL, game TEXT NOT NULL, bet REAL NOT NULL DEFAULT 0, win REAL, opened_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_hunt_bonuses ON hunt_bonuses(hunt_id, pos);
CREATE TABLE IF NOT EXISTS providers(id INTEGER PRIMARY KEY, name TEXT NOT NULL, name_lc TEXT NOT NULL UNIQUE, logo TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS slots(id INTEGER PRIMARY KEY, name TEXT NOT NULL, name_lc TEXT NOT NULL UNIQUE, provider_id INTEGER, cover TEXT NOT NULL DEFAULT '', rtp REAL, volatility TEXT NOT NULL DEFAULT '', max_win TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS big_wins(id INTEGER PRIMARY KEY, game TEXT NOT NULL, bet REAL NOT NULL, win REAL NOT NULL, multiplier REAL NOT NULL, casino_id INTEGER,
  clip_url TEXT NOT NULL DEFAULT '', date TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS predictions(id INTEGER PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', hunt_id INTEGER, unit TEXT NOT NULL DEFAULT '', closes_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', answer REAL, prizes_json TEXT NOT NULL DEFAULT '[]', resolved_at INTEGER, winners_json TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS prediction_entries(id INTEGER PRIMARY KEY, prediction_id INTEGER NOT NULL, user_id INTEGER NOT NULL, guess REAL NOT NULL, created_at INTEGER NOT NULL, UNIQUE(prediction_id, user_id));
CREATE TABLE IF NOT EXISTS referrals(id INTEGER PRIMARY KEY, referrer_id INTEGER NOT NULL, referred_id INTEGER NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL, rewarded_at INTEGER);
CREATE TABLE IF NOT EXISTS reward_redemptions(id TEXT PRIMARY KEY, title TEXT, cost INTEGER, username TEXT, status TEXT, ts INTEGER, points INTEGER NOT NULL DEFAULT 0);
`);
  const money = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
  const sum = (a, f) => a.reduce((s, x) => s + (f(x) || 0), 0);
  const existingPoints = (u) => kick.pointsRow(u.kick_id, u.username, false);

  /* ---------- tiers + badges ---------- */
  const tiers = () => { try { const t = JSON.parse(getSetting('tiers', 'null')); if (Array.isArray(t) && t.length) return [...t].sort((a, b) => a.min - b.min); } catch { /* default */ } return DEFAULT_TIERS; };
  function tierInfo(lifetime) {
    const ts = tiers(); let cur = ts[0]; for (const t of ts) if (lifetime >= t.min) cur = t;
    const next = ts.find((t) => t.min > lifetime);
    return { name: cur.name, weight: cur.weight, lifetime, next: next ? { name: next.name, min: next.min } : null, progress: next ? Math.min(100, Math.round(((lifetime - cur.min) / (next.min - cur.min)) * 100)) : 100 };
  }
  hooks.weightFor = (u) => tierInfo(existingPoints(u)?.lifetime || 0).weight;
  function badgesFor(u) {
    const p = existingPoints(u); const lifetime = p?.lifetime || 0;
    const entries = q1('SELECT COUNT(*) c FROM entries WHERE user_id=?', u.id).c;
    const sup = q1('SELECT * FROM supporters WHERE kick_id=? OR username_lc=?', String(u.kick_id), u.username.toLowerCase());
    return [
      { key: 'follower', label: 'Follower', hint: 'Follow the channel on Kick', ok: kick.followEnforced() ? kick.isFollower(u) : false },
      { key: 'first-entry', label: 'First entry', hint: 'Enter a giveaway', ok: entries >= 1 },
      { key: 'regular', label: 'Regular', hint: 'Enter 10 giveaways', ok: entries >= 10 },
      { key: 'winner', label: 'Winner', hint: 'Win a giveaway', ok: Boolean(q1("SELECT 1 x FROM giveaways WHERE winner_user_id=? AND status='drawn'", u.id)) },
      { key: 'linked', label: 'Verified player', hint: 'Link a casino account', ok: Boolean(q1("SELECT 1 x FROM account_links WHERE user_id=? AND status='approved'", u.id)) },
      { key: 'supporter', label: 'Supporter', hint: 'Subscribe, gift subs or send KICKs', ok: Boolean(sup && (sup.kicks + sup.subs_gifted + sup.subs_new + sup.subs_renew) > 0) },
      { key: 'referrer', label: 'Recruiter', hint: 'Bring a friend who enters a giveaway', ok: Boolean(q1("SELECT 1 x FROM referrals WHERE referrer_id=? AND status='rewarded'", u.id)) },
      { key: 'oracle', label: 'Oracle', hint: 'Win a prediction', ok: Boolean(p && q1("SELECT 1 x FROM point_log WHERE points_id=? AND reason='prediction'", p.id)) },
      { key: 'veteran', label: 'Veteran', hint: 'Earn 5,000 points', ok: lifetime >= 5000 },
    ];
  }
  route('GET', /^\/api\/admin\/tiers$/, (req, res) => { requireAdmin(req); sendJson(res, 200, { tiers: tiers() }); });
  route('PUT', /^\/api\/admin\/tiers$/, async (req, res) => {
    requireAdmin(req); const b = await readJson(req, 8192);
    const list = String(b.text || '').split(/\r?\n/).map((l) => l.split(',').map((x) => x.trim())).filter((a) => a[0])
      .map(([name, min, weight]) => ({ name: name.slice(0, 30), min: Math.max(0, Math.trunc(num(min))), weight: Math.max(1, Math.min(100, Math.trunc(num(weight, 1)))) })).slice(0, 12);
    if (!list.length || list.every((t) => t.min > 0)) throw httpErr(400, 'Add at least one tier starting at 0 points');
    setSetting('tiers', JSON.stringify(list)); sendJson(res, 200, { ok: true, tiers: list });
  });

  /* ---------- referrals ---------- */
  function refCode(u) {
    if (u.ref_code) return u.ref_code;
    for (let i = 0; i < 8; i++) { const c = rnd(6).replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase().padEnd(6, 'X'); try { run('UPDATE users SET ref_code=? WHERE id=?', c, u.id); return c; } catch { /* collision */ } }
    return null;
  }
  hooks.referral = (req, res, code) => {
    const u = q1('SELECT id FROM users WHERE ref_code=?', code.toUpperCase());
    send(res, 302, '', { Location: '/', 'Cache-Control': 'no-store', ...(u ? { 'Set-Cookie': cookie('ref', code.toUpperCase(), 90 * 86400) } : {}) });
  };
  hooks.afterLogin = (req, user, isNew) => {
    const ref = parseCookies(req).ref; if (!ref) return [];
    if (isNew) { const r = q1('SELECT id FROM users WHERE ref_code=?', ref); if (r && r.id !== user.id) run('INSERT OR IGNORE INTO referrals(referrer_id,referred_id,created_at) VALUES(?,?,?)', r.id, user.id, Date.now()); }
    return [cookie('ref', '', 0)];
  };
  hooks.on('join', (user) => {
    const r = q1("SELECT * FROM referrals WHERE referred_id=? AND status='pending'", user.id); if (!r) return;
    const R = kick.rules(); const referrer = q1('SELECT * FROM users WHERE id=?', r.referrer_id); if (!referrer) return;
    run("UPDATE referrals SET status='rewarded', rewarded_at=? WHERE id=?", Date.now(), r.id);
    if (R.referral > 0 && q1("SELECT COUNT(*) c FROM referrals WHERE referrer_id=? AND status='rewarded'", referrer.id).c <= (R.referralCap || 50)) kick.award(referrer.kick_id, referrer.username, R.referral, 'referral', `ref${user.id}`);
  });

  /* ---------- profile extras ---------- */
  route('GET', /^\/api\/me\/engage$/, (req, res) => {
    const me = requireUser(req); const R = kick.rules(); const code = refCode(me);
    sendJson(res, 200, {
      tier: tierInfo(existingPoints(me)?.lifetime || 0), badges: badgesFor(me), promoOptOut: Boolean(me.promo_optout),
      referral: { code, link: `${env.BASE_URL}/r/${code}`, total: q1('SELECT COUNT(*) c FROM referrals WHERE referrer_id=?', me.id).c, rewarded: q1("SELECT COUNT(*) c FROM referrals WHERE referrer_id=? AND status='rewarded'", me.id).c, reward: R.referral, cap: R.referralCap },
      orders: q(`SELECT o.id, o.cost, o.status, o.note, o.created_at, i.name FROM shop_orders o JOIN shop_items i ON i.id=o.item_id WHERE o.user_id=? ORDER BY o.id DESC LIMIT 10`, me.id),
      tiers: tiers(),
    });
  });

  /* ---------- shop ---------- */
  route('GET', /^\/api\/shop$/, (req, res) => {
    const me = currentUser(req);
    const items = q("SELECT id, name, description, cost, stock, per_user FROM shop_items WHERE active=1 ORDER BY sort, cost").map((i) => ({ ...i, left: i.stock, mine: me ? q1("SELECT COUNT(*) c FROM shop_orders WHERE item_id=? AND user_id=? AND status<>'refunded'", i.id, me.id).c : 0 }));
    sendJson(res, 200, { items, points: me ? (existingPoints(me)?.balance || 0) : null });
  });
  route('POST', /^\/api\/shop\/(\d+)\/buy$/, (req, res, m) => {
    rateLimit(req, 'shop', 20, 60000); const me = requireUser(req);
    if (hooks.isBlocked(me)) throw httpErr(403, 'You are not eligible for rewards on this channel.', 'BLOCKED');
    const out = tx(() => {
      const it = q1('SELECT * FROM shop_items WHERE id=? AND active=1', Number(m[1])); if (!it) throw httpErr(404, 'Item not found');
      if (it.stock !== null && it.stock <= 0) throw httpErr(409, 'Sold out');
      if (it.per_user > 0 && q1("SELECT COUNT(*) c FROM shop_orders WHERE item_id=? AND user_id=? AND status<>'refunded'", it.id, me.id).c >= it.per_user) throw httpErr(409, `Limit reached (${it.per_user} per person)`);
      const p = existingPoints(me); if (!p || p.balance < it.cost) throw httpErr(402, `You need ${it.cost.toLocaleString('en-US')} points (you have ${(p?.balance || 0).toLocaleString('en-US')})`, 'NOT_ENOUGH_POINTS');
      const id = Number(run('INSERT INTO shop_orders(item_id,user_id,cost,created_at) VALUES(?,?,?,?)', it.id, me.id, it.cost, Date.now()).lastInsertRowid);
      kick.awardRaw(me.kick_id, me.username, -it.cost, 'shop', `order${id}`);
      if (it.stock !== null) run('UPDATE shop_items SET stock=stock-1 WHERE id=?', it.id);
      return { id, balance: existingPoints(me).balance, item: it.name };
    });
    hooks.emit('shop:order', out.id);
    sendJson(res, 200, out);
  });
  route('GET', /^\/api\/admin\/shop$/, (req, res) => {
    requireAdmin(req, 'mod');
    sendJson(res, 200, {
      items: q('SELECT * FROM shop_items ORDER BY sort, id'),
      orders: q(`SELECT o.id, o.cost, o.status, o.note, o.created_at, i.name item, u.username FROM shop_orders o JOIN shop_items i ON i.id=o.item_id JOIN users u ON u.id=o.user_id
                 ORDER BY (o.status='pending') DESC, o.id DESC LIMIT 200`),
    });
  });
  const itemBody = (b) => {
    const name = String(b.name || '').trim().slice(0, 80); const cost = Math.trunc(num(b.cost));
    if (!name || cost < 1) throw httpErr(400, 'Name and a cost of at least 1 point are required');
    return { name, description: String(b.description || '').trim().slice(0, 300), cost, stock: b.stock === '' || b.stock == null ? null : Math.max(0, Math.trunc(num(b.stock))), per_user: Math.max(0, Math.trunc(num(b.perUser))), active: b.active === false ? 0 : 1, sort: Math.trunc(num(b.sort)) };
  };
  route('POST', /^\/api\/admin\/shop\/items$/, async (req, res) => {
    requireAdmin(req, 'mod'); const i = itemBody(await readJson(req, 4096));
    sendJson(res, 201, { id: Number(run('INSERT INTO shop_items(name,description,cost,stock,per_user,active,sort,created_at) VALUES(?,?,?,?,?,?,?,?)', i.name, i.description, i.cost, i.stock, i.per_user, i.active, i.sort, Date.now()).lastInsertRowid) });
  });
  route('PUT', /^\/api\/admin\/shop\/items\/(\d+)$/, async (req, res, m) => {
    requireAdmin(req, 'mod'); const i = itemBody(await readJson(req, 4096));
    run('UPDATE shop_items SET name=?, description=?, cost=?, stock=?, per_user=?, active=?, sort=? WHERE id=?', i.name, i.description, i.cost, i.stock, i.per_user, i.active, i.sort, Number(m[1])); sendJson(res, 200, { ok: true });
  });
  route('DELETE', /^\/api\/admin\/shop\/items\/(\d+)$/, (req, res, m) => {
    requireAdmin(req, 'mod');
    if (q1('SELECT 1 x FROM shop_orders WHERE item_id=?', Number(m[1]))) { run('UPDATE shop_items SET active=0 WHERE id=?', Number(m[1])); return sendJson(res, 200, { ok: true, hidden: true }); }
    run('DELETE FROM shop_items WHERE id=?', Number(m[1])); sendJson(res, 200, { ok: true });
  });
  route('POST', /^\/api\/admin\/shop\/orders\/(\d+)\/(fulfil|refund)$/, async (req, res, m) => {
    requireAdmin(req, 'mod'); const b = await readJson(req, 2048);
    tx(() => {
      const o = q1("SELECT o.*, u.kick_id, u.username FROM shop_orders o JOIN users u ON u.id=o.user_id WHERE o.id=? AND o.status='pending'", Number(m[1]));
      if (!o) throw httpErr(409, 'This order is not pending');
      if (m[2] === 'refund') { kick.awardRaw(o.kick_id, o.username, o.cost, 'shop-refund', `order${o.id}`); run('UPDATE shop_items SET stock=stock+1 WHERE id=? AND stock IS NOT NULL', o.item_id); }
      run('UPDATE shop_orders SET status=?, note=?, updated_at=? WHERE id=?', m[2] === 'refund' ? 'refunded' : 'fulfilled', String(b.note || '').slice(0, 200), Date.now(), o.id);
    });
    sendJson(res, 200, { ok: true });
  });

  /* ---------- Kick channel rewards -> points ---------- */
  const rewardMap = () => { try { const m = JSON.parse(getSetting('reward_points', '{}')); return m && typeof m === 'object' ? m : {}; } catch { return {}; } };
  route('GET', /^\/api\/admin\/rewards-map$/, (req, res) => {
    requireAdmin(req);
    sendJson(res, 200, { map: rewardMap(), recent: q('SELECT title, cost, username, status, ts, points FROM reward_redemptions ORDER BY ts DESC LIMIT 30') });
  });
  route('PUT', /^\/api\/admin\/rewards-map$/, async (req, res) => {
    requireAdmin(req); const b = await readJson(req, 8192); const out = {};
    for (const line of String(b.text || '').split(/\r?\n/)) { const [t, p] = line.split('=').map((x) => x.trim()); const n = Math.trunc(num(p)); if (t && n > 0) out[t.toLowerCase().slice(0, 100)] = n; }
    setSetting('reward_points', JSON.stringify(out)); sendJson(res, 200, { ok: true, map: out });
  });

  /* ---------- supporters ---------- */
  function supporter(id, name) {
    const lc = String(name).toLowerCase(); let s = q1('SELECT * FROM supporters WHERE kick_id=?', String(id)) || q1('SELECT * FROM supporters WHERE username_lc=?', lc);
    if (!s) { run('INSERT INTO supporters(kick_id,username,username_lc,updated_at) VALUES(?,?,?,?)', String(id), name, lc, Date.now()); s = q1('SELECT * FROM supporters WHERE kick_id=?', String(id)); }
    return s;
  }
  const person = (p) => (p && !p.is_anonymous && p.user_id != null && p.username ? { id: String(p.user_id), name: String(p.username) } : null);
  hooks.on('kick:event', (type, b, msgId) => {
    const bump = (p, col, n) => { const s = supporter(p.id, p.name); run(`UPDATE supporters SET ${col}=${col}+?, updated_at=? WHERE id=?`, n, Date.now(), s.id); };
    if (type === 'kicks.gifted') { const s = person(b.sender); const a = Math.trunc(num(b?.gift?.amount)); if (s && a > 0) bump(s, 'kicks', a); }
    else if (type === 'channel.subscription.gifts') { const g = person(b.gifter); if (g) bump(g, 'subs_gifted', Array.isArray(b.giftees) ? b.giftees.length : 1); }
    else if (type === 'channel.subscription.new') { const s = person(b.subscriber); if (s) bump(s, 'subs_new', 1); }
    else if (type === 'channel.subscription.renewal') { const s = person(b.subscriber); if (s) bump(s, 'subs_renew', 1); }
    else if (type === 'channel.reward.redemption.updated') {
      const r = person(b.redeemer); const title = String(b?.reward?.title || ''); if (!r || !b.id) return;
      const pts = rewardMap()[title.toLowerCase()] || 0;
      const had = q1('SELECT * FROM reward_redemptions WHERE id=?', String(b.id));
      run('INSERT INTO reward_redemptions(id,title,cost,username,status,ts,points) VALUES(?,?,?,?,?,?,0) ON CONFLICT(id) DO UPDATE SET status=excluded.status, ts=excluded.ts', String(b.id), title.slice(0, 100), Math.trunc(num(b?.reward?.cost)), r.name, String(b.status || ''), Date.now());
      if (b.status === 'accepted' && pts > 0 && !(had && had.points)) { kick.award(r.id, r.name, pts, 'reward', String(b.id)); run('UPDATE reward_redemptions SET points=? WHERE id=?', pts, String(b.id)); }
    }
  });
  async function pullKicksLeaderboard() {
    if (!kick.channelRow() || !String(kick.channelRow().scopes || '').includes('kicks:read')) return;
    try {
      const j = await kick.kickApi('GET', '/public/v1/kicks/leaderboard?top=20', await kick.broadcasterToken());
      setSetting('kicks_lb', JSON.stringify({ at: Date.now(), data: j.data || {} }));
    } catch (e) { setSetting('kicks_lb_error', e.message.slice(0, 120)); }
  }
  setInterval(pullKicksLeaderboard, 30 * 60000).unref(); setTimeout(pullKicksLeaderboard, 15000).unref();
  route('GET', /^\/api\/community$/, (req, res) => {
    let kicks = null; try { kicks = JSON.parse(getSetting('kicks_lb', 'null')); } catch { /* none */ }
    const pick = (a) => (a || []).slice(0, 10).map((e) => ({ rank: e.rank, username: e.username, amount: e.gifted_amount }));
    sendJson(res, 200, {
      points: q('SELECT username, balance, lifetime FROM points WHERE balance>0 ORDER BY balance DESC LIMIT 10').map((p, i) => ({ rank: i + 1, ...p, tier: tierInfo(p.lifetime).name })),
      kicks: kicks ? { at: kicks.at, week: pick(kicks.data.week), month: pick(kicks.data.month), lifetime: pick(kicks.data.lifetime) } : null,
      gifters: q('SELECT username, subs_gifted n FROM supporters WHERE subs_gifted>0 ORDER BY subs_gifted DESC LIMIT 10'),
      subscribers: q('SELECT username, (subs_new+subs_renew) n FROM supporters WHERE subs_new+subs_renew>0 ORDER BY (subs_new+subs_renew) DESC LIMIT 10'),
      kicksLocal: q('SELECT username, kicks n FROM supporters WHERE kicks>0 ORDER BY kicks DESC LIMIT 10'),
    });
  });

  /* ---------- hunts ---------- */
  function huntStats(h, bonuses) {
    const opened = bonuses.filter((b) => b.win != null);
    const totalBet = sum(bonuses, (b) => b.bet), openedBet = sum(opened, (b) => b.bet), wins = sum(opened, (b) => b.win);
    const remainingBet = totalBet - openedBet; const best = opened.reduce((a, b) => (b.bet > 0 && (!a || b.win / b.bet > a.win / a.bet) ? b : a), null);
    return {
      count: bonuses.length, opened: opened.length, remaining: bonuses.length - opened.length, totalBet: Math.round(totalBet * 100) / 100, wins: Math.round(wins * 100) / 100,
      avgX: openedBet ? Math.round((wins / openedBet) * 100) / 100 : 0, breakEvenX: remainingBet > 0 ? Math.round((Math.max(0, h.start_balance - wins) / remainingBet) * 100) / 100 : null,
      profit: Math.round((wins - h.start_balance) * 100) / 100, best: best ? { game: best.game, x: Math.round((best.win / best.bet) * 100) / 100, win: best.win } : null,
    };
  }
  try { db.exec('ALTER TABLE hunts ADD COLUMN current_id INTEGER'); } catch { /* exists */ }
  const imgOk = (v) => { v = String(v || '').trim().slice(0, 500); if (!v) return ''; if (/^\/uploads\/[a-f0-9]{16,}\.(png|jpg|webp)$/.test(v)) return v; try { if (new URL(v).protocol !== 'https:') throw 0; } catch { throw httpErr(400, 'Image: upload a file or use an https URL'); } return v; };
  const artUrl = () => '/img/slot-fallback.png';
  function huntOut(h) {
    const bonuses = q(`SELECT b.id, b.pos, b.game, b.bet, b.win, b.opened_at, s.id slot_id, s.cover, s.rtp, s.volatility, s.max_win, p.name provider, p.logo provider_logo, p.color
      FROM hunt_bonuses b LEFT JOIN slots s ON s.name_lc = lower(b.game) LEFT JOIN providers p ON p.id = s.provider_id WHERE b.hunt_id=? ORDER BY b.pos`, h.id).map((b) => ({
      id: b.id, pos: b.pos, game: b.game, bet: b.bet, win: b.win, opened_at: b.opened_at, x: b.win != null && b.bet > 0 ? Math.round((b.win / b.bet) * 100) / 100 : null,
      cover: b.cover || artUrl(b.game, b.color), provider: b.provider || '', providerLogo: b.provider_logo || '', rtp: b.rtp, volatility: b.volatility || '', maxWin: b.max_win || '' }));
    const open = bonuses.filter((b) => b.win == null);
    const cur = (h.current_id && open.find((b) => b.id === h.current_id)) || open[0] || null;
    return { id: h.id, title: h.title, currency: h.currency, startBalance: h.start_balance, status: h.status, notes: h.notes, createdAt: h.created_at, endedAt: h.ended_at, stats: huntStats(h, bonuses), current: cur ? cur.id : null, bonuses };
  }
  const activeHunt = () => q1("SELECT * FROM hunts WHERE status='active' ORDER BY id DESC LIMIT 1");
  const huntSummary = () => {
    const h = activeHunt(); if (!h) return null; const s = huntOut(h).stats;
    return `Hunt "${h.title}": ${s.opened}/${s.count} bonuses opened, ${h.currency}${money(s.wins)} won so far (${s.avgX}x avg)${s.breakEvenX != null ? `, needs ${s.breakEvenX}x average on the rest to break even` : ''}.`;
  };
  route('GET', /^\/api\/hunts$/, (req, res) => {
    const list = q('SELECT * FROM hunts ORDER BY (status=\'active\') DESC, id DESC LIMIT 30').map((h) => { const o = huntOut(h); delete o.bonuses; return o; });
    sendJson(res, 200, { hunts: list, activeId: activeHunt()?.id || null });
  });
  route('GET', /^\/api\/hunts\/(active|\d+)$/, (req, res, m) => {
    const h = m[1] === 'active' ? activeHunt() : q1('SELECT * FROM hunts WHERE id=?', Number(m[1]));
    sendJson(res, 200, { hunt: h ? huntOut(h) : null });
  });
  route('GET', /^\/api\/big-wins$/, (req, res, m, url) => {
    const recent = url.searchParams.get('sort') === 'recent'; const limit = Math.min(50, Math.max(1, Math.trunc(num(url.searchParams.get('limit'), 20))));
    sendJson(res, 200, { wins: q(`SELECT w.id, w.game, w.bet, w.win, w.multiplier, w.clip_url, w.date, c.name casino FROM big_wins w LEFT JOIN casinos c ON c.id=w.casino_id ORDER BY ${recent ? 'w.date DESC, w.id DESC' : 'w.multiplier DESC'} LIMIT ?`, limit) });
  });
  /* ---------- providers + slots catalog (covers) ---------- */
  const hex6 = (v) => (/^#?[0-9a-f]{6}$/i.test(String(v || '')) ? '#' + String(v).replace('#', '').toLowerCase() : '');
  const slotRow = (r) => ({ id: r.id, name: r.name, providerId: r.provider_id, provider: r.provider || '', cover: r.cover, coverUrl: r.cover || artUrl(r.name, r.color), rtp: r.rtp, volatility: r.volatility, maxWin: r.max_win });
  route('GET', /^\/api\/admin\/catalog$/, (req, res) => {
    requireAdmin(req, 'mod');
    sendJson(res, 200, { providers: q('SELECT id,name,logo,color FROM providers ORDER BY name_lc'),
      slots: q('SELECT s.*, p.name provider, p.color FROM slots s LEFT JOIN providers p ON p.id=s.provider_id ORDER BY s.name_lc LIMIT 1000').map(slotRow) });
  });
  route('POST', /^\/api\/admin\/providers$/, async (req, res) => {
    requireAdmin(req, 'mod'); const b = await readJson(req, 4096); const name = String(b.name || '').trim().slice(0, 60); if (!name) throw httpErr(400, 'Provider name is required');
    const logo = imgOk(b.logo), color = hex6(b.color); const ex = q1('SELECT id FROM providers WHERE name_lc=?', name.toLowerCase());
    if (ex) { run('UPDATE providers SET name=?, logo=?, color=? WHERE id=?', name, logo, color, ex.id); return sendJson(res, 200, { id: ex.id }); }
    sendJson(res, 201, { id: Number(run('INSERT INTO providers(name,name_lc,logo,color) VALUES(?,?,?,?)', name, name.toLowerCase(), logo, color).lastInsertRowid) });
  });
  route('DELETE', /^\/api\/admin\/providers\/(\d+)$/, (req, res, m) => { requireAdmin(req, 'mod'); tx(() => { run('UPDATE slots SET provider_id=NULL WHERE provider_id=?', Number(m[1])); run('DELETE FROM providers WHERE id=?', Number(m[1])); }); sendJson(res, 200, { ok: true }); });
  route('POST', /^\/api\/admin\/slots$/, async (req, res) => {
    requireAdmin(req, 'mod'); const b = await readJson(req, 4096); const name = String(b.name || '').trim().slice(0, 80); if (!name) throw httpErr(400, 'Slot name is required');
    const pid = b.providerId ? Number(b.providerId) : null; if (pid && !q1('SELECT 1 x FROM providers WHERE id=?', pid)) throw httpErr(400, 'Unknown provider');
    const cover = imgOk(b.cover), rtp = b.rtp === '' || b.rtp == null ? null : Math.min(100, Math.max(0, num(b.rtp))), vol = String(b.volatility || '').slice(0, 20), mw = String(b.maxWin || '').slice(0, 20);
    const ex = q1('SELECT id, cover FROM slots WHERE name_lc=?', name.toLowerCase());
    if (ex) { run('UPDATE slots SET name=?, provider_id=?, cover=?, rtp=?, volatility=?, max_win=? WHERE id=?', name, pid, cover || ex.cover, rtp, vol, mw, ex.id); return sendJson(res, 200, { id: ex.id }); }
    sendJson(res, 201, { id: Number(run('INSERT INTO slots(name,name_lc,provider_id,cover,rtp,volatility,max_win) VALUES(?,?,?,?,?,?,?)', name, name.toLowerCase(), pid, cover, rtp, vol, mw).lastInsertRowid) });
  });
  route('DELETE', /^\/api\/admin\/slots\/(\d+)$/, (req, res, m) => { requireAdmin(req, 'mod'); run('DELETE FROM slots WHERE id=?', Number(m[1])); sendJson(res, 200, { ok: true }); });
  route('POST', /^\/api\/admin\/hunt-bonuses\/(\d+)\/current$/, (req, res, m) => {
    requireAdmin(req, 'mod'); const x = q1('SELECT hunt_id FROM hunt_bonuses WHERE id=?', Number(m[1])); if (!x) throw httpErr(404, 'Not found');
    run('UPDATE hunts SET current_id=? WHERE id=?', Number(m[1]), x.hunt_id); sendJson(res, 200, { ok: true });
  });
  // original generated cover used when a slot has no uploaded image (no third-party artwork)
  route('GET', /^\/api\/slot-art\.svg$/, (req, res, m, url) => {
    const name = String(url.searchParams.get('n') || '?').slice(0, 60); let h = 0; for (const ch of name.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const c1 = hex6(url.searchParams.get('c')) || `hsl(${h % 360} 75% 52%)`, c2 = `hsl(${(h * 7 + 80) % 360} 70% 32%)`;
    const words = name.split(/\s+/).filter(Boolean); const ini = (words.length > 1 ? words.slice(0, 2).map((w) => w[0]).join('') : name.slice(0, 2)).toUpperCase();
    const esc = (t) => t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const lines = []; let cur = ''; for (const w of words) { if ((cur + ' ' + w).trim().length > 14 && cur) { lines.push(cur); cur = w; } else cur = (cur + ' ' + w).trim(); } if (cur) lines.push(cur);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${esc(c1)}"/><stop offset="1" stop-color="${c2}"/></linearGradient><radialGradient id="r" cx=".3" cy=".2" r=".9"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>
<rect width="300" height="400" fill="url(#g)"/><rect width="300" height="400" fill="url(#r)"/><g fill="none" stroke="#fff" stroke-opacity=".16" stroke-width="2"><circle cx="150" cy="150" r="96"/><circle cx="150" cy="150" r="64"/><path d="M150 54v192M54 150h192"/></g>
<text x="150" y="176" text-anchor="middle" font-family="Arial,sans-serif" font-weight="800" font-size="84" fill="#fff" fill-opacity=".92">${esc(ini)}</text>
<rect y="290" width="300" height="110" fill="#000" fill-opacity=".38"/>${lines.slice(0, 3).map((l, i) => `<text x="150" y="${326 + i * 26}" text-anchor="middle" font-family="Arial,sans-serif" font-weight="700" font-size="22" fill="#fff">${esc(l)}</text>`).join('')}</svg>`;
    send(res, 200, svg, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' });
  });
  route('GET', /^\/api\/admin\/hunts$/, (req, res) => { requireAdmin(req, 'mod'); sendJson(res, 200, { hunts: q('SELECT * FROM hunts ORDER BY id DESC LIMIT 50').map(huntOut) }); });
  route('POST', /^\/api\/admin\/hunts$/, async (req, res) => {
    requireAdmin(req, 'mod'); const b = await readJson(req, 4096);
    const title = String(b.title || '').trim().slice(0, 100); if (!title) throw httpErr(400, 'Give the hunt a title');
    sendJson(res, 201, { id: Number(run('INSERT INTO hunts(title,currency,start_balance,notes,created_at) VALUES(?,?,?,?,?)', title, String(b.currency || '$').slice(0, 4), Math.max(0, num(b.startBalance)), String(b.notes || '').slice(0, 300), Date.now()).lastInsertRowid) });
  });
  route('PUT', /^\/api\/admin\/hunts\/(\d+)$/, async (req, res, m) => {
    requireAdmin(req, 'mod'); const b = await readJson(req, 4096); const id = Number(m[1]); const h = q1('SELECT * FROM hunts WHERE id=?', id); if (!h) throw httpErr(404, 'Not found');
    const status = b.status === 'finished' ? 'finished' : 'active';
    run('UPDATE hunts SET title=?, start_balance=?, notes=?, status=?, ended_at=? WHERE id=?', String(b.title || h.title).trim().slice(0, 100), b.startBalance != null ? Math.max(0, num(b.startBalance)) : h.start_balance, String(b.notes ?? h.notes).slice(0, 300), status, status === 'finished' ? (h.ended_at || Date.now()) : null, id);
    if (status === 'finished' && h.status !== 'finished') ctx.notify?.('hunt', { title: `Bonus hunt finished: ${h.title}`, body: huntOutText(id), url: `${env.BASE_URL}/hunts` });
    sendJson(res, 200, { ok: true });
  });
  const huntOutText = (id) => { const h = q1('SELECT * FROM hunts WHERE id=?', id); const s = huntOut(h).stats; return `${s.count} bonuses, ${h.currency}${money(s.wins)} won on ${h.currency}${money(s.totalBet)} bet (${s.avgX}x average)${s.best ? `, best ${s.best.game} ${s.best.x}x` : ''}.`; };
  route('DELETE', /^\/api\/admin\/hunts\/(\d+)$/, (req, res, m) => { requireAdmin(req, 'mod'); tx(() => { run('DELETE FROM hunt_bonuses WHERE hunt_id=?', Number(m[1])); run('DELETE FROM hunts WHERE id=?', Number(m[1])); }); sendJson(res, 200, { ok: true }); });
  route('POST', /^\/api\/admin\/hunts\/(\d+)\/bonuses$/, async (req, res, m) => {
    requireAdmin(req, 'mod'); const b = await readJson(req, 64 * 1024); const id = Number(m[1]); if (!q1('SELECT 1 x FROM hunts WHERE id=?', id)) throw httpErr(404, 'Not found');
    const lines = String(b.lines || '').split(/\r?\n/).map((l) => l.split(/[,;\t]/).map((x) => x.trim())).filter((a) => a[0]);
    let pos = q1('SELECT COALESCE(MAX(pos),0) p FROM hunt_bonuses WHERE hunt_id=?', id).p, n = 0;
    tx(() => { for (const [game, bet, win] of lines.slice(0, 300)) { const bt = num(bet, NaN); if (!Number.isFinite(bt) || bt < 0) continue; run('INSERT INTO hunt_bonuses(hunt_id,pos,game,bet,win,opened_at) VALUES(?,?,?,?,?,?)', id, ++pos, game.slice(0, 80), bt, win !== undefined && win !== '' ? num(win) : null, win ? Date.now() : null); n++; } });
    sendJson(res, 200, { ok: true, added: n });
  });
  route('PUT', /^\/api\/admin\/hunt-bonuses\/(\d+)$/, async (req, res, m) => {
    requireAdmin(req, 'mod'); const b = await readJson(req, 2048); const id = Number(m[1]); const x = q1('SELECT * FROM hunt_bonuses WHERE id=?', id); if (!x) throw httpErr(404, 'Not found');
    const win = b.win === '' || b.win === null || b.win === undefined ? null : Math.max(0, num(b.win));
    run('UPDATE hunt_bonuses SET game=?, bet=?, win=?, opened_at=? WHERE id=?', String(b.game ?? x.game).slice(0, 80), b.bet != null ? Math.max(0, num(b.bet)) : x.bet, win, win == null ? null : (x.opened_at || Date.now()), id);
    sendJson(res, 200, { ok: true });
  });
  route('DELETE', /^\/api\/admin\/hunt-bonuses\/(\d+)$/, (req, res, m) => { requireAdmin(req, 'mod'); run('DELETE FROM hunt_bonuses WHERE id=?', Number(m[1])); sendJson(res, 200, { ok: true }); });
  route('POST', /^\/api\/admin\/hunt-bonuses\/(\d+)\/pin$/, (req, res, m) => {
    requireAdmin(req, 'mod'); const x = q1('SELECT * FROM hunt_bonuses WHERE id=? AND win IS NOT NULL AND bet>0', Number(m[1])); if (!x) throw httpErr(409, 'Open the bonus first (enter the win)');
    run('INSERT INTO big_wins(game,bet,win,multiplier,date,created_at) VALUES(?,?,?,?,?,?)', x.game, x.bet, x.win, Math.round((x.win / x.bet) * 100) / 100, new Date().toISOString().slice(0, 10), Date.now()); sendJson(res, 200, { ok: true });
  });
  route('POST', /^\/api\/admin\/big-wins$/, async (req, res) => {
    requireAdmin(req, 'mod'); const b = await readJson(req, 4096);
    const game = String(b.game || '').trim().slice(0, 80), bet = num(b.bet, NaN), win = num(b.win, NaN);
    if (!game || !(bet > 0) || !(win > 0)) throw httpErr(400, 'Game, bet and win are required (bet and win above 0)');
    let clip = String(b.clipUrl || '').trim().slice(0, 300); if (clip && !/^https:\/\//.test(clip)) throw httpErr(400, 'Clip link must start with https://');
    const cid = Math.trunc(num(b.casinoId)) || null; const date = /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || '')) ? b.date : new Date().toISOString().slice(0, 10);
    sendJson(res, 201, { id: Number(run('INSERT INTO big_wins(game,bet,win,multiplier,casino_id,clip_url,date,created_at) VALUES(?,?,?,?,?,?,?,?)', game, bet, win, Math.round((win / bet) * 100) / 100, cid, clip, date, Date.now()).lastInsertRowid) });
  });
  route('DELETE', /^\/api\/admin\/big-wins\/(\d+)$/, (req, res, m) => { requireAdmin(req, 'mod'); run('DELETE FROM big_wins WHERE id=?', Number(m[1])); sendJson(res, 200, { ok: true }); });

  /* ---------- predictions (points only) ---------- */
  const predOut = (p, me) => {
    const mine = me ? q1('SELECT guess FROM prediction_entries WHERE prediction_id=? AND user_id=?', p.id, me.id) : null;
    return { id: p.id, title: p.title, description: p.description, unit: p.unit, huntId: p.hunt_id, closesAt: p.closes_at, status: p.status === 'open' && p.closes_at <= Date.now() ? 'closed' : p.status, answer: p.answer, prizes: JSON.parse(p.prizes_json || '[]'),
      winners: JSON.parse(p.winners_json || '[]'), entries: q1('SELECT COUNT(*) c FROM prediction_entries WHERE prediction_id=?', p.id).c, myGuess: mine ? mine.guess : null };
  };
  route('GET', /^\/api\/predictions$/, (req, res) => {
    const me = currentUser(req);
    sendJson(res, 200, { predictions: q("SELECT * FROM predictions ORDER BY (status='open') DESC, id DESC LIMIT 12").map((p) => predOut(p, me)) });
  });
  route('POST', /^\/api\/predictions\/(\d+)\/guess$/, async (req, res, m) => {
    rateLimit(req, 'guess', 30, 60000); const me = requireUser(req); const b = await readJson(req, 1024);
    const p = q1('SELECT * FROM predictions WHERE id=?', Number(m[1])); if (!p) throw httpErr(404, 'Not found');
    if (p.status !== 'open' || p.closes_at <= Date.now()) throw httpErr(409, 'Guesses are closed');
    if (hooks.isBlocked(me)) throw httpErr(403, 'You are not eligible on this channel.', 'BLOCKED');
    if (kick.followEnforced() && !kick.isFollower(me)) throw httpErr(403, `Follow ${kick.channelSlug()} on Kick to join the predictions.`, 'NOT_FOLLOWING');
    const g = num(b.guess, NaN); if (!Number.isFinite(g) || g < 0 || g > 1e9) throw httpErr(400, 'Enter a number between 0 and 1,000,000,000');
    run('INSERT INTO prediction_entries(prediction_id,user_id,guess,created_at) VALUES(?,?,?,?) ON CONFLICT(prediction_id,user_id) DO UPDATE SET guess=excluded.guess', p.id, me.id, g, Date.now());
    sendJson(res, 200, { ok: true });
  });
  route('GET', /^\/api\/admin\/predictions$/, (req, res) => { requireAdmin(req, 'mod'); sendJson(res, 200, { predictions: q('SELECT * FROM predictions ORDER BY id DESC LIMIT 50').map((p) => predOut(p, null)) }); });
  route('POST', /^\/api\/admin\/predictions$/, async (req, res) => {
    requireAdmin(req, 'mod'); const b = await readJson(req, 4096);
    const title = String(b.title || '').trim().slice(0, 140); const closes = num(b.closesAt, NaN);
    if (!title || !Number.isFinite(closes) || closes <= Date.now()) throw httpErr(400, 'A title and a closing time in the future are required');
    const prizes = (Array.isArray(b.prizes) ? b.prizes : String(b.prizes || '').split(/[,\s]+/)).map((x) => Math.trunc(num(x))).filter((x) => x > 0).slice(0, 10);
    if (!prizes.length) throw httpErr(400, 'Add at least one points prize, for example 500, 250, 100');
    sendJson(res, 201, { id: Number(run('INSERT INTO predictions(title,description,hunt_id,unit,closes_at,prizes_json,created_at) VALUES(?,?,?,?,?,?,?)', title, String(b.description || '').slice(0, 300), Math.trunc(num(b.huntId)) || null, String(b.unit || '').slice(0, 12), closes, JSON.stringify(prizes), Date.now()).lastInsertRowid) });
  });
  route('POST', /^\/api\/admin\/predictions\/(\d+)\/close$/, (req, res, m) => { requireAdmin(req, 'mod'); run("UPDATE predictions SET status='closed' WHERE id=? AND status='open'", Number(m[1])); sendJson(res, 200, { ok: true }); });
  route('POST', /^\/api\/admin\/predictions\/(\d+)\/resolve$/, async (req, res, m) => {
    requireAdmin(req, 'mod'); const b = await readJson(req, 1024); const id = Number(m[1]);
    const answer = num(b.answer, NaN); if (!Number.isFinite(answer)) throw httpErr(400, 'Enter the real result');
    const out = tx(() => {
      const p = q1('SELECT * FROM predictions WHERE id=?', id); if (!p || p.status === 'resolved') throw httpErr(409, 'Already resolved');
      const prizes = JSON.parse(p.prizes_json || '[]');
      const entries = q('SELECT e.guess, e.created_at, u.kick_id, u.username FROM prediction_entries e JOIN users u ON u.id=e.user_id WHERE e.prediction_id=?', id)
        .map((e) => ({ ...e, diff: Math.abs(e.guess - answer) })).sort((a, b2) => a.diff - b2.diff || a.created_at - b2.created_at);
      const winners = entries.slice(0, prizes.length).map((e, i) => ({ rank: i + 1, username: e.username, guess: e.guess, diff: Math.round(e.diff * 100) / 100, prize: prizes[i] }));
      winners.forEach((w, i) => kick.awardRaw(entries[i].kick_id, entries[i].username, w.prize, 'prediction', `p${id}`));
      run("UPDATE predictions SET status='resolved', answer=?, resolved_at=?, winners_json=? WHERE id=?", answer, Date.now(), JSON.stringify(winners), id);
      return { winners, title: p.title };
    });
    ctx.notify?.('prediction', { title: `Prediction result: ${out.title}`, body: out.winners.length ? `Winner: ${out.winners[0].username} (guessed ${out.winners[0].guess}, answer ${answer}).` : 'Nobody guessed.', url: `${env.BASE_URL}/hunts` });
    sendJson(res, 200, out);
  });
  route('DELETE', /^\/api\/admin\/predictions\/(\d+)$/, (req, res, m) => { requireAdmin(req, 'mod'); tx(() => { run('DELETE FROM prediction_entries WHERE prediction_id=?', Number(m[1])); run("DELETE FROM predictions WHERE id=? AND status<>'resolved'", Number(m[1])); }); sendJson(res, 200, { ok: true }); });

  const prevSeed = hooks.seedDemo;
  hooks.seedDemo = () => {
    if (prevSeed) prevSeed();
    if (env.PROD) return;
    const artwork = [['pragmatic play', '/img/provider-pragmatic-play.png'], ['hacksaw gaming', '/img/provider-hacksaw-gaming.png'], ['nolimit city', '/img/provider-nolimit-city.png'], ["play'n go", '/img/provider-play-n-go.png']];
    artwork.forEach(([n, logo]) => run('UPDATE providers SET logo=? WHERE name_lc=? AND (logo IS NULL OR logo=\'\' OR logo LIKE \'/img/demo-%\')', logo, n));
    [['gates of olympus', '/img/slot-gates-of-olympus.png'], ['sweet bonanza', '/img/slot-sweet-bonanza.png'], ['wanted dead or a wild', '/img/slot-wanted-dead-or-a-wild.png'], ['san quentin', '/img/slot-san-quentin.png'], ['book of dead', '/img/slot-book-of-dead.png']].forEach(([n, cover]) => run('UPDATE slots SET cover=? WHERE name_lc=? AND (cover IS NULL OR cover=\'\' OR cover LIKE \'/api/slot-art%\')', cover, n));
    if (q1('SELECT 1 x FROM hunts LIMIT 1')) return;
    const prov = {}; for (const [n, c, logo] of of [['Pragmatic Play', '#f59e0b', '/img/provider-pragmatic-play.png'], ['Hacksaw Gaming', '#ef4444', '/img/provider-hacksaw-gaming.png'], ['Nolimit City', '#8b5cf6', '/img/provider-nolimit-city.png'], ["Play'n GO", '#22d3ee', '/img/provider-play-n-go.png']]) { prov[n] = Number(run('INSERT INTO providers(name,name_lc,color,logo) VALUES(?,?,?,?)', n, n.toLowerCase(), c, logo).lastInsertRowid); }
    for (const [n, p, rtp, v, mw, cover] of [['Gates of Olympus', 'Pragmatic Play', 96.5, 'High', '5000x', '/img/slot-gates-of-olympus.png'], ['Sweet Bonanza', 'Pragmatic Play', 96.48, 'High', '21100x', '/img/slot-sweet-bonanza.png'], ['Wanted Dead or a Wild', 'Hacksaw Gaming', 96.38, 'Very high', '12500x', '/img/slot-wanted-dead-or-a-wild.png'], ['San Quentin', 'Nolimit City', 96.03, 'Extreme', '150000x', '/img/slot-san-quentin.png'], ['Book of Dead', "Play'n GO", 96.21, 'High', '5000x', '/img/slot-book-of-dead.png']])
      run('INSERT INTO slots(name,name_lc,provider_id,cover,rtp,volatility,max_win) VALUES(?,?,?,?,?,?,?)', n, n.toLowerCase(), prov[p], cover, rtp, v, mw);
    const hid = Number(run("INSERT INTO hunts(title,currency,start_balance,notes,created_at) VALUES('Friday Night Hunt','$',5000,'Demo data',?)", Date.now()).lastInsertRowid);
    [['Gates of Olympus', 100, 4200], ['Sweet Bonanza', 100, 380], ['Wanted Dead or a Wild', 100, null], ['San Quentin', 100, null], ['Book of Dead', 50, null]].forEach(([g, b, w], i) => run('INSERT INTO hunt_bonuses(hunt_id,pos,game,bet,win,opened_at) VALUES(?,?,?,?,?,?)', hid, i + 1, g, b, w, w != null ? Date.now() : null));
  };
  ctx.engage = { huntSummary, tierInfo, badgesFor };
}
module.exports = { install };
