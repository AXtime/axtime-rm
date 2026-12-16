// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clubQueueCheck,
  QUEUE_CHECKS,
  queueRefusal,
} from '../../../src/domain/queue/eligibility.js';

const ready = { carNumber: '7', checkedIn: true, teched: true };
const notTeched = { carNumber: '7', checkedIn: true, teched: false };
const notIn = { carNumber: '7', checkedIn: false, teched: true };
const placeholder = { carNumber: '0XXX', checkedIn: true, teched: true, isPlaceholder: true };

test('queueRefusal: each check refuses what it should and nothing more', () => {
  /** @type {[import('../../../src/domain/queue/eligibility.js').QueueCheck, object | null, string | null][]} */
  const cases = [
    ['off', null, null],
    ['off', notIn, null],
    ['registered', null, 'not_registered'],
    ['registered', placeholder, 'not_registered'],
    ['registered', notIn, null],
    ['checked_in', null, 'not_registered'],
    ['checked_in', notIn, 'not_checked_in'],
    ['checked_in', notTeched, null],
    ['teched', notIn, 'not_checked_in'],
    ['teched', notTeched, 'not_teched'],
    ['teched', ready, null],
  ];
  for (const [check, entry, want] of cases) {
    const got = queueRefusal(check, /** @type {any} */ (entry));
    assert.equal(got?.reason ?? null, want, `${check} ${JSON.stringify(entry)}`);
    if (got) assert.ok(got.message.length > 0);
  }
  assert.match(queueRefusal('checked_in', notIn)?.message ?? '', /Car 7 isn’t checked in/);
});

test('clubQueueCheck: the club setting, or off when missing or unknown', () => {
  assert.equal(clubQueueCheck({}), 'off');
  assert.equal(clubQueueCheck({ settings: {} }), 'off');
  assert.equal(clubQueueCheck({ settings: { queueCheck: 'nonsense' } }), 'off');
  for (const check of QUEUE_CHECKS)
    assert.equal(clubQueueCheck({ settings: { queueCheck: check } }), check);
});
