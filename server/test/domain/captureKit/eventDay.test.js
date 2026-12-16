// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EVENT_DAY_MARGIN_MS,
  eventDayTruth,
  eventWindow,
  recordingsForDay,
} from '../../../src/domain/captureKit/eventDay.js';

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 13, 16, 0, 0);

/** @param {Partial<import('../../../src/domain/captureKit/eventDay.js').DayRun>} over */
const run = (over) => ({
  id: 1,
  runNumber: 1,
  driverRunNumber: 1,
  session: 1,
  status: 'F',
  rawMs: 45_123,
  cones: 0,
  penalty: '',
  splits: [],
  finishedAt: T0,
  ...over,
});

/** @param {Partial<import('../../../src/domain/captureKit/eventDay.js').DayTimerEvent>} over */
const timerEvent = (over) => ({
  source: 'hardware',
  kind: 'finish',
  rawMs: 45_123,
  stamp: '045123',
  runId: 1,
  at: T0,
  ...over,
});

test('the day runs from the timer’s first to its last time for the event, plus the margin', () => {
  assert.equal(eventWindow({ timerEvents: [] }), null);
  // Times typed by hand or in the Time Keeper say nothing about when the timer was plugged in.
  assert.equal(eventWindow({ timerEvents: [timerEvent({ source: 'manual' })] }), null);
  const window = eventWindow({
    timerEvents: [
      timerEvent({ at: T0 + 2 * HOUR }),
      timerEvent({ at: T0 }),
      timerEvent({ source: 'keeper', at: T0 - 5 * HOUR }),
    ],
  });
  assert.deepEqual(window, {
    from: T0 - EVENT_DAY_MARGIN_MS,
    to: T0 + 2 * HOUR + EVENT_DAY_MARGIN_MS,
  });
});

test('only recordings that overlap the day are picked, oldest first', () => {
  const window = { from: T0, to: T0 + 4 * HOUR };
  const picked = recordingsForDay(
    [
      { name: 'hw-b', startMs: T0 + 2 * HOUR, endMs: T0 + 3 * HOUR },
      { name: 'hw-before', startMs: T0 - 3 * HOUR, endMs: T0 - HOUR },
      { name: 'hw-a', startMs: T0 - HOUR, endMs: T0 + 1 },
      { name: 'hw-after', startMs: T0 + 5 * HOUR, endMs: T0 + 6 * HOUR },
    ],
    window,
  );
  assert.deepEqual(
    picked.map((r) => r.name),
    ['hw-a', 'hw-b'],
  );
  assert.deepEqual(recordingsForDay([{ name: 'hw-a', startMs: 0, endMs: 1 }], null), []);
});

test('the draft truth has numbers and times, and nothing that names a driver', () => {
  const event = {
    id: 9,
    name: 'Points event 4 at the airport',
    locationName: 'The airport',
    date: '2026-12-13',
    numberOfSplits: 1,
    conePenaltyMs: 2000,
    maxRunsPerDriver: 4,
    sessions: 2,
  };
  const runs = [
    { ...run({ id: 22, runNumber: 2, splits: [21_000] }), participantId: 5 },
    { ...run({ id: 11, runNumber: 1, penalty: 'dnf' }), participantId: 6 },
  ];
  const input = {
    event,
    runs,
    timerEvents: [timerEvent({ runId: 22 }), timerEvent({ runId: null })],
    recordings: ['hw-a.axtcap'],
  };
  const before = structuredClone(input);
  const truth = eventDayTruth(input);
  assert.deepEqual(input, before);
  assert.equal(truth.format, 'axtime-event-day');
  assert.equal(truth.draft, true);
  assert.deepEqual(truth.event, {
    date: '2026-12-13',
    numberOfSplits: 1,
    conePenaltyMs: 2000,
    maxRunsPerDriver: 4,
    sessions: 2,
  });
  assert.deepEqual(
    truth.runs.map((r) => [r.run, r.penalty, r.splits]),
    [
      [1, 'dnf', []],
      [2, '', [21_000]],
    ],
  );
  assert.deepEqual(
    truth.timerEvents.map((e) => e.run),
    [2, null],
  );
  const text = JSON.stringify(truth);
  assert.doesNotMatch(text, /airport|participant/i);
});
