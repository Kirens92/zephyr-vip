/* Live SHA-256 demo on the home page (no network, runs in the browser). */
(() => {
  const input = document.getElementById('calcIn'), out = document.getElementById('calcOut');
  if (!input || !out || !window.crypto || !crypto.subtle) return;
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const run = async () => { out.textContent = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input.value))); };
  input.addEventListener('input', run);
  run();
})();
