(() => {
  'use strict';
  const { api, esc, num, when, fail, toast, LOADERS } = window.ADM;
  const $ = (id) => document.getElementById(id);
  const form = $('campaignForm'), periods = $('campaignPeriod');
  const fields = form.elements;
  const reset = $('campaignReset');
  const list = $('campaignAdminList');
  const submit = form.querySelector('[type="submit"]');
  let editing = null, campaigns = [], partners = [], reportVersion = 0;
  $('campaignTimeZone').textContent = 'Times are entered in ' + Intl.DateTimeFormat().resolvedOptions().timeZone + '.';

  function localValue(time) {
    if (time === null) return '';
    const date = new Date(time);
    return new Date(time - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }
  function timestamp(value) {
    if (!value) return null;
    const time = new Date(value).getTime();
    if (!Number.isFinite(time) || localValue(time) !== value) throw new Error('Choose a valid date and time.');
    return time;
  }

  function edit(campaign) {
    editing = campaign || null;
    form.reset();
    reset.hidden = !editing;
    fields.partnerId.disabled = Boolean(editing);
    $('campaignFormTitle').textContent = editing ? 'Edit campaign' : 'New campaign';
    if (!editing) return;
    for (const field of ['title', 'summary', 'code', 'target', 'terms', 'status']) fields[field].value = editing[field];
    fields.partnerId.value = editing.casinoId;
    fields.startsAt.value = localValue(editing.startsAt);
    fields.endsAt.value = localValue(editing.endsAt);
    fields.title.focus();
  }

  async function loadCampaigns() {
    const data = await api('/api/admin/campaigns');
    campaigns = data.campaigns;
    partners = data.partners;
    const prior = fields.partnerId.value;
    fields.partnerId.innerHTML = partners.map((p) => `<option value="${p.id}">${esc(p.name)}${p.active ? '' : ' (hidden)'}</option>`).join('');
    if (partners.some((p) => String(p.id) === prior)) fields.partnerId.value = prior;
    const byId = new Map(partners.map((p) => [p.id, p]));
    list.innerHTML = campaigns.map((c) => {
      const partner = byId.get(c.casinoId);
      return `<div class="arow"><div><b>${esc(c.title)}</b><small>${esc(partner?.name)} · ${esc(partner?.active ? c.visibility : 'partner hidden')}${c.code ? ' · ' + esc(c.code) : ''}</small>
        ${c.startsAt || c.endsAt ? `<small>${c.startsAt ? 'Start ' + esc(when(c.startsAt)) : ''}${c.startsAt && c.endsAt ? ' · ' : ''}${c.endsAt ? 'End ' + esc(when(c.endsAt)) : ''}</small>` : ''}
        ${partner && !partner.subParam ? '<small class="warn">Set a click ID parameter on the partner for attribution.</small>' : ''}</div>
        <div class="acts">${c.visibility === 'active' && partner?.active ? `<a class="btn btn-ghost btn-sm" href="/casino/${c.casinoId}#offer-${c.id}">View offer</a>` : ''}
        <button class="btn btn-ghost btn-sm" type="button" data-edit-campaign="${c.id}">Edit</button></div></div>`;
    }).join('') || '<p class="empty">No campaigns yet.</p>';
  }

  function renderReport({ rows, unattributed }) {
    const campaignsById = new Map(campaigns.map((c) => [c.id, c.title]));
    const partnersById = new Map(partners.map((p) => [p.id, p.name]));
    const sum = (field) => rows.reduce((total, row) => total + row[field], 0);
    const rate = (registered, clicks) => clicks ? num(registered / clicks * 100) + '%' : '—';
    $('campaignTotals').innerHTML = `<dl class="campaign-totals">${[
      ['Clicks', num(sum('clicks'))], ['Registration postbacks', num(sum('registrations'))],
      ['First-deposit postbacks', num(sum('firstDeposits'))], ['Registration rate', rate(sum('registeredClicks'), sum('clicks'))],
    ].map(([label, amount]) => `<div><dt>${label}</dt><dd>${amount}</dd></div>`).join('')}</dl>`;
    const sorted = [...rows].sort((a, b) => a.partnerId - b.partnerId || b.clicks - a.clicks);
    $('campaignReport').innerHTML = sorted.length ? `<table class="tbl campaign-table"><thead><tr>
      <th scope="col">Partner</th><th scope="col">Source</th><th scope="col">Clicks</th><th scope="col">Registrations</th>
      <th scope="col">Deposits</th><th scope="col">First deposits</th><th scope="col">Registration rate</th>
      </tr></thead><tbody>${sorted.map((r) => `<tr><th scope="row">${esc(partnersById.get(r.partnerId))}</th>
      <td>${esc(r.campaignId ? campaignsById.get(r.campaignId) || 'Archived campaign' : 'Partner link')}</td><td>${num(r.clicks)}</td>
      <td>${num(r.registrations)}</td><td>${num(r.deposits)}</td><td>${num(r.firstDeposits)}</td><td>${rate(r.registeredClicks, r.clicks)}</td></tr>`).join('')}</tbody></table>`
      : '<p class="empty">No tracked clicks in this period.</p>';
    const unmatched = unattributed.filter((row) => row.registrations || row.deposits || row.firstDeposits);
    $('campaignUnattributed').innerHTML = unmatched.length ? `<h4>Postbacks without a matched click</h4>
      <ul>${unmatched.map((row) => `<li><b>${esc(partnersById.get(row.partnerId))}</b> · ${num(row.registrations)} registrations · ${num(row.deposits)} deposits · ${num(row.firstDeposits)} first deposits</li>`).join('')}</ul>` : '';
  }

  async function loadReport() {
    const version = ++reportVersion;
    const data = await api('/api/admin/campaign-reports?days=' + periods.value);
    if (version === reportVersion) renderReport(data);
  }

  async function load() {
    await loadCampaigns();
    await loadReport();
  }

  list.addEventListener('click', (event) => {
    const button = event.target.closest('[data-edit-campaign]');
    if (button && !submit.disabled) edit(campaigns.find((c) => c.id === Number(button.dataset.editCampaign)));
  });
  reset.addEventListener('click', () => edit(null));
  periods.addEventListener('change', () => loadReport().catch(fail));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submit.disabled = true;
    reset.disabled = true;
    try {
      const body = Object.fromEntries(new FormData(form));
      body.partnerId = Number(fields.partnerId.value);
      body.startsAt = timestamp(body.startsAt);
      body.endsAt = timestamp(body.endsAt);
      if (editing) body.revision = editing.revision;
      await api('/api/admin/campaigns' + (editing ? '/' + editing.id : ''), editing ? 'PUT' : 'POST', body);
      edit(null);
      toast('Campaign saved.');
      await load();
    } catch (error) {
      fail(error);
      if (error.status === 409) load().catch(fail);
    } finally { submit.disabled = false; reset.disabled = false; }
  });

  LOADERS.campaigns = load;
  if (!form.closest('[data-pane]').hidden && !$('app').hidden) load().catch(fail);
})();
