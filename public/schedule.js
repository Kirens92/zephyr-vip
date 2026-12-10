(() => {
  'use strict';
  const { api, esc, ready, S, startLogin, toast } = window.ZV;
  const list = document.getElementById('scheduleList');
  const teaser = document.getElementById('nextStream');
  const status = document.getElementById('scheduleStatus');
  const types = { stream: 'Stream', qa: 'Q&A', community: 'Community event' };
  const date = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  const iso = (value) => new Date(value).toISOString();
  const when = (value) => `${date.format(value)} · ${time.format(value)}`;

  async function load() {
    try {
      const { events, channelUrl, now } = await api('/api/schedule');
      if (teaser) {
        const next = events.find((event) => event.status === 'published' && event.startsAt > now);
        if (!next) return;
        const displayTime = document.getElementById('nextStreamTime');
        document.getElementById('nextStreamTitle').textContent = next.title;
        displayTime.textContent = when(next.startsAt);
        displayTime.dateTime = iso(next.startsAt);
        document.getElementById('nextStreamLink').href = `/schedule#stream-${next.id}`;
        teaser.hidden = false;
        return;
      }

      await ready;
      status.hidden = events.length > 0;
      status.textContent = 'No streams are scheduled yet.';
      list.innerHTML = events.map((event) => {
        const cancelled = event.status === 'cancelled';
        const upcoming = event.startsAt > now;
        const label = cancelled ? 'Cancelled' : upcoming ? types[event.kind] : 'Scheduled for now';
        const interest = upcoming && S.app
          ? `<button class="btn btn-glass" type="button" data-interest="${event.id}" ${S.app.me ? `aria-pressed="${event.interested}"` : ''}>${S.app.me ? 'I’m interested' : 'Sign in to mark interest'}</button>`
          : '';
        const actions = cancelled ? '' : `<div class="schedule-actions">
          <a class="btn btn-primary" href="${esc(channelUrl)}" rel="noopener noreferrer">Kick channel</a>
          <a class="btn btn-glass" href="/api/schedule/${event.id}.ics">Add to calendar</a>
          ${interest}
        </div>`;
        return `<article class="schedule-event" id="stream-${event.id}" ${cancelled ? 'data-cancelled' : ''}>
          <div>
            <p class="kicker">${esc(label)}</p>
            <h2>${esc(event.title)}</h2>
            <time datetime="${iso(event.startsAt)}">${esc(when(event.startsAt))}</time>
            to <time datetime="${iso(event.endsAt)}">${esc(
              date.format(event.startsAt) === date.format(event.endsAt) ? time.format(event.endsAt) : when(event.endsAt)
            )}</time>
            ${event.description ? `<p class="schedule-description">${esc(event.description)}</p>` : ''}
          </div>${actions}
        </article>`;
      }).join('');
      const target = document.getElementById(location.hash.slice(1));
      if (target?.classList.contains('schedule-event')) target.scrollIntoView();
    } catch {
      if (status) { status.hidden = false; status.textContent = 'The schedule is temporarily unavailable.'; }
    }
  }

  list?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-interest]');
    if (!button) return;
    if (!S.app?.me) { startLogin(); return; }
    const interested = button.getAttribute('aria-pressed') !== 'true';
    button.disabled = true;
    try {
      const result = await api(`/api/schedule/${button.dataset.interest}/interest`, {
        method: 'PUT', body: JSON.stringify({ interested }),
      });
      button.setAttribute('aria-pressed', String(result.interested));
      toast(result.interested ? 'Saved your interest.' : 'Removed your interest.');
    } catch (error) {
      toast(error.message, 'err');
    } finally {
      button.disabled = false;
    }
  });

  if (list || teaser) load();
})();
