(() => {
  'use strict';
  const { api, esc, icon, fmtDate, toast, ready, S } = window.ZV;
  const directory = document.getElementById('partnerDirectory');
  const profile = document.getElementById('partnerProfile');
  const blockText = {
    optout: 'Casino promotions are switched off for your account.',
    region: 'Casino offers are unavailable in your region.',
  };
  const logo = (p) => p.logo
    ? `<img class="partner-logo" src="${esc(p.logo)}" alt="" width="58" height="58" loading="lazy" referrerpolicy="no-referrer">`
    : `<span class="partner-logo partner-monogram" aria-hidden="true">${esc(p.name.slice(0, 2).toUpperCase())}</span>`;
  const date = (time) => `<time datetime="${new Date(time).toISOString()}">${esc(fmtDate(time))}</time>`;
  const codeButton = (code) => code ? `<button class="partner-code" type="button" data-promo-code="${esc(code)}"><span>${esc(code)}</span> Copy code</button>` : '';
  const intro = (text) => `<p class="partner-message">${esc(text)}</p>`;
  const disclosure = '<p class="partner-disclosure">Affiliate links may earn us a commission. Offers are subject to operator terms. 18+ · <a href="/responsible-gambling">Responsible gambling</a></p>';

  function partnerRow(p) {
    const active = p.campaigns[0];
    return `<article class="partner-entry">
      <div class="partner-identity">${logo(p)}<div><h2><a href="/casino/${p.id}">${esc(p.name)}</a></h2>
      ${p.description ? `<p>${esc(p.description)}</p>` : ''}</div></div>
      <div class="partner-entry-offer">
        ${active || p.bonus ? `<b>${esc(active?.title || p.bonus)}</b>` : ''}
        ${p.campaigns.length > 1 ? `<small>${p.campaigns.length} active campaigns</small>` : ''}
        ${codeButton(active?.code || (!active ? p.code : ''))}
      </div>
      <a class="btn btn-glass btn-sm" aria-label="View ${esc(p.name)} profile" href="/casino/${p.id}">View profile ${icon('arrow')}</a>
    </article>`;
  }

  async function loadDirectory() {
    const search = document.getElementById('partnerSearch');
    const notice = document.getElementById('partnerNotice');
    const count = document.getElementById('partnerCount');
    try {
      const { casinos, blocked } = await api('/api/casinos');
      if (blocked) { notice.textContent = blockText[blocked]; directory.replaceChildren(); return; }
      if (new URLSearchParams(location.search).has('blocked')) notice.textContent = 'This offer is unavailable for you.';
      if (!casinos.length) { directory.innerHTML = intro('No partner profiles are available.'); return; }
      function render() {
        const query = search.value.trim().toLowerCase();
        const results = casinos.filter((p) => [p.name, p.code, p.bonus, ...p.campaigns.flatMap((c) => [c.title, c.code])]
          .some((value) => value?.toLowerCase().includes(query)));
        count.textContent = `${results.length} ${results.length === 1 ? 'partner' : 'partners'}`;
        directory.innerHTML = results.length ? results.map(partnerRow).join('') : intro('No partners match this search.');
      }
      document.getElementById('partnerControls').hidden = false;
      search.addEventListener('input', render);
      render();
    } catch { directory.innerHTML = intro('The partner directory is temporarily unavailable.'); }
    finally { directory.setAttribute('aria-busy', 'false'); }
  }

  function campaignCard(c) {
    return `<article class="partner-offer" id="offer-${c.id}">
      <header><h3>${esc(c.title)}</h3>${c.endsAt ? `<p class="partner-meta">Ends ${date(c.endsAt)}</p>` : ''}</header>
      <p>${esc(c.summary)}</p>
      <div class="partner-terms"><h4>Offer terms</h4><p>${esc(c.terms)}</p></div>
      <div class="partner-actions">${codeButton(c.code)}<a class="btn btn-glass btn-sm" href="/go/offer/${c.id}" target="_blank" rel="sponsored noopener noreferrer">Visit operator ${icon('arrow')}</a></div>
    </article>`;
  }

  async function loadProfile() {
    try {
      const id = location.pathname.match(/\/casino\/(\d+)/)?.[1];
      const { casino: p, blocked } = await api('/api/casinos/' + id);
      if (blocked) { profile.innerHTML = intro(blockText[blocked]); return; }
      document.title = p.name + ' | ' + (S.app?.brand || document.title.split(' | ').at(-1));
      const facts = [
        ['Licensing information', p.license], ['Minimum deposit', p.min_deposit], ['Wagering requirement', p.wagering],
        ['Payout timing', p.payout_speed], ['Identity verification', p.kyc], ['Excluded regions', p.restrictedCountries.map(regionName).join(', ')],
        ['Site rating', p.rating > 0 ? Number(p.rating).toFixed(1) + ' / 5' : ''],
      ].filter(([, value]) => value);
      const notes = [
        ['Highlights', p.pros], ['Limitations', p.cons],
      ].filter(([, entries]) => entries.length);
      const wrapped = p.details || notes.length || facts.length || p.terms_url;
      profile.innerHTML = `<header class="partner-profile-head">
        <div class="partner-identity">${logo(p)}<div><h1>${esc(p.name)}</h1>${p.description ? `<p>${esc(p.description)}</p>` : ''}
        ${p.profile_updated_at ? `<p class="partner-meta">Profile updated ${date(p.profile_updated_at)}</p>` : ''}</div></div>
      </header>
      <div class="partner-profile-grid">
        <section class="partner-panel" aria-labelledby="partnerOffersHeading">
          <h2 id="partnerOffersHeading">Current promotions</h2>
          ${p.campaigns.map(campaignCard).join('')}
          ${p.bonus || p.code ? `<article class="partner-offer"><h3>Standard offer</h3>${p.bonus ? `<p>${esc(p.bonus)}</p>` : ''}
          <div class="partner-actions">${codeButton(p.code)}<a class="btn btn-glass btn-sm" href="/go/${p.id}" target="_blank" rel="sponsored noopener noreferrer">Visit operator ${icon('arrow')}</a></div></article>` : ''}
          ${!p.campaigns.length && !p.bonus && !p.code ? `${intro('No promotion is currently listed for this partner.')}
            <a class="btn btn-glass btn-sm" href="/go/${p.id}" target="_blank" rel="sponsored noopener noreferrer">Visit operator ${icon('arrow')}</a>` : ''}
          ${disclosure}
        </section>
        ${wrapped ? `<section class="partner-panel" aria-labelledby="partnerFactsHeading">
          <h2 id="partnerFactsHeading">Operator information</h2>
          ${facts.length ? `<dl class="partner-facts">${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>` : ''}
          ${notes.map(([label, entries]) => `<h3>${label}</h3><ul>${entries.map((note) => `<li>${esc(note)}</li>`).join('')}</ul>`).join('')}
          ${p.details ? `<p class="partner-profile-notes">${esc(p.details)}</p>` : ''}
          ${p.terms_url ? `<a class="link-arrow" href="${esc(p.terms_url)}" target="_blank" rel="noopener noreferrer">Read operator terms ${icon('arrow')}</a>` : ''}
        </section>` : ''}
      </div>`;
      const target = document.getElementById(location.hash.slice(1));
      if (target?.classList.contains('partner-offer')) target.scrollIntoView();
    } catch (error) {
      profile.innerHTML = intro(error.status === 404 ? 'Partner profile not found.' : 'The partner profile is temporarily unavailable.');
    } finally { profile.setAttribute('aria-busy', 'false'); }
  }

  function regionName(code) {
    try { return new Intl.DisplayNames([document.documentElement.lang], { type: 'region' }).of(code); }
    catch { return code; }
  }

  document.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-promo-code]');
    if (!button) return;
    const code = button.dataset.promoCode;
    try { await navigator.clipboard.writeText(code); toast('Code copied.'); }
    catch { toast('Code: ' + code); }
  });
  if (directory) loadDirectory();
  if (profile) ready.then(loadProfile);
})();
