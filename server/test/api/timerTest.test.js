// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { isLoopbackAddress } from '../../src/api/timerTest.js';
import { hashPassword } from '../../src/auth/password.js';
import { eventsRepo } from '../../src/db/repos/events.js';
import { settingsRepo } from '../../src/db/repos/settings.js';
import { syncRepo } from '../../src/db/repos/sync.js';
import { timerEventsRepo } from '../../src/db/repos/timerEvents.js';
import { startServer } from '../../src/index.js';
import { DEMO_SETTINGS_KEY } from '../../src/services/demo.js';
import { aClub, anEvent, aSeason, aUser, TEST_HASH_PARAMS } from '../builders.js';
import { apiClient } from '../helpers/client.js';

const PASSWORD = 'a long test password';

function fakePort() {
  const port = /** @type {EventEmitter & { close: () => Promise<void> }} */ (new EventEmitter());
  port.close = async () => {};
  return port;
}

/**
 * The real server with a fake serial port behind the timer test.
 * @param {import('node:test').TestContext} t
 * @param {Record<string, string>} [env]
 */
async function start(t, env = {}) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'axtime-timer-test-api-'));
  /** @type {ReturnType<typeof fakePort>[]} */
  const ports = [];
  const running = await startServer({
    env: { AXTIME_DATA_DIR: dataDir, AXTIME_PORT: '0', AXTIME_HOST: '127.0.0.1', ...env },
    stdout: null,
    openPort: async (p) => {
      if (p.includes('missing')) throw new Error('No such file or directory');
      const port = fakePort();
      ports.push(port);
      return port;
    },
  });
  t.after(async () => {
    await running.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { url: `http://127.0.0.1:${running.port}`, db: running.db, ports, dataDir };
}

test('only this computer counts as loopback', () => {
  for (const a of ['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1']) {
    assert.equal(isLoopbackAddress(a), true, a);
  }
  for (const a of ['192.168.1.5', '::ffff:10.0.0.2', 'fe80::1', '', undefined]) {
    assert.equal(isLoopbackAddress(a), false, String(a));
  }
});

test('before setup, this computer records a port with no login', async (t) => {
  const { url, ports } = await start(t);
  const api = apiClient(url);
  assert.equal((await api.get('/setup/status')).body.needsSetup, true);
  const idle = await api.get('/timer-test');
  assert.equal(idle.status, 200);
  assert.equal(idle.body.active, false);
  assert.equal((await api.get('/timer-test/ports')).status, 200);

  const started = await api.post('/timer-test/start', {
    port: '/dev/ttyUSB0',
    device: 'jacircuits-chrono',
  });
  assert.equal(started.status, 200);
  assert.equal(started.body.active, true);
  ports[0].emit('data', Buffer.from('A000100\r\n', 'latin1'));
  assert.equal(
    (await api.post('/timer-test/mark', { kind: 'note', text: 'start eye' })).status,
    200,
  );
  const live = await api.get(`/timer-test?since=${started.body.lastSeq}`);
  assert.deepEqual(
    live.body.entries.map((/** @type {any} */ e) => e.kind),
    ['read', 'message', 'marker'],
  );
  // One at a time.
  assert.equal(
    (await api.post('/timer-test/start', { port: '/dev/ttyUSB1', device: null })).status,
    409,
  );
  const stopped = await api.post('/timer-test/stop');
  assert.equal(stopped.status, 200);
  const file = stopped.body.session.file;
  const list = await api.get('/timer-test/recordings');
  assert.deepEqual(
    list.body.items.map((/** @type {any} */ r) => r.name),
    [file],
  );
  const download = await fetch(`${url}/api/v1/timer-test/recordings/${file}`);
  assert.equal(download.status, 200);
  assert.match(await download.text(), /"format":2/);
  assert.equal((await fetch(`${url}/api/v1/timer-test/recordings/nope.axtcap`)).status, 404);
  assert.equal((await fetch(`${url}/api/v1/timer-test/recordings/..%2Fx.axtcap`)).status, 404);
});

test('what is checked: bodies, a port that will not open', async (t) => {
  const { url } = await start(t);
  const api = apiClient(url);
  assert.equal((await api.post('/timer-test/start', { port: '', device: null })).status, 400);
  assert.equal(
    (await api.post('/timer-test/start', { port: 'COM3', device: 'farmtek' })).status,
    400,
  );
  assert.equal(
    (await api.post('/timer-test/start', { port: 'COM3', device: null, baud: 1234 })).status,
    400,
  );
  assert.equal(
    (await api.post('/timer-test/start', { port: 'COM3', device: null, scoreboard: 'yes' })).status,
    400,
  );
  const missing = await api.post('/timer-test/start', { port: '/dev/missing', device: null });
  assert.equal(missing.status, 409);
  assert.match(missing.body.error.message, /not found/);
  assert.equal((await api.post('/timer-test/mark', { kind: 'note', text: 'x' })).status, 409);
  await api.post('/timer-test/start', { port: 'COM3', device: null });
  assert.equal((await api.post('/timer-test/mark', { kind: 'note', text: '  ' })).status, 400);
  assert.equal((await api.post('/timer-test/mark', { kind: 'bogus' })).status, 400);
  assert.equal((await api.post('/timer-test/stop', { now: true })).status, 400);
});

test('a guided step: begin, end with a verdict, and the draft truth and report to download', async (t) => {
  const { url, ports } = await start(t);
  const api = apiClient(url);
  await api.post('/timer-test/start', {
    port: '/dev/ttyUSB0',
    device: 'jacircuits-chrono',
    mode: 'guided',
    console: { id: 'farmtek-polaris', modeId: 'jac-chrono' },
  });
  const step = { kind: 'step', script: 'basics', step: 'reset-start' };
  assert.equal((await api.post('/timer-test/mark', { ...step, phase: 'begin' })).status, 200);
  ports[0].emit('data', Buffer.from('A000100\r\nS000200\r\n', 'latin1'));
  const ended = await api.post('/timer-test/mark', { ...step, phase: 'end', outcome: 'done' });
  assert.equal(ended.status, 200);
  assert.equal(ended.body.result.verdict, 'matched');
  assert.equal(
    (
      await api.post('/timer-test/mark', {
        kind: 'display',
        script: 'display',
        step: 'run-1',
        ms: 45223,
      })
    ).status,
    200,
  );
  // What is checked.
  assert.equal(
    (await api.post('/timer-test/mark', { ...step, phase: 'end', outcome: 'maybe' })).status,
    400,
  );
  assert.equal(
    (
      await api.post('/timer-test/mark', {
        kind: 'display',
        script: 'display',
        step: 'run-1',
        ms: 1.5,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await api.post('/timer-test/mark', {
        kind: 'step',
        phase: 'begin',
        script: 'basics',
        step: 'nope',
      })
    ).status,
    400,
  );
  assert.equal(
    (await api.post('/timer-test/mark', { ...step, phase: 'end', outcome: 'done' })).status,
    409,
  );
  assert.equal(
    (
      await api.post('/timer-test/start', {
        port: 'COM3',
        device: null,
        console: { id: 'not-a-console' },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await api.post('/timer-test/start', {
        port: 'COM3',
        device: null,
        console: { id: 'farmtek-polaris', modeId: '__proto__' },
      })
    ).status,
    400,
  );
  // Another console's mode.
  const mixed = await api.post('/timer-test/start', {
    port: 'COM3',
    device: null,
    console: { id: 'race-america-ac4', modeId: 'jac-chrono' },
  });
  assert.equal(mixed.status, 400);
  assert.ok(mixed.body.error.fields['console.modeId']);

  const stopped = await api.post('/timer-test/stop');
  const { truth, report } = stopped.body.session.files;
  const [item] = (await api.get('/timer-test/recordings')).body.items;
  assert.equal(item.truth, truth);
  assert.equal(item.report, report);
  const draft = await fetch(`${url}/api/v1/timer-test/recordings/${truth}`);
  assert.equal(draft.status, 200);
  assert.deepEqual(/** @type {any} */ (await draft.json()).events, [
    { type: 'start' },
    { type: 'resetStart' },
  ]);
  assert.equal((await fetch(`${url}/api/v1/timer-test/recordings/${report}`)).status, 200);
  assert.equal(
    (await fetch(`${url}/api/v1/timer-test/recordings/cap-nope.truth.json`)).status,
    404,
  );
});

test('behind a proxy, nobody gets in before setup', async (t) => {
  const { url } = await start(t, { AXTIME_TRUST_PROXY: '1' });
  const res = await apiClient(url).get('/timer-test');
  assert.equal(res.status, 403);
  assert.match(res.body.error.message, /only on the computer/);
});

test('after setup it takes timing.manage, scoped like the hardware page', async (t) => {
  const { url, db } = await start(t);
  const club = aClub(db);
  const other = aClub(db);
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id });
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  for (const [username, role, clubId] of /** @type {const} */ ([
    ['owner', 'owner', null],
    ['keeper', 'time_keeper', club.id],
    ['queuer', 'car_queuer', club.id],
    ['away', 'time_keeper', other.id],
  ])) {
    aUser(db, { clubId, username, role, passwordHash });
  }
  /** @param {string} username */
  const loginAs = async (username) => {
    const api = apiClient(url);
    assert.equal((await api.post('/auth/login', { username, password: PASSWORD })).status, 200);
    return api;
  };
  // Set up now, so this computer alone is no longer enough.
  assert.equal((await apiClient(url).get('/timer-test')).status, 401);
  assert.equal((await apiClient(url).post('/timer-test/stop')).status, 401);
  const keeper = await loginAs('keeper');
  assert.equal((await keeper.get('/timer-test')).status, 403);
  assert.equal((await (await loginAs('owner')).get('/timer-test')).status, 200);
  eventsRepo(db).setLive(event.id);
  assert.equal((await keeper.get('/timer-test')).status, 200);
  const started = await keeper.post('/timer-test/start', { port: 'COM3', device: null });
  assert.equal(started.status, 200);
  // Timing stays off the port while the test records.
  const busy = await keeper.post('/hardware/restart');
  assert.equal(busy.status, 409);
  assert.match(busy.body.error.message, /timer test is recording/);
  assert.equal((await keeper.post('/hardware/start')).status, 409);
  assert.equal((await keeper.post('/timer-test/stop')).status, 200);
  assert.equal((await keeper.post('/hardware/restart')).status, 200);
  const queuer = await loginAs('queuer');
  assert.equal((await queuer.get('/timer-test')).status, 403);
  assert.equal(
    (await queuer.post('/timer-test/start', { port: 'COM3', device: null })).status,
    403,
  );
  assert.equal((await (await loginAs('away')).get('/timer-test/recordings')).status, 403);
});

test('a recording zips, and sends to live.axti.me only with the box ticked', async (t) => {
  /** @type {{ headers: import('node:http').IncomingHttpHeaders, size: number }[]} */
  const received = [];
  const live = createServer((req, res) => {
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
    });
    req.on('end', () => {
      received.push({ headers: req.headers, size });
      res.writeHead(req.url === '/api/v1/captures' ? 201 : 404, {
        'content-type': 'application/json',
      });
      res.end(JSON.stringify({ receipt: 'CAP-7K3Q-M9XA', receivedAt: 'now', size }));
    });
  });
  await new Promise((resolve) => live.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => live.close());
  const address = /** @type {import('node:net').AddressInfo} */ (live.address());
  const { url, ports, db } = await start(t, {
    AXTIME_LIVE_URL: `http://127.0.0.1:${address.port}`,
  });
  const api = apiClient(url);
  const started = await api.post('/timer-test/start', { port: 'COM3', device: 'tlink-direct' });
  const file = started.body.session.file;
  ports[0].emit('data', Buffer.from('A000010000\r', 'latin1'));
  // Not while it records.
  assert.equal(
    (await api.post(`/timer-test/recordings/${file}/send`, { consent: true })).status,
    409,
  );
  assert.equal((await fetch(`${url}/api/v1/timer-test/recordings/${file}/zip`)).status, 409);
  await api.post('/timer-test/stop');

  const zip = await fetch(`${url}/api/v1/timer-test/recordings/${file}/zip`);
  assert.equal(zip.status, 200);
  assert.equal(zip.headers.get('content-type'), 'application/zip');
  assert.match(zip.headers.get('content-disposition') ?? '', /\.zip/);
  assert.equal(
    Buffer.from(await zip.arrayBuffer())
      .subarray(0, 2)
      .toString(),
    'PK',
  );

  assert.equal((await api.post(`/timer-test/recordings/${file}/send`, {})).status, 400);
  assert.equal(
    (await api.post(`/timer-test/recordings/${file}/send`, { consent: false })).status,
    400,
  );
  assert.equal(
    (await api.post('/timer-test/recordings/cap-nope.axtcap/send', { consent: true })).status,
    404,
  );
  assert.equal(received.length, 0);
  // Only an RM paired with the club on live sends; otherwise Download and email.
  const unpaired = await api.get('/timer-test/recordings');
  assert.equal(unpaired.body.canSend, false);
  assert.equal(unpaired.body.cannotSend, 'not-paired');
  assert.equal(unpaired.body.items[0].email.to, 'captures@axti.me');
  assert.match(unpaired.body.items[0].email.subject, /\.zip$/);
  const refused = await api.post(`/timer-test/recordings/${file}/send`, { consent: true });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error.message, /captures@axti\.me/);
  assert.equal(received.length, 0);
  // The only club with a key sends, never the demo club, and only for its admins: sending
  // speaks for the club, so not a Time Keeper.
  const club = aClub(db);
  const demo = aClub(db);
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  aUser(db, { clubId: club.id, username: 'admin', role: 'club_admin', passwordHash });
  // Club roles reach the timer test while their club's event is live.
  eventsRepo(db).setLive(anEvent(db, { clubId: club.id, seasonId: aSeason(db, club.id).id }).id);
  aUser(db, { clubId: club.id, username: 'keeper', role: 'time_keeper', passwordHash });
  /** @param {string} username */
  const loginAs = async (username) => {
    const signedIn = apiClient(url);
    const res = await signedIn.post('/auth/login', { username, password: PASSWORD });
    assert.equal(res.status, 200);
    return signedIn;
  };
  const admin = await loginAs('admin');
  const keeper = await loginAs('keeper');
  syncRepo(db).setClubKey(demo.id, 'demo-key');
  settingsRepo(db).set(DEMO_SETTINGS_KEY, { clubId: demo.id });
  assert.equal((await admin.get('/timer-test/recordings')).body.cannotSend, 'not-paired');
  syncRepo(db).setClubKey(club.id, 'club-key-1');
  assert.equal((await keeper.get('/timer-test/recordings')).body.cannotSend, 'not-allowed');
  assert.equal(
    (await keeper.post(`/timer-test/recordings/${file}/send`, { consent: true })).status,
    403,
  );
  // Two clubs with keys: a recording doesn't say whose it is, so it is emailed.
  const second = aClub(db);
  syncRepo(db).setClubKey(second.id, 'club-key-2');
  assert.equal((await admin.get('/timer-test/recordings')).body.cannotSend, 'not-paired');
  syncRepo(db).setClubKey(second.id, null);
  assert.equal(received.length, 0);
  const sent = await admin.post(`/timer-test/recordings/${file}/send`, {
    consent: true,
    club: 'Bay Solo',
  });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.id, 'CAP-7K3Q-M9XA');
  assert.equal(received[0].headers['x-capture-consent'], 'test-data');
  assert.equal(received[0].headers.authorization, 'Bearer club-key-1');
  // A plain recording, as its header says.
  assert.equal(received[0].headers['x-capture-mode'], 'live');
  assert.equal(received[0].headers['x-capture-club'], 'Bay%20Solo');
  assert.equal(received[0].headers['x-capture-timer'], 'tlink-direct');
  const list = await admin.get('/timer-test/recordings');
  assert.equal(list.body.canSend, true);
  assert.equal(list.body.items[0].sent.id, 'CAP-7K3Q-M9XA');
});

test('an event day: its recordings and runs, to download or send, for that club’s admins', async (t) => {
  /** @type {import('node:http').IncomingHttpHeaders[]} */
  const received = [];
  const live = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      received.push(req.headers);
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ receipt: 'CAP-EVNT-0001' }));
    });
  });
  await new Promise((resolve) => live.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => live.close());
  const address = /** @type {import('node:net').AddressInfo} */ (live.address());
  const { url, db, dataDir } = await start(t, {
    AXTIME_LIVE_URL: `http://127.0.0.1:${address.port}`,
  });
  const club = aClub(db);
  const other = aClub(db);
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id });
  const empty = anEvent(db, { clubId: club.id, seasonId: season.id });
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  for (const [username, role, clubId] of /** @type {const} */ ([
    ['admin', 'club_admin', club.id],
    ['queuer', 'car_queuer', club.id],
    ['keeper', 'time_keeper', club.id],
    ['away', 'club_admin', other.id],
  ])) {
    aUser(db, { clubId, username, role, passwordHash });
  }
  /** @param {string} username */
  const loginAs = async (username) => {
    const api = apiClient(url);
    assert.equal((await api.post('/auth/login', { username, password: PASSWORD })).status, 200);
    return api;
  };
  const at = Date.parse('2026-12-13T17:00:00.000Z');
  timerEventsRepo(db).record({
    eventId: event.id,
    source: 'hardware',
    kind: 'finish',
    rawMs: 45_123,
    stamp: '045123',
    at,
  });
  const captures = path.join(dataDir, 'captures');
  mkdirSync(captures, { recursive: true });
  const header = (iso) =>
    JSON.stringify({ device: 'tlink-direct', baud: 9600, splits: 0, capturedAt: iso, notes: '' });
  writeFileSync(
    path.join(captures, 'hw-20261213-163000-tlink-direct.axtcap'),
    `${header('2026-12-13T16:30:00.000Z')}\n{"t":1000,"b":"QQ=="}\n{"t":1800000,"b":"QQ=="}\n`,
  );
  writeFileSync(
    path.join(captures, 'hw-20261201-090000-tlink-direct.axtcap'),
    `${header('2026-12-01T09:00:00.000Z')}\n{"t":1000,"b":"QQ=="}\n`,
  );

  const path_ = `/events/${event.id}/timer-recording`;
  assert.equal((await apiClient(url).get(path_)).status, 401);
  assert.equal((await (await loginAs('queuer')).get(path_)).status, 403);
  // It speaks for the club: admins only, not the timing crew.
  assert.equal((await (await loginAs('keeper')).get(path_)).status, 403);
  const away = await loginAs('away');
  assert.equal((await away.get(path_)).status, 403);
  assert.equal((await away.post(`${path_}/send`, { consent: true })).status, 403);

  const admin = await loginAs('admin');
  assert.equal((await admin.get('/events/99999/timer-recording')).status, 404);
  const summary = await admin.get(path_);
  assert.equal(summary.status, 200);
  assert.deepEqual(
    summary.body.recordings.map((/** @type {{ name: string }} */ r) => r.name),
    ['hw-20261213-163000-tlink-direct.axtcap'],
  );
  assert.equal(summary.body.timerEvents, 1);
  // Not paired with live: Download and email, with the mail filled in.
  assert.equal(summary.body.canSend, false);
  assert.equal(summary.body.cannotSend, 'not-paired');
  assert.equal(summary.body.email.to, 'captures@axti.me');
  assert.match(summary.body.email.body, /Timer: tlink-direct/);
  assert.match(summary.body.email.subject, new RegExp(`event-${event.date}-${event.id}\\.zip`));
  assert.equal((await admin.post(`${path_}/send`, { consent: true })).status, 409);
  assert.equal(received.length, 0);
  // Another club's key doesn't count.
  syncRepo(db).setClubKey(other.id, 'other-key');
  assert.equal((await admin.get(path_)).body.canSend, false);
  syncRepo(db).setClubKey(club.id, 'club-key-1');
  const paired = (await admin.get(path_)).body;
  assert.equal(paired.canSend, true);
  assert.equal(paired.email.to, 'captures@axti.me');
  assert.equal(summary.body.sent, null);
  // A day with no timing has nothing to send.
  assert.deepEqual((await admin.get(`/events/${empty.id}/timer-recording`)).body.recordings, []);
  assert.equal(
    (await admin.post(`/events/${empty.id}/timer-recording/send`, { consent: true })).status,
    409,
  );

  const zip = await fetch(`${url}/api/v1${path_}/zip`, {
    headers: { cookie: String(admin.cookie) },
  });
  assert.equal(zip.status, 200);
  assert.equal(zip.headers.get('content-type'), 'application/zip');

  assert.equal((await admin.post(`${path_}/send`, { consent: false })).status, 400);
  assert.equal(received.length, 0);
  const sent = await admin.post(`${path_}/send`, {
    consent: true,
    note: 'Two eyes swapped mid-day',
  });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.id, 'CAP-EVNT-0001');
  assert.equal(received[0]['x-capture-mode'], 'event-day');
  assert.equal(received[0].authorization, 'Bearer club-key-1');
  assert.equal(received[0]['x-capture-timer'], 'tlink-direct');
  const after = (await admin.get(path_)).body;
  assert.equal(after.sent.id, 'CAP-EVNT-0001');
  assert.equal(after.tooBig, false);
  // Never the demo club's events: its logins are public and the recordings are the real timer's.
  settingsRepo(db).set(DEMO_SETTINGS_KEY, { clubId: club.id });
  assert.equal((await admin.get(path_)).status, 404);
});
