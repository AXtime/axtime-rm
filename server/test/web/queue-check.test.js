// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../../../web/src/api/client.js';
import { isQueueRefusal, QUEUE_CHECK_OPTIONS, queueBlock } from '../../../web/src/queueCheck.js';
import { QUEUE_CHECKS } from '../../src/domain/queue/eligibility.js';

test('the setting offers every check the server takes, loosest first', () => {
  assert.deepEqual(
    QUEUE_CHECK_OPTIONS.map((o) => o.value),
    [...QUEUE_CHECKS],
  );
});

test('queueBlock tags a driver the check refuses, and trusts the server when it can’t tell', () => {
  const notIn = { carNumber: '7', checkedIn: false, teched: false };
  assert.equal(queueBlock('off', notIn), null);
  assert.equal(queueBlock(undefined, null), null, 'an event from an older server');
  assert.equal(queueBlock('checked_in', notIn)?.tag, 'Not checked in');
  assert.equal(queueBlock('teched', { ...notIn, checkedIn: true })?.tag, 'No tech');
  assert.equal(queueBlock('registered', null)?.tag, 'Not registered');
  // An older server sends no check-in on the queuer's list: the server decides on the add.
  assert.equal(queueBlock('checked_in', { carNumber: '7' }), null);
});

test('isQueueRefusal: only the queue check’s refusals', () => {
  assert.equal(isQueueRefusal(new ApiError(409, 'conflict', 'x', undefined, 'not_teched')), true);
  assert.equal(isQueueRefusal(new ApiError(409, 'conflict', 'Already queued')), false);
  assert.equal(isQueueRefusal(new ApiError(409, 'conflict', 'x', undefined, 'other')), false);
  assert.equal(isQueueRefusal('not_teched'), false);
});
