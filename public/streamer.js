(() => {
  'use strict';
  const { esc, fmtDate, toast, icon } = window.ZV;
  const $ = (id) => document.getElementById(id);
  const numbers = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
  const n = (value) => numbers.format(value);
  const state = $('streamerState');
  const studio = location.pathname.replace(/\/$/, '') === '/streamer/overlays';
  const area = '/api/streamer';
  const names = { leaderboard: 'Leaderboard', giveaway: 'Giveaway', winner: 'Latest winner', hunt: 'Bonus hunt', slot: 'Now playing', live: 'Stream status', points: 'Top points' };

  async function api(url, method = 'GET', body) {
    const token = sessionStorage.getItem('adm');
    const response = await fetch(area + url, {
      method, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Admin-Token': token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error || 'Request failed.'), { status: response.status });
    return data;
  }

  function showDashboard(data) {
    const { stream, hunt, stats, winners, upcoming } = data;
    const status = { live: 'Live on Kick', offline: 'Offline', waiting: 'Awaiting Kick data', disconnected: 'Kick channel not connected', stale: 'Kick data out of date' }[stream.status];
    $('streamOverlaysLink').hidden = !data.canConfigure;
    $('streamStatusCard').innerHTML = `<div class="streamer-card-head"><h2>Stream status</h2><span class="streamer-pill" data-status="${esc(stream.status)}">${status}</span></div>
      <h3>${esc(stream.title || stream.channel)}</h3>
      <p class="streamer-muted">${stream.category ? esc(stream.category) + ' · ' : ''}${stream.viewers === null ? 'Viewer count unavailable' : `<b>${n(stream.viewers)}</b> viewers`}</p>
      <p class="streamer-muted">${stream.updatedAt ? 'Last synced ' + esc(fmtDate(stream.updatedAt)) : 'No stream data synced yet'}</p>
      <div class="streamer-actions"><a class="btn btn-glass btn-sm" href="${esc(stream.url)}" rel="noopener noreferrer" target="_blank">Open Kick ${icon('arrow')}</a>
        ${data.canConfigure && stream.status === 'disconnected' ? '<a class="btn btn-primary btn-sm" href="/admin#channel">Connect channel</a>' : ''}</div>`;
    $('streamHuntCard').innerHTML = `<div class="streamer-card-head"><h2>Current hunt</h2>${hunt?.source === 'demo' ? '<span class="streamer-pill">Demo data</span>' : ''}</div>
      ${hunt ? `<h3>${esc(hunt.title)}</h3>
        <p><b>${n(hunt.stats.opened)} / ${n(hunt.stats.count)}</b> opened · <b>${esc(hunt.currency)}${n(hunt.stats.wins)}</b> recorded wins</p>
        <progress value="${hunt.stats.opened}" max="${hunt.stats.count || 1}" aria-label="Bonuses opened"></progress>
        ${hunt.slot ? `<p class="streamer-muted">Now playing <b>${esc(hunt.slot.name)}</b></p>` : ''}
        <div class="streamer-actions"><a class="btn btn-glass btn-sm" href="/hunts/${hunt.id}">View session ${icon('arrow')}</a><a class="btn btn-glass btn-sm" href="/admin#hunts">Manage hunt</a></div>`
        : '<p class="streamer-muted">There is no active hunt.</p><div class="streamer-actions"><a class="btn btn-glass btn-sm" href="/admin#hunts">Manage hunts</a></div>'}`;
    $('streamMetrics').innerHTML = [
      ['Known followers', stats.knownFollowers, 'Recorded by the site'],
      ['New accounts', stats.newMembers, 'Last 7 days'],
      ['Giveaway participants', stats.entrants, 'Unique entrants in the last 7 days'],
      ['Open giveaways', stats.openGiveaways, 'Currently accepting entries'],
    ].map(([label, amount, hint]) => `<div class="streamer-card"><dt>${label}</dt><dd>${n(amount)}<small>${hint}</small></dd></div>`).join('');
    $('streamSnapshot').textContent = 'Dashboard refreshed ' + fmtDate(data.asOf);
    $('streamUpcoming').innerHTML = upcoming.map((event) => `<li><a href="/schedule#stream-${event.id}">${esc(event.title)}</a><small>${esc(fmtDate(event.startsAt))}</small></li>`).join('') || '<li>No upcoming events.</li>';
    $('streamWinners').innerHTML = winners.map((winner) => `<li><a href="/verify/${winner.id}">${esc(winner.username)}</a><small>${esc(winner.prize)} · ${esc(winner.title)}</small></li>`).join('') || '<li>No results yet.</li>';
  }

  function setupOverlays(initial) {
    const profiles = new Map(initial.map((item) => [item.kind, item]));
    const form = $('obsForm'), chooser = $('obsKind'), frame = $('obsFrame'), urlInput = $('obsUrl');
    const generator = $('obsGenerate'), revoke = $('obsRevoke'), copy = $('obsCopy');
    let previewReady = false, sourceBusy = false;
    chooser.innerHTML = initial.map(({ kind }) => `<option value="${esc(kind)}">${names[kind]}</option>`).join('');
    chooser.value = 'hunt';
    const sourceKey = (kind) => 'obs-source:' + kind;

    function currentSettings() {
      const { theme, background, size, motion, showHeading, showArtwork, count, refresh } = form.elements;
      return { theme: theme.value, background: background.value, size: size.value, motion: motion.value,
        showHeading: showHeading.checked, showArtwork: showArtwork.checked, count: Number(count.value), refresh: Number(refresh.value) };
    }

    function preview() {
      if (!previewReady || !form.checkValidity()) return;
      const settings = currentSettings();
      frame.contentWindow.postMessage({ type: 'streamer:preview', kind: chooser.value, settings, sample: $('obsDemo').checked }, location.origin);
    }

    function renderSource() {
      const { kind, settings, hasSource } = profiles.get(chooser.value);
      const url = hasSource ? sessionStorage.getItem(sourceKey(kind)) : null;
      urlInput.value = url || '';
      urlInput.hidden = !url;
      $('obsUrlLabel').hidden = !url;
      copy.hidden = !url;
      revoke.hidden = !hasSource;
      generator.textContent = hasSource ? 'Rotate source URL' : 'Generate source';
      $('obsSourceStatus').textContent = hasSource
        ? url ? 'This source is active. Keep its read-only URL private.' : 'A source is active. Its URL is available in the session that generated it.'
        : 'No configurable source has been generated for this overlay.';
      const width = { compact: 440, standard: 580, large: 700 }[settings.size];
      $('obsDimensions').textContent = `Suggested OBS canvas ${width} × 600 px.`;
    }

    function select() {
      const { settings } = profiles.get(chooser.value);
      for (const [key, value] of Object.entries(settings)) {
        const field = form.elements.namedItem(key);
        if (typeof value === 'boolean') field.checked = value;
        else field.value = value;
      }
      renderSource();
      preview();
    }

    window.addEventListener('message', (event) => {
      if (event.origin !== location.origin || event.source !== frame.contentWindow || event.data?.type !== 'streamer:preview-ready') return;
      previewReady = true;
      preview();
    });
    frame.src = '/overlay?preview=1';
    chooser.addEventListener('change', select);
    form.addEventListener('input', (event) => { if (event.target !== chooser) preview(); });
    $('obsDemo').addEventListener('change', preview);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const kind = chooser.value;
      const button = $('obsSave');
      button.disabled = true;
      try {
        const saved = await api('/overlays/' + kind, 'PUT', currentSettings());
        profiles.set(kind, saved);
        renderSource();
        toast('Overlay appearance saved.');
      } catch (error) { toast(error.message, 'err'); }
      finally { button.disabled = false; }
    });

    async function changeSource(method) {
      if (sourceBusy) return;
      const kind = chooser.value;
      const profile = profiles.get(kind);
      if (profile.hasSource && !confirm('This will stop the current source URL from working. Continue?')) return;
      sourceBusy = true;
      generator.disabled = true;
      revoke.disabled = true;
      try {
        const data = await api(`/overlays/${kind}/source`, method);
        if (data.url) sessionStorage.setItem(sourceKey(kind), data.url);
        else sessionStorage.removeItem(sourceKey(kind));
        profiles.get(kind).hasSource = Boolean(data.url);
        renderSource();
        toast(data.url ? 'OBS source generated.' : 'OBS source revoked.');
      } catch (error) { toast(error.message, 'err'); }
      finally { sourceBusy = false; generator.disabled = false; revoke.disabled = false; }
    }
    generator.addEventListener('click', () => changeSource('POST'));
    revoke.addEventListener('click', () => changeSource('DELETE'));
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(urlInput.value); toast('OBS source URL copied.'); }
      catch { urlInput.select(); toast('Source URL selected.'); }
    });
    select();
  }

  async function init() {
    try {
      const data = await api('/dashboard');
      $('streamerNav').hidden = false;
      $('streamOverlaysLink').hidden = !data.canConfigure;
      if (studio) {
        if (!data.canConfigure) { state.textContent = 'Only the owner can configure OBS sources.'; return; }
        $('streamOverlaysLink').setAttribute('aria-current', 'page');
        setupOverlays((await api('/overlays')).overlays);
        $('streamerOverlays').hidden = false;
      } else {
        $('streamDashboardLink').setAttribute('aria-current', 'page');
        showDashboard(data);
        $('streamerDashboard').hidden = false;
        const button = $('streamRefresh');
        const refresh = async (manual = false) => {
          if (button.disabled || document.hidden) return;
          button.disabled = true;
          try { showDashboard(await api('/dashboard')); }
          catch (error) {
            if (error.status === 401 || error.status === 403) location.reload();
            else if (manual) toast(error.message, 'err');
          } finally { button.disabled = false; }
        };
        button.addEventListener('click', () => refresh(true));
        setInterval(refresh, 30000);
      }
      state.hidden = true;
    } catch (error) {
      if (error.status === 401) {
        state.hidden = true;
        $('streamerAccess').hidden = false;
      } else state.textContent = error.message;
    }
  }
  init();
})();
