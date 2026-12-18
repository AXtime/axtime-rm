// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { io } from 'socket.io-client';
import { hashPassword } from '../../src/auth/password.js';
import { runGroupsRepo } from '../../src/db/repos/runGroups.js';
import { EVENTS, STREAMS } from '../../src/realtime/events.js';
import { aClub, anEvent, aSeason, aUser, TEST_HASH_PARAMS } from '../builders.js';
import { apiClient } from '../helpers/client.js';
import { startTestServer } from '../helpers/server.js';

const PASSWORD = 'a long test password';

/** @param {import('node:test').TestContext} t */
async function setup(t) {
  const { url, running } = await startTestServer(t);
  const { db } = running;
  const club = aClub(db, { shortName: 'home' });
  const other = aClub(db, { shortName: 'away' });
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id });
  const second = anEvent(db, { clubId: club.id, seasonId: season.id });
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  for (const [username, role, clubId] of /** @type {const} */ ([
    ['keeper', 'time_keeper', club.id],
    ['reg', 'registrar', club.id],
    ['boss', 'event_admin', club.id],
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
  return { url, db, event, second, loginAs, path: `/events/${event.id}/announcements` };
}

/** @param {{ id: number, at: number }} a */
const removePath = (a) => `/announcements/${a.id}?at=${a.at}`;

test('the Time Keeper announces, everyone reads, and it can be removed', async (t) => {
  const { url, db, event, loginAs, path } = await setup(t);
  const [red] = runGroupsRepo(db).list(event.id);
  const keeper = await loginAs('keeper');
  const anyone = apiClient(url);

  const made = await keeper.post(path, { text: '  Lunch\n at  noon ' });
  assert.equal(made.status, 201);
  const { announcement } = made.body;
  assert.equal(announcement.text, 'Lunch at noon');
  assert.equal(announcement.runGroupId, null);
  assert.equal(announcement.runGroup, null);
  assert.equal(announcement.showUntil - announcement.at, 30 * 60_000);

  const forRed = await keeper.post(path, { text: 'To grid', runGroupId: red.id, showMinutes: 120 });
  assert.deepEqual(forRed.body.announcement.runGroup, {
    id: red.id,
    name: red.name,
    color: red.color,
  });

  const list = await anyone.get(path);
  assert.equal(list.status, 200);
  assert.ok(Math.abs(list.body.serverTime - Date.now()) < 60_000);
  assert.deepEqual(
    list.body.items.map((/** @type {any} */ a) => a.text),
    ['To grid', 'Lunch at noon'],
  );

  assert.equal((await keeper.del(removePath(announcement))).status, 204);
  assert.equal((await keeper.del(removePath(announcement))).status, 404);
  assert.equal((await anyone.get(path)).body.items.length, 1);
  const actions = db
    .prepare("SELECT action FROM audit_log WHERE action LIKE 'announcement.%' ORDER BY id")
    .all()
    .map((r) => r.action);
  assert.deepEqual(actions, ['announcement.create', 'announcement.create', 'announcement.delete']);
});

test('removing needs when it was sent, so a reused id never takes off another message', async (t) => {
  const { loginAs, path } = await setup(t);
  const keeper = await loginAs('keeper');
  const { announcement } = (await keeper.post(path, { text: 'After the restore' })).body;

  const unsaid = await keeper.del(`/announcements/${announcement.id}`);
  assert.equal(unsaid.status, 400);
  assert.ok(unsaid.body.error.fields.at);
  const old = { id: announcement.id, at: announcement.at - 60_000 };
  assert.equal((await keeper.del(removePath(old))).status, 404);
  assert.equal((await keeper.get(path)).body.items.length, 1);
  assert.equal((await keeper.del(removePath(announcement))).status, 204);
});

test('announcements: bad bodies and other roles are refused', async (t) => {
  const { url, db, event, second, loginAs, path } = await setup(t);
  const keeper = await loginAs('keeper');
  const [otherEventsGroup] = runGroupsRepo(db).list(second.id);
  for (const [body, field] of /** @type {const} */ ([
    [{}, 'text'],
    [{ text: '   ' }, 'text'],
    [{ text: 'x'.repeat(281) }, 'text'],
    [{ text: 'Hi', showMinutes: 5 }, 'showMinutes'],
    [{ text: 'Hi', runGroupId: otherEventsGroup.id }, 'runGroupId'],
  ])) {
    const res = await keeper.post(path, body);
    assert.equal(res.status, 400);
    assert.ok(res.body.error.fields[field], field);
  }
  assert.equal((await keeper.post('/events/9999/announcements', { text: 'Hi' })).status, 404);
  assert.equal((await apiClient(url).get('/events/9999/announcements')).status, 404);

  const { announcement } = (await keeper.post(path, { text: 'Hi' })).body;
  assert.equal((await apiClient(url).post(path, { text: 'Hi' })).status, 401);
  assert.equal((await apiClient(url).del(removePath(announcement))).status, 401);
  for (const name of ['reg', 'away']) {
    const api = await loginAs(name);
    assert.equal((await api.post(path, { text: 'Hi' })).status, 403);
    assert.equal((await api.del(removePath(announcement))).status, 403);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM announcements').get()?.n, 1);
  assert.equal(event.id, announcement.eventId);
});

test('the announcements stream is public and sends the whole list on each change', async (t) => {
  const { url, db, event, loginAs, path } = await setup(t);
  const keeper = await loginAs('keeper');
  await keeper.post(path, { text: 'First' });
  const phone = io(url, { transports: ['websocket'], reconnection: false });
  t.after(() => phone.disconnect());
  /** @param {string} name @returns {Promise<any>} */
  const next = (name) => new Promise((resolve) => phone.once(name, resolve));

  const init = next(EVENTS.ANNOUNCEMENTS_INIT);
  const joined = await phone.timeout(2000).emitWithAck(EVENTS.STREAM_JOIN, {
    eventId: event.id,
    stream: STREAMS.ANNOUNCEMENTS,
  });
  assert.equal(joined.ok, true);
  const snapshot = await init;
  assert.deepEqual(
    snapshot.items.map((/** @type {any} */ a) => a.text),
    ['First'],
  );

  // Each update, in the order it came.
  /** @type {any[]} */
  const updates = [];
  phone.on(EVENTS.ANNOUNCEMENTS_UPDATE, (m) => updates.push(m));
  const texts = async (/** @type {number} */ n) => {
    while (updates.length < n) await next(EVENTS.ANNOUNCEMENTS_UPDATE);
    return updates[n - 1].items.map((/** @type {any} */ a) => a.text);
  };

  const { announcement } = (await keeper.post(path, { text: 'Second' })).body;
  assert.deepEqual(await texts(1), ['Second', 'First']);
  assert.equal(updates[0].seq, snapshot.seq + 1);
  assert.equal(typeof updates[0].serverTime, 'number');

  await keeper.del(removePath(announcement));
  assert.deepEqual(await texts(2), ['First']);

  const [red] = runGroupsRepo(db).list(event.id);
  const toRed = (await keeper.post(path, { text: 'To grid', runGroupId: red.id })).body;
  assert.ok(toRed.announcement.id > announcement.id, 'an id is never handed out twice');
  assert.deepEqual(await texts(3), ['To grid', 'First']);

  // A deleted run group takes its messages off open screens.
  const boss = await loginAs('boss');
  const put = await boss.put(`/events/${event.id}/run-groups`, {
    runGroups: [{ name: 'Blue', color: '#2244cc' }],
  });
  assert.equal(put.status, 200);
  assert.deepEqual(await texts(4), ['First']);
});
