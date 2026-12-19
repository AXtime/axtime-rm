// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clubsRepo } from '../../src/db/repos/clubs.js';
import { eventsRepo } from '../../src/db/repos/events.js';
import { runsRepo } from '../../src/db/repos/runs.js';
import { settingsRepo } from '../../src/db/repos/settings.js';
import { syncRepo } from '../../src/db/repos/sync.js';
import { createStatsService } from '../../src/services/stats.js';
import { createSync, NUMBERS_KEY } from '../../src/services/sync.js';
import { createTimingService } from '../../src/services/timing.js';
import { aClub, anEvent, aParticipant, aSeason } from '../builders.js';
import { testDb } from '../helpers/db.js';

// Event numbers on live.axti.me (phase-18 P18.7): counts in the `stats` change, only when the
// club shares them.

/**
 * @param {import('node:test').TestContext} t
 * @param {{ failReports?: { on: boolean } }} [options] `failReports.on` makes the event report throw.
 */
function setup(t, { failReports } = {}) {
  const clock = () => 1_750_000_000_000;
  const db = testDb(t, { clock });
  const club = aClub(db);
  const season = aSeason(db, club.id, { year: 2026 });
  const event = anEvent(db, { clubId: club.id, seasonId: season.id });
  aParticipant(db, event.id, {
    carNumber: '1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    className: 'SS',
    paid: true,
    notes: 'owes $40',
  });
  aParticipant(db, event.id, { carNumber: '2', firstName: 'Bea', className: 'SS' });
  aParticipant(db, event.id, { carNumber: '3', firstName: 'Cy', className: 'STR' });
  const real = createStatsService({ db });
  const statsService = {
    /** @param {any} e */
    eventReport: (e) => {
      if (failReports?.on) throw new Error('report failed');
      return real.eventReport(e);
    },
  };
  const sync = createSync({ db, clock, newId: () => 'live-1', statsService });
  const timing = createTimingService({ db, clock });
  const who = { actor: 'keeper' };
  /**
   * @param {string} car @param {number} rawMs
   * @param {{ cones?: number, penalty?: 'dnf' }} [extra]
   */
  const run = (car, rawMs, extra = {}) => {
    timing.apply(event.id, 'queueAdd', { carNumber: car, session: 1 }, who);
    timing.apply(event.id, 'finishNext', { rawMs }, who);
    const runId = runsRepo(db).listByEvent(event.id).at(-1)?.id;
    if (extra.cones) timing.apply(event.id, 'setCones', { runId, delta: extra.cones }, who);
    if (extra.penalty) timing.apply(event.id, 'setCones', { runId, penalty: extra.penalty }, who);
  };
  sync.setClubKey(club.id, 'key-1');
  sync.publish(event.id);
  /** The `stats` data in the next batch (whole or not), acknowledged. */
  const nextStats = () => {
    const batches = sync.takeBatches();
    let found;
    for (const batch of batches) {
      for (const e of batch.body.events) {
        const c = e.changes.find((x) => x.kind === 'stats');
        if (c) found = /** @type {any} */ (c.data);
      }
      sync.ack(batch, { events: [] });
    }
    return found;
  };
  const share = (/** @type {boolean} */ on) =>
    clubsRepo(db).update(club.id, { settings: { shareStatsOnLive: on } });
  return { db, club, event, sync, run, nextStats, share };
}

test('a club that does not share sends numbers: null with the TTOD block', (t) => {
  const s = setup(t);
  s.run('1', 45_000);
  const stats = s.nextStats();
  assert.equal(stats.numbers, null);
  assert.equal(stats.ttod.ms, 45_000);
});

test('a sharing club sends counts only, and they follow each run', (t) => {
  const s = setup(t);
  s.share(true);
  s.run('1', 45_000);
  s.run('2', 46_000, { cones: 2 });
  const first = s.nextStats();
  assert.deepEqual(
    { ...first.numbers, heats: undefined },
    {
      entries: 3,
      drivers: 3,
      firstTimers: 3,
      runs: 2,
      cones: 2,
      dnfs: 0,
      reruns: 0,
      runsPerHour: first.numbers.runsPerHour,
      heats: undefined,
      classes: [
        { name: 'SS', count: 2 },
        { name: 'STR', count: 1 },
      ],
    },
  );
  assert.equal(first.numbers.heats.length, 1);
  assert.deepEqual(Object.keys(first.numbers.heats[0]).sort(), ['runs', 'runsPerHour', 'session']);
  const json = JSON.stringify(first.numbers);
  for (const word of ['Ada', 'Lovelace', 'paid', 'owes', 'memberId', 'checkedIn', 'teched']) {
    assert.ok(!json.includes(word), `${word} must not be sent`);
  }

  // A run that leaves the TTOD block as it was still moves the numbers.
  s.run('3', 60_000, { penalty: 'dnf' });
  const second = s.nextStats();
  assert.equal(second.numbers.runs, 3);
  assert.equal(second.numbers.dnfs, 1);
  // Nothing moved: no stats change.
  assert.equal(s.nextStats(), undefined);
});

test('turning sharing off sends numbers: null for each published event', (t) => {
  const s = setup(t);
  s.share(true);
  s.run('1', 45_000);
  assert.ok(s.nextStats().numbers);
  s.share(false);
  syncRepo(s.db).noteStats(s.event.id); // as the club settings route does
  assert.equal(s.nextStats().numbers, null);
});

test('a restart does not send numbers again; a change to an earlier event does', (t) => {
  const s = setup(t);
  s.share(true);
  s.run('1', 45_000);
  assert.ok(s.nextStats().numbers);
  // The same database, a new sync service (RM restarted): nothing moved, nothing to send.
  const again = createSync({ db: s.db, clock: () => 1_750_000_000_000, newId: () => 'live-2' });
  assert.deepEqual(again.takeBatches(), []);
  // An earlier event of the club gains an entry: first-timers may have changed.
  const season = aSeason(s.db, s.club.id, { year: 2025 });
  const earlier = anEvent(s.db, { clubId: s.club.id, seasonId: season.id }, { date: '2025-05-01' });
  aParticipant(s.db, earlier.id, { carNumber: '9', firstName: 'Ada', lastName: 'Lovelace' });
  const stats = s.nextStats();
  assert.equal(stats.numbers.firstTimers, 2);
});

test('deleting an earlier event that is not the newest change sends numbers again', (t) => {
  const s = setup(t);
  s.share(true);
  s.run('1', 45_000);
  const season = aSeason(s.db, s.club.id, { year: 2025 });
  const older = anEvent(s.db, { clubId: s.club.id, seasonId: season.id }, { date: '2025-05-01' });
  aParticipant(s.db, older.id, { carNumber: '9', firstName: 'Ada', lastName: 'Lovelace' });
  // A later earlier event, changed after: it holds the newest data revision.
  const newer = anEvent(s.db, { clubId: s.club.id, seasonId: season.id }, { date: '2025-06-01' });
  aParticipant(s.db, newer.id, { carNumber: '8', firstName: 'Zed' });
  assert.equal(s.nextStats().numbers.firstTimers, 2);
  eventsRepo(s.db).remove(older.id);
  assert.equal(s.nextStats().numbers.firstTimers, 3);
});

test('a report that fails sends the TTOD block and tries the numbers again next send', (t) => {
  const failReports = { on: true };
  const s = setup(t, { failReports });
  s.share(true);
  s.run('1', 45_000);
  const failed = s.nextStats();
  assert.equal(failed.ttod.ms, 45_000);
  assert.equal('numbers' in failed, false);
  assert.equal(
    String(s.event.id) in /** @type {any} */ (settingsRepo(s.db).get(NUMBERS_KEY, {})),
    false,
  );
  failReports.on = false;
  assert.equal(s.nextStats().numbers.entries, 3);
});
