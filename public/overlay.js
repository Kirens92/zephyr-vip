(() => {
  'use strict';
  const q = new URLSearchParams(location.search);
  const preview = q.get('preview') === '1';
  const managed = q.get('layout') === 'pro' && !preview;
  const key = new URLSearchParams(location.hash.slice(1)).get('key');
  let kind = q.get('o') || 'leaderboard';
  let count = Math.min(10, Math.max(1, Number(q.get('count')) || 5));
  let refresh = 15, sample = false;
  const root = document.getElementById('ov');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }); const money = (n) => '$' + num(Math.round(n));
  const demo = {
    '/api/leaderboard': () => ({ period: { label: 'Monthly' }, entries: ['VioletAce', 'NightOwl', 'GoldNova', 'ArcadeFox', 'StarTrail'].map((username, index) => ({ rank: index + 1, username, prize: '$' + (500 - index * 75) })) }),
    '/api/giveaways': () => ({ open: [{ title: 'Weekend community giveaway', prize: 'Supporter pack', endsAt: Date.now() + 2 * 3600000 }] }),
    '/api/winners': () => ({ winners: [{ username: 'VioletAce', prize: 'Supporter pack', title: 'Friday live' }] }),
    '/api/live': () => ({ live: true, title: 'Community after dark', viewers: 128, category: 'Just Chatting' }),
    '/api/community': () => ({ points: ['VioletAce', 'NightOwl', 'StarTrail'].map((username, index) => ({ rank: index + 1, username, balance: 2900 - index * 400 })) }),
    '/api/hunts/active': () => ({ hunt: {
      title: 'Violet Vault', currency: '€', current: 2,
      stats: { opened: 1, count: 3, wins: 75, avgX: 7.5, breakEvenX: null },
      bonuses: [
        { id: 1, pos: 1, game: 'Golden Orbit', win: 75, x: 7.5, cover: '/api/slot-art.svg?n=Golden%20Orbit&c=d6ad55' },
        { id: 2, pos: 2, game: 'Amethyst Reels', win: null, bet: 10, provider: 'Example studio', cover: '/api/slot-art.svg?n=Amethyst%20Reels&c=9953da' },
        { id: 3, pos: 3, game: 'Nightfall', win: null, bet: 10, cover: '/api/slot-art.svg?n=Nightfall&c=7652b8' },
      ],
    } }),
  };
  async function get(url, options = {}) {
    if (sample && demo[url]) return demo[url]();
    const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(8000), ...options });
    if (!response.ok) throw Object.assign(new Error('Overlay data unavailable'), { status: response.status });
    return response.json();
  }
  const p2 = (n) => String(n).padStart(2, '0');
  let end = 0, timer, version = 0;
  const clock = () => { const el = document.getElementById('cd'); if (!el || !end) return; const s = Math.max(0, Math.floor((end - Date.now()) / 1000)); el.innerHTML = [[Math.floor(s / 86400), 'days'], [Math.floor(s % 86400 / 3600), 'hrs'], [Math.floor(s % 3600 / 60), 'min'], [s % 60, 'sec']].map(([v, l]) => `<div><b>${p2(v)}</b><span>${l}</span></div>`).join(''); };
  const views = {
    async leaderboard() { const d = await get('/api/leaderboard'); return `<div class="card"><div class="t"><i></i>${esc(d.period.label)} leaderboard</div>${d.entries.slice(0, count).map((e) => `<div class="row"><span class="r">${e.rank}</span><span class="n">${esc(e.username)}</span><span class="v">${e.prize ? esc(e.prize) : money(e.wagered)}</span></div>`).join('') || '<div class="sub">No data yet</div>'}</div>`; },
    async giveaway() { const d = await get('/api/giveaways'); const g = d.open[0]; if (!g) return `<div class="card"><div class="t">Giveaway</div><div class="sub">No active giveaway</div></div>`; return `<div class="card"><div class="t"><i></i>Giveaway</div><div class="big">${esc(g.prize)}</div><div class="sub">${esc(g.title)}${g.kind === 'keyword' ? ` · type <b>${esc(g.keyword)}</b> in chat` : ''}</div><div class="cd" id="cd" data-ends-at="${g.endsAt + (Number.isFinite(d.now) ? Date.now() - d.now : 0)}"></div></div>`; },
    async winner() { const d = await get('/api/winners'); const w = d.winners[0]; return w ? `<div class="card"><div class="t">Latest winner</div><div class="big">${esc(w.username)}</div><div class="sub">won ${esc(w.prize)} · ${esc(w.title)}</div></div>` : `<div class="card"><div class="t">Latest winner</div><div class="sub">Soon</div></div>`; },
    async hunt() {
      const h = (await get('/api/hunts/active')).hunt; if (!h) return `<div class="card"><div class="t">Bonus hunt</div><div class="sub">No hunt right now</div></div>`;
      const s = h.stats, c = esc(h.currency), cur = h.bonuses.find((b) => b.id === h.current), next = h.bonuses.filter((b) => b.win == null && b.id !== h.current).slice(0, 4);
      return `<div class="card"><div class="t"><i></i>${esc(h.title)}</div>
        ${cur ? `<div class="np"><img class="cv" src="${esc(cur.cover)}" alt=""><div><span class="tag">Now playing</span><div class="gm">${esc(cur.game)}</div><div class="sub">${esc(cur.provider)}${cur.provider ? ' · ' : ''}bet ${c}${num(cur.bet)} · #${cur.pos}/${s.count}</div>${cur.providerLogo ? `<img class="pv" src="${esc(cur.providerLogo)}" alt="">` : ''}</div></div>` : ''}
        <div class="stats"><div><b>${s.opened}/${s.count}</b><span>opened</span></div><div><b>${c}${num(s.wins)}</b><span>won</span></div><div><b>${s.breakEvenX != null ? s.breakEvenX + 'x' : s.avgX + 'x'}</b><span>${s.breakEvenX != null ? 'to break even' : 'average'}</span></div></div><div class="bar"><i style="width:${s.count ? Math.round(s.opened / s.count * 100) : 0}%"></i></div>
        ${next.length ? `<div class="nx">${next.map((b) => `<img src="${esc(b.cover)}" alt="" title="${esc(b.game)}">`).join('')}</div>` : ''}
        ${h.bonuses.filter((b) => b.win != null).slice(-3).reverse().map((b) => `<div class="row"><img class="th" src="${esc(b.cover)}" alt=""><span class="n">${esc(b.game)}</span><span class="v">${b.x}x</span></div>`).join('')}</div>`;
    },
    async slot() {
      const h = (await get('/api/hunts/active')).hunt; const cur = h && h.bonuses.find((b) => b.id === h.current);
      if (!cur) return `<div class="card"><div class="t">Now playing</div><div class="sub">Waiting for the next bonus</div></div>`;
      return `<div class="card slotcard"><img class="cv big" src="${esc(cur.cover)}" alt=""><div><span class="tag">Now playing</span><div class="gm">${esc(cur.game)}</div>${cur.providerLogo ? `<img class="pv" src="${esc(cur.providerLogo)}" alt="">` : `<div class="sub">${esc(cur.provider)}</div>`}<div class="sub">bet ${esc(h.currency)}${num(cur.bet)}${cur.rtp != null ? ` · RTP ${num(cur.rtp)}%` : ''}</div></div></div>`;
    },
    async live() { const l = await get('/api/live'); return `<div class="card"><div class="t">${l.stale ? 'Status unavailable' : l.live ? '<i></i>Live' : 'Offline'}</div><div class="big ov-live-title">${esc(l.title || l.channel)}</div>${l.live && !l.stale ? `<div class="sub">${num(l.viewers)} watching${l.category ? ' · ' + esc(l.category) : ''}</div>` : ''}</div>`; },
    async points() { const d = await get('/api/community'); return `<div class="card"><div class="t">Top points</div>${d.points.slice(0, count).map((e) => `<div class="row"><span class="r">${e.rank}</span><span class="n">${esc(e.username)}</span><span class="v">${num(e.balance)}</span></div>`).join('') || '<div class="sub">No data yet</div>'}</div>`; },
  };
  function apply(settings) {
    document.body.dataset.layout = 'pro';
    for (const name of ['theme', 'background', 'size', 'motion', 'showHeading', 'showArtwork']) {
      document.body.dataset[name] = settings[name];
    }
    count = settings.count;
    refresh = settings.refresh;
  }

  async function tick() {
    const request = ++version;
    clearTimeout(timer);
    try {
      if (managed) {
        const { settings } = await get('/api/overlay/config/' + kind, { headers: { Authorization: 'Bearer ' + key } });
        apply(settings);
      }
      const html = await (Object.hasOwn(views, kind) ? views[kind] : views.leaderboard)();
      if (request !== version) return;
      if (root.dataset.rendered !== html) {
        root.innerHTML = html;
        root.dataset.rendered = html;
      }
      end = Number(document.getElementById('cd')?.dataset.endsAt) || 0;
      clock();
    } catch (error) {
      if (request !== version) return;
      if (managed && error.status === 401) {
        root.replaceChildren();
        delete root.dataset.rendered;
      } else if (preview && !root.childElementCount) {
        root.textContent = 'Overlay data is temporarily unavailable.';
      }
    } finally {
      if (request === version) timer = setTimeout(tick, refresh * 1000);
    }
  }
  if (preview && window.parent !== window) {
    window.addEventListener('message', (event) => {
      if (event.source !== parent || event.origin !== location.origin || event.data?.type !== 'streamer:preview') return;
      if (!Object.hasOwn(views, event.data.kind) || !event.data.settings) return;
      kind = event.data.kind;
      sample = event.data.sample === true;
      apply(event.data.settings);
      tick();
    });
    parent.postMessage({ type: 'streamer:preview-ready' }, location.origin);
  } else if (!preview && (!managed || (/^[\w-]{43}$/.test(key || '') && Object.hasOwn(views, kind)))) tick();
  setInterval(clock, 1000);
})();
