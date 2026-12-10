(() => {
  'use strict';
  const { api, esc, ready, S, fmtDate, icon } = window.ZV;
  const $ = (selector) => document.querySelector(selector);
  const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
  const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
  const cash = (value, currency) => {
    const unit = /^[A-Z]{3}$/.test(currency) ? currency + ' ' : currency;
    return (value < 0 ? '−' : '') + unit + number.format(Math.abs(value));
  };
  const value = (amount, currency) => esc(cash(amount, currency));
  const date = (timestamp) => `<time datetime="${new Date(timestamp).toISOString()}">${esc(fmtDate(timestamp))}</time>`;
  const source = (hunt) => hunt.source === 'demo' ? 'Demo data' : 'Manually recorded';
  const multiplier = (x) => x == null ? '—' : number.format(x) + '×';
  const status = (hunt) => hunt.status === 'active' ? 'In progress' : 'Finished';
  const metric = (label, amount, hint = '') =>
    `<div class="hunt-metric"><dt>${label}</dt><dd>${amount}${hint ? `<small>${hint}</small>` : ''}</dd></div>`;

  function sessionCard(hunt) {
    const { stats, currency } = hunt;
    return `<article class="hunt-session">
      <header class="hunt-session-top"><span class="hunt-tag" data-status="${esc(hunt.status)}">${status(hunt)}</span><span>${source(hunt)}</span></header>
      <h3><a href="/hunts/${hunt.id}">${esc(hunt.title)}</a></h3>
      <p class="hunt-meta">${date(hunt.endedAt || hunt.createdAt)}</p>
      <dl class="hunt-session-data">
        ${metric('Bonuses opened', `${stats.opened} / ${stats.count}`)}
        ${metric('Recorded wins', value(stats.wins, currency))}
        ${metric('Top multiplier', multiplier(stats.best?.x))}
      </dl>
      <a class="link-arrow" href="/hunts/${hunt.id}" aria-label="View session ${esc(hunt.title)}">View session ${icon('arrow')}</a>
    </article>`;
  }

  function archive() {
    const form = $('#huntFilters'), list = $('#huntSessions'), overview = $('#huntOverview');
    const message = $('#huntListStatus'), more = $('#huntMore');
    const archived = location.pathname.replace(/\/$/, '') === '/hunts/archive';
    const initial = new URLSearchParams(location.search);
    const initialStatus = initial.get('status');
    form.elements.status.value = ['all', 'active', 'finished'].includes(initialStatus) ? initialStatus : archived ? 'finished' : 'all';
    form.elements.q.value = (initial.get('q') || '').slice(0, 100);
    if (archived) {
      $('#huntListTitle').textContent = 'Session archive';
      $('#huntArchiveLink').textContent = 'Back to all sessions';
      $('#huntArchiveLink').href = '/hunts';
    }

    let before = null, selected = null, version = 0;
    async function load(append = false) {
      const requestId = ++version;
      if (!append) {
        selected = new URLSearchParams({ status: form.elements.status.value });
        const q = form.elements.q.value.trim();
        if (q) selected.set('q', q);
        if (initial.get('demo') === '1' || S.app?.devLogin) selected.set('demo', '1');
      }
      const params = new URLSearchParams(selected);
      if (append && before) params.set('before', before);
      more.disabled = true;
      list.setAttribute('aria-busy', 'true');
      message.hidden = false;
      message.textContent = 'Loading sessions…';
      try {
        const data = await api('/api/hunts/archive?' + params);
        if (requestId !== version) return;
        const html = data.hunts.map(sessionCard).join('');
        if (append) list.insertAdjacentHTML('beforeend', html);
        else list.innerHTML = html;
        before = data.nextBefore;
        more.hidden = before === null;
        message.hidden = list.childElementCount > 0;
        message.textContent = selected.has('q') ? 'No sessions match your search.' : 'No sessions match this view yet.';
        const totals = data.summary;
        overview.hidden = totals.sessions === 0;
        overview.innerHTML = `<dl class="hunt-metrics">
          ${metric('Sessions found', number.format(totals.sessions))}
          ${metric('Finished', number.format(totals.finished))}
          ${metric('Bonuses opened', number.format(totals.opened))}
          ${metric('Top multiplier', multiplier(totals.bestMultiplier))}
        </dl>`;
      } catch {
        if (requestId !== version) return;
        if (!append) { list.replaceChildren(); overview.hidden = true; more.hidden = true; }
        message.textContent = 'The session history is temporarily unavailable.';
      } finally {
        if (requestId === version) {
          more.disabled = false;
          list.setAttribute('aria-busy', 'false');
        }
      }
    }
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const share = new URLSearchParams({ status: form.elements.status.value });
      if (form.elements.q.value.trim()) share.set('q', form.elements.q.value.trim());
      if (initial.get('demo') === '1') share.set('demo', '1');
      history.replaceState(null, '', location.pathname + '?' + share);
      load();
    });
    more.addEventListener('click', () => load(true));
    ready.then(() => load());
  }

  function orderedResults(bonuses) {
    const opened = bonuses.filter((bonus) => bonus.win !== null);
    const timed = opened.every((bonus) => Number.isFinite(bonus.opened_at));
    if (timed) opened.sort((a, b) => a.opened_at - b.opened_at || a.pos - b.pos || a.id - b.id);
    let total = 0;
    return {
      order: timed ? 'Opening order' : 'Stored slot order',
      rows: opened.map((bonus) => {
        total += bonus.win;
        return { ...bonus, runningTotal: Math.round(total * 100) / 100 };
      }),
    };
  }

  function charts(hunt, result) {
    if (!result.rows.length) return '<p class="hunt-message">Charts appear after the first result is recorded.</p>';
    const top = result.rows.filter((row) => row.x !== null && row.x >= 0).sort((a, b) => b.x - a.x).slice(0, 5);
    const maximum = top[0]?.x || 1;
    return `<div class="hunt-charts">
      <figure class="hunt-plot">
        <figcaption><h2>Cumulative bonus wins</h2><p>${result.order}. Amounts in ${esc(hunt.currency)}. The dashed guide marks the starting balance.</p></figcaption>
        <canvas id="huntWinChart" role="img" aria-label="Cumulative recorded bonus wins against the starting balance. Values are listed below."></canvas>
        <details class="hunt-chart-data"><summary>Chart data</summary><ol>${result.rows.map((row) => `<li>${esc(row.game)} <strong>${value(row.runningTotal, hunt.currency)}</strong></li>`).join('')}</ol></details>
      </figure>
      <figure class="hunt-plot">
        <figcaption><h2>Highest multipliers</h2><p>Recorded win divided by the slot’s bet.</p></figcaption>
        ${top.length ? `<ol class="hunt-bars">${top.map((row) => `<li><div><span>${esc(row.game)}</span><strong>${multiplier(row.x)}</strong></div><i style="--fill:${row.x / maximum * 100}%"></i></li>`).join('')}</ol>`
          : '<p class="hunt-message">A multiplier needs a positive bet amount.</p>'}
      </figure>
    </div>`;
  }

  function drawChart(canvas, result, baseline) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const values = [0, ...result.rows.map((row) => row.runningTotal)];
    let low = Math.min(0, baseline), high = Math.max(0, baseline);
    for (const point of values) { low = Math.min(low, point); high = Math.max(high, point); }
    const rawStep = Math.max(.01, (high - low || 1) / 4);
    const magnitude = 10 ** Math.floor(Math.log10(rawStep));
    const step = ([1, 2, 5, 10].find((factor) => factor * magnitude >= rawStep) || 10) * magnitude;
    const firstTick = Math.floor(low / step);
    const lastTick = Math.max(firstTick + 1, Math.ceil(high / step));
    const render = () => {
      const { width, height } = canvas.getBoundingClientRect();
      if (!width || !height) return;
      const scale = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = width * scale;
      canvas.height = height * scale;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      const left = 55, right = width - 14, top = 14, bottom = height - 33;
      const x = (index) => left + index / (values.length - 1) * (right - left);
      const y = (amount) => bottom - (amount / step - firstTick) / (lastTick - firstTick) * (bottom - top);
      ctx.font = '12px system-ui';
      ctx.fillStyle = '#d5c7e4';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let tick = firstTick; tick <= lastTick; tick++) {
        const amount = tick * step;
        ctx.strokeStyle = '#39294b';
        ctx.beginPath();
        ctx.moveTo(left, y(amount));
        ctx.lineTo(right, y(amount));
        ctx.stroke();
        ctx.fillText(compact.format(amount), left - 7, y(amount), left - 9);
      }
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = '#bfa5e2';
      ctx.beginPath();
      ctx.moveTo(left, y(baseline));
      ctx.lineTo(right, y(baseline));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = '#f3cb7c';
      ctx.lineWidth = 2.5;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      values.forEach((amount, index) => {
        if (index === 0) ctx.moveTo(x(index), y(amount));
        else ctx.lineTo(x(index), y(amount));
      });
      ctx.stroke();
      ctx.fillStyle = '#f3cb7c';
      ctx.beginPath();
      ctx.arc(right, y(values.at(-1)), 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#d5c7e4';
      ctx.textAlign = 'left';
      ctx.fillText('Start', left, bottom + 20);
      ctx.textAlign = 'right';
      ctx.fillText(`${result.rows.length} opened`, right, bottom + 20);
    };
    render();
    new ResizeObserver(render).observe(canvas);
  }

  function slotList(hunt) {
    const filter = $('#huntSlotFilter');
    const list = $('#huntSlotList');
    function render() {
      const mode = filter.value;
      const slots = hunt.bonuses.filter((slot) => mode === 'all' || (mode === 'opened') === (slot.win !== null));
      list.innerHTML = slots.map((slot) => {
        const current = hunt.status === 'active' && slot.id === hunt.current;
        const outcome = current ? 'Now playing' : slot.win === null ? (hunt.status === 'active' ? 'Pending' : 'No recorded result') : 'Opened';
        const slotMeta = [slot.provider, slot.rtp == null ? '' : `RTP ${number.format(slot.rtp)}%`, slot.volatility, slot.maxWin && `Max ${slot.maxWin}`].filter(Boolean).join(' · ');
        return `<li class="hunt-slot" ${current ? 'data-current' : ''}>
          <div class="hunt-slot-name">
            <img src="${esc(slot.cover)}" alt="" width="44" height="55" loading="lazy">
            <div><h3>${esc(slot.game)}</h3><small>#${slot.pos}${slotMeta ? ' · ' + esc(slotMeta) : ''}</small><small>${outcome}</small></div>
          </div>
          <dl class="hunt-slot-data">
            ${metric('Bet', value(slot.bet, hunt.currency))}
            ${metric('Win', slot.win === null ? '—' : value(slot.win, hunt.currency))}
            ${metric('Multiplier', multiplier(slot.x))}
          </dl>
        </li>`;
      }).join('');
      $('#huntSlotsEmpty').hidden = slots.length > 0;
    }
    filter.addEventListener('change', render);
    render();
  }

  async function detail() {
    const id = location.pathname.match(/\/hunts\/(\d+)/)?.[1];
    const message = $('#huntDetailStatus'), content = $('#huntDetailContent');
    try {
      const { hunt } = await api('/api/hunts/' + id);
      if (!hunt) { message.textContent = 'Session not found.'; return; }
      const { stats, currency } = hunt;
      $('#huntTitle').textContent = hunt.title;
      document.title = hunt.title + ' | ' + document.title;
      $('#huntDetailMeta').innerHTML = `<span class="hunt-tag" data-status="${esc(hunt.status)}">${status(hunt)}</span> ${source(hunt)} · ${date(hunt.createdAt)}`;
      $('#huntDetailNotes').textContent = hunt.notes === 'Demo data' ? '' : hunt.notes;
      const result = orderedResults(hunt.bonuses);
      content.innerHTML = `<dl class="hunt-metrics hunt-detail-metrics">
        ${metric('Bonuses opened', `${stats.opened} / ${stats.count}`)}
        ${metric('Starting balance', value(hunt.startBalance, currency))}
        ${metric('Recorded wins', value(stats.wins, currency))}
        ${metric('Win ÷ opened bets', result.rows.some((row) => row.bet > 0) ? multiplier(stats.avgX) : '—')}
        ${metric('Result vs starting balance', stats.opened ? value(stats.profit, currency) : '—', hunt.status === 'active' ? 'In progress' : '')}
      </dl>
      ${charts(hunt, result)}
      <section class="hunt-slots" aria-labelledby="huntSlotsTitle">
        <div class="hunt-section-head"><h2 id="huntSlotsTitle">Slots in this session</h2>
        <label>Show <select id="huntSlotFilter"><option value="all">All slots</option><option value="opened">Opened</option><option value="pending">Without results</option></select></label></div>
        <ul id="huntSlotList"></ul><p class="hunt-message" id="huntSlotsEmpty" hidden>No slots match this filter.</p>
      </section>`;
      message.hidden = true;
      content.hidden = false;
      const canvas = $('#huntWinChart');
      if (canvas) drawChart(canvas, result, hunt.startBalance);
      slotList(hunt);
    } catch {
      message.textContent = 'The session is temporarily unavailable.';
    }
  }

  if ($('#huntFilters')) archive();
  if ($('#huntDetail')) detail();
})();
