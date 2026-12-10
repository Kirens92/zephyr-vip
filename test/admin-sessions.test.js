'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHmac } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

function codeFor(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret].map(ch => alphabet.indexOf(ch).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from((bits.match(/.{8}/g) || []).map(x => parseInt(x, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const hash = createHmac('sha1', key).update(counter).digest();
  return String((hash.readUInt32BE(hash[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}

test('admin credential changes revoke other sessions', { timeout: 30000 }, async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'zephyr-admin-'));
  let child;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill();
      await stopped;
    }
    await rm(tmp, { recursive: true, force: true });
  });
  const reservation = http.createServer();
  await new Promise((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', resolve);
  });
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const base = 'http://127.0.0.1:' + port;
  const token = 'isolated-test-owner-token';
  child = spawn(process.execPath, ['--no-warnings', path.resolve(__dirname, '../server.js')], {
    env: { ...process.env, NODE_ENV: 'production', PORT: String(port), BASE_URL: base,
      ADMIN_TOKEN: token, SECRET_KEY: 'isolated-test-secret', DB_FILE: path.join(tmp, 'test.db'),
      KICK_CLIENT_ID: '', KICK_CLIENT_SECRET: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stderr.on('data', d => { logs += d; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Startup timeout: ' + logs)), 10000);
    child.once('exit', code => { clearTimeout(timer); reject(new Error('Server exited: ' + code + ' ' + logs)); });
    child.once('error', err => { clearTimeout(timer); reject(err); });
    child.stdout.on('data', d => { if (d.includes('running on')) { clearTimeout(timer); resolve(); } });
  });
  async function req(url, status, { method = 'GET', body, session, owner = false } = {}) {
    const response = await fetch(base + url, {
      method, headers: { Origin: base, 'Content-Type': 'application/json',
        ...(session ? { Cookie: session } : {}), ...(owner ? { 'X-Admin-Token': token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.equal(response.status, status, url);
    return response;
  }
  const username = 'staff-owner';
  const oldPassword = 'old-password-123';
  const password = 'new-password-456';
  const account = await (await req('/api/admin/team', 201, { method: 'POST', owner: true,
    body: { username, password: oldPassword, role: 'owner' } })).json();
  async function login(pw, code) {
    const response = await req('/api/admin/session/login', 200, { method: 'POST', body: { username, password: pw, code } });
    const session = response.headers.getSetCookie().find(x => x.startsWith('asid='))?.split(';')[0];
    assert.ok(session);
    return session;
  }
  const first = await login(oldPassword);
  const second = await login(oldPassword);
  await req('/api/admin/me/password', 200, { method: 'POST', session: first, body: { current: oldPassword, password } });
  await req('/api/admin/me', 200, { session: first });
  await req('/api/admin/me', 401, { session: second });
  await req('/api/admin/session/login', 401, { method: 'POST', body: { username, password: oldPassword } });
  const third = await login(password);
  const setup = await (await req('/api/admin/me/2fa/setup', 200, { method: 'POST', session: first })).json();
  await req('/api/admin/me/2fa/enable', 200, { method: 'POST', session: first, body: { code: codeFor(setup.secret) } });
  await req('/api/admin/me', 200, { session: first });
  await req('/api/admin/me', 401, { session: third });
  await req('/api/admin/session/login', 401, { method: 'POST', body: { username, password } });
  const fourth = await login(password, codeFor(setup.secret));
  await req('/api/admin/me/2fa/disable', 200, { method: 'POST', session: first, body: { password, code: codeFor(setup.secret) } });
  await req('/api/admin/me', 401, { session: fourth });
  const fifth = await login(password);
  const secondSetup = await (await req('/api/admin/me/2fa/setup', 200, { method: 'POST', session: fifth })).json();
  await req('/api/admin/me/2fa/enable', 200, { method: 'POST', session: fifth, body: { code: codeFor(secondSetup.secret) } });
  await req('/api/admin/team/' + account.id + '/disable-2fa', 200, { method: 'POST', owner: true });
  await req('/api/admin/me', 401, { session: fifth });
  const sixth = await login(password);
  await req('/api/admin/team/' + account.id + '/password', 200, { method: 'POST', owner: true, body: { password: 'reset-password-789' } });
  await req('/api/admin/me', 401, { session: sixth });
  await login('reset-password-789');
});
