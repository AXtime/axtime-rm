// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectScope, nextTick, ref } from 'vue';
import { SETTLE_MS, useChanges } from '../../../web/src/composables/useChanges.js';
import {
  COMBINED_RULES,
  COURSE_RULES,
  changedRows,
  HIGHLIGHT_MS,
  highlightKeyframes,
  movedKeys,
  QUEUE_RULES,
  queueRows,
  RESULT_RULES,
  RUN_PAGE_RULES,
  RUN_RULES,
  snapshotRows,
} from '../../../web/src/highlight.js';

/** @param {number} id @param {object} [over] */
const driver = (id, over = {}) =>
  /** @type {any} */ ({
    id,
    carNumber: String(id),
    firstName: 'Avery',
    lastName: `Test${id}`,
    className: 'SS',
    runGroupId: null,
    bestMs: 50000 + id,
    bestPaxMs: 40000 + id,
    totalRuns: 1,
    totalCones: 0,
    rankOverall: id,
    rankPax: id,
    rankClass: id,
    diffPrevOverallMs: 0,
    ...over,
  });
/** @param {number} id @param {object} [over] */
const queued = (id, over = {}) => ({
  id,
  participantId: id * 10,
  driverRunNumber: 1,
  cones: 0,
  penalty: '',
  driver: {
    carNumber: String(id),
    firstName: 'A',
    lastName: 'B',
    className: 'SS',
    runGroupId: null,
  },
  ...over,
});
/** @param {any[]} before @param {any[]} after @param {any} rules */
const compare = (before, after, rules) =>
  Object.fromEntries(changedRows(snapshotRows(before, rules), snapshotRows(after, rules), rules));

test('results: the driver who improved is the row, those they passed only their place', () => {
  const before = [driver(1), driver(2), driver(3), driver(4)];
  const after = [
    driver(1, { rankOverall: 2, rankClass: 2, rankPax: 2 }),
    driver(2, { rankOverall: 3, rankPax: 2 + 1 }),
    driver(3, { bestMs: 49000, totalRuns: 2, rankOverall: 1, rankPax: 1, rankClass: 1 }),
    // Only the gap to the driver ahead moved.
    driver(4, { diffPrevOverallMs: 900 }),
  ];
  assert.deepEqual(compare(before, after, RESULT_RULES), {
    1: ['overall', 'pax', 'class'],
    2: ['overall', 'pax'],
    3: ['row'],
  });
});

test('runs: a new run or a corrected one, never the places after it or a run that left', () => {
  const run = (/** @type {number} */ id, over = {}) => ({
    id,
    participantId: 1,
    status: 'F',
    rawMs: 50000,
    cones: 0,
    penalty: '',
    totalMs: 50000,
    paxMs: 40000,
    rankClass: 1,
    ...over,
  });
  assert.deepEqual(
    compare(
      [run(1), run(2), run(3)],
      [run(4), run(2, { cones: 1 }), run(1, { rankClass: 2 })],
      RUN_RULES,
    ),
    { 2: ['row'], 4: ['row'] },
  );
});

test('queue: cars added, moved or gone on course, not those that step up', () => {
  const line = (/** @type {number[]} */ ids, onCourse = 0) =>
    queueRows(
      ids.map((id) => queued(id)),
      onCourse,
    );
  const changed = (/** @type {any} */ a, /** @type {any} */ b) =>
    Object.keys(compare(a, b, QUEUE_RULES)).map(Number);
  assert.deepEqual(changed(line([1, 2, 3]), line([2, 3])), [], 'the front car left');
  assert.deepEqual(changed(line([1, 2, 3]), line([1, 2, 3, 4])), [4]);
  assert.deepEqual(changed(line([1, 2, 3]), line([1, 4, 2, 3])), [4], 'added in the middle');
  assert.deepEqual(changed(line([1, 2, 3, 4, 5]), line([1, 5, 2, 3, 4])), [5]);
  assert.deepEqual(changed(line([1, 2, 3], 1), line([1, 2, 3], 2)), [2], 'went on course');
  // A finish with another car on course: the car behind it stays as it was.
  assert.deepEqual(changed(line([1, 2, 3], 2), line([2, 3], 1)), []);
});

test('an edit to anything a row shows highlights it: splits, names, tags and car colors', () => {
  const run = { id: 1, participantId: 1, rawMs: 50000, cones: 0, penalty: '' };
  const splits = (/** @type {number[] | undefined} */ s) => [{ ...run, splits: s }];
  assert.deepEqual(compare(splits([20000]), splits([21000]), RUN_RULES), { 1: ['row'] });
  assert.deepEqual(compare(splits(undefined), splits([]), RUN_RULES), {}, 'no splits either way');

  // A cone moved to another station: the total stays, and only the run's own page shows it.
  const cone = (/** @type {number} */ station) => [
    { ...run, cones: 1, coneHits: [{ station, cones: 1 }], rankClass: 1 },
  ];
  assert.deepEqual(compare(cone(3), cone(5), RUN_PAGE_RULES), { 1: ['row'] });
  assert.deepEqual(compare(cone(3), cone(3), RUN_PAGE_RULES), {});
  assert.deepEqual(compare(cone(3), cone(5), RUN_RULES), {});

  const line = { id: 1, firstName: 'Avery', lastName: 'Test', combinedFlags: 0 };
  for (const edit of [{ firstName: 'Blake' }, { lastName: 'Example' }, { combinedFlags: 1 }]) {
    assert.deepEqual(compare([line], [{ ...line, ...edit }], COMBINED_RULES), { 1: ['row'] });
  }

  const car = queued(1);
  const start = { id: 5, at: 1000, stamp: null };
  const edited = (/** @type {object} */ edit) => ({ ...car, driver: { ...car.driver, ...edit } });
  const edits = [
    { carColor: 'Red' },
    { carNumber: '99' },
    { firstName: 'Blake' },
    { lastName: 'Example' },
    { className: 'STR' },
  ];
  for (const item of [...edits.map(edited), { ...car, driverRunNumber: 2 }]) {
    assert.deepEqual(compare(queueRows([car], 0), queueRows([item], 0), QUEUE_RULES), {
      1: ['row'],
    });
    assert.deepEqual(compare([{ item: car, start }], [{ item, start }], COURSE_RULES), {
      5: ['row'],
    });
  }
});

test('movedKeys: the car that was moved; both of two neighbours that swapped', () => {
  assert.deepEqual([...movedKeys([1, 2, 3, 4], [4, 1, 2, 3])], [4]);
  assert.deepEqual([...movedKeys([1, 2, 3, 4], [2, 3, 4, 1])], [1]);
  assert.deepEqual([...movedKeys([1, 2, 3], [1, 3, 2])].sort(), [2, 3]);
  assert.deepEqual([...movedKeys([1, 2, 3, 4], [2, 9, 4])], [], 'left and joined, none moved');
  assert.deepEqual([...movedKeys([], [1])], []);
});

test('the tint fades in and out; with reduced motion it just shows', () => {
  const frames = highlightKeyframes(false);
  assert.deepEqual(
    frames.map((f) => f.offset),
    [undefined, 0.1, 0.4, undefined],
  );
  const still = highlightKeyframes(true);
  assert.equal(still.length, 2);
  assert.deepEqual(still[0], still[1]);
});

/**
 * A followed list with its own clock.
 * @param {import('node:test').TestContext} t
 */
function follow(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const rows = ref([{ id: 1, v: 'a' }]);
  const live = ref(false);
  const event = ref(1);
  const scope = effectScope();
  t.after(() => scope.stop());
  const changes = /** @type {import('../../../web/src/composables/useChanges.js').Changes} */ (
    scope.run(() =>
      useChanges(rows, {
        key: (r) => r.id,
        row: (r) => r.v,
        ready: () => live.value,
        scope: () => event.value,
      }),
    )
  );
  /** Let the watcher and the settle time run. */
  const settle = async () => {
    await nextTick();
    t.mock.timers.tick(SETTLE_MS);
  };
  return { rows, live, event, changes, settle, scope };
}

test('useChanges: nothing for a kept copy or the first live one, then each change', async (t) => {
  const { rows, live, changes, settle } = follow(t);
  rows.value = [{ id: 1, v: 'kept' }];
  await settle();
  rows.value = [
    { id: 1, v: 'live' },
    { id: 2, v: 'x' },
  ];
  live.value = true;
  await settle();
  assert.equal(changes.at(1), 0);
  assert.equal(changes.at(2), 0);

  rows.value = [
    { id: 1, v: 'live' },
    { id: 2, v: 'y' },
  ];
  await settle();
  const at = changes.at(2);
  assert.equal(at, Date.now());
  assert.equal(changes.at(1), 0);

  // The same data again (a reconnect) leaves it alone; later changes forget it.
  rows.value = structuredClone(rows.value.map((r) => ({ ...r })));
  await settle();
  assert.equal(changes.at(2), at);
  t.mock.timers.tick(HIGHLIGHT_MS);
  rows.value = [{ id: 1, v: 'z' }];
  await settle();
  assert.equal(changes.at(1), Date.now());
  assert.equal(changes.at(2), 0);
});

test('useChanges: messages that cancel out within the settle time highlight nothing', async (t) => {
  const { rows, live, changes, settle } = follow(t);
  live.value = true;
  await settle();
  rows.value = [{ id: 1, v: 'off course for a moment' }];
  await nextTick();
  t.mock.timers.tick(SETTLE_MS / 2);
  rows.value = [{ id: 1, v: 'a' }];
  await settle();
  assert.equal(changes.at(1), 0);
});

test('useChanges: a reconnect is compared with what showed before the drop', async (t) => {
  const { rows, live, changes, settle } = follow(t);
  live.value = true;
  await settle();
  // The list is read again: first only a part of it.
  live.value = false;
  rows.value = [];
  await settle();
  rows.value = [
    { id: 1, v: 'a' },
    { id: 2, v: 'new' },
  ];
  live.value = true;
  await settle();
  assert.equal(changes.at(1), 0);
  assert.equal(changes.at(2), Date.now());
});

test('useChanges: another event starts over, and a closed page stops', async (t) => {
  const { rows, live, event, changes, settle, scope } = follow(t);
  live.value = true;
  await settle();
  rows.value = [{ id: 1, v: 'b' }];
  await nextTick();
  event.value = 2;
  rows.value = [{ id: 7, v: 'c' }];
  await settle();
  assert.equal(changes.at(1), 0);
  assert.equal(changes.at(7), 0);
  rows.value = [{ id: 7, v: 'd' }];
  await nextTick();
  scope.stop();
  t.mock.timers.tick(SETTLE_MS);
  assert.equal(changes.at(7), 0);
});
