// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { confirmed, sizeText } from '../../../web/src/backups.js';

test('backup sizes read as B, KB or MB', () => {
  assert.equal(sizeText(900), '900 B');
  assert.equal(sizeText(20_480), '20 KB');
  assert.equal(sizeText(5 * 1024 * 1024 + 300_000), '5.3 MB');
});

// A USB drive's free space read "1073741824.0 MB free" on a big disk.
test('drive sizes read as GB or TB, not thousands of MB', () => {
  assert.equal(sizeText(28.4 * 1024 ** 3), '28.4 GB');
  assert.equal(sizeText(1024 ** 5), '1024.0 TB');
  assert.equal(sizeText(2 * 1024 ** 4), '2.0 TB');
});

test('a restore needs the word RESTORE typed, in any letter case', () => {
  assert.equal(confirmed('restore '), true);
  assert.equal(confirmed('RESTORE'), true);
  assert.equal(confirmed('yes'), false);
  assert.equal(confirmed(''), false);
});
