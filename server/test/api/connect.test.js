// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLanOrigin } from '../../src/api/connect.js';
import { eventsRepo } from '../../src/db/repos/events.js';
import { runGroupsRepo } from '../../src/db/repos/runGroups.js';
import { createConnectInfo } from '../../src/services/connectInfo.js';
import { createSync } from '../../src/services/sync.js';
import { VERSION } from '../../src/version.js';
import { aClub, anEvent, aSeason } from '../builders.js';
import { apiClient } from '../helpers/client.js';
import { testDb } from '../helpers/db.js';
import { startTestServer } from '../helpers/server.js';

test('GET /connect is public and names this RM, what it can do and the live event', async (t) => {
  const { url, running } = await startTestServer(t);
  const { db } = running;
  const api = apiClient(url);

  const none = await api.get('/connect');
  assert.equal(none.status, 200);
  assert.equal(none.body.app, 'axtime-rm');
  assert.equal(none.body.version, VERSION);
  assert.equal(none.body.api, '/api/v1');
  assert.ok(none.body.capabilities.includes('worker-pin-login'));
  assert.ok(none.body.capabilities.includes('live-status'));
  assert.ok(none.body.capabilities.includes('entry-codes'));
  assert.ok(none.body.capabilities.includes('car-photos'));
  assert.ok(none.body.capabilities.includes('event-photos'));
  assert.ok(none.body.capabilities.includes('timer-status'));
  assert.equal(none.body.liveEvent, null);
  // The test server's timer is off: its state, and nothing about its port or settings.
  assert.deepEqual(none.body.timer, { state: 'disabled', garbled: false, battery: null });
  // Not paired: no page elsewhere may read it from a browser, not even one on the local network.
  const lan = await fetch(`${url}/api/v1/connect`, { headers: { origin: 'http://192.168.4.20' } });
  assert.equal(lan.headers.get('access-control-allow-origin'), null);

  const club = aClub(db, { name: 'Home Club', shortName: 'home' });
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id }, { name: 'Event 3' });
  const events = eventsRepo(db);
  events.setLive(event.id);
  const [red] = runGroupsRepo(db).replaceAll(event.id, [{ name: 'Red', color: '#d32f2f' }]);
  events.setSession(event.id, 1, red.id);

  const live = await api.get('/connect');
  assert.equal(live.headers.get('cache-control'), 'no-store');
  assert.deepEqual(live.body.liveEvent, {
    id: event.id,
    name: 'Event 3',
    date: event.date,
    club: { id: club.id, name: 'Home Club', shortName: 'home' },
    sessions: event.sessions,
    currentSession: 1,
    currentRunGroup: { id: red.id, name: 'Red', color: '#d32f2f' },
    liveSync: { status: 'off', liveUrl: null },
  });
});

test('the live sync status shows the word and, once published, the live page only', (t) => {
  const db = testDb(t);
  const club = aClub(db);
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id });
  eventsRepo(db).setLive(event.id);
  const sync = createSync({ db, clock: () => 1_000 });
  const info = createConnectInfo({ db, version: '3.0.0', sync });

  assert.deepEqual(info().liveEvent?.liveSync, { status: 'off', liveUrl: null });
  sync.publish(event.id);
  assert.deepEqual(info().liveEvent?.liveSync, { status: 'no_key', liveUrl: null });
  sync.setClubKey(club.id, 'test-club-key-0001');
  const waiting = info().liveEvent?.liveSync;
  assert.ok(waiting && ['waiting', 'up_to_date'].includes(waiting.status));
  assert.deepEqual(Object.keys(waiting ?? {}).sort(), ['liveUrl', 'status']);
  sync.pause(event.id);
  assert.equal(info().liveEvent?.liveSync.status, 'paused');

  // live.axti.me turned off on this computer: nothing goes out, so it reads as off.
  const offline = createConnectInfo({ db, version: '3.0.0', sync, liveEnabled: false });
  assert.deepEqual(offline().liveEvent?.liveSync, { status: 'off', liveUrl: null });
});

test('the timer shows its state, unreadable data and batteries, never its settings or log', (t) => {
  const db = testDb(t);
  /** @type {any} */
  let status = {
    settings: { enabled: true, port: '/dev/ttyUSB0', interface: 'tlink-direct' },
    state: 'connected',
    error: 'secret detail',
    battery: { A: 7, Z: 3 },
    onCourse: 1,
    replay: null,
    log: [{ at: 1, level: 'info', text: 'Opened /dev/ttyUSB0' }],
    garbled: false,
  };
  const info = createConnectInfo({ db, version: '3.0.0', hardware: { status: () => status } });
  assert.deepEqual(info().timer, { state: 'connected', garbled: false, battery: { A: 7, Z: 3 } });
  status = { ...status, state: 'reconnecting', garbled: true, battery: null };
  assert.deepEqual(info().timer, { state: 'reconnecting', garbled: true, battery: null });

  // No hardware manager at all (an app built without one): no timer.
  assert.equal(createConnectInfo({ db, version: '3.0.0' })().timer, null);
});

test('isLanOrigin accepts local addresses and .local names only', () => {
  for (const ok of [
    'http://10.0.0.6:5181',
    'http://192.168.1.2',
    'http://[fe80::1]:5181',
    'http://axtime.local:5181',
  ]) {
    assert.equal(isLanOrigin(ok), true, ok);
  }
  for (const no of ['http://example.test', 'http://8.8.8.8', 'null', 'not a url']) {
    assert.equal(isLanOrigin(no), false, no);
  }
});
