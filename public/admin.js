'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => Number(n).toLocaleString('pl-PL');
let token = sessionStorage.getItem('adm') || '';
let casinos = [];
let editId = null;

function toast(msg, type = 'ok') {
  const t = document.createElement('div'); t.className = 'toast ' + type; t.textContent = msg;
  $('#toasts').append(t); setTimeout(() => t.remove(), 4000);
}
async function api(url, method = 'GET', body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Błąd');
  return d;
}

/* ---------- tabs ---------- */
function showTab(t) {
  $$('#atabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
  $$('[data-pane]').forEach((p) => (p.hidden = p.dataset.pane !== t));
  sessionStorage.setItem('admTab', t);
  ({ stats: loadStats, casinos: loadCasinos, giveaways: loadGiveaways }[t] || (() => {}))().catch((e) => toast(e.message, 'err'));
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
  const dots = series.map((s, i) => `<circle cx="${x(i)}" cy="${y(s.views)}" r="8" fill="transparent"><title>${s.day}: ${s.views} wejść, ${s.uniques} unikalnych, ${s.clicks} kliknięć</title></circle>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${grid}${labels}${line('views', '#8b5cf6')}${line('uniques', '#22d3ee')}${line('clicks', '#fbbf24')}${dots}</svg>`;
}
const rank = (rows, fmt) => (rows.length ? rows.map((r) => `<div><span>${esc(r.name)}</span><b>${fmt(r)}</b></div>`).join('') : '<div><span>Brak danych</span></div>');
async function loadStats() {
  const d = await api('/api/admin/stats?days=' + $('#range').value);
  const t = d.totals;
  const ctr = t.views ? ((t.clicks / t.views) * 100).toFixed(1) + '%' : '–';
  $('#kpis').innerHTML = [
    [t.views, 'Wejścia na stronę', `dziś: ${num(t.todayViews)}`], [t.uniques, 'Unikalni odwiedzający', `dziś: ${num(t.todayUniques)}`],
    [t.clicks, 'Kliknięcia w reflinki', `CTR: ${ctr}`], [t.newUsers, 'Nowi użytkownicy Kick', ''], [t.joins, 'Zapisy do giveawayów', ''],
  ].map(([n, l, s]) => `<div class="kpi"><b>${num(n)}</b><span>${l}</span>${s ? `<small>${s}</small>` : ''}</div>`).join('');
  $('#chart').innerHTML = chart(d.series);
  $('#topCasinos').innerHTML = rank(d.topCasinos, (r) => `${num(r.clicks)} kliknięć`);
  $('#topRef').innerHTML = rank(d.topReferrers, (r) => num(r.n));
  $('#topPages').innerHTML = rank(d.topPages, (r) => num(r.n));
}
$('#range').onchange = () => loadStats().catch((e) => toast(e.message, 'err'));

/* ---------- casinos ---------- */
function resetCasinoForm() {
  editId = null; $('#cForm').reset(); $('#cActive').checked = true; $('#cSort').value = 0;
  $('#cFormTitle').textContent = 'Dodaj kasyno'; $('#cCancel').hidden = true; $('#cSave').textContent = 'Zapisz kasyno';
}
async function loadCasinos() {
  casinos = (await api('/api/admin/casinos')).casinos;
  $('#cList').innerHTML = casinos.length ? casinos.map((c) => `
    <div class="arow"><div class="grow"><div class="thumb">${c.logo ? `<img src="${esc(c.logo)}" alt="">` : '🎰'}</div>
      <div><b>${esc(c.name)}</b> <span class="st ${c.active ? 'open' : 'cancelled'}">${c.active ? 'widoczne' : 'ukryte'}</span>
        <small>${esc(c.bonus || 'brak bonusu')}${c.code ? ' · kod: ' + esc(c.code) : ''}</small>
        <small>Kliknięcia: <b>${num(c.clicks_30d)}</b> (30 dni) · <b>${num(c.clicks_total)}</b> (łącznie) · link: <span class="mono">/go/${c.id}</span></small></div></div>
      <div class="acts"><button class="btn btn-ghost btn-sm" data-edit="${c.id}">Edytuj</button><button class="btn btn-ghost btn-sm" data-del="${c.id}">Usuń</button></div></div>`).join('')
    : '<div class="empty">Dodaj pierwsze kasyno powyżej.</div>';
  $$('[data-edit]').forEach((b) => (b.onclick = () => {
    const c = casinos.find((x) => x.id === Number(b.dataset.edit)); editId = c.id;
    $('#cName').value = c.name; $('#cUrl').value = c.url; $('#cBonus').value = c.bonus; $('#cCode').value = c.code;
    $('#cDesc').value = c.description; $('#cLogo').value = c.logo; $('#cSort').value = c.sort; $('#cActive').checked = !!c.active;
    $('#cFormTitle').textContent = 'Edytuj: ' + c.name; $('#cCancel').hidden = false; $('#cSave').textContent = 'Zapisz zmiany';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }));
  $$('[data-del]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Usunąć kasyno razem ze statystykami kliknięć?')) return;
    try { await api('/api/admin/casinos/' + b.dataset.del, 'DELETE'); loadCasinos(); } catch (e) { toast(e.message, 'err'); }
  }));
}
const fileToB64 = (f) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(f); });
$('#cCancel').onclick = resetCasinoForm;
$('#cForm').onsubmit = async (e) => {
  e.preventDefault();
  try {
    let logo = $('#cLogo').value.trim();
    const f = $('#cFile').files[0];
    if (f) {
      if (f.size > 1.5 * 1024 * 1024) throw new Error('Plik jest za duży (max 1.5 MB)');
      logo = (await api('/api/admin/upload', 'POST', { data: await fileToB64(f) })).path;
    }
    const body = { name: $('#cName').value, url: $('#cUrl').value, bonus: $('#cBonus').value, code: $('#cCode').value, description: $('#cDesc').value, logo, sort: Number($('#cSort').value), active: $('#cActive').checked };
    if (editId) await api('/api/admin/casinos/' + editId, 'PUT', body); else await api('/api/admin/casinos', 'POST', body);
    toast('Zapisano'); resetCasinoForm(); loadCasinos();
  } catch (err) { toast(err.message, 'err'); }
};

/* ---------- giveaways ---------- */
async function loadGiveaways() {
  const { giveaways } = await api('/api/admin/giveaways');
  $('#list').innerHTML = giveaways.length ? giveaways.map((g) => `
    <div class="arow"><div><b>#${g.id} · ${esc(g.title)}</b> <span class="st ${g.status}">${g.status}</span>
      <small>${esc(g.prize)} · uczestnicy: ${g.entries} · koniec: ${new Date(g.endsAt).toLocaleString('pl-PL')}${g.winner ? ' · zwycięzca: ' + esc(g.winner.username) : ''}</small>
      <small class="mono">seed hash: ${esc(g.seedHash)}</small></div>
      <div class="acts">${g.status === 'open' ? `<button class="btn btn-primary btn-sm" data-draw="${g.id}">Losuj teraz</button><button class="btn btn-ghost btn-sm" data-cancel="${g.id}">Anuluj</button>` : `<a class="btn btn-ghost btn-sm" href="/verify/${g.id}" target="_blank" rel="noopener">Weryfikacja</a>`}</div></div>`).join('')
    : '<div class="empty">Brak giveawayów.</div>';
  $$('[data-draw]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Przeprowadzić losowanie teraz? Tej operacji nie można cofnąć.')) return;
    try { const r = await api(`/api/admin/giveaways/${b.dataset.draw}/draw`, 'POST'); toast(r.winner ? 'Zwycięzca: ' + r.winner : 'Brak uprawnionych uczestników'); loadGiveaways(); } catch (e) { toast(e.message, 'err'); }
  }));
  $$('[data-cancel]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Anulować giveaway?')) return;
    try { await api(`/api/admin/giveaways/${b.dataset.cancel}/cancel`, 'POST'); loadGiveaways(); } catch (e) { toast(e.message, 'err'); }
  }));
}
$('#gaForm').onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/giveaways', 'POST', { title: $('#gTitle').value, prize: $('#gPrize').value, description: $('#gDesc').value, endsAt: new Date($('#gEnd').value).getTime() });
    toast('Giveaway utworzony'); e.target.reset(); loadGiveaways();
  } catch (err) { toast(err.message, 'err'); }
};

/* ---------- leaderboard ---------- */
$('#lbForm').onsubmit = async (e) => {
  e.preventDefault();
  const entries = $('#lbRows').value.split('\n').map((l) => l.split(',').map((x) => x.trim())).filter((a) => a[0])
    .map(([username, wagered, prize]) => ({ username, wagered: Number((wagered || '0').replace(/[^0-9.]/g, '')), prize: prize || '' }));
  try { const r = await api('/api/admin/leaderboard', 'PUT', { prizePool: Number($('#lbPool').value), entries }); toast(`Zapisano ${r.count} wierszy`); } catch (err) { toast(err.message, 'err'); }
};

/* ---------- auth ---------- */
async function enter() {
  await api('/api/admin/casinos'); // token check
  $('#gate').hidden = true; $('#app').hidden = false; $('#out').hidden = false;
  showTab(sessionStorage.getItem('admTab') || 'stats');
}
$('#gateForm').onsubmit = async (e) => {
  e.preventDefault(); token = $('#tok').value;
  try { await enter(); sessionStorage.setItem('adm', token); } catch { toast('Nieprawidłowy token', 'err'); }
};
$('#out').onclick = () => { sessionStorage.removeItem('adm'); location.reload(); };
if (token) enter().catch(() => sessionStorage.removeItem('adm'));
