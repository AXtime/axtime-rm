// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classPlaces,
  columnRuns,
  finishNote,
  followCards,
  latestFinishes,
  placeChanges,
  runSlots,
  viewOf,
} from '../../../web/src/resultsViews.js';

/** @returns {import('../../../web/src/results.js').ResultItem} */
const driver = (/** @type {number} */ id, /** @type {object} */ more = {}) => ({
  id,
  carNumber: String(id),
  firstName: `First${id}`,
  lastName: `Last${id}`,
  className: 'SS',
  paxClass: '',
  isLadies: false,
  isFun: false,
  runGroupId: null,
  bestMs: 0,
  bestPaxMs: 0,
  totalRuns: 0,
  countedRuns: 0,
  totalCones: 0,
  rankOverall: 0,
  diffOverallMs: 0,
  diffPrevOverallMs: 0,
  rankPax: 0,
  diffPaxMs: 0,
  diffPrevPaxMs: 0,
  rankClass: 0,
  diffClassMs: 0,
  diffPrevClassMs: 0,
  ...more,
});

/** @returns {import('../../../web/src/results.js').ResultRun} */
const run = (/** @type {number} */ id, /** @type {object} */ more = {}) => ({
  id,
  participantId: 1,
  runNumber: id,
  driverRunNumber: 1,
  status: 'F',
  rawMs: 50000,
  cones: 0,
  penalty: '',
  totalMs: 50000,
  paxMs: 40000,
  ...more,
});

test('viewOf: table unless the address names another view', () => {
  for (const [value, want] of [
    [undefined, 'table'],
    ['classes', 'classes'],
    ['live', 'live'],
    [['live', 'table'], 'live'],
    ['nope', 'table'],
  ]) {
    assert.equal(viewOf(value), want, String(value));
  }
});

test('runSlots: the most runs in the list, at least one', () => {
  const runs = new Map([
    [1, [run(1), run(2)]],
    [2, [run(3), run(4), run(5)]],
  ]);
  assert.equal(runSlots([driver(1), driver(2)], runs), 3);
  assert.equal(runSlots([driver(1)], runs), 2);
  assert.equal(runSlots([driver(9)], runs), 1);
  assert.equal(runSlots([], runs), 1);
});

test('runSlots and columnRuns leave reruns out of the Run 1, Run 2… columns', () => {
  const mine = [run(1), run(2, { penalty: 'rerun', totalMs: 0 }), run(3, { driverRunNumber: 2 })];
  assert.deepEqual(
    columnRuns(mine).map((r) => r.id),
    [1, 3],
  );
  assert.equal(runSlots([driver(1)], new Map([[1, mine]])), 2);
});

test('followCards: starred drivers with class place, size, best, last run and gaps', () => {
  const list = [
    driver(1, { bestMs: 50000, rankClass: 1 }),
    driver(2, { bestMs: 50500, rankClass: 2, diffPrevClassMs: 500, diffClassMs: 500 }),
    driver(3, { bestMs: 51000, rankClass: 3, diffPrevClassMs: 500, diffClassMs: 1000 }),
    driver(4, { className: 'STR' }),
  ];
  const runs = new Map([
    [
      3,
      [
        run(10, { participantId: 3, totalMs: 51000 }),
        run(11, { participantId: 3, totalMs: 52000 }),
      ],
    ],
  ]);
  const cards = followCards(list, new Set(['3', '1', '4']), runs);
  assert.deepEqual(
    cards.map((c) => [c.driver.id, c.place, c.size, c.gapNote]),
    [
      [1, 1, 3, 'Leading the class'],
      [3, 3, 3, '+0.500 to P2 · +1.000 to the lead'],
      [4, 0, 1, 'No time yet'],
    ],
  );
  assert.equal(cards[1].lastRun?.id, 11);
  assert.equal(cards[1].lastIsBest, false);
  assert.equal(cards[0].lastRun, null);
});

test('followCards: a class on PAX shows the PAX best', () => {
  const list = [driver(1, { paxClass: 'S', bestMs: 50000, bestPaxMs: 41000, rankClass: 1 })];
  const [card] = followCards(list, new Set(['1']), new Map());
  assert.equal(card.bestMs, 41000);
  assert.equal(card.usesPax, true);
});

test('latestFinishes: newest first, with what each run did', () => {
  const list = [
    driver(1, { bestMs: 50000, rankClass: 2, rankOverall: 2 }),
    driver(2, { bestMs: 49000, rankClass: 1, rankOverall: 1 }),
  ];
  const all = [
    run(1, { participantId: 1, runNumber: 1, totalMs: 50000 }),
    run(2, { participantId: 2, runNumber: 2, totalMs: 49000 }),
    run(3, { participantId: 1, runNumber: 3, rawMs: 51000, totalMs: 51000 }),
    run(4, { participantId: 1, runNumber: 4, penalty: 'dnf' }),
    run(5, { participantId: 2, runNumber: 5, status: 'Q' }),
  ];
  const byDriver = new Map([
    [1, all.filter((r) => r.participantId === 1)],
    [2, [all[1]]],
  ]);
  const feed = latestFinishes(all, list, byDriver, new Map([[1, -1]]), 3);
  assert.deepEqual(
    feed.map((f) => [f.run.id, f.isBest, f.move, f.note]),
    [
      [4, false, -1, 'DNF · P2 in SS'],
      [3, false, -1, 'No improvement · P2 in SS'],
      [2, true, 0, 'Top time of the day · P1 in SS'],
    ],
  );
});

test('finishNote: a new best, a penalty and a first run without a place', () => {
  const p = driver(1, { rankClass: 3, rankOverall: 7 });
  assert.equal(finishNote(run(1), p, true), 'Now P3 in SS');
  assert.equal(finishNote(run(1, { penalty: 'off' }), p, false), 'Off course · P3 in SS');
  assert.equal(finishNote(run(1, { penalty: 'rerun' }), driver(2), false), 'Rerun');
  assert.equal(finishNote(run(1), driver(2), false), 'No improvement');
});

test('placeChanges: places gained or lost; a first place or none is no change', () => {
  const before = classPlaces([
    driver(1, { rankClass: 1 }),
    driver(2, { rankClass: 2 }),
    driver(3, { rankClass: 0 }),
  ]);
  const now = [
    driver(1, { rankClass: 2 }),
    driver(2, { rankClass: 1 }),
    driver(3, { rankClass: 1 }),
    driver(4, { rankClass: 3 }),
  ];
  assert.deepEqual(
    [...placeChanges(before, now)],
    [
      [1, -1],
      [2, 1],
    ],
  );
});
