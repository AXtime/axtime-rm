// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  beforeLabel,
  changeText,
  queryFromRange,
  rangeFromQuery,
  rangeTitle,
  signedText,
} from '../../../web/src/clubStats.js';

test('the range comes from the address and goes back to it', () => {
  assert.deepEqual(rangeFromQuery({}), { mode: '12m', season: null, compare: null });
  assert.deepEqual(rangeFromQuery({ season: '2026' }), {
    mode: 'season',
    season: 2026,
    compare: null,
  });
  assert.deepEqual(rangeFromQuery({ season: '2026', compare: '2025' }), {
    mode: 'compare',
    season: 2026,
    compare: 2025,
  });
  // Nonsense falls back to something the API takes.
  assert.deepEqual(rangeFromQuery({ season: 'x', compare: '2025' }).mode, '12m');
  assert.deepEqual(rangeFromQuery({ season: '2026', compare: '2026' }).mode, 'season');
  assert.deepEqual(rangeFromQuery({ season: ['2026'] }).mode, '12m');
  for (const q of [{}, { season: '2026' }, { season: '2026', compare: '2025' }]) {
    assert.deepEqual(queryFromRange(rangeFromQuery(q)), q);
  }
  assert.deepEqual(queryFromRange({ mode: 'season', season: null, compare: null }), {});
});

test('changes and counts in words', () => {
  assert.equal(changeText(112, 100), '▲ 12%');
  assert.equal(changeText(97, 100), '▼ 3%');
  assert.equal(changeText(5, 5), 'No change');
  assert.equal(changeText(5, 0), 'New');
  assert.equal(signedText(5), '+5');
  assert.equal(signedText(-2), '−2');
  assert.equal(signedText(0), '0');
});

test('the range in words, and what classes are compared with', () => {
  assert.equal(
    rangeTitle({ kind: 'season', season: 2026, from: '2026-01-01', to: '2026-12-31' }, null),
    '2026 season',
  );
  assert.equal(
    rangeTitle({ kind: 'season', season: 2026, from: '2026-01-01', to: '2026-12-31' }, 2025),
    '2026 season against 2025',
  );
  assert.match(
    rangeTitle({ kind: '12m', season: null, from: '2025-12-20', to: '2026-12-19' }, null),
    /^Last 12 months \(.+2025 to .+2026\)$/,
  );
  assert.equal(beforeLabel({ kind: '12m', season: null }), '12 months before');
  assert.equal(beforeLabel({ kind: 'season', season: 2026 }), '2025');
});
