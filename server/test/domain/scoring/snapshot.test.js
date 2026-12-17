// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  combinedSnapshot,
  NO_COMBINED_SNAPSHOT,
  runSnapshot,
} from '../../../src/domain/scoring/snapshot.js';

const before = { rankOverall: 5, rankClass: 2, rankPax: 7, bestMs: 46000, bestPaxMs: 39422 };

test('a new best: places after the run, moves (negative is up) and time cut', () => {
  const after = { rankOverall: 3, rankClass: 1, rankPax: 4, bestMs: 45500, bestPaxMs: 38993 };
  assert.deepEqual(runSnapshot(before, after, { totalMs: 45500, paxMs: 38993 }), {
    rankOverall: 3,
    rankClass: 1,
    rankPax: 4,
    rankOverallChange: -2,
    rankClassChange: -1,
    rankPaxChange: -3,
    timeOffBestMs: 500,
    timeOffPaxMs: 429,
  });
});

test('a slower run cuts nothing; others passing the driver shows as a move down', () => {
  const after = { ...before, rankOverall: 6 };
  const snap = runSnapshot(before, after, { totalMs: 47000, paxMs: 40279 });
  assert.equal(snap.rankOverallChange, 1);
  assert.equal(snap.timeOffBestMs, 0);
  assert.equal(snap.timeOffPaxMs, 0);
});

test('a first time: a place but no move and no time cut', () => {
  const none = { rankOverall: 0, rankClass: 0, rankPax: 0, bestMs: 0, bestPaxMs: 0 };
  const after = { rankOverall: 9, rankClass: 3, rankPax: 12, bestMs: 47000, bestPaxMs: 40279 };
  const snap = runSnapshot(none, after, { totalMs: 47000, paxMs: 40279 });
  assert.deepEqual(
    [snap.rankOverall, snap.rankOverallChange, snap.rankClassChange, snap.timeOffBestMs],
    [9, 0, 0, 0],
  );
});

test('a DNF keeps the places and cuts nothing', () => {
  const snap = runSnapshot(before, before, { totalMs: 44000, paxMs: 37708 });
  assert.equal(snap.rankOverall, 5);
  assert.equal(snap.timeOffBestMs, 0);
});

test('a PAX best truncated to 0 ms still counts as a cut', () => {
  const tiny = { rankOverall: 1, rankClass: 1, rankPax: 1, bestMs: 2, bestPaxMs: 1 };
  const after = { ...tiny, bestMs: 1, bestPaxMs: 0 };
  const snap = runSnapshot(tiny, after, { totalMs: 1, paxMs: 0 });
  assert.deepEqual([snap.timeOffBestMs, snap.timeOffPaxMs], [1, 1]);
});

test('combinedSnapshot: places after the run, moves, and the gap ahead (P14.5b)', () => {
  const line = (
    /** @type {number} */ overall,
    /** @type {number} */ cls,
    /** @type {number} */ prevOverall,
    /** @type {number} */ prevClass,
  ) => ({
    rankCombinedOverall: overall,
    rankCombinedClass: cls,
    diffPrevCombinedOverallMs: prevOverall,
    diffPrevCombinedClassMs: prevClass,
  });
  const cases = [
    {
      name: 'up two in class, one overall; gap on the class board',
      before: line(5, 4, 900, 800),
      after: line(4, 2, 300, 412),
      want: [4, -1, 2, -2, 412],
    },
    {
      name: 'first combined place: no move',
      before: line(0, 0, 0, 0),
      after: line(3, 2, 100, 200),
      want: [3, 0, 2, 0, 200],
    },
    {
      name: 'no class place (changed class): the overall gap',
      before: line(6, 0, 0, 0),
      after: line(7, 0, 250, 0),
      want: [7, 1, 0, 0, 250],
    },
    {
      name: 'no place after: nothing to say',
      before: line(2, 1, 0, 0),
      after: line(0, 0, 0, 0),
      want: [0, 0, 0, 0, 0],
    },
  ];
  for (const c of cases) {
    const s = combinedSnapshot(c.before, c.after);
    assert.deepEqual(
      [
        s.rankCombinedOverall,
        s.rankCombinedOverallChange,
        s.rankCombinedClass,
        s.rankCombinedClassChange,
        s.diffPrevCombinedMs,
      ],
      c.want,
      c.name,
    );
  }
  assert.deepEqual(combinedSnapshot(undefined, undefined), NO_COMBINED_SNAPSHOT);
});
