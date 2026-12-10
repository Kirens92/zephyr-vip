(() => {
  'use strict';
  const { api, esc, ready, S, fmtDate, avatar, toast } = window.ZV;
  const path = location.pathname.replace(/\/$/, '');
  const pages = { activity: 'Recent activity', points: 'Points history', achievements: 'Achievements', settings: 'Profile settings', notifications: 'Notifications' };
  const page = path.split('/').at(-1);
  const nav = document.getElementById('accountNav');
  const content = document.getElementById('accountContent');
  const publicCard = document.getElementById('publicAccount');
  const number = new Intl.NumberFormat();
  const signed = new Intl.NumberFormat(undefined, { signDisplay: 'exceptZero' });
  const date = (value) => `<time datetime="${new Date(value).toISOString()}">${esc(fmtDate(value))}</time>`;
  const rows = (items) => `<ul class="account-list">${items.map((item) => `<li>${item}</li>`).join('')}</ul>`;
  const ranks = (data) => `<p><b>Level ${data.level} · ${esc(data.rank)}</b></p>`;
  const badges = (items) => rows(items.map((item) => `<b>${esc(item.name)}</b><span>${item.unlocked ? 'Unlocked' : 'Locked'}</span>`));
  const activityLabels = { entry: 'Entered giveaway', win: 'Won giveaway', reward: 'Ordered a reward' };

  function settings(data) {
    content.innerHTML = `<p>Publishing shares your Kick avatar, username, bio and join date. Statistics are optional.</p>
      <form class="account-form" id="profileSettings">
        <label for="profileBio">Bio</label>
        <textarea id="profileBio" name="bio" rows="4" maxlength="300"></textarea>
        <label><input name="public" type="checkbox"> Publish my profile</label>
        <label><input name="showStatistics" type="checkbox"> Show my level, achievements and giveaway totals</label>
        <button class="btn btn-primary" type="submit">Save settings</button>
        <a id="openPublicProfile"${data.publicUrl ? ` href="${esc(data.publicUrl)}"` : ' hidden'}>View public profile</a>
      </form>`;
    const form = document.getElementById('profileSettings');
    const fields = form.elements;
    fields.bio.value = data.bio;
    fields.public.checked = data.public;
    fields.showStatistics.checked = data.showStatistics;
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = form.querySelector('button');
      button.disabled = true;
      try {
        const saved = await api('/api/account/profile', {
          method: 'PATCH', body: JSON.stringify({ bio: fields.bio.value, public: fields.public.checked, showStatistics: fields.showStatistics.checked }),
        });
        const link = document.getElementById('openPublicProfile');
        link.hidden = !saved.publicUrl;
        if (saved.publicUrl) link.href = saved.publicUrl;
        else link.removeAttribute('href');
        toast('Profile settings saved.');
      } catch (error) {
        toast(error.message, 'err');
      } finally {
        button.disabled = false;
      }
    });
  }

  const render = {
    activity: ({ events }) => events.length ? rows(events.map((event) => {
      const title = esc(event.title);
      return `<div><b>${activityLabels[event.kind]}</b> · ${event.kind === 'win' ? `<a href="/verify/${event.giveawayId}">${title}</a>` : title}</div>${date(event.at)}`;
    })) : '<p>No recent activity.</p>',
    points: ({ balance, transactions }) => `<p>Current balance <b>${number.format(balance)} points</b></p>` +
      (transactions.length ? rows(transactions.map((entry) => {
        const known = entry.before !== null && entry.after !== null;
        const amount = known ? entry.after - entry.before : entry.delta;
        return `<div><b>${esc(entry.reason.replaceAll('-', ' '))}</b>${date(entry.ts)}</div>
          <div>${signed.format(amount)} points<br><small>${known ? `Balance ${number.format(entry.before)} → ${number.format(entry.after)}` : 'Recorded change · historical entry'}</small></div>`;
      })) : '<p>No point transactions yet.</p>'),
    achievements: (data) => `${ranks(data)}<p>Levels grow with giveaway entries and qualifying chat days.</p>${badges(data.achievements)}`,
  };

  async function loadAccount() {
    await ready;
    if (!S.app?.me) return;
    nav.hidden = false;
    const current = Object.hasOwn(pages, page) ? page : 'profile';
    nav.querySelector(`a[href="/account/${current}"]`).setAttribute('aria-current', 'page');
    if (current === 'profile') return;
    document.getElementById('accountOverview').hidden = true;
    if (current === 'notifications') {
      document.getElementById('accountIntro').hidden = true;
      document.getElementById('accountInbox').hidden = false;
      return;
    }
    document.getElementById('accountPanel').hidden = false;
    document.getElementById('accountHeading').textContent = pages[current];
    try {
      const data = await api('/api/account/' + (current === 'settings' ? 'profile' : current));
      if (current === 'settings') settings(data);
      else content.innerHTML = render[current](data);
    } catch (error) {
      content.textContent = error.message;
    } finally { content.setAttribute('aria-busy', 'false'); }
  }

  async function loadPublicProfile() {
    try {
      const data = await api('/api' + path);
      const stats = data.statistics;
      publicCard.innerHTML = `<div class="prof-head">${avatar(data.username, data.avatar)}
        <div><h1 class="panel-title">${esc(data.username)}</h1><p>Joined ${date(data.createdAt)}</p></div></div>
        ${data.bio ? `<p class="profile-bio">${esc(data.bio)}</p>` : ''}
        ${stats ? `${ranks(stats)}<p>${number.format(stats.entries)} entries · ${number.format(stats.wins)} wins</p><h2 class="panel-title">Achievements</h2>${badges(stats.achievements)}` : ''}
        <p><a class="link-arrow" href="/report?profile=${encodeURIComponent(path.split('/').at(-1))}">Report this profile</a></p>`;
    } catch {
      publicCard.innerHTML = '<h1 class="panel-title">Profile unavailable</h1>';
    } finally { publicCard.setAttribute('aria-busy', 'false'); }
  }

  if (nav) loadAccount();
  if (publicCard) loadPublicProfile();
})();
