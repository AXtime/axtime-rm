// SPDX-License-Identifier: AGPL-3.0-only
// The timer-gap notice (phase 12, P12.10): which cars the Time Keeper is asked to check after a
// takeover or a USB restore, and how they come off it.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { makeCopy } from '../../src/db/replicaCopy.js';
import { eventsRepo } from '../../src/db/repos/events.js';
import { settingsRepo } from '../../src/db/repos/settings.js';
import { createBackupService } from '../../src/services/backup.js';
import { noteTimerGap, timerGapKey, timerGapStore } from '../../src/services/timerGap.js';
import { createTimingService } from '../../src/services/timing.js';
import { BACKUP_FOLDER, COPY_FILE } from '../../src/usb/drives.js';
import { aClub, anEvent, aParticipant, aSeason } from '../builders.js';
import { testDb } from '../helpers/db.js';
import { memoryLogger } from '../helpers/log.js';
import { tempDir } from '../helpers/tmp.js';

const T0 = 1_750_000_000_000;

/**
 * A live event with four queued cars, the first two on course.
 * @param {import('../../src/db/sqlite.js').Db} db
 */
function midEvent(db) {
  const club = aClub(db);
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id });
  eventsRepo(db).setLive(event.id);
  const timing = createTimingService({ db, clock: () => T0 });
  const who = { actor: 'keeper' };
  const runIds = ['1', '2', '3', '4'].map((carNumber) => {
    const participantId = aParticipant(db, event.id, { carNumber });
    const done = timing.apply(event.id, 'queueAdd', { participantId, session: 1 }, who);
    return /** @type {number} */ (/** @type {any} */ (done).runId);
  });
  timing.start(event.id, { source: 'hardware', stamp: '100000', actor: null });
  timing.start(event.id, { source: 'hardware', stamp: '110000', actor: null });
  return { event, timing, runIds, who };
}

test('the notice holds the cars on course and the next one, and settles car by car', (t) => {
  const db = testDb(t, { clock: () => T0 });
  const { event, timing, runIds, who } = midEvent(db);
  assert.deepEqual(noteTimerGap(db, { reason: 'took-over', at: T0 }), {
    eventId: event.id,
    runIds: runIds.slice(0, 3),
  });
  const gaps = timerGapStore(db);
  assert.deepEqual(
    gaps.get(event.id)?.cars.map((c) => [c.runId, c.onCourse]),
    [
      [runIds[0], true],
      [runIds[1], true],
      [runIds[2], false],
    ],
  );

  // A car the timer finishes after the switch drops off by itself.
  assert.ok(timing.apply(event.id, 'finishNext', { rawMs: 46000 }, who).ok);
  assert.deepEqual(
    gaps.get(event.id)?.cars.map((c) => c.runId),
    runIds.slice(1, 3),
  );
  // The Time Keeper settles the rest; the notice goes with the last one.
  gaps.settle(event.id, runIds[1]);
  gaps.settle(event.id, runIds[2]);
  assert.equal(gaps.get(event.id), null);
  assert.equal(settingsRepo(db).get(timerGapKey(event.id), null), null);
});

test('no live event, or nothing queued, notes nothing', (t) => {
  const db = testDb(t, { clock: () => T0 });
  assert.equal(noteTimerGap(db, { reason: 'took-over', at: T0 }), null);
  const club = aClub(db);
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id });
  eventsRepo(db).setLive(event.id);
  assert.equal(noteTimerGap(db, { reason: 'usb-restore', at: T0 }), null);
  assert.equal(timerGapStore(db).get(event.id), null);
});

test('a USB restore starts with the notice for the cars on course on the stick', async (t) => {
  const stick = testDb(t, { clock: () => T0 });
  const { event, runIds } = midEvent(stick);
  const drive = tempDir(t);
  const folder = path.join(drive, BACKUP_FOLDER);
  mkdirSync(folder, { recursive: true });
  makeCopy({
    source: stick,
    target: path.join(folder, COPY_FILE),
    sourceInstall: 'club-laptop-id',
    now: T0,
  });

  const db = testDb(t, { clock: () => T0 + 60_000 });
  const service = createBackupService({
    db,
    dataDir: path.dirname(db.path),
    version: '3.0.0-test',
    log: memoryLogger(),
    clock: () => T0 + 60_000,
  });
  const done = await service.restoreUsb(folder, { actor: 'admin', source: 'USB' });
  assert.ok(done.ok, 'problem' in done ? done.problem : '');
  const gap = timerGapStore(db).get(event.id);
  assert.equal(gap?.reason, 'usb-restore');
  assert.equal(gap?.at, T0 + 60_000);
  assert.deepEqual(
    gap?.cars.map((c) => c.runId),
    runIds.slice(0, 3),
  );
});
