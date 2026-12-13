// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canReview, statusWhenDone, uploadWindow } from '../../../src/domain/photos/uploads.js';

test('statusWhenDone: who waits for approval', () => {
  const on = { requireApproval: true, autoApproveVolunteers: true };
  const strict = { requireApproval: true, autoApproveVolunteers: false };
  const off = { requireApproval: false, autoApproveVolunteers: false };
  const cases = /** @type {const} */ ([
    // settings, moderator, guest, expected
    [on, true, false, 'approved'],
    [on, false, false, 'approved'],
    [on, false, true, 'waiting'],
    [strict, false, false, 'waiting'],
    [strict, true, false, 'approved'],
    [strict, false, true, 'waiting'],
    [off, false, true, 'approved'],
    [off, false, false, 'approved'],
  ]);
  for (const [settings, moderator, guest, expected] of cases) {
    assert.equal(
      statusWhenDone({ settings, moderator, guest }),
      expected,
      JSON.stringify({ settings, moderator, guest }),
    );
  }
});

test('uploadWindow: local midnight to the next midnight, across a month end', () => {
  const midnight = (/** @type {number} */ y, /** @type {number} */ m, /** @type {number} */ d) =>
    Date.UTC(y, m, d);
  assert.deepEqual(uploadWindow('2026-05-31', midnight), {
    opensAt: Date.UTC(2026, 4, 31),
    closesAt: Date.UTC(2026, 5, 1),
  });
});

test('canReview: finished photos move between approved, hidden and rejected; rejected is final', () => {
  assert.equal(canReview('waiting', 'approved'), true);
  assert.equal(canReview('waiting', 'rejected'), true);
  assert.equal(canReview('approved', 'hidden'), true);
  assert.equal(canReview('hidden', 'approved'), true);
  assert.equal(canReview('approved', 'approved'), false);
  assert.equal(canReview('rejected', 'approved'), false);
  assert.equal(canReview('uploading', 'approved'), false);
});
