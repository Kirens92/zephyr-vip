'use strict';

const TYPES = ['leaderboard', 'giveaway', 'winner', 'hunt', 'slot', 'live', 'points'];
const KIND = '(' + TYPES.join('|') + ')';
const DEFAULTS = {
  theme: 'obsidian', background: 'glass', size: 'standard', motion: 'subtle',
  showHeading: true, showArtwork: true, count: 5, refresh: 15,
};

function install({ db, q, q1, run, route, sendJson, httpErr, readJson, requireAdmin, rateLimit, env, hooks, kick, getSetting, engage, sha256, rnd }) {
  db.exec(`CREATE TABLE IF NOT EXISTS overlay_profiles (
    kind TEXT PRIMARY KEY,
    appearance TEXT NOT NULL DEFAULT '{}',
    token_hash TEXT
  )`);
  const record = (kind) => q1('SELECT * FROM overlay_profiles WHERE kind=?', kind);
  const appearance = (row) => ({ ...DEFAULTS, ...JSON.parse(row?.appearance || '{}') });
  const entry = (kind) => {
    const row = record(kind);
    return { kind, settings: appearance(row), hasSource: Boolean(row?.token_hash) };
  };

  function settingsFrom(body) {
    if (!body || !['obsidian', 'violet', 'gold'].includes(body.theme) ||
        !['transparent', 'glass', 'solid'].includes(body.background) ||
        !['compact', 'standard', 'large'].includes(body.size) ||
        !['off', 'subtle'].includes(body.motion) ||
        typeof body.showHeading !== 'boolean' || typeof body.showArtwork !== 'boolean' ||
        !Number.isInteger(body.count) || body.count < 1 || body.count > 10 ||
        ![10, 15, 30, 60].includes(body.refresh)) throw httpErr(400, 'Invalid overlay settings.');
    return Object.fromEntries(Object.keys(DEFAULTS).map((key) => [key, body[key]]));
  }

  route('GET', /^\/api\/streamer\/dashboard$/, (req, res) => {
    const staff = requireAdmin(req, 'mod');
    const now = Date.now(), since = now - 7 * 86400000;
    const ch = kick.channelPublic();
    const live = hooks.liveState();
    const syncError = Boolean(getSetting('live_poll_error', ''));
    let status = live.live ? 'live' : 'offline';
    if (!ch.connected) status = 'disconnected';
    else if (!live.updatedAt) status = 'waiting';
    else if (syncError || now - live.updatedAt > 180000) status = 'stale';
    const active = engage.activeHunt();
    const hunt = active && engage.huntOut(active);
    const slot = hunt?.bonuses.find((item) => item.id === hunt.current) || null;
    sendJson(res, 200, {
      canConfigure: staff.role === 'owner', asOf: now,
      stream: { status, title: live.title, category: live.category, viewers: status === 'live' ? live.viewers : null,
        updatedAt: live.updatedAt || null, channel: ch.slug, url: ch.url },
      hunt: hunt ? { id: hunt.id, title: hunt.title, currency: hunt.currency, stats: hunt.stats, source: hunt.source,
        slot: slot && { name: slot.game, cover: slot.cover } } : null,
      stats: {
        knownFollowers: q1('SELECT count(*) AS n FROM followers').n,
        newMembers: q1('SELECT count(*) AS n FROM users WHERE created_at>=?', since).n,
        entrants: q1('SELECT count(DISTINCT user_id) AS n FROM entries WHERE created_at>=?', since).n,
        openGiveaways: q1("SELECT count(*) AS n FROM giveaways WHERE status='open' AND ends_at>?", now).n,
      },
      winners: q(`SELECT g.id, g.title, g.prize, u.username FROM giveaways g JOIN users u ON u.id=g.winner_user_id
        WHERE g.status='drawn' ORDER BY g.drawn_at DESC,g.id DESC LIMIT 3`),
      upcoming: q("SELECT id,title,starts_at AS startsAt FROM stream_events WHERE status='published' AND starts_at>? ORDER BY starts_at,id LIMIT 3", now),
    });
  });

  route('GET', /^\/api\/streamer\/overlays$/, (req, res) => {
    requireAdmin(req);
    sendJson(res, 200, { overlays: TYPES.map(entry) });
  });
  route('PUT', new RegExp(`^/api/streamer/overlays/${KIND}$`), async (req, res, match) => {
    requireAdmin(req);
    const settings = settingsFrom(await readJson(req, 4096));
    const kind = match[1];
    run(`INSERT INTO overlay_profiles(kind,appearance) VALUES (?,?)
      ON CONFLICT(kind) DO UPDATE SET appearance=excluded.appearance`, kind, JSON.stringify(settings));
    sendJson(res, 200, entry(kind));
  });
  route('POST', new RegExp(`^/api/streamer/overlays/${KIND}/source$`), (req, res, match) => {
    requireAdmin(req);
    rateLimit(req, 'overlay-source', 30, 60000);
    const kind = match[1], key = rnd(32);
    run(`INSERT INTO overlay_profiles(kind,token_hash) VALUES (?,?)
      ON CONFLICT(kind) DO UPDATE SET token_hash=excluded.token_hash`, kind, sha256(key));
    const url = `${env.BASE_URL}/overlay?o=${kind}&layout=pro#key=${key}`;
    sendJson(res, 200, { url });
  });
  route('DELETE', new RegExp(`^/api/streamer/overlays/${KIND}/source$`), (req, res, match) => {
    requireAdmin(req);
    run('UPDATE overlay_profiles SET token_hash=NULL WHERE kind=?', match[1]);
    sendJson(res, 200, { hasSource: false });
  });
  route('GET', new RegExp(`^/api/overlay/config/${KIND}$`), (req, res, match) => {
    rateLimit(req, 'overlay-config', 180, 60000);
    const key = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1];
    const row = key && q1('SELECT appearance FROM overlay_profiles WHERE kind=? AND token_hash=?', match[1], sha256(key));
    if (!row) throw httpErr(401, 'OBS source is invalid or was revoked.');
    sendJson(res, 200, { settings: appearance(row) });
  });
}

module.exports = { install };
