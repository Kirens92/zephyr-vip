'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const when = (ms) => (ms ? new Date(ms).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : 'never');
let token = sessionStorage.getItem('adm') || '';
let casinos = [], editId = null, syncId = null;

function toast(msg, type = 'ok') {
  const t = document.createElement('div'); t.className = 'toast ' + type; t.textContent = msg;
  $('#toasts').append(t); setTimeout(() => t.remove(), 5000);
}
async function api(url, method = 'GET', body) {
  const r = await fetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Admin-Token': token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || 'Error'), { status: r.status, code: d.code });
  return d;
}
const fail = (e) => toast(e.message, 'err');
const debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const copy = async (text) => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast(text); } };

/* ---------- tabs ---------- */
const LOADERS = { stats: () => loadStats(), channel: () => loadChannel(), casinos: () => loadCasinos(), leaderboard: () => loadLeaderboardAdmin(), giveaways: () => loadGiveaways() };
function showTab(t) {
  $$('#atabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
  $$('[data-pane]').forEach((p) => (p.hidden = p.dataset.pane !== t));
  sessionStorage.setItem('admTab', t);
  Promise.resolve(LOADERS[t]?.()).catch(fail);
}
$$('#atabs button').forEach((b) => (b.onclick = () => showTab(b.dataset.t)));

/* ---------- stats ---------- */
function chart(series) {
  const W = 900, H = 240, pl = 36, pb = 26, pt = 10, pr = 8;
  const max = Math.max(1, ...series.flatMap((s) => [s.views, s.uniques, s.clicks]));
  const step = Math.pow(10, Math.floor(Math.log10(max))); const top = Math.ceil(max / step) * step;
  const x = (i) => pl + (i * (W - pl - pr)) / Math.max(1, series.length - 1);
  const y = (v) => pt + (H - pt - pb) * (1 - v / top);
  const line = (k, c) => `<polyline fill="none" stroke="${c}" stroke-width="2.5" stroke-linejoin="round" points="${series.map((s, i) => `${x(i)},${y(s[k])}`).join(' ')}"/>`;
  const grid = [0, .25, .5, .75, 1].map((f) => `<line x1="${pl}" x2="${W - pr}" y1="${y(top * f)}" y2="${y(top * f)}" stroke="#232842"/><text x="${pl - 6}" y="${y(top * f) + 4}" text-anchor="end">${Math.round(top * f)}</text>`).join('');
  const every = Math.ceil(series.length / 8);
  const labels = series.map((s, i) => (i % every === 0 ? `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${s.day.slice(5)}</text>` : '')).join('');
  const dots = series.map((s, i) => `<circle cx="${x(i)}" cy="${y(s.views)}" r="8" fill="transparent"><title>${s.day}: ${s.views} views, ${s.uniques} unique, ${s.clicks} clicks</title></circle>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${grid}${labels}${line('views', '#8b5cf6')}${line('uniques', '#22d3ee')}${line('clicks', '#fbbf24')}${dots}</svg>`;
}
const rank = (rows, fmt) => (rows.length ? rows.map((r) => `<div><span>${esc(r.name)}</span><b>${fmt(r)}</b></div>`).join('') : '<div><span>No data</span></div>');
async function loadStats() {
  const d = await api('/api/admin/stats?days=' + $('#range').value);
  const t = d.totals; const ctr = t.views ? ((t.clicks / t.views) * 100).toFixed(1) + '%' : '–';
  $('#kpis').innerHTML = [
    [t.views, 'Page views', `today: ${num(t.todayViews)}`], [t.uniques, 'Unique visitors', `today: ${num(t.todayUniques)}`],
    [t.clicks, 'Referral link clicks', `CTR: ${ctr}`], [t.newUsers, 'New Kick users', ''], [t.joins, 'Giveaway entries', ''],
  ].map(([n, l, s]) => `<div class="kpi"><b>${num(n)}</b><span>${l}</span>${s ? `<small>${s}</small>` : ''}</div>`).join('');
  $('#chart').innerHTML = chart(d.series);
  $('#topCasinos').innerHTML = rank(d.topCasinos, (r) => `${num(r.clicks)} clicks`);
  $('#topRef').innerHTML = rank(d.topReferrers, (r) => num(r.n));
  $('#topPages').innerHTML = rank(d.topPages, (r) => num(r.n));
  if (window.ADM?.me?.role === 'owner') loadConversions().catch(() => {});
}
async function loadConversions() {
  const d = await api('/api/admin/conversions?days=' + $('#range').value);
  $('#convBox').hidden = false;
  $('#convTable').innerHTML = `<div class="scroll"><table class="tbl wide"><tr><th>Casino</th><th>Clicks</th><th>Registrations</th><th>Deposits</th><th>Click to reg.</th><th>Revenue</th><th>EPC</th><th>Postback URL</th></tr>${d.rows.map((r) => `<tr><td><b>${esc(r.name)}</b></td><td>${num(r.clicks)}</td><td>${num(r.registrations)}</td><td>${num(r.deposits)}</td><td>${r.clickToReg}%</td><td>$${num(r.revenue)}</td><td>$${num(r.epc)}</td>
    <td><button class="btn btn-ghost btn-sm" data-pb="${esc(r.postbackUrl)}">Copy URL</button> <button class="btn btn-ghost btn-sm" data-pbnew="${r.id}">New secret</button>${r.subParam ? '' : ' <span class="pill warn">set a sub-id parameter</span>'}</td></tr>`).join('')}</table></div>
    <p class="mono">Replace the placeholders with your casino's macros, for example <code>{click_id}</code> becomes its sub-id macro. The secret in the URL authenticates the casino, so keep it private.</p>`;
  $$('[data-pb]').forEach((b) => (b.onclick = () => copy(b.dataset.pb)));
  $$('[data-pbnew]').forEach((b) => (b.onclick = async () => { if (!confirm('Create a new secret? The old postback URL stops working.')) return; try { await api(`/api/admin/casinos/${b.dataset.pbnew}/postback-secret`, 'POST', {}); loadConversions(); } catch (e) { fail(e); } }));
}
$('#range').onchange = () => loadStats().catch(fail);

/* ---------- channel & points ---------- */
async function loadChannel() {
  const d = await api('/api/admin/channel');
  const subOk = (e) => (d.subscriptions ? d.subscriptions.some((s) => s.event === e) : null);
  const evRows = d.events.map((e) => { const o = subOk(e); return `<div class="arow"><span class="mono">${esc(e)}</span><span class="st ${o ? 'open' : o === null ? 'drawn' : 'cancelled'}">${o ? 'subscribed' : o === null ? 'unknown' : 'missing'}</span><span class="mono">${num(d.eventCounts[e] || 0)} received</span></div>`; }).join('');
  const queue = d.webhookQueue || {};
  const failures = d.webhookFailures || [];
  const failureRows = failures.length ? failures.map((w) => `<div class="arow"><div><b>${esc(w.event_type)}</b><small class="mono">${esc(w.id)} · ${num(w.attempts)} attempts · ${when(w.updated_at)}</small><small>${esc(w.last_error || 'No error details')}</small></div><button class="btn btn-ghost btn-sm" data-webhook-retry="${esc(w.id)}">Retry</button></div>`).join('') : '<div class="empty">No failed webhook events.</div>';

  $('#chStatus').innerHTML = `
    <h3>Kick channel connection</h3>
    <div class="kpis" style="margin:14px 0">
      <div class="kpi"><b>${d.connected ? 'Connected' : 'Not connected'}</b><span>${d.connected ? `${esc(d.slug)} · since ${when(d.connectedAt)}` : 'Required for the follow check and points'}</span></div>
      <div class="kpi"><b>${d.followEnforced ? 'Active' : 'Inactive'}</b><span>Follow requirement</span><small>${d.followEnforced ? 'giveaways check followers' : 'giveaways are NOT checking follows'}</small></div>
      <div class="kpi"><b>${num(d.followers)}</b><span>Followers known</span></div>
      <div class="kpi"><b>${num(d.pointsPlayers)}</b><span>Players with points</span></div>
      <div class="kpi"><b>${d.lastEventAt ? when(d.lastEventAt) : '–'}</b><span>Last webhook event</span></div>
    </div>
    ${d.connected ? '' : `<div class="notice-box">${d.kickOAuth ? '' : '<b>Kick OAuth is not configured.</b> Set KICK_CLIENT_ID and KICK_CLIENT_SECRET on the server first. '}Giveaways with a follow requirement will not check anything until the channel is connected or followers are imported.</div>`}
    <ol class="steps-admin">
      <li>In the Kick developer portal open your app, <b>enable webhooks</b> and set the webhook URL to <code>${esc(d.webhookUrl)}</code> <button class="btn btn-ghost btn-sm" data-copy="${esc(d.webhookUrl)}">Copy</button></li>
      <li>Add <code>${esc(d.redirectUri)}</code> as a redirect URI <button class="btn btn-ghost btn-sm" data-copy="${esc(d.redirectUri)}">Copy</button></li>
      <li>Click <b>Connect channel</b> and sign in <b>with the streamer account</b>. The app subscribes to follow, chat, subscription and KICKs events.</li>
    </ol>
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin:16px 0">
      <button class="btn btn-primary" id="chConnect" ${d.kickOAuth ? '' : 'disabled'}>${d.connected ? 'Reconnect channel' : 'Connect channel'}</button>
      ${d.connected ? '<button class="btn btn-ghost" id="chSub">Re-subscribe to events</button><button class="btn btn-ghost" id="chOff">Disconnect</button>' : ''}
    </div>
    ${d.subscriptionsError ? `<div class="notice-box">Could not read subscriptions from Kick: ${esc(d.subscriptionsError)}</div>` : ''}
    <div class="alist">${evRows}</div>
    <div class="panel" style="margin-top:18px">
      <h3>Webhook delivery queue</h3>
      <div class="kpis" style="margin:12px 0">
        <div class="kpi"><b>${num(queue.pending || 0)}</b><span>Pending</span></div>
        <div class="kpi"><b>${num(queue.processing || 0)}</b><span>Processing</span></div>
        <div class="kpi"><b>${num(queue.failed || 0)}</b><span>Failed</span></div>
        <div class="kpi"><b>${num(queue.dead || 0)}</b><span>Dead letter</span></div>
      </div>
      <p class="mono">Failed events are retried automatically with backoff. Use Retry to force another attempt for a selected event.</p>
      <div class="alist">${failureRows}</div>
    </div>`;
  $$('[data-copy]').forEach((b) => (b.onclick = () => copy(b.dataset.copy)));
  $$('[data-webhook-retry]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Retry this Kick webhook event now?')) return;
    b.disabled = true;
    try { await api('/api/admin/channel/webhooks/retry', 'POST', { id: b.dataset.webhookRetry }); toast('Webhook event processed'); await loadChannel(); }
    catch (e) { fail(e); b.disabled = false; }
  }));
  $('#chConnect').onclick = async () => { try { location.href = (await api('/api/admin/channel/connect', 'POST', {})).url; } catch (e) { fail(e); } };
  $('#chSub')?.addEventListener('click', async () => { try { await api('/api/admin/channel/subscribe', 'POST', {}); toast('Subscribed'); loadChannel(); } catch (e) { fail(e); } });
  $('#chOff')?.addEventListener('click', async () => { if (!confirm('Disconnect the channel? Follow events and points will stop updating.')) return; try { await api('/api/admin/channel', 'DELETE'); loadChannel(); } catch (e) { fail(e); } });
  // rules
  $('#rulesForm').innerHTML = Object.keys(d.rules).map((k) => `<label>${esc(d.ruleLabels[k] || k)}<input type="number" min="0" data-rule="${k}" value="${d.rules[k]}"></label>`).join('') + '<div class="full"><button class="btn btn-primary">Save point rules</button></div>';
  loadFollowers(); loadPoints();
}
$('#rulesForm').onsubmit = async (e) => {
  e.preventDefault();
  const body = {}; $$('[data-rule]').forEach((i) => (body[i.dataset.rule] = Number(i.value)));
  try { await api('/api/admin/points/rules', 'PUT', body); toast('Point rules saved'); } catch (err) { fail(err); }
};
async function loadFollowers() {
  const { followers, total } = await api('/api/admin/followers?q=' + encodeURIComponent($('#folSearch').value));
  $('#folList').innerHTML = followers.length ? followers.map((f) => `<div class="arow"><div><b>${esc(f.username)}</b><small>${esc(f.source)} · ${when(f.followed_at)}</small></div><button class="btn btn-ghost btn-sm" data-delfol="${f.id}">Remove</button></div>`).join('') + `<small class="mono">${num(total)} followers in total</small>` : '<div class="empty">No followers recorded yet.</div>';
  $$('[data-delfol]').forEach((b) => (b.onclick = async () => { try { await api('/api/admin/followers/' + b.dataset.delfol, 'DELETE'); loadFollowers(); } catch (e) { fail(e); } }));
}
$('#folSearch').oninput = debounce(() => loadFollowers().catch(fail));
$('#folImport').onsubmit = async (e) => {
  e.preventDefault();
  try { const r = await api('/api/admin/followers/import', 'POST', { usernames: $('#folText').value }); toast(`Imported ${r.added} new of ${r.received} usernames`); $('#folText').value = ''; loadFollowers(); loadChannel(); } catch (err) { fail(err); }
};
async function loadPoints() {
  const { points, total } = await api('/api/admin/points?q=' + encodeURIComponent($('#ptsSearch').value));
  $('#ptsList').innerHTML = points.length ? points.map((p) => `<div class="arow"><div><b>${esc(p.username)}</b><small>earned ${num(p.lifetime)} all time · ${when(p.updated_at)}</small></div><b>${num(p.balance)}</b></div>`).join('') + `<small class="mono">${num(total)} players in total</small>` : '<div class="empty">No points yet.</div>';
}
$('#ptsSearch').oninput = debounce(() => loadPoints().catch(fail));
$('#adjForm').onsubmit = async (e) => {
  e.preventDefault();
  try { const r = await api('/api/admin/points/adjust', 'POST', { username: $('#adjName').value.trim(), delta: Number($('#adjDelta').value) }); toast(`New balance: ${num(r.balance)}`); e.target.reset(); loadPoints(); } catch (err) { fail(err); }
};
$('#ptsImport').onsubmit = async (e) => {
  e.preventDefault();
  try { const r = await api('/api/admin/points/import', 'POST', { csv: $('#ptsCsv').value, mode: $('#ptsMode').value }); toast(`Imported ${r.imported} balances`); $('#ptsCsv').value = ''; loadPoints(); } catch (err) { fail(err); }
};

/* ---------- casinos ---------- */
function resetCasinoForm() {
  editId = null; $('#cForm').reset(); $('#cActive').checked = true; $('#cSort').value = 0; $('#cRating').value = 0;
  $('#cFormTitle').textContent = 'Add casino'; $('#cCancel').hidden = true; $('#cSave').textContent = 'Save casino';
}
async function loadCasinos() {
  casinos = (await api('/api/admin/casinos')).casinos;
  $('#cList').innerHTML = casinos.length ? casinos.map((c) => `
    <div class="arow"><div class="grow"><div class="thumb">${c.logo ? `<img src="${esc(c.logo)}" alt="">` : '—'}</div>
      <div><b>${esc(c.name)}</b> <span class="st ${c.active ? 'open' : 'cancelled'}">${c.active ? 'visible' : 'hidden'}</span>
        <small>${esc(c.bonus || 'no bonus')}${c.code ? ' · code: ' + esc(c.code) : ''}</small>
        <small>Clicks: <b>${num(c.clicks_30d)}</b> (30 days) · <b>${num(c.clicks_total)}</b> (total) · link: <span class="mono">/go/${c.id}</span></small>
        <small>Wager data: ${c.sync_type === 'json' ? (c.sync_enabled ? 'auto sync' : 'API configured, sync off') : 'manual'} · ${c.last_sync_status ? esc(c.last_sync_status) : 'no data yet'} · ${c.last_sync_at ? when(c.last_sync_at) : ''}${c.last_sync_count ? ` · ${c.last_sync_count} players` : ''}</small></div></div>
      <div class="acts"><button class="btn btn-primary btn-sm" data-sync="${c.id}">Wager sync</button><button class="btn btn-ghost btn-sm" data-edit="${c.id}">Edit</button><button class="btn btn-ghost btn-sm" data-del="${c.id}">Delete</button></div></div>`).join('')
    : '<div class="empty">Add your first casino above.</div>';
  $$('[data-edit]').forEach((b) => (b.onclick = () => {
    const c = casinos.find((x) => x.id === Number(b.dataset.edit)); editId = c.id;
    $('#cName').value = c.name; $('#cUrl').value = c.url; $('#cBonus').value = c.bonus; $('#cCode').value = c.code;
    $('#cDesc').value = c.description; $('#cLogo').value = c.logo; $('#cSort').value = c.sort; $('#cActive').checked = !!c.active;
    $('#cLicense').value = c.license || ''; $('#cMinDep').value = c.min_deposit || ''; $('#cWagering').value = c.wagering || ''; $('#cPayout').value = c.payout_speed || ''; $('#cKyc').value = c.kyc || '';
    $('#cRating').value = c.rating || 0; $('#cPros').value = c.pros || ''; $('#cCons').value = c.cons || ''; $('#cDetails').value = c.details || ''; $('#cBlocked').value = c.blocked_countries || ''; $('#cSub').value = c.sub_param || '';
    $('#cFormTitle').textContent = 'Edit: ' + c.name; $('#cCancel').hidden = false; $('#cSave').textContent = 'Save changes';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }));
  $$('[data-del]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Delete this casino together with its click stats, wager data and linked accounts?')) return;
    try { await api('/api/admin/casinos/' + b.dataset.del, 'DELETE'); if (syncId === Number(b.dataset.del)) $('#syncPanel').hidden = true; loadCasinos(); } catch (e) { fail(e); }
  }));
  $$('[data-sync]').forEach((b) => (b.onclick = () => openSync(Number(b.dataset.sync)).catch(fail)));
}
const fileToB64 = (f) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(f); });
$('#cCancel').onclick = resetCasinoForm;
$('#cForm').onsubmit = async (e) => {
  e.preventDefault();
  try {
    let logo = $('#cLogo').value.trim(); const f = $('#cFile').files[0];
    if (f) { if (f.size > 1.5 * 1024 * 1024) throw new Error('File is too large (max 1.5 MB)'); logo = (await api('/api/admin/upload', 'POST', { data: await fileToB64(f) })).path; }
    const body = { name: $('#cName').value, url: $('#cUrl').value, bonus: $('#cBonus').value, code: $('#cCode').value, description: $('#cDesc').value, logo, sort: Number($('#cSort').value), active: $('#cActive').checked,
      license: $('#cLicense').value, minDeposit: $('#cMinDep').value, wagering: $('#cWagering').value, payoutSpeed: $('#cPayout').value, kyc: $('#cKyc').value, rating: Number($('#cRating').value) || 0,
      pros: $('#cPros').value, cons: $('#cCons').value, details: $('#cDetails').value, blockedCountries: $('#cBlocked').value, subParam: $('#cSub').value };
    if (editId) await api('/api/admin/casinos/' + editId, 'PUT', body); else await api('/api/admin/casinos', 'POST', body);
    toast('Saved'); resetCasinoForm(); loadCasinos();
  } catch (err) { fail(err); }
};

/* ---- wager sync panel ---- */
function syncBody() {
  return { type: $('#sType').value, url: $('#sUrl').value, headers: $('#sHeaders').value, clearHeaders: $('#sClear').checked, listPath: $('#sList').value, userField: $('#sUser').value, wagerField: $('#sWager').value,
    multiplier: Number($('#sMult').value), intervalMin: Number($('#sInt').value), enabled: $('#sEnabled').checked };
}
function showResult(html, bad) { const r = $('#sResult'); r.hidden = false; r.className = 'result-box ' + (bad ? 'bad' : 'good'); r.innerHTML = html; }
async function openSync(id) {
  syncId = id; const c = casinos.find((x) => x.id === id);
  const { sync } = await api(`/api/admin/casinos/${id}/sync`);
  $('#syncTitle').textContent = `Wager sync: ${c.name}`;
  $('#sType').value = sync.type; $('#sUrl').value = sync.url; $('#sHeaders').value = ''; $('#sClear').checked = false; $('#sList').value = sync.listPath;
  $('#sUser').value = sync.userField; $('#sWager').value = sync.wagerField; $('#sMult').value = sync.multiplier; $('#sInt').value = sync.intervalMin; $('#sEnabled').checked = sync.enabled;
  $('#sHeadersNote').textContent = sync.headersSet ? `Saved headers: ${sync.headerNames.join(', ')} (values hidden). Leave the box empty to keep them, or paste a new JSON to replace them.` : 'No headers saved.';
  $('#sResult').hidden = true; $('#syncPanel').hidden = false; $('#syncPanel').scrollIntoView({ behavior: 'smooth' });
  const w = await api(`/api/admin/casinos/${id}/wagers`);
  if (w.total.c) showResult(`Stored for ${esc(w.month)}: <b>${num(w.total.c)}</b> players, <b>$${num(w.total.s)}</b> wagered in total. Last status: ${esc(sync.lastStatus || 'n/a')}`);
}
$('#sClose').onclick = () => { $('#syncPanel').hidden = true; };
$('#sTest').onclick = async () => {
  try {
    const r = await api(`/api/admin/casinos/${syncId}/sync/test`, 'POST', syncBody());
    if (!r.ok) return showResult(`Test failed: ${esc(r.error)}`, true);
    showResult(`Success: <b>${num(r.count)}</b> players, <b>$${num(r.total)}</b> in total. Top rows (not saved yet):<table class="tbl"><tr><th>Username</th><th>Wagered</th></tr>${r.sample.map((x) => `<tr><td>${esc(x.username)}</td><td>$${num(x.wagered)}</td></tr>`).join('')}</table>`);
  } catch (e) { showResult(esc(e.message), true); }
};
$('#syncForm').onsubmit = async (e) => {
  e.preventDefault();
  try { await api(`/api/admin/casinos/${syncId}/sync`, 'PUT', syncBody()); toast('Sync settings saved'); await loadCasinos(); await openSync(syncId); } catch (err) { fail(err); }
};
$('#sRun').onclick = async () => {
  try { const r = await api(`/api/admin/casinos/${syncId}/sync/run`, 'POST', {}); if (r.ok) { toast(`Synced ${r.count} players`); } else showResult(`Sync failed: ${esc(r.error)}`, true); await loadCasinos(); if (r.ok) await openSync(syncId); } catch (err) { fail(err); }
};
$('#csvForm').onsubmit = async (e) => {
  e.preventDefault();
  try { const r = await api(`/api/admin/casinos/${syncId}/wagers/import`, 'POST', { csv: $('#csvText').value, month: $('#csvMonth').value.trim() || undefined, mode: $('#csvMode').value }); toast(`Imported ${r.imported} rows for ${r.month}`); $('#csvText').value = ''; await loadCasinos(); await openSync(syncId); } catch (err) { fail(err); }
};

/* ---------- leaderboard admin ---------- */
async function loadLeaderboardAdmin() {
  const [cfg, cs, sn, links] = await Promise.all([api('/api/admin/leaderboard/config'), api('/api/admin/casinos'), api('/api/admin/snapshots'), api('/api/admin/links')]);
  $('#lbPool').value = cfg.prizePool; $('#lbPrizes').value = cfg.prizes.join('\n'); $('#lbAuto').checked = cfg.autoApproveLinks;
  $('#lbWeekly').checked = cfg.weeklyEnabled; $('#lbWeekPool').value = cfg.weekPool; $('#lbWeekPrizes').value = cfg.weekPrizes.join('\n');
  loadPeriods().catch(fail);
  const opts = ['<option value="0">Manual (no casino)</option>', ...cs.casinos.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`)];
  $('#manCasino').innerHTML = opts.join('');
  $('#expCasino').innerHTML = '<option value="all">All casinos</option>' + opts.join('');
  $('#snapMonth').innerHTML = sn.months.filter((m) => m < new Date().toISOString().slice(0, 7)).map((m) => `<option>${m}</option>`).join('') || '<option value="">No finished months yet</option>';
  $('#snapList').innerHTML = sn.snapshots.length ? sn.snapshots.map((s) => `<div class="arow"><div><b>${esc(s.month_key)}</b> <span class="st ${s.auto ? 'drawn' : 'open'}">${s.auto ? 'auto' : 'manual'}</span><small>${s.players} players · pool $${num(s.prize_pool || 0)} · saved ${when(s.created_at)}</small></div><button class="btn btn-ghost btn-sm" data-delsnap="${s.id}">Delete</button></div>`).join('') : '<div class="empty">No archived months yet.</div>';
  $$('[data-delsnap]').forEach((b) => (b.onclick = async () => { if (!confirm('Delete this archive? The month will show live data again.')) return; try { await api('/api/admin/snapshots/' + b.dataset.delsnap, 'DELETE'); loadLeaderboardAdmin(); } catch (e) { fail(e); } }));
  $('#linkList').innerHTML = links.links.length ? links.links.map((l) => `<div class="arow"><div><b>${esc(l.kickName)}</b> → ${esc(l.casino)} <span class="mono">${esc(l.casinoUsername)}</span> <span class="st ${l.status === 'approved' ? 'open' : 'drawn'}">${l.status}</span><small>wagered this month: $${num(l.wagered)} · ${when(l.createdAt)}</small></div>
    <div class="acts">${l.status === 'pending' ? `<button class="btn btn-primary btn-sm" data-approve="${l.id}">Approve</button>` : ''}<button class="btn btn-ghost btn-sm" data-rejlink="${l.id}">${l.status === 'pending' ? 'Reject' : 'Remove'}</button></div></div>`).join('') : '<div class="empty">No linked accounts yet.</div>';
  $$('[data-approve]').forEach((b) => (b.onclick = async () => { try { await api(`/api/admin/links/${b.dataset.approve}/approve`, 'POST', {}); loadLeaderboardAdmin(); } catch (e) { fail(e); } }));
  $$('[data-rejlink]').forEach((b) => (b.onclick = async () => { try { await api('/api/admin/links/' + b.dataset.rejlink, 'DELETE'); loadLeaderboardAdmin(); } catch (e) { fail(e); } }));
}
$('#lbForm').onsubmit = async (e) => {
  e.preventDefault();
  try { await api('/api/admin/leaderboard/config', 'PUT', { prizePool: Number($('#lbPool').value), prizes: $('#lbPrizes').value.split('\n'), autoApproveLinks: $('#lbAuto').checked, weeklyEnabled: $('#lbWeekly').checked, weekPool: Number($('#lbWeekPool').value) || 0, weekPrizes: $('#lbWeekPrizes').value.split('\n') }); toast('Saved'); } catch (err) { fail(err); }
};
$('#manForm').onsubmit = async (e) => {
  e.preventDefault();
  try { const r = await api(`/api/admin/casinos/${$('#manCasino').value}/wagers/import`, 'POST', { csv: $('#manCsv').value, month: $('#manMonth').value.trim() || undefined, mode: $('#manMode').value }); toast(`Imported ${r.imported} rows for ${r.month}`); $('#manCsv').value = ''; } catch (err) { fail(err); }
};
$('#snapBtn').onclick = async () => {
  if (!$('#snapMonth').value) return toast('No finished month to archive yet', 'err');
  try { const r = await api('/api/admin/snapshots', 'POST', { month: $('#snapMonth').value }); toast(`Archived ${r.players} players`); loadLeaderboardAdmin(); } catch (e) { fail(e); }
};
$('#expBtn').onclick = async () => {
  try {
    const m = $('#expMonth').value.trim();
    const r = await fetch(`/api/admin/leaderboard.csv?casino=${encodeURIComponent($('#expCasino').value)}${m ? '&month=' + encodeURIComponent(m) : ''}`, { headers: { 'X-Admin-Token': token } });
    if (!r.ok) throw new Error('Export failed');
    const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = `leaderboard-${m || 'current'}.csv`; a.click(); URL.revokeObjectURL(a.href);
  } catch (e) { fail(e); }
};

async function loadPeriods() {
  const { periods } = await api('/api/admin/periods');
  $('#perList').innerHTML = periods.length ? periods.map((p) => `<div class="arow"><div><b>${esc(p.label)}</b> <span class="mono">${p.key}</span><small>${new Date(p.start_ms).toISOString().slice(0, 10)} to ${new Date(p.end_ms).toISOString().slice(0, 10)} · pool $${num(p.prize_pool)} · ${p.prizes.length} prizes</small></div><button class="btn btn-ghost btn-sm" data-delper="${p.id}">Delete</button></div>`).join('') : '<div class="empty">No events yet.</div>';
  $$('[data-delper]').forEach((b) => (b.onclick = async () => { if (!confirm('Delete this event with all its wager data?')) return; try { await api('/api/admin/periods/' + b.dataset.delper, 'DELETE'); loadPeriods(); } catch (e) { fail(e); } }));
}
$('#perForm').onsubmit = async (e) => {
  e.preventDefault();
  try { await api('/api/admin/periods', 'POST', { label: $('#perLabel').value, start: $('#perStart').value, end: $('#perEnd').value, prizePool: Number($('#perPool').value) || 0, prizes: $('#perPrizes').value.split('\n') }); toast('Event created'); e.target.reset(); loadPeriods(); } catch (err) { fail(err); }
};

/* ---------- giveaways ---------- */
async function loadGiveaways() {
  const [{ giveaways }, ch] = await Promise.all([api('/api/admin/giveaways'), api('/api/admin/channel').catch(() => null)]);
  $('#gWarn').innerHTML = ch && !ch.followEnforced ? '<span class="warn">Follow check is inactive: connect the channel (Channel &amp; points tab) or import followers, otherwise this requirement is not enforced.</span>' : '';
  $('#list').innerHTML = giveaways.length ? giveaways.map((g) => {
    const req = [g.requirements.follow ? 'follow' : '', g.requirements.minPoints ? `${num(g.requirements.minPoints)}+ points` : '', g.requirements.minWager ? `$${num(g.requirements.minWager)}+ wagered` : '', g.kind === 'keyword' ? `chat keyword "${g.keyword}"` : '', g.weighted ? 'weighted tickets' : ''].filter(Boolean).join(', ') || 'none';
    return `<div class="arow"><div><b>#${g.id} · ${esc(g.title)}</b> <span class="st ${g.status}">${g.status}</span>
      <small>${esc(g.prize)} · entries: ${g.entries} · ends: ${when(g.endsAt)}${g.winner ? ' · winner: ' + esc(g.winner.username) : ''}</small>
      <small>Requirements: ${esc(req)}</small><small class="mono">seed hash: ${esc(g.seedHash)}</small></div>
      <div class="acts">${g.status === 'open' ? `<button class="btn btn-primary btn-sm" data-draw="${g.id}">Draw now</button><button class="btn btn-ghost btn-sm" data-cancel="${g.id}">Cancel</button>` : `<a class="btn btn-ghost btn-sm" href="/verify/${g.id}" target="_blank" rel="noopener">Verify</a>`}</div></div>`;
  }).join('') : '<div class="empty">No giveaways.</div>';
  $$('[data-draw]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Run the draw now? This cannot be undone.')) return;
    try { const r = await api(`/api/admin/giveaways/${b.dataset.draw}/draw`, 'POST'); toast(r.winner ? 'Winner: ' + r.winner : 'No eligible entrants'); loadGiveaways(); } catch (e) { fail(e); }
  }));
  $$('[data-cancel]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Cancel this giveaway?')) return;
    try { await api(`/api/admin/giveaways/${b.dataset.cancel}/cancel`, 'POST'); loadGiveaways(); } catch (e) { fail(e); }
  }));
}
$('#gKind').onchange = () => { $('#gKwWrap').hidden = $('#gKind').value !== 'keyword'; };
$('#gaForm').onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/giveaways', 'POST', { title: $('#gTitle').value, prize: $('#gPrize').value, description: $('#gDesc').value, endsAt: new Date($('#gEnd').value).getTime(),
      requireFollow: $('#gFollow').checked, minPoints: Number($('#gPoints').value) || 0, minWager: Number($('#gWager').value) || 0,
      kind: $('#gKind').value, keyword: $('#gKw').value, weighted: $('#gWeighted').checked });
    toast('Giveaway created'); e.target.reset(); $('#gFollow').checked = true; loadGiveaways();
  } catch (err) { fail(err); }
};

/* ---------- auth ---------- */
const OWNER_ONLY = ['channel', 'casinos', 'leaderboard', 'live', 'team'];
async function enter() {
  const me = await api('/api/admin/me');
  window.ADM.me = me;
  $('#gate').hidden = true; $('#app').hidden = false; $('#out').hidden = false;
  $('#whoami').textContent = `Signed in as ${me.name} (${me.role === 'owner' ? 'owner' : 'moderator'})`;
  $$('#atabs [data-owner]').forEach((b) => (b.hidden = me.role !== 'owner'));
  const flag = new URLSearchParams(location.search).get('channel');
  if (flag) { history.replaceState(null, '', '/admin'); sessionStorage.setItem('admTab', 'channel'); setTimeout(() => (flag === 'connected' ? toast('Kick channel connected') : toast('Connecting the Kick channel failed. Check the app keys and redirect URI.', 'err')), 300); }
  let tab = sessionStorage.getItem('admTab') || 'stats';
  if (me.role !== 'owner' && OWNER_ONLY.includes(tab)) tab = 'giveaways';
  showTab(tab);
}
$('#gateForm').onsubmit = async (e) => {
  e.preventDefault(); token = $('#tok').value;
  try { await enter(); sessionStorage.setItem('adm', token); } catch { token = ''; toast('Invalid token', 'err'); }
};
$('#acctForm').onsubmit = async (e) => {
  e.preventDefault(); token = '';
  try {
    await api('/api/admin/session/login', 'POST', { username: $('#aUser').value, password: $('#aPass').value, code: $('#aCode').value });
    sessionStorage.removeItem('adm'); await enter();
  } catch (err) {
    if (err.code === 'TOTP_REQUIRED') { $('#aCodeWrap').hidden = false; $('#aCode').focus(); toast(err.message); } else toast(err.message, 'err');
  }
};
$('#out').onclick = async () => { sessionStorage.removeItem('adm'); try { await api('/api/admin/session/logout', 'POST', {}); } catch { /* ignore */ } location.reload(); };
window.ADM = { api, toast, esc, num, when, fail, $, $$, debounce, copy, LOADERS, get token() { return token; }, me: null };
enter().catch(() => { sessionStorage.removeItem('adm'); token = ''; });
