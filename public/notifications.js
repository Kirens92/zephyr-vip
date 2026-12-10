(() => {
  'use strict';
  const { api, esc, ready, S, fmtDate, toast } = window.ZV;
  const endpoint = '/api/account/notifications';
  const link = document.getElementById('accountInboxLink');
  const badge = document.getElementById('inboxBadge');
  const count = document.getElementById('inboxUnread');
  const feed = document.getElementById('inboxFeed');
  const list = document.getElementById('inboxList');
  const state = document.getElementById('inboxState');
  const more = document.getElementById('inboxMore');
  const markAll = document.getElementById('inboxReadAll');
  const form = document.getElementById('inboxForm');
  const controls = form.querySelector('fieldset');
  const types = {
    giveaway: { label: 'Giveaway', icon: 'gift', action: 'View giveaways' },
    win: { label: 'Your win', icon: 'trophy', action: 'View draw' },
    stream: { label: 'Stream event', icon: 'calendar', action: 'View schedule' },
  };
  let latest = null, next = null, unread = 0, pending = false;

  function showUnread(total) {
    unread = total;
    badge.hidden = total === 0;
    badge.textContent = total > 99 ? '99+' : String(total);
    link.setAttribute('aria-label', total ? `Notifications, ${total} unread` : 'Notifications');
    count.textContent = total ? `${total} unread` : '';
    markAll.disabled = !total || latest === null;
  }

  function itemHtml(item) {
    const type = types[item.kind];
    return `<li class="inbox-item" data-kind="${item.kind}" ${item.readAt ? '' : 'data-unread'}>
      <span class="inbox-symbol" aria-hidden="true"><svg class="ic"><use href="/icons.svg#${type.icon}"/></svg></span>
      <div>
        <p class="inbox-type">${type.label}${item.readAt ? '' : ' · Unread'}</p>
        <h3>${esc(item.title)}</h3>
        <p>${esc(item.message)}</p>
        <div class="inbox-actions">
          <a href="${esc(item.target)}">${type.action}</a>
          ${item.readAt ? '' : `<button type="button" data-read="${item.id}">Mark as read</button>`}
        </div>
      </div>
      <time datetime="${new Date(item.createdAt).toISOString()}">${esc(fmtDate(item.createdAt))}</time>
    </li>`;
  }

  async function load(before = null) {
    feed.setAttribute('aria-busy', 'true');
    try {
      const data = await api(endpoint + (before ? `?before=${before}` : ''));
      const html = data.items.map(itemHtml).join('');
      if (before) list.insertAdjacentHTML('beforeend', html);
      else {
        list.innerHTML = html;
        latest = data.items[0]?.id ?? null;
      }
      next = data.nextBefore;
      more.hidden = next === null;
      state.hidden = list.childElementCount > 0;
      state.textContent = 'No notifications to show.';
      showUnread(data.unread);
      return data;
    } finally { feed.setAttribute('aria-busy', 'false'); }
  }

  async function perform(task) {
    if (pending) return;
    pending = true;
    try { await task(); } catch (error) { toast(error.message, 'err'); }
    finally { pending = false; }
  }

  list.addEventListener('click', (event) => {
    const button = event.target.closest('[data-read]');
    if (!button) return;
    perform(async () => {
      button.disabled = true;
      try {
        const data = await api(`${endpoint}/${button.dataset.read}`, { method: 'PATCH' });
        const item = button.closest('.inbox-item');
        item.removeAttribute('data-unread');
        item.querySelector('.inbox-type').textContent = types[item.dataset.kind].label;
        button.textContent = 'Read';
        showUnread(data.unread);
      } catch (error) {
        button.disabled = false;
        throw error;
      }
    });
  });
  markAll.addEventListener('click', () => perform(async () => {
    markAll.disabled = true;
    try {
      const data = await api(endpoint + '/read-all', { method: 'PATCH', body: JSON.stringify({ through: latest }) });
      list.querySelectorAll('[data-unread]').forEach((item) => {
        item.removeAttribute('data-unread');
        item.querySelector('.inbox-type').textContent = types[item.dataset.kind].label;
        item.querySelector('[data-read]').remove();
      });
      showUnread(data.unread);
    } catch (error) {
      showUnread(unread);
      throw error;
    }
  }));
  more.addEventListener('click', () => perform(async () => {
    more.disabled = true;
    try { await load(next); } finally { more.disabled = false; }
  }));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    perform(async () => {
      const settings = Object.fromEntries(Object.keys(types).map((kind) => [kind, form.elements.namedItem(kind).checked]));
      controls.disabled = true;
      try {
        await api(endpoint + '/preferences', { method: 'PATCH', body: JSON.stringify(settings) });
        await load();
        toast('Notification preferences saved.');
      } finally { controls.disabled = false; }
    });
  });

  ready.then(async () => {
    if (!S.app?.me) return;
    if (location.pathname.replace(/\/$/, '') !== '/account/notifications') {
      api(endpoint + '/unread').then((data) => showUnread(data.unread)).catch(() => {});
      return;
    }
    try {
      const data = await load();
      Object.entries(data.preferences).forEach(([kind, enabled]) => { form.elements.namedItem(kind).checked = enabled; });
      controls.disabled = false;
    } catch {
      state.textContent = 'Notifications are temporarily unavailable. Reload the page to try again.';
    }
  });
})();
