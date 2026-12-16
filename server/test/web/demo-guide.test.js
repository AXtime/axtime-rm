// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEMO_GUIDE_KEY,
  DEMO_GUIDE_ROLES,
  demoGuideOpen,
  demoGuideRoles,
  rememberDemoGuide,
} from '../../../web/src/demo.js';
import { DEMO_PINS } from '../../src/services/demo.js';

test('demoGuideRoles lists the roles with a PIN, in the guide’s order', () => {
  const pins = [
    { role: 'time_keeper', pin: '111111' },
    { role: 'car_queuer', pin: '333333' },
    { role: 'photographer', pin: '777777' },
  ];
  assert.deepEqual(
    demoGuideRoles(pins).map((r) => [r.role, r.pin]),
    [
      ['car_queuer', '333333'],
      ['time_keeper', '111111'],
    ],
  );
  assert.deepEqual(demoGuideRoles(undefined), []);
});

test('the guide covers every demo PIN role', () => {
  const pins = Object.entries(DEMO_PINS).map(([role, pin]) => ({ role, pin }));
  assert.equal(demoGuideRoles(pins).length, Object.keys(DEMO_PINS).length);
  assert.ok(DEMO_GUIDE_ROLES.every((r) => r.what.endsWith('.')));
});

/** A Storage stand-in. */
function memoryStorage() {
  /** @type {Map<string, string>} */
  const map = new Map();
  return {
    getItem: (/** @type {string} */ k) => map.get(k) ?? null,
    setItem: (/** @type {string} */ k, /** @type {string} */ v) => void map.set(k, v),
    removeItem: (/** @type {string} */ k) => void map.delete(k),
    map,
  };
}

test('the guide is open until closed, and remembers it', () => {
  const storage = memoryStorage();
  assert.equal(demoGuideOpen(storage), true);
  rememberDemoGuide(storage, false);
  assert.equal(storage.map.get(DEMO_GUIDE_KEY), 'closed');
  assert.equal(demoGuideOpen(storage), false);
  rememberDemoGuide(storage, true);
  assert.equal(demoGuideOpen(storage), true);
  assert.equal(storage.map.has(DEMO_GUIDE_KEY), false);
});

test('blocked or missing site storage leaves the guide open and doesn’t throw', () => {
  const blocked = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
    removeItem: () => {
      throw new Error('blocked');
    },
  };
  assert.equal(demoGuideOpen(blocked), true);
  assert.doesNotThrow(() => rememberDemoGuide(blocked, false));
  assert.equal(demoGuideOpen(null), true);
  assert.doesNotThrow(() => rememberDemoGuide(null, true));
});
