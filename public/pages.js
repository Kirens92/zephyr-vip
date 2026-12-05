(() => {
  'use strict';
  const Z = window.ZV; if (!Z) return;
  const { esc, api, icon, avatar, toast, money, startLogin, observe, countTo, S, fmtDate } = Z;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const page = document.body.dataset.page;
  const num = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
  const left = (ms) => { const m = Math.max(0, Math.round(ms / 60000)); return m >= 1440 ? `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h` : m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; };
  const empty = (t) => `<div class="empty">${t}</div>`;

  function tabs(root, onShow) {
    const btns = $$('[data-tab]', root);
    const show = (name) => { btns.forEach((b) => b.classList.toggle('on', b.dataset.tab === name)); $$('[data-pane]').forEach((p) => (p.hidden = p.dataset.pane !== name)); onShow?.(name); };
    btns.forEach((b) => (b.onclick = () => show(b.dataset.tab)));
    show(btns[0].dataset.tab);
  }

  /* ---------- live status (header pill + home panel) ---------- */
  let liveData = null;
  async function loadLive() {
    try { liveData = await api('/api/live'); } catch { return; }
    const pill = $('#livePill');
    if (pill) { pill.hidden = !liveData.live || liveData.stale; if (liveData.live) pill.innerHTML = `<i class="dot"></i> LIVE${liveData.viewers ? ` · ${num(liveData.viewers)}` : ''}`; }
    const box = $('#liveBox');
    if (box) {
      box.innerHTML = liveData.live && !liveData.stale
        ? `<div class="live-grid"><div class="player glass"><iframe src="${esc(liveData.embed)}" allowfullscreen loading="lazy" title="Live stream on Kick" referrerpolicy="strict-origin-when-cross-origin"></iframe></div>
            <div class="glass pad live-info"><span class="status-pill ok"><i class="dot"></i> Live now</span><h3>${esc(liveData.title || 'Live stream')}</h3>
            <p class="panel-sub">${liveData.category ? esc(liveData.category) + ' · ' : ''}${num(liveData.viewers)} watching</p>
            <a class="btn btn-kick btn-block" href="${esc(liveData.url)}" target="_blank" rel="noopener">${icon('kick')} Open on Kick</a>
            <a class="btn btn-glass btn-block" href="/giveaways" style="margin-top:10px">${icon('gift')} Active giveaways</a></div></div>`
        : `<div class="glass pad live-off"><span class="status-pill">Offline</span><h3>The stream is offline right now</h3><p class="panel-sub">Follow ${esc(liveData.channel)} on Kick and you will see the stream here the moment it starts.</p><a class="btn btn-kick" href="${esc(liveData.url)}" target="_blank" rel="noopener">${icon('kick')} Follow on Kick</a></div>`;
    }
  }

  /* ---------- age gate + reality check ---------- */
  async function safety() {
    let cfg; try { cfg = await api('/api/site-config'); } catch { return; }
    const dlg = $('#ageDlg');
    const exempt = /^\/(terms|privacy|responsible-gambling)/.test(location.pathname);
    if (dlg && cfg.ageGate && !localStorage.getItem('age_ok') && !exempt) {
      dlg.addEventListener('cancel', (e) => e.preventDefault());
      $('#ageYes').onclick = () => { localStorage.setItem('age_ok', '1'); dlg.close(); };
      $('#ageNo').onclick = () => { location.href = 'https://www.gamblingtherapy.org'; };
      dlg.showModal();
    }
    const links = (cfg.helpLinks || []).map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.label)}</a>`).join('');
    $$('[data-help-links]').forEach((el) => (el.innerHTML = links));
    const rd = $('#realityDlg');
    if (rd && cfg.realityMinutes > 0) {
      let active = 0, total = 0;
      setInterval(() => {
        if (document.hidden || rd.open || (dlg && dlg.open)) return;
        active++; total++;
        if (active >= cfg.realityMinutes * 60) { active = 0; $('#realityMin').textContent = Math.round(total / 60); rd.showModal(); }
      }, 1000);
      $('#realityOk').onclick = () => rd.close();
    }
  }

  /* ---------- prizes (claims) ---------- */
  async function prizesPanel(box, onlyOpen) {
    if (!box || !S.app.me) return;
    let d; try { d = await api('/api/me/prizes'); } catch { return; }
    const list = onlyOpen ? d.prizes.filter((p) => ['pending', 'claimed'].includes(p.status)) : d.prizes;
    if (!list.length) { box.innerHTML = ''; return; }
    const stat = (p) => ({ pending: `<span class="status-pill bad">Claim before ${fmtDate(p.deadline)}</span>`, claimed: '<span class="status-pill ok">Details received, payout pending</span>', paid: `<span class="status-pill ok">${icon('check')} Paid${p.paidNote ? ': ' + esc(p.paidNote) : ''}</span>`, expired: '<span class="status-pill">Claim window closed</span>' }[p.status] || '');
    box.innerHTML = `<div class="glass pad reveal prizes-panel"><h3 class="panel-title">${icon('gift')} Your prizes</h3><p class="panel-sub">Congratulations! Tell us where to send your prize before the deadline.</p>
      ${list.map((p) => `<div class="prize-row"><div class="prize-head"><div><b class="gold">${esc(p.prize)}</b><span class="mono">${esc(p.title)}</span></div>${stat(p)}</div>
        ${['pending', 'claimed'].includes(p.status) ? `<form class="input-row" data-claim="${p.id}"><input type="text" maxlength="500" required placeholder="Where should we send it? e.g. your username at the casino" value="${esc(p.details)}"><button class="btn btn-primary" type="submit">${p.status === 'claimed' ? 'Update' : 'Claim prize'}</button></form>` : ''}</div>`).join('')}</div>`;
    $$('[data-claim]', box).forEach((f) => (f.onsubmit = async (e) => {
      e.preventDefault();
      try { await api(`/api/me/claims/${f.dataset.claim}`, { method: 'POST', body: JSON.stringify({ details: f.querySelector('input').value }) }); toast('Details saved. We will contact you soon.'); prizesPanel(box, onlyOpen); } catch (err) { toast(err.message, 'err'); }
    }));
    observe();
  }

  /* ---------- hunts, predictions, big wins ---------- */
  async function predictions() {
    const box = $('#predBox'); const { predictions: list } = await api('/api/predictions'); const me = S.app.me;
    box.innerHTML = list.length ? list.map((p) => {
      const open = p.status === 'open';
      const winners = p.winners.length ? `<div class="winners-mini"><b>Result: ${esc(p.unit)}${num(p.answer)}</b>${p.winners.map((w) => `<span>${w.rank}. ${esc(w.username)} (${num(w.guess)}) <em>+${num(w.prize)} pts</em></span>`).join('')}</div>` : '';
      return `<article class="glass pad hover reveal pred"><div class="pred-head"><h3>${esc(p.title)}</h3><span class="status-pill ${open ? 'ok' : ''}">${open ? `Closes in ${left(p.closesAt - Date.now())}` : p.status === 'resolved' ? 'Resolved' : 'Closed'}</span></div>
        ${p.description ? `<p class="panel-sub">${esc(p.description)}</p>` : ''}<div class="prize-chips">${p.prizes.map((x, i) => `<span class="req">${icon('trophy')}#${i + 1}: ${num(x)} pts</span>`).join('')}<span class="req">${icon('users')}${p.entries} guesses</span></div>
        ${open ? (me ? `<form class="input-row" data-guess="${p.id}"><input type="number" step="any" min="0" required placeholder="Your guess${p.unit ? ' (' + esc(p.unit) + ')' : ''}" value="${p.myGuess ?? ''}"><button class="btn btn-primary" type="submit">${p.myGuess != null ? 'Update guess' : 'Submit guess'}</button></form>` : `<button class="btn btn-kick btn-block" data-login>${icon('kick')} Sign in to guess</button>`) : (p.myGuess != null ? `<p class="mono">Your guess: ${num(p.myGuess)}</p>` : '')}
        ${winners}</article>`;
    }).join('') : empty('No predictions right now. They appear during bonus hunts.');
    $$('[data-login]', box).forEach((b) => (b.onclick = startLogin));
    $$('[data-guess]', box).forEach((f) => (f.onsubmit = async (e) => {
      e.preventDefault();
      try { await api(`/api/predictions/${f.dataset.guess}/guess`, { method: 'POST', body: JSON.stringify({ guess: Number(f.querySelector('input').value) }) }); toast('Guess saved. Good luck!'); predictions(); } catch (err) { toast(err.message, 'err'); }
    }));
    observe();
  }
  function nowPlaying(h) {
    const cur = h.bonuses.find((b) => b.id === h.current); if (!cur) return '';
    const next = h.bonuses.filter((b) => b.win == null && b.id !== cur.id).slice(0, 6);
    const c = esc(h.currency);
    const meta = [cur.provider && esc(cur.provider), cur.rtp != null && `RTP ${num(cur.rtp)}%`, cur.volatility && esc(cur.volatility), cur.maxWin && `max ${esc(cur.maxWin)}`].filter(Boolean).join(' · ');
    return `<div class="nowplay"><img class="np-cover" src="${esc(cur.cover)}" alt="${esc(cur.game)}"><div class="np-info"><span class="np-tag"><i class="dot"></i> Now playing</span><h4>${esc(cur.game)}</h4>${cur.providerLogo ? `<img class="np-prov" src="${esc(cur.providerLogo)}" alt="${esc(cur.provider)}">` : ''}<p>${meta}</p><div class="np-bet">Bet ${c}${num(cur.bet)} · #${cur.pos} of ${h.stats.count}</div></div>
      ${next.length ? `<div class="np-next"><span>Up next</span><div>${next.map((b) => `<figure title="${esc(b.game)}"><img src="${esc(b.cover)}" alt="${esc(b.game)}" loading="lazy"><figcaption>${esc(b.game)}</figcaption></figure>`).join('')}</div></div>` : ''}</div>`;
  }
  function huntCard(h, full) {
    const s = h.stats, c = esc(h.currency);
    const stat = (v, l, cls = '') => `<div class="hstat ${cls}"><b>${v}</b><span>${l}</span></div>`;
    return `<article class="glass pad reveal hunt"><div class="pred-head"><h3>${esc(h.title)}</h3><span class="status-pill ${h.status === 'active' ? 'ok' : ''}">${h.status === 'active' ? '<i class="dot"></i> In progress' : 'Finished'}</span></div>
      <div class="hunt-stats">${stat(`${s.opened}/${s.count}`, 'bonuses opened')}${stat(c + num(h.startBalance), 'start balance')}${stat(c + num(s.totalBet), 'total bets')}${stat(c + num(s.wins), 'won so far', 'gold')}${stat(s.avgX + 'x', 'average multiplier')}
        ${s.breakEvenX != null ? stat(s.breakEvenX + 'x', 'needed to break even', 'cyan') : stat((s.profit >= 0 ? '+' : '') + c + num(s.profit), 'result', s.profit >= 0 ? 'green' : 'red')}</div>
      ${s.best ? `<p class="mono">Best so far: ${esc(s.best.game)} at ${s.best.x}x (${c}${num(s.best.win)})</p>` : ''}
      <div class="progress"><i style="width:${s.count ? Math.round((s.opened / s.count) * 100) : 0}%"></i></div>
      ${full && h.status === 'active' ? nowPlaying(h) : ''}
      ${full ? `<div class="table"><div class="row head hrow"><span>#</span><span>Game</span><span>Bet</span><span>Win</span><span>Multiplier</span></div>${h.bonuses.map((b) => `<div class="row hrow ${b.win == null ? 'pending' : ''} ${b.id === h.current ? 'current' : ''}"><span class="rk">${b.pos}</span><span class="gcell"><img class="gthumb" src="${esc(b.cover)}" alt="" loading="lazy"><span class="gname"><b>${esc(b.game)}</b>${b.provider ? `<small>${esc(b.provider)}</small>` : ''}</span></span><span>${c}${num(b.bet)}</span><span>${b.win == null ? '–' : c + num(b.win)}</span><span class="${b.x >= 100 ? 'gold' : b.x >= 20 ? 'cyan' : ''}">${b.x == null ? '–' : b.x + 'x'}</span></div>`).join('')}</div>` : `<button class="btn btn-glass btn-sm" data-hunt="${h.id}">View all bonuses</button>`}</article>`;
  }
  async function hunts() {
    const box = $('#huntBox'); const { hunts: list, activeId } = await api('/api/hunts');
    if (!list.length) { box.innerHTML = empty('No bonus hunts yet. The next one will appear here live.'); return; }
    const first = list.find((h) => h.id === activeId) || list[0];
    const full = (await api(`/api/hunts/${first.id}`)).hunt;
    box.innerHTML = huntCard(full, true) + (list.length > 1 ? `<h3 class="panel-title" style="margin-top:34px">Previous hunts</h3><div class="cards" id="oldHunts">${list.filter((h) => h.id !== first.id).map((h) => huntCard(h, false)).join('')}</div>` : '');
    $$('[data-hunt]', box).forEach((b) => (b.onclick = async () => { const d = (await api(`/api/hunts/${b.dataset.hunt}`)).hunt; b.closest('article').outerHTML = huntCard(d, true); observe(); }));
    observe();
  }
  async function bigWins() {
    const box = $('#winBox'); const sort = $('#winSort')?.value || 'top'; const { wins } = await api(`/api/big-wins?sort=${sort}`);
    box.innerHTML = wins.length ? wins.map((w, i) => `<article class="glass hover reveal bigwin ${i === 0 && sort === 'top' ? 'top' : ''}"><div class="mult">${num(w.multiplier)}<small>x</small></div><div><h3>${esc(w.game)}</h3><p class="mono">${money(w.bet)} bet → ${money(w.win)} win</p><p class="panel-sub">${esc(w.date)}${w.casino ? ' · ' + esc(w.casino) : ''}</p>
      ${w.clip_url ? `<a class="link-arrow" href="${esc(w.clip_url)}" target="_blank" rel="noopener noreferrer">Watch the clip ${icon('arrow')}</a>` : ''}</div></article>`).join('') : empty('The big wins board is still empty.');
    observe();
  }

  /* ---------- shop ---------- */
  async function shop() {
    const box = $('#shopBox'); const d = await api('/api/shop'); const me = S.app.me;
    const eng = me ? await api('/api/me/engage').catch(() => null) : null;
    $('#shopPts').innerHTML = me ? `<div class="glass pad shop-balance"><span>Your balance</span><b class="gold" id="shopBal">0</b><small>points</small>${eng ? `<span class="status-pill">${icon('crown')} ${esc(eng.tier.name)}</span>` : ''}<a class="link-arrow" href="/profile">How to earn more ${icon('arrow')}</a></div>`
      : `<div class="glass pad shop-balance"><span>Sign in to see your balance</span><button class="btn btn-kick" id="shopLogin">${icon('kick')} Sign in with Kick</button></div>`;
    if (me) countTo($('#shopBal'), d.points, false); $('#shopLogin')?.addEventListener('click', startLogin);
    box.innerHTML = d.items.length ? d.items.map((i) => {
      const sold = i.left !== null && i.left <= 0, maxed = i.per_user > 0 && i.mine >= i.per_user, poor = me && d.points < i.cost;
      return `<article class="glass hover reveal shop-item"><div class="shop-ic">${icon('gem')}</div><h3>${esc(i.name)}</h3><p class="panel-sub">${esc(i.description)}</p>
        <div class="prize-chips"><span class="req">${icon('coins')}${num(i.cost)} pts</span>${i.left !== null ? `<span class="req">${i.left} left</span>` : ''}${i.per_user ? `<span class="req">max ${i.per_user} each</span>` : ''}</div>
        <button class="btn ${me && !sold && !maxed && !poor ? 'btn-primary' : 'btn-glass'} btn-block" data-buy="${i.id}" ${!me || sold || maxed || poor ? 'disabled' : ''}>${!me ? 'Sign in to buy' : sold ? 'Sold out' : maxed ? 'Limit reached' : poor ? `Need ${num(i.cost - d.points)} more points` : 'Redeem'}</button></article>`;
    }).join('') : empty('The shop is empty for now. New rewards are coming.');
    $$('[data-buy]', box).forEach((b) => (b.onclick = async () => { if (!confirm('Redeem this reward?')) return; try { const r = await api(`/api/shop/${b.dataset.buy}/buy`, { method: 'POST', body: '{}' }); Z.confetti(innerWidth / 2, innerHeight / 3, 90); toast(`Redeemed: ${r.item}. We will contact you.`); shop(); } catch (e) { toast(e.message, 'err'); } }));
    const ob = $('#orderBox');
    if (ob) ob.innerHTML = eng && eng.orders.length ? `<h3 class="panel-title">Your redemptions</h3><div class="rules">${eng.orders.map((o) => `<div><span>${esc(o.name)} <small class="mono">${new Date(o.created_at).toLocaleDateString('en-US')}</small></span><b>${esc(o.status)}</b></div>`).join('')}</div>` : '';
    observe();
  }

  /* ---------- community ---------- */
  const board = (rows, fmt) => (rows && rows.length ? `<div class="comm-list">${rows.map((r, i) => `<div class="comm-row"><span class="rk">${i + 1}</span>${avatar(r.username)}<span class="nm">${esc(r.username)}</span><b>${fmt(r)}</b></div>`).join('')}</div>` : empty('Nothing here yet.'));
  async function community() {
    const d = await api('/api/community');
    $('#cPoints').innerHTML = board(d.points, (r) => `${num(r.balance)} pts <small>${esc(r.tier)}</small>`);
    const render = (period) => { const list = d.kicks ? d.kicks[period] : null; $('#cKicks').innerHTML = list && list.length ? board(list, (r) => `${num(r.amount)} KICKs`) : board(d.kicksLocal, (r) => `${num(r.n)} KICKs`); };
    render('week'); $$('[data-kp]').forEach((b) => (b.onclick = () => { $$('[data-kp]').forEach((x) => x.classList.toggle('on', x === b)); render(b.dataset.kp); }));
    $('#cGifters').innerHTML = board(d.gifters, (r) => `${num(r.n)} gifted`);
    $('#cSubs').innerHTML = board(d.subscribers, (r) => `${num(r.n)} months`);
    observe();
  }

  /* ---------- casino review page ---------- */
  async function casino() {
    const id = location.pathname.split('/').pop(); const box = $('#casinoBox');
    let d; try { d = await api(`/api/casinos/${id}`); } catch (e) { box.innerHTML = empty(esc(e.message)); return; }
    if (d.blocked) { box.innerHTML = `<div class="notice">${icon('lock')}<div>${d.blocked === 'optout' ? 'Casino promotions are switched off for your account.' : 'This offer is not available in your region.'}</div></div>`; return; }
    const c = d.casino; document.title = `${c.name} review | ${S.app.brand}`;
    const stars = Math.round(c.rating || 0);
    const facts = [['License', c.license], ['Minimum deposit', c.min_deposit], ['Bonus wagering', c.wagering], ['Payout speed', c.payout_speed], ['Verification (KYC)', c.kyc]].filter((f) => f[1]);
    box.innerHTML = `<div class="glass pad review-head reveal"><div class="plogo">${c.logo ? `<img src="${esc(c.logo)}" alt="${esc(c.name)}">` : `<b>${esc(c.name)}</b>`}</div>
      <div><h2 class="h2" style="margin:0">${esc(c.name)}</h2>${c.rating ? `<div class="stars" aria-label="${c.rating} out of 5">${Array.from({ length: 5 }, (_, i) => `<span class="${i < stars ? 'on' : ''}">${icon('star')}</span>`).join('')}<b>${Number(c.rating).toFixed(1)}</b></div>` : ''}
      ${c.bonus ? `<div class="bonus">${icon('gift')} ${esc(c.bonus)}</div>` : ''}${c.description ? `<p class="panel-sub" style="margin-top:12px">${esc(c.description)}</p>` : ''}</div>
      <div class="review-cta">${c.code ? `<button class="code" data-code="${esc(c.code)}">Code: <b>${esc(c.code)}</b> <span>${icon('copy')} copy</span></button>` : ''}<a class="btn btn-primary btn-lg" href="/go/${c.id}" target="_blank" rel="sponsored noopener noreferrer">Claim bonus ${icon('arrow')}</a></div></div>
      <div class="split" style="margin-top:24px"><div class="glass pad reveal"><h3 class="panel-title">At a glance</h3>${facts.length ? `<div class="rules">${facts.map(([k, v]) => `<div><span>${k}</span><b>${esc(v)}</b></div>`).join('')}</div>` : '<p class="panel-sub">Details will be added soon.</p>'}</div>
      <div class="glass pad reveal d1"><div class="pc-grid"><div><h4 class="pc ok">${icon('check')} Pros</h4><ul>${c.pros.map((x) => `<li>${esc(x)}</li>`).join('') || '<li>–</li>'}</ul></div><div><h4 class="pc bad">${icon('close')} Cons</h4><ul>${c.cons.map((x) => `<li>${esc(x)}</li>`).join('') || '<li>–</li>'}</ul></div></div></div></div>
      ${c.details ? `<div class="glass pad prose reveal" style="margin-top:24px">${c.details.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('')}</div>` : ''}
      <p class="disclaimer">Affiliate link: we may earn a commission. 18+ only. Gambling involves risk, play responsibly. Terms of the bonus are set by the operator.</p>`;
    $$('[data-code]', box).forEach((b) => (b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.code); toast('Copied code ' + b.dataset.code); } catch { toast('Code: ' + b.dataset.code); } }));
    observe();
  }

  /* ---------- responsible gambling page ---------- */
  async function responsible() {
    const box = $('#optBox'); if (!box) return;
    if (!S.app.me) { box.innerHTML = `<p class="panel-sub">Sign in to switch casino promotions off for your account.</p><button class="btn btn-kick" id="optLogin">${icon('kick')} Sign in with Kick</button>`; $('#optLogin').onclick = startLogin; return; }
    const e = await api('/api/me/engage');
    box.innerHTML = `<label class="switch"><input type="checkbox" id="optSwitch" ${e.promoOptOut ? 'checked' : ''}><span class="knob"></span><span>Hide all casino offers, bonus codes and referral links for my account</span></label>`;
    $('#optSwitch').onchange = async (ev) => { try { await api('/api/me/promo-optout', { method: 'POST', body: JSON.stringify({ optout: ev.target.checked }) }); toast(ev.target.checked ? 'Casino promotions are now hidden for you.' : 'Casino promotions are visible again.'); } catch (err) { toast(err.message, 'err'); ev.target.checked = !ev.target.checked; } };
  }

  /* ---------- profile extras: tier, badges, referral, prizes, orders ---------- */
  async function profileExtras() {
    const box = $('#profileExtra'); if (!box || !S.app.me) return;
    const [e] = await Promise.all([api('/api/me/engage')]);
    const t = e.tier;
    box.innerHTML = `<div id="prizeBox"></div>
      <div class="split" style="margin-top:24px">
        <div class="glass pad reveal"><h3 class="panel-title">${icon('crown')} VIP tier: ${esc(t.name)}</h3><p class="panel-sub">${t.next ? `${num(t.next.min - t.lifetime)} more points to reach <b>${esc(t.next.name)}</b>.` : 'You reached the top tier.'} Higher tiers get more tickets in weighted giveaways.</p>
          <div class="progress big"><i style="width:${t.progress}%"></i></div><div class="tier-list">${e.tiers.map((x) => `<span class="req ${x.name === t.name ? 'ok' : ''}">${esc(x.name)} · ${num(x.min)}+ · x${x.weight}</span>`).join('')}</div></div>
        <div class="glass pad reveal d1"><h3 class="panel-title">${icon('users')} Invite friends</h3><p class="panel-sub">Earn <b>${num(e.referral.reward)} points</b> when a friend you invited enters their first giveaway (up to ${e.referral.cap} friends).</p>
          <div class="input-row"><input type="text" readonly id="refLink" value="${esc(e.referral.link)}"><button class="btn btn-primary" id="refCopy" type="button">${icon('copy')} Copy</button></div>
          <p class="mono" style="margin-top:12px">${e.referral.total} signed up · ${e.referral.rewarded} rewarded</p></div></div>
      <div class="glass pad reveal" style="margin-top:24px"><h3 class="panel-title">Badges</h3><div class="badges">${e.badges.map((b) => `<div class="badge-card ${b.ok ? 'on' : ''}" title="${esc(b.hint)}"><span>${icon(b.ok ? 'check' : 'lock')}</span><b>${esc(b.label)}</b><small>${esc(b.hint)}</small></div>`).join('')}</div></div>
      ${e.orders.length ? `<div class="glass pad reveal" style="margin-top:24px"><h3 class="panel-title">Shop redemptions</h3><div class="rules">${e.orders.map((o) => `<div><span>${esc(o.name)}</span><b>${esc(o.status)}</b></div>`).join('')}</div></div>` : ''}
      <div class="glass pad reveal" style="margin-top:24px"><h3 class="panel-title">Privacy and safer play</h3><label class="switch"><input type="checkbox" id="optSwitch2" ${e.promoOptOut ? 'checked' : ''}><span class="knob"></span><span>Hide all casino offers and referral links for my account</span></label><p class="panel-sub" style="margin-top:12px"><a href="/responsible-gambling" class="link-arrow">Responsible gambling tools ${icon('arrow')}</a></p></div>`;
    $('#refCopy').onclick = async () => { try { await navigator.clipboard.writeText(e.referral.link); toast('Invite link copied'); } catch { $('#refLink').select(); } };
    $('#optSwitch2').onchange = async (ev) => { try { await api('/api/me/promo-optout', { method: 'POST', body: JSON.stringify({ optout: ev.target.checked }) }); toast('Saved'); } catch (err) { toast(err.message, 'err'); } };
    prizesPanel($('#prizeBox'), false); observe();
  }

  /* ---------- boot ---------- */
  Z.ready.then(async () => {
    const run = (fn) => fn().catch((e) => console.error(e));
    run(loadLive); setInterval(loadLive, 60000); run(safety);
    if (page === 'hunts') { tabs($('#huntTabs'), (n) => { if (n === 'pred') run(predictions); if (n === 'hunt') run(hunts); if (n === 'wins') run(bigWins); }); $('#winSort')?.addEventListener('change', () => run(bigWins)); }
    if (page === 'shop') run(shop);
    if (page === 'community') run(community);
    if (page === 'casino') run(casino);
    if (page === 'responsible') run(responsible);
    if (page === 'profile') run(profileExtras);
    if (page === 'giveaways') prizesPanel($('#claimBox'), true);
  });
})();
