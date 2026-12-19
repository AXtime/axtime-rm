// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  driverKey,
  eventReport,
  MIN_GAP_MS,
  nameKey,
  runTotals,
} from '../../../src/domain/stats/eventReport.js';

const T0 = Date.UTC(2026, 4, 2, 16, 0, 0);
const MIN = 60_000;

/** @param {Partial<import('../../../src/domain/stats/eventReport.js').StatsEntry>} o */
let nextEntry = 1;
const entry = (o = {}) => ({
  id: nextEntry++,
  memberId: null,
  isMember: false,
  firstName: 'Pat',
  lastName: `Driver${nextEntry}`,
  carNumber: String(nextEntry),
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
  ...o,
});

let nextRun = 1;
/** @param {Partial<import('../../../src/domain/stats/eventReport.js').StatsRun>} o */
const run = (o = {}) => ({
  id: nextRun++,
  participantId: 1,
  status: /** @type {'F'} */ ('F'),
  session: 1,
  driverRunNumber: 1,
  rawMs: 50_000,
  totalMs: 50_000,
  cones: 0,
  penalty: /** @type {''} */ (''),
  finishedAt: T0,
  ...o,
});

/** @param {Partial<import('../../../src/domain/stats/eventReport.js').EventReportInput>} o */
const input = (o = {}) => ({
  event: {
    id: 1,
    name: 'Points 3',
    date: '2026-05-02',
    sessions: 2,
    resultsSettled: false,
    coneCounterMode: 'advanced',
    maxRunsPerDriver: 0,
    dayNumber: 0,
  },
  today: '2026-05-02',
  entries: [],
  runs: [],
  coneHits: [],
  timerEvents: [],
  workers: [],
  stations: ['Starter', 'Course #1'],
  runGroups: [],
  photos: { eventApproved: 0, carPhotos: 0, waiting: 0 },
  ttod: null,
  earlier: { memberIds: [], names: [], unlinkedNames: [] },
  weekend: null,
  ...o,
});

test('an empty event has zeros and nothing listed', () => {
  const r = eventReport(input());
  assert.equal(r.people.entries, 0);
  assert.equal(r.runs.runs, 0);
  assert.equal(r.runs.runsPerDriver, 0);
  assert.equal(r.runs.runsPerCone, 0);
  assert.equal(r.times.closestClass, null);
  assert.equal(r.times.courseTimeMs, 0);
  assert.deepEqual(r.flow, {
    firstStart: null,
    lastFinish: null,
    runsPerHour: 0,
    longestGap: null,
    heats: [],
  });
  assert.equal(r.weekend, null);
  assert.equal(r.event.final, false);
});

test('final once results are settled or the day is past', () => {
  assert.equal(eventReport(input({ today: '2026-05-03' })).event.final, true);
  const settled = input();
  settled.event.resultsSettled = true;
  assert.equal(eventReport(settled).event.final, true);
});

test('people: registration counts and no-shows split by check-in', () => {
  const a = entry({ firstName: 'Ann', lastName: 'A' });
  const b = entry({ firstName: 'Bo', lastName: 'B', paid: false, teched: false });
  const c = entry({ firstName: 'Cy', lastName: 'C', checkedIn: false, teched: false, paid: false });
  const d = entry({
    firstName: 'Di',
    lastName: 'D',
    isLadies: true,
    isRookie: true,
    isMember: true,
  });
  const runs = [
    run({ participantId: a.id }),
    run({ participantId: d.id, penalty: 'dnf' }),
    run({ participantId: b.id, status: 'Q', finishedAt: null }),
  ];
  const p = eventReport(input({ entries: [a, b, c, d], runs })).people;
  assert.deepEqual(
    [
      p.entries,
      p.checkedIn,
      p.teched,
      p.paid,
      p.showedUp,
      p.noRuns,
      p.noRunsCheckedIn,
      p.noRunsNotCheckedIn,
    ],
    [4, 3, 2, 2, 2, 2, 1, 1],
  );
  assert.deepEqual(
    p.noRunsList.map((e) => [e?.name, e?.checkedIn]),
    [
      ['Bo B', true],
      ['Cy C', false],
    ],
  );
  assert.deepEqual([p.ladies, p.rookies, p.members, p.nonMembers], [1, 1, 1, 3]);
});

test('people: classes and run groups largest first', () => {
  const red = { id: 7, name: 'Red', color: '#d32f2f' };
  const blue = { id: 8, name: 'Blue', color: '#1976d2' };
  const entries = [
    entry({ className: 'STR', runGroupId: 8 }),
    entry({ className: 'SS', runGroupId: 7 }),
    entry({ className: 'STR', runGroupId: 8 }),
    entry({ className: 'AS', runGroupId: 99 }),
  ];
  const p = eventReport(input({ entries, runGroups: [red, blue] })).people;
  assert.deepEqual(p.classes, [
    { name: 'STR', count: 2 },
    { name: 'AS', count: 1 },
    { name: 'SS', count: 1 },
  ]);
  assert.deepEqual(p.runGroups, [
    { id: 8, name: 'Blue', color: '#1976d2', count: 2 },
    { id: 7, name: 'Red', color: '#d32f2f', count: 1 },
  ]);
});

test('first-timers: by member link, by name for walk-ups, once per driver', () => {
  const back = entry({ memberId: 1, firstName: 'Old', lastName: 'Hand' });
  const newMember = entry({ memberId: 2, firstName: 'New', lastName: 'Member' });
  const wasWalkUp = entry({ memberId: 3, firstName: 'Was', lastName: 'Walkup' });
  const walkUpBack = entry({ firstName: '  Wendy ', lastName: 'WALKER' });
  const brandNew = entry({ firstName: 'Brand', lastName: 'New' });
  const twoCars = entry({ firstName: 'Brand', lastName: 'New', carNumber: '99' });
  // Earlier: member 1 (Old Hand), Was Walkup with no member, Wendy Walker as member 5.
  const earlier = {
    memberIds: [1],
    names: ['old|hand', 'was|walkup', 'wendy|walker'],
    unlinkedNames: ['was|walkup'],
  };
  const p = eventReport(
    input({ entries: [back, newMember, wasWalkUp, walkUpBack, brandNew, twoCars], earlier }),
  ).people;
  assert.deepEqual(
    p.firstTimerList.map((e) => e?.name),
    ['Brand New', 'New Member'],
  );
  assert.equal(p.firstTimers, 2);
  assert.equal(p.drivers, 5);
});

test('a driver entered once linked and once by hand counts once', () => {
  const linked = entry({ memberId: 9, firstName: 'Dee', lastName: 'Double', carNumber: '1' });
  const byHand = entry({ firstName: 'dee', lastName: 'DOUBLE', carNumber: '101' });
  const p = eventReport(input({ entries: [linked, byHand] })).people;
  assert.deepEqual([p.drivers, p.firstTimers], [1, 1]);
  const w = eventReport(
    input({
      weekend: [
        { dayNumber: 1, entries: [byHand], runs: 1, cones: 0 },
        { dayNumber: 2, entries: [linked], runs: 1, cones: 0 },
      ],
    }),
  ).weekend;
  assert.equal(w?.drivers, 1);
});

test('driverKey: member id, else name ignoring case and outer spaces', () => {
  assert.equal(driverKey({ memberId: 4, firstName: 'A', lastName: 'B' }), 'm4');
  assert.equal(
    driverKey({ memberId: null, firstName: ' Ann ', lastName: 'LEE' }),
    driverKey({ memberId: null, firstName: 'ann', lastName: 'lee' }),
  );
});

test('runs: reruns count on course but not per driver; cone rate leaves reruns out', () => {
  const a = entry();
  const b = entry();
  const runs = [
    run({ participantId: a.id, cones: 1 }),
    run({ participantId: a.id, driverRunNumber: 2, cones: 2, penalty: 'rerun' }),
    run({ participantId: a.id, driverRunNumber: 2, penalty: 'off' }),
    run({ participantId: b.id, cones: 1 }),
    run({ participantId: b.id, driverRunNumber: 2, penalty: 'dnf' }),
  ];
  const r = eventReport(input({ entries: [a, b], runs })).runs;
  assert.deepEqual(
    [r.runs, r.driverRuns, r.runsPerDriver, r.cones, r.dnfs, r.offCourse, r.reruns],
    [5, 4, 2, 2, 1, 1, 1],
  );
  assert.equal(r.runsPerCone, 2);
  assert.equal(r.conesPerRun, 0.5);
});

test('runs: placeholder runs count (they were on course); cones per run has two decimals', () => {
  const a = entry();
  const runs = [
    ...Array.from({ length: 99 }, () => run({ participantId: a.id })),
    run({ participantId: 999, cones: 7 }), // UNKNOWN DRIVER: not an entry on the page
  ];
  const r = eventReport(input({ entries: [a], runs })).runs;
  assert.deepEqual([r.runs, r.cones, r.conesPerRun], [100, 7, 0.07]);
  const third = eventReport(
    input({
      entries: [a],
      runs: [
        run({ participantId: a.id, cones: 1 }),
        run({ participantId: a.id }),
        run({ participantId: a.id }),
      ],
    }),
  ).runs;
  assert.equal(third.conesPerRun, 0.33);
});

test('flow: a placeholder run fills the course, so no false gap', () => {
  const a = entry();
  const f = eventReport(
    input({
      entries: [a],
      runs: [
        run({ participantId: a.id, rawMs: 60_000, finishedAt: T0 + MIN }),
        run({ participantId: 999, rawMs: 60_000, finishedAt: T0 + 2 * MIN }),
        run({ participantId: a.id, rawMs: 60_000, finishedAt: T0 + 3 * MIN }),
      ],
    }),
  ).flow;
  assert.deepEqual([f.heats[0].runs, f.heats[0].gaps.length], [3, 0]);
});

test('runs: cones by station, station 0 left out, the most-hit one named', () => {
  const r = eventReport(
    input({
      coneHits: [
        { station: 0, cones: 9 },
        { station: 3, cones: 4 },
        { station: 1, cones: 2 },
        { station: 2, cones: 4 },
      ],
    }),
  ).runs;
  assert.deepEqual(
    r.coneStations.map((s) => s.station),
    [1, 2, 3],
  );
  assert.deepEqual(r.topStation, { station: 2, cones: 4 });
});

test('runs and times: the TTOD block is named from the entries', () => {
  const a = entry({ firstName: 'Fast', lastName: 'One', carNumber: '1', className: 'SS' });
  const ttod = {
    ttod: { participantId: a.id, ms: 45_123 },
    pax: { participantId: null, ms: 0 },
    mens: { participantId: a.id, ms: 45_123 },
    womens: { participantId: null, ms: 0 },
    fun: { participantId: null, ms: 0 },
    coneKiller: { participantId: a.id, count: 4 },
    mostDnfs: { participantId: null, count: 0 },
    mostReruns: { participantId: null, count: 0 },
  };
  const r = eventReport(input({ entries: [a], ttod }));
  assert.deepEqual(r.times.ttod, {
    entry: { id: a.id, name: 'Fast One', carNumber: '1', className: 'SS' },
    ms: 45_123,
  });
  assert.deepEqual(r.times.pax, { entry: null, ms: 0 });
  assert.equal(r.runs.coneKiller.count, 4);
  assert.equal(r.runs.coneKiller.entry?.id, a.id);
});

test('times: class gaps by class group, closest first, a class of one left out', () => {
  const entries = [
    entry({ className: 'SS', rankClass: 1, bestMs: 50_000 }),
    entry({ className: 'SS', rankClass: 2, bestMs: 50_400, diffPrevClassMs: 400 }),
    entry({ className: 'STR', paxClass: 'ST', rankClass: 1, bestMs: 51_000 }),
    entry({ className: 'STU', paxClass: 'ST', rankClass: 2, bestMs: 51_041, diffPrevClassMs: 41 }),
    entry({ className: 'AS', rankClass: 1, bestMs: 52_000 }),
    entry({ className: 'AS', rankClass: 0 }),
  ];
  const t = eventReport(input({ entries })).times;
  assert.deepEqual(
    t.classGaps.map((g) => [g.group, g.gapMs]),
    [
      ['ST', 41],
      ['SS', 400],
    ],
  );
  assert.equal(t.closestClass?.group, 'ST');
});

test('times: a tie for 1st is a 0 ms gap, the closest class', () => {
  const entries = [
    entry({ className: 'SS', rankClass: 1, bestMs: 50_000 }),
    entry({ className: 'SS', rankClass: 2, bestMs: 50_400, diffPrevClassMs: 400 }),
    entry({ className: 'STR', rankClass: 1, bestMs: 51_000 }),
    entry({ className: 'STR', rankClass: 1, bestMs: 51_000, diffPrevClassMs: 0 }),
  ];
  const t = eventReport(input({ entries })).times;
  assert.deepEqual(
    t.classGaps.map((g) => [g.group, g.gapMs]),
    [
      ['STR', 0],
      ['SS', 400],
    ],
  );
});

test('times: biggest improvement from the first counted run, within max runs', () => {
  const a = entry();
  const b = entry();
  const c = entry();
  const runs = [
    run({ participantId: a.id, driverRunNumber: 1, rawMs: 60_000, totalMs: 62_000, cones: 1 }),
    run({ participantId: a.id, driverRunNumber: 2, rawMs: 55_000, totalMs: 55_000 }),
    // b's first run is a DNF, so the first counted run is run 2.
    run({ participantId: b.id, driverRunNumber: 1, penalty: 'dnf', totalMs: 0 }),
    run({ participantId: b.id, driverRunNumber: 2, rawMs: 58_000, totalMs: 58_000 }),
    run({ participantId: b.id, driverRunNumber: 3, rawMs: 57_000, totalMs: 57_000 }),
    // c's faster run is past the limit of 3 counted runs.
    run({ participantId: c.id, driverRunNumber: 1, rawMs: 59_000, totalMs: 59_000 }),
    run({ participantId: c.id, driverRunNumber: 4, rawMs: 40_000, totalMs: 40_000 }),
  ];
  const i = input({ entries: [a, b, c], runs });
  i.event.maxRunsPerDriver = 3;
  const t = eventReport(i).times;
  assert.deepEqual(
    t.improvements.map((x) => [x.entry?.id, x.firstMs, x.bestMs, x.gainMs]),
    [
      [a.id, 62_000, 55_000, 7_000],
      [b.id, 58_000, 57_000, 1_000],
    ],
  );
  // Median raw of counted runs: 55, 58, 57, 59 (60 is counted too) → 58.
  assert.equal(t.courseTimeMs, 58_000);
});

test('flow: start is finish less raw; heats, runs per hour and gaps of 30 s or more', () => {
  const a = entry({ carNumber: '1' });
  const b = entry({ carNumber: '2' });
  const runs = [
    // Heat 1: two cars overlapping, then a 5-minute gap, then one more.
    run({ participantId: a.id, rawMs: 60_000, finishedAt: T0 + MIN }),
    run({ participantId: b.id, rawMs: 60_000, finishedAt: T0 + 1.5 * MIN }),
    run({ participantId: a.id, rawMs: 60_000, finishedAt: T0 + 7.5 * MIN }),
    // A 20-second wait is staging, not a gap.
    run({ participantId: b.id, rawMs: 60_000, finishedAt: T0 + 8.5 * MIN + 20_000 }),
    // Heat 2 after lunch.
    run({ participantId: a.id, session: 2, rawMs: 30_000, finishedAt: T0 + 120 * MIN }),
    run({ participantId: b.id, session: 2, rawMs: 30_000, finishedAt: T0 + 120.5 * MIN }),
  ];
  const f = eventReport(input({ entries: [a, b], runs })).flow;
  assert.equal(f.firstStart, T0);
  assert.equal(f.lastFinish, T0 + 120.5 * MIN);
  const [h1, h2] = f.heats;
  assert.deepEqual(
    [h1.session, h1.firstStart, h1.lastFinish, h1.runs],
    [1, T0, T0 + 8.5 * MIN + 20_000, 4],
  );
  assert.equal(h1.gaps.length, 1);
  assert.deepEqual(
    [
      h1.gaps[0].fromAt,
      h1.gaps[0].toAt,
      h1.gaps[0].ms,
      h1.gaps[0].before?.carNumber,
      h1.gaps[0].after?.carNumber,
    ],
    [T0 + 1.5 * MIN, T0 + 6.5 * MIN, 5 * MIN, '2', '1'],
  );
  assert.equal(h1.runsPerHour, Math.round((4 * 3_600_000) / (8.5 * MIN + 20_000)));
  assert.deepEqual([h2.runs, h2.lengthMs, h2.runsPerHour, h2.gaps.length], [2, MIN, 120, 0]);
  assert.deepEqual(h2.finishes, [T0 + 120 * MIN, T0 + 120.5 * MIN]);
  // Over the heats' own lengths, not the lunch between.
  assert.equal(f.runsPerHour, Math.round((6 * 3_600_000) / (h1.lengthMs + h2.lengthMs)));
  assert.equal(f.longestGap?.ms, 5 * MIN);
  assert.equal(f.longestGap?.session, 1);
});

test('flow: a gap just under the limit is not listed; at most three gaps a heat', () => {
  const a = entry();
  const close = eventReport(
    input({
      entries: [a],
      runs: [
        run({ participantId: a.id, rawMs: 0, finishedAt: T0 }),
        run({ participantId: a.id, rawMs: 0, finishedAt: T0 + MIN_GAP_MS - 1 }),
      ],
    }),
  ).flow;
  assert.equal(close.heats[0].gaps.length, 0);
  const many = eventReport(
    input({
      entries: [a],
      runs: [1, 2, 3, 4, 5].map((n) =>
        run({ participantId: a.id, rawMs: 0, finishedAt: T0 + n * n * MIN }),
      ),
    }),
  ).flow;
  assert.deepEqual(
    many.heats[0].gaps.map((g) => g.ms / MIN),
    [9, 7, 5],
  );
});

test('workers: per heat and station in the club order, other stations after', () => {
  const workers = [
    { station: 'Course #1', session: 1, kind: /** @type {const} */ ('checked_in') },
    { station: 'Course #1', session: 1, kind: /** @type {const} */ ('assigned') },
    { station: 'Grill', session: 2, kind: /** @type {const} */ ('checked_in') },
  ];
  const w = eventReport(input({ workers })).workers;
  assert.deepEqual([w.assigned, w.checkedIn], [3, 2]);
  assert.deepEqual(w.heats[0], {
    session: 1,
    stations: [
      { station: 'Starter', assigned: 0, checkedIn: 0 },
      { station: 'Course #1', assigned: 2, checkedIn: 1 },
      { station: 'Grill', assigned: 0, checkedIn: 0 },
    ],
  });
  assert.equal(w.heats[1].stations[2].checkedIn, 1);
});

test('timer: unmatched finishes, resets, hand times, by heat', () => {
  const a = entry();
  const runs = [
    run({ id: 501, participantId: a.id, finishedAt: T0 + MIN }),
    run({ id: 502, participantId: a.id, session: 2, finishedAt: T0 + 60 * MIN }),
  ];
  const timerEvents = [
    { source: 'hardware', kind: 'finish', runId: 501, at: T0 + MIN },
    { source: 'hardware', kind: 'finish', runId: null, at: T0 + 30_000 },
    { source: 'keeper', kind: 'finish', runId: 502, at: T0 + 60 * MIN },
    { source: 'manual', kind: 'finish', runId: null, at: T0 + 30 * MIN },
    { source: 'keeper', kind: 'reset_finish', runId: 502, at: T0 + 60 * MIN },
    { source: 'keeper', kind: 'reset_start', runId: null, at: T0 + 59.5 * MIN },
    { source: 'keeper', kind: 'remove_start', runId: 501, at: T0 },
  ];
  const t = eventReport(input({ entries: [a], runs, timerEvents })).timer;
  assert.deepEqual(
    [t.unmatchedFinishes, t.handTimed, t.resetFinishes, t.resetStarts, t.removedStarts],
    [2, 1, 1, 1, 1],
  );
  // The manual finish at T0 + 30 min falls between the heats: in the total, in no heat.
  assert.deepEqual(t.heats, [
    {
      session: 1,
      unmatchedFinishes: 1,
      resetStarts: 0,
      resetFinishes: 0,
      removedStarts: 1,
      handTimed: 0,
    },
    {
      session: 2,
      unmatchedFinishes: 0,
      resetStarts: 1,
      resetFinishes: 1,
      removedStarts: 0,
      handTimed: 1,
    },
  ]);
});

test('weekend: drivers once across the days, runs and cones added up', () => {
  const sat = [entry({ memberId: 1 }), entry({ firstName: 'Walk', lastName: 'Up' })];
  const sun = [
    entry({ memberId: 1 }),
    entry({ firstName: 'walk', lastName: 'up' }),
    entry({ memberId: 2 }),
  ];
  const w = eventReport(
    input({
      weekend: [
        { dayNumber: 1, entries: sat, runs: 10, cones: 3 },
        { dayNumber: 2, entries: sun, runs: 14, cones: 5 },
      ],
    }),
  ).weekend;
  assert.deepEqual(w, { days: 2, drivers: 3, entries: 5, runs: 24, cones: 8 });
  assert.equal(
    eventReport(input({ weekend: [{ dayNumber: 1, entries: sat, runs: 1, cones: 0 }] })).weekend,
    null,
  );
});

test('does not change its input', () => {
  const a = entry({ rankClass: 1, bestMs: 50_000 });
  const i = input({
    entries: [a],
    runs: [
      run({ participantId: a.id, finishedAt: T0 + MIN }),
      run({ participantId: a.id, finishedAt: T0 }),
    ],
    coneHits: [{ station: 2, cones: 1 }],
    workers: [{ station: 'Zed', session: 1, kind: 'assigned' }],
  });
  const before = structuredClone(i);
  eventReport(i);
  assert.deepEqual(i, before);
});

test('runTotals: the club page numbers match the event page', () => {
  const runs = [
    run({ rawMs: 60_000, finishedAt: T0 + 60_000 }),
    run({ rawMs: 50_000, cones: 2, finishedAt: T0 + 120_000, driverRunNumber: 2 }),
    run({ penalty: 'rerun', cones: 3, finishedAt: T0 + 180_000 }),
    run({ penalty: 'dnf', finishedAt: T0 + 240_000, driverRunNumber: 3 }),
    run({ rawMs: 40_000, finishedAt: T0 + 300_000, driverRunNumber: 4 }),
  ];
  const report = eventReport(input({ runs }));
  const totals = runTotals(runs, 3);
  assert.deepEqual(
    [totals.runs, totals.driverRuns, totals.cones, totals.dnfs, totals.reruns],
    [report.runs.runs, report.runs.driverRuns, report.runs.cones, 1, 1],
  );
  assert.equal(totals.runsPerHour, report.flow.runsPerHour);
  // The 4th run is past max runs (3), so the course time is the median of 60 and 50 s.
  assert.equal(totals.courseTimeMs, 55_000);
});

test('nameKey trims spaces and lowercases A to Z only, as SQLite does (Copilot, #271)', () => {
  assert.equal(nameKey({ firstName: '  Ann ', lastName: 'LEE' }), 'ann|lee');
  // SQLite's lower() leaves É alone, so the key must too, or the repo's lookup can't find it.
  assert.equal(nameKey({ firstName: 'Élodie', lastName: 'X' }), 'Élodie|x');
});

test('a driver is a first-timer only if none of their entries was seen before (Copilot, #271)', () => {
  const linked = entry({ memberId: 7, firstName: 'Ann', lastName: 'Lee' });
  // A typed-in entry with the same name merges into member 7; its name was never seen before,
  // but the member was.
  const typed = entry({ firstName: 'Ann', lastName: 'Lee' });
  const r = eventReport(
    input({
      entries: [typed, linked],
      earlier: { memberIds: [7], names: [], unlinkedNames: [] },
    }),
  );
  assert.equal(r.people.drivers, 1);
  assert.equal(r.people.firstTimers, 0);
});

test('runs per driver counts one driver for a linked and a typed-in entry (Copilot, #271)', () => {
  const linked = entry({ memberId: 9, firstName: 'Bo', lastName: 'Kay' });
  const typed = entry({ firstName: 'Bo', lastName: 'Kay' });
  const r = eventReport(
    input({
      entries: [linked, typed],
      runs: [
        run({ participantId: linked.id }),
        run({ participantId: typed.id, finishedAt: T0 + MIN }),
      ],
    }),
  );
  assert.equal(r.runs.runsPerDriver, 2);
});

test('every heat of the event is in the workers list, even one nobody was assigned to', () => {
  const r = eventReport(input({ workers: [{ station: 'Starter', session: 1, kind: 'assigned' }] }));
  assert.deepEqual(
    r.workers.heats.map((h) => h.session),
    [1, 2],
  );
  assert.equal(r.workers.heats[1].stations[0].assigned, 0);
});
