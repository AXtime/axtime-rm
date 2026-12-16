// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildReport,
  buildTruth,
  eventsMatch,
  judgeCapture,
  judgeStep,
  stepExpectation,
  truthEvent,
} from '../../../src/domain/captureKit/judge.js';
import { decodeTimeline } from '../../../src/hardware/timeline.js';

const bytes = (/** @type {string} */ s) => new Uint8Array(Buffer.from(s, 'latin1'));

/**
 * A capture built by hand: reads `[t, text]` and markers `[t, marker]`.
 * @param {{ device?: any, splits?: number, console?: any }} header
 * @param {[number, string][]} reads
 * @param {[number, any][]} markers
 */
function capture(header, reads, markers) {
  return {
    header: {
      device: 'jacircuits-chrono',
      splits: 0,
      capturedAt: '2026-12-16T01:02:03.000Z',
      notes: 'practice day',
      kit: '3.0.0-test',
      ...header,
    },
    chunks: reads.map(([t, s]) => ({ t, bytes: bytes(s) })),
    markers: markers.map(([t, marker]) => ({ t, marker })),
  };
}

const begin = (/** @type {string} */ script, /** @type {string} */ step, extra = {}) => ({
  kind: 'step',
  phase: 'begin',
  script,
  step,
  ...extra,
});
const end = (/** @type {string} */ script, /** @type {string} */ step, outcome = 'done') => ({
  kind: 'step',
  phase: 'end',
  script,
  step,
  outcome,
});

test('events match by type, split index and warning code; battery never counts', () => {
  const start = { type: 'start', stamp: '000001' };
  const finish = { type: 'finish', rawMs: 1, splits: [] };
  const battery = { type: 'battery', levels: { A: 9 } };
  assert.ok(
    eventsMatch(
      [{ type: 'start' }, { type: 'finish' }],
      /** @type {any} */ ([start, battery, finish]),
    ),
  );
  assert.ok(!eventsMatch([{ type: 'start' }], /** @type {any} */ ([start, finish])));
  assert.ok(
    !eventsMatch(
      [{ type: 'split', index: 2 }],
      /** @type {any} */ ([{ type: 'split', index: 1, ms: 5 }]),
    ),
  );
  assert.ok(
    eventsMatch(
      [{ type: 'warning', code: 'split_without_car' }],
      /** @type {any} */ ([{ type: 'warning', code: 'split_without_car', message: '' }]),
    ),
  );
});

test('truth events keep only what a truth file states', () => {
  assert.deepEqual(
    truthEvent({ type: 'finish', rawMs: 5, splits: [null], start: '1', stamp: '6' }),
    { type: 'finish', rawMs: 5, splits: [null] },
  );
  assert.deepEqual(truthEvent({ type: 'start', stamp: '000001' }), { type: 'start' });
  assert.deepEqual(
    truthEvent({ type: 'warning', code: 'device_error', message: 'x', sensor: 'B', deviceCode: 3 }),
    { type: 'warning', code: 'device_error', sensor: 'B', deviceCode: 3 },
  );
});

test('a step is matched, mismatched, recorded or skipped', () => {
  const timeline = /** @type {any} */ ([
    { t: 1, message: { kind: 'start' }, events: [{ type: 'start', stamp: '1' }] },
  ]);
  const expected = [{ type: 'start' }];
  assert.equal(judgeStep({ expected, outcome: 'done', timeline, reads: 1 }).verdict, 'matched');
  assert.equal(
    judgeStep({ expected: [], outcome: 'done', timeline, reads: 1 }).verdict,
    'mismatch',
  );
  assert.equal(
    judgeStep({ expected: null, outcome: 'done', timeline, reads: 1 }).verdict,
    'recorded',
  );
  assert.equal(judgeStep({ expected, outcome: 'skipped', timeline, reads: 1 }).verdict, 'skipped');
  // A button with no bytes, with bytes RM couldn't read, and with bytes it read.
  assert.equal(
    judgeStep({ expected: null, outcome: 'done', timeline: [], reads: 0 }).buttonOutcome,
    'none',
  );
  const garbled = /** @type {any} */ ([
    {
      t: 1,
      message: { kind: 'malformed', bytes: [1] },
      events: [{ type: 'warning', code: 'malformed_frame', message: '' }],
    },
  ]);
  assert.equal(
    judgeStep({ expected: null, outcome: 'done', timeline: garbled, reads: 1 }).buttonOutcome,
    'unreadable',
  );
  assert.equal(
    judgeStep({ expected: null, outcome: 'done', timeline, reads: 1 }).buttonOutcome,
    'bytes',
  );
});

test('a catalogue button expects what the catalogue says for the console mode', () => {
  const polaris = { id: 'farmtek-polaris', modeId: 'jac-chrono' };
  assert.deepEqual(
    stepExpectation({
      script: 'buttons',
      step: 'clear-time',
      device: 'jacircuits-chrono',
      splits: 0,
      console: polaris,
    }),
    [{ type: 'resetStart' }],
  );
  assert.equal(
    stepExpectation({
      script: 'buttons',
      step: 'horn',
      device: 'jacircuits-chrono',
      splits: 0,
      console: polaris,
    }),
    null,
  );
  assert.equal(
    stepExpectation({ script: 'buttons', step: 'record', device: null, splits: 0 }),
    null,
  );
  // Only the catalogue's own modes count.
  assert.equal(
    stepExpectation({
      script: 'buttons',
      step: 'clear-time',
      device: 'jacircuits-chrono',
      splits: 0,
      console: { id: 'farmtek-polaris', modeId: '__proto__' },
    }),
    null,
  );
});

// A JaCircuits Chrono session: idle, one car (45.223 s) with its display time frame, a display
// reading, a reset start, a skipped step and a button that sent nothing.
const session = capture(
  { console: { id: 'farmtek-polaris', modeId: 'jac-chrono', brand: 'FarmTek' } },
  [
    [12_000, 'A100000\r\n'],
    [57_223, 'B145223\r\n'],
    [57_228, '\x80322540\r\n'],
    [70_000, 'A200000\r\n'],
    [71_000, 'S200999\r\n'],
  ],
  [
    [0, { kind: 'port', state: 'open' }],
    [1_000, begin('basics', 'idle')],
    [11_000, end('basics', 'idle')],
    [11_500, begin('display', 'run-1')],
    [58_000, end('display', 'run-1')],
    [59_000, { kind: 'display', script: 'display', step: 'run-1', ms: 45_220 }],
    [60_000, begin('basics', 'three-cars')],
    [60_500, end('basics', 'three-cars', 'skipped')],
    [69_000, begin('basics', 'reset-start')],
    [72_000, end('basics', 'reset-start')],
    [73_000, begin('buttons', 'horn', { button: { id: 'horn', label: 'Horn' } })],
    [78_000, end('buttons', 'horn')],
    [79_000, begin('faults', 'unplug-usb')],
  ],
);

test('judges every step of a capture, with the display reading and button outcome', () => {
  const timeline = decodeTimeline(session);
  const steps = judgeCapture(session, timeline);
  assert.deepEqual(
    steps.map((s) => [s.script, s.step, s.verdict]),
    [
      ['basics', 'idle', 'matched'],
      ['display', 'run-1', 'matched'],
      ['basics', 'three-cars', 'skipped'],
      ['basics', 'reset-start', 'matched'],
      ['buttons', 'horn', 'recorded'],
      ['faults', 'unplug-usb', 'skipped'],
    ],
  );
  assert.deepEqual(steps[1].display, { displayMs: 45_220, rmMs: 45_223, diffMs: 3 });
  assert.equal(steps[4].button?.outcome, 'none');
  assert.equal(steps[5].outcome, 'unfinished');

  const truth = buildTruth(session, timeline, steps);
  assert.equal(truth.derived, false);
  assert.equal(truth.draft, true);
  assert.deepEqual(truth.events, [
    { type: 'start' },
    { type: 'finish', rawMs: 45_223, splits: [] },
    { type: 'start' },
    { type: 'resetStart' },
  ]);
  assert.match(truth.source, /RM 3\.0\.0-test/);

  const report = buildReport(session, timeline, steps);
  assert.deepEqual(report.steps, { matched: 3, mismatch: 0, recorded: 1, skipped: 2 });
  assert.deepEqual(report.line.endings, { crlf: 5, cr: 0, lf: 0 });
  assert.deepEqual(report.display, { readings: 1, noTime: 0, agree: 0, maxDiffMs: 3 });
  // The Chrono display frame says 45.223, as RM worked out.
  assert.deepEqual(report.timeFrames, { count: 1, agree: 1 });
  // 45,223 ms on the timer against 45,223 ms between the reads: no drift.
  assert.deepEqual(report.clock, { runs: 1, driftPpm: 0 });
});

test('a mismatched step carries what RM decoded', () => {
  const c = capture(
    {},
    [[2_000, 'B100500\r\n']],
    [
      [1_000, begin('basics', 'one-car')],
      [3_000, end('basics', 'one-car')],
    ],
  );
  const timeline = decodeTimeline(c);
  const [step] = judgeCapture(c, timeline);
  assert.equal(step.verdict, 'mismatch');
  assert.deepEqual(step.expected, [{ type: 'start' }, { type: 'finish' }]);
  assert.deepEqual(step.got, [{ type: 'warning', code: 'finish_without_start' }]);
});

test('clock drift compares the timer with this computer over long runs only', () => {
  const c = capture(
    { device: 'tlink-direct' },
    [
      [0, 'A000010000\r'],
      // The timer says 20.002 s; this computer saw 20.000 s: 100 ppm fast.
      [20_000, 'B000030002\r'],
      [21_000, 'A000040000\r'],
      [22_000, 'B000041000\r'],
    ],
    [],
  );
  const timeline = decodeTimeline(c);
  const report = buildReport(c, timeline, []);
  assert.deepEqual(report.clock, { runs: 1, driftPpm: 100 });
  assert.deepEqual(report.line.endings, { crlf: 0, cr: 4, lf: 0 });
});

test('with no timer type there is nothing to decode, but the report counts the line', () => {
  const c = capture({ device: null }, [[5, 'hello\r\n']], [[0, { kind: 'port', state: 'closed' }]]);
  const timeline = decodeTimeline(c);
  assert.deepEqual(timeline, []);
  const report = buildReport(c, timeline, judgeCapture(c, timeline));
  assert.equal(report.line.bytes, 7);
  assert.equal(report.line.portClosed, 1);
});

test('a display reading goes with the run it was typed after, not a later one', () => {
  const c = capture(
    {},
    [
      [2_000, 'A100000\r\n'],
      [47_000, 'B145000\r\n'],
      [52_000, 'A200000\r\n'],
      [93_000, 'B241000\r\n'],
    ],
    [
      [1_000, begin('display', 'run-1')],
      [48_000, end('display', 'run-1')],
      [49_000, { kind: 'display', script: 'display', step: 'run-1', ms: 45_000 }],
      [51_000, begin('display', 'run-1')],
      [94_000, end('display', 'run-1')],
    ],
  );
  const steps = judgeCapture(c, decodeTimeline(c));
  assert.deepEqual(steps[0].display, { displayMs: 45_000, rmMs: 45_000, diffMs: 0 });
  assert.equal(steps[1].display, undefined);
});

test('a display that showed no time is kept as such', () => {
  const c = capture(
    {},
    [
      [2_000, 'A100000\r\n'],
      [47_223, 'B145223\r\n'],
    ],
    [
      [1_000, begin('display', 'run-1')],
      [48_000, end('display', 'run-1')],
      [49_000, { kind: 'display', script: 'display', step: 'run-1', ms: null }],
    ],
  );
  const timeline = decodeTimeline(c);
  const steps = judgeCapture(c, timeline);
  assert.deepEqual(steps[0].display, { displayMs: null, rmMs: 45_223, diffMs: null });
  assert.deepEqual(buildReport(c, timeline, steps).display, {
    readings: 1,
    noTime: 1,
    agree: 0,
    maxDiffMs: null,
  });
});

test('a scoreboard reading is compared with the time RM sent, apart from the display check', () => {
  const c = capture(
    {},
    [],
    [
      [1_000, begin('scoreboard', 'long-time')],
      [2_000, end('scoreboard', 'long-time')],
      [3_000, { kind: 'display', script: 'scoreboard', step: 'long-time', ms: 123_456 }],
      [4_000, begin('scoreboard', 'short-time')],
      [5_000, end('scoreboard', 'short-time')],
      [6_000, { kind: 'display', script: 'scoreboard', step: 'short-time', ms: 5_123 }],
      [7_000, begin('scoreboard', 'short-time-zeros')],
      [8_000, end('scoreboard', 'short-time-zeros')],
      [9_000, { kind: 'display', script: 'scoreboard', step: 'short-time-zeros', ms: null }],
    ],
  );
  const timeline = decodeTimeline(c);
  const steps = judgeCapture(c, timeline);
  assert.deepEqual(
    steps.map((s) => [s.verdict, s.scoreboard, s.display]),
    [
      ['recorded', { sentMs: 123_456, padByte: 30, shownMs: 123_456, agree: true }, undefined],
      ['recorded', { sentMs: 45_123, padByte: 30, shownMs: 5_123, agree: false }, undefined],
      ['recorded', { sentMs: 45_123, padByte: 48, shownMs: null, agree: false }, undefined],
    ],
  );
  const report = buildReport(c, timeline, steps);
  assert.deepEqual(report.scoreboard, { readings: 3, noTime: 1, agree: 1 });
  assert.equal(report.display.readings, 0);
});

test('after the port closes, a finish never pairs with a car that started before it', () => {
  const c = capture(
    {},
    [
      [1_000, 'A100000\r\n'],
      [9_000, 'B145223\r\n'],
    ],
    [[5_000, { kind: 'port', state: 'closed' }]],
  );
  const events = decodeTimeline(c).flatMap((e) => e.events);
  assert.deepEqual(
    events.map((e) => (e.type === 'warning' ? e.code : e.type)),
    ['start', 'finish_without_start'],
  );
});
