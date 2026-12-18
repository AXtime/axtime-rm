// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { eventsRepo } from '../../src/db/repos/events.js';
import { aParticipant } from '../builders.js';
import { apiClient } from '../helpers/client.js';
import { ENV, PASSWORD, pairedComputers, until } from '../helpers/pair.js';
import { dumpTables } from '../helpers/replica.js';
import { startTestServer } from '../helpers/server.js';

/** @param {string} url */
const stateOf = async (url) => (await apiClient(url).get('/backup-computer/state')).body;

test('take over: refused while the main computer talks, a wrong PIN writes nothing, and the old main computer follows', async (t) => {
  const { main, spare, keeper, event, carNumber, caughtUp } = await pairedComputers(t);
  eventsRepo(main.running.db).setLive(event.id);
  const made = await keeper.post(`/events/${event.id}/worker-pins`, {
    roles: ['time_keeper'],
    expiresAt: Date.now() + 4 * 60 * 60 * 1000,
  });
  const { pin } = made.body.items[0];
  // The main computer's timer settings reach the backup computer as the checklist's defaults.
  const timerSet = await keeper.put('/hardware', {
    enabled: false,
    port: '/dev/ttyUSB0',
    interface: 'jacircuits-normal',
    recordRaw: false,
    baud: 19200,
  });
  assert.equal(timerSet.status, 200, JSON.stringify(timerSet.body));
  // A car on course and one waiting when the main computer stops: the timer-gap notice (P12.10).
  const onCourseId = aParticipant(main.running.db, event.id, { carNumber: '21' });
  const nextId = aParticipant(main.running.db, event.id, { carNumber: '22' });
  const laterId = aParticipant(main.running.db, event.id, { carNumber: '23' });
  for (const participantId of [onCourseId, nextId, laterId]) {
    const added = await keeper.post(`/events/${event.id}/queue`, { participantId });
    assert.ok(added.status < 300, JSON.stringify(added.body));
  }
  main.running.timing.start(event.id, { source: 'hardware', stamp: '100000', actor: null });
  await until(caughtUp, 'the first copy');
  const spareApi = apiClient(spare.url);
  const ports = await spareApi.get('/backup-computer/take-over/ports');
  assert.equal(ports.status, 200);
  assert.ok(Array.isArray(ports.body.ports));
  assert.deepEqual(ports.body.mainTimer, {
    port: '/dev/ttyUSB0',
    interface: 'jacircuits-normal',
    baud: 19200,
    enabled: false,
  });
  // Not on the main computer.
  assert.equal((await apiClient(main.url).get('/backup-computer/take-over/ports')).status, 409);
  // A timer step with a speed off the list is refused before anything else.
  const badTimer = await spareApi.post('/backup-computer/take-over', {
    pin,
    anyway: true,
    timer: { port: 'COM4', interface: 'jacircuits-normal', baud: 1234 },
  });
  assert.equal(badTimer.status, 400);

  // The main computer is still talking: Take over isn't offered.
  assert.equal((await stateOf(spare.url)).takeOver.reason, 'talking');
  const early = await spareApi.post('/backup-computer/take-over', { pin });
  assert.equal(early.status, 409);
  assert.equal(early.body.error.reason, 'talking');

  // A wrong PIN is refused, and checking it writes nothing on the backup computer.
  const before = dumpTables(spare.running.db);
  const wrong = await spareApi.post('/backup-computer/take-over', {
    pin: pin === '000000' ? '111111' : '000000',
    anyway: true,
  });
  assert.equal(wrong.status, 401);
  assert.deepEqual(dumpTables(spare.running.db), before);
  assert.equal(spare.running.db.readOnly, 'standby');

  // Take over anyway (the main computer answers but can't time), with today's Time Keeper PIN.
  const took = await spareApi.post('/backup-computer/take-over', {
    pin,
    anyway: true,
    timer: { port: '/dev/ttyAXTIME-TEST', interface: 'jacircuits-normal', baud: 19200 },
  });
  assert.equal(took.status, 200, JSON.stringify(took.body));
  assert.equal(took.body.term, 1);
  assert.equal(took.body.me.role, 'time_keeper');
  assert.equal(spare.running.db.readOnly, null);
  const now = await stateOf(spare.url);
  assert.equal(now.role, 'primary');
  assert.equal(now.notice.kind, 'took-over');
  // The Time Keeper is asked to check the car that was on course and the one that was next.
  const gap = await spareApi.get(`/events/${event.id}/timer-gap`);
  assert.equal(gap.status, 200, JSON.stringify(gap.body));
  assert.equal(gap.body.gap.reason, 'took-over');
  assert.deepEqual(
    gap.body.gap.cars.map((/** @type {any} */ c) => [c.driver.carNumber, c.onCourse]),
    [
      ['21', true],
      ['22', false],
    ],
  );
  // Signed in as the Time Keeper on the new main computer, which times.
  const queued = await spareApi.post(`/events/${event.id}/queue`, { carNumber, session: 1 });
  assert.ok(queued.status < 300, JSON.stringify(queued.body));
  // The timer cable step became this computer's timer settings.
  const hw = await spareApi.get('/hardware');
  assert.equal(hw.status, 200);
  assert.equal(hw.body.status.settings.port, '/dev/ttyAXTIME-TEST');
  assert.equal(hw.body.status.settings.enabled, true);
  assert.equal(hw.body.status.settings.baud, 19200);

  // The old main computer hears the higher term at once and becomes the backup computer.
  await until(() => main.running.db.readOnly === 'standby', 'the old main computer to stand down');
  const old = await stateOf(main.url);
  assert.equal(old.role, 'standby');
  assert.equal(old.notice.kind, 'rejoined');
  assert.equal(old.notice.extra, 0);
  // …and copies the new main computer.
  await until(
    async () => (await stateOf(main.url)).health?.state === 'in-sync',
    'the old main computer to copy the new one',
  );
  await until(
    () =>
      JSON.stringify(dumpTables(main.running.db)) === JSON.stringify(dumpTables(spare.running.db)),
    'both computers to hold the same data',
  );
});

test('take over: the old main computer started again with changes the new one never got keeps them in a backup', async (t) => {
  const { main, spare, mainDir, spareDir, keeper, event, caughtUp } = await pairedComputers(t);
  await until(caughtUp, 'the first copy');
  const mainPort = String(main.running.port);
  const sparePort = String(spare.running.port);

  // The backup computer goes off; the main computer makes a change it never copies, then dies.
  await spare.running.stop();
  await keeper.patch(`/events/${event.id}`, { name: 'Only on the old main computer' });
  await main.running.stop();

  // The backup computer starts again and hasn't heard the main computer since: take over anyway,
  // with a sign-in that may run timing.
  const again = await startTestServer(t, {
    env: { ...ENV, AXTIME_PORT: sparePort },
    dataDir: spareDir,
  });
  assert.equal((await stateOf(again.url)).takeOver.reason, 'never-heard');
  const againApi = apiClient(again.url);
  const took = await againApi.post('/backup-computer/take-over', {
    username: 'admin',
    password: PASSWORD,
    anyway: true,
    // No timer cable: this computer's timer is turned off, whatever it had.
    timer: null,
  });
  assert.equal(took.status, 200, JSON.stringify(took.body));
  const hw = await againApi.get('/hardware');
  assert.equal(hw.status, 200, JSON.stringify(hw.body));
  assert.equal(hw.body.status.settings.enabled, false);

  // The old main computer comes back: it asks who is in charge before it times, keeps its own
  // change in a backup and becomes the backup computer.
  const back = await startTestServer(t, {
    env: { ...ENV, AXTIME_PORT: mainPort },
    dataDir: mainDir,
  });
  assert.equal(back.running.db.readOnly, 'standby');
  const notice = (await stateOf(back.url)).notice;
  assert.equal(notice.kind, 'rejoined');
  assert.ok(notice.extra >= 1);
  assert.match(notice.backup, /-before-rejoin\.axtbak$/);
  assert.ok(readdirSync(path.join(mainDir, 'backups')).includes(notice.backup));
  await until(
    () =>
      JSON.stringify(dumpTables(back.running.db)) === JSON.stringify(dumpTables(again.running.db)),
    'both computers to hold the new main computer’s data',
  );
  const name = back.running.db.prepare('SELECT name FROM events WHERE id = ?').get(event.id)?.name;
  assert.notEqual(name, 'Only on the old main computer');
});

test('hand over: the backup computer takes over with every change, and the main computer follows it', async (t) => {
  const { main, spare, keeper, event, carNumber, caughtUp } = await pairedComputers(t);
  eventsRepo(main.running.db).setLive(event.id);
  await until(caughtUp, 'the first copy');
  const { timing } = main.running;
  timing.apply(event.id, 'queueAdd', { carNumber, session: 1 }, { actor: 'k' });
  timing.apply(event.id, 'finishNext', { rawMs: 45_678 }, { actor: 'k' });

  // Checked before anything happens: a body is refused, and so is a role without standby.manage.
  assert.equal((await keeper.post('/backup-computer/hand-over', { now: true })).status, 400);
  const queuerPin = await keeper.post(`/events/${event.id}/worker-pins`, {
    roles: ['car_queuer'],
    expiresAt: Date.now() + 4 * 60 * 60 * 1000,
  });
  const queuer = apiClient(main.url);
  const signedIn = await queuer.post(`/events/${event.id}/worker-login`, {
    role: 'car_queuer',
    pin: queuerPin.body.items[0].pin,
  });
  assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
  assert.equal((await queuer.post('/backup-computer/hand-over')).status, 403);
  // Take over needs a PIN or a username and password.
  assert.equal((await apiClient(spare.url).post('/backup-computer/take-over', {})).status, 400);
  assert.equal(main.running.db.readOnly, null, 'nothing refused changed the main computer');

  const handed = await keeper.post('/backup-computer/hand-over');
  assert.equal(handed.status, 200, JSON.stringify(handed.body));
  assert.equal(handed.body.term, 1);
  assert.equal(main.running.db.readOnly, 'standby');
  assert.equal(spare.running.db.readOnly, null);
  assert.equal((await stateOf(spare.url)).notice.kind, 'handed-over');
  const finished = spare.running.db
    .prepare('SELECT raw_ms FROM runs WHERE event_id = ?')
    .all(event.id)
    .map((r) => Number(r.raw_ms));
  assert.deepEqual(finished, [45_678]);

  // The new main computer times; the old one copies it.
  spare.running.timing.apply(event.id, 'queueAdd', { carNumber, session: 1 }, { actor: 'k' });
  await until(
    () =>
      JSON.stringify(dumpTables(main.running.db)) === JSON.stringify(dumpTables(spare.running.db)),
    'the old main computer to copy the new one',
  );
});
