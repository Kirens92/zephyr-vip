'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 });
const KICK_SVG = '<svg class="kick-ico" viewBox="0 0 24 24" fill="currentColor"><path d="M3 2h5v6h2V6h2V4h2V2h5v6h-2v2h-2v2h-2v-0h0v0h2v2h2v2h2v6h-5v-2h-2v-2h-2v-2H8v6H3z"/></svg>';
const state = { app: null, ga: null, tab: 'open' };

async function api(url, opts = {}) {
  const r = await fetch(url, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...opts });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || 'Coś poszło nie tak'), { code: d.code, status: r.status });
  return d;
}
function toast(msg, type = 'ok') {
  const t = document.createElement('div'); t.className = 'toast ' + type; t.textContent = msg;
  $('#toasts').append(t); setTimeout(() => t.remove(), 4500);
}
function avatar(name, url) {
  const letter = esc((name || '?')[0].toUpperCase());
  return url && url.startsWith('https://') ? `<span class="av"><img src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer"></span>` : `<span class="av">${letter}</span>`;
}
const fmtDate = (ms) => new Date(ms).toLocaleString('pl-PL', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/* ---------- auth ---------- */
function renderAuth() {
  const a = $('#auth'), me = state.app.me;
  if (me) {
    a.innerHTML = `<div class="user-chip">${avatar(me.username, me.avatar)}<b>${esc(me.username)}</b><button id="logout">Wyloguj</button></div>`;
    $('#logout').onclick = async () => { await api('/auth/logout', { method: 'POST' }); location.reload(); };
  } else {
    a.innerHTML = `<button class="btn btn-kick btn-sm" id="login">${KICK_SVG} Zaloguj przez Kick</button>`;
    $('#login').onclick = startLogin;
  }
}
function startLogin() {
  if (state.app.kickLogin) location.href = '/auth/kick/login';
  else if (state.app.devLogin) $('#devDlg').showModal();
  else toast('Logowanie przez Kick nie jest jeszcze skonfigurowane.', 'err');
}
$('#devForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api('/auth/dev-login', { method: 'POST', body: JSON.stringify({ username: $('#devName').value.trim() }) }); location.reload(); }
  catch (err) { toast(err.message, 'err'); }
});

/* ---------- countdown ---------- */
function parts(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return { d: Math.floor(s / 86400), h: Math.floor(s % 86400 / 3600), m: Math.floor(s % 3600 / 60), s: s % 60 };
}
const p2 = (n) => String(n).padStart(2, '0');
function tick() {
  const now = Date.now() + (state.skew || 0);
  const mc = $('#monthCd');
  if (mc && state.monthEnd) {
    const p = parts(state.monthEnd - now);
    mc.innerHTML = [['d', 'Dni'], ['h', 'Godz'], ['m', 'Min'], ['s', 'Sek']].map(([k, l]) => `<div class="cd-box"><b>${p2(p[k])}</b><span>${l}</span></div>`).join('');
  }
  $$('[data-end]').forEach((el) => {
    const left = Number(el.dataset.end) - now;
    if (left <= 0 && !el.dataset.done) { el.dataset.done = 1; setTimeout(loadGiveaways, 6000); }
    const p = parts(left);
    el.innerHTML = [['d', 'dni'], ['h', 'godz'], ['m', 'min'], ['s', 'sek']].map(([k, l]) => `<div><b>${p2(p[k])}</b><span>${l}</span></div>`).join('');
  });
}
setInterval(tick, 1000);

/* ---------- leaderboard ---------- */
async function loadLeaderboard() {
  const d = await api('/api/leaderboard');
  state.monthEnd = d.endsAt;
  $('#pool').textContent = money(d.prizePool);
  $('#monthLabel').textContent = d.month;
  const e = d.entries;
  if (!e.length) { $('#lb').innerHTML = '<div class="empty">Ranking tego miesiąca jest jeszcze pusty.</div>'; return; }
  const pod = (x, i) => !x ? '<div></div>' : `<div class="pod p${i + 1}"><span class="medal">${i + 1}</span>${avatar(x.username)}<h3>${esc(x.username)}</h3><div class="wag">${money(x.wagered)} wagered</div><span class="prize">${esc(x.prize || '–')}</span></div>`;
  const rest = e.slice(3);
  $('#lb').innerHTML = `<div class="podium">${pod(e[1], 1)}${pod(e[0], 0)}${pod(e[2], 2)}</div>` + (rest.length ? `<div class="table"><div class="row head"><span>#</span><span>Gracz</span><span>Obrót</span><span style="text-align:right">Nagroda</span></div>${rest.map((x, i) => `<div class="row"><span class="rk">${i + 4}</span><span class="nm">${avatar(x.username)}${esc(x.username)}</span><span class="wg">${money(x.wagered)}</span><span class="pz">${esc(x.prize || '–')}</span></div>`).join('')}</div>` : '');
  tick();
}

/* ---------- giveaways ---------- */
function gaCard(g, eligible) {
  const me = state.app.me;
  const open = g.status === 'open';
  let action;
  if (!open) action = `<a class="btn btn-ghost btn-block" href="/verify/${g.id}">Weryfikuj losowanie #${g.id}</a>`;
  else if (!me) action = `<button class="btn btn-kick btn-block" data-login>${KICK_SVG} Zaloguj, aby dołączyć</button>`;
  else if (g.joined) action = '<button class="btn btn-ghost btn-block" disabled>✓ Jesteś zapisany</button>';
  else if (eligible === false) action = '<button class="btn btn-ghost btn-block" disabled>Wygrałeś już w tym miesiącu</button>';
  else action = `<button class="btn btn-primary btn-block" data-join="${g.id}">Dołącz do giveawayu</button>`;
  const winner = g.winner ? `<div class="winner-line">${avatar(g.winner.username, g.winner.avatar)}<div><small>Zwycięzca</small><b>${esc(g.winner.username)}</b></div></div>` : '';
  return `<article class="card">
    <div class="art"><span class="badge">${open ? '<i class="dot"></i> Na żywo' : 'Zakończony'}</span><b>${esc(g.prize)}</b></div>
    <div class="body">
      <h3>${esc(g.title)}</h3>
      ${g.description ? `<p>${esc(g.description)}</p>` : ''}
      ${open ? `<div class="cd-mini" data-end="${g.endsAt}"></div>` : winner}
      <div class="meta"><span>Uczestnicy: <b data-entries="${g.id}">${g.entries}</b></span><span>#${g.id}</span></div>
      <div class="push">${action}</div>
    </div></article>`;
}
function renderGiveaways() {
  const d = state.ga; if (!d) return;
  const me = state.app.me;
  $('#gaNotice').innerHTML = me && d.eligible === false
    ? `<div class="notice"><span>🔒</span><div><b>Wygrałeś już w tym miesiącu.</b> Kolejne zapisy odblokują się od następnego miesiąca. Do tego czasu możesz oglądać stream i rywalizować w rankingu.</div></div>` : '';
  const list = state.tab === 'open' ? d.open : d.past;
  $('#gaList').innerHTML = list.length ? list.map((g) => gaCard(g, d.eligible)).join('')
    : `<div class="empty" style="grid-column:1/-1">${state.tab === 'open' ? 'Brak aktywnych giveawayów. Wróć wkrótce!' : 'Brak zakończonych giveawayów.'}</div>`;
  $$('[data-login]').forEach((b) => (b.onclick = startLogin));
  $$('[data-join]').forEach((b) => (b.onclick = () => join(b)));
  tick();
}
async function join(btn) {
  btn.disabled = true;
  try { await api(`/api/giveaways/${btn.dataset.join}/join`, { method: 'POST', body: '{}' }); toast('Jesteś zapisany! Powodzenia 🍀'); await loadGiveaways(); }
  catch (e) { toast(e.message, 'err'); btn.disabled = false; if (e.code === 'ALREADY_WON_THIS_MONTH' || e.code === 'CLOSED') loadGiveaways(); }
}
async function loadGiveaways() {
  state.ga = await api('/api/giveaways');
  state.skew = state.ga.now - Date.now();
  renderGiveaways();
}
$$('.tabs button').forEach((b) => (b.onclick = () => {
  $$('.tabs button').forEach((x) => x.classList.toggle('on', x === b)); state.tab = b.dataset.tab; renderGiveaways();
}));

/* ---------- partners ---------- */
async function loadCasinos() {
  const { casinos } = await api('/api/casinos');
  const sec = $('#casinos');
  sec.hidden = !casinos.length;
  $$('a[href="#casinos"]').forEach((a) => (a.hidden = !casinos.length));
  $('#casinoList').innerHTML = casinos.map((c) => `<article class="partner">
      <div class="plogo">${c.logo ? `<img src="${esc(c.logo)}" alt="${esc(c.name)}" loading="lazy" referrerpolicy="no-referrer">` : `<b>${esc(c.name)}</b>`}</div>
      <h3>${esc(c.name)}</h3>
      ${c.bonus ? `<div class="bonus">🎁 ${esc(c.bonus)}</div>` : ''}
      ${c.description ? `<p>${esc(c.description)}</p>` : ''}
      ${c.code ? `<button class="code" data-code="${esc(c.code)}" title="Kliknij, aby skopiować">Kod: <b>${esc(c.code)}</b> <span>kopiuj</span></button>` : ''}
      <a class="btn btn-primary btn-block" href="/go/${c.id}" target="_blank" rel="sponsored noopener noreferrer">Odbierz bonus</a>
    </article>`).join('');
  $$('[data-code]').forEach((b) => (b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.dataset.code); toast('Skopiowano kod ' + b.dataset.code); } catch { toast('Kod: ' + b.dataset.code); }
  }));
}

/* ---------- winners ---------- */
async function loadWinners() {
  const { winners } = await api('/api/winners');
  $('#winList').innerHTML = winners.length ? winners.map((w) => `<div class="win">${avatar(w.username, w.avatar)}<div><b>${esc(w.username)}</b><small>${esc(w.title)}</small></div><span class="amt">${esc(w.prize)}</span><a href="/verify/${w.id}">Weryfikuj</a></div>`).join('')
    : '<div class="empty" style="grid-column:1/-1">Pierwsi zwycięzcy pojawią się wkrótce.</div>';
}

/* ---------- eligibility ---------- */
$('#eligForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const box = $('#eligRes');
  try {
    const d = await api('/api/eligibility?username=' + encodeURIComponent($('#eligName').value.trim()));
    box.className = 'result show ' + (d.eligible ? 'ok' : 'no');
    box.innerHTML = d.eligible
      ? `<b>${esc(d.username)}</b> może brać udział w giveawayach w tym miesiącu (${esc(d.month)}). ✅`
      : `<b>${esc(d.username)}</b> wygrał(a) już w tym miesiącu: <b>${esc(d.win.giveaway)}</b> (${fmtDate(d.win.at)}). Kolejna szansa od ${fmtDate(d.nextEligibleAt)}. ⛔`;
  } catch (err) { box.className = 'result show no'; box.textContent = err.message; }
});
$('#verForm').addEventListener('submit', (e) => { e.preventDefault(); location.href = '/verify/' + Number($('#verId').value); });

/* ---------- init ---------- */
$('#burger').onclick = () => $('#links').classList.toggle('open');
$$('#links a').forEach((a) => a.addEventListener('click', () => $('#links').classList.remove('open')));
$('#yr').textContent = new Date().getFullYear();

(async function init() {
  try {
    state.app = await api('/api/state');
    $$('[data-brand]').forEach((n) => (n.textContent = state.app.brand));
    document.title = `${state.app.brand} | Miesięczny Leaderboard & Giveaways`;
    renderAuth();
    const s = state.app.stats;
    $('#stats').innerHTML = [[s.members, 'Zarejestrowanych użytkowników'], [s.drawn, 'Przeprowadzonych losowań'], [s.entries, 'Zapisów do giveawayów']]
      .map(([n, l]) => `<div class="stat"><b>${Number(n).toLocaleString('pl-PL')}</b><span>${l}</span></div>`).join('');
    const q = new URLSearchParams(location.search).get('login');
    if (q === 'ok') toast('Zalogowano przez Kick ✅'); if (q === 'error') toast('Logowanie przez Kick nie powiodło się.', 'err');
    if (q) history.replaceState(null, '', '/');
    fetch('/api/track', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: location.pathname, referrer: document.referrer }), keepalive: true }).catch(() => {});
    await Promise.all([loadLeaderboard(), loadGiveaways(), loadWinners(), loadCasinos()]);
  } catch (e) { toast(e.message, 'err'); }
})();
