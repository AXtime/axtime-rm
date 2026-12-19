// SPDX-License-Identifier: AGPL-3.0-only
// The timer during a switch (phase 12, P12.10): a computer that takes over, is restored from a USB
// stick or restarts gives its fresh timer the cars on course from the database, with the splits
// they passed, so a car that started before finishes with its time.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { eventsRepo } from '../../src/db/repos/events.js';
import { runsRepo } from '../../src/db/repos/runs.js';
import { timerEventsRepo } from '../../src/db/repos/timerEvents.js';
import { createHardwareManager, SEEDED_SLACK_MS } from '../../src/hardware/manager.js';
import { createTimingService } from '../../src/services/timing.js';
import { aClub, anEvent, aParticipant, aSeason } from '../builders.js';
import { testDb } from '../helpers/db.js';

const ja = (/** @type {string} */ flagAndDigits) =>
  Buffer.concat([Buffer.from(flagAndDigits, 'latin1'), Buffer.from([13, 10])]);

function fakePort() {
  const port =
    /** @type {EventEmitter & { close: () => Promise<void>, write: () => Promise<void> }} */ (
      new EventEmitter()
    );
  port.close = async () => {};
  port.write = async () => {};
  return port;
}

/**
 * An event with three queued cars and one split timer, and a way to start the "computer" that
 * times it: a timing service and hardware manager of their own, as after a restart or takeover.
 * @param {import('node:test').TestContext} t
 */
function world(t) {
  const time = { now: 1_750_000_000_000 };
  const clock = () => time.now;
  const db = testDb(t, { clock });
  const club = aClub(db);
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id }, { numberOfSplits: 1 });
  eventsRepo(db).setLive(event.id);
  const first = createTimingService({ db, clock });
  const drivers = ['1', '2', '3'].map((car) => {
    const id = aParticipant(db, event.id, { carNumber: car });
    first.apply(event.id, 'queueAdd', { participantId: id, session: 1 }, { actor: 'keeper' });
    return id;
  });
  const computer = () => {
    const timing = createTimingService({ db, clock });
    const port = fakePort();
    const manager = createHardwareManager({
      timing,
      getLiveEvent: () => eventsRepo(db).getLive(),
      settings: {
        get: () => ({ enabled: true, port: '/dev/ttyUSB0', interface: 'jacircuits-chrono' }),
      },
      openPort: async () => port,
      clock,
    });
    return { timing, port, manager };
  };
  const runs = () =>
    runsRepo(db)
      .listByEvent(event.id)
      .sort((a, b) => a.runNumber - b.runNumber)
      .map((r) => [r.participantId, r.status, r.rawMs, r.splits, r.penalty]);
  return { db, time, event, drivers, computer, runs };
}

test('a car that started before the switch finishes on the new computer, with the split it passed', async (t) => {
  const { db, time, event, drivers, computer, runs } = world(t);
  const main = computer();
  await main.manager.start();
  main.port.emit('data', ja('A100000')); // car 1 starts
  time.now += 5000;
  main.port.emit('data', ja('A110000')); // car 2 starts
  time.now += 15000;
  main.port.emit('data', ja('C125000')); // car 1's split
  // The split is stored as it arrives, naming car 1's start.
  const splits = timerEventsRepo(db)
    .listByEvent(event.id)
    .filter((e) => e.kind === 'split');
  assert.deepEqual(
    splits.map((e) => [e.splitIndex, e.rawMs]),
    [[1, 25000]],
  );
  // The main computer dies here: its timer state is gone.
  await main.manager.stop();

  time.now += 10000;
  const backup = computer();
  await backup.manager.start();
  assert.equal(backup.manager.status().onCourse, 2, 'both cars are back on the timer');
  assert.match(backup.manager.status().log.at(-2)?.text ?? '', /The 2 cars on course from before/);
  time.now += 16000;
  backup.port.emit('data', ja('C141000')); // car 2's split, after the switch
  backup.port.emit('data', ja('B146000')); // car 1 finishes
  time.now += 10000;
  backup.port.emit('data', ja('B157000')); // car 2 finishes
  assert.deepEqual(runs(), [
    [drivers[0], 'F', 46000, [25000], ''],
    [drivers[1], 'F', 47000, [31000], ''],
    [drivers[2], 'Q', 0, [], ''],
  ]);
  await backup.manager.stop();
});

test('a timer console turned off meanwhile: the cars from before get a rerun, later times go to the right cars', async (t) => {
  const { time, drivers, computer, runs } = world(t);
  const main = computer();
  await main.manager.start();
  main.port.emit('data', ja('A812345')); // car 1
  time.now += 10_000;
  main.port.emit('data', ja('A822345')); // car 2
  await main.manager.stop();

  time.now += 120_000;
  const backup = computer();
  await backup.manager.start();
  assert.equal(backup.manager.status().onCourse, 2);
  // The console restarted at zero. Its first reading, car 3's start, doesn't fit what the cars
  // from before say (two minutes out), so they get a rerun and come off course.
  time.now += 5000;
  backup.port.emit('data', ja('A005000'));
  assert.match(
    backup.manager.status().log.at(-2)?.text ?? '',
    /clock doesn't match.*Those 2 cars got a rerun/,
  );
  assert.equal(backup.manager.status().onCourse, 1);
  time.now += 45_000;
  backup.port.emit('data', ja('B050000'));
  assert.deepEqual(runs(), [
    [drivers[0], 'F', 0, [], 'rerun'],
    [drivers[1], 'F', 0, [], 'rerun'],
    [drivers[2], 'F', 45000, [], ''],
  ]);
  assert.ok(SEEDED_SLACK_MS < 60_000);
  await backup.manager.stop();
});

test('a timer reading that fits lets the cars from before finish, checked once', async (t) => {
  const { time, drivers, computer, runs } = world(t);
  const main = computer();
  await main.manager.start();
  main.port.emit('data', ja('A100000'));
  await main.manager.stop();
  time.now += 60_000;
  const backup = computer();
  await backup.manager.start();
  // Car 2 starts on the same console, 65 s after car 1: it fits.
  time.now += 5000;
  backup.port.emit('data', ja('A165000'));
  time.now += 20_000;
  backup.port.emit('data', ja('B185000'));
  time.now += 40_000;
  backup.port.emit('data', ja('B225000'));
  assert.deepEqual(runs(), [
    [drivers[0], 'F', 85000, [], ''],
    [drivers[1], 'F', 60000, [], ''],
    [drivers[2], 'Q', 0, [], ''],
  ]);
  await backup.manager.stop();
});

test('cars on course without a start from the timer are left to the Time Keeper', async (t) => {
  const { event, computer } = world(t);
  const main = computer();
  // A manual start: there is no stamp to time it from.
  main.timing.start(event.id, { source: 'manual', actor: 'keeper' });
  const backup = computer();
  await backup.manager.start();
  assert.equal(backup.manager.status().onCourse, 0);
  assert.match(backup.manager.status().log.at(-2)?.text ?? '', /can't be timed by the timer/);
  await backup.manager.stop();
});

test('a reconnect starts clean, as before: only a timer this computer never had picks cars up', async (t) => {
  const { computer } = world(t);
  const main = computer();
  await main.manager.start();
  main.port.emit('data', ja('A100000'));
  // Starting again with the timer already here clears its cars (P5), and nothing comes back.
  await main.manager.start();
  assert.equal(main.manager.status().onCourse, 0);
  await main.manager.stop();
});
