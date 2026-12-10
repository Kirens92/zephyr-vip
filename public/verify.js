(() => {
  'use strict';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const enc = new TextEncoder();
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
  async function hmac(key, msg) {
    const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return hex(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
  }
  const check = (ok, title, detail) => `<div class="check ${ok ? 'pass' : 'fail'}"><span class="icb"><svg class="ic"><use href="/icons.svg#${ok ? 'check' : 'close'}"/></svg></span><div><b>${title}</b><small>${detail}</small></div></div>`;
  /** index of the winner: weighted (ticket over cumulative weights) or plain modulo */
  function pick(h, list, weighted) {
    if (!weighted) return { idx: Number(BigInt('0x' + h) % BigInt(list.length)), ticket: null };
    const total = list.reduce((s, e) => s + (e.w || 1), 0); const ticket = Number(BigInt('0x' + h) % BigInt(total));
    let acc = 0; return { idx: list.findIndex((e) => (acc += e.w || 1) > ticket), ticket };
  }

  (async function () {
    const box = document.getElementById('vbox');
    const id = Number(location.pathname.split('/').pop());
    if (!id) {
      box.innerHTML = '<form class="glass pad input-row" id="f"><input type="number" min="1" id="n" placeholder="Giveaway number" required><button class="btn btn-primary">Verify</button></form>';
      document.getElementById('f').onsubmit = (e) => { e.preventDefault(); location.href = '/verify/' + Number(document.getElementById('n').value); };
      return;
    }
    try {
      const r = await fetch(`/api/giveaways/${id}/proof`); const p = await r.json();
      if (!r.ok) throw new Error(p.error);
      const report = document.getElementById('reportDraw');
      report.href = '/report?giveaway=' + encodeURIComponent(id);
      report.hidden = false;
      document.getElementById('vTitle').textContent = `#${p.id} · ${p.title}`;
      if (p.status === 'open') {
        box.innerHTML = `<div class="glass pad"><h3 class="panel-title">This draw has not happened yet</h3><p class="panel-sub">The seed hash (SHA-256) is already published. After the draw we reveal the seed and you can check that it matches this hash.</p><div class="hash-demo">${esc(p.seedHash)}</div></div>`;
        return;
      }
      if (!p.winner) {
        box.innerHTML = `<div class="glass pad"><h3 class="panel-title">Giveaway cancelled</h3><p class="panel-sub">${esc(p.note || 'No winner.')}</p></div>`;
        return;
      }
      const v2 = p.version === 2; const ents = p.entries; const ids = ents.map((e) => e.k);
      const sorted = ids.every((v, i) => i === 0 || ids[i - 1] < v);
      const c1 = (await sha256(p.serverSeed)) === p.seedHash;
      const eh = await sha256(v2 ? ents.map((e) => `${e.k}:${e.w || 1}`).join(',') : ids.join(','));
      const c2 = eh === p.entriesHash;
      const h = await hmac(p.serverSeed, `${p.id}:${eh}`); const c3 = h === p.hmac;
      const { idx, ticket } = pick(h, ents, v2);
      const dw = p.drawWinner || p.winner;
      const c4 = idx === p.index && ids[idx] === dw.kickId && (!v2 || ticket === p.ticket);
      const total = ents.reduce((s, e) => s + (e.w || 1), 0);
      // re-rolls: same seed, a counter in the message, and an explicit list of who was left out
      const rerolls = p.rerolls || []; const rrRows = []; let rrOk = true; let finalList = ents, finalIdx = idx;
      for (const rr of rerolls) {
        const ex = new Set(rr.excluded.map((x) => x.k));
        const expected = ents.filter((e) => !ex.has(e.k)).map((e) => e.k).join(',');
        const listOk = rr.list.map((e) => e.k).join(',') === expected && rr.list.every((e) => (ents.find((o) => o.k === e.k)?.w || 1) === (e.w || 1));
        const hh = await hmac(p.serverSeed, `${p.id}:${eh}:r${rr.n}`);
        const pk = pick(hh, rr.list, v2); const ok = listOk && hh === rr.hmac && pk.idx === rr.index && rr.list[pk.idx]?.k === rr.winner.k;
        rrOk = rrOk && ok; finalList = rr.list; finalIdx = pk.idx;
        rrRows.push(check(ok, `Re-roll #${rr.n}: ${esc(rr.winner.u)}`, `${esc(rr.reason || 'Re-roll')}. Left out: ${rr.excluded.map((x) => `${esc(x.u)} (${esc(x.why)})`).join(', ') || 'nobody'}.<br>HMAC(seed, "${p.id}:list hash:r${rr.n}") = <code>${esc(hh)}</code>`));
      }
      const finalOk = !rerolls.length || rerolls[rerolls.length - 1].winner.k === p.winner.kickId;
      const all = sorted && c1 && c2 && c3 && c4 && rrOk && finalOk;
      box.innerHTML = `
        <div class="verdict ${all ? 'pass' : 'fail'}"><h2>${all ? 'Draw verified' : 'Verification failed'}</h2>
          <p>Winner: <b class="gold">${esc(p.winner.username)}</b> · Prize: <b>${esc(p.prize)}</b> · ${new Date(p.drawnAt).toLocaleString('en-US')}${rerolls.length ? ` · after ${rerolls.length} re-roll${rerolls.length > 1 ? 's' : ''}` : ''}</p></div>
        ${all ? `<div class="glass pad replay"><h3 class="panel-title">Replay the draw</h3><p class="panel-sub">The animation shows the result you just verified. The winner is already derived from the seed.</p><div class="rwin" aria-hidden="true"><div class="rstrip" id="rstrip"></div></div><button class="btn btn-gold" id="replayBtn">Run the draw</button></div>` : ''}
        ${check(c1, '1. The seed matches the previously published hash', `SHA-256(seed) = <code>${esc(p.seedHash)}</code><br>Seed: <code>${esc(p.serverSeed)}</code>`)}
        ${check(sorted && c2, `2. The entrant list is sorted and unchanged${v2 ? ' (with ticket weights)' : ''}`, `${ents.length} eligible entrants${v2 ? `, ${total} tickets in total` : ''}. SHA-256(list) = <code>${esc(eh)}</code>`)}
        ${check(c3, '3. HMAC-SHA256 matches', `HMAC(seed, "${p.id}:list hash") = <code>${esc(h)}</code>`)}
        ${check(c4, '4. The winner index points to the right person', v2 ? `Ticket ${ticket} of ${total} (HMAC mod ${total}) falls on ${esc(ents[idx]?.u)}` : `HMAC value mod ${ents.length} = <b>${idx}</b>, which is ${esc(ents[idx]?.u)}`)}
        ${rrRows.join('')}
        ${rerolls.length ? check(finalOk, `${rerolls.length + 5}. The final winner is the last re-roll winner`, esc(p.winner.username)) : ''}
        <h3 class="panel-title" style="margin-top:14px">Entrants (${ents.length})</h3>
        <div class="plist">${ents.map((e, i) => `<span class="${e.k === p.winner.kickId ? 'w' : ''}">${esc(e.u)}${v2 ? ` ×${e.w || 1}` : ''}</span>`).join('')}</div>
        <p class="mono" style="text-align:center">${v2 ? 'winner = the entrant whose cumulative ticket range contains BigInt(HMAC_SHA256(seed, giveawayId + ":" + SHA256(list))) mod total tickets. Tickets come from the VIP tier at draw time.' : 'winner = entries[ BigInt(HMAC_SHA256(seed, giveawayId + ":" + SHA256(ids.join(",")))) mod N ].'} Anyone who already won in the same month (${esc(p.month)}), is blocked or was excluded is left out before the draw.</p>`;
      if (all) {
        const strip = document.getElementById('rstrip'), btn = document.getElementById('replayBtn');
        const names = finalList.map((e) => e.u), winnerName = finalList[finalIdx].u, WIN = 54, ROW = 64, reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
        const seq = Array.from({ length: 60 }, (_, i) => (i === WIN ? winnerName : names[Math.floor(Math.random() * names.length)]));
        if (names.length > 1) for (const i of [WIN - 1, WIN + 1]) while (seq[i] === seq[WIN]) seq[i] = names[Math.floor(Math.random() * names.length)];
        strip.innerHTML = seq.map((n, i) => `<div class="ritem${i === WIN ? ' win' : ''}">${esc(n)}</div>`).join('');
        strip.style.transition = 'none'; strip.style.transform = `translateY(${-(WIN - 1) * ROW}px)`;
        btn.onclick = () => {
          btn.disabled = true; strip.style.transition = 'none'; strip.style.transform = 'translateY(0)'; void strip.offsetHeight;
          strip.style.transition = reduce ? 'none' : 'transform 6s cubic-bezier(.08,.62,.14,1)';
          strip.style.transform = `translateY(${-(WIN - 1) * ROW}px)`;
          setTimeout(() => { btn.disabled = false; btn.textContent = 'Replay'; const r2 = strip.getBoundingClientRect(); window.ZV?.confetti(r2.left + r2.width / 2, r2.top + r2.height / 2, 160); }, reduce ? 50 : 6200);
        };
        setTimeout(() => window.ZV?.confetti(innerWidth / 2, innerHeight * .3, 120), 500);
      }
    } catch (e) {
      box.innerHTML = `<div class="glass pad"><h3 class="panel-title">Not found</h3><p class="panel-sub">${esc(e.message)}</p></div>`;
    }
  })();
})();
