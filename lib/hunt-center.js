'use strict';

const PAGE_SIZE = 12;

function install({ db, q, q1, route, sendJson, httpErr, engage }) {
  db.exec('CREATE INDEX IF NOT EXISTS idx_hunts_status_id ON hunts(status, id DESC)');

  route('GET', /^\/api\/hunts\/archive$/, (req, res, match, url) => {
    const status = url.searchParams.get('status') || 'all';
    const search = (url.searchParams.get('q') || '').trim().slice(0, 100);
    const before = url.searchParams.has('before') ? Number(url.searchParams.get('before')) : Number.MAX_SAFE_INTEGER;
    if (!['all', 'active', 'finished'].includes(status) || !Number.isSafeInteger(before) || before < 1) {
      throw httpErr(400, 'Invalid archive filter.');
    }

    const filters = ["h.data_source != 'demo' OR ? = 1"];
    const args = [Number(url.searchParams.get('demo') === '1')];
    if (status !== 'all') {
      filters.push('h.status=?');
      args.push(status);
    }
    if (search) {
      filters.push(`instr(lower(h.title),lower(?))>0 OR EXISTS (
        SELECT 1 FROM hunt_bonuses s WHERE s.hunt_id=h.id AND instr(lower(s.game),lower(?))>0)`);
      args.push(search, search);
    }
    const where = filters.map((filter) => '(' + filter + ')').join(' AND ');
    const summary = q1(`SELECT count(DISTINCT h.id) AS sessions,
      count(DISTINCT CASE WHEN h.status='finished' THEN h.id END) AS finished,
      count(b.win) AS opened,
      max(CASE WHEN b.bet>0 THEN round(b.win / b.bet, 2) END) AS bestMultiplier
      FROM hunts h LEFT JOIN hunt_bonuses b ON b.hunt_id=h.id WHERE ${where}`, ...args);

    const sessions = q(`SELECT h.* FROM hunts h WHERE ${where} AND h.id<? ORDER BY h.id DESC LIMIT ?`, ...args, before, PAGE_SIZE + 1);
    const more = sessions.length > PAGE_SIZE;
    if (more) sessions.pop();
    const bonuses = new Map(sessions.map((hunt) => [hunt.id, []]));
    if (sessions.length) {
      const placeholders = sessions.map(() => '?').join(',');
      const rows = q(`SELECT hunt_id,game,bet,win FROM hunt_bonuses WHERE hunt_id IN (${placeholders}) ORDER BY pos,id`,
        ...sessions.map((hunt) => hunt.id));
      for (const row of rows) bonuses.get(row.hunt_id).push(row);
    }
    sendJson(res, 200, {
      summary, nextBefore: more ? sessions.at(-1).id : null,
      hunts: sessions.map((hunt) => ({ ...engage.huntBase(hunt), stats: engage.huntStats(hunt, bonuses.get(hunt.id)) })),
    });
  });
}

module.exports = { install };
