// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  announcementKey,
  closeAnnouncement,
  currentAnnouncements,
  loadClosed,
} from '../../../web/src/announcements.js';

const an = (/** @type {number} */ id, /** @type {number} */ at, showUntil = at + 100) => ({
  id,
  eventId: 1,
  text: `#${id}`,
  runGroupId: null,
  runGroup: null,
  at,
  showUntil,
});

test('screens show the newest two that are not over or closed here', () => {
  const items = [an(4, 40), an(3, 30), an(2, 20), an(1, 10, 45)];
  const ids = (/** @type {number} */ now, closed = new Set()) =>
    currentAnnouncements(items, now, closed).map((a) => a.id);
  assert.deepEqual(ids(50), [4, 3]);
  assert.deepEqual(ids(50, new Set([announcementKey(items[0])])), [3, 2]);
  assert.deepEqual(ids(125), [4, 3]);
  assert.deepEqual(ids(135), [4], 'it goes at its time');
  assert.deepEqual(ids(140), []);
});

test('a closed banner is remembered, and a message reusing its id still shows', () => {
  /** @type {Record<string, string>} */
  const kept = {};
  const storage = {
    getItem: (/** @type {string} */ k) => kept[k] ?? null,
    setItem: (/** @type {string} */ k, /** @type {string} */ v) => {
      kept[k] = v;
    },
  };
  closeAnnouncement(storage, loadClosed(storage), an(1, 10));
  const closed = loadClosed(storage);
  assert.deepEqual(currentAnnouncements([an(1, 10)], 50, closed), []);
  assert.equal(currentAnnouncements([an(1, 20)], 50, closed).length, 1);

  let many = closed;
  for (let i = 0; i < 60; i++) many = closeAnnouncement(storage, many, an(i + 100, i));
  assert.equal(loadClosed(storage).size, 50);
  assert.deepEqual(loadClosed({ getItem: () => 'not json' }), new Set());
  assert.deepEqual(loadClosed(null), new Set());
});
