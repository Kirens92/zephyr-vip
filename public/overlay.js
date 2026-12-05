(() => {
  'use strict';
  const q = new URLSearchParams(location.search); const kind = q.get('o') || 'leaderboard'; const count = Math.min(10, Math.max(1, Number(q.get('count')) || 5));
  const root = document.getElementById('ov');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }); const money = (n) => '$' + num(Math.round(n));
  const get = (u) => fetch(u).then((r) => r.json());
  const p2 = (n) => String(n).padStart(2, '0');
  let end = 0, timer;
  const clock = () => { const el = document.getElementById('cd'); if (!el || !end) return; const s = Math.max(0, Math.floor((end - Date.now()) / 1000)); el.innerHTML = [[Math.floor(s / 86400), 'days'], [Math.floor(s % 86400 / 3600), 'hrs'], [Math.floor(s % 3600 / 60), 'min'], [s % 60, 'sec']].map(([v, l]) => `<div><b>${p2(v)}</b><span>${l}</span></div>`).join(''); };
  const views = {
    async leaderboard() { const d = await get('/api/leaderboard'); return `<div class="card"><div class="t"><i></i>${esc(d.period.label)} leaderboard</div>${d.entries.slice(0, count).map((e) => `<div class="row"><span class="r">${e.rank}</span><span class="n">${esc(e.username)}</span><span class="v">${e.prize ? esc(e.prize) : money(e.wagered)}</span></div>`).join('') || '<div class="sub">No data yet</div>'}</div>`; },
    async giveaway() { const d = await get('/api/giveaways'); const g = d.open[0]; if (!g) return `<div class="card"><div class="t">Giveaway</div><div class="sub">No active giveaway</div></div>`; end = g.endsAt + (d.now - Date.now()) * 0 ; end = g.endsAt; return `<div class="card"><div class="t"><i></i>Giveaway</div><div class="big">${esc(g.prize)}</div><div class="sub">${esc(g.title)}${g.kind === 'keyword' ? ` · type <b>${esc(g.keyword)}</b> in chat` : ''}</div><div class="cd" id="cd"></div></div>`; },
    async winner() { const d = await get('/api/winners'); const w = d.winners[0]; return w ? `<div class="card"><div class="t">Latest winner</div><div class="big">${esc(w.username)}</div><div class="sub">won ${esc(w.prize)} · ${esc(w.title)}</div></div>` : `<div class="card"><div class="t">Latest winner</div><div class="sub">Soon</div></div>`; },
    async hunt() {
      const h = (await get('/api/hunts/active')).hunt; if (!h) return `<div class="card"><div class="t">Bonus hunt</div><div class="sub">No hunt right now</div></div>`;
      const s = h.stats, c = h.currency, cur = h.bonuses.find((b) => b.id === h.current), next = h.bonuses.filter((b) => b.win == null && b.id !== h.current).slice(0, 4);
      return `<div class="card"><div class="t"><i></i>${esc(h.title)}</div>
        ${cur ? `<div class="np"><img class="cv" src="${esc(cur.cover)}" alt=""><div><span class="tag">Now playing</span><div class="gm">${esc(cur.game)}</div><div class="sub">${esc(cur.provider)}${cur.provider ? ' · ' : ''}bet ${c}${num(cur.bet)} · #${cur.pos}/${s.count}</div>${cur.providerLogo ? `<img class="pv" src="${esc(cur.providerLogo)}" alt="">` : ''}</div></div>` : ''}
        <div class="stats"><div><b>${s.opened}/${s.count}</b><span>opened</span></div><div><b>${c}${num(s.wins)}</b><span>won</span></div><div><b>${s.breakEvenX != null ? s.breakEvenX + 'x' : s.avgX + 'x'}</b><span>${s.breakEvenX != null ? 'to break even' : 'average'}</span></div></div><div class="bar"><i style="width:${s.count ? Math.round(s.opened / s.count * 100) : 0}%"></i></div>
        ${next.length ? `<div class="nx">${next.map((b) => `<img src="${esc(b.cover)}" alt="" title="${esc(b.game)}">`).join('')}</div>` : ''}
        ${h.bonuses.filter((b) => b.win != null).slice(-3).reverse().map((b) => `<div class="row"><img class="th" src="${esc(b.cover)}" alt=""><span class="n">${esc(b.game)}</span><span class="v">${b.x}x</span></div>`).join('')}</div>`;
    },
    async slot() {
      const h = (await get('/api/hunts/active')).hunt; const cur = h && h.bonuses.find((b) => b.id === h.current);
      if (!cur) return `<div class="card"><div class="t">Now playing</div><div class="sub">Waiting for the next bonus</div></div>`;
      return `<div class="card slotcard"><img class="cv big" src="${esc(cur.cover)}" alt=""><div><span class="tag">Now playing</span><div class="gm">${esc(cur.game)}</div>${cur.providerLogo ? `<img class="pv" src="${esc(cur.providerLogo)}" alt="">` : `<div class="sub">${esc(cur.provider)}</div>`}<div class="sub">bet ${h.currency}${num(cur.bet)}${cur.rtp != null ? ` · RTP ${num(cur.rtp)}%` : ''}</div></div></div>`;
    },
    async live() { const l = await get('/api/live'); return `<div class="card"><div class="t">${l.live ? '<i></i>Live' : 'Offline'}</div><div class="big" style="font-size:30px">${esc(l.title || l.channel)}</div>${l.live ? `<div class="sub">${num(l.viewers)} watching${l.category ? ' · ' + esc(l.category) : ''}</div>` : ''}</div>`; },
    async points() { const d = await get('/api/community'); return `<div class="card"><div class="t">Top points</div>${d.points.slice(0, count).map((e) => `<div class="row"><span class="r">${e.rank}</span><span class="n">${esc(e.username)}</span><span class="v">${num(e.balance)}</span></div>`).join('') || '<div class="sub">No data yet</div>'}</div>`; },
  };
  async function tick() { try { root.innerHTML = await (views[kind] || views.leaderboard)(); clock(); } catch { /* keep last frame */ } }
  tick(); setInterval(tick, 15000); setInterval(clock, 1000);
})();
