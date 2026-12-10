'use strict';
/**
 * Prize workflow: winner claims, admin marks paid, unclaimed prizes expire and can be re-rolled with a
 * verifiable proof (same seed, counter in the HMAC message, explicit excluded list). Also entry review
 * (shared-network clusters, new accounts) with manual exclusion before a draw.
 */
function install(ctx) {
  const { q, q1, run, tx, getSetting, route, httpErr, sendJson, readJson, requireAdmin, requireUser, monthKey, hooks, sha256 } = ctx;
  const hmac256 = (key, msg) => require('node:crypto').createHmac('sha256', key).update(msg).digest('hex');
  const claimDays = () => Math.max(1, Math.min(60, Number(getSetting('claim_days', '7')) || 7));

  /* ---------- winner side ---------- */
  const mine = (userId) => q(`SELECT id, title, prize, drawn_at, claim_status, claim_deadline, claim_details, paid_note, paid_at FROM giveaways
                              WHERE winner_user_id=? AND status='drawn' ORDER BY drawn_at DESC LIMIT 20`, userId)
    .map((g) => ({ id: g.id, title: g.title, prize: g.prize, drawnAt: g.drawn_at, status: g.claim_status, deadline: g.claim_deadline, details: g.claim_details, paidNote: g.paid_note, paidAt: g.paid_at }));
  route('GET', /^\/api\/me\/prizes$/, (req, res) => { const me = requireUser(req); sendJson(res, 200, { prizes: mine(me.id), claimDays: claimDays() }); });
  route('POST', /^\/api\/me\/claims\/(\d+)$/, async (req, res, m) => {
    const me = requireUser(req); const b = await readJson(req, 4096);
    const g = q1("SELECT * FROM giveaways WHERE id=? AND winner_user_id=? AND status='drawn'", Number(m[1]), me.id);
    if (!g) throw httpErr(404, 'Prize not found');
    if (!['pending', 'claimed'].includes(g.claim_status)) throw httpErr(409, g.claim_status === 'paid' ? 'This prize is already paid' : 'The claim window for this prize has closed');
    if (g.claim_deadline && g.claim_deadline < Date.now()) throw httpErr(409, 'The claim window for this prize has closed');
    const details = String(b.details || '').trim().slice(0, 500);
    if (details.length < 3) throw httpErr(400, 'Tell us where to send the prize (for example your username at the casino)');
    run("UPDATE giveaways SET claim_status='claimed', claim_details=? WHERE id=?", details, g.id);
    hooks.emit('claim', g.id, me);
    sendJson(res, 200, { ok: true });
  });

  /* ---------- admin: claims ---------- */
  route('GET', /^\/api\/admin\/claims$/, (req, res) => {
    requireAdmin(req, 'mod');
    const rows = q(`SELECT g.id, g.title, g.prize, g.drawn_at, g.claim_status, g.claim_deadline, g.claim_details, g.paid_note, g.paid_at, g.rerolls_json, u.username winner
                    FROM giveaways g LEFT JOIN users u ON u.id=g.winner_user_id WHERE g.status='drawn' ORDER BY g.drawn_at DESC LIMIT 100`);
    sendJson(res, 200, { claims: rows.map((g) => ({ id: g.id, title: g.title, prize: g.prize, drawnAt: g.drawn_at, status: g.claim_status, deadline: g.claim_deadline, details: g.claim_details, paidNote: g.paid_note, paidAt: g.paid_at, winner: g.winner, rerolls: JSON.parse(g.rerolls_json || '[]').length })), claimDays: claimDays() });
  });
  route('POST', /^\/api\/admin\/claims\/(\d+)\/paid$/, async (req, res, m) => {
    requireAdmin(req, 'mod'); const b = await readJson(req, 4096);
    const r = run("UPDATE giveaways SET claim_status='paid', paid_note=?, paid_at=? WHERE id=? AND status='drawn' AND claim_status IN ('pending','claimed','expired')", String(b.note || '').trim().slice(0, 300), Date.now(), Number(m[1]));
    if (!r.changes) throw httpErr(409, 'Cannot mark this prize as paid');
    sendJson(res, 200, { ok: true });
  });

  /* ---------- re-roll with proof ---------- */
  function reroll(id, reason, actor) {
    const out = tx(() => {
      const g = q1('SELECT * FROM giveaways WHERE id=?', id);
      if (!g || g.status !== 'drawn') throw httpErr(409, 'Only a drawn giveaway can be re-rolled');
      if (g.claim_status === 'paid') throw httpErr(409, 'This prize is already paid');
      const entries = JSON.parse(g.entries_json || '[]');
      const rr = JSON.parse(g.rerolls_json || '[]');
      const mk = monthKey(Date.now());
      const current = q1('SELECT kick_id FROM users WHERE id=?', g.winner_user_id);
      const excluded = new Map();
      if (current) excluded.set(current.kick_id, 'previous winner');
      for (const r of rr) excluded.set(r.winner.k, 'previous winner');
      const manual = new Set(q('SELECT u.kick_id k FROM entries e JOIN users u ON u.id=e.user_id WHERE e.giveaway_id=? AND e.excluded=1', id).map((r) => r.k));
      const list = [];
      for (const e of entries) {
        if (excluded.has(e.k)) continue;
        const u = q1('SELECT * FROM users WHERE kick_id=?', e.k);
        if (!u) continue;
        if (manual.has(e.k)) { excluded.set(e.k, 'manually excluded'); continue; }
        if (hooks.isBlocked && hooks.isBlocked(u)) { excluded.set(e.k, 'blocked'); continue; }
        const won = ctx.wonThisMonth(u.id, mk);
        if (won && won.id !== id) { excluded.set(e.k, 'won another giveaway this month'); continue; }
        list.push({ k: e.k, u: e.u, w: g.draw_version === 2 ? (e.w || 1) : 1 });
      }
      if (!list.length) throw httpErr(409, 'No eligible entrants left to re-roll');
      const n = rr.length + 1;
      const h = hmac256(g.server_seed, `${id}:${g.entries_hash}:r${n}`);
      let idx, ticket = null;
      if (g.draw_version === 2) {
        const total = list.reduce((s, r) => s + r.w, 0); ticket = Number(BigInt('0x' + h) % BigInt(total));
        let acc = 0; idx = list.findIndex((r) => (acc += r.w) > ticket);
      } else idx = Number(BigInt('0x' + h) % BigInt(list.length));
      const w = list[idx]; const wu = q1('SELECT * FROM users WHERE kick_id=?', w.k);
      const now = Date.now();
      rr.push({ n, at: now, reason: String(reason || '').slice(0, 200), by: actor, excluded: [...excluded].map(([k, why]) => ({ k, u: entries.find((e) => e.k === k)?.u || k, why })), list, hmac: h, index: idx, ticket, winner: { k: w.k, u: w.u } });
      run("UPDATE giveaways SET winner_user_id=?, rerolls_json=?, month_key=?, claim_status='pending', claim_deadline=?, claim_details='', paid_note='' WHERE id=?", wu.id, JSON.stringify(rr), mk, now + claimDays() * 86400000, id);
      hooks.notifyWin(id, wu.id, g.title, n);
      return { winner: w.u, n };
    });
    setImmediate(() => hooks.emit('reroll', id, out));
    return out;
  }
  route('POST', /^\/api\/admin\/giveaways\/(\d+)\/reroll$/, async (req, res, m) => {
    const a = requireAdmin(req, 'mod'); const b = await readJson(req, 2048);
    sendJson(res, 200, reroll(Number(m[1]), b.reason || 'Re-roll requested by admin', a.name));
  });

  /* ---------- entry review ---------- */
  route('GET', /^\/api\/admin\/giveaways\/(\d+)\/entries$/, (req, res, m) => {
    requireAdmin(req, 'mod');
    const rows = q(`SELECT e.id, e.created_at, e.ip_hash, e.excluded, e.exclude_reason, e.source, u.username, u.kick_id, u.created_at since
                    FROM entries e JOIN users u ON u.id=e.user_id WHERE e.giveaway_id=? ORDER BY e.id`, Number(m[1]));
    const clusters = new Map(); for (const r of rows) if (r.ip_hash) clusters.set(r.ip_hash, (clusters.get(r.ip_hash) || 0) + 1);
    sendJson(res, 200, {
      entries: rows.map((r) => ({ id: r.id, username: r.username, at: r.created_at, source: r.source, excluded: Boolean(r.excluded), reason: r.exclude_reason, network: r.ip_hash ? r.ip_hash.slice(0, 6) : null,
        cluster: r.ip_hash ? clusters.get(r.ip_hash) : 1, newAccount: r.created_at - r.since < 24 * 3600000, blocked: hooks.isBlocked ? hooks.isBlocked({ kick_id: r.kick_id, username: r.username }) : false })),
      suspicious: [...clusters.values()].filter((c) => c > 1).length,
    });
  });
  route('POST', /^\/api\/admin\/entries\/(\d+)\/exclude$/, async (req, res, m) => {
    requireAdmin(req, 'mod'); const b = await readJson(req, 2048);
    const r = run("UPDATE entries SET excluded=1, exclude_reason=? WHERE id=? AND giveaway_id IN (SELECT id FROM giveaways WHERE status='open')", String(b.reason || 'Excluded by admin').slice(0, 200), Number(m[1]));
    if (!r.changes) throw httpErr(409, 'Entries can only be changed while the giveaway is open'); sendJson(res, 200, { ok: true });
  });
  route('POST', /^\/api\/admin\/entries\/(\d+)\/restore$/, (req, res, m) => {
    requireAdmin(req, 'mod');
    const r = run("UPDATE entries SET excluded=0, exclude_reason='' WHERE id=? AND giveaway_id IN (SELECT id FROM giveaways WHERE status='open')", Number(m[1]));
    if (!r.changes) throw httpErr(409, 'Entries can only be changed while the giveaway is open'); sendJson(res, 200, { ok: true });
  });

  /* ---------- scheduler: expiry, 5-minute warning ---------- */
  setInterval(() => {
    try {
      const now = Date.now();
      for (const g of q("SELECT id FROM giveaways WHERE status='open' AND warned=0 AND ends_at>? AND ends_at<=?", now, now + 5 * 60000)) { run('UPDATE giveaways SET warned=1 WHERE id=?', g.id); hooks.emit('giveaway:ending', g.id); }
      for (const g of q("SELECT id FROM giveaways WHERE status='drawn' AND claim_status='pending' AND claim_deadline IS NOT NULL AND claim_deadline<?", now)) {
        run("UPDATE giveaways SET claim_status='expired' WHERE id=?", g.id);
        hooks.emit('claim:expired', g.id);
        if (getSetting('auto_reroll', '0') === '1') { try { reroll(g.id, 'Prize was not claimed in time', 'system'); } catch (e) { console.error('[auto-reroll]', e.message); } }
      }
    } catch (e) { console.error('[prizes]', e.message); }
  }, 30000).unref();
  ctx.prizes = { reroll, mine };
}
module.exports = { install };
