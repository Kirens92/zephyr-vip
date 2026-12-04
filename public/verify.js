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

  (async function () {
    const box = document.getElementById('vbox');
    const id = Number(location.pathname.split('/').pop());
    if (!id) {
      box.innerHTML = '<form class="glass pad input-row" id="f"><input type="number" min="1" id="n" placeholder="Numer giveawayu" required><button class="btn btn-primary">Weryfikuj</button></form>';
      document.getElementById('f').onsubmit = (e) => { e.preventDefault(); location.href = '/verify/' + Number(document.getElementById('n').value); };
      return;
    }
    try {
      const r = await fetch(`/api/giveaways/${id}/proof`); const p = await r.json();
      if (!r.ok) throw new Error(p.error);
      document.getElementById('vTitle').textContent = `#${p.id} · ${p.title}`;
      if (p.status === 'open') {
        box.innerHTML = `<div class="glass pad"><h3 class="panel-title">Losowanie jeszcze się nie odbyło</h3><p class="panel-sub">Hash ziarna (SHA-256) jest już opublikowany. Po losowaniu ujawnimy ziarno, a Ty sprawdzisz, że pasuje do tego hasha.</p><div class="hash-demo">${esc(p.seedHash)}</div></div>`;
        return;
      }
      if (!p.winner) {
        box.innerHTML = `<div class="glass pad"><h3 class="panel-title">Giveaway anulowany</h3><p class="panel-sub">${esc(p.note || 'Brak zwycięzcy.')}</p></div>`;
        return;
      }
      const ids = p.entries.map((e) => e.k);
      const sorted = ids.every((v, i) => i === 0 || ids[i - 1] < v);
      const c1 = (await sha256(p.serverSeed)) === p.seedHash;
      const eh = await sha256(ids.join(','));
      const c2 = eh === p.entriesHash;
      const h = await hmac(p.serverSeed, `${p.id}:${eh}`);
      const c3 = h === p.hmac;
      const idx = Number(BigInt('0x' + h) % BigInt(ids.length));
      const c4 = idx === p.index && ids[idx] === p.winner.kickId;
      const all = sorted && c1 && c2 && c3 && c4;
      box.innerHTML = `
        <div class="verdict ${all ? 'pass' : 'fail'}"><h2>${all ? 'Losowanie zweryfikowane' : 'Weryfikacja nie powiodła się'}</h2>
          <p>Zwycięzca: <b class="gold">${esc(p.winner.username)}</b> · Nagroda: <b>${esc(p.prize)}</b> · ${new Date(p.drawnAt).toLocaleString('pl-PL')}</p></div>
        ${check(c1, '1. Ziarno zgadza się z wcześniej opublikowanym hashem', `SHA-256(seed) = <code>${esc(p.seedHash)}</code><br>Seed: <code>${esc(p.serverSeed)}</code>`)}
        ${check(sorted && c2, '2. Lista uczestników jest posortowana i niezmieniona', `${ids.length} kwalifikujących się uczestników. SHA-256(lista) = <code>${esc(eh)}</code>`)}
        ${check(c3, '3. HMAC-SHA256 się zgadza', `HMAC(seed, "${p.id}:hash listy") = <code>${esc(h)}</code>`)}
        ${check(c4, '4. Indeks zwycięzcy wskazuje właściwą osobę', `Liczba z HMAC mod ${ids.length} = <b>${idx}</b>, czyli ${esc(p.entries[idx]?.u)}`)}
        <h3 class="panel-title" style="margin-top:14px">Uczestnicy (${p.entries.length})</h3>
        <div class="plist">${p.entries.map((e, i) => `<span class="${i === idx ? 'w' : ''}">${esc(e.u)}</span>`).join('')}</div>
        <p class="mono" style="text-align:center">winner = entries[ BigInt(HMAC_SHA256(seed, giveawayId + ":" + SHA256(ids.join(",")))) mod N ]. Osoby, które wygrały wcześniej w tym samym miesiącu (${esc(p.month)}), są pomijane przed losowaniem.</p>`;
    } catch (e) {
      box.innerHTML = `<div class="glass pad"><h3 class="panel-title">Nie znaleziono</h3><p class="panel-sub">${esc(e.message)}</p></div>`;
    }
  })();
})();
