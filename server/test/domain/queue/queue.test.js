// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  queueAdd,
  queueAddUnknown,
  queueRemove,
  queueReorder,
} from '../../../src/domain/queue/queue.js';
import { aQueueDriver, aQueueRun } from '../../builders.js';

/** @typedef {import('../../../src/domain/queue/state.js').EventState} EventState */

/** Two finished runs and two queued cars (drivers 3 and 4). @returns {EventState} */
const event = () => ({
  participants: [1, 2, 3, 4, 5]
    .map((id) => aQueueDriver(id))
    .concat(aQueueDriver(6, { runGroupId: 2 })),
  runs: [
    aQueueRun(11, 1, 1),
    aQueueRun(12, 2, 2),
    aQueueRun(13, 3, 3, { status: 'Q' }),
    aQueueRun(14, 4, 4, { status: 'Q' }),
  ],
});

/** @param {EventState} state */
const order = (state) =>
  [...state.runs]
    .sort((a, b) => a.runNumber - b.runNumber)
    .map((r) => [r.participantId, r.runNumber, r.status]);

/** @template T @param {T} r @returns {Extract<T, { ok: true }>} */
function ok(r) {
  assert.equal(/** @type {any} */ (r).ok, true, JSON.stringify(r));
  return /** @type {any} */ (r);
}

test('queueAdd puts a driver at the end of the line by default', () => {
  const r = ok(queueAdd(event(), { carNumber: '5', session: 1 }));
  assert.deepEqual(order(r.state).at(-1), [5, 5, 'Q']);
  assert.ok(r.runId < 0, 'new rows get a temporary id');
  const added = r.state.runs.find((x) => x.id === r.runId);
  assert.equal(added?.rawMs, 0);
});

test('queueAdd takes the driver’s run group and the given session', () => {
  const r = ok(queueAdd(event(), { participantId: 6, session: 2 }));
  const added = r.state.runs.find((x) => x.id === r.runId);
  assert.deepEqual([added?.runGroupId, added?.session], [2, 2]);
});

test('queueAdd at the front (afterRunId 0) and after a queued car', () => {
  const front = ok(queueAdd(event(), { carNumber: '5', session: 1, afterRunId: 0 }));
  assert.deepEqual(order(front.state).slice(2), [
    [5, 3, 'Q'],
    [3, 4, 'Q'],
    [4, 5, 'Q'],
  ]);
  const middle = ok(queueAdd(event(), { carNumber: '5', session: 1, afterRunId: 13 }));
  assert.deepEqual(order(middle.state).slice(2), [
    [3, 3, 'Q'],
    [5, 4, 'Q'],
    [4, 5, 'Q'],
  ]);
});

test('queueAdd at the front goes behind the cars on course', () => {
  // Queued: car 3, then car 4 (runs 3 and 4). One on course: car 5 goes between them.
  const one = ok(queueAdd(event(), { carNumber: '5', session: 1, afterRunId: 0, onCourse: 1 }));
  assert.deepEqual(order(one.state).slice(2), [
    [3, 3, 'Q'],
    [5, 4, 'Q'],
    [4, 5, 'Q'],
  ]);
  // Every queued car on course (or more starts than cars): behind them all.
  const all = ok(queueAdd(event(), { carNumber: '5', session: 1, afterRunId: 0, onCourse: 9 }));
  assert.deepEqual(order(all.state).at(-1), [5, 5, 'Q']);
  const unknown = ok(
    queueAddUnknown(event(), { session: 1, runGroupId: 2, afterRunId: 0, onCourse: 1 }),
  );
  assert.deepEqual(order(unknown.state)[3][1], 4);
});

test('queueAdd at the front of an empty queue goes after the finished runs', () => {
  const state = { ...event(), runs: event().runs.slice(0, 2) };
  const r = ok(queueAdd(state, { carNumber: '5', session: 1, afterRunId: 0 }));
  assert.deepEqual(order(r.state).at(-1), [5, 3, 'Q']);
});

test('queueAdd refuses an unknown car, a shared car number, a driver already queued, a stale position', () => {
  assert.equal(
    /** @type {any} */ (queueAdd(event(), { carNumber: '99', session: 1 })).code,
    'not_found',
  );
  const shared = {
    ...event(),
    participants: [...event().participants, aQueueDriver(7, { carNumber: '5' })],
  };
  assert.equal(
    /** @type {any} */ (queueAdd(shared, { carNumber: '5', session: 1 })).code,
    'conflict',
  );
  assert.equal(/** @type {any} */ (queueAdd(shared, { participantId: 7, session: 1 })).ok, true);
  assert.equal(
    /** @type {any} */ (queueAdd(event(), { carNumber: '3', session: 1 })).code,
    'conflict',
  );
  const stale = queueAdd(event(), { carNumber: '5', session: 1, afterRunId: 11 });
  assert.equal(/** @type {any} */ (stale).code, 'conflict');
});

test('queueAdd lets a driver who has already run queue again', () => {
  const r = ok(queueAdd(event(), { carNumber: '1', session: 1 }));
  assert.equal(r.state.runs.filter((x) => x.participantId === 1).length, 2);
});

test('queueAddUnknown adds a placeholder driver and queues them', () => {
  const r = ok(queueAddUnknown(event(), { session: 1, runGroupId: 2, afterRunId: 0 }));
  const placeholder = r.state.participants.find((p) => p.id === r.participantId);
  assert.deepEqual(
    [
      placeholder?.carNumber,
      placeholder?.firstName,
      placeholder?.lastName,
      placeholder?.isPlaceholder,
    ],
    ['0XXX', 'UNKNOWN', 'DRIVER', true],
  );
  assert.ok(r.participantId < 0);
  assert.deepEqual(order(r.state)[2], [r.participantId, 3, 'Q']);
  // A second unknown car is fine: each gets its own placeholder.
  const again = ok(queueAddUnknown(r.state, { session: 1, runGroupId: 2 }));
  assert.notEqual(again.participantId, r.participantId);
});

test('queueReorder swaps queued cars and keeps their run-number slots', () => {
  const state = event();
  const r = ok(queueReorder(state, { runIds: [14, 13] }));
  assert.deepEqual(order(r.state).slice(2), [
    [4, 3, 'Q'],
    [3, 4, 'Q'],
  ]);
  // Finished runs are untouched (same objects), so the service writes only the queue.
  assert.equal(r.state.runs[0], state.runs[0]);
});

test('queueReorder refuses a stale list (a car missing, added or repeated)', () => {
  for (const runIds of [[13], [13, 14, 99], [13, 13], [11, 13, 14]]) {
    assert.equal(
      /** @type {any} */ (queueReorder(event(), { runIds })).code,
      'conflict',
      String(runIds),
    );
  }
});

test('queueReorder refuses a move made from an old order (two screens moving cars)', () => {
  // Both screens saw [13, 14]; the first swapped them, so the second screen's view is stale.
  const swapped = ok(queueReorder(event(), { runIds: [14, 13], fromRunIds: [13, 14] }));
  assert.equal(
    /** @type {any} */ (queueReorder(swapped.state, { runIds: [13, 14], fromRunIds: [13, 14] }))
      .code,
    'conflict',
  );
  ok(queueReorder(swapped.state, { runIds: [13, 14], fromRunIds: [14, 13] }));
});

test('queueRemove takes a queued car out and closes the gap', () => {
  const r = ok(queueRemove(event(), { runId: 13 }));
  assert.deepEqual(order(r.state), [
    [1, 1, 'F'],
    [2, 2, 'F'],
    [4, 3, 'Q'],
  ]);
  assert.equal(/** @type {any} */ (queueRemove(event(), { runId: 11 })).code, 'conflict');
  assert.equal(/** @type {any} */ (queueRemove(event(), { runId: 99 })).code, 'not_found');
});

test('queue operations do not change their input', () => {
  const state = event();
  const copy = structuredClone(state);
  queueAdd(state, { carNumber: '5', session: 1, afterRunId: 0 });
  queueAddUnknown(state, { session: 1, runGroupId: 1 });
  queueReorder(state, { runIds: [14, 13] });
  queueRemove(state, { runId: 13 });
  assert.deepEqual(state, copy);
});

test('queueAdd and queueAddUnknown follow the event queue check, unless overridden', () => {
  const state = event();
  state.participants[4] = { ...state.participants[4], checkedIn: false, teched: false };
  const notIn = queueAdd(state, { carNumber: '5', session: 1, check: 'checked_in' });
  assert.deepEqual(
    {
      ok: notIn.ok,
      code: /** @type {any} */ (notIn).code,
      reason: /** @type {any} */ (notIn).reason,
    },
    { ok: false, code: 'conflict', reason: 'not_checked_in' },
  );
  ok(queueAdd(state, { carNumber: '5', session: 1, check: 'registered' }));
  ok(queueAdd(state, { carNumber: '5', session: 1, check: 'checked_in', override: true }));
  // Off when the check is left out: rm queued anyone.
  ok(queueAdd(state, { carNumber: '5', session: 1 }));
  // Being in the queue already is said first: the check would only confuse.
  const twice = queueAdd(state, { carNumber: '3', session: 1, check: 'teched' });
  assert.equal(/** @type {any} */ (twice).reason, undefined);

  const unknown = queueAddUnknown(state, { session: 1, runGroupId: 1, check: 'registered' });
  assert.equal(/** @type {any} */ (unknown).reason, 'not_registered');
  ok(queueAddUnknown(state, { session: 1, runGroupId: 1, check: 'off' }));
  ok(queueAddUnknown(state, { session: 1, runGroupId: 1, check: 'teched', override: true }));
});
