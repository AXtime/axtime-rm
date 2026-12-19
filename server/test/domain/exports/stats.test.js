// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clubStatsCsvRows } from '../../../src/domain/exports/stats.js';
import { clubTrends } from '../../../src/domain/stats/clubTrends.js';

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
