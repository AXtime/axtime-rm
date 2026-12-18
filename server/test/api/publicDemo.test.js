// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { workerPinsRepo } from '../../src/db/repos/workerPins.js';
import { aClub, anEvent, aSeason, aUser, TEST_HASH_PARAMS } from '../builders.js';
import { apiClient } from '../helpers/client.js';
import { testDb } from '../helpers/db.js';
import { listen } from '../helpers/http.js';
import { memoryLogger } from '../helpers/log.js';

const PASSWORD = 'a long test password';
const PIN = '333333';

/**
 * @param {import('node:test').TestContext} t
 * @param {{ publicDemo?: boolean, users?: boolean }} [options]
 */
async function setup(t, { publicDemo = true, users = true } = {}) {
  const db = testDb(t, { clock: Date.now });
  const club = aClub(db, { shortName: 'demo' });
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id });
  if (users) {
    const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
    aUser(db, { clubId: null, username: 'owner', role: 'owner', passwordHash });
  }
  workerPinsRepo(db).put({
    eventId: event.id,
    role: 'car_queuer',
    pinHash: await hashPassword(PIN, TEST_HASH_PARAMS),
    expiresAt: Date.now() + 60 * 60 * 1000,
  });
  const app = createApp({ log: memoryLogger(), version: 'test', db, publicDemo });
  const url = await listen(t, app);
  return { url, event };
}

test('a public demo refuses password sign-in, with a reason, even for the owner', async (t) => {
  const { url } = await setup(t);
  const res = await apiClient(url).post('/auth/login', { username: 'owner', password: PASSWORD });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'forbidden');
  assert.match(res.body.error.message, /Sign in with an event PIN/);
});

test('the refusals can’t be dodged with another case or a trailing slash', async (t) => {
  const { url } = await setup(t);
  const api = apiClient(url);
  for (const path of ['/AUTH/Login', '/auth/login/', '/Auth/login//']) {
    const res = await api.post(path, { username: 'owner', password: PASSWORD });
    assert.equal(res.status, 403, path);
  }
  assert.equal((await api.post('/Demo/refresh/', {})).status, 403);
  assert.deepEqual((await api.get('/Setup/Status/')).body, { needsSetup: false });
});

test('a public demo refuses every file upload', async (t) => {
  const { url, event } = await setup(t);
  for (const path of ['/photos/1/display', `/events/${event.id}/course-map`, '/backups/restore']) {
    const res = await fetch(`${url}/api/v1${path}`, {
      method: path.startsWith('/photos') ? 'PUT' : 'POST',
      headers: { 'x-axtime-upload': '1', 'content-type': 'image/jpeg' },
      body: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    });
    assert.equal(res.status, 403, path);
    const body = /** @type {any} */ (await res.json());
    assert.match(body.error.message, /Uploading files is off/);
  }
});

test('an event PIN still signs in on a public demo', async (t) => {
  const { url, event } = await setup(t);
  const api = apiClient(url);
  const res = await api.post(`/events/${event.id}/worker-login`, { role: 'car_queuer', pin: PIN });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal((await api.get('/auth/me')).body.role, 'car_queuer');
});

test('a public demo never offers the setup wizard and refuses setting up', async (t) => {
  const { url } = await setup(t, { users: false });
  const api = apiClient(url);
  assert.deepEqual((await api.get('/setup/status')).body, { needsSetup: false });
  const res = await api.post('/setup', {});
  assert.equal(res.status, 403);
  assert.match(res.body.error.message, /sets itself up/);
});

test('a public demo refuses photo uploads and the demo controls, but shows the demo', async (t) => {
  const { url, event } = await setup(t);
  const api = apiClient(url);
  await api.post(`/events/${event.id}/worker-login`, { role: 'car_queuer', pin: PIN });
  for (const [method, path] of /** @type {const} */ ([
    ['post', `/events/${event.id}/photos`],
    ['post', `/events/${event.id}/photo-sessions`],
    ['post', `/events/${event.id}/announcements`],
    ['del', '/announcements/1'],
    ['put', '/demo/timer'],
    ['post', '/demo/refresh'],
    ['del', '/demo'],
  ])) {
    const res = await api[method](path, {});
    assert.equal(res.status, 403, `${method} ${path}`);
    assert.equal(res.body.error.code, 'forbidden');
    assert.match(res.body.error.message, /public demo/);
  }
  assert.equal((await api.get('/demo')).status, 200);
});

test('a public demo shows its photos but nobody can change them, even with a desk PIN', async (t) => {
  const { url, event } = await setup(t);
  const api = apiClient(url);
  await api.post(`/events/${event.id}/worker-login`, { role: 'car_queuer', pin: PIN });
  for (const [method, path] of /** @type {const} */ ([
    ['patch', '/photos/1'],
    ['del', '/photos/1'],
    ['post', '/photos/1/save-for-car'],
    ['post', '/members/1/car-photos'],
    ['put', '/members/1/car-photo'],
    ['post', `/events/${event.id}/photos/approve`],
    ['post', `/events/${event.id}/photo-blocks`],
    ['patch', '/PHOTOS/1/'],
  ])) {
    const res = await api[method](path, {});
    assert.equal(res.status, 403, `${method} ${path}`);
    assert.match(res.body.error.message, /only be looked at/);
  }
  // Reads go past the guard (this test server has photos off, so the gallery isn't found).
  assert.notEqual((await api.get(`/events/${event.id}/photos`)).status, 403);
});

test('GET /connect says when RM is a public demo', async (t) => {
  const demo = await setup(t);
  assert.equal((await apiClient(demo.url).get('/connect')).body.publicDemo, true);
  const club = await setup(t, { publicDemo: false });
  assert.equal((await apiClient(club.url).get('/connect')).body.publicDemo, false);
  const res = await apiClient(club.url).post('/auth/login', {
    username: 'owner',
    password: PASSWORD,
  });
  assert.equal(res.status, 200, 'a club’s own RM still signs in with passwords');
});

// Reads pass (like every GET on the demo); every write is refused.
test('a public demo refuses pairing a backup computer from either side', async (t) => {
  const { url } = await setup(t);
  const api = apiClient(url);
  for (const res of [
    await api.post('/backup-computer/window', {}),
    await api.del('/backup-computer'),
    await api.post('/setup/backup-computer', { address: '10.0.0.1' }),
    await api.post('/replica/pair/hello', {}),
    await api.post('/replica/unpair', {}),
  ]) {
    assert.equal(res.status, 403);
    assert.match(res.body.error.message, /backup computer/);
  }
});
