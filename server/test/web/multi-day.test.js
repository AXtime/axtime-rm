// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  boardEventOf,
  combinedCards,
  combinedClassGroups,
  combinedGap,
  combinedOrder,
  combinedPlaceText,
  combinedPointsClassBoards,
  combinedPointsPaxBoard,
  combinedTexts,
  groupDays,
  hasCombinedTimes,
  linkCandidates,
  nextDate,
  nextDayDefaults,
  splitRowsByDate,
} from '../../../web/src/multiDay.js';

test('nextDate moves one calendar day', () => {
  assert.equal(nextDate('2026-05-02'), '2026-05-03');
  assert.equal(nextDate('2026-12-31'), '2027-01-01');
});

test('Add next day starts from the event, or from its multi-day event', () => {
  assert.deepEqual(nextDayDefaults({ name: 'Spring Doubleheader', date: '2026-05-02' }, null), {
    multiDayName: 'Spring Doubleheader',
    name: 'Spring Doubleheader Day 2',
    date: '2026-05-03',
  });
  assert.deepEqual(
    nextDayDefaults({ name: 'Sunday', date: '2026-05-03' }, { name: 'Weekend', days: [{}, {}] }),
    { multiDayName: 'Weekend', name: 'Weekend Day 3', date: '2026-05-04' },
  );
});

test('an event can follow earlier events of its season that end a multi-day event or are none', () => {
  const ev = (id, date, extra = {}) => ({
    id,
    seasonId: 1,
    date,
    multiDayId: null,
    dayNumber: 0,
    ...extra,
  });
  const me = ev(1, '2026-06-07');
  const events = [
    me,
    ev(2, '2026-06-06'),
    ev(3, '2026-06-07'),
    ev(4, '2026-06-08'),
    ev(5, '2026-05-01', { seasonId: 2 }),
    ev(6, '2026-05-02', { multiDayId: 9, dayNumber: 1 }),
    ev(7, '2026-05-03', { multiDayId: 9, dayNumber: 2 }),
    ev(8, '2026-04-01'),
  ];
  assert.deepEqual(
    linkCandidates(me, events).map((e) => e.id),
    [2, 7, 8],
  );
});

test('previousDayLine shows the car, class and best, and flags a class group change', async () => {
  const { previousDayLine } = await import('../../../web/src/multiDay.js');
  assert.deepEqual(previousDayLine({ className: 'SS', paxClass: '' }, undefined), {
    text: '',
    changedClass: false,
  });
  assert.deepEqual(
    previousDayLine(
      { className: 'SS', paxClass: '' },
      { carNumber: '17', className: 'SS', paxClass: '', bestMs: 46123 },
    ),
    { text: '#17 · SS · 46.123', changedClass: false },
  );
  assert.deepEqual(
    previousDayLine(
      { className: 'STR', paxClass: '' },
      { carNumber: '17', className: 'SS', paxClass: '', bestMs: 0 },
    ),
    { text: '#17 · SS', changedClass: true },
  );
});

test('linkOptions leaves out entries another entry is linked to', async () => {
  const { linkOptions } = await import('../../../web/src/multiDay.js');
  const previous = [
    { id: 1, carNumber: '10' },
    { id: 2, carNumber: '2' },
    { id: 3, carNumber: '3' },
  ];
  const entries = [
    { id: 20, previousDayParticipantId: 2 },
    { id: 30, previousDayParticipantId: 3 },
  ];
  assert.deepEqual(
    linkOptions(previous, entries, 30).map((p) => p.id),
    [3, 1],
  );
  assert.deepEqual(
    linkOptions(previous, entries, null).map((p) => p.id),
    [1],
  );
});

/**
 * A combined line for the board helpers.
 * @param {string} car
 * @param {Partial<import('../../../web/src/api/events.js').CombinedLine>} more
 * @returns {import('../../../web/src/api/events.js').CombinedLine}
 */
const line = (car, more) => ({
  id: Number(car),
  dayNumber: 2,
  carNumber: car,
  firstName: 'D',
  lastName: car,
  className: 'SS',
  paxClass: '',
  isLadies: false,
  isFun: false,
  combinedMs: 0,
  combinedPaxMs: 0,
  combinedDays: 2,
  rankCombinedOverall: 0,
  diffCombinedOverallMs: 0,
  diffPrevCombinedOverallMs: 0,
  rankCombinedPax: 0,
  diffCombinedPaxMs: 0,
  diffPrevCombinedPaxMs: 0,
  rankCombinedClass: 0,
  diffCombinedClassMs: 0,
  diffPrevCombinedClassMs: 0,
  combinedFlags: 0,
  dayBestsMs: [],
  dayBestsPaxMs: [],
  ...more,
});

test('combined boards: placed first, then more days, then time; class groups by key', () => {
  const lines = [
    line('4', { combinedDays: 1, combinedMs: 40_000 }),
    line('2', {
      rankCombinedOverall: 2,
      combinedMs: 96_000,
      rankCombinedPax: 1,
      rankCombinedClass: 2,
    }),
    line('3', { combinedDays: 1, combinedMs: 30_000, className: 'STR', rankCombinedPax: 0 }),
    line('1', {
      rankCombinedOverall: 1,
      combinedMs: 95_000,
      rankCombinedPax: 2,
      rankCombinedClass: 1,
    }),
    line('5', { combinedDays: 0 }),
  ];
  assert.deepEqual(
    combinedOrder(lines, 'combined').map((l) => l.carNumber),
    ['1', '2', '3', '4', '5'],
  );
  assert.deepEqual(
    combinedOrder(lines, 'combined-pax')
      .map((l) => l.carNumber)
      .slice(0, 2),
    ['2', '1'],
  );
  assert.deepEqual(
    combinedClassGroups(lines).map((g) => [g.key, g.lines.map((l) => l.carNumber)]),
    [
      ['SS', ['1', '2', '4', '5']],
      ['STR', ['3']],
    ],
  );
  assert.equal(hasCombinedTimes({ lines }), true);
  assert.equal(hasCombinedTimes({ lines: [line('9', { combinedDays: 0 })] }), false);
  assert.equal(hasCombinedTimes(null), false);
  assert.equal(combinedGap(2, 1_234), '+1.234');
  assert.equal(combinedGap(1, 0), '');
  assert.equal(combinedGap(0, 500), '');
});

const DAYS = [
  { eventId: 10, dayNumber: 1, name: 'Saturday', date: '2026-05-02' },
  { eventId: 11, dayNumber: 2, name: 'Sunday', date: '2026-05-03' },
];

test('boardEventOf: own board from day 2, day 2’s on day 1, none off a multi-day event', () => {
  const multiDay = { days: DAYS };
  assert.equal(boardEventOf(multiDay, 11), 11);
  assert.equal(boardEventOf(multiDay, 10), 11);
  assert.equal(boardEventOf({ days: [DAYS[0]] }, 10), null);
  assert.equal(boardEventOf(multiDay, 99), null);
  assert.equal(boardEventOf(null, 10), null);
});

test('combined places in words, by each day’s entry id', () => {
  const placed = line('1', {
    dayBestsMs: [50_000, 45_000],
    rankCombinedOverall: 3,
    rankCombinedClass: 2,
    rankCombinedPax: 5,
    paxClass: 'PRO',
    dayIds: [101, 1],
  });
  const unplaced = line('2', { dayIds: [102, 2] });
  const gone = line('3', { rankCombinedOverall: 4, dayIds: [103, null] });
  assert.equal(combinedPlaceText(placed), 'Combined: P3 overall · P2 in PRO · P5 PAX');
  assert.equal(combinedPlaceText(unplaced), '');
  const board = {
    name: 'W',
    missingDay: /** @type {const} */ ('after'),
    pointsFrom: /** @type {const} */ ('combined'),
    days: DAYS,
    lines: [placed, unplaced, gone],
  };
  assert.deepEqual(
    [...combinedTexts(board, 1)],
    [
      [101, 'Combined after Sunday: P3 overall · P2 in PRO · P5 PAX'],
      [103, 'Combined after Sunday: P4 overall'],
    ],
  );
  assert.deepEqual(
    [...combinedTexts(board, 2)],
    [[1, 'Combined: P3 overall · P2 in PRO · P5 PAX']],
  );
  assert.equal(combinedTexts(null, 1).size, 0);
  // Before the board's own day has a time, nothing: the places would be day 1's alone.
  const fresh = { ...board, lines: [{ ...placed, dayBestsMs: [50_000, 0] }, gone] };
  assert.equal(combinedTexts(fresh, 1).size, 0);
});

test('combined top time cards: placed drivers only, ladies and men', () => {
  const board = {
    name: 'W',
    missingDay: /** @type {const} */ ('unranked'),
    pointsFrom: /** @type {const} */ ('combined'),
    days: DAYS,
    lines: [
      line('1', {
        combinedMs: 95_000,
        combinedPaxMs: 80_000,
        rankCombinedOverall: 2,
        rankCombinedPax: 1,
      }),
      line('2', {
        combinedMs: 94_000,
        combinedPaxMs: 81_000,
        rankCombinedOverall: 1,
        rankCombinedPax: 2,
        isLadies: true,
      }),
      line('3', { combinedMs: 40_000, combinedDays: 1 }),
    ],
  };
  assert.deepEqual(
    combinedCards(board).map((c) => [c.key, c.driver?.carNumber, c.text]),
    [
      ['combined-ttod', '2', '1:34.000'],
      ['combined-pax', '1', '1:20.000'],
      ['combined-womens', '2', '1:34.000'],
      ['combined-mens', '1', '1:35.000'],
    ],
  );
  assert.deepEqual(combinedCards(null), []);
});

test('combined points boards: class by combined class place, PAX by combined PAX place', () => {
  const lines = [
    line('1', {
      combinedMs: 95_000,
      combinedPaxMs: 80_000,
      rankCombinedClass: 2,
      rankCombinedPax: 2,
      classPointsE3: 9000,
      paxPointsE3: 9000,
    }),
    line('2', {
      combinedMs: 94_000,
      combinedPaxMs: 79_000,
      rankCombinedClass: 1,
      rankCombinedPax: 1,
      classPointsE3: 10_000,
      paxPointsE3: 10_000,
    }),
    line('3', { combinedMs: 40_000, combinedDays: 1 }),
  ];
  assert.deepEqual(
    combinedPointsClassBoards(lines).map((g) => [
      g.key,
      g.rows.map((r) => [r.driver.carNumber, r.place, r.timeMs, r.pointsE3]),
    ]),
    [
      [
        'SS',
        [
          ['2', 1, 94_000, 10_000],
          ['1', 2, 95_000, 9000],
          ['3', 0, 0, 0],
        ],
      ],
    ],
  );
  assert.deepEqual(
    combinedPointsPaxBoard(lines).map((r) => [r.driver.carNumber, r.place, r.pointsE3]),
    [
      ['2', 1, 10_000],
      ['1', 2, 9000],
    ],
  );
});

test('groupDays puts the days of one multi-day event on one row, in day order', () => {
  const e = (
    /** @type {number} */ id,
    /** @type {number | null} */ multiDayId,
    /** @type {number} */ dayNumber,
    /** @type {string | null} */ multiDayName = null,
  ) => ({ id, date: `2026-05-0${id}`, multiDayId, dayNumber, multiDayName });
  // Newest first, as the past list is.
  const rows = groupDays([
    e(5, null, 0),
    e(4, 7, 2, 'Weekend'),
    e(3, 7, 1, 'Weekend'),
    e(1, null, 0),
  ]);
  assert.deepEqual(
    rows.map((r) => (r.kind === 'event' ? r.event.id : [r.name, r.days.map((d) => d.id)])),
    [5, ['Weekend', [3, 4]], 1],
  );
});

test('splitRowsByDate keeps a weekend on one row, in the list of its last day', () => {
  const e = (
    /** @type {number} */ id,
    /** @type {string} */ date,
    /** @type {number | null} */ multiDayId = null,
    /** @type {number} */ dayNumber = 0,
  ) => ({ id, date, multiDayId, dayNumber, multiDayName: multiDayId ? 'Weekend' : null });
  const events = [
    e(1, '2026-05-01'),
    e(2, '2026-05-09', 7, 1),
    e(3, '2026-05-10', 7, 2),
    e(4, '2026-05-20'),
    e(5, '2026-04-01'),
  ];
  const ids = (/** @type {any[]} */ rows) =>
    rows.map((r) => (r.kind === 'event' ? r.event.id : r.days.map((/** @type {any} */ d) => d.id)));
  // Today is the weekend's second day: the whole weekend is still coming up.
  const now = splitRowsByDate(events, '2026-05-10');
  assert.deepEqual(ids(now.upcoming), [[2, 3], 4]);
  assert.deepEqual(ids(now.past), [1, 5]);
  const later = splitRowsByDate(events, '2026-05-15');
  assert.deepEqual(ids(later.upcoming), [4]);
  assert.deepEqual(ids(later.past), [[2, 3], 1, 5]);
});
