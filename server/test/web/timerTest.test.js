// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clockText,
  entryLine,
  eventsText,
  eventText,
  latestResult,
  markerText,
  mergeEntries,
  messageText,
  msToWrap,
  parseDisplayTime,
  recordingTitle,
  reportLines,
  scoreboardText,
  verdictText,
} from '../../../web/src/timerTest.js';

/** @param {number} seq */
const read = (seq) => /** @type {const} */ ({ seq, t: seq, kind: 'read', hex: '41', text: 'A' });

test('new entries go after the ones the page has, without repeats, up to a limit', () => {
  const have = [read(1), read(2)];
  assert.deepEqual(
    mergeEntries(have, [read(2), read(3)]).map((e) => e.seq),
    [1, 2, 3],
  );
  assert.deepEqual(
    mergeEntries(have, [read(3), read(4)], 3).map((e) => e.seq),
    [2, 3, 4],
  );
});

test('times since the recording began', () => {
  assert.equal(clockText(0), '0:00.000');
  assert.equal(clockText(65_432), '1:05.432');
});

test('what a frame and its timing event mean, in words', () => {
  assert.equal(messageText({ kind: 'start', stamp: '000100' }), 'Start (clock 000100)');
  assert.equal(messageText({ kind: 'time', ms: 45123 }), 'Time 45.123 s');
  assert.match(messageText({ kind: 'malformed', bytes: [] }), /Can't read/);
  assert.equal(eventText({ type: 'finish', rawMs: 45123, splits: [] }), '→ finished in 45.123 s');
  const line = entryLine({
    seq: 1,
    t: 0,
    kind: 'message',
    message: { kind: 'finish', stamp: '1' },
    events: [
      { type: 'warning', code: 'finish_without_start', message: 'A finish with no car on course' },
    ],
  });
  assert.equal(line.tone, 'warn');
  assert.match(line.detail, /no car on course/);
  assert.equal(
    entryLine({ seq: 2, t: 0, kind: 'marker', marker: { kind: 'note', text: 'hi' } }).text,
    'Note: hi',
  );
  assert.equal(
    entryLine({ seq: 3, t: 0, kind: 'port', state: 'closed', error: 'gone' }).tone,
    'port',
  );
});

test('a time typed off the display becomes whole ms', () => {
  assert.equal(parseDisplayTime('45.223'), 45_223);
  assert.equal(parseDisplayTime(' 45,2 '), 45_200);
  assert.equal(parseDisplayTime('45'), 45_000);
  assert.equal(parseDisplayTime('1:05.4'), 65_400);
  assert.equal(parseDisplayTime('1:75.4'), null);
  assert.equal(parseDisplayTime('fast'), null);
  assert.equal(parseDisplayTime('45.2234'), null);
});

test('the clock wrap countdown runs on from the last stamp', () => {
  assert.equal(msToWrap(null, 5000, 1_000_000), null);
  assert.equal(msToWrap({ stamp: '990000', t: 1000 }, 3000, 1_000_000), 8000);
  // Past the wrap, it counts to the next one.
  assert.equal(msToWrap({ stamp: '999000', t: 0 }, 2000, 1_000_000), 999_000);
});

test('steps and their verdicts in words', () => {
  assert.equal(eventsText([]), 'nothing');
  assert.equal(
    eventsText([
      { type: 'start' },
      { type: 'split', index: 1 },
      { type: 'finish', rawMs: 45_223 },
      { type: 'warning', code: 'split_without_car' },
    ]),
    'start, split 1, finish 45.223 s, warning (split without car)',
  );
  const base = { script: 'basics', step: 'one-car', outcome: 'done', reads: 2 };
  assert.equal(
    verdictText(/** @type {any} */ ({ ...base, verdict: 'matched', expected: [], got: [] })).tone,
    'ok',
  );
  assert.match(
    verdictText(
      /** @type {any} */ ({
        ...base,
        verdict: 'mismatch',
        expected: [{ type: 'start' }],
        got: [],
      }),
    ).detail,
    /Expected start; the timer sent nothing/,
  );
  assert.match(
    verdictText(
      /** @type {any} */ ({
        ...base,
        verdict: 'recorded',
        expected: null,
        got: [],
        button: { label: 'Horn', outcome: 'none' },
      }),
    ).detail,
    /Nothing reached/,
  );
  const steps = /** @type {any} */ ([
    { ...base, verdict: 'mismatch' },
    { ...base, verdict: 'matched' },
  ]);
  assert.equal(latestResult(steps, 'basics', 'one-car')?.verdict, 'matched');
  assert.equal(latestResult(steps, 'basics', 'idle'), null);
});

test('guided markers in the live view', () => {
  assert.equal(
    markerText({ kind: 'step', phase: 'begin', script: 'basics', step: 'idle' }),
    'Step: basics / idle',
  );
  assert.equal(
    markerText({
      kind: 'step',
      phase: 'begin',
      script: 'buttons',
      step: 'record',
      button: { label: 'Shift+3' },
    }),
    'Button: Shift+3',
  );
  assert.equal(
    markerText({ kind: 'step', phase: 'end', outcome: 'other', note: 'beeped' }),
    'Step something else happened: beeped',
  );
  assert.equal(markerText({ kind: 'display', ms: 45_220 }), 'Display showed 45.220 s');
});

test('the report in a few lines', () => {
  const lines = reportLines({
    durationMs: 65_000,
    line: { bytes: 2048, unreadable: 2, portClosed: 1, endings: { crlf: 10, cr: 0, lf: 0 } },
    steps: { matched: 3, mismatch: 1, recorded: 2, skipped: 0 },
    display: { readings: 2, noTime: 1, agree: 1, maxDiffMs: 3 },
    timeFrames: { count: 2, agree: 2 },
    clock: { runs: 2, driftPpm: 12 },
  });
  assert.deepEqual(
    lines.map((l) => [l.label, l.tone]),
    [
      ['Line', 'muted'],
      ['Unreadable', 'warn'],
      ['Steps', 'warn'],
      ['Display', 'warn'],
      ['Timer’s own times', 'ok'],
      ['Clock', 'muted'],
    ],
  );
  assert.equal(lines[0].text, '2 KB in 1:05.000, frames end 10 CRLF, unplugged 1×');
  assert.match(lines[3].text, /no time once/);
  assert.deepEqual(reportLines({}), []);
});

test('scoreboard readings, for a person', () => {
  assert.equal(
    scoreboardText({ sentMs: 45_123, shownMs: 45_123, agree: true }),
    'The scoreboard showed 45.123 s, as RM sent it.',
  );
  assert.equal(
    scoreboardText({ sentMs: 45_123, shownMs: 5_123, agree: false }),
    'The scoreboard showed 5.123 s, but RM sent 45.123 s.',
  );
  assert.equal(
    scoreboardText({ sentMs: 45_123, shownMs: null, agree: false }),
    'The scoreboard showed nothing (RM sent 45.123 s).',
  );
  assert.deepEqual(reportLines({ scoreboard: { readings: 3, noTime: 1, agree: 1 } }), [
    {
      label: 'Scoreboard',
      text: 'showed 1 of 3 times as RM sent them; nothing once',
      tone: 'warn',
    },
  ]);
});

test('a recording file name reads as when it started and how it was read', () => {
  assert.deepEqual(recordingTitle('cap-20261218-002135-jacircuits-chrono.axtcap'), {
    startedAt: Date.UTC(2026, 11, 18, 0, 21, 35),
    timer: 'JaCircuits Chrono',
  });
  assert.deepEqual(recordingTitle('cap-20261218-002135-raw-2.axtcap'), {
    startedAt: Date.UTC(2026, 11, 18, 0, 21, 35),
    timer: 'Raw bytes',
  });
  assert.deepEqual(recordingTitle('cap-20261218-002135-tlink-direct-3.axtcap').timer, 'RA TLink');
  assert.deepEqual(recordingTitle('something.axtcap'), {
    startedAt: null,
    timer: 'something.axtcap',
  });
});
