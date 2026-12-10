'use strict';

const TYPES = new Set(['stream', 'qa', 'community']);
const STATUSES = new Set(['draft', 'published', 'cancelled']);
const MAX_DURATION = 7 * 86400000;
const MAX_DATE = Date.UTC(2100, 0, 1);
const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');
const icalText = (value) => value.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/[,;]/g, '\\$&');

function fold(line) {
  let bytes = 0, result = '';
  for (const character of line) {
    const size = Buffer.byteLength(character);
    if (bytes + size > 75) { result += '\r\n '; bytes = 1; }
    result += character;
    bytes += size;
  }
  return result;
}

function install(ctx) {
  const { db, q, q1, run, tx, route, send, sendJson, httpErr, readJson, currentUser, requireUser, requireAdmin, rateLimit, env, kick, hooks } = ctx;
  db.exec(`
    CREATE TABLE IF NOT EXISTS stream_events (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      kind TEXT NOT NULL,
      starts_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL,
      status TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_stream_events_start ON stream_events(starts_at, id);
    CREATE TABLE IF NOT EXISTS stream_interest (
      event_id INTEGER NOT NULL REFERENCES stream_events(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (event_id, user_id)
    );
  `);

  const eventById = (id) => q1('SELECT * FROM stream_events WHERE id=?', id);
  const eventData = (row) => ({
    id: row.id, title: row.title, description: row.description, kind: row.kind,
    startsAt: row.starts_at, endsAt: row.ends_at, status: row.status,
  });
  const channelUrl = () => 'https://kick.com/' + encodeURIComponent(kick.channelSlug());
  const openEvent = (row) => row?.status === 'published' && row.starts_at > Date.now();

  function parseEvent(body) {
    if (!body || typeof body !== 'object') throw httpErr(400, 'Enter the event details.');
    const { startsAt, endsAt, kind, status } = body;
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    if (!title || title.length > 100 || /[\r\n]/.test(title)) throw httpErr(400, 'Enter a title of 1–100 characters on one line.');
    if (description.length > 1000) throw httpErr(400, 'Description is limited to 1,000 characters.');
    if (!TYPES.has(kind) || !STATUSES.has(status)) throw httpErr(400, 'Choose an event type and status.');
    if (!Number.isSafeInteger(startsAt) || !Number.isSafeInteger(endsAt) || startsAt <= 0 ||
        endsAt >= MAX_DATE || endsAt <= startsAt || endsAt - startsAt > MAX_DURATION) {
      throw httpErr(400, 'The end must be after the start. Events are limited to seven days.');
    }
    return [title, description, kind, startsAt, endsAt, status, Date.now()];
  }

  route('GET', /^\/api\/schedule$/, (req, res) => {
    const user = currentUser(req);
    const now = Date.now();
    const rows = q(`SELECT e.*, i.user_id IS NOT NULL AS interested
      FROM stream_events e
      LEFT JOIN stream_interest i ON i.event_id=e.id AND i.user_id=?
      WHERE e.status IN ('published','cancelled') AND e.ends_at>?
      ORDER BY e.starts_at, e.id LIMIT 50`, user?.id ?? null, now);
    sendJson(res, 200, { now, channelUrl: channelUrl(), events: rows.map((row) => ({
      ...eventData(row), interested: Boolean(row.interested),
    })) });
  });

  route('PUT', /^\/api\/schedule\/(\d+)\/interest$/, async (req, res, match) => {
    const user = requireUser(req);
    rateLimit(req, 'stream-interest', 120, 60000);
    const body = await readJson(req, 2048);
    if (typeof body?.interested !== 'boolean') throw httpErr(400, 'Choose whether you are interested.');
    const id = Number(match[1]);
    const row = eventById(id);
    if (!row || row.status === 'draft') throw httpErr(404, 'Event not found.');
    if (!openEvent(row)) throw httpErr(409, 'Interest is closed for this event.');
    if (body.interested) run('INSERT OR IGNORE INTO stream_interest(event_id,user_id) VALUES(?,?)', id, user.id);
    else run('DELETE FROM stream_interest WHERE event_id=? AND user_id=?', id, user.id);
    sendJson(res, 200, { interested: body.interested });
  });

  route('GET', /^\/api\/schedule\/(\d+)\.ics$/, (req, res, match) => {
    const row = eventById(Number(match[1]));
    if (!row || row.status === 'draft') throw httpErr(404, 'Event not found.');
    const calendar = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Zephyr VIP//Stream Schedule//EN',
      'BEGIN:VEVENT', `UID:stream-${row.id}@${new URL(env.BASE_URL).hostname}`,
      `DTSTAMP:${stamp(row.updated_at)}`, `SEQUENCE:${row.revision}`,
      `DTSTART:${stamp(row.starts_at)}`, `DTEND:${stamp(row.ends_at)}`,
      `STATUS:${row.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED'}`,
      `SUMMARY:${icalText(row.title)}`, `DESCRIPTION:${icalText(row.description)}`,
      `URL:${channelUrl()}`, 'END:VEVENT', 'END:VCALENDAR', '',
    ].map(fold).join('\r\n');
    send(res, 200, calendar, {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="stream-${row.id}.ics"`,
      'Cache-Control': 'no-store',
    });
  });

  route('GET', /^\/api\/admin\/schedule$/, (req, res) => {
    requireAdmin(req, 'mod');
    const rows = q(`SELECT e.*, (SELECT count(*) FROM stream_interest i WHERE i.event_id=e.id) AS interest
      FROM stream_events e ORDER BY (e.ends_at>?) DESC, e.starts_at DESC, e.id DESC LIMIT 100`, Date.now());
    sendJson(res, 200, { events: rows.map((row) => ({
      ...eventData(row), revision: row.revision, interest: row.interest,
    })) });
  });

  route('POST', /^\/api\/admin\/schedule$/, async (req, res) => {
    requireAdmin(req, 'mod');
    const values = parseEvent(await readJson(req, 8192));
    if (values[5] === 'cancelled') throw httpErr(400, 'Create a draft or publish the event first.');
    const id = tx(() => {
      const result = run(`INSERT INTO stream_events(title,description,kind,starts_at,ends_at,status,updated_at)
        VALUES(?,?,?,?,?,?,?)`, ...values);
      const id = Number(result.lastInsertRowid);
      hooks.notifyStream(eventById(id));
      return id;
    });
    sendJson(res, 201, { id });
  });

  route('PUT', /^\/api\/admin\/schedule\/(\d+)$/, async (req, res, match) => {
    requireAdmin(req, 'mod');
    const id = Number(match[1]);
    const body = await readJson(req, 8192);
    const values = parseEvent(body);
    tx(() => {
      const row = eventById(id);
      if (!row) throw httpErr(404, 'Event not found.');
      if (body.revision !== row.revision) throw httpErr(409, 'This event was changed. Reload it before saving.');
      if (row.status === 'draft' && body.status === 'cancelled') throw httpErr(400, 'Publish the draft before cancelling it.');
      run(`UPDATE stream_events SET title=?,description=?,kind=?,starts_at=?,ends_at=?,status=?,updated_at=?,
        revision=revision+1 WHERE id=?`, ...values, id);
      hooks.notifyStream(eventById(id), row);
    });
    sendJson(res, 200, { id });
  });
}

module.exports = { install };
