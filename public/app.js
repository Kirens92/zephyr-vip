(() => {
  'use strict';
  document.documentElement.classList.add('js');

  /* ---------- helpers ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 });
  const icon = (id, cls = '') => `<svg class="ic ${cls}"><use href="/icons.svg#${id}"/></svg>`;
  const fmtDate = (ms) => new Date(ms).toLocaleString('pl-PL', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const page = document.body.dataset.page;
  const S = { app: null, ga: null, tab: 'open', monthEnd: 0, skew: 0 };
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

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

  /* scroll reveal */
  const io = 'IntersectionObserver' in window ? new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: .12, rootMargin: '0px 0px -40px 0px' }) : null;
  const observe = () => $$('.reveal:not(.in)').forEach((el) => (io ? io.observe(el) : el.classList.add('in')));

  /* animated counters */
  function countTo(el, target, isMoney) {
    const fmt = (v) => (isMoney ? money(v) : Math.round(v).toLocaleString('pl-PL'));
    if (reduceMotion || !target) { el.textContent = fmt(target); return; }
    const t0 = performance.now(), dur = 1300;
    const step = (t) => { const p = Math.min(1, (t - t0) / dur); el.textContent = fmt(target * (1 - Math.pow(1 - p, 3))); if (p < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  const setCount = (sel, n, m) => $$(sel).forEach((el) => countTo(el, n, m));

  /* ---------- auth ---------- */
  function renderAuth() {
    const a = $('#auth'), me = S.app.me;
    if (me) {
      a.innerHTML = `<div class="user-chip">${avatar(me.username, me.avatar)}<b>${esc(me.username)}</b><button id="logout">Wyloguj</button></div>`;
      $('#logout').onclick = async () => { await api('/auth/logout', { method: 'POST' }); location.reload(); };
    } else {
      a.innerHTML = `<button class="btn btn-kick btn-sm" id="login">${icon('kick')}<span class="lbl">Zaloguj przez Kick</span></button>`;
      $('#login').onclick = startLogin;
    }
  }
  function startLogin() {
    if (S.app.kickLogin) location.href = '/auth/kick/login';
    else if (S.app.devLogin) $('#devDlg').showModal();
    else toast('Logowanie przez Kick nie jest jeszcze skonfigurowane.', 'err');
  }
  $('#devForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/auth/dev-login', { method: 'POST', body: JSON.stringify({ username: $('#devName').value.trim() }) }); location.reload(); }
    catch (err) { toast(err.message, 'err'); }
  });

  /* ---------- countdowns ---------- */
  const p2 = (n) => String(n).padStart(2, '0');
  function parts(ms) { const s = Math.max(0, Math.floor(ms / 1000)); return { d: Math.floor(s / 86400), h: Math.floor(s % 86400 / 3600), m: Math.floor(s % 3600 / 60), s: s % 60 }; }
  function tick() {
    const now = Date.now() + S.skew;
    const mc = $('#monthCd');
    if (mc && S.monthEnd) {
      const p = parts(S.monthEnd - now);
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
    S.monthEnd = d.endsAt;
    $$('#pool').forEach((el) => countTo(el, d.prizePool, true));
    const ml = $('#monthLabel'); if (ml) ml.textContent = d.month;
    const e = d.entries;
    if ($('#fcLeader')) $('#fcLeader').textContent = e[0] ? `${e[0].username} · ${money(e[0].wagered)}` : 'Wkrótce';
    if ($('#miniLb')) {
      $('#miniLb').innerHTML = e.length ? e.slice(0, 3).map((x, i) => `<div class="mini-row"><span class="rk">${i + 1}</span>${avatar(x.username)}<span class="nm">${esc(x.username)}</span><span class="pz">${esc(x.prize || money(x.wagered))}</span></div>`).join('') : '<div class="empty">Ranking tego miesiąca jest jeszcze pusty.</div>';
    }
    if ($('#lb')) {
      if (!e.length) { $('#lb').innerHTML = '<div class="empty">Ranking tego miesiąca jest jeszcze pusty.</div>'; }
      else {
        const pod = (x, i) => !x ? '<div></div>' : `<div class="pod p${i + 1} reveal">${icon('crown', 'crown')}<span class="medal">${i + 1}</span>${avatar(x.username)}<h3>${esc(x.username)}</h3><div class="wag">${money(x.wagered)} obrotu</div><span class="prize">${esc(x.prize || '–')}</span></div>`;
        const rest = e.slice(3);
        $('#lb').innerHTML = `<div class="podium">${pod(e[1], 1)}${pod(e[0], 0)}${pod(e[2], 2)}</div>` + (rest.length ? `<div class="table reveal"><div class="row head"><span>#</span><span>Gracz</span><span>Obrót</span><span style="text-align:right">Nagroda</span></div>${rest.map((x, i) => `<div class="row"><span class="rk">${i + 4}</span><span class="nm">${avatar(x.username)}${esc(x.username)}</span><span class="wg">${money(x.wagered)}</span><span class="pz">${esc(x.prize || '–')}</span></div>`).join('')}</div>` : '');
      }
    }
    observe(); tick();
  }

  /* ---------- giveaways ---------- */
  function gaCard(g, eligible) {
    const me = S.app.me, open = g.status === 'open';
    let action;
    if (!open) action = `<a class="btn btn-glass btn-block" href="/verify/${g.id}">${icon('shield')} Weryfikuj losowanie #${g.id}</a>`;
    else if (!me) action = `<button class="btn btn-kick btn-block" data-login>${icon('kick')} Zaloguj, aby dołączyć</button>`;
    else if (g.joined) action = `<button class="btn btn-glass btn-block" disabled>${icon('check')} Jesteś zapisany</button>`;
    else if (eligible === false) action = `<button class="btn btn-glass btn-block" disabled>${icon('lock')} Wygrałeś już w tym miesiącu</button>`;
    else action = `<button class="btn btn-primary btn-block" data-join="${g.id}">Dołącz do giveawayu</button>`;
    const winner = g.winner ? `<div class="winner-line">${avatar(g.winner.username, g.winner.avatar)}<div><small>Zwycięzca</small><b>${esc(g.winner.username)}</b></div></div>` : '';
    return `<article class="ga glass hover reveal">
      <div class="art">${icon('gift', 'bg-ic')}<span class="tag ${open ? '' : 'closed'}"><i class="dot"></i>${open ? 'Na żywo' : 'Zakończony'}</span><b>${esc(g.prize)}</b></div>
      <div class="body"><h3>${esc(g.title)}</h3>${g.description ? `<p>${esc(g.description)}</p>` : ''}
        ${open ? `<div class="cd-mini" data-end="${g.endsAt}"></div>` : winner}
        <div class="meta"><span>Uczestnicy: <b>${g.entries}</b></span><span>#${g.id}</span></div>
        <div class="push">${action}</div></div></article>`;
  }
  function bindGa(root) {
    $$('[data-login]', root).forEach((b) => (b.onclick = startLogin));
    $$('[data-join]', root).forEach((b) => (b.onclick = () => join(b)));
  }
  function renderGiveaways() {
    const d = S.ga; if (!d) return;
    const me = S.app.me;
    if ($('#gaNotice')) {
      $('#gaNotice').innerHTML = me && d.eligible === false
        ? `<div class="notice">${icon('lock')}<div><b>Wygrałeś już w tym miesiącu.</b> Kolejne zapisy odblokują się od następnego miesiąca. Do tego czasu możesz oglądać stream i rywalizować w rankingu.</div></div>`
        : me ? `<div class="notice ok">${icon('check')}<div><b>Możesz brać udział w losowaniach.</b> W tym miesiącu nie masz jeszcze wygranej.</div></div>` : '';
    }
    if ($('#gaList')) {
      const list = S.tab === 'open' ? d.open : d.past;
      $('#gaList').innerHTML = list.length ? list.map((g) => gaCard(g, d.eligible)).join('')
        : `<div class="empty">${S.tab === 'open' ? 'Brak aktywnych giveawayów. Wróć wkrótce!' : 'Brak zakończonych giveawayów.'}</div>`;
      bindGa($('#gaList'));
    }
    const f = $('#featGa');
    if (f) {
      const g = d.open[0];
      f.innerHTML = g ? `<div class="feat-prize gold">${esc(g.prize)}</div><h3>${esc(g.title)}</h3><div class="cd-mini" data-end="${g.endsAt}" style="margin:16px 0 20px"></div>
        <a class="btn btn-primary btn-block" href="/giveaways">Dołącz teraz</a>` : `<h3>Brak aktywnych</h3><p>Nowy giveaway pojawi się wkrótce.</p><a class="link-arrow" href="/giveaways">Zobacz zakończone ${icon('arrow')}</a>`;
      const h = $('#hashDemo'), any = d.open[0] || d.past[0];
      if (h && any) h.textContent = `SHA-256(seed #${any.id}) = ${any.seedHash}`;
    }
    observe(); tick();
  }
  async function join(btn) {
    btn.disabled = true;
    try { await api(`/api/giveaways/${btn.dataset.join}/join`, { method: 'POST', body: '{}' }); toast('Jesteś zapisany! Powodzenia'); await loadGiveaways(); }
    catch (e) { toast(e.message, 'err'); btn.disabled = false; if (e.code === 'ALREADY_WON_THIS_MONTH' || e.code === 'CLOSED') loadGiveaways(); }
  }
  async function loadGiveaways() {
    S.ga = await api('/api/giveaways');
    S.skew = S.ga.now - Date.now();
    renderGiveaways();
  }
  $$('.tabs button').forEach((b) => (b.onclick = () => {
    $$('.tabs button').forEach((x) => x.classList.toggle('on', x === b)); S.tab = b.dataset.tab; renderGiveaways();
  }));

  /* ---------- winners ---------- */
  async function loadWinners() {
    const { winners } = await api('/api/winners');
    const wl = $('#winList');
    if (wl) {
      wl.innerHTML = winners.length ? winners.map((w) => `<div class="win glass hover reveal">${avatar(w.username, w.avatar)}<div><b>${esc(w.username)}</b><small>${esc(w.title)} · ${new Date(w.drawnAt).toLocaleDateString('pl-PL')}</small></div><span class="amt">${esc(w.prize)}<a href="/verify/${w.id}">Weryfikuj</a></span></div>`).join('')
        : '<div class="empty">Pierwsi zwycięzcy pojawią się wkrótce.</div>';
    }
    if ($('#fcWinner')) $('#fcWinner').textContent = winners[0] ? `${winners[0].username} · ${winners[0].prize}` : 'Wkrótce';
    const t = $('#ticker');
    if (t) {
      if (!winners.length) t.closest('.marquee').hidden = true;
      else {
        const item = (w) => `<span class="chip">${avatar(w.username, w.avatar)}<b>${esc(w.username)}</b> wygrał(a) <em>${esc(w.prize)}</em></span>`;
        const one = winners.map(item).join('');
        t.innerHTML = one + one + (winners.length < 5 ? one + one : '');
        t.style.animationDuration = Math.max(30, winners.length * 7) + 's';
      }
    }
    observe();
  }

  /* ---------- partners ---------- */
  async function loadCasinos() {
    const { casinos } = await api('/api/casinos');
    const list = $('#casinoList');
    if (list) {
      list.innerHTML = casinos.length ? casinos.map((c) => `<article class="partner glass hover reveal">
        <div class="plogo">${c.logo ? `<img src="${esc(c.logo)}" alt="${esc(c.name)}" loading="lazy" referrerpolicy="no-referrer">` : `<b>${esc(c.name)}</b>`}</div>
        <h3>${esc(c.name)}</h3>
        ${c.bonus ? `<div class="bonus">${icon('gift')} ${esc(c.bonus)}</div>` : ''}
        ${c.description ? `<p>${esc(c.description)}</p>` : '<p></p>'}
        ${c.code ? `<button class="code" data-code="${esc(c.code)}" title="Kliknij, aby skopiować">Kod: <b>${esc(c.code)}</b> <span>${icon('copy')} kopiuj</span></button>` : ''}
        <a class="btn btn-primary btn-block" href="/go/${c.id}" target="_blank" rel="sponsored noopener noreferrer">Odbierz bonus ${icon('arrow')}</a>
      </article>`).join('') : '<div class="empty">Partnerzy pojawią się wkrótce.</div>';
      $$('[data-code]').forEach((b) => (b.onclick = async () => {
        try { await navigator.clipboard.writeText(b.dataset.code); toast('Skopiowano kod ' + b.dataset.code); } catch { toast('Kod: ' + b.dataset.code); }
      }));
    }
    const mc = $('#miniCasinos');
    if (mc) mc.innerHTML = casinos.slice(0, 4).map((c) => `<span class="thumb">${c.logo ? `<img src="${esc(c.logo)}" alt="${esc(c.name)}" loading="lazy">` : esc(c.name)}</span>`).join('') || '<span class="panel-sub">Wkrótce</span>';
    observe();
  }

  /* ---------- forms ---------- */
  $('#eligForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = $('#eligRes');
    try {
      const d = await api('/api/eligibility?username=' + encodeURIComponent($('#eligName').value.trim()));
      box.className = 'result show ' + (d.eligible ? 'ok' : 'no');
      box.innerHTML = d.eligible
        ? `<b>${esc(d.username)}</b> może brać udział w giveawayach w tym miesiącu (${esc(d.month)}).`
        : `<b>${esc(d.username)}</b> wygrał(a) już w tym miesiącu: <b>${esc(d.win.giveaway)}</b> (${fmtDate(d.win.at)}). Kolejna szansa od ${fmtDate(d.nextEligibleAt)}.`;
    } catch (err) { box.className = 'result show no'; box.textContent = err.message; }
  });
  $('#verForm')?.addEventListener('submit', (e) => { e.preventDefault(); location.href = '/verify/' + Number($('#verId').value); });

  /* ---------- init ---------- */
  const burger = $('#burger'), menu = $('#menu');
  burger?.addEventListener('click', () => { const o = menu.classList.toggle('open'); burger.setAttribute('aria-expanded', o); burger.innerHTML = icon(o ? 'close' : 'menu'); });
  $$('#menu a').forEach((a) => { if (a.dataset.nav === page) a.classList.add('active'); });
  const yr = $('#yr'); if (yr) yr.textContent = new Date().getFullYear();
  observe();

  (async function init() {
    try {
      S.app = await api('/api/state');
      $$('[data-brand]').forEach((n) => (n.textContent = S.app.brand));
      renderAuth();
      const s = S.app.stats;
      setCount('#sMembers, #hMembers', s.members); setCount('#sDrawn, #hDrawn', s.drawn); setCount('#sEntries', s.entries);
      const q = new URLSearchParams(location.search).get('login');
      if (q === 'ok') toast('Zalogowano przez Kick'); else if (q === 'error') toast('Logowanie przez Kick nie powiodło się.', 'err');
      if (q) history.replaceState(null, '', location.pathname);
      fetch('/api/track', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: location.pathname, referrer: document.referrer }), keepalive: true }).catch(() => {});
      const jobs = [];
      if ($('#pool') || $('#lb') || $('#miniLb') || $('#monthCd')) jobs.push(loadLeaderboard());
      if ($('#gaList') || $('#featGa')) jobs.push(loadGiveaways());
      if ($('#winList') || $('#ticker')) jobs.push(loadWinners());
      if ($('#casinoList') || $('#miniCasinos')) jobs.push(loadCasinos());
      await Promise.allSettled(jobs);
    } catch (e) { toast(e.message, 'err'); }
  })();

  window.ZV = { esc, api, icon, avatar, toast };
})();
