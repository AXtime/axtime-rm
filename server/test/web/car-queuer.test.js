// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  afterRunIdFor,
  asOrder,
  availableEntries,
  insertionAfterAdd,
  insertionOptions,
  keepInsertion,
  keyAction,
  markerIndex,
  matchesFor,
  moveInQueue,
  moveInsertion,
  moveToIndex,
  queueDelta,
  returnMatch,
  shownAs,
  splitQueue,
  textAfterAdd,
} from '../../../web/src/carQueuer.js';

/** @typedef {import('../../../web/src/carQueuer.js').QueuerEntry} QueuerEntry */
/** @typedef {import('../../../web/src/carQueuer.js').QueueItem} QueueItem */

/**
 * @param {number} id
 * @param {string} carNumber
 * @param {Partial<QueuerEntry>} [fields]
 * @returns {QueuerEntry}
 */
const entry = (id, carNumber, fields = {}) => ({
  id,
  carNumber,
  firstName: `First${id}`,
  lastName: `Last${id}`,
  className: 'SS',
  runGroupId: null,
  ...fields,
});

/**
 * @param {number} id
 * @param {QueuerEntry} driver
 * @returns {QueueItem}
 */
const queued = (id, driver) => ({
  id,
  participantId: driver.id,
  runNumber: id,
  driverRunNumber: 1,
  runGroupId: null,
  driver,
});

const ids = (/** @type {{ id: number }[]} */ list) => list.map((e) => e.id);

test('availableEntries leaves out queued drivers and placeholders', () => {
  const a = entry(1, '1');
  const list = [a, entry(2, '2'), entry(3, '', { isPlaceholder: true })];
  assert.deepEqual(ids(availableEntries(list, [queued(10, a)])), [2]);
});

test('matchesFor: car numbers', async (t) => {
  const list = [entry(1, '1'), entry(2, '12'), entry(3, '7'), entry(4, '77'), entry(5, '5')];
  /** @type {[string, string, number[], number | null][]} */
  const cases = [
    ['nothing typed', '', [], null],
    ['an exact number that also starts others: no auto-add', '1', [1, 2], null],
    ['the only match, exact: auto-add', '12', [2], 2],
    ['the only match, partial: no auto-add', '6', [], null],
    ['a prefix of one longer number only', '77', [4], 4],
    ['exact comes before longer numbers', '7', [3, 4], null],
    ['spaces around are ignored', ' 5 ', [5], 5],
  ];
  for (const [name, text, expected, autoAdd] of cases) {
    await t.test(name, () => {
      const result = matchesFor(list, [], text);
      if (text.trim()) assert.equal(result.mode, 'number');
      assert.deepEqual(ids(result.matches), expected);
      assert.equal(result.autoAdd?.id ?? null, autoAdd);
    });
  }
});

test('matchesFor: a driver already queued no longer blocks auto-add of the other', () => {
  const one = entry(1, '1');
  const twelve = entry(2, '12');
  const result = matchesFor([one, twelve], [queued(9, twelve)], '1');
  assert.equal(result.autoAdd?.id, 1);
});

test('matchesFor: two drivers sharing a number are both shown, nothing auto-added', () => {
  const result = matchesFor(
    [entry(1, '8', { className: 'SS' }), entry(2, '8', { className: 'STR' })],
    [],
    '8',
  );
  assert.deepEqual(ids(result.matches), [1, 2]);
  assert.equal(result.autoAdd, null);
});

test('matchesFor: names', async (t) => {
  const list = [
    entry(1, '1', { firstName: 'Ada', lastName: 'Lovelace', className: 'STR' }),
    entry(2, '2', { firstName: 'Grace', lastName: 'Hopper', className: 'SS' }),
    entry(3, '3', { firstName: 'Alan', lastName: 'Turing', className: 'CS' }),
  ];
  /** @type {[string, string, number[]][]} */
  const cases = [
    ['one letter is too few', 'a', []],
    ['first name', 'gra', [2]],
    ['last name, any case', 'TUR', [3]],
    ['inside a name', 'ace', [1, 2]],
    ['first and last together', 'ada love', [1]],
    ['class from its start', 'st', [1]],
  ];
  for (const [name, text, expected] of cases) {
    await t.test(name, () => {
      const result = matchesFor(list, [], text);
      assert.equal(result.mode, 'name');
      assert.deepEqual(ids(result.matches), expected);
      assert.equal(result.autoAdd, null, 'names never auto-add');
    });
  }
});

test('insertionOptions, keepInsertion and moveInsertion', () => {
  const queue = [queued(10, entry(1, '1')), queued(11, entry(2, '2')), queued(12, entry(3, '3'))];
  assert.deepEqual(insertionOptions(queue), [
    { at: 0, label: 'Start line' },
    { at: 10, label: 'After #1' },
    { at: 11, label: 'After #2' },
    { at: null, label: 'Last in line' },
  ]);
  assert.deepEqual(insertionOptions([]), [
    { at: 0, label: 'Start line' },
    { at: null, label: 'Last in line' },
  ]);

  assert.equal(keepInsertion(queue, 11), 11);
  assert.equal(keepInsertion(queue, 12), null, 'after the last car is last in line');
  assert.equal(keepInsertion(queue, 99), null, 'a car that left falls back to last in line');
  assert.equal(keepInsertion(queue, 0), 0);

  assert.equal(moveInsertion(queue, null, -1), 11);
  assert.equal(moveInsertion(queue, 10, -1), 0);
  assert.equal(moveInsertion(queue, 0, -1), 0, 'stops at the start line');
  assert.equal(moveInsertion(queue, null, 1), null, 'stops at the end');
  assert.equal(moveInsertion(queue, 0, 1), 10);
  assert.equal(moveInsertion(queue, 99, -1), 11, 'a stale point moves from last in line');
});

test('keepInsertion keeps a just-added car as the anchor until the stream shows it', () => {
  const queue = [queued(10, entry(1, '1')), queued(11, entry(2, '2'))];
  assert.equal(keepInsertion(queue, 21), null, 'unknown and not pending');
  assert.equal(keepInsertion(queue, 21, new Set([21])), 21);
  // Once the stream shows it, the usual rules apply (here it is last, so last in line).
  const later = [...queue, queued(21, entry(3, '3'))];
  assert.equal(keepInsertion(later, 21, new Set([21])), null);
});

test('textAfterAdd keeps what was typed while the add was on its way', () => {
  assert.equal(textAfterAdd('7', '7'), '');
  assert.equal(textAfterAdd('78', '7'), '8');
  assert.equal(textAfterAdd('', '7'), '', 'cleared meanwhile');
  assert.equal(textAfterAdd('9', '7'), '9', 'replaced meanwhile');
  assert.equal(textAfterAdd('5', ''), '5', 'an unknown car submits no text');
});

test('insertionAfterAdd keeps typed cars in order', () => {
  assert.equal(insertionAfterAdd(0, 21), 21);
  assert.equal(insertionAfterAdd(10, 21), 21);
  assert.equal(insertionAfterAdd(null, 21), null);
});

test('moveInQueue swaps with the neighbour, or refuses at the ends', () => {
  const queue = [queued(10, entry(1, '1')), queued(11, entry(2, '2')), queued(12, entry(3, '3'))];
  assert.deepEqual(moveInQueue(queue, 11, -1), [11, 10, 12]);
  assert.deepEqual(moveInQueue(queue, 11, 1), [10, 12, 11]);
  assert.equal(moveInQueue(queue, 10, -1), null);
  assert.equal(moveInQueue(queue, 12, 1), null);
  assert.equal(moveInQueue(queue, 99, 1), null);
});

test('keyAction maps hardware keys', () => {
  assert.deepEqual(keyAction({ key: '7' }), { type: 'type', char: '7' });
  assert.deepEqual(keyAction({ key: 'é' }), { type: 'type', char: 'é' });
  assert.deepEqual(keyAction({ key: 'Backspace' }), { type: 'backspace' });
  assert.deepEqual(keyAction({ key: 'Delete' }), { type: 'backspace' });
  assert.deepEqual(keyAction({ key: 'Escape' }), { type: 'clear' });
  assert.deepEqual(keyAction({ key: 'Enter' }), { type: 'add' });
  assert.deepEqual(keyAction({ key: 'ArrowUp' }), { type: 'up' });
  assert.deepEqual(keyAction({ key: 'ArrowDown' }), { type: 'down' });
  assert.equal(keyAction({ key: 'r', ctrlKey: true }), null, 'shortcuts pass through');
  assert.equal(keyAction({ key: 'Tab' }), null);
  assert.equal(keyAction({ key: 'F5' }), null);
  // A scanner types entry codes (#157), whatever separator its keyboard layout gives it.
  for (const key of ['-', ':', '_', '/'])
    assert.deepEqual(keyAction({ key }), { type: 'type', char: key });
  assert.equal(keyAction({ key: '!' }), null);
});

test('moveToIndex drops a dragged car at its new place, or says nothing moved', () => {
  const queue = [{ id: 10 }, { id: 11 }, { id: 12 }, { id: 13 }];
  assert.deepEqual(moveToIndex(queue, 10, 2), [11, 12, 10, 13]);
  assert.deepEqual(moveToIndex(queue, 13, 0), [13, 10, 11, 12]);
  assert.deepEqual(moveToIndex(queue, 11, 99), [10, 12, 13, 11]);
  assert.deepEqual(moveToIndex(queue, 12, -5), [12, 10, 11, 13]);
  assert.equal(moveToIndex(queue, 11, 1), null);
  assert.equal(moveToIndex(queue, 99, 0), null);
});

test('returnMatch queues the one driver a number names, or nobody when it could be several', () => {
  const five = entry(1, '5');
  const fiftyOne = entry(2, '51');
  const twelve = entry(3, '12');
  const fifteen = entry(4, '15');
  assert.equal(returnMatch([five, fiftyOne], '5'), five, 'exact beats starts-with');
  assert.equal(returnMatch([fiftyOne], '5'), fiftyOne, 'the only match');
  assert.equal(returnMatch([twelve, fifteen], '1'), null, 'anyone’s guess');
  assert.equal(returnMatch([five, entry(5, '5')], '5'), null, 'two drivers share the number');
  assert.equal(returnMatch([five], '  '), null, 'nothing typed');
  const sevenA = entry(6, '7A');
  assert.equal(returnMatch([sevenA], '7a'), sevenA, 'letters in a number, any case');
  assert.equal(returnMatch([], '9'), null);
});

test('the line order: stored values, screen order and moves that follow the screen', () => {
  assert.equal(asOrder('back'), 'back');
  assert.equal(asOrder('front'), 'front');
  assert.equal(asOrder(null), 'front');
  assert.equal(asOrder('sideways'), 'front');
  const list = [1, 2, 3];
  assert.deepEqual(shownAs(list, 'front'), [1, 2, 3]);
  assert.deepEqual(shownAs(list, 'back'), [3, 2, 1]);
  assert.deepEqual(list, [1, 2, 3], 'not changed');
  assert.equal(queueDelta(-1, 'front'), -1);
  assert.equal(queueDelta(1, 'front'), 1);
  assert.equal(queueDelta(-1, 'back'), 1, 'up the screen is toward the back');
  assert.equal(queueDelta(1, 'back'), -1);
});

test('splitQueue puts the cars on course apart from the line behind them', () => {
  assert.deepEqual(splitQueue([1, 2, 3, 4], 2), { onCourse: [1, 2], line: [3, 4] });
  assert.deepEqual(splitQueue([1, 2], 0), { onCourse: [], line: [1, 2] });
  assert.deepEqual(splitQueue([1, 2], 5), { onCourse: [1, 2], line: [] });
  assert.deepEqual(splitQueue([1, 2], -1), { onCourse: [], line: [1, 2] });
});

test('markerIndex places "New cars go here" among the line rows as shown', () => {
  // Cars 10 and 11 on course; 12, 13, 14 in line.
  const queue = [10, 11, 12, 13, 14].map((id) => queued(id, entry(id, String(id))));
  // Front on top: rows 12, 13, 14.
  assert.equal(markerIndex(queue, 2, null, 'front'), 3, 'last in line: under 14');
  assert.equal(markerIndex(queue, 2, 0, 'front'), 0, 'start line: above 12');
  assert.equal(markerIndex(queue, 2, 11, 'front'), 0, 'after the last car on course');
  assert.equal(markerIndex(queue, 2, 10, 'front'), 0, 'after an earlier car on course');
  assert.equal(markerIndex(queue, 2, 12, 'front'), 1, 'after 12');
  // Back on top: rows 14, 13, 12.
  assert.equal(markerIndex(queue, 2, null, 'back'), 0, 'last in line: above 14');
  assert.equal(markerIndex(queue, 2, 0, 'back'), 3, 'start line: under 12');
  assert.equal(markerIndex(queue, 2, 12, 'back'), 2, 'after 12: between 13 and 12');
  assert.equal(markerIndex(queue, 2, 13, 'back'), 1, 'after 13: between 14 and 13');
  // A car added here that the stream hasn't shown yet.
  assert.equal(markerIndex(queue, 2, 99, 'front'), -1);
});

test('with cars on course, new cars never go in among or ahead of them', () => {
  // 10 and 11 on course; 12, 13, 14 in line.
  const queue = [10, 11, 12, 13, 14].map((id) => queued(id, entry(id, String(id))));
  assert.deepEqual(
    insertionOptions(queue, 2).map((o) => o.at),
    [0, 12, 13, null],
  );
  assert.equal(afterRunIdFor(queue, 0, 2), 11, 'the start line is right behind the cars on course');
  assert.equal(afterRunIdFor(queue, 0, 0), 0, 'nothing on course: the front of the queue');
  assert.equal(afterRunIdFor(queue, 12, 2), 12);
  assert.equal(afterRunIdFor(queue, null, 2), undefined);
  assert.equal(keepInsertion(queue, 11, undefined, 2), 0, 'a car that started: the start line');
  assert.equal(keepInsertion(queue, 12, undefined, 2), 12);
  assert.equal(moveInsertion(queue, 12, -1, 2), 0);
  assert.equal(moveInsertion(queue, 0, 1, 2), 12);
  assert.equal(moveInsertion(queue, 11, 1, 2), 12, 'from a started car, as from the start line');
});
