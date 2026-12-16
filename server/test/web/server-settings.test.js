// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computerText,
  isPrerelease,
  megabytes,
  percent,
  photoUseText,
  runsText,
  supportText,
} from '../../../web/src/serverSettings.js';

test('the computer and how AXti.me runs, in words', () => {
  assert.equal(computerText({ platform: 'linux', arch: 'arm64' }), 'Raspberry Pi or Linux (ARM64)');
  assert.equal(computerText({ platform: 'linux', arch: 'x64' }), 'Linux (x64)');
  assert.equal(computerText({ platform: 'darwin', arch: 'arm64' }), 'Mac (Apple silicon)');
  assert.equal(computerText({ platform: 'darwin', arch: 'x64' }), 'Mac (Intel)');
  assert.equal(computerText({ platform: 'win32', arch: 'x64' }), 'Windows (x64)');
  assert.match(runsText({ packaged: true, service: true }), /service/);
  assert.equal(runsText({ packaged: true, service: false }), 'Started by hand');
  assert.match(runsText({ packaged: false, service: false }), /source/);
});

test('download sizes and progress', () => {
  assert.equal(megabytes(45_292_677), '45 MB');
  assert.equal(megabytes(10), '1 MB');
  assert.equal(percent({ received: 0, total: 0 }), 0);
  assert.equal(percent({ received: 1, total: 3 }), 33);
  assert.equal(percent({ received: 5, total: 3 }), 100);
});

test('a pre-release copy offers pre-releases', () => {
  assert.equal(isPrerelease('3.0.0-alpha.2'), true);
  assert.equal(isPrerelease('3.0.0'), false);
});

test('photo disk use reads as photos, size and free space (phase-13)', () => {
  assert.equal(
    photoUseText({ photos: 0, bytes: 0, freeBytes: 30e9 }),
    'No photos; 30.0 GB free on this disk',
  );
  assert.equal(
    photoUseText({ photos: 1, bytes: 600_000, freeBytes: 1.5e9 }),
    '1 photo, 1 MB; 1.5 GB free on this disk',
  );
  assert.equal(
    photoUseText({ photos: 450, bytes: 2.1e9, freeBytes: 500e6 }),
    '450 photos, 2.1 GB; 500 MB free on this disk',
  );
});

test('the details for a bug report, one per line', () => {
  const text = supportText({
    version: '3.0.0-alpha.5',
    build: null,
    dataDir: '/home/pi/axtime-data',
    node: 'v26.14.0',
    install: {
      platform: 'linux',
      arch: 'arm64',
      target: 'linux-arm64',
      packaged: true,
      service: true,
    },
    photos: { photos: 0, bytes: 0, originalBytes: 0, freeBytes: 20e9, roomForEventPhotos: true },
  });
  assert.equal(
    text,
    [
      'AXti.me RM 3.0.0-alpha.5',
      'Computer: Raspberry Pi or Linux (ARM64)',
      'Runs: Installed as a service: starts with the computer',
      'Node.js: v26.14.0',
      'Data folder: /home/pi/axtime-data',
      'Disk: No photos; 20.0 GB free on this disk',
    ].join('\n'),
  );
});
