(() => {
  'use strict';
  const { api, esc, fail, num, toast, when, LOADERS } = window.ADM;
  const form = document.getElementById('streamForm');
  const list = document.getElementById('streamAdminList');
  const formTitle = document.getElementById('streamFormTitle');
  const reset = document.getElementById('streamReset');
  const submit = form.querySelector('[type="submit"]');
  const status = form.elements.namedItem('status');
  const cancelOption = status.querySelector('[value="cancelled"]');
  const field = (name) => form.elements.namedItem(name);
  let editing = null, events = [], loadId = 0;

  document.getElementById('streamTimezone').textContent = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const localInput = (ms) => {
    const time = new Date(ms);
    return new Date(ms - time.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };
  const localDate = (name) => {
    const value = field(name).value;
    const ms = new Date(value).getTime();
    if (!Number.isFinite(ms) || localInput(ms) !== value) throw new Error('Choose a valid date and time in your time zone.');
    return ms;
  };

  function edit(event) {
    editing = event;
    form.reset();
    formTitle.textContent = event ? 'Edit event' : 'Plan an event';
    cancelOption.disabled = !event || event.status === 'draft';
    reset.hidden = !event;
    if (!event) return;
    for (const name of ['title', 'kind', 'status', 'description']) field(name).value = event[name];
    for (const name of ['startsAt', 'endsAt']) field(name).value = localInput(event[name]);
    field('title').focus();
  }

  async function load() {
    const id = ++loadId;
    const result = await api('/api/admin/schedule');
    if (id !== loadId) return;
    events = result.events;
    list.innerHTML = events.length ? events.map((event) => `<div class="arow">
      <div><b>${esc(event.title)}</b><small>${esc(when(event.startsAt))} · ${esc(event.status)} · Interested: ${num(event.interest)}</small></div>
      <button class="btn btn-ghost btn-sm" type="button" data-stream-edit="${event.id}">Edit</button>
    </div>`).join('') : '<p class="empty">No events yet.</p>';
  }

  list.addEventListener('click', (event) => {
    const button = event.target.closest('[data-stream-edit]');
    if (button && !submit.disabled) edit(events.find((item) => item.id === Number(button.dataset.streamEdit)));
  });
  reset.addEventListener('click', () => edit(null));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submit.disabled = true;
    reset.disabled = true;
    try {
      const body = Object.fromEntries(new FormData(form));
      body.startsAt = localDate('startsAt');
      body.endsAt = localDate('endsAt');
      if (editing) body.revision = editing.revision;
      const url = '/api/admin/schedule' + (editing ? '/' + editing.id : '');
      await api(url, editing ? 'PUT' : 'POST', body);
      toast('Event saved');
      edit(null);
      await load();
    } catch (error) {
      fail(error);
      if (error.status === 409) load().catch(fail);
    } finally {
      submit.disabled = false;
      reset.disabled = false;
    }
  });

  LOADERS.schedule = load;
  if (!form.closest('[data-pane]').hidden && !document.getElementById('app').hidden) load().catch(fail);
})();
