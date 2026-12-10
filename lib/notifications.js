'use strict';

const TYPES = ['giveaway', 'win', 'stream'];
const PAGE_SIZE = 20;

function install({ db, q, q1, run, tx, route, sendJson, httpErr, readJson, requireUser, rateLimit, hooks }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_key TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL CHECK (kind IN ('giveaway','win','stream')),
      source_id INTEGER NOT NULL,
      recipient_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      target TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON notifications(recipient_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_source ON notifications(kind, source_id);
    CREATE TABLE IF NOT EXISTS notification_reads (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      notification_id INTEGER NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
      read_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, notification_id)
    );
    CREATE INDEX IF NOT EXISTS idx_notification_reads_item ON notification_reads(notification_id);
    CREATE TABLE IF NOT EXISTS notification_mutes (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('giveaway','win','stream')),
      PRIMARY KEY (user_id, kind)
    );
  `);

  const insert = (key, kind, source, recipient, title, message, target) => run(
    `INSERT INTO notifications(event_key,kind,source_id,recipient_id,title,message,target,created_at)
     VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(event_key) DO NOTHING`,
    key, kind, source, recipient, title, message, target, Date.now()
  );
  hooks.notifyGiveaway = (id, title) =>
    insert(`giveaway:${id}`, 'giveaway', id, null, title, 'A new giveaway is open. See the prize and entry requirements.', '/giveaways');
  hooks.notifyWin = (id, userId, title, round = 0) =>
    insert(`win:${id}:${round}`, 'win', id, userId, title, 'You were selected as a winner. See the result and verification details.', `/verify/${id}`);
  hooks.notifyStream = (event, before) => {
    if (event.status === 'draft') {
      if (before && before.status !== 'draft') run("DELETE FROM notifications WHERE kind='stream' AND source_id=?", event.id);
      return;
    }
    if (event.ends_at <= Date.now()) return;
    let message;
    if (event.status === 'cancelled' && before?.status === 'published') message = 'This stream event was cancelled.';
    if (event.status === 'published') {
      if (before?.status !== 'published') message = 'A new event was added to the stream schedule.';
      else if (before.starts_at !== event.starts_at || before.ends_at !== event.ends_at) message = 'The time for this stream event changed.';
    }
    if (message) insert(`stream:${event.id}:${event.revision}`, 'stream', event.id, null, event.title, message, `/schedule#stream-${event.id}`);
  };

  const visible = `(n.recipient_id IS NULL OR n.recipient_id=?)
    AND NOT EXISTS (SELECT 1 FROM notification_mutes m WHERE m.user_id=? AND m.kind=n.kind)`;
  const readJoin = 'LEFT JOIN notification_reads r ON r.notification_id=n.id AND r.user_id=?';
  const unread = (id) => q1(`SELECT count(*) AS total FROM notifications n ${readJoin}
    WHERE ${visible} AND r.read_at IS NULL`, id, id, id).total;
  const preferences = (id) => {
    const muted = new Set(q('SELECT kind FROM notification_mutes WHERE user_id=?', id).map((row) => row.kind));
    return Object.fromEntries(TYPES.map((type) => [type, !muted.has(type)]));
  };

  route('GET', /^\/api\/account\/notifications\/unread$/, (req, res) => {
    sendJson(res, 200, { unread: unread(requireUser(req).id) });
  });
  route('GET', /^\/api\/account\/notifications$/, (req, res, match, url) => {
    const { id } = requireUser(req);
    const cursor = url.searchParams.has('before') ? Number(url.searchParams.get('before')) : Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(cursor) || cursor < 1) throw httpErr(400, 'Invalid notification cursor.');
    const items = q(`SELECT n.id,n.kind,n.title,n.message,n.target,n.created_at AS createdAt,r.read_at AS readAt
      FROM notifications n ${readJoin} WHERE ${visible} AND n.id<? ORDER BY n.id DESC LIMIT ?`,
    id, id, id, cursor, PAGE_SIZE + 1);
    const more = items.length > PAGE_SIZE;
    if (more) items.pop();
    sendJson(res, 200, { items, unread: unread(id), preferences: preferences(id), nextBefore: more ? items.at(-1).id : null });
  });

  route('PATCH', /^\/api\/account\/notifications\/preferences$/, async (req, res) => {
    const { id } = requireUser(req);
    rateLimit(req, 'notification-prefs', 60, 60000);
    const body = await readJson(req, 2048);
    if (!TYPES.every((type) => typeof body?.[type] === 'boolean')) throw httpErr(400, 'Choose a setting for each notification type.');
    tx(() => {
      for (const type of TYPES) {
        if (body[type]) run('DELETE FROM notification_mutes WHERE user_id=? AND kind=?', id, type);
        else run('INSERT OR IGNORE INTO notification_mutes(user_id,kind) VALUES (?,?)', id, type);
      }
    });
    sendJson(res, 200, { preferences: preferences(id), unread: unread(id) });
  });

  route('PATCH', /^\/api\/account\/notifications\/(\d+)$/, (req, res, match) => {
    const { id } = requireUser(req);
    const item = Number(match[1]);
    rateLimit(req, 'notification-read', 120, 60000);
    if (!q1(`SELECT 1 FROM notifications n WHERE n.id=? AND ${visible}`, item, id, id)) {
      throw httpErr(404, 'Notification not found.');
    }
    run('INSERT OR IGNORE INTO notification_reads(user_id,notification_id,read_at) VALUES (?,?,?)', id, item, Date.now());
    sendJson(res, 200, { unread: unread(id) });
  });

  route('PATCH', /^\/api\/account\/notifications\/read-all$/, async (req, res) => {
    const { id } = requireUser(req);
    rateLimit(req, 'notification-read', 120, 60000);
    const body = await readJson(req, 2048);
    if (!Number.isSafeInteger(body?.through) || body.through < 1) throw httpErr(400, 'Invalid notification marker.');
    run(`INSERT OR IGNORE INTO notification_reads(user_id,notification_id,read_at)
      SELECT ?,n.id,? FROM notifications n WHERE n.id<=? AND ${visible}`, id, Date.now(), body.through, id, id);
    sendJson(res, 200, { unread: unread(id) });
  });
}

module.exports = { install };
