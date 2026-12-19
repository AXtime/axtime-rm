// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  coneRateText,
  durationText,
  entryText,
  gapText,
  noRunsLabel,
  shareText,
  throttle,
  timeText,
  workerRows,
} from '../../../web/src/eventStats.js';

test('durations read at a glance', () => {
  assert.equal(durationText(45_400), '45 s');
  assert.equal(durationText(6 * 60_000 + 10_000), '6 min');
  assert.equal(durationText(72 * 60_000), '1 h 12 min');
  assert.equal(durationText(120 * 60_000), '2 h');
});

test('words for counts, times and entries', () => {
  assert.equal(shareText(3, 4), '3 of 4 (75%)');
  assert.equal(shareText(0, 0), '–');
  assert.equal(noRunsLabel(false), 'No runs yet');
  assert.equal(noRunsLabel(true), 'No-shows');
  assert.equal(coneRateText(6.1), 'a cone every 6.1 runs');
  assert.equal(coneRateText(0), 'no cones');
  assert.equal(timeText(45_123), '45.123');
  assert.equal(timeText(0), '–');
  assert.equal(gapText(0), '0.000');
  assert.equal(gapText(41), '0.041');
  assert.equal(
    entryText({ name: 'Avery Sample', carNumber: '11', className: 'SS' }),
    'Avery Sample · #11 SS',
  );
  assert.equal(entryText(null), '');
});

test('worker rows: stations with someone, then the empty ones by name', () => {
  assert.deepEqual(
    workerRows([
      { station: 'Starter', assigned: 1, checkedIn: 1 },
      { station: 'Course #1', assigned: 0, checkedIn: 0 },
      { station: 'Course #2', assigned: 2, checkedIn: 1 },
    ]),
    {
      rows: [
        { station: 'Starter', assigned: 1, checkedIn: 1 },
        { station: 'Course #2', assigned: 2, checkedIn: 1 },
      ],
      empty: ['Course #1'],
    },
  );
});

test('throttle: runs at once, then once more at the end of the window', () => {
  let now = 0;
  /** @type {(() => void)[]} */
  const pending = [];
  const timers = {
    now: () => now,
    setTimeout: /** @type {any} */ ((/** @type {() => void} */ fn) => pending.push(fn)),
    clearTimeout: () => {
      pending.length = 0;
    },
  };
  let calls = 0;
  const t = throttle(() => calls++, 5000, timers);
  t.call();
  assert.equal(calls, 1);
  now = 1000;
  t.call();
  t.call();
  assert.equal(calls, 1);
  assert.equal(pending.length, 1);
  now = 5000;
  pending.shift()?.();
  assert.equal(calls, 2);
  now = 20_000;
  t.call();
  assert.equal(calls, 3);
  now = 21_000;
  t.call();
  t.stop();
  assert.equal(pending.length, 0);
});
