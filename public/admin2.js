'use strict';
(() => {
  const { api, toast, esc, num, when, fail, $, $$, debounce, copy, LOADERS } = window.ADM;
  const isOwner = () => window.ADM.me?.role === 'owner';
  const statPill = { pending: 'warn', claimed: 'good', paid: 'good', expired: 'bad', none: '' };
  const header = () => ({ ...(window.ADM.token ? { 'X-Admin-Token': window.ADM.token } : {}) });
  const dt = (ms) => (ms ? new Date(ms).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '–');

  /* ================= claims, entries, blocklist ================= */
  async function loadClaims() {
    const [{ claims }, { giveaways }, { blocked }] = await Promise.all([api('/api/admin/claims'), api('/api/admin/giveaways'), api('/api/admin/blocked')]);
    $('#claimList').innerHTML = claims.length ? claims.map((c) => `<div class="arow"><div><b>#${c.id} ${esc(c.title)}</b> <span class="pill ${statPill[c.status] || ''}">${esc(c.status)}</span>
      <small>${esc(c.prize)} · winner <b>${esc(c.winner || '–')}</b> · drawn ${dt(c.drawnAt)}${c.status === 'pending' || c.status === 'claimed' ? ` · claim by ${dt(c.deadline)}` : ''}${c.rerolls ? ` · ${c.rerolls} re-roll${c.rerolls > 1 ? 's' : ''}` : ''}</small>
      ${c.details ? `<small>Payout details: <b>${esc(c.details)}</b></small>` : ''}${c.paidNote ? `<small>Paid: ${esc(c.paidNote)} · ${dt(c.paidAt)}</small>` : ''}</div>
      <div class="acts">${c.status !== 'paid' ? `<button class="btn btn-primary btn-sm" data-paid="${c.id}">Mark paid</button><button class="btn btn-ghost btn-sm" data-reroll="${c.id}">Re-roll</button>` : `<a class="btn btn-ghost btn-sm" href="/verify/${c.id}" target="_blank" rel="noopener">Proof</a>`}</div></div>`).join('')
      : '<div class="empty">No drawn giveaways yet.</div>';
    $$('[data-paid]').forEach((b) => (b.onclick = async () => { const note = prompt('Payment note (optional, for example a transaction id):', ''); if (note === null) return; try { await api(`/api/admin/claims/${b.dataset.paid}/paid`, 'POST', { note }); toast('Marked as paid'); loadClaims(); } catch (e) { fail(e); } }));
    $$('[data-reroll]').forEach((b) => (b.onclick = async () => {
      const reason = prompt('Why re-roll? This is shown in the public proof.', 'The winner did not respond in time'); if (reason === null) return;
      try { const r = await api(`/api/admin/giveaways/${b.dataset.reroll}/reroll`, 'POST', { reason }); toast(`New winner: ${r.winner}`); loadClaims(); } catch (e) { fail(e); }
    }));
    $('#entGa').innerHTML = giveaways.map((g) => `<option value="${g.id}" data-open="${g.status === 'open'}">#${g.id} ${esc(g.title)} (${g.status})</option>`).join('') || '<option value="">No giveaways</option>';
    renderBlocked(blocked);
  }
  function renderBlocked(list) {
    $('#blkList').innerHTML = list.length ? list.map((b) => `<div class="arow"><div><b>${esc(b.username)}</b> <span class="pill ${b.source === 'kick' ? 'warn' : ''}">${esc(b.source)}</span><small>${esc(b.reason || 'no reason')} · ${dt(b.created_at)}${b.expires_at ? ` · until ${dt(b.expires_at)}` : ''}</small></div><button class="btn btn-ghost btn-sm" data-unblock="${b.id}">Unblock</button></div>`).join('') : '<div class="empty">Nobody is blocked.</div>';
    $$('[data-unblock]').forEach((b) => (b.onclick = async () => { try { await api('/api/admin/blocked/' + b.dataset.unblock, 'DELETE'); loadClaims(); } catch (e) { fail(e); } }));
  }
  $('#blkForm').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/admin/blocked', 'POST', { username: $('#blkName').value.trim(), reason: $('#blkWhy').value }); e.target.reset(); toast('Blocked'); loadClaims(); } catch (err) { fail(err); } };
  $('#entLoad').onclick = async () => {
    const id = $('#entGa').value; if (!id) return;
    try {
      const open = $('#entGa').selectedOptions[0].dataset.open === 'true';
      const d = await api(`/api/admin/giveaways/${id}/entries`);
      $('#entList').innerHTML = (d.suspicious ? `<div class="notice-box">${d.suspicious} shared network${d.suspicious > 1 ? 's' : ''} found. Shared networks are common at home or in cafes, so review before excluding.</div>` : '') +
        (d.entries.map((e) => `<div class="arow"><div><b>${esc(e.username)}</b> <span class="pill">${esc(e.source)}</span>${e.cluster > 1 ? ` <span class="pill warn">network ${esc(e.network)} ×${e.cluster}</span>` : ''}${e.newAccount ? ' <span class="pill warn">new account</span>' : ''}${e.blocked ? ' <span class="pill bad">blocked</span>' : ''}${e.excluded ? ` <span class="pill bad">excluded${e.reason ? ': ' + esc(e.reason) : ''}</span>` : ''}<small>${dt(e.at)}</small></div>
          ${open ? (e.excluded ? `<button class="btn btn-ghost btn-sm" data-restore="${e.id}">Restore</button>` : `<button class="btn btn-ghost btn-sm" data-exclude="${e.id}">Exclude</button>`) : ''}</div>`).join('') || '<div class="empty">No entries.</div>');
      $$('[data-exclude]').forEach((b) => (b.onclick = async () => { const why = prompt('Reason (kept for the record):', 'Shared network'); if (why === null) return; try { await api(`/api/admin/entries/${b.dataset.exclude}/exclude`, 'POST', { reason: why }); $('#entLoad').click(); } catch (e) { fail(e); } }));
      $$('[data-restore]').forEach((b) => (b.onclick = async () => { try { await api(`/api/admin/entries/${b.dataset.restore}/restore`, 'POST', {}); $('#entLoad').click(); } catch (e) { fail(e); } }));
    } catch (e) { fail(e); }
  };
  LOADERS.claims = loadClaims;

  /* ================= hunts, big wins, predictions ================= */
  let manageId = null;
  const up = async (file, url) => { if (file) { if (file.size > 1.5 * 1024 * 1024) throw new Error('File is too large (max 1.5 MB)'); return (await api('/api/admin/upload', 'POST', { data: await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(file); }) })).path; } return url || ''; };
  async function loadCatalog() {
    const { providers, slots } = await api('/api/admin/catalog');
    $('#slProv').innerHTML = '<option value="">(none)</option>' + providers.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    let dl = document.getElementById('slotNames'); if (!dl) { dl = document.createElement('datalist'); dl.id = 'slotNames'; document.body.appendChild(dl); } dl.innerHTML = slots.map((x) => `<option value="${esc(x.name)}"></option>`).join('');
    $('#provList').innerHTML = providers.length ? providers.map((p) => `<div class="arow"><div style="display:flex;gap:10px;align-items:center">${p.logo ? `<img src="${esc(p.logo)}" alt="" style="height:28px;max-width:90px;object-fit:contain">` : ''}<b>${esc(p.name)}</b></div><button class="btn btn-ghost btn-sm" data-pvdel="${p.id}">Delete</button></div>`).join('') : '<div class="empty">No providers yet.</div>';
    $('#slotList').innerHTML = slots.length ? slots.map((x) => `<div class="arow"><div style="display:flex;gap:10px;align-items:center"><img src="${esc(x.coverUrl)}" alt="" style="width:34px;height:46px;object-fit:cover;border-radius:6px"><div><b>${esc(x.name)}</b><small>${esc(x.provider || 'no provider')}${x.rtp != null ? ' · RTP ' + num(x.rtp) + '%' : ''}${x.volatility ? ' · ' + esc(x.volatility) : ''}</small></div></div><button class="btn btn-ghost btn-sm" data-sldel="${x.id}">Delete</button></div>`).join('') : '<div class="empty">No slots yet.</div>';
    $$('[data-pvdel]').forEach((b) => (b.onclick = async () => { try { await api('/api/admin/providers/' + b.dataset.pvdel, 'DELETE'); loadCatalog(); } catch (e) { fail(e); } }));
    $$('[data-sldel]').forEach((b) => (b.onclick = async () => { try { await api('/api/admin/slots/' + b.dataset.sldel, 'DELETE'); loadCatalog(); } catch (e) { fail(e); } }));
  }
  $('#provForm').onsubmit = async (e) => { e.preventDefault(); try { const logo = await up($('#pvFile').files[0], $('#pvLogo').value.trim()); await api('/api/admin/providers', 'POST', { name: $('#pvName').value, color: $('#pvColor').value, logo }); e.target.reset(); toast('Provider saved'); loadCatalog(); } catch (err) { fail(err); } };
  $('#slotForm').onsubmit = async (e) => { e.preventDefault(); try { const cover = await up($('#slFile').files[0], $('#slCover').value.trim()); await api('/api/admin/slots', 'POST', { name: $('#slName').value, providerId: $('#slProv').value, rtp: $('#slRtp').value, volatility: $('#slVol').value, maxWin: $('#slMax').value, cover }); e.target.reset(); toast('Slot saved'); loadHunts(); } catch (err) { fail(err); } };
  async function loadHunts() {
    loadCatalog().catch(fail);
    const { hunts } = await api('/api/admin/hunts');
    $('#huntList').innerHTML = hunts.length ? hunts.map((h) => `<div class="arow"><div><b>${esc(h.title)}</b> <span class="pill ${h.status === 'active' ? 'good' : ''}">${h.status}</span><small>${h.stats.opened}/${h.stats.count} opened · won ${esc(h.currency)}${num(h.stats.wins)} · avg ${h.stats.avgX}x${h.stats.breakEvenX != null ? ` · break-even ${h.stats.breakEvenX}x` : ''}</small></div>
      <div class="acts"><button class="btn btn-primary btn-sm" data-manage="${h.id}">Manage</button><button class="btn btn-ghost btn-sm" data-hstate="${h.id}" data-to="${h.status === 'active' ? 'finished' : 'active'}">${h.status === 'active' ? 'Finish' : 'Reopen'}</button><button class="btn btn-ghost btn-sm" data-hdel="${h.id}">Delete</button></div></div>`).join('') : '<div class="empty">No hunts yet.</div>';
    $$('[data-manage]').forEach((b) => (b.onclick = () => { manageId = Number(b.dataset.manage); renderManage(hunts.find((h) => h.id === manageId)); }));
    $$('[data-hstate]').forEach((b) => (b.onclick = async () => { try { await api('/api/admin/hunts/' + b.dataset.hstate, 'PUT', { status: b.dataset.to }); loadHunts(); } catch (e) { fail(e); } }));
    $$('[data-hdel]').forEach((b) => (b.onclick = async () => { if (!confirm('Delete this hunt and all its bonuses?')) return; try { await api('/api/admin/hunts/' + b.dataset.hdel, 'DELETE'); $('#huntManage').hidden = true; loadHunts(); } catch (e) { fail(e); } }));
    if (manageId) { const h = hunts.find((x) => x.id === manageId); if (h) renderManage(h); }
    const wins = await fetch('/api/big-wins?sort=recent&limit=30').then((r) => r.json());
    $('#winList2').innerHTML = wins.wins.length ? wins.wins.map((w) => `<div class="arow"><div><b>${esc(w.game)}</b> <span class="pill good">${num(w.multiplier)}x</span><small>$${num(w.bet)} → $${num(w.win)} · ${esc(w.date)}</small></div><button class="btn btn-ghost btn-sm" data-wdel="${w.id}">Delete</button></div>`).join('') : '<div class="empty">No big wins yet.</div>';
    $$('[data-wdel]').forEach((b) => (b.onclick = async () => { try { await api('/api/admin/big-wins/' + b.dataset.wdel, 'DELETE'); loadHunts(); } catch (e) { fail(e); } }));
    const { predictions } = await api('/api/admin/predictions');
    $('#predList').innerHTML = predictions.length ? predictions.map((p) => `<div class="arow"><div><b>${esc(p.title)}</b> <span class="pill ${p.status === 'open' ? 'good' : p.status === 'resolved' ? '' : 'warn'}">${p.status}</span><small>${p.entries} guesses · closes ${dt(p.closesAt)} · prizes ${p.prizes.join(', ')}${p.status === 'resolved' ? ` · answer ${num(p.answer)}` : ''}</small></div>
      <div class="acts">${p.status !== 'resolved' ? `<button class="btn btn-primary btn-sm" data-resolve="${p.id}">Resolve</button>` : ''}${p.status === 'open' ? `<button class="btn btn-ghost btn-sm" data-pclose="${p.id}">Close</button>` : ''}${p.status !== 'resolved' ? `<button class="btn btn-ghost btn-sm" data-pdel="${p.id}">Delete</button>` : ''}</div></div>`).join('') : '<div class="empty">No predictions yet.</div>';
    $$('[data-resolve]').forEach((b) => (b.onclick = async () => { const a = prompt('The real result (a number):'); if (a === null || a === '') return; try { const r = await api(`/api/admin/predictions/${b.dataset.resolve}/resolve`, 'POST', { answer: Number(a) }); toast(r.winners.length ? `Winner: ${r.winners[0].username}` : 'No guesses'); loadHunts(); } catch (e) { fail(e); } }));
    $$('[data-pclose]').forEach((b) => (b.onclick = async () => { try { await api(`/api/admin/predictions/${b.dataset.pclose}/close`, 'POST', {}); loadHunts(); } catch (e) { fail(e); } }));
    $$('[data-pdel]').forEach((b) => (b.onclick = async () => { if (!confirm('Delete this prediction?')) return; try { await api('/api/admin/predictions/' + b.dataset.pdel, 'DELETE'); loadHunts(); } catch (e) { fail(e); } }));
  }
  function renderManage(h) {
    if (!h) return; const box = $('#huntManage'); box.hidden = false;
    box.innerHTML = `<h3>Manage: ${esc(h.title)}</h3><p>The first unopened bonus is shown as “now playing” unless you pick another. Slot covers come from the catalog below (matched by name). Rows with a win count towards the stats shown on the site and in the overlay.</p>
      <div class="scroll"><table class="tbl wide"><tr><th>#</th><th>Game</th><th>Bet</th><th>Win</th><th>x</th><th></th></tr>${h.bonuses.map((b) => `<tr data-b="${b.id}"><td>${b.pos}</td><td><div style="display:flex;gap:8px;align-items:center"><img src="${esc(b.cover)}" alt="" style="width:30px;height:40px;object-fit:cover;border-radius:5px">${b.id === h.current ? '<span class="pill good">now</span>' : ''}<input type="text" value="${esc(b.game)}" data-f="game" style="width:170px" list="slotNames"></div></td><td><input type="number" step="any" value="${b.bet}" data-f="bet" style="width:90px"></td><td><input type="number" step="any" value="${b.win ?? ''}" data-f="win" style="width:100px" placeholder="not opened"></td><td>${b.x ?? '–'}</td>
        <td class="inl"><button class="btn btn-primary btn-sm" data-bsave>Save</button>${b.win != null ? '<button class="btn btn-ghost btn-sm" data-bpin>Pin to big wins</button>' : (b.id !== h.current ? '<button class="btn btn-ghost btn-sm" data-bcur>Set as now playing</button>' : '')}<button class="btn btn-ghost btn-sm" data-bdel>×</button></td></tr>`).join('')}</table></div>
      <form class="form" id="addBonuses" style="margin-top:14px"><label>Add bonuses (one per line: Game, bet, optional win)<textarea id="bLines" placeholder="Gates of Olympus, 10&#10;Sweet Bonanza, 10, 450"></textarea></label><button class="btn btn-primary">Add</button></form>`;
    $$('tr[data-b]', box).forEach((tr) => {
      const id = tr.dataset.b; const val = (f) => tr.querySelector(`[data-f=${f}]`).value;
      tr.querySelector('[data-bsave]').onclick = async () => { try { await api('/api/admin/hunt-bonuses/' + id, 'PUT', { game: val('game'), bet: Number(val('bet')), win: val('win') }); toast('Saved'); loadHunts(); } catch (e) { fail(e); } };
      tr.querySelector('[data-bpin]')?.addEventListener('click', async () => { try { await api(`/api/admin/hunt-bonuses/${id}/pin`, 'POST', {}); toast('Pinned to the big wins board'); loadHunts(); } catch (e) { fail(e); } });
      tr.querySelector('[data-bcur]')?.addEventListener('click', async () => { try { await api(`/api/admin/hunt-bonuses/${id}/current`, 'POST', {}); toast('Now playing updated'); loadHunts(); } catch (e) { fail(e); } });
      tr.querySelector('[data-bdel]').onclick = async () => { try { await api('/api/admin/hunt-bonuses/' + id, 'DELETE'); loadHunts(); } catch (e) { fail(e); } };
    });
    $('#addBonuses').onsubmit = async (e) => { e.preventDefault(); try { const r = await api(`/api/admin/hunts/${h.id}/bonuses`, 'POST', { lines: $('#bLines').value }); toast(`Added ${r.added} bonuses`); loadHunts(); } catch (err) { fail(err); } };
  }
  $('#huntForm').onsubmit = async (e) => { e.preventDefault(); try { const r = await api('/api/admin/hunts', 'POST', { title: $('#hTitle').value, startBalance: Number($('#hStart').value), currency: $('#hCur').value, notes: $('#hNotes').value }); manageId = r.id; e.target.reset(); $('#hCur').value = '$'; toast('Hunt started'); loadHunts(); } catch (err) { fail(err); } };
  $('#winForm').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/admin/big-wins', 'POST', { game: $('#wGame').value, bet: Number($('#wBet').value), win: Number($('#wWin').value), date: $('#wDate').value, clipUrl: $('#wClip').value }); e.target.reset(); toast('Added'); loadHunts(); } catch (err) { fail(err); } };
  $('#predForm').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/admin/predictions', 'POST', { title: $('#pTitle').value, description: $('#pDesc').value, unit: $('#pUnit').value, closesAt: new Date($('#pClose').value).getTime(), prizes: $('#pPrizes').value }); e.target.reset(); $('#pPrizes').value = '500, 250, 100'; toast('Prediction created'); loadHunts(); } catch (err) { fail(err); } };
  LOADERS.hunts = loadHunts;

  /* ================= shop + channel rewards ================= */
  let editItem = null, shopCache = [];
  const resetItem = () => { editItem = null; $('#shopForm').reset(); $('#sActive').checked = true; $('#shopFormTitle').textContent = 'Add reward'; $('#sCancelItem').hidden = true; };
  async function loadShop() {
    const d = await api('/api/admin/shop'); shopCache = d.items;
    $('#shopItems').innerHTML = d.items.length ? d.items.map((i) => `<div class="arow"><div><b>${esc(i.name)}</b> <span class="pill ${i.active ? 'good' : 'bad'}">${i.active ? 'visible' : 'hidden'}</span><small>${num(i.cost)} pts · stock ${i.stock ?? '∞'} · ${i.per_user ? 'max ' + i.per_user + ' each' : 'no limit'}</small></div><div class="acts"><button class="btn btn-ghost btn-sm" data-iedit="${i.id}">Edit</button><button class="btn btn-ghost btn-sm" data-idel="${i.id}">Delete</button></div></div>`).join('') : '<div class="empty">No rewards yet.</div>';
    $$('[data-iedit]').forEach((b) => (b.onclick = () => { const i = shopCache.find((x) => x.id === Number(b.dataset.iedit)); editItem = i.id; $('#sName').value = i.name; $('#sCost').value = i.cost; $('#sDesc').value = i.description; $('#sStock').value = i.stock ?? ''; $('#sPer').value = i.per_user; $('#sActive').checked = !!i.active; $('#shopFormTitle').textContent = 'Edit: ' + i.name; $('#sCancelItem').hidden = false; window.scrollTo({ top: 0, behavior: 'smooth' }); }));
    $$('[data-idel]').forEach((b) => (b.onclick = async () => { if (!confirm('Delete this reward? Rewards with orders are hidden instead.')) return; try { await api('/api/admin/shop/items/' + b.dataset.idel, 'DELETE'); loadShop(); } catch (e) { fail(e); } }));
    $('#shopOrders').innerHTML = d.orders.length ? d.orders.map((o) => `<div class="arow"><div><b>${esc(o.item)}</b> <span class="pill ${o.status === 'pending' ? 'warn' : o.status === 'fulfilled' ? 'good' : ''}">${o.status}</span><small>${esc(o.username)} · ${num(o.cost)} pts · ${dt(o.created_at)}${o.note ? ' · ' + esc(o.note) : ''}</small></div>
      ${o.status === 'pending' ? `<div class="acts"><button class="btn btn-primary btn-sm" data-ofil="${o.id}">Fulfil</button><button class="btn btn-ghost btn-sm" data-oref="${o.id}">Refund</button></div>` : ''}</div>`).join('') : '<div class="empty">No orders yet.</div>';
    $$('[data-ofil], [data-oref]').forEach((b) => (b.onclick = async () => { const act = b.dataset.ofil ? 'fulfil' : 'refund'; const note = prompt(act === 'fulfil' ? 'Note for your records (optional):' : 'Reason (optional):', ''); if (note === null) return; try { await api(`/api/admin/shop/orders/${b.dataset.ofil || b.dataset.oref}/${act}`, 'POST', { note }); loadShop(); } catch (e) { fail(e); } }));
    $('#rewardsWrap').hidden = !isOwner();
    if (isOwner()) { const r = await api('/api/admin/rewards-map'); $('#rewardsText').value = Object.entries(r.map).map(([t, p]) => `${t} = ${p}`).join('\n'); $('#rewardsRecent').innerHTML = r.recent.length ? r.recent.map((x) => `<div class="arow"><div><b>${esc(x.title)}</b> <span class="pill">${esc(x.status)}</span><small>${esc(x.username)} · ${x.points ? '+' + x.points + ' pts' : 'no points'} · ${dt(x.ts)}</small></div></div>`).join('') : '<div class="empty">No channel reward redemptions yet.</div>'; }
  }
  $('#shopForm').onsubmit = async (e) => {
    e.preventDefault();
    const body = { name: $('#sName').value, cost: Number($('#sCost').value), description: $('#sDesc').value, stock: $('#sStock').value, perUser: Number($('#sPer').value) || 0, active: $('#sActive').checked };
    try { if (editItem) await api('/api/admin/shop/items/' + editItem, 'PUT', body); else await api('/api/admin/shop/items', 'POST', body); toast('Saved'); resetItem(); loadShop(); } catch (err) { fail(err); }
  };
  $('#sCancelItem').onclick = resetItem;
  $('#rewardsForm').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/admin/rewards-map', 'PUT', { text: $('#rewardsText').value }); toast('Saved'); } catch (err) { fail(err); } };
  LOADERS.shop = loadShop;

  /* ================= live, notifications, bot, overlays ================= */
  const EVENTS = { live: 'Stream goes live', giveaway_new: 'New giveaway', giveaway_winner: 'Winner drawn', claim_expired: 'Prize not claimed', reroll: 'Re-roll', prediction: 'Prediction result', hunt: 'Bonus hunt finished' };
  const CMDS = { points: '!points', leaderboard: '!leaderboard', giveaway: '!giveaway', wager: '!wager', hunt: '!hunt' };
  const ANN = { live: 'Stream goes live', giveaway_new: 'New giveaway', giveaway_ending: '5 minutes before the draw', giveaway_winner: 'Winner drawn' };
  const checks = (map, state, name) => Object.entries(map).map(([k, l]) => `<label><input type="checkbox" data-${name}="${k}" ${state[k] ? 'checked' : ''}> ${l}</label>`).join('');
  async function loadLive() {
    const [lv, nt, bt] = await Promise.all([api('/api/admin/live'), api('/api/admin/notify'), api('/api/admin/bot')]);
    const l = lv.live;
    $('#liveStatus').innerHTML = `<h3>Stream status</h3><div class="kpis" style="margin-top:12px"><div class="kpi"><b>${l.live ? 'LIVE' : 'Offline'}</b><span>${esc(l.title || '–')}</span><small>${l.category ? esc(l.category) : ''}</small></div><div class="kpi"><b>${num(l.viewers || 0)}</b><span>Viewers</span></div><div class="kpi"><b>${lv.connected ? 'Connected' : 'Not connected'}</b><span>Kick channel</span></div><div class="kpi"><b>${l.updatedAt ? dt(l.updatedAt) : '–'}</b><span>Last update</span></div></div>${lv.pollError ? `<div class="notice-box">Status poll error: ${esc(lv.pollError)}</div>` : ''}`;
    $('#nDiscord').placeholder = nt.discordSet ? 'Saved (hidden). Paste a new URL to replace it' : 'https://discord.com/api/webhooks/...'; $('#nTgToken').placeholder = nt.telegramSet ? 'Saved (hidden)' : ''; $('#nTgChat').value = nt.telegramChat;
    $('#nEvents').innerHTML = checks(EVENTS, nt.events, 'ev'); $('#nStatus').textContent = nt.lastError ? `Last error: ${nt.lastError}` : (nt.discordSet || nt.telegramSet ? 'Notifications are configured.' : 'No destination configured yet.');
    const c = bt.cfg; $('#bEnabled').checked = c.enabled; $('#bPrefix').value = c.prefix; $('#bType').value = c.type; $('#bCmds').innerHTML = checks(CMDS, c.commands, 'cmd'); $('#bAnn').innerHTML = checks(ANN, c.announce, 'ann');
    $('#botWarn').innerHTML = !bt.connected ? '<div class="notice-box">Connect the Kick channel first (Channel &amp; points tab).</div>' : !bt.canWrite ? '<div class="notice-box"><b>The chat permission is missing.</b> Click “Reconnect channel” in the Channel &amp; points tab to grant it.</div>' : '';
    $('#bStatus').textContent = bt.lastError ? `Last bot error: ${bt.lastError}` : '';
    $('#overlayList').innerHTML = [['leaderboard', 'Leaderboard (top 5)', '&count=5'], ['giveaway', 'Giveaway countdown', ''], ['winner', 'Latest winner', ''], ['hunt', 'Bonus hunt tracker (with covers)', ''], ['slot', 'Now playing: current slot only', ''], ['live', 'Live status', ''], ['points', 'Top points', '&count=5']].map(([k, l, x]) => {
      const u = `${location.origin}/overlay?o=${k}${x}`; return `<div class="arow"><div><b>${l}</b><small class="mono">${esc(u)}</small></div><div class="acts"><button class="btn btn-ghost btn-sm" data-ovc="${esc(u)}">Copy link</button><a class="btn btn-ghost btn-sm" href="${esc(u)}" target="_blank" rel="noopener">Preview</a></div></div>`; }).join('');
    $$('[data-ovc]').forEach((b) => (b.onclick = () => copy(b.dataset.ovc)));
  }
  $('#notifyForm').onsubmit = async (e) => {
    e.preventDefault(); const events = {}; $$('[data-ev]').forEach((i) => (events[i.dataset.ev] = i.checked));
    try { await api('/api/admin/notify', 'PUT', { discordUrl: $('#nDiscord').value.trim(), telegramToken: $('#nTgToken').value.trim(), telegramChat: $('#nTgChat').value.trim(), events }); $('#nDiscord').value = ''; $('#nTgToken').value = ''; toast('Saved'); loadLive(); } catch (err) { fail(err); }
  };
  $('#nTest').onclick = async () => { try { const r = await api('/api/admin/notify/test', 'POST', {}); toast(r.ok ? `Test sent to ${r.targets} destination${r.targets === 1 ? '' : 's'}` : `Test failed: ${r.error || 'no destination configured'}`, r.ok ? 'ok' : 'err'); } catch (e) { fail(e); } };
  $('#nClearD').onclick = async () => { try { await api('/api/admin/notify', 'PUT', { clearDiscord: true }); loadLive(); } catch (e) { fail(e); } };
  $('#nClearT').onclick = async () => { try { await api('/api/admin/notify', 'PUT', { clearTelegram: true }); loadLive(); } catch (e) { fail(e); } };
  $('#botForm').onsubmit = async (e) => {
    e.preventDefault(); const commands = {}, announce = {}; $$('[data-cmd]').forEach((i) => (commands[i.dataset.cmd] = i.checked)); $$('[data-ann]').forEach((i) => (announce[i.dataset.ann] = i.checked));
    try { await api('/api/admin/bot', 'PUT', { enabled: $('#bEnabled').checked, prefix: $('#bPrefix').value, type: $('#bType').value, commands, announce }); toast('Bot settings saved'); loadLive(); } catch (err) { fail(err); }
  };
  $('#bTest').onclick = async () => { try { const r = await api('/api/admin/bot/say', 'POST', { text: 'Bot test message: everything works!' }); toast(r.ok ? 'Message sent to chat' : `Failed: ${r.error}`, r.ok ? 'ok' : 'err'); } catch (e) { fail(e); } };
  LOADERS.live = loadLive;

  /* ================= team, security, health, backups, audit ================= */
  async function loadTeam() {
    const [team, safe, tiers, health, bk, audit] = await Promise.all([api('/api/admin/team'), api('/api/admin/safety'), api('/api/admin/tiers'), api('/api/admin/health'), api('/api/admin/backups'), api('/api/admin/audit')]);
    $('#teamList').innerHTML = team.team.length ? team.team.map((t) => `<div class="arow"><div><b>${esc(t.username)}</b> <span class="pill ${t.role === 'owner' ? 'warn' : ''}">${t.role}</span> ${t.totp ? '<span class="pill good">2FA</span>' : '<span class="pill bad">no 2FA</span>'}<small>last sign-in ${t.last_login ? dt(t.last_login) : 'never'}</small></div>
      <div class="acts"><button class="btn btn-ghost btn-sm" data-tpw="${t.id}">New password</button>${t.totp ? `<button class="btn btn-ghost btn-sm" data-t2="${t.id}">Reset 2FA</button>` : ''}<button class="btn btn-ghost btn-sm" data-tdel="${t.id}">Remove</button></div></div>`).join('') : '<div class="empty">No accounts yet. Add yourself as an owner, then sign in with the account instead of the token.</div>';
    $$('[data-tpw]').forEach((b) => (b.onclick = async () => { const p = prompt('New password (10+ characters):'); if (!p) return; try { await api(`/api/admin/team/${b.dataset.tpw}/password`, 'POST', { password: p }); toast('Password changed'); } catch (e) { fail(e); } }));
    $$('[data-t2]').forEach((b) => (b.onclick = async () => { if (!confirm('Turn off 2FA for this person?')) return; try { await api(`/api/admin/team/${b.dataset.t2}/disable-2fa`, 'POST', {}); toast('2FA reset; all sessions for this account were revoked'); loadTeam(); } catch (e) { fail(e); } }));
    $$('[data-tdel]').forEach((b) => (b.onclick = async () => { if (!confirm('Remove this person?')) return; try { await api('/api/admin/team/' + b.dataset.tdel, 'DELETE'); loadTeam(); } catch (e) { fail(e); } }));
    renderMine();
    $('#saAge').checked = safe.ageGate; $('#saReality').value = safe.realityMinutes; $('#saCountries').value = safe.restrictedCountries.join(', '); $('#saLinks').value = safe.helpLinks.map((l) => `${l.label} | ${l.url}`).join('\n'); $('#saClaim').value = safe.claimDays; $('#saKeep').value = safe.backupKeep; $('#saAuto').checked = safe.autoReroll;
    $('#tierText').value = tiers.tiers.map((t) => `${t.name}, ${t.min}, ${t.weight}`).join('\n');
    const h = health; $('#healthBox').innerHTML = `<div class="rank">${[
      ['Uptime', `${Math.floor(h.uptimeSec / 3600)}h ${Math.floor((h.uptimeSec % 3600) / 60)}m`], ['Database', `${(h.dbBytes / 1048576).toFixed(1)} MB`], ['Last backup', h.lastBackupAt ? dt(h.lastBackupAt) : 'never'],
      ['Kick channel', h.channelConnected ? 'connected' : 'NOT connected'], ['Last webhook', h.lastWebhookAt ? dt(h.lastWebhookAt) : 'none yet'], ['Sync errors', h.syncErrors.length ? h.syncErrors.map((e) => e.name).join(', ') : 'none'],
      ['Pending links', h.pendingLinks], ['Prizes awaiting action', h.pendingClaims], ['Expired claims', h.expiredClaims], ['Owner accounts', h.ownerAccounts]].map(([k, v]) => `<div><span>${k}</span><b>${esc(v)}</b></div>`).join('')}</div>`;
    $('#bkList').innerHTML = bk.backups.length ? bk.backups.map((b) => `<div class="arow"><div><b class="mono">${esc(b.name)}</b><small>${(b.size / 1048576).toFixed(2)} MB · ${dt(b.at)}</small></div><button class="btn btn-ghost btn-sm" data-bkdl="${esc(b.name)}">Download</button></div>`).join('') : '<div class="empty">No backups yet.</div>';
    $$('[data-bkdl]').forEach((b) => (b.onclick = async () => { try { const r = await fetch('/api/admin/backups/' + b.dataset.bkdl, { credentials: 'same-origin', headers: header() }); if (!r.ok) throw new Error('Download failed'); const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = b.dataset.bkdl; a.click(); URL.revokeObjectURL(a.href); } catch (e) { fail(e); } }));
    $('#auditList').innerHTML = audit.audit.length ? audit.audit.map((a) => `<div class="arow"><div><b>${esc(a.actor)}</b> <span class="mono">${esc(a.action)}</span><small>${dt(a.ts)} · status ${a.status ?? ''} · ${esc(a.who || '')}</small></div></div>`).join('') : '<div class="empty">Nothing recorded yet.</div>';
  }
  function renderMine() {
    const me = window.ADM.me; const box = $('#myAcct');
    if (me.via !== 'session') { box.innerHTML = '<p class="panel-sub">You are signed in with the owner token. Create an account on the left and sign in with it to use passwords and two-factor authentication.</p>'; return; }
    box.innerHTML = `<p><b>${esc(me.name)}</b> <span class="pill ${me.totp ? 'good' : 'bad'}">${me.totp ? '2FA on' : '2FA off'}</span></p>
      <div class="acts" style="margin:10px 0"><button class="btn btn-ghost btn-sm" id="revokeOtherSessions">Sign out other sessions</button></div>
      <div id="tfaBox">${me.totp ? '<button class="btn btn-ghost btn-sm" id="tfaOff">Turn off 2FA</button>' : '<button class="btn btn-primary btn-sm" id="tfaOn">Set up 2FA</button>'}</div>
      <form class="form" id="pwForm" style="margin-top:18px"><label>Current password<input type="password" id="pwCur" autocomplete="current-password" required></label><label>New password (10+ characters)<input type="password" id="pwNew" autocomplete="new-password" required></label><button class="btn btn-ghost">Change password</button></form>`;
    $('#revokeOtherSessions')?.addEventListener('click', async () => {
      if (!confirm('Sign out all other sessions for this account? This browser will stay signed in.')) return;
      try { await api('/api/admin/me/sessions/revoke-others', 'POST', {}); toast('Other sessions signed out'); } catch (e) { fail(e); }
    });
    $('#tfaOn')?.addEventListener('click', async () => {
      try {
        const s = await api('/api/admin/me/2fa/setup', 'POST', {});
        $('#tfaBox').innerHTML = `<p class="mono">Add this key to an authenticator app (Google Authenticator, Authy, 1Password…), choosing “enter a setup key”:</p><p><code>${esc(s.secret)}</code> <button class="btn btn-ghost btn-sm" id="tfaCopy">Copy</button></p><form class="input-row" id="tfaForm"><input type="text" id="tfaCode" placeholder="6-digit code" inputmode="numeric" maxlength="8" required><button class="btn btn-primary">Turn on</button></form>`;
        $('#tfaCopy').onclick = () => copy(s.secret);
        $('#tfaForm').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/admin/me/2fa/enable', 'POST', { code: $('#tfaCode').value }); toast('2FA is on'); window.ADM.me.totp = true; loadTeam(); } catch (err) { fail(err); } };
      } catch (e) { fail(e); }
    });
    $('#tfaOff')?.addEventListener('click', async () => { const pw = prompt('Your password:'); const code = pw && prompt('A current 6-digit code:'); if (!pw || !code) return; try { await api('/api/admin/me/2fa/disable', 'POST', { password: pw, code }); window.ADM.me.totp = false; loadTeam(); } catch (e) { fail(e); } });
    $('#pwForm').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/admin/me/password', 'POST', { current: $('#pwCur').value, password: $('#pwNew').value }); toast('Password changed. Sign in again.'); e.target.reset(); setTimeout(() => location.reload(), 500); } catch (err) { fail(err); } };
  }
  $('#teamForm').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/admin/team', 'POST', { username: $('#tUser').value, password: $('#tPass').value, role: $('#tRole').value }); e.target.reset(); toast('Account created'); loadTeam(); } catch (err) { fail(err); } };
  $('#safeForm').onsubmit = async (e) => {
    e.preventDefault();
    const helpLinks = $('#saLinks').value.split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((a) => a[0] && a[1]).map(([label, url]) => ({ label, url }));
    try { await api('/api/admin/safety', 'PUT', { ageGate: $('#saAge').checked, realityMinutes: Number($('#saReality').value) || 0, restrictedCountries: $('#saCountries').value, helpLinks, claimDays: Number($('#saClaim').value) || 7, autoReroll: $('#saAuto').checked, backupKeep: Number($('#saKeep').value) || 14 }); toast('Saved'); } catch (err) { fail(err); }
  };
  $('#tierForm').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/admin/tiers', 'PUT', { text: $('#tierText').value }); toast('Tiers saved'); } catch (err) { fail(err); } };
  $('#bkNow').onclick = async () => { try { const r = await api('/api/admin/backups', 'POST', {}); toast(`Backup created: ${r.name}`); loadTeam(); } catch (e) { fail(e); } };
  LOADERS.team = loadTeam;

  // the page may have restored one of these tabs before this file registered its loaders
  const cur = sessionStorage.getItem('admTab');
  if (cur && LOADERS[cur] && !$(`[data-pane="${cur}"]`).hidden) Promise.resolve(LOADERS[cur]()).catch(fail);
})();
