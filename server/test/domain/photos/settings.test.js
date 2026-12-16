// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  changePhotoSettings,
  DEFAULT_PHOTO_SETTINGS,
  photoSettingsOf,
  readPhotoSettings,
} from '../../../src/domain/photos/settings.js';

test('photos are off by default, open uploads with approval, sent when results are idle', () => {
  assert.deepEqual(photoSettingsOf({ settings: {} }), {
    enabled: false,
    showOnScreens: true,
    uploads: 'anyone',
    requireApproval: true,
    autoApproveVolunteers: true,
    liveEvent: true,
    liveVehicle: false,
    sendToLive: 'idle',
    keepOriginals: 'until-live',
  });
});

test('stored values are read, and bad ones fall back to the default', () => {
  const cases = [
    [null, {}],
    ['on', {}],
    [
      { enabled: true, uploads: 'pin' },
      { enabled: true, uploads: 'pin' },
    ],
    [{ enabled: 'yes', uploads: 'everyone', sendToLive: 'now' }, {}],
    [
      { keepOriginals: 'always', liveVehicle: true },
      { keepOriginals: 'always', liveVehicle: true },
    ],
  ];
  for (const [stored, changed] of cases) {
    assert.deepEqual(readPhotoSettings(stored), { ...DEFAULT_PHOTO_SETTINGS, ...changed });
  }
});

test('a change keeps the settings it does not name', () => {
  const stored = { enabled: true, uploads: 'pin' };
  const next = changePhotoSettings(stored, { requireApproval: false, uploads: undefined });
  assert.equal(next.enabled, true);
  assert.equal(next.uploads, 'pin');
  assert.equal(next.requireApproval, false);
  assert.deepEqual(stored, { enabled: true, uploads: 'pin' });
});
