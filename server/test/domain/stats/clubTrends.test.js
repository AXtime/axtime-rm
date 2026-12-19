// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addDays,
  addYears,
  clubTrends,
  eventsNeeded,
  rangeOf,
} from '../../../src/domain/stats/clubTrends.js';

/** @typedef {import('../../../src/domain/stats/clubTrends.js').ClubEvent} ClubEvent */
/** @typedef {import('../../../src/domain/stats/clubTrends.js').ClubEntry} ClubEntry */

/**
 * @param {number} id
 * @param {string} date
 * @param {Partial<ClubEvent>} [more]
 * @returns {ClubEvent}
 */
const ev = (id, date, more = {}) => ({
  id,
  name: `Event ${id}`,
  date,
  seasonYear: Number(date.slice(0, 4)),
  location: 'North Lot',
  courseDesigner: '',
  hasRuns: true,
  summary: {
    runs: 10,
    driverRuns: 10,
    cones: 5,
    dnfs: 1,
    offCourse: 0,
    reruns: 0,
    runsPerHour: 60,
    courseTimeMs: 50_000,
    ttod: null,
  },
  ...more,
});

let nextId = 1;
/**
 * @param {number} eventId
 * @param {string} name "First Last"
 * @param {Partial<ClubEntry>} [more]
 * @returns {ClubEntry}
 */
const en = (eventId, name, more = {}) => {
  const [firstName, lastName] = name.split(' ');
  return {
    id: nextId++,
    eventId,
    memberId: null,
    firstName,
    lastName,
    carNumber: '1',
    className: 'SS',
    ran: true,
    ...more,
  };
};

test('dates: whole days and years, 29 February in a short year', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addYears('2028-02-29', -1), '2027-02-28');
  assert.equal(addYears('2026-12-19', -1), '2025-12-19');
});

test('range: the last 12 months end today, near a year boundary', () => {
  const r = rangeOf('2027-01-03', { kind: '12m' });
  assert.deepEqual([r.from, r.to], ['2026-01-04', '2027-01-03']);
  assert.equal(r.has(ev(1, '2026-01-04')), true);
  assert.equal(r.has(ev(1, '2026-01-03')), false);
  assert.equal(r.has(ev(1, '2027-01-04')), false);
  assert.equal(r.before(ev(1, '2026-01-03')), true);
  assert.equal(r.before(ev(1, '2025-01-04')), true);
  assert.equal(r.before(ev(1, '2025-01-03')), false);
  // An event with no runs (cancelled, or still to come) never counts.
  assert.equal(r.has(ev(1, '2026-06-01', { hasRuns: false })), false);
});

test('range: a season, and the events a compare needs', () => {
  const r = rangeOf('2026-12-19', { kind: 'season', season: 2025, compare: null });
  assert.deepEqual([r.from, r.to], ['2025-01-01', '2025-12-31']);
  const events = [ev(1, '2024-05-01'), ev(2, '2025-05-01'), ev(3, '2026-05-01')];
  assert.deepEqual(
    eventsNeeded(events, '2026-12-19', { kind: 'season', season: 2025, compare: 2024 }).map(
      (e) => e.id,
    ),
    [1, 2],
  );
  assert.deepEqual(
    eventsNeeded(events, '2026-12-19', { kind: '12m' }).map((e) => e.id),
    [3],
  );
});

/** A built season: three events, a returning first-timer, a one-time driver, a renamed class. */
function season() {
  nextId = 1;
  const events = [
    ev(1, '2025-06-01', { location: 'South Lot' }), // before the range
    ev(2, '2026-03-01'),
    ev(3, '2026-06-01', {
      summary: {
        runs: 20,
        driverRuns: 18,
        cones: 9,
        dnfs: 2,
        offCourse: 0,
        reruns: 2,
        runsPerHour: 80,
        courseTimeMs: 48_000,
        ttod: { participantId: 0, ms: 45_000 },
      },
    }),
    ev(4, '2026-11-01', { location: 'South Lot' }),
    ev(5, '2026-12-25', { hasRuns: false, summary: null }), // still to come
  ];
  const entries = [
    en(1, 'Old Timer', { memberId: 7, className: 'STR' }),
    en(2, 'Old Timer', { memberId: 7, className: 'STR' }),
    en(2, 'Back Again'), // first time; comes back at event 3
    en(2, 'Once Only'), // first time; never again
    en(2, 'No Show', { ran: false }),
    en(3, 'Old Timer', { className: 'SST' }), // unlinked, same name as member 7; class renamed
    en(3, 'Back Again', { carNumber: '9' }),
    en(3, 'Back Again', { carNumber: '99', className: 'FUN' }), // second car, same event
    en(4, 'Late Comer'), // first time, too recent to have come back
    en(5, 'Future Entry'),
  ];
  const ttodEntry = /** @type {ClubEntry} */ (entries.find((e) => e.carNumber === '9'));
  const third = /** @type {NonNullable<ClubEvent['summary']>} */ (events[2].summary);
  third.ttod = { participantId: ttodEntry.id, ms: 45_000 };
  return { events, entries };
}

test('club trends: totals and the event table', () => {
  const { events, entries } = season();
  const t = clubTrends({ today: '2026-12-19', query: { kind: '12m' }, events, entries });
  assert.deepEqual(t.range, { kind: '12m', season: null, from: '2025-12-20', to: '2026-12-19' });
  assert.equal(t.oldestEventDate, '2025-06-01');
  assert.deepEqual(t.seasons, [2026, 2025]);
  assert.deepEqual(
    t.events.map((r) => [r.id, r.number, r.entries, r.drivers, r.noRuns, r.firstTimers]),
    [
      [2, 1, 4, 4, 1, 3],
      [3, 2, 3, 2, 0, 0],
      [4, 3, 1, 1, 0, 1],
    ],
  );
  assert.deepEqual(t.events[1].ttod, {
    name: 'Back Again',
    carNumber: '9',
    className: 'SS',
    ms: 45_000,
  });
  assert.equal(t.events[0].ttod, null);
  assert.deepEqual(t.totals, {
    events: 3,
    entries: 8,
    // Old Timer (linked and not), Back Again, Once Only, No Show, Late Comer.
    drivers: 5,
    averageEntries: 2.7,
    firstTimers: 4,
    showedUp: 7,
    noRuns: 1,
    noRunsPercent: 12.5,
    runs: 40,
    cones: 19,
    conesPerRun: Math.round((19 * 100) / 38) / 100,
  });
});

test('club trends: came back, leaving out the last 60 days', () => {
  const { events, entries } = season();
  const t = clubTrends({ today: '2026-12-19', query: { kind: '12m' }, events, entries });
  // First-timers: Back Again, Once Only, No Show (event 2) and Late Comer (event 4, too recent).
  assert.deepEqual(t.retention, {
    firstTimers: 4,
    counted: 3,
    cameBack: 1,
    cutoff: '2026-10-20',
  });
});

test('club trends: events attended, classes against before, sites, top drivers', () => {
  const { events, entries } = season();
  const t = clubTrends({ today: '2026-12-19', query: { kind: '12m' }, events, entries });
  // No Show registered but never drove, so isn't counted as attending.
  assert.deepEqual(t.attendance, [
    { label: '1', drivers: 2 },
    { label: '2–3', drivers: 2 },
    { label: '4–6', drivers: 0 },
    { label: '7+', drivers: 0 },
  ]);
  // STR is gone (renamed SST): a class renamed shows as one gone and one new.
  assert.deepEqual(t.classes, [
    { name: 'SS', entries: 5, before: 0, change: 5 },
    { name: 'FUN', entries: 1, before: 0, change: 1 },
    { name: 'SST', entries: 1, before: 0, change: 1 },
    { name: 'STR', entries: 1, before: 1, change: 0 },
  ]);
  assert.deepEqual(
    t.sites.map((s) => [s.location, s.events, s.runsPerHour, s.courseTimeMs, s.eventIds]),
    [
      ['North Lot', 2, 70, 49_000, [2, 3]],
      ['South Lot', 1, 60, 50_000, [4]],
    ],
  );
  assert.deepEqual(t.topDrivers.slice(0, 2), [
    { name: 'Back Again', events: 2 },
    { name: 'Old Timer', events: 2 },
  ]);
});

test('club trends: a season against another, and an empty one', () => {
  const { events, entries } = season();
  const t = clubTrends({
    today: '2026-12-19',
    query: { kind: 'season', season: 2026, compare: 2025 },
    events,
    entries,
  });
  assert.equal(t.totals.events, 3);
  assert.equal(t.compare?.season, 2025);
  assert.equal(t.compare?.totals.entries, 1);
  assert.deepEqual(
    t.compare?.events.map((r) => [r.number, r.id]),
    [[1, 1]],
  );
  // Classes in a season are against the season before.
  assert.equal(t.classes.find((c) => c.name === 'STR')?.before, 1);

  const empty = clubTrends({
    today: '2026-12-19',
    query: { kind: 'season', season: 2026, compare: 2024 },
    events,
    entries,
  });
  assert.deepEqual(
    [empty.compare?.totals.events, empty.compare?.totals.averageEntries, empty.compare?.events],
    [0, 0, []],
  );
});

test('club trends: a registration with no runs is not coming back or attending', () => {
  nextId = 1;
  const events = [ev(1, '2026-03-01'), ev(2, '2026-05-01'), ev(3, '2026-06-01')];
  const entries = [
    en(1, 'Try Once'),
    en(2, 'Try Once', { ran: false }), // signed up again, never came
    en(1, 'Came Twice'),
    en(3, 'Came Twice'),
  ];
  const t = clubTrends({ today: '2026-12-19', query: { kind: '12m' }, events, entries });
  assert.deepEqual([t.retention.counted, t.retention.cameBack], [2, 1]);
  assert.deepEqual(t.topDrivers, [
    { name: 'Came Twice', events: 2 },
    { name: 'Try Once', events: 1 },
  ]);
});

test('club trends: first-timers match the event page when two members share a name', () => {
  nextId = 1;
  const events = [ev(1, '2026-03-01'), ev(2, '2026-04-01'), ev(3, '2026-05-01')];
  // Member 2 pre-registered early (a lower entry id) for the last event; member 1 raced first.
  const pre = en(3, 'John Smith', { memberId: 2 });
  const entries = [
    pre,
    en(1, 'John Smith', { memberId: 1 }),
    en(2, 'John Smith'), // walk-up, never linked
  ];
  const t = clubTrends({ today: '2026-12-19', query: { kind: '12m' }, events, entries });
  // Event page: event 1 has a new member; event 2's unlinked John Smith was seen (by name); event
  // 3's member 2 has an earlier unlinked John Smith, so isn't new either.
  assert.deepEqual(
    t.events.map((r) => r.firstTimers),
    [1, 0, 0],
  );
});

test('club trends: no events', () => {
  const t = clubTrends({ today: '2026-12-19', query: { kind: '12m' }, events: [], entries: [] });
  assert.equal(t.totals.events, 0);
  assert.equal(t.totals.noRunsPercent, 0);
  assert.equal(t.oldestEventDate, null);
  assert.deepEqual([t.events, t.classes, t.sites, t.topDrivers], [[], [], [], []]);
  assert.equal(t.compare, null);
});

test('club trends: does not change its input', () => {
  const { events, entries } = season();
  const before = JSON.stringify({ events, entries });
  clubTrends({
    today: '2026-12-19',
    query: { kind: 'season', season: 2026, compare: 2025 },
    events,
    entries,
  });
  assert.equal(JSON.stringify({ events, entries }), before);
});

test('club trends: a driver with two entries at one event is new only if both are (Copilot, #273)', () => {
  nextId = 1;
  const events = [ev(1, '2026-03-01'), ev(2, '2026-04-01')];
  const entries = [
    en(1, 'Ann Lee', { memberId: 1 }),
    // Event 2: a new member with the same name (new by itself) and a typed-in Ann Lee, whose name
    // was seen at event 1. They are one driver, so the event page doesn't count her as new.
    en(2, 'Ann Lee', { memberId: 5 }),
    en(2, 'Ann Lee'),
  ];
  const t = clubTrends({ today: '2026-12-19', query: { kind: '12m' }, events, entries });
  assert.deepEqual(
    t.events.map((r) => r.firstTimers),
    [1, 0],
  );
});
