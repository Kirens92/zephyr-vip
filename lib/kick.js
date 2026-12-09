'use strict';
/**
 * Kick channel integration.
 *
 * The public Kick API has no endpoint for "does user X follow channel Y" and none for a viewer's
 * channel points. What it does offer is webhooks (events:subscribe), which is what this module uses:
 *   - channel.followed                 -> follower list (used to gate giveaways) + follow bonus
 *   - chat.message.sent                -> activity points
 *   - channel.subscription.*           -> subscription points
 *   - kicks.gifted                     -> points per KICK
 * Points are therefore a site-side loyalty balance (webhooks + admin import/adjust), not Kick's own balance.
 */
const crypto = require('node:crypto');
const { makeSeal } = require('./secrets');

const EVENTS = ['channel.followed', 'chat.message.sent', 'channel.subscription.new', 'channel.subscription.renewal', 'channel.subscription.gifts', 'kicks.gifted',
  'livestream.status.updated', 'livestream.metadata.updated', 'moderation.banned', 'channel.reward.redemption.updated'];
const DEFAULT_RULES = { follow: 100, chat: 5, chatCooldownSec: 60, chatDailyCap: 100, subNew: 500, subRenew: 300, subGift: 300, kickPerUnit: 1, referral: 200, referralCap: 50 };
const RULE_LABELS = {
  follow: 'Following the channel (once)', chat: 'Chat message', chatCooldownSec: 'Chat cooldown (seconds)', chatDailyCap: 'Chat points cap per 24 h',
  subNew: 'New subscription', subRenew: 'Subscription renewal', subGift: 'Each gifted subscription', kickPerUnit: 'Points per KICK gifted', referral: 'Friend you referred enters a giveaway', referralCap: 'Referral rewards cap per person',
};
const SCOPES = 'user:read channel:read events:subscribe chat:write kicks:read channel:rewards:read';

function install(ctx) {
  const { db, q, q1, run, tx, getSetting, setSetting, route, httpErr, send, sendJson, readJson, readRaw, requireAdmin, hooks, env, sha256, rnd } = ctx;
  const { seal, open } = makeSeal(env.secret);
  ctx.seal = seal; ctx.open = open;

  db.exec(`
CREATE TABLE IF NOT EXISTS channel_auth(
  id INTEGER PRIMARY KEY CHECK(id=1), broadcaster_id TEXT NOT NULL, slug TEXT NOT NULL, access_enc TEXT, refresh_enc TEXT,
  expires_at INTEGER, scopes TEXT, connected_at INTEGER);
CREATE TABLE IF NOT EXISTS followers(
  id INTEGER PRIMARY KEY, kick_id TEXT UNIQUE, username TEXT NOT NULL, username_lc TEXT NOT NULL UNIQUE,
  followed_at INTEGER, source TEXT NOT NULL DEFAULT 'webhook');
CREATE TABLE IF NOT EXISTS points(
  id INTEGER PRIMARY KEY, kick_id TEXT UNIQUE, username TEXT NOT NULL, username_lc TEXT NOT NULL UNIQUE,
  balance INTEGER NOT NULL DEFAULT 0, lifetime INTEGER NOT NULL DEFAULT 0, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS point_log(
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, points_id INTEGER NOT NULL, delta INTEGER NOT NULL, reason TEXT NOT NULL, ref TEXT);
CREATE INDEX IF NOT EXISTS idx_point_log ON point_log(points_id, reason, ref);
CREATE INDEX IF NOT EXISTS idx_point_log_ts ON point_log(points_id, reason, ts);
CREATE TABLE IF NOT EXISTS webhook_seen(id TEXT PRIMARY KEY, ts INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS webhook_events(
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  received_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  processed_at INTEGER,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_queue ON webhook_events(status,next_attempt_at,received_at);
`);
  run(`INSERT OR IGNORE INTO webhook_events(id,event_type,payload_json,status,attempts,received_at,updated_at,next_attempt_at,processed_at)
       SELECT id,'legacy','{}','processed',1,ts,ts,0,ts FROM webhook_seen`);

  /* ---------- settings: points rules ---------- */
  const rules = () => { try { return { ...DEFAULT_RULES, ...JSON.parse(getSetting('points_rules', '{}')) }; } catch { return { ...DEFAULT_RULES }; } };

  /* ---------- points ---------- */
  function pointsRow(kickId, username, create = true) {
    const lc = String(username || '').trim().toLowerCase();
    const kid = kickId != null && kickId !== '' ? String(kickId) : null;
    let r = kid ? q1('SELECT * FROM points WHERE kick_id=?', kid) : null;
    if (!r && lc) r = q1('SELECT * FROM points WHERE username_lc=?', lc);
    if (r) {
      const sets = [], vals = [];
      if (kid && r.kick_id !== kid) { sets.push('kick_id=?'); vals.push(kid); }
      if (lc && r.username_lc !== lc && !q1('SELECT 1 x FROM points WHERE username_lc=? AND id<>?', lc, r.id)) { sets.push('username=?', 'username_lc=?'); vals.push(username, lc); }
      if (sets.length) { try { run(`UPDATE points SET ${sets.join(',')} WHERE id=?`, ...vals, r.id); } catch { /* identity clash: keep old */ } }
      return q1('SELECT * FROM points WHERE id=?', r.id);
    }
    if (!create || !lc) return null;
    const ins = run('INSERT INTO points(kick_id,username,username_lc,balance,lifetime,updated_at) VALUES(?,?,?,0,0,?)', kid, String(username).trim(), lc, Date.now());
    return q1('SELECT * FROM points WHERE id=?', Number(ins.lastInsertRowid));
  }
  /** Adds (or removes) points. `ref` makes the award idempotent per (user, reason, ref). */
  function awardRaw(kickId, username, delta, reason, ref = null) {
    delta = Math.trunc(Number(delta));
    if (!delta || !Number.isFinite(delta)) return null;
    const p = pointsRow(kickId, username);
    if (!p) return null;
    if (ref != null && q1('SELECT 1 x FROM point_log WHERE points_id=? AND reason=? AND ref=?', p.id, reason, String(ref))) return null;
    run('UPDATE points SET balance=MAX(0,balance+?), lifetime=lifetime+?, updated_at=? WHERE id=?', delta, Math.max(delta, 0), Date.now(), p.id);
    run('INSERT INTO point_log(ts,points_id,delta,reason,ref) VALUES(?,?,?,?,?)', Date.now(), p.id, delta, reason, ref == null ? null : String(ref));
    return q1('SELECT * FROM points WHERE id=?', p.id);
  }
  const award = (...a) => tx(() => awardRaw(...a));
  const pointsFor = (u) => (u ? (pointsRow(u.kick_id, u.username, false)?.balance ?? 0) : 0);

  /* ---------- followers ---------- */
  function upsertFollower(kickId, username, source = 'webhook', ts = Date.now()) {
    const lc = String(username || '').trim().toLowerCase();
    const kid = kickId != null && kickId !== '' ? String(kickId) : null;
    if (!lc && !kid) return null;
    let r = kid ? q1('SELECT * FROM followers WHERE kick_id=?', kid) : null;
    if (!r && lc) r = q1('SELECT * FROM followers WHERE username_lc=?', lc);
    if (r) {
      try {
        run('UPDATE followers SET kick_id=COALESCE(?,kick_id), username=?, username_lc=?, followed_at=COALESCE(followed_at,?) WHERE id=?', kid, username, lc, ts, r.id);
      } catch { /* name clash with another row: keep existing */ }
      return r.id;
    }
    return Number(run('INSERT INTO followers(kick_id,username,username_lc,followed_at,source) VALUES(?,?,?,?,?)', kid, String(username).trim(), lc, ts, source).lastInsertRowid);
  }
  const isFollower = (u) => Boolean(u && q1('SELECT 1 x FROM followers WHERE kick_id=? OR username_lc=?', String(u.kick_id), String(u.username).toLowerCase()));

  /* ---------- channel auth ---------- */
  const channelRow = () => q1('SELECT * FROM channel_auth WHERE id=1');
  const channelSlug = () => channelRow()?.slug || getSetting('channel_slug', '') || env.KICK_CHANNEL;
  const followEnforced = () => Boolean(channelRow()) || q1('SELECT COUNT(*) c FROM followers').c > 0;
  const channelPublic = () => ({ slug: channelSlug(), url: `https://kick.com/${channelSlug()}`, connected: Boolean(channelRow()), followEnforced: followEnforced() });

  async function kickToken(params) {
    const r = await fetch(`${env.KICK_ID_URL}/oauth/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: env.KICK_ID, client_secret: env.KICK_SECRET, ...params }),
    });
    const j = await r.json().catch(() => ({}));
    if (!j.access_token) throw new Error(`token request failed (${r.status})`);
    return j;
  }
  async function kickApi(method, path, token, body) {
    const r = await fetch(`${env.KICK_API}${path}`, {
      method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text(); let j = {}; try { j = text ? JSON.parse(text) : {}; } catch { /* empty */ }
    if (!r.ok) throw Object.assign(new Error(j.message || `Kick API ${r.status}`), { status: r.status });
    return j;
  }
  function saveAuth(broadcasterId, slug, tok) {
    run(`INSERT INTO channel_auth(id,broadcaster_id,slug,access_enc,refresh_enc,expires_at,scopes,connected_at) VALUES(1,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET broadcaster_id=excluded.broadcaster_id, slug=excluded.slug, access_enc=excluded.access_enc,
         refresh_enc=excluded.refresh_enc, expires_at=excluded.expires_at, scopes=excluded.scopes, connected_at=COALESCE(channel_auth.connected_at, excluded.connected_at)`,
    String(broadcasterId), slug, seal(tok.access_token), seal(tok.refresh_token || ''), Date.now() + (Number(tok.expires_in) || 7200) * 1000, tok.scope || SCOPES, Date.now());
    setSetting('channel_slug', slug);
  }
  let refreshing = null;
  async function broadcasterToken() {
    const row = channelRow();
    if (!row) throw httpErr(409, 'Channel is not connected');
    if (row.expires_at - Date.now() > 5 * 60 * 1000) return open(row.access_enc);
    if (!refreshing) {
      refreshing = (async () => {
        const rt = open(row.refresh_enc);
        if (!rt) throw new Error('no refresh token, reconnect the channel');
        const tok = await kickToken({ grant_type: 'refresh_token', refresh_token: rt });
        saveAuth(row.broadcaster_id, row.slug, { ...tok, refresh_token: tok.refresh_token || rt });
        return tok.access_token;
      })().finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  async function subscribeAll() {
    const token = await broadcasterToken();
    const existing = (await kickApi('GET', '/public/v1/events/subscriptions', token).catch(() => ({ data: [] }))).data || [];
    const have = new Set(existing.map((s) => s.event || s.name));
    const missing = EVENTS.filter((e) => !have.has(e));
    let results = [];
    if (missing.length) {
      const j = await kickApi('POST', '/public/v1/events/subscriptions', token, { events: missing.map((name) => ({ name, version: 1 })), method: 'webhook' });
      results = j.data || [];
    }
    const status = {};
    for (const e of EVENTS) {
      const r = results.find((x) => x.name === e);
      status[e] = have.has(e) ? { ok: true } : r ? { ok: !r.error, error: r.error || null } : { ok: false, error: 'no response' };
    }
    setSetting('wh_subs', JSON.stringify({ at: Date.now(), status }));
    return status;
  }

  hooks.channelCallback = async (res, code, verifier) => {
    const redir = (to) => send(res, 302, '', { Location: to });
    try {
      const tok = await kickToken({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: `${env.BASE_URL}/auth/kick/callback` });
      const u = (await kickApi('GET', '/public/v1/users', tok.access_token)).data?.[0];
      const c = (await kickApi('GET', '/public/v1/channels', tok.access_token)).data?.[0];
      if (!u?.user_id) throw new Error('could not read the Kick user');
      saveAuth(u.user_id, c?.slug || u.name, tok);
      await subscribeAll().catch((e) => { console.error('[kick subscribe]', e.message); });
      return redir('/admin?channel=connected');
    } catch (e) {
      console.error('[kick channel connect]', e.message);
      return redir('/admin?channel=error');
    }
  };

  /* ---------- webhooks ---------- */
  let keyCache = { pem: null, at: 0 };
  async function kickPublicKey(force = false) {
    if (process.env.KICK_PUBLIC_KEY_PEM) return process.env.KICK_PUBLIC_KEY_PEM.replace(/\\n/g, '\n');
    if (!force && keyCache.pem && Date.now() - keyCache.at < 3600000) return keyCache.pem;
    const r = await fetch(`${env.KICK_API}/public/v1/public-key`);
    const text = (await r.text()).trim();
    let pem = text;
    if (!pem.startsWith('-----BEGIN')) { const j = JSON.parse(text); pem = j?.data?.public_key || j?.public_key || ''; }
    if (!pem.includes('BEGIN')) throw new Error('bad public key response');
    keyCache = { pem, at: Date.now() };
    return pem;
  }
  async function verifySignature(h, raw) {
    const sig = h['kick-event-signature'], id = h['kick-event-message-id'], ts = h['kick-event-message-timestamp'];
    if (!sig || !id || !ts) return false;
    const data = Buffer.from(`${id}.${ts}.${raw.toString('utf8')}`);
    const check = (pem) => { try { return crypto.verify('sha256', data, crypto.createPublicKey(pem), Buffer.from(sig, 'base64')); } catch { return false; } };
    try { if (check(await kickPublicKey())) return true; return check(await kickPublicKey(true)); } catch { return false; }
  }
  function bumpStat(type) {
    let s = {}; try { s = JSON.parse(getSetting('wh_stats', '{}')); } catch { /* reset */ }
    s[type] = (s[type] || 0) + 1; setSetting('wh_stats', JSON.stringify(s)); setSetting('wh_last', Date.now());
  }
  const person = (p) => (p && !p.is_anonymous && p.user_id != null && p.username ? { id: String(p.user_id), name: String(p.username) } : null);

  function handleEvent(type, b, msgId) {
    const ch = channelRow();
    if (!ch || String(b?.broadcaster?.user_id) !== String(ch.broadcaster_id)) return false;
    const R = rules();
    if (type === 'channel.followed') {
      const f = person(b.follower); if (!f) return true;
      upsertFollower(f.id, f.name, 'webhook');
      if (R.follow) awardRaw(f.id, f.name, R.follow, 'follow', 'follow');
    } else if (type === 'chat.message.sent') {
      const s = person(b.sender); if (!s || s.id === String(ch.broadcaster_id)) return true;
      const now = Date.now();
      if (R.chat <= 0) return true;
      const p = pointsRow(s.id, s.name);
      const lastChat = q1("SELECT MAX(ts) ts FROM point_log WHERE points_id=? AND reason='chat'", p.id)?.ts || 0;
      if (now - lastChat < R.chatCooldownSec * 1000) return true;
      const used = q1("SELECT COALESCE(SUM(delta),0) t FROM point_log WHERE points_id=? AND reason='chat' AND ts>?", p.id, now - 86400000).t;
      if (R.chatDailyCap > 0 && used >= R.chatDailyCap) return true;
      awardRaw(s.id, s.name, Math.min(R.chat, R.chatDailyCap > 0 ? R.chatDailyCap - used : R.chat), 'chat', msgId);
    } else if (type === 'channel.subscription.new') {
      const s = person(b.subscriber); if (s && R.subNew) awardRaw(s.id, s.name, R.subNew, 'sub', msgId);
    } else if (type === 'channel.subscription.renewal') {
      const s = person(b.subscriber); if (s && R.subRenew) awardRaw(s.id, s.name, R.subRenew, 'resub', msgId);
    } else if (type === 'channel.subscription.gifts') {
      const g = person(b.gifter); const n = Array.isArray(b.giftees) ? b.giftees.length : 1;
      if (g && R.subGift) awardRaw(g.id, g.name, R.subGift * n, 'gift', msgId);
    } else if (type === 'kicks.gifted') {
      const s = person(b.sender); const amount = Number(b?.gift?.amount) || 0;
      if (s && amount > 0 && R.kickPerUnit) awardRaw(s.id, s.name, Math.floor(amount * R.kickPerUnit), 'kicks', msgId);
    }
    return true;
  }

  const WEBHOOK_MAX_ATTEMPTS = 8;
  function processWebhookEvent(id) {
    const row = q1('SELECT * FROM webhook_events WHERE id=?', id);
    if (!row) return { ok: false, missing: true };
    if (row.status === 'processed') return { ok: true, duplicate: true };
    if (row.status === 'dead' || row.attempts >= WEBHOOK_MAX_ATTEMPTS) return { ok: false, dead: true };

    run("UPDATE webhook_events SET status='processing', attempts=attempts+1, updated_at=?, last_error=NULL WHERE id=? AND status<>'processed'",
      Date.now(), id);
    const attempt = q1('SELECT attempts FROM webhook_events WHERE id=?', id)?.attempts || 1;
    let emitEvent = false;
    try {
      const body = JSON.parse(row.payload_json);
      tx(() => {
        emitEvent = handleEvent(row.event_type, body, id);
        if (emitEvent) bumpStat(row.event_type);
        run("UPDATE webhook_events SET status='processed', processed_at=?, updated_at=?, last_error=NULL WHERE id=?",
          Date.now(), Date.now(), id);
      });
      if (emitEvent) setImmediate(() => hooks.emit('kick:event', row.event_type, body, id));
      return { ok: true, duplicate: false };
    } catch (e) {
      const now = Date.now();
      const dead = attempt >= WEBHOOK_MAX_ATTEMPTS;
      const delay = Math.min(60000, 1000 * (2 ** Math.max(0, attempt - 1)));
      run('UPDATE webhook_events SET status=?, next_attempt_at=?, updated_at=?, last_error=? WHERE id=?',
        dead ? 'dead' : 'failed', now + delay, now, String(e.message || e).slice(0, 500), id);
      console.error('[kick webhook processing]', id, e.message);
      return { ok: false, dead, error: e };
    }
  }

  // A crash during processing rolls back the SQLite transaction. On startup, recover rows
  // left in "processing"; the single-replica deployment model makes this safe.
  run("UPDATE webhook_events SET status='pending', next_attempt_at=0, updated_at=? WHERE status='processing'", Date.now());

  function processWebhookQueue(limit = 10) {
    const now = Date.now();
    const rows = q("SELECT id FROM webhook_events WHERE status IN ('pending','failed') AND next_attempt_at<=? ORDER BY received_at LIMIT ?", now, limit);
    for (const row of rows) processWebhookEvent(row.id);
  }

  hooks.webhook = async (req, res) => {
    const raw = await readRaw(req);
    const h = req.headers;
    if (!(await verifySignature(h, raw))) return sendJson(res, 401, { error: 'invalid signature' });
    const ts = Date.parse(h['kick-event-message-timestamp']);
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 10 * 60 * 1000) return sendJson(res, 200, { ok: true, ignored: 'stale' });
    const id = String(h['kick-event-message-id'] || '');
    const type = String(h['kick-event-type'] || '');
    if (!id || id.length > 200 || !type || type.length > 120) return sendJson(res, 400, { error: 'invalid event headers' });
    let body;
    try { body = JSON.parse(raw.toString('utf8')); } catch { return sendJson(res, 400, { error: 'invalid json' }); }
    const now = Date.now();
    run(`INSERT OR IGNORE INTO webhook_events(id,event_type,payload_json,status,attempts,received_at,updated_at,next_attempt_at)
         VALUES(?,?,?,'pending',0,?,?,0)`, id, type, JSON.stringify(body), now, now);
    const existing = q1('SELECT status FROM webhook_events WHERE id=?', id);
    if (existing?.status === 'processed') return sendJson(res, 200, { ok: true, duplicate: true });
    const result = processWebhookEvent(id);
    if (!result.ok) return sendJson(res, 500, { error: 'event processing failed', retryable: !result.dead });
    sendJson(res, 200, { ok: true, duplicate: Boolean(result.duplicate) });
  };

  setInterval(() => {
    try { processWebhookQueue(10); }
    catch (e) { console.error('[kick webhook queue]', e.message); }
  }, 5000).unref();
  setInterval(() => {
    try {
      run("DELETE FROM webhook_events WHERE status='processed' AND processed_at<?", Date.now() - 30 * 86400000);
      run('DELETE FROM webhook_seen WHERE ts<?', Date.now() - 86400000);
    } catch (e) { console.error('[kick webhook cleanup]', e.message); }
  }, 600000).unref();
  /* ---------- hooks used by the rest of the app ---------- */
  ctx.kick = { award, awardRaw, pointsRow, pointsFor, isFollower, upsertFollower, followEnforced, channelPublic, rules, channelRow, channelSlug, broadcasterToken, kickApi };
  hooks.stateExtras = (me) => ({
    channel: channelPublic(),
    me: me ? { points: pointsFor(me), follower: followEnforced() ? isFollower(me) : null } : null,
  });

  /* ---------- public endpoints ---------- */
  route('GET', /^\/api\/points\/rules$/, (req, res) => {
    const R = rules();
    sendJson(res, 200, { rules: Object.keys(DEFAULT_RULES).filter((k) => !['chatCooldownSec', 'chatDailyCap', 'referralCap'].includes(k)).map((k) => ({ key: k, label: RULE_LABELS[k], value: R[k] })), cooldown: R.chatCooldownSec, dailyCap: R.chatDailyCap });
  });
  route('GET', /^\/api\/points\/top$/, (req, res) => {
    sendJson(res, 200, { top: q('SELECT username, balance FROM points WHERE balance>0 ORDER BY balance DESC LIMIT 10') });
  });

  /* ---------- admin: webhook recovery ---------- */
  route('POST', /^\\/api\\/admin\\/channel\\/webhooks\\/retry$/, async (req, res) => {
    requireAdmin(req);
    const b = await readJson(req, 8192);
    const id = String(b.id || '').trim();
    if (!id || id.length > 200) throw httpErr(400, 'Provide a valid webhook message ID');
    const row = q1('SELECT status FROM webhook_events WHERE id=?', id);
    if (!row) throw httpErr(404, 'Webhook event not found');
    if (row.status === 'processed') throw httpErr(409, 'Webhook event is already processed');
    run("UPDATE webhook_events SET status='pending', attempts=0, next_attempt_at=0, updated_at=?, last_error=NULL WHERE id=?",
      Date.now(), id);
    const result = processWebhookEvent(id);
    if (!result.ok) throw httpErr(502, 'Webhook retry failed; event remains available for another retry');
    sendJson(res, 200, { ok: true, status: 'processed' });
  });

  /* ---------- admin: channel ---------- */
  route('GET', /^\/api\/admin\/channel$/, async (req, res) => {
    requireAdmin(req);
    const row = channelRow();
    let subs = null, subsError = null;
    if (row) { try { subs = ((await kickApi('GET', '/public/v1/events/subscriptions', await broadcasterToken())).data || []).map((s) => ({ event: s.event || s.name, id: s.id })); } catch (e) { subsError = e.message; } }
    let stats = {}; try { stats = JSON.parse(getSetting('wh_stats', '{}')); } catch { /* none */ }
    let last = null; try { last = JSON.parse(getSetting('wh_subs', 'null')); } catch { /* none */ }
    sendJson(res, 200, {
      kickOAuth: env.KICK_ON, connected: Boolean(row), slug: channelSlug(), broadcasterId: row?.broadcaster_id || null, connectedAt: row?.connected_at || null,
      scopes: row?.scopes || null, webhookUrl: `${env.BASE_URL}/webhooks/kick`, redirectUri: `${env.BASE_URL}/auth/kick/callback`,
      events: EVENTS, subscriptions: subs, subscriptionsError: subsError, lastSubscribe: last, eventCounts: stats,
      lastEventAt: Number(getSetting('wh_last', 0)) || null,
      webhookQueue: Object.fromEntries(q('SELECT status, COUNT(*) count FROM webhook_events GROUP BY status').map((x) => [x.status, x.count])),
      webhookFailures: q("SELECT id,event_type,attempts,last_error,updated_at FROM webhook_events WHERE status IN ('failed','dead') ORDER BY updated_at DESC LIMIT 10"),
      followers: q1('SELECT COUNT(*) c FROM followers').c, followEnforced: followEnforced(),
      pointsPlayers: q1('SELECT COUNT(*) c FROM points').c, rules: rules(), ruleLabels: RULE_LABELS,
    });
  });
  route('POST', /^\/api\/admin\/channel\/connect$/, (req, res) => {
    requireAdmin(req);
    if (!env.KICK_ON) throw httpErr(503, 'Set KICK_CLIENT_ID and KICK_CLIENT_SECRET first');
    const state = rnd(24), verifier = rnd(48);
    run("DELETE FROM oauth_states WHERE created_at<?", Date.now() - 600000);
    run('INSERT INTO oauth_states(state,verifier,created_at,kind) VALUES(?,?,?,?)', state, verifier, Date.now(), 'channel');
    const u = new URL(`${env.KICK_ID_URL}/oauth/authorize`);
    u.search = new URLSearchParams({
      client_id: env.KICK_ID, response_type: 'code', redirect_uri: `${env.BASE_URL}/auth/kick/callback`, scope: SCOPES,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state,
    }).toString();
    sendJson(res, 200, { url: u.toString() });
  });
  route('POST', /^\/api\/admin\/channel\/subscribe$/, async (req, res) => {
    requireAdmin(req);
    try { sendJson(res, 200, { status: await subscribeAll() }); } catch (e) { throw httpErr(502, `Subscribing failed: ${e.message}`); }
  });
  route('DELETE', /^\/api\/admin\/channel$/, async (req, res) => {
    requireAdmin(req);
    if (channelRow()) {
      try {
        const token = await broadcasterToken();
        const subs = (await kickApi('GET', '/public/v1/events/subscriptions', token)).data || [];
        if (subs.length) await fetch(`${env.KICK_API}/public/v1/events/subscriptions?${subs.map((s) => `id=${encodeURIComponent(s.id)}`).join('&')}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
      } catch { /* best effort */ }
      run('DELETE FROM channel_auth WHERE id=1');
    }
    sendJson(res, 200, { ok: true });
  });

  /* ---------- admin: followers ---------- */
  route('GET', /^\/api\/admin\/followers$/, (req, res, m, url) => {
    requireAdmin(req, 'mod');
    const term = (url.searchParams.get('q') || '').trim().toLowerCase();
    const rows = term ? q('SELECT id,username,source,followed_at FROM followers WHERE username_lc LIKE ? ORDER BY id DESC LIMIT 100', `%${term}%`)
      : q('SELECT id,username,source,followed_at FROM followers ORDER BY id DESC LIMIT 100');
    sendJson(res, 200, { followers: rows, total: q1('SELECT COUNT(*) c FROM followers').c });
  });
  route('POST', /^\/api\/admin\/followers\/import$/, async (req, res) => {
    requireAdmin(req, 'mod');
    const b = await readJson(req, 1024 * 1024);
    const names = [...new Set(String(b.usernames || '').split(/[\n,;\s]+/).map((s) => s.trim()).filter((s) => /^[A-Za-z0-9_\-]{2,40}$/.test(s)))].slice(0, 20000);
    let added = 0;
    tx(() => { for (const n of names) { const before = q1('SELECT 1 x FROM followers WHERE username_lc=?', n.toLowerCase()); upsertFollower(null, n, 'import'); if (!before) added++; } });
    sendJson(res, 200, { ok: true, received: names.length, added });
  });
  route('DELETE', /^\/api\/admin\/followers\/(\d+)$/, (req, res, m) => { requireAdmin(req, 'mod'); run('DELETE FROM followers WHERE id=?', Number(m[1])); sendJson(res, 200, { ok: true }); });

  /* ---------- admin: points ---------- */
  route('GET', /^\/api\/admin\/points$/, (req, res, m, url) => {
    requireAdmin(req, 'mod');
    const term = (url.searchParams.get('q') || '').trim().toLowerCase();
    const rows = term ? q('SELECT id,username,balance,lifetime,updated_at FROM points WHERE username_lc LIKE ? ORDER BY balance DESC LIMIT 100', `%${term}%`)
      : q('SELECT id,username,balance,lifetime,updated_at FROM points ORDER BY balance DESC LIMIT 100');
    sendJson(res, 200, { points: rows, total: q1('SELECT COUNT(*) c FROM points').c });
  });
  route('POST', /^\/api\/admin\/points\/adjust$/, async (req, res) => {
    requireAdmin(req, 'mod');
    const b = await readJson(req);
    const name = String(b.username || '').trim(); const delta = Math.trunc(Number(b.delta));
    if (!/^[A-Za-z0-9_\-]{2,40}$/.test(name) || !delta) throw httpErr(400, 'Provide a username and a non-zero amount');
    const row = award(null, name, delta, 'admin', `${Date.now()}-${rnd(4)}`);
    sendJson(res, 200, { ok: true, balance: row?.balance ?? 0 });
  });
  route('POST', /^\/api\/admin\/points\/import$/, async (req, res) => {
    requireAdmin(req, 'mod');
    const b = await readJson(req, 2 * 1024 * 1024);
    const mode = b.mode === 'add' ? 'add' : 'set';
    const lines = String(b.csv || '').split(/\r?\n/).map((l) => l.split(/[,;\t]/).map((x) => x.trim())).filter((a) => a[0]);
    let n = 0;
    tx(() => {
      for (const [name, val] of lines) {
        const v = Math.trunc(Number(String(val).replace(/[^0-9.\-]/g, '')));
        if (!/^[A-Za-z0-9_\-]{2,40}$/.test(name) || !Number.isFinite(v)) continue;
        const p = pointsRow(null, name);
        const target = mode === 'set' ? Math.max(0, v) : Math.max(0, p.balance + v);
        const delta = target - p.balance;
        run('UPDATE points SET balance=?, lifetime=lifetime+?, updated_at=? WHERE id=?', target, Math.max(delta, 0), Date.now(), p.id);
        run('INSERT INTO point_log(ts,points_id,delta,reason,ref) VALUES(?,?,?,?,?)', Date.now(), p.id, delta, 'import', null);
        n++;
      }
    });
    sendJson(res, 200, { ok: true, imported: n });
  });
  route('PUT', /^\/api\/admin\/points\/rules$/, async (req, res) => {
    requireAdmin(req);
    const b = await readJson(req);
    const out = {};
    for (const k of Object.keys(DEFAULT_RULES)) {
      const v = Math.trunc(Number(b[k]));
      out[k] = Number.isFinite(v) && v >= 0 && v <= 1000000 ? v : DEFAULT_RULES[k];
    }
    setSetting('points_rules', JSON.stringify(out));
    sendJson(res, 200, { ok: true, rules: out });
  });
}
module.exports = { install, EVENTS };
