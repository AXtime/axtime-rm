// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clockText,
  entryLine,
  eventText,
  mergeEntries,
  messageText,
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
