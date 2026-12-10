(() => {
  'use strict';
  document.documentElement.classList.add('js');

  /* ---------- helpers ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 });
  const icon = (id, cls = '') => `<svg class="ic ${cls}"><use href="/icons.svg#${id}"/></svg>`;
  const fmtDate = (ms) => new Date(ms).toLocaleString('en-US', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const page = document.body.dataset.page;
  const S = { app: null, ga: null, tab: 'open', monthEnd: 0, skew: 0 };
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  async function api(url, opts = {}) {
    const r = await fetch(url, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...opts });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error || 'Something went wrong'), { code: d.code, status: r.status });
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
    const fmt = (v) => (isMoney ? money(v) : Math.round(v).toLocaleString('en-US'));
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
      a.innerHTML = `<div class="user-chip"><a class="uc-link" href="/account/profile" title="Your profile">${avatar(me.username, me.avatar)}<b>${esc(me.username)}</b><em class="pts">${Number(me.points || 0).toLocaleString('en-US')} pts</em></a><button id="logout">Sign out</button></div>`;
      $('#logout').onclick = async () => { await api('/auth/logout', { method: 'POST' }); location.reload(); };
    } else {
      a.innerHTML = `<button class="btn btn-kick btn-sm" id="login" aria-label="Sign in with Kick">${icon('kick')}<span class="lbl">Sign in with Kick</span></button>`;
      $('#login').onclick = startLogin;
    }
  }
  function startLogin() {
    if (S.app.kickLogin) location.href = '/auth/kick/login';
    else if (S.app.devLogin) $('#devDlg')?.showModal();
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
      mc.innerHTML = [['d', 'Days'], ['h', 'Hrs'], ['m', 'Min'], ['s', 'Sec']].map(([k, l]) => `<div class="cd-box"><b>${p2(p[k])}</b><span>${l}</span></div>`).join('');
    }
    $$('[data-end]').forEach((el) => {
      const left = Number(el.dataset.end) - now;
      if (left <= 0 && !el.dataset.done) { el.dataset.done = 1; setTimeout(loadGiveaways, 6000); }
      const p = parts(left);
      el.innerHTML = [['d', 'days'], ['h', 'hrs'], ['m', 'min'], ['s', 'sec']].map(([k, l]) => `<div><b>${p2(p[k])}</b><span>${l}</span></div>`).join('');
    });
  }
  setInterval(tick, 1000);

  /* ---------- leaderboard ---------- */
  S.lb = { period: null, kind: 'month', casino: 'all', pool: null };
  const ago = (ms) => { const sec = Math.max(0, Math.round((Date.now() - ms) / 1000)); if (sec < 90) return 'just now'; const m = Math.round(sec / 60); if (m < 60) return `${m} min ago`; const h = Math.round(m / 60); if (h < 36) return `${h} h ago`; return `${Math.round(h / 24)} d ago`; };
  const brk = (x) => (x.breakdown && x.breakdown.length > 1 ? `<small>${x.breakdown.map((c) => `${esc(c.casino)} ${money(c.wagered)}`).join(' · ')}</small>` : '');
  function lbControls(d) {
    const pills = $('#lbCasinos');
    if (pills) {
      pills.innerHTML = [`<button class="pill-btn ${S.lb.casino === 'all' ? 'on' : ''}" data-casino="all">All casinos</button>`]
        .concat(d.casinos.map((c) => `<button class="pill-btn ${String(S.lb.casino) === String(c.id) ? 'on' : ''}" data-casino="${c.id}">${c.logo ? `<img src="${esc(c.logo)}" alt="" loading="lazy">` : ''}${esc(c.name)}</button>`)).join('');
      $$('[data-casino]', pills).forEach((b) => (b.onclick = () => { S.lb.casino = b.dataset.casino; loadLeaderboard(); }));
    }
    const kinds = $('#lbKinds'), sel = $('#lbMonth');
    const lists = { month: d.months.map((m) => ({ key: m, label: m + (m === d.current ? ' (current)' : '') })), week: (d.weeks || []).map((w) => ({ key: w, label: w })), event: d.events || [] };
    if (kinds) {
      const have = Object.entries({ month: 'Monthly', week: 'Weekly', event: 'Events' }).filter(([k]) => k === 'month' || lists[k].length);
      kinds.hidden = have.length < 2;
      kinds.innerHTML = have.map(([k, l]) => `<button class="pill-btn ${S.lb.kind === k ? 'on' : ''}" data-kind="${k}">${l}</button>`).join('');
      $$('[data-kind]', kinds).forEach((b) => (b.onclick = () => { S.lb.kind = b.dataset.kind; S.lb.period = lists[S.lb.kind][0]?.key || null; loadLeaderboard(); }));
    }
    if (sel) {
      sel.innerHTML = (lists[S.lb.kind] || lists.month).map((m) => `<option value="${esc(m.key)}" ${m.key === d.period.key ? 'selected' : ''}>${esc(m.label)}</option>`).join('');
      sel.onchange = () => { S.lb.period = sel.value; loadLeaderboard(); };
    }
    const meta = $('#lbMeta');
    if (meta) {
      const src = d.casinos.filter((c) => c.auto).length;
      meta.innerHTML = `${d.frozen ? `<span class="status-pill ok">${icon('lock')} Archived final results</span>` : !d.endsAt ? '<span class="status-pill">Finished period</span>' : `<span class="status-pill ok"><i class="dot"></i> Live</span>`}<span class="status-pill">${esc(d.period.label)}</span>
        ${d.updatedAt ? `<span>Wager data updated <b>${ago(d.updatedAt)}</b></span>` : '<span>No wager data yet</span>'}${src ? `<span>${src} casino${src > 1 ? 's' : ''} synced automatically</span>` : ''}`;
    }
    const wc = $('#wagerCasino');
    if (wc && !wc.options.length) wc.innerHTML = d.casinos.filter((c) => c.id > 0).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    const cd = $('#monthCd'); if (cd && !d.endsAt) cd.innerHTML = '<span class="status-pill">Final results</span>';
  }
  async function loadLeaderboard() {
    const qs = new URLSearchParams();
    if (S.lb.period) qs.set('period', S.lb.period);
    if (String(S.lb.casino) !== 'all') qs.set('casino', S.lb.casino);
    const d = await api('/api/leaderboard' + (qs.toString() ? `?${qs}` : ''));
    S.monthEnd = d.endsAt;
    $$('#pool').forEach((el) => { if (S.lb.pool === d.prizePool) return;
      if (page === 'home') el.textContent = '$' + Number(d.prizePool).toLocaleString('en-US');
      else odometer(el, d.prizePool); });
    S.lb.pool = d.prizePool;
    const ml = $('#monthLabel'); if (ml) ml.textContent = d.period.kind === 'month' ? d.month : d.period.label;
    S.lb.kind = d.period.kind === 'event' ? 'event' : d.period.kind;
    lbControls(d);
    const e = d.entries;
    if ($('#fcLeader')) $('#fcLeader').textContent = e[0] ? `${e[0].username} · ${money(e[0].wagered)}` : 'Soon';
    if ($('#miniLb')) {
      $('#miniLb').innerHTML = e.length ? e.slice(0, 3).map((x, i) => `<div class="mini-row"><span class="rk">${i + 1}</span>${avatar(x.username, x.avatar)}<span class="nm">${esc(x.username)}</span><span class="pz">${esc(x.prize || money(x.wagered))}</span></div>`).join('') : '<div class="empty">The leaderboard for this month is still empty.</div>';
    }
    if ($('#lb')) {
      if (!e.length) { $('#lb').innerHTML = '<div class="empty">No wager data for this selection yet.</div>'; }
      else {
        const pod = (x, i) => !x ? '<div></div>' : `<div class="pod p${i + 1}${i === 0 ? ' foil' : ''} reveal">${icon('crown', 'crown')}<span class="medal">${i + 1}</span>${avatar(x.username, x.avatar)}<h3>${esc(x.username)}${x.linked ? ` <span class="vf" title="Verified Kick account">${icon('check')}</span>` : ''}</h3><div class="wag">${money(x.wagered)} wagered</div>${x.prize ? `<span class="prize">${esc(x.prize)}</span>` : ''}${brk(x)}</div>`;
        const rest = e.slice(3);
        $('#lb').innerHTML = `<div class="podium">${pod(e[1], 1)}${pod(e[0], 0)}${pod(e[2], 2)}</div>` + (rest.length ? `<div class="table reveal"><div class="row head"><span>#</span><span>Player</span><span>Wagered</span><span style="text-align:right">Prize</span></div>${rest.map((x) => `<div class="row"><span class="rk">${x.rank}</span><span class="nm">${avatar(x.username, x.avatar)}${esc(x.username)}${x.linked ? ` <span class="vf" title="Verified Kick account">${icon('check')}</span>` : ''}</span><span class="wg">${money(x.wagered)}${brk(x)}</span><span class="pz">${esc(x.prize || '')}</span></div>`).join('')}</div>` : '');
      }
    }
    observe(); tick();
  }
  $('#wagerForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = $('#wagerRes');
    try {
      const d = await api(`/api/wager?casino=${encodeURIComponent($('#wagerCasino').value)}&username=${encodeURIComponent($('#wagerName').value.trim())}`);
      box.className = 'result show ' + (d.found && !d.hidden ? 'ok' : 'no');
      box.innerHTML = !d.found ? 'No wager found for this username this month. It may not have synced yet, or the name is spelled differently at the casino.'
        : d.hidden ? esc(d.message)
        : `<b>${esc(d.username)}</b> is <b>#${d.rank}</b> at this casino with <b>${money(d.wagered)}</b> wagered in ${esc(d.month)}.${d.gapToNext ? ` ${money(d.gapToNext)} to climb one place.` : ' That is the top spot.'}`;
    } catch (err) { box.className = 'result show no'; box.textContent = err.message; }
  });

  /* ---------- giveaways ---------- */
  function reqChips(g) {
    const r = g.requirements || {}, extra = [g.kind === 'keyword' ? `<span class="req">${icon('bolt')}Chat giveaway: type ${esc(g.keyword)}</span>` : '', g.weighted ? `<span class="req" title="Higher VIP tiers get more tickets. The weights are part of the public proof.">${icon('crown')}Weighted by VIP tier</span>` : ''].join(''), chk = (k) => g.checks?.checks.find((c) => c.key === k);
    const chip = (key, label, c) => { const st = !c || c.ok == null ? '' : c.ok ? 'ok' : 'bad'; return `<span class="req ${st}">${st === 'ok' ? icon('check') : st === 'bad' ? icon('close') : icon('lock')}${label}</span>`; };
    const out = [];
    if (r.follow) out.push(chip('follow', `Follow ${esc(S.app.channel.slug)}`, chk('follow')));
    if (r.minPoints > 0) out.push(chip('points', `${r.minPoints.toLocaleString('en-US')}+ points`, chk('points')));
    if (r.minWager > 0) out.push(chip('wager', `$${r.minWager.toLocaleString('en-US')}+ wagered`, chk('wager')));
    return out.length || extra ? `<div class="reqs">${extra}${out.join('')}</div>` : '';
  }
  function gaCard(g, eligible) {
    const me = S.app.me, open = g.status === 'open';
    let action;
    if (!open) action = `<a class="btn btn-glass btn-block" href="/verify/${g.id}">${icon('shield')} Verify draw #${g.id}</a>`;
    else if (g.kind === 'keyword') action = `<a class="btn btn-kick btn-block" href="${esc(S.app.channel.url)}" target="_blank" rel="noopener">${icon('kick')} Type <b>${esc(g.keyword)}</b> in the chat</a>`;
    else if (!me) action = `<button class="btn btn-kick btn-block" data-login>${icon('kick')} Sign in to join</button>`;
    else if (g.joined) action = `<button class="btn btn-glass btn-block" disabled>${icon('check')} You are entered</button>`;
    else if (eligible === false) action = `<button class="btn btn-glass btn-block" disabled>${icon('lock')} You already won this month</button>`;
    else if (g.checks && g.checks.checks.some((c) => c.key === 'follow' && c.ok === false)) action = `<a class="btn btn-kick btn-block" href="${esc(S.app.channel.url)}" target="_blank" rel="noopener">${icon('kick')} Follow ${esc(S.app.channel.slug)} on Kick</a><button class="btn btn-glass btn-block" data-join="${g.id}" style="margin-top:8px">I followed, join giveaway</button>`;
    else if (g.checks && g.checks.checks.some((c) => c.ok === false)) action = `<button class="btn btn-glass btn-block" disabled>${icon('lock')} Requirements not met</button>`;
    else action = `<button class="btn btn-primary btn-block" data-join="${g.id}">Join giveaway</button>`;
    const winner = g.winner ? `<div class="winner-line">${avatar(g.winner.username, g.winner.avatar)}<div><small>Winner</small><b>${esc(g.winner.username)}</b></div></div>` : '';
    return `<article class="ga glass hover reveal">
      <div class="art"><img class="art-chip a" src="/img/chip-${CHIPS[g.id % 4]}.svg" alt=""><img class="art-chip b" src="/img/chip-${CHIPS[(g.id + 2) % 4]}.svg" alt=""><span class="tag ${open ? '' : 'closed'}"><i class="dot"></i>${open ? 'Live' : 'Ended'}</span><b class="neon">${esc(g.prize)}</b></div><i class="notch l"></i><i class="notch r"></i>
      <div class="body"><h3>${esc(g.title)}</h3>${g.description ? `<p>${esc(g.description)}</p>` : ''}
        ${open ? reqChips(g) : ''}
        ${open ? `<div class="cd-mini" data-end="${g.endsAt}"></div>` : winner}
        <div class="meta"><span>Entries: <b>${g.entries}</b></span><span>#${g.id}</span></div>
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
        ? `<div class="notice">${icon('lock')}<div><b>You already won this month.</b> You can enter again from next month. Until then, watch the stream and climb the leaderboard.</div></div>`
        : me ? `<div class="notice ok">${icon('check')}<div><b>You can enter draws.</b> You have no wins this month yet.</div></div>` : '';
    }
    if ($('#gaList')) {
      const list = S.tab === 'open' ? d.open : d.past;
      $('#gaList').innerHTML = list.length ? list.map((g) => gaCard(g, d.eligible)).join('')
        : `<div class="empty">${S.tab === 'open' ? 'No active giveaways right now. Check back soon!' : 'No ended giveaways yet.'}</div>`;
      bindGa($('#gaList'));
    }
    const f = $('#featGa');
    if (f) {
      const g = d.open[0];
      f.innerHTML = g
        ? `<div class="feat-prize gold">${esc(g.prize)}</div><p class="feat-title">${esc(g.title)}</p><div class="cd-mini" data-end="${g.endsAt}"></div>`
        : '<div class="empty">No giveaway is open right now.</div>';
      const h = $('#hashDemo'), any = d.open[0] || d.past[0];
      if (h && any) scramble(h, `SHA-256(seed #${any.id}) = ${any.seedHash}`);
    }
    observe(); tick();
  }
  async function join(btn) {
    btn.disabled = true;
    try { await api(`/api/giveaways/${btn.dataset.join}/join`, { method: 'POST', body: '{}' }); { const r = btn.getBoundingClientRect(); confetti(r.left + r.width / 2, r.top, 140); toast('You are in! Good luck!'); } await loadGiveaways(); }
    catch (e) { toast(e.message, 'err'); btn.disabled = false; if (['ALREADY_WON_THIS_MONTH', 'CLOSED', 'NOT_FOLLOWING', 'NOT_ENOUGH_POINTS', 'NOT_ENOUGH_WAGER'].includes(e.code)) loadGiveaways(); }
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
      wl.innerHTML = winners.length ? winners.map((w) => `<div class="win glass hover reveal">${avatar(w.username, w.avatar)}<div><b>${esc(w.username)}</b><small>${esc(w.title)} · ${new Date(w.drawnAt).toLocaleDateString('en-US')}</small></div><span class="amt">${esc(w.prize)}<a href="/verify/${w.id}">Verify</a></span></div>`).join('')
        : '<div class="empty">The first winners will appear soon.</div>';
    }
    if ($('#fcWinner')) $('#fcWinner').textContent = winners[0] ? `${winners[0].username} · ${winners[0].prize}` : 'Soon';
    const t = $('#ticker');
    if (t) {
      if (!winners.length) t.closest('.marquee').hidden = true;
      else {
        const item = (w) => `<span class="chip">${avatar(w.username, w.avatar)}<b>${esc(w.username)}</b> won <em>${esc(w.prize)}</em></span>`;
        const one = winners.map(item).join('');
        t.innerHTML = one + one + (winners.length < 5 ? one + one : '');
        t.style.animationDuration = Math.max(30, winners.length * 7) + 's';
      }
    }
    observe();
  }

  /* ---------- partners ---------- */
  async function loadCasinos() {
    const { casinos, blocked } = await api('/api/casinos');
    const list = $('#casinoList');
    const bn = $('#promoNotice'); if (bn) bn.innerHTML = blocked ? `<div class="notice">${icon('lock')}<div>${blocked === 'optout' ? '<b>Casino promotions are switched off for your account.</b> You can turn them back on in your profile.' : '<b>Casino offers are not shown in your region.</b> Leaderboards and giveaways stay available.'}</div></div>` : (new URLSearchParams(location.search).get('blocked') ? `<div class="notice">${icon('lock')}<div>That offer is not available for you.</div></div>` : '');
    if (list) {
      list.innerHTML = casinos.length ? casinos.map((c) => `<article class="partner glass hover reveal">
        <div class="plogo">${c.logo ? `<img src="${esc(c.logo)}" alt="${esc(c.name)}" loading="lazy" referrerpolicy="no-referrer">` : `<b>${esc(c.name)}</b>`}</div>
        <h3>${esc(c.name)}${c.rating ? ` <span class="rating" title="${c.rating} out of 5">${icon('star')} ${Number(c.rating).toFixed(1)}</span>` : ''}</h3>
        ${c.bonus ? `<div class="bonus">${icon('gift')} ${esc(c.bonus)}</div>` : ''}
        ${c.description ? `<p>${esc(c.description)}</p>` : '<p></p>'}
        ${c.code ? `<button class="code" data-code="${esc(c.code)}" title="Click to copy">Code: <b>${esc(c.code)}</b> <span>${icon('copy')} copy</span></button>` : ''}
        <a class="btn btn-primary btn-block" href="/go/${c.id}" target="_blank" rel="sponsored noopener noreferrer">Claim bonus ${icon('arrow')}</a>
        <a class="link-arrow center" href="/casino/${c.id}">Read the review ${icon('arrow')}</a>
      </article>`).join('') : '<div class="empty">Partners will appear soon.</div>';
      $$('[data-code]').forEach((b) => (b.onclick = async () => {
        try { await navigator.clipboard.writeText(b.dataset.code); toast('Copied code ' + b.dataset.code); } catch { toast('Code: ' + b.dataset.code); }
      }));
    }
    const mc = $('#miniCasinos');
    if (mc) mc.innerHTML = casinos.slice(0, 4).map((c) => `<span class="thumb">${c.logo ? `<img src="${esc(c.logo)}" alt="${esc(c.name)}" loading="lazy">` : esc(c.name)}</span>`).join('') || '<div class="empty">Partner offers will be listed here once they are confirmed.</div>';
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
        ? `<b>${esc(d.username)}</b> can enter giveaways this month (${esc(d.month)}).`
        : `<b>${esc(d.username)}</b> already won this month: <b>${esc(d.win.giveaway)}</b> (${fmtDate(d.win.at)}). Can enter again from ${fmtDate(d.nextEligibleAt)}.`;
    } catch (err) { box.className = 'result show no'; box.textContent = err.message; }
  });
  $('#verForm')?.addEventListener('submit', (e) => { e.preventDefault(); location.href = '/verify/' + Number($('#verId').value); });


  /* ---------- casino effects ---------- */
  const CHIPS = ['gold', 'red', 'violet', 'cyan'];

  /* rolling-digit jackpot counter */
  function odometer(el, value) {
    const str = '$' + Number(value).toLocaleString('en-US');
    el.classList.add('odo'); el.setAttribute('aria-label', str);
    el.innerHTML = [...str].map((ch, i) => /\d/.test(ch)
      ? `<span class="od" aria-hidden="true" style="--i:${i}"><span class="col" data-d="${ch}">${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<span>${n}</span>`).join('')}</span></span>`
      : `<span class="oc" aria-hidden="true">${ch}</span>`).join('');
    requestAnimationFrame(() => requestAnimationFrame(() => $$('.col', el).forEach((c) => c.style.setProperty('--d', c.dataset.d))));
  }

  /* hash "decrypt" effect */
  function scramble(el, text) {
    if (reduceMotion) { el.textContent = text; return; }
    const hexes = '0123456789abcdef'; let frame = 0; const total = 36;
    const run = () => {
      const keep = Math.floor((frame / total) * text.length);
      el.textContent = text.slice(0, keep) + [...text.slice(keep)].map((c) => (/[0-9a-f]/i.test(c) ? hexes[(Math.random() * 16) | 0] : c)).join('');
      if (frame++ < total) setTimeout(run, 32); else el.textContent = text;
    };
    run();
  }

  /* floating gold dust */
  function initParticles() {
    if (reduceMotion) return;
    const c = document.createElement('canvas'); c.id = 'fx'; c.setAttribute('aria-hidden', 'true'); document.body.prepend(c);
    const ctx = c.getContext('2d'); let W = 0, H = 0; const dpr = Math.min(devicePixelRatio || 1, 2);
    const cols = ['255,216,107', '255,216,107', '167,139,250', '34,211,238'];
    const N = innerWidth < 700 ? 26 : 56;
    const mk = (init) => ({ x: Math.random() * W, y: init ? Math.random() * H : H + 10, r: (Math.random() * 1.8 + .5) * dpr, vy: -(Math.random() * .35 + .12) * dpr, vx: (Math.random() - .5) * .15 * dpr, t: Math.random() * 6.28, col: cols[(Math.random() * cols.length) | 0] });
    let P = [];
    const resize = () => { W = c.width = innerWidth * dpr; H = c.height = innerHeight * dpr; if (!P.length) P = Array.from({ length: N }, () => mk(true)); };
    resize(); addEventListener('resize', resize);
    (function loop() {
      if (!document.hidden) {
        ctx.clearRect(0, 0, W, H);
        for (const p of P) {
          p.t += .02; p.x += p.vx + Math.sin(p.t) * .15 * dpr; p.y += p.vy;
          if (p.y < -10) Object.assign(p, mk(false));
          const a = .25 + Math.sin(p.t * 2) * .2;
          const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 5);
          g.addColorStop(0, `rgba(${p.col},${a + .35})`); g.addColorStop(1, `rgba(${p.col},0)`);
          ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 5, 0, 6.283); ctx.fill();
        }
      }
      requestAnimationFrame(loop);
    })();
  }

  /* confetti burst */
  let cf;
  function confetti(x = innerWidth / 2, y = innerHeight * .35, count = 140) {
    if (reduceMotion) return;
    if (!cf) { cf = document.createElement('canvas'); cf.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:300;pointer-events:none'; cf.setAttribute('aria-hidden', 'true'); document.body.append(cf); }
    const ctx = cf.getContext('2d'), dpr = Math.min(devicePixelRatio || 1, 2); cf.width = innerWidth * dpr; cf.height = innerHeight * dpr;
    const colors = ['#fde68a', '#fbbf24', '#f472b6', '#8b5cf6', '#22d3ee', '#ff3b5c', '#ffffff'];
    const P = Array.from({ length: count }, () => { const a = Math.random() * Math.PI * 2, v = Math.random() * 11 + 4; return { x: x * dpr, y: y * dpr, vx: Math.cos(a) * v * dpr, vy: (Math.sin(a) * v - 5) * dpr, w: (Math.random() * 7 + 4) * dpr, h: (Math.random() * 4 + 3) * dpr, r: Math.random() * 6.28, vr: (Math.random() - .5) * .4, c: colors[(Math.random() * colors.length) | 0], life: 1 }; });
    (function frame() {
      ctx.clearRect(0, 0, cf.width, cf.height); let alive = 0;
      for (const p of P) {
        p.vy += .32 * dpr; p.vx *= .992; p.x += p.vx; p.y += p.vy; p.r += p.vr; p.life -= .006;
        if (p.life > 0 && p.y < cf.height + 20) { alive++; ctx.save(); ctx.globalAlpha = Math.min(1, p.life * 2); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore(); }
      }
      if (alive) requestAnimationFrame(frame); else ctx.clearRect(0, 0, cf.width, cf.height);
    })();
  }

  /* hero parallax */
  const stage = $('#stage');
  if (stage && !reduceMotion) {
    addEventListener('pointermove', (e) => {
      stage.style.setProperty('--px', ((e.clientX / innerWidth - .5) * 2).toFixed(3));
      stage.style.setProperty('--py', ((e.clientY / innerHeight - .5) * 2).toFixed(3));
    }, { passive: true });
  }

  /* cursor sheen on cards */
  document.addEventListener('pointermove', (e) => {
    const card = e.target.closest?.('.glass.hover'); if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty('--mx', (e.clientX - r.left) + 'px'); card.style.setProperty('--my', (e.clientY - r.top) + 'px');
  }, { passive: true });

  /* slot reels: spin, settle on 7-7-7, repeat */
  const reels = $('#reels');
  if (reels) {
    const strips = $$('.strip', reels), H = () => reels.querySelector('.sym').offsetHeight;
    const settle = (first) => {
      const h = H();
      strips.forEach((st, i) => { st.style.transition = 'none'; st.style.transform = `translateY(${-4 * h}px)`; void st.offsetHeight; st.style.transition = `transform ${2.2 + i * .7}s cubic-bezier(.12,.8,.2,1)`; st.style.transform = `translateY(${-22 * h}px)`; });
      setTimeout(() => { reels.classList.remove('win'); void reels.offsetWidth; reels.classList.add('win'); if (!first) { const r = reels.getBoundingClientRect(); confetti(r.left + r.width / 2, r.top + r.height / 2, 90); } }, 2.2 * 1000 + 1400 + 400);
    };
    strips.forEach((st) => (st.style.transform = `translateY(${-22 * H()}px)`));
    if ('IntersectionObserver' in window) {
      let timer; new IntersectionObserver(([en]) => { clearInterval(timer); if (en.isIntersecting) { settle(true); timer = setInterval(() => settle(false), 9000); } }, { threshold: .6 }).observe(reels);
    }
  }
  initParticles();

  /* ---------- profile ---------- */
  async function loadProfile() {
    const box = $('#profile'); if (!box) return;
    if (!S.app.me) {
      box.innerHTML = `<div class="glass pad center reveal"><h3 class="panel-title">Sign in to see your profile</h3><p class="panel-sub">Your points, giveaway status and linked casino accounts live here.</p><button class="btn btn-kick btn-lg" id="profLogin">${icon('kick')} Sign in with Kick</button></div>`;
      $('#profLogin').onclick = startLogin; observe(); return;
    }
    const [d, rules] = await Promise.all([api('/api/me'), api('/api/points/rules')]);
    const st = (ok, yes, no, unknown) => (ok == null ? `<span class="status-pill">${unknown}</span>` : ok ? `<span class="status-pill ok">${icon('check')} ${yes}</span>` : `<span class="status-pill bad">${icon('close')} ${no}</span>`);
    const linkRow = (l) => `<div class="link-row"><div><b>${esc(l.casino)}</b><span class="mono">${esc(l.username)}</span></div><div class="link-stat">${l.status === 'approved' ? `<b>${money(l.wagered)}</b><small>${l.rank ? `#${l.rank} this month` : 'no wager yet'}</small>` : '<small>Awaiting approval</small>'}</div>
      <span class="status-pill ${l.status === 'approved' ? 'ok' : ''}">${l.status === 'approved' ? 'Approved' : 'Pending'}</span><button class="btn btn-glass btn-sm" data-unlink="${l.id}">Remove</button></div>`;
    const free = d.casinos.filter((c) => !d.links.some((l) => l.casinoId === c.id));
    box.innerHTML = `
      <div class="profile-grid">
        <div class="glass pad reveal"><div class="prof-head">${avatar(d.user.username, d.user.avatar)}<div><h3 class="panel-title" style="margin:0">${esc(d.user.username)}</h3>
          <div class="chips">${st(d.follower, 'Following ' + esc(d.channel.slug), 'Not following ' + esc(d.channel.slug), 'Follow status not tracked')}${st(d.wonThisMonth ? false : true, 'Can enter draws', 'Won this month', '')}</div></div></div>
          ${d.follower === false ? `<a class="btn btn-kick" href="${esc(d.channel.url)}" target="_blank" rel="noopener" style="margin-top:18px">${icon('kick')} Follow ${esc(d.channel.slug)} on Kick</a>` : ''}
          ${d.wonThisMonth ? `<p class="panel-sub" style="margin-top:16px">You won <b>${esc(d.wonThisMonth.giveaway)}</b> this month. You can enter again from next month.</p>` : ''}</div>
        <div class="glass pad reveal d1"><div class="kv"><span>Points balance</span><b class="gold big" id="profPts">0</b></div>
          <div class="kv small"><span>Rank</span><b>${d.pointsRank ? '#' + d.pointsRank : '–'}</b></div><div class="kv small"><span>Earned all time</span><b>${Number(d.lifetime).toLocaleString('en-US')}</b></div>
          <div class="kv small"><span>Wagered this month (linked)</span><b>${money(d.totalWagered)}</b></div></div>
      </div>
      <div class="split" style="margin-top:24px">
        <div class="glass pad reveal"><h3 class="panel-title">Casino accounts</h3><p class="panel-sub">Link the username you use at each partner casino to see your wager and rank here. Links are checked by an admin${d.autoApprove ? '' : ' before they count'}.</p>
          <div class="links">${d.links.length ? d.links.map(linkRow).join('') : '<div class="empty" style="padding:26px">No accounts linked yet.</div>'}</div>
          ${free.length ? `<form class="input-row" id="linkForm" style="margin-top:18px"><select id="linkCasino" class="select">${free.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select><input type="text" id="linkName" placeholder="Your username at the casino" maxlength="40" required autocomplete="off"><button class="btn btn-primary" type="submit">Link</button></form>` : ''}</div>
        <div class="glass pad reveal d1"><h3 class="panel-title">How to earn points</h3><p class="panel-sub">Points are earned live while you are active on the channel. They are tracked by this site and are separate from Kick's own channel points.</p>
          <div class="rules">${rules.rules.map((r) => `<div><span>${esc(r.label)}</span><b>+${Number(r.value).toLocaleString('en-US')}</b></div>`).join('')}</div>
          <p class="mono" style="margin-top:14px">Chat points: at most one award per ${rules.cooldown}s and ${rules.dailyCap} per 24 h.</p></div>
      </div>`;
    countTo($('#profPts'), d.points, false);
    $$('[data-unlink]', box).forEach((b) => (b.onclick = async () => { if (!confirm('Remove this linked account?')) return; try { await api(`/api/me/links/${b.dataset.unlink}`, { method: 'DELETE' }); loadProfile(); } catch (e) { toast(e.message, 'err'); } }));
    $('#linkForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { const r = await api('/api/me/links', { method: 'POST', body: JSON.stringify({ casinoId: Number($('#linkCasino').value), username: $('#linkName').value.trim() }) }); toast(r.status === 'approved' ? 'Account linked' : 'Account submitted for approval'); loadProfile(); } catch (err) { toast(err.message, 'err'); }
    });
    observe();
  }

  /* ---------- init ---------- */
  const burger = $('#burger'), menu = $('#menu');
  burger?.addEventListener('click', () => { const o = menu.classList.toggle('open'); burger.setAttribute('aria-expanded', o); burger.innerHTML = icon(o ? 'close' : 'menu'); });
  $$('#menu a').forEach((a) => { if (a.dataset.nav === page) { a.classList.add('active'); a.closest('.more')?.classList.add('active'); } });
  const more = $('.more');
  if (more) {
    const mb = $('.more-btn', more);
    mb.addEventListener('click', (e) => { e.stopPropagation(); const o = more.classList.toggle('open'); mb.setAttribute('aria-expanded', o); });
    document.addEventListener('click', (e) => { if (!more.contains(e.target)) { more.classList.remove('open'); mb.setAttribute('aria-expanded', 'false'); } });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') more.classList.remove('open'); });
  }
  const yr = $('#yr'); if (yr) yr.textContent = new Date().getFullYear();
  observe();

  function setHomeLoadError(selector, message) {
    const status = $(selector + ' [role="status"]');
    if (status) status.textContent = message;
  }

  const ready = (async function init() {
    try {
      S.app = await api('/api/state');
      $$('[data-brand]').forEach((n) => (n.textContent = S.app.brand));
      $$('[data-tz]').forEach((n) => (n.textContent = S.app.timezone));
      renderAuth();
      const s = S.app.stats;
      setCount('#sMembers, #hMembers', s.members); setCount('#sDrawn, #hDrawn', s.drawn); setCount('#sEntries', s.entries);
      { const strip = $('#statStrip'); if (strip && !(s.members || s.drawn || s.entries)) strip.hidden = true; }
      const q = new URLSearchParams(location.search).get('login');
      if (q === 'ok') toast('Signed in with Kick'); else if (q === 'error') toast('Kick sign-in failed.', 'err');
      if (q) history.replaceState(null, '', location.pathname);
      fetch('/api/track', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: location.pathname, referrer: document.referrer }), keepalive: true }).catch(() => {});
      const jobs = [];
      if ($('#pool') || $('#lb') || $('#miniLb') || $('#monthCd')) jobs.push(loadLeaderboard().catch(() => setHomeLoadError('#miniLb', 'Leaderboard temporarily unavailable.')));
      if ($('#gaList') || $('#featGa')) jobs.push(loadGiveaways().catch(() => setHomeLoadError('#featGa', 'Giveaways temporarily unavailable.')));
      if ($('#winList') || $('#ticker')) jobs.push(loadWinners());
      if ($('#casinoList') || $('#miniCasinos')) jobs.push(loadCasinos());
      if ($('#profile')) jobs.push(loadProfile());
      await Promise.allSettled(jobs);
    } catch (e) {
      setHomeLoadError('#miniLb', 'Leaderboard temporarily unavailable.');
      setHomeLoadError('#featGa', 'Giveaways temporarily unavailable.');
      toast(e.message, 'err');
    }
  })();

  window.ZV = { esc, api, icon, avatar, toast, confetti, money, startLogin, observe, countTo, S, ready, fmtDate, ago };
  const pg = document.createElement('script'); pg.src = '/pages.js'; document.body.append(pg);
})();
