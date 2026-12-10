'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash, createHmac } = require('node:crypto');
const { once } = require('node:events');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

const digest = (value) => createHash('sha256').update(value).digest('hex');
const cookiePair = (response, name) => response.headers.getSetCookie().find((item) => item.startsWith(name + '='))?.split(';')[0];

test('production routes, Kick sign-in, draw proof and SQLite recovery', { timeout: 30000 }, async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'zephyr-test-'));
  const dbFile = path.join(tmp, 'test.db');
  const oldDb = new DatabaseSync(dbFile);
  oldDb.exec(`CREATE TABLE users (
    id INTEGER PRIMARY KEY, kick_id TEXT UNIQUE NOT NULL, username TEXT NOT NULL, avatar TEXT, created_at INTEGER NOT NULL
  ); INSERT INTO users VALUES (1, '100', 'ExistingViewer', NULL, 1);`);
  oldDb.close();
  let child;

  const challenges = new Map();
  const provider = http.createServer(async (req, res) => {
    let response = { data: [] };
    if (req.url === '/oauth/token') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = new URLSearchParams(Buffer.concat(chunks).toString());
      const challenge = createHash('sha256').update(body.get('code_verifier')).digest('base64url');
      if (challenges.get(body.get('code')) !== challenge) {
        res.writeHead(400).end('{}');
        return;
      }
      response = { access_token: 'mock-access', refresh_token: 'mock-refresh', expires_in: 7200 };
    }
    if (req.url === '/public/v1/users') response = { data: [{ user_id: 100, name: 'ExistingViewer' }] };
    if (req.url === '/public/v1/channels') response = { data: [{ slug: 'test-channel' }] };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(response));
  });
  const kickOrigin = 'http://127.0.0.1:' + await listen(provider);
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const finished = once(child, 'exit');
      child.kill();
      await finished;
    }
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  });

  const reservation = http.createServer();
  const port = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const admin = { 'X-Admin-Token': 'test-owner' };
  child = spawn(process.execPath, ['--no-warnings', path.resolve(__dirname, '../server.js')], {
    env: { ...process.env, PORT: String(port), BASE_URL: base, DB_FILE: dbFile, NODE_ENV: 'production',
      ADMIN_TOKEN: admin['X-Admin-Token'], KICK_CLIENT_ID: 'test-id', KICK_CLIENT_SECRET: 'test-secret',
      KICK_API_BASE: kickOrigin, KICK_ID_BASE: kickOrigin, SITE_TIMEZONE: 'Europe/Warsaw', BRAND_NAME: 'TheGamblersHub' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stderr.on('data', (data) => { log += data; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server did not start: ' + log)), 10000);
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Server exited (${code}): ${log}`)); });
    child.stdout.on('data', (data) => { if (data.includes('running on')) { clearTimeout(timer); resolve(); } });
  });

  const request = (url, method = 'GET', body, headers = {}) => fetch(base + url, {
    redirect: 'manual', method, headers: { Origin: base, 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = async (url, status, ...opts) => {
    const response = await request(url, ...opts);
    assert.equal(response.status, status, url);
    return response.json();
  };
  const callback = (url, code, cookies = '') => request(
    '/auth/kick/callback?' + new URLSearchParams({ state: url.searchParams.get('state'), code }), 'GET', undefined, { Cookie: cookies }
  );

  for (const route of ['/', '/leaderboard', '/giveaways', '/partners', '/winners', '/fair-play', '/faq', '/profile',
    '/hunts', '/shop', '/community', '/schedule', '/responsible-gambling', '/terms', '/privacy', '/admin', '/overlay']) {
    const response = await request(route);
    assert.equal(response.status, 200, route);
    assert.doesNotMatch(await response.text(), /id="devDlg"/, route);
  }
  assert.deepEqual(await json('/healthz', 200), { ok: true });
  assert.equal((await json('/api/state', 200)).devLogin, false);
  await json('/auth/dev-login', 404, 'POST', { username: 'DemoUser' });
  await json('/api/admin/giveaways', 401);

  const start = await request('/auth/kick/login');
  const authorize = new URL(start.headers.get('location'));
  const loginCookie = cookiePair(start, 'kick_login_state');
  assert.ok(loginCookie);
  assert.match(start.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  challenges.set('viewer-code', authorize.searchParams.get('code_challenge'));
  assert.equal((await callback(authorize, 'viewer-code')).headers.get('location'), '/?login=error');
  const signedIn = await callback(authorize, 'viewer-code', loginCookie);
  assert.equal(signedIn.headers.get('location'), '/?login=ok');
  const sid = cookiePair(signedIn, 'sid');
  assert.ok(sid);
  assert.equal((await callback(authorize, 'viewer-code', loginCookie)).headers.get('location'), '/?login=error');
  assert.equal((await json('/api/state', 200, 'GET', undefined, { Cookie: sid })).me.username, 'ExistingViewer');

  const expiredStart = await request('/auth/kick/login');
  const expired = new URL(expiredStart.headers.get('location'));
  const db = new DatabaseSync(dbFile);
  db.prepare('UPDATE oauth_states SET created_at=? WHERE state=?').run(Date.now() - 11 * 60000, expired.searchParams.get('state'));
  db.close();
  challenges.set('old-code', expired.searchParams.get('code_challenge'));
  assert.equal((await callback(expired, 'old-code', cookiePair(expiredStart, 'kick_login_state'))).headers.get('location'), '/?login=error');

  const channelStart = await request('/api/admin/channel/connect', 'POST', {}, admin);
  assert.equal(channelStart.status, 200);
  const connectUrl = new URL((await channelStart.json()).url);
  challenges.set('channel-code', connectUrl.searchParams.get('code_challenge'));
  const connected = await callback(connectUrl, 'channel-code', cookiePair(channelStart, 'kick_channel_state'));
  assert.equal(connected.headers.get('location'), '/admin?channel=connected');
  assert.equal((await json('/api/state', 200)).channel.connected, true);

  const { id } = await json('/api/admin/giveaways', 201, 'POST', {
    title: 'Release check giveaway', prize: 'Test prize', endsAt: Date.now() + 600000, requireFollow: false,
  }, admin);
  const proofUrl = `/api/giveaways/${id}/proof`;
  const commitment = await json(proofUrl, 200);
  assert.equal(commitment.serverSeed, undefined);
  await json(`/api/giveaways/${id}/join`, 200, 'POST', {}, { Cookie: sid });
  const drawUrl = `/api/admin/giveaways/${id}/draw`;
  const draws = await Promise.all([request(drawUrl, 'POST', {}, admin), request(drawUrl, 'POST', {}, admin)]);
  assert.deepEqual(draws.map((response) => response.status).sort(), [200, 409]);
  const proof = await json(proofUrl, 200);
  assert.equal(digest(proof.serverSeed), commitment.seedHash);
  assert.equal(proof.entriesHash, digest(proof.entries.map((entry) => entry.k).join(',')));
  assert.equal(proof.hmac, createHmac('sha256', proof.serverSeed).update(`${id}:${proof.entriesHash}`).digest('hex'));
  assert.equal(proof.winner.username, 'ExistingViewer');

  await t.test('account privacy, activity and point history', async () => {
    const viewer = { Cookie: sid };
    await json('/api/account/activity', 401);
    await json('/api/user/existingviewer-1', 404);
    assert.equal((await request('/user/existingviewer-1')).status, 404);
    assert.equal((await json('/api/account/profile', 200, 'GET', undefined, viewer)).public, false);
    assert.deepEqual((await json('/api/account/activity', 200, 'GET', undefined, viewer)).events.map((event) => event.kind).sort(), ['entry', 'win']);
    const settings = { bio: 'A member of the community.', public: true, showStatistics: false };
    const saved = await json('/api/account/profile', 200, 'PATCH', settings, viewer);
    assert.equal((await request(saved.publicUrl)).status, 200);
    const published = await json('/api' + saved.publicUrl, 200);
    assert.deepEqual(Object.keys(published).sort(), ['avatar', 'bio', 'createdAt', 'username']);
    await json('/api/account/profile', 200, 'PATCH', { ...settings, showStatistics: true }, viewer);
    const shared = await json('/api' + saved.publicUrl, 200);
    assert.equal(shared.statistics.wins, 1);
    assert.ok(shared.statistics.achievements.some((item) => item.name === 'First win'));
    await json('/api/account/profile', 200, 'PATCH', { ...settings, public: false }, viewer);
    assert.equal((await request(saved.publicUrl)).status, 404);
    await json('/api' + saved.publicUrl, 404);

    await json('/api/admin/points/import', 200, 'POST', { csv: 'ExistingViewer,10' }, admin);
    await json('/api/state', 200, 'GET', undefined, viewer);
    await json('/api/admin/points/adjust', 200, 'POST', { username: 'ExistingViewer', delta: -20 }, admin);
    const ledger = await json('/api/account/points', 200, 'GET', undefined, viewer);
    assert.equal(ledger.balance, 0);
    assert.deepEqual(ledger.transactions.map((item) => [item.before, item.after]), [[10, 0], [0, 10]]);
    const fixture = new DatabaseSync(dbFile);
    try {
      fixture.prepare("INSERT INTO users (id,kick_id,username,created_at) VALUES (2,'200','ExistingViewer',1)").run();
      fixture.prepare('INSERT INTO sessions (id,user_id,expires_at) VALUES (?,2,?)').run(digest('test-other-session'), Date.now() + 600000);
    } finally { fixture.close(); }
    const other = { Cookie: 'sid=test-other-session' };
    await json('/api/state', 200, 'GET', undefined, other);
    assert.deepEqual((await json('/api/account/points', 200, 'GET', undefined, other)).transactions, []);
    assert.deepEqual((await json('/api/account/activity', 200, 'GET', undefined, other)).events, []);
    assert.equal((await json('/api/account/points', 200, 'GET', undefined, viewer)).transactions.length, 2);
  });

  await t.test('inbox delivery, read state and per-type preferences', async () => {
    const inbox = '/api/account/notifications';
    const viewer = { Cookie: sid };
    const other = { Cookie: 'sid=test-other-session' };
    await json(inbox, 401);
    const first = await json(inbox, 200, 'GET', undefined, viewer);
    assert.deepEqual(first.items.map((item) => item.kind), ['win', 'giveaway']);
    const winningAlert = first.items[0];
    assert.equal(winningAlert.target, `/verify/${id}`);
    assert.deepEqual((await json(inbox, 200, 'GET', undefined, other)).items.map((item) => item.kind), ['giveaway']);
    await json(inbox + '/' + winningAlert.id, 404, 'PATCH', undefined, other);

    const startsAt = Date.now() + 86400000;
    const event = { title: 'Release Q&A', description: '', kind: 'qa', status: 'draft', startsAt, endsAt: startsAt + 3600000 };
    const { id: eventId } = await json('/api/admin/schedule', 201, 'POST', event, admin);
    const schedule = '/api/admin/schedule/' + eventId;
    assert.equal((await json(inbox, 200, 'GET', undefined, viewer)).items.length, 2);
    await json(schedule, 200, 'PUT', { ...event, status: 'published', revision: 0 }, admin);
    const published = await json(inbox, 200, 'GET', undefined, viewer);
    assert.equal(published.items[0].target, '/schedule#stream-' + eventId);
    const rescheduled = { ...event, status: 'published', revision: 1, startsAt: startsAt + 600000 };
    await json(schedule, 200, 'PUT', rescheduled, admin);
    assert.match((await json(inbox, 200, 'GET', undefined, viewer)).items[0].message, /time .* changed/i);
    await json(schedule, 200, 'PUT', { ...rescheduled, status: 'cancelled', revision: 2 }, admin);
    assert.match((await json(inbox, 200, 'GET', undefined, viewer)).items[0].message, /cancelled/i);
    const settings = { giveaway: false, win: true, stream: false };
    await json(inbox + '/preferences', 400, 'PATCH', { giveaway: false }, viewer);
    assert.deepEqual((await json(inbox + '/preferences', 200, 'PATCH', settings, viewer)).preferences, settings);
    assert.equal((await json(inbox + '/unread', 200, 'GET', undefined, viewer)).unread, 1);
    assert.equal((await json(inbox, 200, 'GET', undefined, viewer)).items[0].id, winningAlert.id);
    assert.equal((await json(inbox + '/' + winningAlert.id, 200, 'PATCH', undefined, viewer)).unread, 0);
    await json(inbox + '/preferences', 200, 'PATCH', { giveaway: true, win: true, stream: true }, viewer);
    const before = await json(inbox, 200, 'GET', undefined, viewer);
    assert.equal(before.unread, 4);
    assert.equal((await json(inbox + '/read-all', 200, 'PATCH', { through: before.items[0].id }, viewer)).unread, 0);
    assert.equal((await json(inbox + '/unread', 200, 'GET', undefined, other)).unread, 4);
    await json(schedule, 200, 'PUT', { ...rescheduled, status: 'draft', revision: 3 }, admin);
    assert.deepEqual((await json(inbox, 200, 'GET', undefined, viewer)).items.map((item) => item.kind), ['win', 'giveaway']);
    await json(inbox + '?before=' + winningAlert.id, 200, 'GET', undefined, viewer);
  });

  await t.test('hunt archive, slot details and historical totals', async () => {
    const finished = await json('/api/admin/hunts', 201, 'POST', { title: 'Archive session', currency: 'EUR', startBalance: 200 }, admin);
    const active = await json('/api/admin/hunts', 201, 'POST', { title: 'Active test session', currency: '$', startBalance: 25 }, admin);
    await json(`/api/admin/hunts/${finished.id}/bonuses`, 200, 'POST', { lines: 'Unusual slot name,10,75\nZero win,5,0\nPending slot,5' }, admin);
    await json(`/api/admin/hunts/${finished.id}`, 200, 'PUT', { status: 'finished' }, admin);
    assert.equal((await request('/hunts/archive')).status, 200);
    assert.equal((await request('/hunts/' + finished.id)).status, 200);
    assert.equal((await request('/hunts/999999999')).status, 404);
    const archive = await json('/api/hunts/archive?status=finished&q=Unusual', 200);
    assert.deepEqual(archive.summary, { sessions: 1, finished: 1, opened: 2, bestMultiplier: 7.5 });
    assert.equal(archive.hunts[0].source, 'manual');
    assert.equal(archive.hunts[0].stats.wins, 75);
    assert.equal(archive.hunts[0].stats.profit, -125);
    assert.equal(archive.hunts[0].bonuses, undefined);
    assert.equal((await json('/api/hunts/archive?status=active', 200)).hunts[0].id, active.id);
    const { hunt } = await json('/api/hunts/' + finished.id, 200);
    assert.deepEqual(hunt.bonuses.map((b) => [b.game, b.win, b.x]), [
      ['Unusual slot name', 75, 7.5], ['Zero win', 0, 0], ['Pending slot', null, null],
    ]);
    assert.equal(hunt.currency, 'EUR');
    assert.equal((await json('/api/hunts/active', 200)).hunt.id, active.id);
    await json('/api/hunts/archive?status=invalid', 400);
    for (let n = 0; n < 12; n++) await json('/api/admin/hunts', 201, 'POST', { title: 'History fixture ' + n }, admin);
    const first = await json('/api/hunts/archive', 200);
    const second = await json('/api/hunts/archive?before=' + first.nextBefore, 200);
    assert.equal(first.hunts.length, 12);
    assert.deepEqual(second.hunts.map((item) => item.id), [active.id, finished.id]);
    assert.equal(first.summary.sessions, second.summary.sessions);
  });

  await t.test('stream dashboard access and scoped OBS source keys', async () => {
    const root = '/api/streamer';
    await json(root + '/dashboard', 401, 'GET', undefined, { Cookie: sid });
    const snapshot = await json(root + '/dashboard', 200, 'GET', undefined, admin);
    assert.ok(['waiting', 'offline'].includes(snapshot.stream.status));
    assert.equal(snapshot.stream.viewers, null);
    assert.ok(snapshot.hunt?.id);
    assert.equal(snapshot.winners[0].username, 'ExistingViewer');
    assert.equal((await request('/streamer/overlays')).status, 200);
    assert.equal((await request('/overlay')).headers.get('x-frame-options'), 'DENY');
    assert.equal((await request('/overlay?preview=1')).headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.match((await request('/streamer/overlays')).headers.get('content-security-policy'), /frame-src 'self'/);

    await json('/api/admin/team', 201, 'POST', { username: 'test-moderator', password: 'Local test password 1', role: 'mod' }, admin);
    const modLogin = await request('/api/admin/session/login', 'POST', { username: 'test-moderator', password: 'Local test password 1' });
    assert.equal(modLogin.status, 200);
    const mod = { Cookie: cookiePair(modLogin, 'asid') };
    assert.equal((await json(root + '/dashboard', 200, 'GET', undefined, mod)).canConfigure, false);
    await json(root + '/overlays', 403, 'GET', undefined, mod);
    await json(root + '/overlays/hunt/source', 403, 'POST', {}, mod);

    const defaults = (await json(root + '/overlays', 200, 'GET', undefined, admin)).overlays;
    assert.equal(defaults.length, 7);
    const options = { ...defaults.find((item) => item.kind === 'hunt').settings, theme: 'gold', size: 'compact', showArtwork: false, refresh: 10 };
    await json(root + '/overlays/hunt', 400, 'PUT', { ...options, count: 100 }, admin);
    await json(root + '/overlays/hunt', 200, 'PUT', options, admin);
    const sourcePath = root + '/overlays/hunt/source';
    const issueSource = async () => {
      const { url } = await json(sourcePath, 200, 'POST', {}, admin);
      const address = new URL(url);
      assert.equal(address.pathname, '/overlay');
      assert.equal(address.searchParams.get('o'), 'hunt');
      assert.equal(address.searchParams.has('key'), false);
      const key = new URLSearchParams(address.hash.slice(1)).get('key');
      assert.ok(key);
      return { Authorization: 'Bearer ' + key };
    };
    const previousKey = await issueSource();
    const config = '/api/overlay/config/hunt';
    assert.deepEqual((await json(config, 200, 'GET', undefined, previousKey)).settings, options);
    await json('/api/overlay/config/live', 401, 'GET', undefined, previousKey);
    await json(root + '/overlays', 401, 'GET', undefined, previousKey);
    assert.equal((await json(root + '/overlays', 200, 'GET', undefined, admin)).overlays.find((item) => item.kind === 'hunt').hasSource, true);
    const rotated = await issueSource();
    await json(config, 401, 'GET', undefined, previousKey);
    await json(config, 200, 'GET', undefined, rotated);
    await json(sourcePath, 200, 'DELETE', undefined, admin);
    await json(config, 401, 'GET', undefined, rotated);
  });

  await t.test('partner campaigns, availability and postback attribution', async () => {
    const config = {
      name: 'Test Partner', url: 'https://operator.example/join', termsUrl: 'https://operator.example/terms',
      description: 'Operator profile', bonus: 'Standard offer', code: 'STANDARD', subParam: 'click',
      blockedCountries: 'DE',
    };
    const { id: partnerId } = await json('/api/admin/casinos', 201, 'POST', config, admin);
    const endpoint = '/api/admin/campaigns';
    const settings = { partnerId, status: 'draft', title: 'Weekend campaign', code: 'WEEKEND',
      summary: 'Offer details', terms: 'Eligibility and exclusions', target: 'https://operator.example/weekend?ref=hub',
      startsAt: null, endsAt: null };
    await json(endpoint, 401);
    await json(endpoint, 400, 'POST', { ...settings, status: 'published', terms: '' }, admin);
    const { id: campaign } = await json(endpoint, 201, 'POST', settings, admin);
    const profileUrl = '/api/casinos/' + partnerId;
    const offerUrl = '/go/offer/' + campaign;
    assert.deepEqual((await json(profileUrl, 200)).casino.campaigns, []);
    assert.equal((await request(offerUrl)).status, 404);
    const published = { ...settings, status: 'published' };
    await json(endpoint + '/' + campaign, 200, 'PUT', { ...published, revision: 0 }, admin);
    await json(endpoint + '/' + campaign, 409, 'PUT', { ...published, revision: 0 }, admin);
    await json(endpoint, 201, 'POST', { ...published, startsAt: Date.now() + 86400000, title: 'Future' }, admin);
    await json(endpoint, 201, 'POST', { ...published, endsAt: Date.now() - 86400000, title: 'Expired' }, admin);
    const profile = (await json(profileUrl, 200)).casino;
    assert.equal(profile.terms_url, config.termsUrl);
    assert.ok(profile.profile_updated_at);
    assert.deepEqual(profile.campaigns.map((offer) => [offer.title, offer.code]), [['Weekend campaign', 'WEEKEND']]);
    assert.equal((await json(profileUrl, 200, 'GET', undefined, { 'CF-IPCountry': 'DE' })).blocked, 'region');
    assert.equal((await request(offerUrl, 'GET', undefined, { 'CF-IPCountry': 'DE' })).headers.get('location'), '/partners?blocked=1');
    const visitor = { 'User-Agent': 'Mozilla/5.0 (Test Browser)' };
    const click = await request(offerUrl, 'GET', undefined, visitor);
    assert.equal(click.status, 302);
    const destination = new URL(click.headers.get('location'));
    assert.equal(destination.pathname, '/weekend');
    assert.equal(destination.searchParams.get('ref'), 'hub');
    const clickId = destination.searchParams.get('click');
    assert.match(clickId, /^\d+$/);
    const standardClick = await request('/go/' + partnerId, 'GET', undefined, visitor);
    assert.equal(new URL(standardClick.headers.get('location')).pathname, '/join');
    assert.ok(new URL(standardClick.headers.get('location')).searchParams.get('click'));
    const bot = await request(offerUrl, 'GET', undefined, { 'User-Agent': 'previewbot' });
    assert.equal(new URL(bot.headers.get('location')).searchParams.get('click'), null);
    const converted = await json('/api/admin/conversions', 200, 'GET', undefined, admin);
    const template = new URL(converted.rows.find((row) => row.id === partnerId).postbackUrl);
    const report = async (event, txId, click, amount, currency) => {
      const parameters = new URLSearchParams({ secret: template.searchParams.get('secret'), event, tx: txId, click_id: click, amount, currency });
      return (await request(template.pathname + '?' + parameters)).text();
    };
    assert.equal(await report('registration', 'reg-1', clickId, '0', ''), 'OK');
    assert.equal(await report('registration', 'reg-1', clickId, '0', ''), 'DUPLICATE');
    assert.equal(await report('registration', 'reg-2', clickId, '0', ''), 'OK');
    await report('deposit', 'deposit-1', clickId, '75', 'EUR');
    await report('ftd', 'ftd-1', clickId, '75', 'EUR');
    await report('commission', 'comm-1', clickId, '5', 'EUR');
    await report('registration', 'unmatched-1', '999999', '0', '');
    const reports = await json('/api/admin/campaign-reports?days=30', 200, 'GET', undefined, admin);
    assert.deepEqual(reports.rows.find((row) => row.campaignId === campaign), {
      partnerId, campaignId: campaign, clicks: 1, registrations: 2, registeredClicks: 1, deposits: 1, firstDeposits: 1,
    });
    assert.equal(reports.rows.find((row) => row.partnerId === partnerId && row.campaignId === null).clicks, 1);
    assert.equal(reports.unattributed.find((row) => row.partnerId === partnerId).registrations, 1);
    const payout = (await json('/api/admin/conversions', 200, 'GET', undefined, admin)).rows.find((row) => row.id === partnerId);
    assert.deepEqual(payout.commission, [{ currency: 'EUR', amount: 5 }]);
    await json(endpoint + '/' + campaign, 200, 'PUT', { ...published, status: 'paused', revision: 1 }, admin);
    assert.deepEqual((await json(profileUrl, 200)).casino.campaigns, []);
    assert.equal((await request(offerUrl)).status, 404);
    assert.ok((await json('/api/admin/campaign-reports', 200, 'GET', undefined, admin)).rows.some((row) => row.campaignId === campaign));
  });

  await t.test('Admin PRO permissions, moderation and audited suspension', async () => {
    const viewer = { Cookie: sid };
    const reportText = 'Private reporter description for the review queue.';
    const report = await json('/api/me/reports', 201, 'POST', { kind: 'giveaway', target: String(id), description: reportText }, viewer);
    await json('/api/admin/reports', 401, 'GET', undefined, viewer);
    assert.deepEqual((await json('/api/me/reports', 200, 'GET', undefined, { Cookie: 'sid=test-other-session' })).reports, []);
    const rights = await json('/api/admin/access', 200, 'GET', undefined, admin);
    const moderator = rights.staff.find((member) => member.username === 'test-moderator');
    const signInMod = async () => {
      const login = await request('/api/admin/session/login', 'POST', { username: 'test-moderator', password: 'Local test password 1' });
      assert.equal(login.status, 200);
      return { Cookie: cookiePair(login, 'asid') };
    };
    const oldMod = await signInMod();
    await json('/api/admin/access/' + moderator.id, 200, 'PATCH', { role: 'mod', permissions: ['users', 'reports'] }, admin);
    await json('/api/admin/me', 401, 'GET', undefined, oldMod);
    const mod = await signInMod();
    await json('/api/admin/giveaways', 403, 'GET', undefined, mod);
    await json('/api/admin/points/adjust', 403, 'POST', { username: 'ExistingViewer', delta: 1 }, mod);
    await json('/api/streamer/dashboard', 403, 'GET', undefined, mod);
    await json('/api/admin/access', 403, 'GET', undefined, mod);
    await json('/api/admin/monitoring', 403, 'GET', undefined, mod);
    await json('/api/admin/audit', 403, 'GET', undefined, mod);
    const queue = await json('/api/admin/reports?status=open', 200, 'GET', undefined, mod);
    assert.equal(queue.reports.find((item) => item.id === report.id).description, reportText);
    await json('/api/admin/reports/' + report.id, 400, 'PATCH', { status: 'resolved', note: '', revision: 0 }, mod);
    await json('/api/admin/reports/' + report.id, 200, 'PATCH', { status: 'resolved', note: 'Private staff resolution.', revision: 0 }, mod);
    await json('/api/admin/reports/' + report.id, 409, 'PATCH', { status: 'reviewing', note: '', revision: 0 }, mod);
    const mine = (await json('/api/me/reports', 200, 'GET', undefined, viewer)).reports[0];
    assert.equal(mine.status, 'resolved');
    assert.equal(mine.resolution, undefined);
    const members = await json('/api/admin/users?q=100', 200, 'GET', undefined, mod);
    assert.equal(members.users[0].id, 1);
    const statusPath = '/api/admin/users/1/suspension';
    await json(statusPath, 200, 'PATCH', { mode: 'week', reason: 'Private suspension reason.' }, mod);
    assert.ok((await json('/api/admin/users?status=suspended&q=100', 200, 'GET', undefined, mod)).users[0].suspended);
    await json('/api/account', 401, 'GET', undefined, viewer);
    const authenticateViewer = async (code) => {
      const start = await request('/auth/kick/login');
      const auth = new URL(start.headers.get('location'));
      challenges.set(code, auth.searchParams.get('code_challenge'));
      return await callback(auth, code, cookiePair(start, 'kick_login_state'));
    };
    assert.equal((await authenticateViewer('suspended-code')).headers.get('location'), '/?login=suspended');
    await json(statusPath, 200, 'PATCH', { mode: 'restore' }, mod);
    assert.equal((await authenticateViewer('restored-code')).headers.get('location'), '/?login=ok');
    const log = await json('/api/admin/audit?q=suspension&status=success', 200, 'GET', undefined, admin);
    assert.deepEqual(log.audit.map((entry) => entry.details.outcome), ['restore', 'week']);
    assert.ok(log.audit.every((entry) => entry.actor === 'test-moderator'));
    assert.doesNotMatch(JSON.stringify(log), /Private suspension reason/);
    const summary = await json('/api/admin/monitoring', 200, 'GET', undefined, admin);
    assert.equal(summary.database.ok, true);
    assert.ok(summary.requestWindow.requests > 0);
    const lastOwner = await json('/api/admin/team', 201, 'POST', { username: 'TestOwner', password: 'Only owner fixture', role: 'owner' }, admin);
    await json('/api/admin/access/' + lastOwner.id, 409, 'PATCH', { role: 'mod', permissions: [] }, admin);
  });

  await json('/api/admin/backups', 401);
  const backups = await Promise.all([
    json('/api/admin/backups', 200, 'POST', {}, admin),
    json('/api/admin/backups', 200, 'POST', {}, admin),
  ]);
  assert.notEqual(backups[0].name, backups[1].name);
  const download = await request('/api/admin/backups/' + backups[0].name, 'GET', undefined, admin);
  assert.equal(download.status, 200);
  const restoredPath = path.join(tmp, 'restored.db');
  await writeFile(restoredPath, Buffer.from(await download.arrayBuffer()));
  const restored = new DatabaseSync(restoredPath, { readOnly: true });
  try {
    assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(restored.prepare('SELECT username FROM users WHERE id=1').get().username, 'ExistingViewer');
    assert.equal(restored.prepare('SELECT draw_hmac FROM giveaways WHERE id=?').get(id).draw_hmac, proof.hmac);
  } finally { restored.close(); }
  await json('/auth/logout', 200, 'POST', {}, { Cookie: sid });
  assert.equal((await json('/api/state', 200, 'GET', undefined, { Cookie: sid })).me, null);
});
