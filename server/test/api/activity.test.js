// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { io as connect } from 'socket.io-client';
import {
  actorOf,
  CSV_MAX_ROWS,
  paramsFromPath,
  parseClient,
  plainIp,
} from '../../src/api/activity.js';
import { hashPassword } from '../../src/auth/password.js';
import { startServer } from '../../src/index.js';
import { aClub, anEvent, aSeason, aUser, TEST_HASH_PARAMS } from '../builders.js';
import { apiClient } from '../helpers/client.js';
import { keepIdleConnections } from '../helpers/http.js';
import { startTestServer } from '../helpers/server.js';
import { tempDir } from '../helpers/tmp.js';

const PASSWORD = 'a long test password';
const HOUR = 60 * 60 * 1000;

/** @param {import('node:test').TestContext} t */
async function setup(t) {
  const { url, running } = await startTestServer(t, { env: { AXTIME_RATE_LIMIT: '0' } });
  const { db } = running;
  const club = aClub(db, { shortName: 'home' });
  const other = aClub(db, { shortName: 'away' });
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id }, { name: 'Today' });
  const otherSeason = aSeason(db, other.id);
  const otherEvent = anEvent(db, { clubId: other.id, seasonId: otherSeason.id });
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  aUser(db, { clubId: null, username: 'owner', role: 'owner', passwordHash });
  aUser(db, { clubId: club.id, username: 'admin', role: 'club_admin', passwordHash });
  aUser(db, { clubId: other.id, username: 'awayadmin', role: 'club_admin', passwordHash });
  aUser(db, { clubId: club.id, username: 'keeper', role: 'time_keeper', passwordHash });
  /** @param {string} username */
  const loginAs = async (username) => {
    const api = apiClient(url);
    assert.equal((await api.post('/auth/login', { username, password: PASSWORD })).status, 200);
    return api;
  };
  const activity = /** @type {NonNullable<typeof running.activity>} */ (running.activity);
  return { url, db, club, event, otherEvent, loginAs, activity };
}

test('the client header, addresses and route parameters', () => {
  assert.deepEqual(parseClient('web/3.0.0-alpha.6'), { app: 'web', appVersion: '3.0.0-alpha.6' });
  assert.deepEqual(parseClient(' ios/1.0.3 '), { app: 'ios', appVersion: '1.0.3' });
  for (const junk of [
    undefined,
    '',
    'Mozilla/5.0 (X11)',
    'web',
    'WEB/1',
    `web/${'9'.repeat(50)}`,
  ]) {
    assert.deepEqual(parseClient(junk), { app: 'unknown', appVersion: null }, String(junk));
  }
  assert.equal(plainIp('::ffff:192.168.1.20'), '192.168.1.20');
  assert.equal(plainIp('fe80::1'), 'fe80::1');
  assert.equal(plainIp(undefined), null);
  assert.deepEqual(paramsFromPath('/events/:eventId/timing/finish', '/events/7/timing/finish'), {
    eventId: '7',
  });
  assert.deepEqual(paramsFromPath('/events/:id', '/events/7/x'), {});
  assert.deepEqual(actorOf(null), { actor: 'visitor', role: null, session: null });
});

test('writes, refusals and failed sign-ins are logged with who, app and result', async (t) => {
  const { url, club, event, loginAs, activity } = await setup(t);
  const path = `/events/${event.id}/worker-pins`;
  const body = { roles: ['cone_counter'], expiresAt: Date.now() + 4 * HOUR };

  const keeper = await loginAs('keeper');
  assert.equal((await keeper.post(path, body)).status, 403);
  // A device that names its app (the web app always does).
  const sent = await fetch(`${url}/api/v1${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: /** @type {string} */ ((await loginAs('admin')).cookie),
      'x-axtime-client': 'ios/1.0.3',
    },
    body: JSON.stringify(body),
  });
  assert.equal(sent.status, 201);
  const pin = /** @type {any} */ (await sent.json()).items[0].pin;
  assert.equal(
    (await apiClient(url).post('/auth/login', { username: 'admin', password: 'wrong one' })).status,
    401,
  );

  const rows = activity.list({ limit: 50 });
  const refused = rows.find((r) => r.actor === 'keeper' && r.status === 403);
  assert.ok(refused, 'the refusal');
  assert.equal(refused.action, 'POST /events/:id/worker-pins');
  assert.equal(refused.errorCode, 'forbidden');
  assert.equal(refused.eventId, event.id, 'the event, though Express dropped the params');
  assert.equal(refused.clubId, club.id, 'the club, from the event');
  assert.equal(refused.role, 'time_keeper');
  assert.equal(refused.ip, '127.0.0.1');
  assert.match(String(refused.session), /^[0-9a-f]{8}$/);

  const made = rows.find((r) => r.actor === 'admin' && r.action === 'POST /events/:id/worker-pins');
  assert.ok(made);
  assert.deepEqual([made.status, made.app, made.appVersion], [201, 'ios', '1.0.3']);
  assert.equal(typeof made.ms, 'number');

  const failed = rows.find((r) => r.action === 'POST /auth/login' && r.status === 401);
  assert.ok(failed, 'a failed sign-in, counted by address');
  assert.deepEqual([failed.actor, failed.ip, failed.count], ['visitor', '127.0.0.1', 1]);
  const signedIn = rows.find((r) => r.action === 'POST /auth/login' && r.actor === 'keeper');
  assert.ok(signedIn, 'a sign-in names who signed in');
  assert.deepEqual(
    [signedIn.status, signedIn.clubId, signedIn.role],
    [200, club.id, 'time_keeper'],
  );

  // Nothing from a body is kept: not the password tried, not the PIN made.
  const text = JSON.stringify(activity.list({ limit: 500 }));
  for (const secret of [PASSWORD, 'wrong one', pin]) assert.ok(!text.includes(secret), secret);
});

test('reads are counted, not logged; a staff read that fails is logged', async (t) => {
  const { url, event, loginAs, activity } = await setup(t);
  const visitor = apiClient(url);
  for (let i = 0; i < 3; i++) await visitor.get(`/events/${event.id}`);
  assert.equal((await visitor.get('/events/999999')).status, 404);
  const keeper = await loginAs('keeper');
  assert.equal((await keeper.get(`/events/${event.id}/worker-pins`)).status, 403);
  activity.stop();
  const rows = activity.list({ limit: 100 });
  assert.equal(
    rows.filter((r) => r.action.startsWith('GET') && r.actor !== 'visitor').length,
    1,
    'only the staff 403',
  );
  const visitorReads = rows.filter((r) => r.action === 'reads' && r.actor === 'visitor');
  assert.deepEqual(
    visitorReads.map((r) => [r.status, r.count]),
    [[200, 3]],
  );
  // A visitor's failed read is a refusal: counted per address and minute, with its error.
  const refused = rows.find((r) => r.actor === 'visitor' && r.status === 404);
  assert.equal(refused?.action, 'GET /events/:id');
  assert.equal(refused?.ip, '127.0.0.1');
  assert.equal(refused?.errorCode, 'not_found');
  assert.equal(refused?.count, 1);
});

test('live update connections: visitors counted, staff logged with their club', async (t) => {
  const { url, club, loginAs, activity } = await setup(t);
  const keeper = await loginAs('keeper');
  const staff = connect(url, {
    transports: ['websocket'],
    extraHeaders: { cookie: /** @type {string} */ (keeper.cookie) },
    auth: { client: 'ios/1.0.3' },
    reconnection: false,
  });
  t.after(() => staff.close());
  await new Promise((resolve) => staff.once('connect', () => resolve(undefined)));
  const socket = connect(url, {
    transports: ['websocket'],
    auth: { client: 'android/2.1.0' },
    reconnection: false,
  });
  t.after(() => socket.close());
  await new Promise((resolve) => socket.once('connect', () => resolve(undefined)));
  socket.close();
  // The server notices the close a moment later.
  for (let i = 0; i < 50; i++) {
    if (activity.list().some((r) => r.action === 'socket.disconnect')) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const rows = activity.list();
  const visitor = rows.find((r) => r.action === 'socket.connect' && r.actor === 'visitor');
  assert.ok(visitor);
  assert.deepEqual([visitor.app, visitor.count, visitor.ip], ['android', 1, '127.0.0.1']);
  assert.ok(rows.some((r) => r.action === 'socket.disconnect' && r.actor === 'visitor'));
  const tablet = rows.find((r) => r.action === 'socket.connect' && r.actor === 'keeper');
  assert.ok(tablet, 'a staff socket has its own line');
  assert.deepEqual(
    [tablet.app, tablet.appVersion, tablet.clubId, tablet.role],
    ['ios', '1.0.3', club.id, 'time_keeper'],
  );
});

test('the Activity page: owner sees all, club admins their club, others nothing', async (t) => {
  const { url, event, otherEvent, loginAs } = await setup(t);
  const awayAdmin = await loginAs('awayadmin');
  assert.equal(
    (await awayAdmin.post(`/events/${otherEvent.id}/worker-pins`, { roles: ['bogus'] })).status,
    400,
  );
  const admin = await loginAs('admin');
  assert.equal(
    (await admin.post(`/events/${event.id}/worker-pins`, { roles: ['bogus'] })).status,
    400,
  );

  assert.equal((await apiClient(url).get('/activity')).status, 401);
  assert.equal((await (await loginAs('keeper')).get('/activity')).status, 403);
  assert.equal((await admin.get('/activity?limit=0')).status, 400);
  assert.equal((await admin.get('/activity?nope=1')).status, 400);

  const mine = await admin.get('/activity?errorsOnly=1');
  assert.equal(mine.status, 200);
  assert.ok(mine.body.items.length > 0);
  assert.ok(
    mine.body.items.every((/** @type {any} */ r) => r.clubId === event.clubId),
    'own club',
  );
  const all = await (await loginAs('owner')).get('/activity?errorsOnly=1');
  const clubs = new Set(all.body.items.map((/** @type {any} */ r) => r.clubId));
  assert.ok(clubs.has(event.clubId) && clubs.has(otherEvent.clubId), 'every club');
  const one = await admin.get('/activity?limit=1');
  assert.equal(one.body.items.length, 1);
  assert.equal(one.body.more, true);
  const [top] = one.body.items;
  const next = await admin.get(`/activity?limit=1&beforeAt=${top.at}&beforeId=${top.id}`);
  assert.equal(next.status, 200);
  assert.notEqual(next.body.items[0].id, top.id, 'the next page starts after the last line');
  assert.ok(next.body.items[0].at <= top.at);
});

test('the CSV leaves addresses out unless asked', async (t) => {
  const { url, event, loginAs } = await setup(t);
  const admin = await loginAs('admin');
  await admin.post(`/events/${event.id}/worker-pins`, { roles: ['bogus'] });
  const csv = async (/** @type {string} */ q) => {
    const res = await fetch(`${url}/api/v1/activity.csv${q}`, {
      headers: { cookie: /** @type {string} */ (admin.cookie) },
    });
    assert.equal(res.status, 200);
    assert.match(String(res.headers.get('content-type')), /text\/csv/);
    return res.text();
  };
  const without = await csv('?errorsOnly=1');
  assert.ok(!without.includes('127.0.0.1'));
  assert.match(without, /POST \/events\/:id\/worker-pins/);
  const withIp = await csv('?errorsOnly=1&ip=1');
  assert.ok(withIp.includes('127.0.0.1'));
  assert.match(withIp.split('\r\n')[0], /,IP,/);
});

test('a CSV past its line limit keeps the newest and says so', async (t) => {
  const { url, running } = await startTestServer(t, { env: { AXTIME_RATE_LIMIT: '0' } });
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  aUser(running.db, { clubId: null, username: 'owner', role: 'owner', passwordHash });
  const owner = apiClient(url);
  await owner.post('/auth/login', { username: 'owner', password: PASSWORD });
  const activity = /** @type {NonNullable<typeof running.activity>} */ (running.activity);
  for (let i = 0; i < CSV_MAX_ROWS + 5; i++) {
    activity.record({ action: 'POST /x', actor: 'owner', status: 200, at: 1_000 + i });
  }
  const res = await fetch(`${url}/api/v1/activity.csv`, {
    headers: { cookie: /** @type {string} */ (owner.cookie) },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-axtime-truncated'), String(CSV_MAX_ROWS));
  const lines = (await res.text()).trim().split('\r\n');
  assert.equal(lines.length, CSV_MAX_ROWS + 1, 'a header and the newest lines');
});

test('without its log file, the Activity page gets a reason, not a 404', async (t) => {
  const dataDir = tempDir(t);
  // A folder where the file should be: it can't be opened, and RM starts without the log.
  mkdirSync(path.join(dataDir, 'activity.db'));
  const running = await startServer({
    env: { AXTIME_DATA_DIR: dataDir, AXTIME_PORT: '0', AXTIME_HOST: '127.0.0.1' },
    stdout: null,
  });
  keepIdleConnections(running.server);
  t.after(() => running.stop());
  assert.equal(running.activity, null);
  const url = `http://127.0.0.1:${running.port}`;
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  aUser(running.db, { clubId: null, username: 'owner', role: 'owner', passwordHash });
  const owner = apiClient(url);
  assert.equal(
    (await owner.post('/auth/login', { username: 'owner', password: PASSWORD })).status,
    200,
  );
  const res = await owner.get('/activity');
  assert.equal(res.status, 409);
  assert.match(res.body.error.message, /activity log isn’t available/);
  assert.equal((await apiClient(url).get('/activity')).status, 401);
});
