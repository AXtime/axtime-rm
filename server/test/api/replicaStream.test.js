// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { io as connect } from 'socket.io-client';
import { hashPassword } from '../../src/auth/password.js';
import { eventsRepo } from '../../src/db/repos/events.js';
import { replicaLogRepo } from '../../src/db/repos/replicaLog.js';
import { EVENTS, STREAMS } from '../../src/realtime/events.js';
import { NODE_FILE } from '../../src/standby/node.js';
import { aClub, anEvent, aParticipant, aSeason, aUser, TEST_HASH_PARAMS } from '../builders.js';
import { apiClient } from '../helpers/client.js';
import { dumpTables } from '../helpers/replica.js';
import { startTestServer } from '../helpers/server.js';
import { removeWhenFree } from '../helpers/tmp.js';

const PASSWORD = 'a long test password';
const ENV = { AXTIME_RATE_LIMIT: '0' };

/** @param {() => Promise<boolean> | boolean} ready @param {string} what */
async function until(ready, what) {
  const deadline = Date.now() + 20_000;
  while (!(await ready())) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * A main computer with a club, its staff and an event, paired with a backup computer.
 * @param {import('node:test').TestContext} t
 */
async function pairedComputers(t) {
  const main = await startTestServer(t, { env: ENV });
  // The backup's folder outlives its first server: the last test starts it again.
  const spareDir = mkdtempSync(path.join(tmpdir(), 'axtime-spare-'));
  const spare = await startTestServer(t, { env: ENV, dataDir: spareDir });
  const { db } = main.running;
  const club = aClub(db);
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  aUser(db, { clubId: club.id, username: 'admin', role: 'club_admin', passwordHash });
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id });
  const carNumber = '7';
  aParticipant(db, event.id, { carNumber });
  const keeper = apiClient(main.url);
  assert.equal(
    (await keeper.post('/auth/login', { username: 'admin', password: PASSWORD })).status,
    200,
  );
  const spareApi = apiClient(spare.url);
  await keeper.post('/backup-computer/window');
  const joined = await spareApi.post('/setup/backup-computer', {
    address: main.url.replace(/^http:\/\//, ''),
  });
  const check = joined.body.status.joining.check;
  await keeper.post('/backup-computer/confirm', { match: true, check });
  await spareApi.post('/setup/backup-computer/confirm', { match: true });
  await until(
    async () => (await apiClient(spare.url).get('/backup-computer/state')).body.role === 'standby',
    'the spare to become the backup computer',
  );
  const lastSeq = () => replicaLogRepo(db).last()?.seq ?? 0;
  /** The backup computer has applied everything the main computer logged. */
  const caughtUp = async () => {
    const state = (await apiClient(spare.url).get('/backup-computer/state')).body;
    return state.health?.state === 'in-sync' && state.health.seq === lastSeq();
  };
  return { main, spare, spareDir, keeper, event, club, carNumber, caughtUp };
}

test('copy stream: the backup computer copies the main computer and follows each change', async (t) => {
  const { main, spare, keeper, event, caughtUp } = await pairedComputers(t);
  await until(caughtUp, 'the first copy');
  assert.deepEqual(dumpTables(spare.running.db), dumpTables(main.running.db));

  // Changes made through the API and straight in the database both arrive.
  const renamed = await keeper.patch(`/events/${event.id}`, { name: 'Renamed on the main' });
  assert.equal(renamed.status, 200);
  aParticipant(main.running.db, event.id);
  await until(caughtUp, 'the changes');
  assert.deepEqual(dumpTables(spare.running.db), dumpTables(main.running.db));
  const copied = spare.running.db.prepare('SELECT name FROM events WHERE id = ?').get(event.id);
  assert.equal(copied?.name, 'Renamed on the main');

  // Both computers show how it's going; the main computer only to its staff.
  const mainHealth = (await keeper.get('/backup-computer')).body.status.health;
  assert.equal(mainHealth.role, 'primary');
  assert.equal(mainHealth.state, 'in-sync');
  const mainPublic = (await apiClient(main.url).get('/backup-computer/state')).body;
  assert.deepEqual(mainPublic, { role: 'primary', peerName: null, health: null, liveEvent: null });
  const spareState = (await apiClient(spare.url).get('/backup-computer/state')).body;
  assert.equal(spareState.health.role, 'standby');
  assert.ok(spareState.peerName);
});

test('copy stream: the backup computer refuses changes of its own, and its reads change nothing', async (t) => {
  const { main, spare, caughtUp } = await pairedComputers(t);
  await until(caughtUp, 'the first copy');
  assert.equal(spare.running.db.readOnly, 'standby');

  const api = apiClient(spare.url);
  const login = await api.post('/auth/login', { username: 'admin', password: PASSWORD });
  assert.equal(login.status, 503);
  assert.equal(login.body.error.reason, 'standby');
  assert.match(login.body.error.message, /backup computer/);
  // Its own backups, restores and setup are refused too.
  assert.equal((await api.post('/setup', {})).status, 503);
  // With the club's accounts on it, it is unpaired from the main computer.
  const unpair = await api.del('/setup/backup-computer/pair');
  assert.equal(unpair.status, 409);
  assert.match(unpair.body.error.message, /on the main computer/);

  const before = dumpTables(spare.running.db);
  for (const route of ['/health', '/connect', '/backup-computer/state', '/clubs']) {
    await api.get(route);
  }
  assert.deepEqual(dumpTables(spare.running.db), before);
  // The main computer was left alone, so the copy still matches it.
  assert.deepEqual(before, dumpTables(main.running.db));
});

test('copy stream: requests not signed by the paired computer are refused', async (t) => {
  const { main } = await pairedComputers(t);
  const stranger = apiClient(main.url);
  assert.equal((await stranger.post('/replica/changes', { after: 0 })).status, 401);
  assert.equal((await stranger.post('/replica/snapshot', {})).status, 401);
});

test('copy stream: a backup computer starts again as one, and unpairing empties it', async (t) => {
  const { main, spare, spareDir, keeper, event, caughtUp } = await pairedComputers(t);
  await until(caughtUp, 'the first copy');

  // Restarted (a power cut) with its clock an hour out (a Pi with no clock battery): it carries
  // on from its copy, signing with the main computer's time again after the first refusal.
  // Same port: the main computer tells it about the unpair at the address it paired with.
  const port = String(spare.running.port);
  await spare.running.stop();
  const nodeFile = path.join(spareDir, NODE_FILE);
  const saved = JSON.parse(readFileSync(nodeFile, 'utf8'));
  writeFileSync(nodeFile, JSON.stringify({ ...saved, clockOffset: saved.clockOffset + 3_600_000 }));
  const again = await startTestServer(t, { env: { ...ENV, AXTIME_PORT: port }, dataDir: spareDir });
  t.after(() => removeWhenFree(spareDir));
  assert.equal(again.running.db.readOnly, 'standby');
  await keeper.patch(`/events/${event.id}`, { name: 'After the restart' });
  const restartedCaughtUp = async () => {
    const state = (await apiClient(again.url).get('/backup-computer/state')).body;
    return (
      state.health?.state === 'in-sync' &&
      state.health.seq === (replicaLogRepo(main.running.db).last()?.seq ?? 0)
    );
  };
  await until(restartedCaughtUp, 'the restarted backup to catch up');
  assert.deepEqual(dumpTables(again.running.db), dumpTables(main.running.db));

  // Unpaired on the main computer: the copy is kept as a backup, and it is an empty install.
  assert.equal((await keeper.del('/backup-computer')).status, 200);
  await until(
    () => again.running.db.readOnly === null,
    'the backup computer to hear about the unpair',
  );
  const db = again.running.db;
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get()?.n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events').get()?.n, 0);
  const kept = readdirSync(path.join(spareDir, 'backups')).filter((f) =>
    f.endsWith('-before-unpair.axtbak'),
  );
  assert.equal(kept.length, 1);
  // It changes its own data again, and logs it.
  const seq = replicaLogRepo(db).last()?.seq ?? 0;
  aClub(db);
  assert.ok((replicaLogRepo(db).last()?.seq ?? 0) > seq);
});

test('copy stream: a backup computer the main computer unpaired while it was off can unpair itself', async (t) => {
  const { spare, spareDir, keeper, caughtUp } = await pairedComputers(t);
  await until(caughtUp, 'the first copy');
  const port = String(spare.running.port);
  await spare.running.stop();
  // The main computer can't tell it: it is off.
  assert.equal((await keeper.del('/backup-computer')).body.status.role, 'single');

  const again = await startTestServer(t, { env: { ...ENV, AXTIME_PORT: port }, dataDir: spareDir });
  t.after(() => removeWhenFree(spareDir));
  const api = apiClient(again.url);
  // With the copy (and the club's accounts) on it, it unpairs here only once the main computer
  // has said it isn't paired any more.
  await until(
    async () => (await api.get('/backup-computer/state')).body.health?.unpaired === true,
    'the main computer to say it is not paired',
  );
  const state = (await api.get('/backup-computer/state')).body;
  assert.equal(state.health.state, 'problem');
  const unpaired = await api.del('/setup/backup-computer/pair');
  assert.equal(unpaired.status, 200);
  assert.equal(unpaired.body.status.role, 'single');
  await until(() => again.running.db.readOnly === null, 'the backup computer to empty');
  assert.equal(again.running.db.prepare('SELECT COUNT(*) AS n FROM users').get()?.n, 0);
});

test('copy stream: screens on the backup computer hear each copied change', async (t) => {
  const { main, spare, event, carNumber, caughtUp } = await pairedComputers(t);
  eventsRepo(main.running.db).setLive(event.id);
  await until(caughtUp, 'the first copy');

  // The backup computer's screen knows which event to open.
  await until(
    async () => (await apiClient(spare.url).get('/backup-computer/state')).body.liveEvent !== null,
    'the live event on the backup computer',
  );
  const state = (await apiClient(spare.url).get('/backup-computer/state')).body;
  assert.equal(state.liveEvent.id, event.id);
  assert.ok(state.liveEvent.clubShort);

  const screen = connect(spare.url, { transports: ['websocket'], reconnection: false });
  t.after(() => screen.close());
  await new Promise((resolve) => screen.once('connect', () => resolve(undefined)));
  /** @type {any[]} */
  const heard = [];
  for (const name of [
    EVENTS.RUNS_INIT,
    EVENTS.RUNS_UPSERT,
    EVENTS.QUEUE_INIT,
    EVENTS.RESULTS_INIT,
  ]) {
    screen.on(name, (message) => heard.push({ name, message }));
  }
  for (const stream of [STREAMS.RUNS, STREAMS.QUEUE, STREAMS.RESULTS]) {
    const joined = await screen
      .timeout(2000)
      .emitWithAck(EVENTS.STREAM_JOIN, { eventId: event.id, stream });
    assert.equal(joined.ok, true, `joined ${stream}: ${JSON.stringify(joined)}`);
  }

  // A car queued and finished on the main computer.
  const { timing } = main.running;
  const queued = timing.apply(event.id, 'queueAdd', { carNumber, session: 1 }, { actor: 'k' });
  assert.equal(queued.ok, true, JSON.stringify(queued));
  assert.equal(timing.apply(event.id, 'finishNext', { rawMs: 45_678 }, { actor: 'k' }).ok, true);
  await until(
    () => heard.some((h) => h.name === EVENTS.RUNS_UPSERT && h.message.items[0]?.rawMs === 45_678),
    'the finish on the backup computer’s screen',
  );
  assert.ok(heard.some((h) => h.name === EVENTS.RESULTS_INIT && h.message.eventId === event.id));
  // Its database still matches, and the screen changed nothing there.
  await until(caughtUp, 'the copy');
  assert.deepEqual(dumpTables(spare.running.db), dumpTables(main.running.db));
});
