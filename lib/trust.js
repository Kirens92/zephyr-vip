'use strict';
/**
 * Trust & operations: admin accounts (roles, TOTP 2FA), audit log, database backups, health,
 * responsible-gambling / geo settings, viewer promo opt-out.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PERMISSIONS, moderatorPermissions } = require('./admin-access');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32enc = (buf) => { let bits = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); let out = ''; for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; };
const b32dec = (s) => { let bits = ''; for (const ch of String(s).replace(/=+$/, '').toUpperCase()) { const v = B32.indexOf(ch); if (v >= 0) bits += v.toString(2).padStart(5, '0'); } const bytes = []; for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(bytes); };
function hotp(key, counter) { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(counter)); const h = crypto.createHmac('sha1', key).update(b).digest(); const o = h[19] & 15; return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1000000).padStart(6, '0'); }
function totpOk(secretB32, code) {
  const want = String(code || '').replace(/\s/g, ''); if (!/^\d{6}$/.test(want)) return false;
  const key = b32dec(secretB32), c = Math.floor(Date.now() / 30000);
  return [-1, 0, 1].some((d) => hotp(key, c + d) === want);
}
const hashPw = (pw) => { const salt = crypto.randomBytes(16); return `scrypt:${salt.toString('hex')}:${crypto.scryptSync(pw, salt, 64).toString('hex')}`; };
function checkPw(pw, stored) {
  const [, salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const h = crypto.scryptSync(String(pw), Buffer.from(salt, 'hex'), 64), want = Buffer.from(hash, 'hex');
  return h.length === want.length && crypto.timingSafeEqual(h, want);
}
const DUMMY = hashPw('x'.repeat(16));

function install(ctx) {
  const { db, q, q1, run, tx, getSetting, setSetting, route, httpErr, send, sendJson, readJson, requireAdmin, requireUser, rateLimit, hooks, env, sha256, rnd, parseCookies, clientIp, DB_FILE, seal, open } = ctx;

  db.exec(`
CREATE TABLE IF NOT EXISTS admins(
  id INTEGER PRIMARY KEY, username TEXT NOT NULL, username_lc TEXT NOT NULL UNIQUE, pw TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'mod',
  totp_enc TEXT NOT NULL DEFAULT '', totp_pending_enc TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, last_login INTEGER);
CREATE TABLE IF NOT EXISTS admin_sessions(id TEXT PRIMARY KEY, admin_id INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, status INTEGER, who TEXT);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit(ts);
`);
  ctx.addColumn('admins', 'permissions_json', 'TEXT');
  ctx.addColumn('audit', 'details_json', 'TEXT');
  const SESSION_MS = 12 * 3600 * 1000;
  const cookieOpts = `Path=/; HttpOnly; SameSite=Strict${env.BASE_URL.startsWith('https://') ? '; Secure' : ''}`;

  /* ---------- sessions ---------- */
  hooks.adminSession = (req) => {
    const sid = parseCookies(req).asid; if (!sid) return null;
    const r = q1(`SELECT a.id, a.username, a.role, a.totp_enc, a.permissions_json FROM admin_sessions s JOIN admins a ON a.id=s.admin_id WHERE s.id=? AND s.expires_at>?`, sha256(sid), Date.now());
    return r ? { adminId: r.id, name: r.username, role: r.role, via: 'session', totp: Boolean(r.totp_enc),
      permissions: r.role === 'owner' ? PERMISSIONS : moderatorPermissions(r.permissions_json) } : null;
  };
  const strong = (pw) => typeof pw === 'string' && pw.length >= 10 && pw.length <= 200;
  const nameOk = (n) => /^[A-Za-z0-9_.\-]{3,30}$/.test(String(n || ''));

  route('POST', /^\/api\/admin\/session\/login$/, async (req, res) => {
    rateLimit(req, 'alogin', 10, 300000);
    const b = await readJson(req, 4096);
    const a = q1('SELECT * FROM admins WHERE username_lc=?', String(b.username || '').trim().toLowerCase());
    const pwOk = checkPw(b.password, a ? a.pw : DUMMY);
    if (!a || !pwOk) throw httpErr(401, 'Invalid credentials');
    if (a.totp_enc) {
      if (!b.code) throw httpErr(401, 'Enter the 6-digit code from your authenticator app', 'TOTP_REQUIRED');
      if (!totpOk(open(a.totp_enc), b.code)) throw httpErr(401, 'Invalid credentials');
    }
    const sid = rnd(32);
    run('DELETE FROM admin_sessions WHERE expires_at<?', Date.now());
    run('INSERT INTO admin_sessions(id,admin_id,expires_at) VALUES(?,?,?)', sha256(sid), a.id, Date.now() + SESSION_MS);
    run('UPDATE admins SET last_login=? WHERE id=?', Date.now(), a.id);
    run('INSERT INTO audit(ts,actor,action,status,who) VALUES(?,?,?,?,?)', Date.now(), a.username, 'LOGIN', 200, sha256(clientIp(req) + '|audit').slice(0, 10));
    sendJson(res, 200, { ok: true, name: a.username, role: a.role }, { 'Set-Cookie': `asid=${sid}; Max-Age=${SESSION_MS / 1000}; ${cookieOpts}` });
  });
  route('POST', /^\/api\/admin\/session\/logout$/, (req, res) => {
    const sid = parseCookies(req).asid; if (sid) run('DELETE FROM admin_sessions WHERE id=?', sha256(sid));
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': `asid=; Max-Age=0; ${cookieOpts}` });
  });
  route('GET', /^\/api\/admin\/me$/, (req, res) => {
    const a = requireAdmin(req, 'mod');
    sendJson(res, 200, { id: a.adminId || null, name: a.name, role: a.role, via: a.via, permissions: a.permissions,
      totp: Boolean(a.totp), hasAccounts: q1('SELECT COUNT(*) c FROM admins').c > 0 });
  });

  /* ---------- team ---------- */
  route('GET', /^\/api\/admin\/team$/, (req, res) => {
    requireAdmin(req);
    sendJson(res, 200, { team: q('SELECT id, username, role, totp_enc<>\'\' totp, created_at, last_login FROM admins ORDER BY id').map((t) => ({ ...t, totp: Boolean(t.totp) })) });
  });
  route('POST', /^\/api\/admin\/team$/, async (req, res) => {
    requireAdmin(req);
    const b = await readJson(req, 4096);
    if (!nameOk(b.username)) throw httpErr(400, 'Username: 3-30 letters, numbers, dot, dash or underscore');
    if (!strong(b.password)) throw httpErr(400, 'Password must be at least 10 characters');
    const role = b.role === 'owner' ? 'owner' : 'mod';
    if (q1('SELECT 1 x FROM admins WHERE username_lc=?', b.username.toLowerCase())) throw httpErr(409, 'This username already exists');
    const id = Number(run('INSERT INTO admins(username,username_lc,pw,role,created_at) VALUES(?,?,?,?,?)', b.username, b.username.toLowerCase(), hashPw(b.password), role, Date.now()).lastInsertRowid);
    sendJson(res, 201, { id });
  });
  route('POST', /^\/api\/admin\/team\/(\d+)\/password$/, async (req, res, m) => {
    requireAdmin(req);
    const b = await readJson(req, 4096);
    if (!strong(b.password)) throw httpErr(400, 'Password must be at least 10 characters');
    const id = Number(m[1]);
    if (!q1('SELECT id FROM admins WHERE id=?', id)) throw httpErr(404, 'Not found');
    tx(() => {
      run('UPDATE admins SET pw=? WHERE id=?', hashPw(b.password), id);
      run('DELETE FROM admin_sessions WHERE admin_id=?', id);
    });
    sendJson(res, 200, { ok: true });
  });
  route('POST', /^\/api\/admin\/team\/(\d+)\/disable-2fa$/, (req, res, m) => {
    requireAdmin(req); const id = Number(m[1]);
    if (!q1('SELECT id FROM admins WHERE id=?', id)) throw httpErr(404, 'Not found');
    tx(() => {
      run("UPDATE admins SET totp_enc='', totp_pending_enc='' WHERE id=?", id);
      run('DELETE FROM admin_sessions WHERE admin_id=?', id);
    });
    sendJson(res, 200, { ok: true });
  });
  route('DELETE', /^\/api\/admin\/team\/(\d+)$/, (req, res, m) => {
    const me = requireAdmin(req); const id = Number(m[1]);
    const target = q1('SELECT * FROM admins WHERE id=?', id);
    if (!target) throw httpErr(404, 'Not found');
    if (me.adminId === id) throw httpErr(400, 'You cannot delete your own account');
    if (target.role === 'owner' && q1("SELECT COUNT(*) c FROM admins WHERE role='owner'").c < 2 && me.via !== 'token') throw httpErr(400, 'Keep at least one owner');
    run('DELETE FROM admin_sessions WHERE admin_id=?', id); run('DELETE FROM admins WHERE id=?', id);
    sendJson(res, 200, { ok: true });
  });
  // own password + 2FA (session accounts only)
  const self = (req) => { const a = requireAdmin(req, 'mod'); if (a.via !== 'session') throw httpErr(400, 'Sign in with an admin account to use this'); return q1('SELECT * FROM admins WHERE id=?', a.adminId); };
  // Keep the initiating session but revoke all other sessions atomically with a credential change.
  const revokeOtherSessions = (req, id) => run('DELETE FROM admin_sessions WHERE admin_id=? AND id<>?', id, sha256(parseCookies(req).asid));
  route('POST', /^\/api\/admin\/me\/password$/, async (req, res) => {
    self(req); const b = await readJson(req, 4096); const a = self(req);
    if (!checkPw(b.current, a.pw)) throw httpErr(401, 'Current password is wrong');
    if (!strong(b.password)) throw httpErr(400, 'Password must be at least 10 characters');
    tx(() => {
      run('UPDATE admins SET pw=? WHERE id=?', hashPw(b.password), a.id);
      revokeOtherSessions(req, a.id);
    });
    sendJson(res, 200, { ok: true });
  });
  route('POST', /^\/api\/admin\/me\/2fa\/setup$/, (req, res) => {
    const a = self(req);
    const secret = b32enc(crypto.randomBytes(20));
    run('UPDATE admins SET totp_pending_enc=? WHERE id=?', seal(secret), a.id);
    sendJson(res, 200, { secret, uri: `otpauth://totp/${encodeURIComponent('ZEPHYR admin')}:${encodeURIComponent(a.username)}?secret=${secret}&issuer=${encodeURIComponent('ZEPHYR admin')}&digits=6&period=30` });
  });
  route('POST', /^\/api\/admin\/me\/2fa\/enable$/, async (req, res) => {
    self(req); const b = await readJson(req, 1024); const a = self(req);
    const secret = open(a.totp_pending_enc);
    if (!secret || !totpOk(secret, b.code)) throw httpErr(400, 'That code is not valid. Check the clock on your phone and try again.');
    tx(() => {
      run("UPDATE admins SET totp_enc=?, totp_pending_enc='' WHERE id=?", seal(secret), a.id);
      revokeOtherSessions(req, a.id);
    });
    sendJson(res, 200, { ok: true });
  });
  route('POST', /^\/api\/admin\/me\/2fa\/disable$/, async (req, res) => {
    self(req); const b = await readJson(req, 1024); const a = self(req);
    const secret = open(a.totp_enc);
    if (!secret || !checkPw(b.password, a.pw) || !totpOk(secret, b.code)) throw httpErr(401, 'Password or code is wrong');
    tx(() => {
      run("UPDATE admins SET totp_enc='', totp_pending_enc='' WHERE id=?", a.id);
      revokeOtherSessions(req, a.id);
    });
    sendJson(res, 200, { ok: true });
  });

  /* ---------- audit ---------- */
  hooks.audit = (req, p, status, details = null) => {
    run('INSERT INTO audit(ts,actor,action,status,who,details_json) VALUES(?,?,?,?,?,?)',
      Date.now(), req.admin?.name || 'unknown', `${req.method} ${p}`.slice(0, 160), status, sha256(clientIp(req) + '|audit').slice(0, 10),
      details === null ? null : JSON.stringify(details));
  };
  route('GET', /^\/api\/admin\/audit$/, (req, res, match, url) => {
    requireAdmin(req);
    const before = Number(url.searchParams.get('before') || Number.MAX_SAFE_INTEGER);
    const status = url.searchParams.get('status') || 'all';
    const term = (url.searchParams.get('q') || '').trim().slice(0, 100);
    if (!Number.isSafeInteger(before) || before <= 0 || !['all', 'success', 'error'].includes(status)) throw httpErr(400, 'Invalid audit filter.');
    const statusFilter = { all: '1=1', success: 'status>=200 AND status<400', error: 'status>=400' }[status];
    const audit = q(`SELECT id,ts,actor,action,status,who,details_json FROM audit
      WHERE id<? AND (${statusFilter}) AND (?='' OR instr(lower(actor),lower(?))>0 OR instr(lower(action),lower(?))>0)
      ORDER BY id DESC LIMIT 51`, before, term, term, term);
    const hasMore = audit.length === 51;
    if (hasMore) audit.pop();
    sendJson(res, 200, { audit: audit.map(({ details_json, ...item }) => ({ ...item, details: details_json ? JSON.parse(details_json) : null })),
      nextBefore: hasMore ? audit.at(-1).id : null });
  });
  setInterval(() => { try { run('DELETE FROM audit WHERE ts<?', Date.now() - 180 * 86400000); } catch { /* ignore */ } }, 6 * 3600000).unref();

  /* ---------- backups ---------- */
  const BK = path.join(path.dirname(DB_FILE), 'backups');
  fs.mkdirSync(BK, { recursive: true });
  const backupName = 'zephyr-\\d{8}-\\d{6}(?:-\\d{3}-[A-Za-z0-9_-]{8})?\\.db';
  const backupPattern = new RegExp(`^${backupName}$`);
  const listBackups = () => fs.readdirSync(BK).filter((n) => backupPattern.test(n))
    .map((n) => { const st = fs.statSync(path.join(BK, n)); return { name: n, size: st.size, at: st.mtimeMs }; })
    .sort((a, b) => b.at - a.at || b.name.localeCompare(a.name));
  function runBackup() {
    const date = new Date().toISOString().replace(/[-:]/g, '').replace(/[T.]/g, '-').slice(0, -1);
    const name = `zephyr-${date}-${rnd(6)}.db`;
    const file = path.join(BK, name);
    const temporary = `${file}.tmp`;
    try {
      db.prepare('VACUUM INTO ?').run(temporary);
      fs.renameSync(temporary, file);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
    setSetting('last_backup_at', Date.now());
    const keep = Math.max(3, Math.min(90, Number(getSetting('backup_keep', '14')) || 14));
    for (const b of listBackups().slice(keep)) { try { fs.unlinkSync(path.join(BK, b.name)); } catch { /* ignore */ } }
    return { name, size: fs.statSync(file).size };
  }
  const backupTick = () => { try { if (Date.now() - Number(getSetting('last_backup_at', 0)) > 24 * 3600000) runBackup(); } catch (e) { console.error('[backup]', e.message); } };
  setInterval(backupTick, 3600000).unref(); setTimeout(backupTick, 60000).unref();
  route('GET', /^\/api\/admin\/backups$/, (req, res) => { requireAdmin(req); sendJson(res, 200, { backups: listBackups(), lastAt: Number(getSetting('last_backup_at', 0)) || null, keep: Number(getSetting('backup_keep', '14')) }); });
  route('POST', /^\/api\/admin\/backups$/, (req, res) => { requireAdmin(req); sendJson(res, 200, runBackup()); });
  route('GET', new RegExp(`^/api/admin/backups/(${backupName})$`), (req, res, m) => {
    requireAdmin(req);
    const f = path.join(BK, m[1]); if (!fs.existsSync(f)) throw httpErr(404, 'Not found');
    send(res, 200, fs.readFileSync(f), { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${m[1]}"`, 'Cache-Control': 'no-store' });
  });

  /* ---------- health ---------- */
  route('GET', /^\/api\/admin\/health$/, (req, res) => {
    requireAdmin(req);
    const k = ctx.kick; const live = hooks.liveState ? hooks.liveState() : null;
    const syncErrors = q("SELECT name, last_sync_status s, last_sync_at t FROM casinos WHERE sync_enabled=1 AND last_sync_status LIKE 'error%'");
    sendJson(res, 200, {
      uptimeSec: Math.round(process.uptime()), node: process.version, dbBytes: fs.statSync(DB_FILE).size, backups: listBackups().length, lastBackupAt: Number(getSetting('last_backup_at', 0)) || null,
      channelConnected: Boolean(k.channelRow()), lastWebhookAt: Number(getSetting('wh_last', 0)) || null, live,
      syncErrors, pendingLinks: q1("SELECT COUNT(*) c FROM account_links WHERE status='pending'").c,
      pendingClaims: q1("SELECT COUNT(*) c FROM giveaways WHERE claim_status IN ('pending','claimed')").c, expiredClaims: q1("SELECT COUNT(*) c FROM giveaways WHERE claim_status='expired'").c,
      openGiveaways: q1("SELECT COUNT(*) c FROM giveaways WHERE status='open'").c, ownerAccounts: q1("SELECT COUNT(*) c FROM admins WHERE role='owner'").c,
    });
  });

  /* ---------- safety / responsible gambling / site config ---------- */
  const DEFAULT_HELP = [{ label: 'Gambling Therapy (free international support)', url: 'https://www.gamblingtherapy.org' }, { label: 'Gamblers Anonymous', url: 'https://www.gamblersanonymous.org' }];
  const helpLinks = () => { try { const l = JSON.parse(getSetting('help_links', 'null')); return Array.isArray(l) && l.length ? l : DEFAULT_HELP; } catch { return DEFAULT_HELP; } };
  route('GET', /^\/api\/site-config$/, (req, res) => {
    sendJson(res, 200, {
      ageGate: getSetting('age_gate', '1') === '1', realityMinutes: Math.max(0, Number(getSetting('reality_minutes', '60')) || 0), helpLinks: helpLinks(),
      country: ctx.countryOf(req), brand: env.BRAND || undefined,
    });
  });
  route('GET', /^\/api\/admin\/safety$/, (req, res) => {
    requireAdmin(req);
    sendJson(res, 200, {
      ageGate: getSetting('age_gate', '1') === '1', realityMinutes: Number(getSetting('reality_minutes', '60')), restrictedCountries: ctx.csvCodes(getSetting('restricted_countries', '')),
      helpLinks: helpLinks(), claimDays: Number(getSetting('claim_days', '7')), autoReroll: getSetting('auto_reroll', '0') === '1', backupKeep: Number(getSetting('backup_keep', '14')),
    });
  });
  route('PUT', /^\/api\/admin\/safety$/, async (req, res) => {
    requireAdmin(req); const b = await readJson(req);
    if (typeof b.ageGate === 'boolean') setSetting('age_gate', b.ageGate ? '1' : '0');
    if (b.realityMinutes !== undefined) setSetting('reality_minutes', Math.max(0, Math.min(600, Math.trunc(Number(b.realityMinutes)) || 0)));
    if (b.restrictedCountries !== undefined) setSetting('restricted_countries', ctx.csvCodes(Array.isArray(b.restrictedCountries) ? b.restrictedCountries.join(',') : b.restrictedCountries).join(','));
    if (Array.isArray(b.helpLinks)) {
      const links = b.helpLinks.map((l) => ({ label: String(l.label || '').trim().slice(0, 100), url: String(l.url || '').trim().slice(0, 300) })).filter((l) => l.label && /^https:\/\//.test(l.url)).slice(0, 8);
      setSetting('help_links', JSON.stringify(links));
    }
    if (b.claimDays !== undefined) setSetting('claim_days', Math.max(1, Math.min(60, Math.trunc(Number(b.claimDays)) || 7)));
    if (typeof b.autoReroll === 'boolean') setSetting('auto_reroll', b.autoReroll ? '1' : '0');
    if (b.backupKeep !== undefined) setSetting('backup_keep', Math.max(3, Math.min(90, Math.trunc(Number(b.backupKeep)) || 14)));
    sendJson(res, 200, { ok: true });
  });
  // viewer opts out of all casino promotions on this site
  route('POST', /^\/api\/me\/promo-optout$/, async (req, res) => {
    const me = requireUser(req); const b = await readJson(req, 1024);
    run('UPDATE users SET promo_optout=? WHERE id=?', b.optout ? 1 : 0, me.id);
    sendJson(res, 200, { ok: true, optout: Boolean(b.optout) });
  });
}
module.exports = { install, totpOk, b32enc };
