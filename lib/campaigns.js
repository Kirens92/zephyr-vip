'use strict';

const DAY = 86400000;
const STATUSES = ['draft', 'published', 'paused'];

function install({ db, q, q1, run, addColumn, route, sendJson, httpErr, readJson, requireAdmin, hooks }) {
  db.exec(`CREATE TABLE IF NOT EXISTS partner_campaigns (
    id INTEGER PRIMARY KEY,
    casino_id INTEGER NOT NULL REFERENCES casinos(id) ON DELETE CASCADE,
    title TEXT NOT NULL, summary TEXT NOT NULL, terms TEXT NOT NULL, code TEXT NOT NULL,
    target TEXT NOT NULL, status TEXT NOT NULL, starts_at INTEGER, ends_at INTEGER,
    updated_at INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_campaign_partner ON partner_campaigns(casino_id,status,id DESC);
  CREATE INDEX IF NOT EXISTS idx_click_report ON events(ts,ref_id) WHERE type='click';
  CREATE INDEX IF NOT EXISTS idx_conversion_click ON conversions(click_id,casino_id) WHERE click_id IS NOT NULL;`);
  addColumn('events', 'campaign_id', 'INTEGER');
  addColumn('casinos', 'profile_updated_at', 'INTEGER');
  addColumn('casinos', 'terms_url', "TEXT NOT NULL DEFAULT ''");

  const live = "status='published' AND (starts_at IS NULL OR starts_at<=?) AND (ends_at IS NULL OR ends_at>?)";
  const byId = (id) => q1('SELECT * FROM partner_campaigns WHERE id=?', id);
  const publicCampaign = (row) => ({
    id: row.id, casinoId: row.casino_id, title: row.title, summary: row.summary, terms: row.terms, code: row.code,
    startsAt: row.starts_at, endsAt: row.ends_at,
  });
  const adminCampaign = (row, now) => ({
    ...publicCampaign(row), target: row.target, status: row.status, revision: row.revision, updatedAt: row.updated_at,
    visibility: row.status !== 'published' ? row.status : row.ends_at !== null && row.ends_at <= now ? 'ended'
      : row.starts_at !== null && row.starts_at > now ? 'scheduled' : 'active',
  });
  hooks.activeCampaign = (id) => {
    const now = Date.now();
    return q1(`SELECT * FROM partner_campaigns WHERE id=? AND ${live}`, id, now, now);
  };
  hooks.partnerOffers = () => {
    const now = Date.now();
    const all = new Map();
    for (const row of q(`SELECT * FROM partner_campaigns WHERE ${live} ORDER BY id DESC`, now, now)) {
      if (!all.has(row.casino_id)) all.set(row.casino_id, []);
      all.get(row.casino_id).push(publicCampaign(row));
    }
    return all;
  };

  function parse(body) {
    const { partnerId, status, startsAt, endsAt } = body || {};
    if (!STATUSES.includes(status) || !Number.isSafeInteger(partnerId) || !q1('SELECT 1 FROM casinos WHERE id=?', partnerId)) {
      throw httpErr(400, 'Choose a partner and a campaign status.');
    }
    for (const time of [startsAt, endsAt]) {
      if (time !== null && (!Number.isSafeInteger(time) || time < 0 || time >= Date.UTC(2100, 0, 1))) {
        throw httpErr(400, 'Enter a valid start and end date.');
      }
    }
    if (startsAt !== null && endsAt !== null && startsAt >= endsAt) throw httpErr(400, 'End must be after start.');
    const title = String(body.title || '').trim().slice(0, 100);
    const summary = String(body.summary || '').trim().slice(0, 300);
    const terms = String(body.terms || '').trim().slice(0, 3000);
    const code = String(body.code || '').trim().slice(0, 40);
    const target = String(body.target || '').trim().slice(0, 2000);
    if (!title || (status === 'published' && (!summary || !terms))) {
      throw httpErr(400, 'Add a title, an offer summary and the terms before publishing.');
    }
    if (target) {
      try {
        const url = new URL(target);
        if (url.protocol !== 'https:' || url.username || url.password) throw new Error();
      } catch { throw httpErr(400, 'The campaign link must use HTTPS.'); }
    }
    return [partnerId, title, summary, terms, code, target, status, startsAt, endsAt, Date.now()];
  }

  route('GET', /^\/api\/admin\/campaigns$/, (req, res) => {
    requireAdmin(req);
    const now = Date.now();
    sendJson(res, 200, {
      campaigns: q('SELECT * FROM partner_campaigns ORDER BY id DESC').map((row) => adminCampaign(row, now)),
      partners: q('SELECT id,name,active,sub_param AS subParam FROM casinos ORDER BY name,id'),
    });
  });
  route('POST', /^\/api\/admin\/campaigns$/, async (req, res) => {
    requireAdmin(req);
    const values = parse(await readJson(req, 12288));
    const result = run(`INSERT INTO partner_campaigns(casino_id,title,summary,terms,code,target,status,starts_at,ends_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`, ...values);
    sendJson(res, 201, adminCampaign(byId(Number(result.lastInsertRowid)), Date.now()));
  });
  route('PUT', /^\/api\/admin\/campaigns\/(\d+)$/, async (req, res, match) => {
    requireAdmin(req);
    const id = Number(match[1]);
    const body = await readJson(req, 12288);
    const [partnerId, ...values] = parse(body);
    const current = byId(id);
    if (!current) throw httpErr(404, 'Campaign not found.');
    if (current.casino_id !== partnerId) throw httpErr(400, 'A saved campaign keeps its original partner.');
    const result = run(`UPDATE partner_campaigns SET title=?,summary=?,terms=?,code=?,target=?,status=?,starts_at=?,ends_at=?,updated_at=?,
      revision=revision+1 WHERE id=? AND revision=?`, ...values, id, Number.isSafeInteger(body.revision) ? body.revision : -1);
    if (!result.changes) throw httpErr(409, 'This campaign changed. Reload it before saving.');
    sendJson(res, 200, adminCampaign(byId(id), Date.now()));
  });

  route('GET', /^\/api\/admin\/campaign-reports$/, (req, res, match, url) => {
    requireAdmin(req);
    const days = Number(url.searchParams.get('days') || 30);
    if (![7, 30, 90].includes(days)) throw httpErr(400, 'Choose a 7-, 30- or 90-day report.');
    const since = Date.now() - days * DAY;
    const rows = q(`WITH clicks AS (
        SELECT e.id, e.ref_id AS partnerId, e.campaign_id AS campaignId FROM events e
        JOIN casinos p ON p.id=e.ref_id WHERE e.type='click' AND e.ts>=?
      ), postbacks AS (
        SELECT clicks.id,
          sum(c.event='registration') AS registrations, sum(c.event='deposit') AS deposits, sum(c.event='ftd') AS firstDeposits
        FROM clicks JOIN conversions c ON c.click_id=clicks.id AND c.casino_id=clicks.partnerId
        GROUP BY clicks.id
      )
      SELECT partnerId,campaignId,count(*) AS clicks,
        coalesce(sum(registrations),0) AS registrations, count(CASE WHEN registrations>0 THEN 1 END) AS registeredClicks,
        coalesce(sum(deposits),0) AS deposits, coalesce(sum(firstDeposits),0) AS firstDeposits
      FROM clicks LEFT JOIN postbacks USING(id) GROUP BY partnerId,campaignId`, since);
    const unattributed = q(`SELECT c.casino_id AS partnerId,
        sum(c.event='registration') AS registrations, sum(c.event='deposit') AS deposits, sum(c.event='ftd') AS firstDeposits
      FROM conversions c JOIN casinos p ON p.id=c.casino_id WHERE c.ts>=? AND NOT EXISTS
        (SELECT 1 FROM events e WHERE e.id=c.click_id AND e.type='click' AND e.ref_id=c.casino_id)
      GROUP BY c.casino_id`, since);
    sendJson(res, 200, { days, since, rows, unattributed });
  });
}

module.exports = { install };
