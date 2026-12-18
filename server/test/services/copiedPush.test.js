// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readChangeset } from '../../src/db/changeset.js';
import { announcementsRepo } from '../../src/db/repos/announcements.js';
import { copiedRowsRepo } from '../../src/db/repos/copiedRows.js';
import { eventsRepo } from '../../src/db/repos/events.js';
import { multiDayRepo } from '../../src/db/repos/multiDay.js';
import { participantsRepo } from '../../src/db/repos/participants.js';
import { replicaLogRepo } from '../../src/db/repos/replicaLog.js';
import { runsRepo } from '../../src/db/repos/runs.js';
import { seasonsRepo } from '../../src/db/repos/seasons.js';
import { EVENTS, STREAMS } from '../../src/realtime/events.js';
import { createHub } from '../../src/realtime/hub.js';
import { changedEvents, createCopiedPush, PUSH_EVERY_MS } from '../../src/services/copiedPush.js';
import { createTimingService } from '../../src/services/timing.js';
import { aClub, anEvent, aParticipant, aSeason } from '../builders.js';
import { testDb } from '../helpers/db.js';

const who = { actor: 'keeper' };

/** A hub that records what would be sent. */
function recordingHub() {
  const hub = createHub({ clock: () => 0 });
  /** @type {{ eventId: number, stream: string, name: string, payload: any }[]} */
  const sent = [];
  return {
    ...hub,
    sent,
    /** @type {import('../../src/realtime/hub.js').Hub['publish']} */
    publish(eventId, stream, name, payload) {
      sent.push({ eventId, stream, name, payload });
      return hub.publish(eventId, stream, name, payload);
    },
  };
}

/** @param {import('node:test').TestContext} t */
function setup(t) {
  const db = testDb(t);
  const club = aClub(db);
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id });
  const other = anEvent(db, { clubId: club.id, seasonId: season.id });
  aParticipant(db, event.id, { carNumber: '1' });
  aParticipant(db, other.id, { carNumber: '9' });
  const hub = recordingHub();
  const timing = createTimingService({ db, hub });
  const log = replicaLogRepo(db);
  let mark = log.last()?.seq ?? 0;
  /** The change log entries since the last call. */
  const since = () => {
    const entries = log.after(mark, 10_000);
    mark = entries.at(-1)?.seq ?? mark;
    return entries;
  };
  return { db, season, event, other, hub, timing, since };
}

test('changedEvents: runs added, finished, edited and deleted name their event and run', (t) => {
  const { db, event, other, timing, since } = setup(t);
  const rows = copiedRowsRepo(db);
  timing.apply(event.id, 'queueAdd', { carNumber: '1', session: 1 }, who);
  timing.apply(event.id, 'finishNext', { rawMs: 45000 }, who);
  const [run] = runsRepo(db).listByEvent(event.id);
  let changed = changedEvents(db, rows, since());
  assert.deepEqual([...changed.keys()], [event.id]);
  assert.ok(changed.get(event.id)?.runIds.has(run.id));

  // An update carries only the changed columns: the event is read from the row.
  timing.apply(event.id, 'setCones', { runId: run.id, station: 2, cones: 1 }, who);
  const entries = since();
  const update = entries
    .flatMap((e) => readChangeset(e.changeset))
    .find((c) => c.table === 'runs' && c.op === 'update');
  assert.ok(update, 'the cone edit is an update of the run');
  changed = changedEvents(db, rows, entries);
  assert.deepEqual([...changed.keys()], [event.id]);
  assert.ok(changed.get(event.id)?.runIds.has(run.id));

  timing.apply(event.id, 'deleteRun', { runId: run.id }, who);
  changed = changedEvents(db, rows, since());
  assert.ok(changed.get(event.id)?.removedRunIds.has(run.id));
  assert.equal(changed.has(other.id), false);
});

test('changedEvents: a season change counts for the live event; private tables for none', (t) => {
  const { db, season, event, since } = setup(t);
  const rows = copiedRowsRepo(db);
  since();
  seasonsRepo(db).update(season.id, { year: 2098 });
  assert.equal(changedEvents(db, rows, since()).size, 0, 'nothing is live');
  eventsRepo(db).setLive(event.id);
  since();
  seasonsRepo(db).update(season.id, { year: 2099 });
  assert.deepEqual([...changedEvents(db, rows, since()).keys()], [event.id]);
});

test('changedEvents: a finish rescoring drivers is no registration change; an edit is', (t) => {
  const { db, event, timing, since } = setup(t);
  const rows = copiedRowsRepo(db);
  since();
  timing.apply(event.id, 'queueAdd', { carNumber: '1', session: 1 }, who);
  timing.apply(event.id, 'finishNext', { rawMs: 45000 }, who);
  assert.equal(changedEvents(db, rows, since()).get(event.id)?.reg, false);
  const [driver] = participantsRepo(db).listByEvent(event.id);
  participantsRepo(db).update(driver.id, { className: 'STR' });
  assert.equal(changedEvents(db, rows, since()).get(event.id)?.reg, true);
});

test('changedEvents: a multi-day rule change names every day, whichever event is live', (t) => {
  const { db, season, event, other, since } = setup(t);
  const rows = copiedRowsRepo(db);
  const days = multiDayRepo(db);
  const group = days.create({
    eventId: event.id,
    clubId: season.clubId,
    seasonId: season.id,
    name: 'Two days',
  });
  days.appendDay(group.id, other.id);
  const live = anEvent(db, { clubId: season.clubId, seasonId: season.id });
  eventsRepo(db).setLive(live.id);
  since();
  days.update(group.id, { pointsFrom: 'each_day', missingDay: 'after' });
  const changed = changedEvents(db, rows, since());
  assert.deepEqual([...changed.keys()].sort(), [event.id, other.id].sort());
});

test('copied push: tells the streams at once, then at most every 500 ms with the last change', (t) => {
  const { db, event, timing, since } = setup(t);
  // The backup computer's own timing service and hub (the main computer's publish separately).
  const hub = recordingHub();
  const copyTiming = createTimingService({ db, hub });
  /** @type {(() => void)[]} */
  const timers = [];
  const push = createCopiedPush({
    db,
    timing: copyTiming,
    setTimer: (fn, ms) => {
      assert.equal(ms, PUSH_EVERY_MS);
      timers.push(fn);
      return timers.length;
    },
    clearTimer: () => {},
  });
  timing.apply(event.id, 'queueAdd', { carNumber: '1', session: 1 }, who);
  timing.apply(event.id, 'finishNext', { rawMs: 45000 }, who);
  const [run] = runsRepo(db).listByEvent(event.id);

  push.applied(since());
  const names = hub.sent.map((m) => m.name);
  assert.deepEqual(names, [
    EVENTS.RUNS_UPSERT,
    EVENTS.QUEUE_INIT,
    EVENTS.RESULTS_INIT,
    EVENTS.CHRONO_STATE,
  ]);
  assert.equal(hub.sent[0].payload.items[0].id, run.id);
  assert.ok(hub.sent.every((m) => m.eventId === event.id));

  // Inside the window: waits, merged, for the window's end.
  hub.sent.length = 0;
  timing.apply(event.id, 'setCones', { runId: run.id, station: 2, cones: 1 }, who);
  push.applied(since());
  timing.apply(event.id, 'setCones', { runId: run.id, station: 3, cones: 1 }, who);
  push.applied(since());
  assert.equal(hub.sent.length, 0);
  timers.shift()?.();
  const upsert = hub.sent.find((m) => m.name === EVENTS.RUNS_UPSERT);
  assert.equal(upsert?.payload.items[0].cones, 2, 'the last change goes out');
  assert.equal(hub.sent.filter((m) => m.stream === STREAMS.RESULTS).length, 1);

  // A run deleted after it was upserted in the same window goes as a removal only.
  hub.sent.length = 0;
  timing.apply(event.id, 'setCones', { runId: run.id, station: 4, cones: 1 }, who);
  push.applied(since());
  timing.apply(event.id, 'deleteRun', { runId: run.id }, who);
  push.applied(since());
  timers.shift()?.();
  assert.deepEqual(hub.sent.find((m) => m.name === EVENTS.RUNS_REMOVE)?.payload.ids, [run.id]);
  assert.equal(
    hub.sent.some((m) => m.name === EVENTS.RUNS_UPSERT),
    false,
  );
  // Nothing more waiting: the window just closes.
  hub.sent.length = 0;
  timers.shift()?.();
  assert.equal(hub.sent.length, 0);
});

test('copied push: a driver registered on the main computer refreshes the registration stream', (t) => {
  const { db, event, since } = setup(t);
  const hub = recordingHub();
  const push = createCopiedPush({ db, timing: createTimingService({ db, hub }), hub });
  since();
  aParticipant(db, event.id, { carNumber: '42' });
  push.applied(since());
  const reg = hub.sent.find((m) => m.name === EVENTS.REG_INIT);
  assert.ok(reg?.payload.items.some((/** @type {any} */ p) => p.carNumber === '42'));
});

test('copied push: an announcement made or removed on the main computer reaches the screens', (t) => {
  const { db, event, since } = setup(t);
  const hub = recordingHub();
  /** @type {(() => void)[]} */
  const timers = [];
  const push = createCopiedPush({
    db,
    timing: createTimingService({ db, hub }),
    hub,
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => {},
  });
  const announcements = announcementsRepo(db);
  since();
  const made = announcements.insert({
    eventId: event.id,
    text: 'Lunch at noon',
    runGroupId: null,
    showMs: 60_000,
  });
  push.applied(since());
  const texts = () =>
    hub.sent
      .filter((m) => m.name === EVENTS.ANNOUNCEMENTS_UPDATE)
      .map((m) => m.payload.items.map((/** @type {any} */ a) => a.text));
  assert.deepEqual(texts(), [['Lunch at noon']]);

  // Inside the window, with another change after it: still sent at the window's end.
  announcements.remove(made.id);
  push.applied(since());
  aParticipant(db, event.id, { carNumber: '42' });
  push.applied(since());
  timers.shift()?.();
  assert.deepEqual(texts(), [['Lunch at noon'], []]);
});

test('copied push: a batch it can’t read starts every screen again instead of staying stale', (t) => {
  const { db, timing } = setup(t);
  let refreshed = 0;
  const push = createCopiedPush({ db, timing, refreshAll: () => (refreshed += 1) });
  push.applied([{ changeset: new Uint8Array([7, 0]) }]);
  assert.equal(refreshed, 1);
});
