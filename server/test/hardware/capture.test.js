// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureLine, parseCapture, sliceCapture } from '../../src/hardware/capture.js';

const header = JSON.stringify({ device: 'tlink-direct', baud: 9600, splits: 0, capturedAt: null });

test('parseCapture reads the header and base64 chunks', () => {
  const text = `${header}\n{"t":0,"b":"QQ0="}\n{"t":5,"b":""}\n`;
  const capture = parseCapture(text);
  assert.equal(capture.header.device, 'tlink-direct');
  assert.deepEqual(
    capture.chunks.map((c) => [c.t, [...c.bytes]]),
    [
      [0, [65, 13]],
      [5, []],
    ],
  );
});

test('parseCapture rejects empty files, unknown devices and bad lines', () => {
  assert.throws(() => parseCapture('\n'), /empty/);
  assert.throws(() => parseCapture('{"device":"farmtek"}'), /unknown device/);
  assert.throws(() => parseCapture(`${header}\n{"t":"x","b":"QQ=="}`), /line 2/);
  assert.throws(() => parseCapture(`${header}\n{"t":1}`), /line 2/);
});

test('format 2: markers and writes come back apart from the reads', () => {
  const v2 = JSON.stringify({
    format: 2,
    device: 'jacircuits-chrono',
    baud: 9600,
    splits: 0,
    capturedAt: '2026-12-16T00:00:00.000Z',
  });
  const lines = [
    `${v2}\n`,
    captureLine({ t: 0, m: { kind: 'port', state: 'open' } }),
    captureLine({ t: 10, b: new Uint8Array([65, 13]) }),
    captureLine({ t: 12, m: { kind: 'note', text: 'broke the start eye' } }),
    captureLine({ t: 20, o: new Uint8Array([0x80, 13, 10]) }),
  ].join('');
  const capture = parseCapture(lines);
  assert.deepEqual(
    capture.chunks.map((c) => [c.t, [...c.bytes]]),
    [[10, [65, 13]]],
  );
  assert.deepEqual(capture.markers, [
    { t: 0, marker: { kind: 'port', state: 'open' } },
    { t: 12, marker: { kind: 'note', text: 'broke the start eye' } },
  ]);
  assert.deepEqual(
    capture.writes.map((w) => [w.t, [...w.bytes]]),
    [[20, [0x80, 13, 10]]],
  );
  // A format 1 file reads the same as before, with nothing extra.
  const old = parseCapture(`${header}\n{"t":0,"b":"QQ0="}\n`);
  assert.deepEqual([old.markers, old.writes], [[], []]);
});

test('a recording with no timer type reads only when asked for', () => {
  const raw = `${JSON.stringify({ format: 2, device: null, baud: 9600, splits: 0, capturedAt: null })}\n{"t":0,"b":"QQ0="}\n`;
  assert.throws(() => parseCapture(raw), /no timer type/);
  assert.equal(parseCapture(raw, { allowRaw: true }).header.device, null);
  assert.throws(() => parseCapture(`${header}\n{"t":1,"m":{}}`), /line 2/);
});

test('a slice keeps the reads, writes and markers in its window, counted from its start', () => {
  const start = Date.parse('2026-12-16T01:00:00.000Z');
  const text = [
    JSON.stringify({
      format: 2,
      device: 'tlink-direct',
      baud: 9600,
      splits: 0,
      capturedAt: new Date(start).toISOString(),
    }),
    captureLine({ t: 500, b: new Uint8Array([65]) }).trim(),
    captureLine({ t: 1_000, m: { kind: 'note', text: 'in' } }).trim(),
    captureLine({ t: 1_500, b: new Uint8Array([66]) }).trim(),
    captureLine({ t: 2_000, o: new Uint8Array([0x80]) }).trim(),
    '{"t": 2500, "b": "Q', // cut short while being written
    captureLine({ t: 3_000, b: new Uint8Array([67]) }).trim(),
    '',
  ].join('\n');
  const cut = sliceCapture(text, 'cap-a.axtcap', { from: start + 1_000, to: start + 2_000 });
  const capture = parseCapture(cut);
  assert.equal(capture.header.capturedAt, '2026-12-16T01:00:01.000Z');
  assert.equal(/** @type {any} */ (capture.header).slicedFrom, 'cap-a.axtcap');
  assert.deepEqual(capture.markers, [{ t: 0, marker: { kind: 'note', text: 'in' } }]);
  assert.deepEqual(
    capture.chunks.map((c) => [c.t, [...c.bytes]]),
    [[500, [66]]],
  );
  assert.deepEqual(
    capture.writes.map((w) => [w.t, [...w.bytes]]),
    [[1_000, [0x80]]],
  );
  // Only the reads, rebuilt, for an event's recording leaving the club.
  const reads = sliceCapture(
    text.replace('"b":"Qg=="', '"b":"Qg==","extra":"x"'),
    'cap-a.axtcap',
    { from: start + 1_000, to: start + 2_000 },
    { readsOnly: true },
  );
  assert.deepEqual(reads.trimEnd().split('\n').slice(1), ['{"t":500,"b":"Qg=="}']);
  // A window that starts before the capture keeps its start.
  const whole = parseCapture(sliceCapture(text, 'cap-a.axtcap', { from: 0, to: start + 10_000 }));
  assert.equal(whole.header.capturedAt, '2026-12-16T01:00:00.000Z');
  assert.equal(whole.chunks.length, 3);
  assert.throws(
    () => sliceCapture('{"device":"tlink-direct","capturedAt":null}\n', 'x', { from: 0, to: 1 }),
    /no start time/,
  );
});
