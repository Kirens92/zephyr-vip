(() => {
  'use strict';
  const { ready, S, api, startLogin, esc, fmtDate, toast } = window.ZV;
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const kind = params.has('profile') ? 'profile' : params.has('giveaway') ? 'giveaway' : 'site';
  const target = params.get(kind) || '';
  const labels = { profile: 'Community profile', giveaway: 'Giveaway', site: 'Website' };
  const status = $('reportStatus');
  const form = $('reportForm');

  async function history() {
    const { reports } = await api('/api/me/reports');
    $('myReports').innerHTML = reports.map((row) => `<li><div><b>#${row.id} · ${labels[row.kind]}</b>
      <time datetime="${new Date(row.createdAt).toISOString()}">${esc(fmtDate(row.createdAt))}</time></div><b>${esc(row.status)}</b></li>`).join('')
      || '<li>No reports submitted.</li>';
    $('reportHistory').hidden = false;
  }
  $('reportLogin').onclick = () => {
    if (S.app?.kickLogin) sessionStorage.setItem('zephyr:report-return', location.pathname + location.search);
    startLogin();
  };
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      const { id } = await api('/api/me/reports', { method: 'POST', body: JSON.stringify({ kind, target, description: $('reportDescription').value }) });
      form.reset();
      status.textContent = 'Report #' + id + ' submitted.';
      await history();
    } catch (error) { toast(error.message, 'err'); }
    finally { button.disabled = false; }
  });
  ready.then(() => {
    if (!S.app?.me) {
      status.textContent = 'Sign in to submit and track a report.';
      $('reportLogin').hidden = !S.app;
      return;
    }
    $('reportSubject').textContent = kind === 'site' ? labels.site : labels[kind] + ' · ' + target;
    status.textContent = '';
    form.hidden = false;
    history().catch((error) => toast(error.message, 'err'));
  });
})();
