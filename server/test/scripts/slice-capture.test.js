// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseCommand, parseTime, slice } from '../../../scripts/slice-capture.js';
import { captureLine, parseCapture } from '../../src/hardware/capture.js';
import { tempDir } from '../helpers/tmp.js';

const START = Date.parse('2026-12-16T09:00:00.000Z');

test('slice-capture reads times and arguments', () => {
  assert.equal(parseTime('90', START), START + 90_000);
  assert.equal(parseTime('90.5', START), START + 90_500);
  assert.equal(parseTime('1:30', START), START + 90_000);
  assert.equal(parseTime('2026-12-16T09:01:00Z', START), START + 60_000);
  assert.throws(() => parseTime('soon', START), /Not a time/);
  assert.deepEqual(parseCommand(['a.axtcap', '--from', '1', '--to', '2']), {
    file: 'a.axtcap',
    from: '1',
    to: '2',
    out: 'a-slice.axtcap',
    force: false,
  });
  assert.throws(() => parseCommand(['a.axtcap', '--from', '1']), /Usage/);
});

test('slice-capture writes the part of a recording in the window', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'cap-a.axtcap');
  writeFileSync(
    file,
    [
      `${JSON.stringify({
        format: 2,
        device: 'tlink-direct',
        baud: 9600,
        splits: 0,
        capturedAt: new Date(START).toISOString(),
      })}\n`,
      captureLine({ t: 10_000, b: new Uint8Array([65]) }),
      captureLine({ t: 60_000, m: { kind: 'note', text: 'second session' } }),
      captureLine({ t: 70_000, b: new Uint8Array([66]) }),
      captureLine({ t: 200_000, b: new Uint8Array([67]) }),
    ].join(''),
  );
  const command = parseCommand([file, '--from', '1:00', '--to', '120']);
  const done = slice(command);
  assert.equal(done.out, path.join(dir, 'cap-a-slice.axtcap'));
  assert.equal(done.lines, 2);
  const capture = parseCapture(readFileSync(done.out, 'utf8'));
  assert.equal(capture.header.capturedAt, '2026-12-16T09:01:00.000Z');
  assert.deepEqual(
    capture.markers.map((m) => m.t),
    [0],
  );
  assert.deepEqual(
    capture.chunks.map((c) => c.t),
    [10_000],
  );
  assert.throws(() => slice(command), /exists/);
  assert.throws(() => slice({ ...command, from: '120', to: '60', force: true }), /after/);
});
