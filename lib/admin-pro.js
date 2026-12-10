'use strict';

const fs = require('node:fs');
const { PERMISSIONS, moderatorPermissions } = require('./admin-access');
const DAY = 86400000;
const REPORT_STATES = ['open', 'reviewing', 'resolved', 'dismissed'];
const PAGE = 30;

function install({ db, q, q1, run, tx, route, sendJson, httpErr, readJson, requireAdmin, requireUser, rateLimit, hooks, getSetting, DB_FILE, kick }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_suspensions (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      until_at INTEGER, reason TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS moderation_reports (
      id INTEGER PRIMARY KEY, reporter_id INTEGER NOT NULL REFERENCES users(id),
      kind TEXT NOT NULL, target TEXT NOT NULL, description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open', resolution TEXT NOT NULL DEFAULT '',
      edited_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_reports_status ON moderation_reports(status,id DESC);
    CREATE INDEX IF NOT EXISTS idx_reports_reporter ON moderation_reports(reporter_id,created_at DESC);
  `);

  const suspension = (id) => q1('SELECT * FROM user_suspensions WHERE user_id=? AND (until_at IS NULL OR until_at>?)', id, Date.now());
  hooks.isAccountSuspended = (id) => Boolean(suspension(id));
  const communityBlocked = hooks.isBlocked;
  hooks.isBlocked = (user) => Boolean(user && (
    communityBlocked(user) || q1(`SELECT 1 FROM user_suspensions s JOIN users u ON u.id=s.user_id
      WHERE u.kick_id=? AND (s.until_at IS NULL OR s.until_at>?)`, String(user.kick_id), Date.now())
  ));

  function auditTransaction(req, change) {
    tx(() => {
      const details = change();
      hooks.audit(req, req.routePath, 200, details);
    });
    req.auditRecorded = true;
  }
  function cursor(url) {
    const before = Number(url.searchParams.get('before') || Number.MAX_SAFE_INTEGER);
    if (!Number.isSafeInteger(before) || before < 1) throw httpErr(400, 'Invalid page cursor.');
    return before;
  }
  function page(rows, key) {
    const more = rows.length > PAGE;
    if (more) rows.pop();
    return { [key]: rows, nextBefore: more ? rows.at(-1).id : null };
  }

  route('GET', /^\/api\/admin\/users$/, (req, res, match, url) => {
    requireAdmin(req, 'mod');
    const term = (url.searchParams.get('q') || '').trim().slice(0, 100);
    const mode = url.searchParams.get('status') || 'all';
    const status = { all: '1=1', active: 's.user_id IS NULL', suspended: 's.user_id IS NOT NULL' };
    if (!Object.hasOwn(status, mode)) throw httpErr(400, 'Invalid account status.');
    const rows = q(`SELECT u.id,u.username,u.kick_id AS kickId,u.created_at AS createdAt,
        coalesce(p.balance,0) AS points,s.user_id IS NOT NULL AS suspended,s.until_at AS suspendedUntil,s.reason
      FROM users u LEFT JOIN points p ON p.kick_id=u.kick_id
      LEFT JOIN user_suspensions s ON s.user_id=u.id AND (s.until_at IS NULL OR s.until_at>?)
      WHERE u.id<? AND (${status[mode]}) AND (?='' OR instr(lower(u.username),lower(?))>0 OR u.kick_id=?)
      ORDER BY u.id DESC LIMIT ?`, Date.now(), cursor(url), term, term, term, PAGE + 1);
    sendJson(res, 200, page(rows, 'users'));
  });

  route('PATCH', /^\/api\/admin\/users\/(\d+)\/suspension$/, async (req, res, match) => {
    requireAdmin(req, 'mod');
    const id = Number(match[1]);
    const body = await readJson(req, 2048);
    const { mode } = body || {};
    if (!['restore', 'day', 'week', 'indefinite'].includes(mode)) throw httpErr(400, 'Choose a suspension duration or restore access.');
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (mode !== 'restore' && (!reason || reason.length > 240)) throw httpErr(400, 'Enter a reason of 1–240 characters.');
    if (!q1('SELECT id FROM users WHERE id=?', id)) throw httpErr(404, 'User not found.');
    const now = Date.now();
    const until = mode === 'day' ? now + DAY : mode === 'week' ? now + 7 * DAY : null;
    auditTransaction(req, () => {
      if (mode === 'restore') {
        if (!run('DELETE FROM user_suspensions WHERE user_id=?', id).changes) throw httpErr(409, 'This account has no suspension.');
      } else {
        run(`INSERT INTO user_suspensions(user_id,until_at,reason,created_at) VALUES (?,?,?,?)
          ON CONFLICT(user_id) DO UPDATE SET until_at=excluded.until_at,reason=excluded.reason,created_at=excluded.created_at`, id, until, reason, now);
        run('DELETE FROM sessions WHERE user_id=?', id);
      }
      return { type: 'user-suspension', id, outcome: mode, until };
    });
    sendJson(res, 200, { ok: true, suspended: mode !== 'restore', until });
  });

  route('GET', /^\/api\/admin\/access$/, (req, res) => {
    requireAdmin(req);
    const staff = q("SELECT id,username,role,permissions_json,totp_enc<>'' AS totp FROM admins ORDER BY username_lc").map((row) => ({
      id: row.id, username: row.username, role: row.role, totp: Boolean(row.totp),
      permissions: row.role === 'owner' ? PERMISSIONS : moderatorPermissions(row.permissions_json),
    }));
    sendJson(res, 200, { staff, permissions: PERMISSIONS });
  });
  route('PATCH', /^\/api\/admin\/access\/(\d+)$/, async (req, res, match) => {
    const actor = requireAdmin(req);
    const id = Number(match[1]);
    const body = await readJson(req, 2048);
    if (!['owner', 'mod'].includes(body?.role) || !Array.isArray(body.permissions) ||
        body.permissions.some((item) => !PERMISSIONS.includes(item))) throw httpErr(400, 'Choose a role and valid permissions.');
    const grants = body.role === 'owner' ? PERMISSIONS : PERMISSIONS.filter((item) => body.permissions.includes(item));
    auditTransaction(req, () => {
      const current = q1('SELECT id,role,permissions_json FROM admins WHERE id=?', id);
      if (!current) throw httpErr(404, 'Staff account not found.');
      if (body.role !== current.role && (actor.adminId === id ||
          (current.role === 'owner' && q1("SELECT count(*) AS total FROM admins WHERE role='owner'").total <= 1))) {
        throw httpErr(409, 'You cannot change your own role or remove the last owner.');
      }
      const before = current.role === 'owner' ? PERMISSIONS : moderatorPermissions(current.permissions_json);
      const changed = current.role !== body.role || JSON.stringify(grants) !== JSON.stringify(before);
      if (changed) {
        run('UPDATE admins SET role=?,permissions_json=? WHERE id=?', body.role, JSON.stringify(grants), id);
        run('DELETE FROM admin_sessions WHERE admin_id=?', id);
      }
      return { type: 'staff-access', id, before: current.role, after: body.role, permissionsBefore: before, permissions: grants, changed };
    });
    sendJson(res, 200, { ok: true });
  });

  route('POST', /^\/api\/me\/reports$/, async (req, res) => {
    const user = requireUser(req);
    rateLimit(req, 'member-reports', 30, 60000);
    const body = await readJson(req, 4096);
    const kind = body?.kind;
    const target = typeof body?.target === 'string' ? body.target.trim() : '';
    const description = typeof body?.description === 'string' ? body.description.trim() : '';
    if (!['site', 'profile', 'giveaway'].includes(kind) || description.length < 10 || description.length > 1000) {
      throw httpErr(400, 'Choose a subject and describe the problem in 10–1,000 characters.');
    }
    if (kind === 'profile' && (!/^[a-z0-9_-]{1,120}$/.test(target) || !hooks.hasPublicProfile(target))) throw httpErr(404, 'Profile not found.');
    if (kind === 'giveaway' && (!/^\d{1,15}$/.test(target) || !q1('SELECT 1 FROM giveaways WHERE id=?', Number(target)))) {
      throw httpErr(404, 'Giveaway not found.');
    }
    const now = Date.now();
    const id = tx(() => {
      if (q1('SELECT count(*) AS total FROM moderation_reports WHERE reporter_id=? AND created_at>=?', user.id, now - DAY).total >= 8) {
        throw httpErr(429, 'Daily report limit reached.');
      }
      return Number(run('INSERT INTO moderation_reports(reporter_id,kind,target,description,created_at,updated_at) VALUES(?,?,?,?,?,?)',
        user.id, kind, kind === 'site' ? '' : target, description, now, now).lastInsertRowid);
    });
    sendJson(res, 201, { id });
  });
  route('GET', /^\/api\/me\/reports$/, (req, res) => {
    const user = requireUser(req);
    sendJson(res, 200, { reports: q('SELECT id,kind,target,status,created_at AS createdAt FROM moderation_reports WHERE reporter_id=? ORDER BY id DESC LIMIT 30', user.id) });
  });
  route('GET', /^\/api\/admin\/reports$/, (req, res, match, url) => {
    requireAdmin(req, 'mod');
    const mode = url.searchParams.get('status') || 'open';
    if (!['all', ...REPORT_STATES].includes(mode)) throw httpErr(400, 'Invalid report status.');
    const rows = q(`SELECT r.id,r.kind,r.target,r.description,r.status,r.resolution,r.edited_by AS editedBy,r.created_at AS createdAt,
      r.updated_at AS updatedAt,r.revision,u.username AS reporter
      FROM moderation_reports r JOIN users u ON u.id=r.reporter_id
      WHERE r.id<? AND (?='all' OR r.status=?) ORDER BY r.id DESC LIMIT ?`, cursor(url), mode, mode, PAGE + 1);
    sendJson(res, 200, page(rows, 'reports'));
  });
  route('PATCH', /^\/api\/admin\/reports\/(\d+)$/, async (req, res, match) => {
    const actor = requireAdmin(req, 'mod');
    const id = Number(match[1]);
    const body = await readJson(req, 4096);
    const note = typeof body?.note === 'string' ? body.note.trim() : '';
    if (!REPORT_STATES.includes(body?.status) || !Number.isSafeInteger(body.revision) || note.length > 600 ||
        (['resolved', 'dismissed'].includes(body.status) && !note)) throw httpErr(400, 'Choose a status. Closing a report requires a note.');
    auditTransaction(req, () => {
      const report = q1('SELECT status,revision FROM moderation_reports WHERE id=?', id);
      if (!report) throw httpErr(404, 'Report not found.');
      if (report.revision !== body.revision) throw httpErr(409, 'This report has changed. Reload it to continue.');
      run('UPDATE moderation_reports SET status=?,resolution=?,edited_by=?,updated_at=?,revision=revision+1 WHERE id=?',
        body.status, note, actor.name, Date.now(), id);
      return { type: 'report-review', id, before: report.status, after: body.status };
    });
    sendJson(res, 200, { ok: true });
  });

  const buckets = new Array(15);
  hooks.recordApiStatus = (status, ms) => {
    const minute = Math.floor(Date.now() / 60000);
    const index = minute % buckets.length;
    if (buckets[index]?.minute !== minute) buckets[index] = { minute, requests: 0, errors: 0, totalMs: 0 };
    const bucket = buckets[index];
    bucket.requests += 1;
    bucket.errors += Number(status >= 500);
    bucket.totalMs += Math.max(0, ms);
  };
  route('GET', /^\/api\/admin\/monitoring$/, (req, res) => {
    requireAdmin(req);
    const now = Date.now(), minute = Math.floor(now / 60000);
    const recent = buckets.filter((bucket) => bucket.minute > minute - buckets.length && bucket.minute <= minute);
    const total = (key) => recent.reduce((sum, item) => sum + item[key], 0);
    const requests = total('requests');
    const lastBackupAt = Number(getSetting('last_backup_at', 0)) || null;
    const lastKickUpdate = hooks.liveState()?.updatedAt || null;
    sendJson(res, 200, {
      checkedAt: now, uptimeSec: Math.round(process.uptime()),
      database: { ok: q1('SELECT 1 AS ok').ok === 1,
        bytes: (fs.statSync(DB_FILE, { throwIfNoEntry: false })?.size || 0) + (fs.statSync(DB_FILE + '-wal', { throwIfNoEntry: false })?.size || 0) },
      backup: { lastAt: lastBackupAt, state: !lastBackupAt ? 'missing' : now - lastBackupAt > 26 * 3600000 ? 'overdue' : 'recent' },
      kick: { connected: Boolean(kick.channelRow()), lastWebhookAt: Number(getSetting('wh_last', 0)) || null,
        lastLiveUpdateAt: lastKickUpdate },
      requestWindow: { minutes: buckets.length, requests, errors: total('errors'), averageMs: requests ? Math.round(total('totalMs') / requests) : null },
      syncErrors: q("SELECT id,name,last_sync_at AS lastAt FROM casinos WHERE sync_enabled=1 AND last_sync_status LIKE 'error%' ORDER BY name"),
      openReports: q1("SELECT count(*) AS total FROM moderation_reports WHERE status IN ('open','reviewing')").total,
      staffWithout2fa: q1("SELECT count(*) AS total FROM admins WHERE totp_enc=''").total,
    });
  });
}

module.exports = { install };
