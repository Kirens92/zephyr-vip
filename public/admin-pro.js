(() => {
  'use strict';
  const { api, esc, num, when, fail, toast, LOADERS } = window.ADM;
  const $ = (id) => document.getElementById(id);
  const scopes = {
    users: 'User accounts', reports: 'Moderation reports', giveaways: 'Giveaways & claims',
    points: 'Points & rewards', hunts: 'Hunts & predictions', stream: 'Stream & schedule', links: 'Linked accounts & wager data',
  };
  const reportKinds = { site: 'Website', profile: 'Profile', giveaway: 'Giveaway' };
  const pill = (text, tone = '') => `<span class="pro-pill ${tone}">${esc(text)}</span>`;
  const emptyRow = (columns, text) => `<tr><td class="pro-empty" colspan="${columns}">${esc(text)}</td></tr>`;
  const labelGrants = (permissions) => permissions.map((permission) => scopes[permission] || permission).join(', ') || 'None';

  function paged(formId, moreId, endpoint, draw) {
    const form = $(formId), more = $(moreId);
    let before = null, version = 0;
    async function load(append = false) {
      const request = ++version;
      const params = new URLSearchParams(new FormData(form));
      if (append && before) params.set('before', before);
      more.disabled = true;
      try {
        const data = await api(endpoint + '?' + params);
        if (request !== version) return;
        before = data.nextBefore;
        more.hidden = before === null;
        draw(data, append);
      } finally { if (request === version) more.disabled = false; }
    }
    form.addEventListener('submit', (event) => { event.preventDefault(); load().catch(fail); });
    more.addEventListener('click', () => load(true).catch(fail));
    return load;
  }

  const users = new Map(), userRows = $('proUserRows'), suspension = $('proSuspension');
  let editingUser = null;
  const loadUsers = paged('proUsersFilter', 'proUsersMore', '/api/admin/users', (data, append) => {
    if (!append) { users.clear(); userRows.replaceChildren(); }
    for (const user of data.users) users.set(user.id, user);
    userRows.insertAdjacentHTML('beforeend', data.users.map((u) => `<tr>
      <th scope="row"><b>${esc(u.username)}</b><small>Kick ${esc(u.kickId)}</small></th><td>${esc(when(u.createdAt))}</td><td>${num(u.points)}</td>
      <td>${u.suspended ? pill('Suspended', 'warn') + `<small>${u.suspendedUntil ? 'Until ' + esc(when(u.suspendedUntil)) : 'Until restored'}</small>` : pill('Active', 'neutral')}</td>
      <td><button class="btn btn-ghost btn-sm" type="button" data-user="${u.id}">Manage access</button></td></tr>`).join('')
      || (append ? '' : emptyRow(5, 'No accounts match your filters.')));
  });
  userRows.addEventListener('click', (event) => {
    const button = event.target.closest('[data-user]');
    if (!button) return;
    editingUser = users.get(Number(button.dataset.user));
    suspension.reset();
    suspension.elements.mode.value = editingUser.suspended ? 'restore' : 'day';
    $('proUserTitle').textContent = editingUser.username + ' — account access';
    $('proUserReason').textContent = editingUser.reason ? 'Current reason: ' + editingUser.reason : '';
    $('proUserEdit').hidden = false;
    suspension.elements.mode.focus();
  });
  suspension.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!editingUser) return;
    const body = Object.fromEntries(new FormData(suspension));
    if (!confirm(body.mode === 'restore' ? 'Restore access to this account?' : 'Suspend this account and end its sessions?')) return;
    const submit = suspension.querySelector('button');
    submit.disabled = true;
    try {
      await api('/api/admin/users/' + editingUser.id + '/suspension', 'PATCH', body);
      $('proUserEdit').hidden = true;
      editingUser = null;
      await loadUsers();
      toast('Account access updated.');
    } catch (error) { fail(error); }
    finally { submit.disabled = false; }
  });
  LOADERS.users = loadUsers;

  const reports = new Map(), reportRows = $('proReportRows'), resolution = $('proResolution');
  let editingReport = null;
  const loadReports = paged('proReportsFilter', 'proReportsMore', '/api/admin/reports', (data, append) => {
    if (!append) { reports.clear(); reportRows.replaceChildren(); }
    for (const report of data.reports) reports.set(report.id, report);
    reportRows.insertAdjacentHTML('beforeend', data.reports.map((r) => `<tr>
      <th scope="row"><b>#${r.id} · ${reportKinds[r.kind]}</b>${r.target ? `<small>${esc(r.target)}</small>` : ''}</th><td>${esc(r.reporter)}</td>
      <td>${esc(when(r.createdAt))}</td><td>${pill(r.status === 'reviewing' ? 'In review' : r.status, r.status === 'open' ? 'warn' : 'neutral')}</td>
      <td><button class="btn btn-ghost btn-sm" type="button" data-report="${r.id}">Review</button></td></tr>`).join('')
      || (append ? '' : emptyRow(5, 'No reports in this queue.')));
  });
  $('proReportsFilter').elements.status.addEventListener('change', () => loadReports().catch(fail));
  reportRows.addEventListener('click', (event) => {
    const button = event.target.closest('[data-report]');
    if (!button) return;
    const report = reports.get(Number(button.dataset.report));
    editingReport = report;
    $('proReportTitle').textContent = 'Report #' + report.id + ' — ' + reportKinds[report.kind];
    $('proReportDescription').textContent = report.description;
    $('proReportEditor').textContent = report.editedBy ? 'Last reviewed by ' + report.editedBy + ' · ' + when(report.updatedAt) : '';
    const link = $('proReportTarget');
    link.hidden = !report.target;
    if (report.target) link.href = (report.kind === 'profile' ? '/user/' : '/verify/') + encodeURIComponent(report.target);
    resolution.elements.status.value = report.status;
    resolution.elements.note.value = report.resolution;
    $('proReportEdit').hidden = false;
    resolution.elements.status.focus();
  });
  resolution.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!editingReport) return;
    const button = resolution.querySelector('button');
    button.disabled = true;
    try {
      await api('/api/admin/reports/' + editingReport.id, 'PATCH', { ...Object.fromEntries(new FormData(resolution)), revision: editingReport.revision });
      $('proReportEdit').hidden = true;
      editingReport = null;
      await loadReports();
      toast('Report updated.');
    } catch (error) { fail(error); if (error.status === 409) loadReports().catch(fail); }
    finally { button.disabled = false; }
  });
  LOADERS.reports = loadReports;

  const staff = new Map(), staffRows = $('proStaffRows'), access = $('proAccessForm'), grants = $('proPermissions');
  let editingStaff = null;
  async function loadAccess() {
    const data = await api('/api/admin/access');
    staff.clear();
    for (const row of data.staff) staff.set(row.id, row);
    staffRows.innerHTML = data.staff.map((row) => `<tr><th scope="row">${esc(row.username)}</th>
      <td>${pill(row.role === 'owner' ? 'Owner' : 'Moderator', row.role === 'owner' ? 'warn' : '')}</td>
      <td>${row.totp ? 'Enabled' : 'Off'}</td><td>${row.role === 'owner' ? 'Full access' : esc(labelGrants(row.permissions))}</td>
      <td><button class="btn btn-ghost btn-sm" type="button" data-staff="${row.id}" ${window.ADM.me.id === row.id ? 'disabled' : ''}>Edit access</button></td></tr>`).join('') || emptyRow(5, 'No staff accounts yet. Create one in Team & security.');
    grants.innerHTML = '<legend>Moderator permissions</legend>' + data.permissions.map((scope) =>
      `<label class="check-row"><input type="checkbox" name="permissions" value="${scope}"> ${scopes[scope]}</label>`).join('');
  }
  staffRows.addEventListener('click', (event) => {
    const button = event.target.closest('[data-staff]');
    if (!button) return;
    editingStaff = staff.get(Number(button.dataset.staff));
    $('proStaffTitle').textContent = 'Edit access — ' + editingStaff.username;
    access.elements.role.value = editingStaff.role;
    grants.disabled = editingStaff.role === 'owner';
    grants.querySelectorAll('input').forEach((input) => { input.checked = editingStaff.permissions.includes(input.value); });
    $('proStaffEdit').hidden = false;
    access.elements.role.focus();
  });
  access.elements.role.addEventListener('change', () => { grants.disabled = access.elements.role.value === 'owner'; });
  access.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!editingStaff || !confirm('Save access changes? Changes end this staff member’s active sessions.')) return;
    const button = access.querySelector('button');
    button.disabled = true;
    const form = new FormData(access);
    try {
      await api('/api/admin/access/' + editingStaff.id, 'PATCH', { role: form.get('role'), permissions: form.getAll('permissions') });
      $('proStaffEdit').hidden = true;
      editingStaff = null;
      await loadAccess();
      toast('Staff access saved.');
    } catch (error) { fail(error); }
    finally { button.disabled = false; }
  });
  LOADERS.access = loadAccess;

  const auditRows = $('proAuditRows');
  function auditDetail(details) {
    if (!details) return '';
    if (details.type === 'user-suspension') return `Account #${details.id} · ${details.outcome === 'restore' ? 'Access restored' : details.until ? 'Suspended until ' + when(details.until) : 'Suspended until restored'}`;
    if (details.type === 'report-review') return `Report #${details.id} · ${details.before} → ${details.after}`;
    if (details.type === 'staff-access') {
      const added = details.permissions.filter((permission) => !details.permissionsBefore.includes(permission));
      const removed = details.permissionsBefore.filter((permission) => !details.permissions.includes(permission));
      return [`Staff #${details.id}`, details.before !== details.after ? `${details.before} → ${details.after}` : '',
        added.length ? 'Granted: ' + labelGrants(added) : '', removed.length ? 'Removed: ' + labelGrants(removed) : ''].filter(Boolean).join(' · ');
    }
    return '';
  }
  const loadAudit = paged('proAuditFilter', 'proAuditMore', '/api/admin/audit', (data, append) => {
    if (!append) auditRows.replaceChildren();
    auditRows.insertAdjacentHTML('beforeend', data.audit.map((a) => `<tr><td>${esc(when(a.ts))}</td><td>${esc(a.actor)}</td>
      <th scope="row"><code>${esc(a.action)}</code>${a.details ? `<small>${esc(auditDetail(a.details))}</small>` : ''}</th>
      <td>${pill(a.status ?? '—', a.status >= 400 ? 'warn' : 'neutral')}</td></tr>`).join('')
      || (append ? '' : emptyRow(4, 'No audit events match your filters.')));
  });

  const monitorButton = $('proMonitorRefresh');
  async function loadMonitoring() {
    if (monitorButton.disabled) return;
    monitorButton.disabled = true;
    try {
      const data = await api('/api/admin/monitoring');
      const requestWindow = data.requestWindow;
      const metrics = [
        ['SQLite', data.database.ok ? 'Available' : 'Unavailable', data.database.bytes >= 1048576
          ? `${num(data.database.bytes / 1048576)} MB database + WAL`
          : `${num(data.database.bytes / 1024)} KB database + WAL`],
        ['Backup', ({ recent: 'Recent', overdue: 'Overdue', missing: 'Not recorded' })[data.backup.state], data.backup.lastAt ? when(data.backup.lastAt) : 'Create one in Team & security'],
        ['Kick channel', data.kick.connected ? 'Connected' : 'Not connected', data.kick.lastWebhookAt ? 'Last webhook ' + when(data.kick.lastWebhookAt) : 'No webhook recorded'],
        ['API requests', num(requestWindow.requests), `Past ${requestWindow.minutes} minutes · ${num(requestWindow.errors)} server errors`],
        ['Average API time', requestWindow.averageMs === null ? '—' : `${num(requestWindow.averageMs)} ms`, `Past ${requestWindow.minutes} minutes`],
        ['Partner sync errors', num(data.syncErrors.length), data.syncErrors.map((item) => item.name).join(', ') || 'No sync failures recorded'],
        ['Reports awaiting review', num(data.openReports), 'Open or in review'],
        ['Staff without 2FA', num(data.staffWithout2fa), 'Staff accounts only'],
      ];
      $('proMonitoring').innerHTML = metrics.map(([label, amount, hint]) =>
        `<div><dt>${esc(label)}</dt><dd>${esc(amount)}<small>${esc(hint)}</small></dd></div>`).join('');
      $('proMonitoringTime').textContent = 'Checked ' + when(data.checkedAt) + ' · Uptime ' + Math.floor(data.uptimeSec / 60) + ' min';
    } finally { monitorButton.disabled = false; }
  }
  monitorButton.addEventListener('click', () => loadMonitoring().catch(fail));
  setInterval(() => {
    if (!document.hidden && !document.querySelector('[data-pane="operations"]').hidden) loadMonitoring().catch(() => {});
  }, 30000);
  LOADERS.operations = () => Promise.all([loadMonitoring(), loadAudit()]);
  const tab = sessionStorage.getItem('admTab');
  if (['users', 'reports', 'access', 'operations'].includes(tab) && !document.querySelector(`[data-pane="${tab}"]`).hidden) LOADERS[tab]().catch(fail);
})();
