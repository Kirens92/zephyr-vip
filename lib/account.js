'use strict';

function install({ db, q, q1, run, route, sendJson, httpErr, readJson, requireUser, rateLimit, hooks }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_profiles (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      bio TEXT NOT NULL DEFAULT '',
      is_public INTEGER NOT NULL DEFAULT 0,
      show_statistics INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_entries_user_activity ON entries(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_point_log_account ON point_log(points_id, id DESC);
  `);

  const tiers = ['Newcomer', 'Regular', 'Active', 'Veteran', 'Elite', 'Legend'];
  const slug = (user) => (user.username.toLowerCase().replace(/[^a-z0-9_]+/g, '-').replace(/^-+|-+$/g, '') || 'viewer') + '-' + user.id;
  const profile = (id) => q1('SELECT * FROM user_profiles WHERE user_id=?', id);
  const publicUrl = (user) => '/user/' + slug(user);

  function progress(user) {
    const entries = q1('SELECT COUNT(*) AS total FROM entries WHERE user_id=?', user.id).total;
    const wins = q1("SELECT COUNT(*) AS total FROM giveaways WHERE winner_user_id=? AND status='drawn'", user.id).total;
    const chats = q1(`
      SELECT COUNT(DISTINCT date(l.ts / 1000, 'unixepoch')) AS total
      FROM point_log l JOIN points p ON p.id=l.points_id
      WHERE p.kick_id=? AND l.reason='chat' AND l.delta>0`, user.kick_id).total;
    const level = Math.min(50, Math.floor((entries + chats) / 5) + 1);
    const rank = tiers[[5, 10, 20, 30, 40].filter((limit) => level > limit).length];
    const achievements = [
      { name: 'First sign-in', unlocked: true },
      { name: 'First giveaway', unlocked: entries >= 1 },
      { name: '10 giveaways', unlocked: entries >= 10 },
      { name: '50 giveaways', unlocked: entries >= 50 },
      { name: 'First win', unlocked: wins >= 1 },
      { name: '100 chat days', unlocked: chats >= 100 },
    ];
    return { level, rank, entries, wins, chats, achievements };
  }

  const accountData = (user) => {
    const settings = profile(user.id);
    return {
      username: user.username, createdAt: user.created_at, bio: settings?.bio || '',
      public: Boolean(settings?.is_public), showStatistics: Boolean(settings?.show_statistics),
      publicUrl: settings?.is_public ? publicUrl(user) : null,
    };
  };

  function visibleProfile(name) {
    const id = Number(name.split('-').at(-1));
    if (!Number.isSafeInteger(id) || id < 1) return null;
    const user = q1(`SELECT u.*, p.bio, p.show_statistics FROM users u
      JOIN user_profiles p ON p.user_id=u.id WHERE u.id=? AND p.is_public=1`, id);
    return user && slug(user) === name && !hooks.isAccountSuspended(user.id) ? user : null;
  }
  hooks.hasPublicProfile = (name) => Boolean(visibleProfile(name));

  route('GET', /^\/api\/account(?:\/profile)?$/, (req, res) => {
    sendJson(res, 200, accountData(requireUser(req)));
  });
  route('PATCH', /^\/api\/account\/profile$/, async (req, res) => {
    const user = requireUser(req);
    rateLimit(req, 'account-profile', 30, 60000);
    const body = await readJson(req, 4096);
    if (typeof body?.bio !== 'string' || body.bio.length > 300 ||
        typeof body.public !== 'boolean' || typeof body.showStatistics !== 'boolean') {
      throw httpErr(400, 'Enter a bio of up to 300 characters and choose a visibility setting.');
    }
    run(`INSERT INTO user_profiles(user_id,bio,is_public,show_statistics) VALUES(?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET bio=excluded.bio,is_public=excluded.is_public,show_statistics=excluded.show_statistics`,
    user.id, body.bio.trim(), Number(body.public), Number(body.showStatistics));
    sendJson(res, 200, accountData(user));
  });
  route('GET', /^\/api\/user\/([a-z0-9_-]+)$/, (req, res, match) => {
    const user = visibleProfile(match[1]);
    if (!user) throw httpErr(404, 'Profile not found.');
    const data = { username: user.username, avatar: user.avatar, bio: user.bio, createdAt: user.created_at };
    if (user.show_statistics) {
      const { level, rank, entries, wins, achievements } = progress(user);
      data.statistics = { level, rank, entries, wins, achievements: achievements.filter((item) => item.unlocked) };
    }
    sendJson(res, 200, data);
  });
  route('GET', /^\/api\/account\/achievements$/, (req, res) => {
    sendJson(res, 200, progress(requireUser(req)));
  });
  route('GET', /^\/api\/account\/activity$/, (req, res) => {
    const { id } = requireUser(req);
    const events = q(`SELECT e.created_at AS at, 'entry' AS kind, g.title, g.id AS giveawayId
      FROM entries e JOIN giveaways g ON g.id=e.giveaway_id WHERE e.user_id=?
      UNION ALL SELECT drawn_at, 'win', title, id FROM giveaways WHERE winner_user_id=? AND status='drawn'
      UNION ALL SELECT o.created_at, 'reward', i.name, NULL FROM shop_orders o
        JOIN shop_items i ON i.id=o.item_id WHERE o.user_id=?
      ORDER BY at DESC, kind, giveawayId DESC LIMIT 30`, id, id, id);
    sendJson(res, 200, { events });
  });
  route('GET', /^\/api\/account\/points$/, (req, res) => {
    const user = requireUser(req);
    const points = q1('SELECT id,balance FROM points WHERE kick_id=?', user.kick_id);
    const transactions = points ? q(`SELECT ts,delta,reason,balance_before AS before,balance_after AS after
      FROM point_log WHERE points_id=? ORDER BY id DESC LIMIT 30`, points.id) : [];
    sendJson(res, 200, { balance: points?.balance ?? 0, transactions });
  });
}

module.exports = { install };
