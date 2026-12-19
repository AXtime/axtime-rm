// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clubStatsCsvRows, eventStatsCsvRows } from '../../../src/domain/exports/stats.js';
import { clubTrends } from '../../../src/domain/stats/clubTrends.js';
import { eventReport } from '../../../src/domain/stats/eventReport.js';

test('event stats CSV: every number the page shows, improvers and weekend included', () => {
  const T0 = Date.UTC(2026, 4, 2, 16, 0, 0);
  /** @param {number} id @param {string} lastName */
  const entry = (id, lastName) => ({
    id,
    memberId: id,
    isMember: true,
    firstName: 'Ann',
    lastName,
    carNumber: String(id),
    className: 'SS',
    paxClass: '',
    runGroupId: null,
    checkedIn: true,
    teched: true,
    paid: true,
    isRookie: false,
    isLadies: false,
    isFun: false,
    bestMs: 0,
    rankClass: 0,
    diffPrevClassMs: 0,
  });
  /** @param {number} id @param {number} n @param {number} totalMs @param {number} cones */
  const run = (id, n, totalMs, cones) => ({
    id: 500 + id * 10 + n,
    participantId: id,
    status: /** @type {'F'} */ ('F'),
    session: 1,
    driverRunNumber: n,
    rawMs: totalMs,
    totalMs,
    cones,
    penalty: /** @type {''} */ (''),
    finishedAt: T0 + (id * 10 + n) * 60_000,
  });
  const entries = [entry(1, 'Driver'), entry(2, 'Racer')];
  const report = eventReport({
    event: {
      id: 1,
      name: 'Day 2',
      date: '2026-05-02',
      sessions: 1,
      resultsSettled: true,
      coneCounterMode: 'simple',
      maxRunsPerDriver: 0,
      dayNumber: 2,
    },
    today: '2026-05-02',
    entries,
    runs: [run(1, 1, 55_000, 0), run(1, 2, 52_000, 0), run(2, 1, 60_000, 1)],
    coneHits: [],
    timerEvents: [{ source: 'keeper', kind: 'remove_start', runId: null, at: T0 }],
    workers: [],
    stations: [],
    runGroups: [],
    photos: { eventApproved: 0, carPhotos: 0, waiting: 0 },
    ttod: null,
    earlier: { memberIds: [], names: [], unlinkedNames: [] },
    weekend: [
      { dayNumber: 1, entries, runs: 4, cones: 2 },
      { dayNumber: 2, entries, runs: 3, cones: 1 },
    ],
  });
  const lines = eventStatsCsvRows(report).map((row) => row.join(','));
  assert.ok(lines.includes('runs,runs per cone,3'));
  assert.ok(lines.includes('biggest improvements,Ann Driver,55.000 to 52.000 (3.000)'));
  assert.ok(
    lines.includes(`flow,first start,${new Date(T0 + 11 * 60_000 - 55_000).toISOString()}`),
  );
  assert.ok(lines.includes(`flow,last finish,${new Date(T0 + 21 * 60_000).toISOString()}`));
  assert.ok(lines.includes('timer,removed starts,1'));
  assert.ok(lines.includes('weekend so far,runs,7'));
  assert.ok(lines.includes('weekend so far,drivers,2'));
});

test('club stats CSV: a header and one row per event, times in seconds', () => {
  const trends = clubTrends({
    today: '2026-12-19',
    query: { kind: '12m' },
    events: [
      {
        id: 1,
        name: 'Opener',
        date: '2026-06-01',
        seasonYear: 2026,
        location: 'North Lot',
        courseDesigner: '',
        hasRuns: true,
        summary: {
          runs: 3,
          driverRuns: 3,
          cones: 1,
          dnfs: 0,
          offCourse: 0,
          reruns: 0,
          runsPerHour: 60,
          courseTimeMs: 50_500,
          ttod: { participantId: 1, ms: 49_001 },
        },
      },
    ],
    entries: [
      {
        id: 1,
        eventId: 1,
        memberId: null,
        firstName: 'Ann',
        lastName: 'Driver',
        carNumber: '7',
        className: 'SS',
        ran: true,
      },
    ],
  });
  const rows = clubStatsCsvRows(trends);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].length, rows[1].length);
  assert.deepEqual(rows[1], [
    '2026-06-01',
    'Opener',
    'North Lot',
    '1',
    '1',
    '1',
    '0',
    '1',
    '3',
    '1',
    '0',
    '60',
    '50.500',
    '49.001',
    'Ann Driver',
  ]);
  assert.equal(clubStatsCsvRows({ ...trends, events: [] }).length, 1);
});
