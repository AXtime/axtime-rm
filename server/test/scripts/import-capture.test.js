// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import {
  CAPTURED_PREFIX,
  FIXTURES,
  importCapture,
  makeFixture,
  parseCommand,
} from '../../../scripts/import-capture.js';
import { captureLine, parseCapture } from '../../src/hardware/capture.js';
import { captureProblems } from '../helpers/captureTruth.js';
import { tempDir } from '../helpers/tmp.js';

const bytes = (/** @type {string} */ s) => new Uint8Array(Buffer.from(s, 'latin1'));

/** A guided TLink recording as the timer test writes it. */
function recording({ device = 'tlink-direct', notes = 'club practice' } = {}) {
  const header = {
    format: 2,
    device,
    baud: 9600,
    splits: 0,
    capturedAt: '2026-12-16T09:00:00.000Z',
    notes,
    kit: '3.0.0-test',
    usb: { path: '/dev/cu.usbserial-A10KXYZ', vendorId: '0403', productId: '6001' },
  };
  return [
    JSON.stringify(header),
    captureLine({
      t: 1_000,
      m: { kind: 'step', phase: 'begin', script: 'basics', step: 'one-car' },
    }),
    captureLine({ t: 2_000, b: bytes('A000100000\r') }),
    captureLine({ t: 47_000, b: bytes('B0001452') }),
    captureLine({ t: 47_010, b: bytes('23\r') }),
    captureLine({
      t: 48_000,
      m: { kind: 'step', phase: 'end', script: 'basics', step: 'one-car', outcome: 'done' },
    }),
    captureLine({ t: 49_000, m: { kind: 'note', text: 'the start eye was in the sun' } }),
  ]
    .map((line) => line.trimEnd())
    .join('\n')
    .concat('\n');
}

test('import-capture reads its arguments', () => {
  assert.deepEqual(parseCommand(['a.zip', '--name', 'farmtek-ten-runs']), {
    input: 'a.zip',
    name: 'farmtek-ten-runs',
    device: undefined,
    out: FIXTURES,
    force: false,
    dryRun: false,
  });
  assert.equal(
    parseCommand(['a', '--name', 'x', '--device', 'tlink-direct']).device,
    'tlink-direct',
  );
  assert.throws(() => parseCommand(['a.zip']), /Usage/);
  assert.throws(() => parseCommand(['a.zip', '--name', 'Ten Runs']), /dashes/);
  assert.throws(() => parseCommand(['a.zip', '--name', 'x', '--device', 'farmtek']), /--device/);
});

test('a zip from the timer test becomes a captured fixture with a draft truth', (t) => {
  const dir = tempDir(t);
  const zip = path.join(dir, 'timer-test.zip');
  writeFileSync(
    zip,
    zipSync({
      'README.txt': strToU8('terms'),
      'cap-20261216-090000-tlink-direct.axtcap': strToU8(recording()),
      'cap-20261216-090000-tlink-direct.truth.json': strToU8('{"events":[]}'),
    }),
  );
  const out = path.join(dir, 'fixtures');
  /** @type {string[]} */
  const log = [];
  const command = { input: zip, name: 'one-car', out, force: false, dryRun: false };
  const files = importCapture(command, { log: (line) => log.push(line) });
  const base = path.join(out, 'tlink-direct', `${CAPTURED_PREFIX}one-car`);
  assert.deepEqual(files, [`${base}.axtcap`, `${base}.truth.json`]);

  const text = readFileSync(`${base}.axtcap`, 'utf8');
  const header = parseCapture(text).header;
  assert.equal(header.derived, false);
  assert.deepEqual(header.usb, { vendorId: '0403', productId: '6001' }, 'no port path');
  const truth = JSON.parse(readFileSync(`${base}.truth.json`, 'utf8'));
  // Built again from the capture, not taken from the zip.
  assert.deepEqual(truth.events, [
    { type: 'start' },
    { type: 'finish', rawMs: 45_223, splits: [] },
  ]);
  assert.equal(truth.draft, true);
  assert.equal(truth.steps[0].verdict, 'matched');
  assert.ok(log.some((line) => line.includes('note: the start eye was in the sun')));
  assert.ok(log.some((line) => line.includes('notes: club practice')));

  // The truth test holds once a developer has checked the draft.
  assert.match(captureProblems(text, truth).join('\n'), /still a draft/);
  assert.deepEqual(captureProblems(text, { ...truth, draft: false }), []);
  const wrong = {
    ...truth,
    draft: false,
    events: [{ type: 'start' }, { type: 'finish', rawMs: 45_224, splits: [] }],
  };
  assert.match(captureProblems(text, wrong).join('\n'), /from event 2/);

  assert.throws(() => importCapture(command, { log: () => {} }), /exists/);
  importCapture({ ...command, force: true }, { log: () => {} });
});

test('a dry run writes nothing; several recordings get numbered names', (t) => {
  const dir = tempDir(t);
  const folder = path.join(dir, 'event-day');
  mkdirSync(folder);
  writeFileSync(path.join(folder, 'hw-1.axtcap'), recording());
  writeFileSync(path.join(folder, 'hw-2.axtcap'), recording());
  writeFileSync(path.join(folder, 'event-day.truth.json'), '{}');
  const out = path.join(dir, 'fixtures');
  const command = { input: folder, name: 'event-day', out, force: false, dryRun: true };
  const files = importCapture(command, { log: () => {} });
  assert.deepEqual(
    files.map((f) => path.basename(f)),
    [
      'captured-event-day-1.axtcap',
      'captured-event-day-1.truth.json',
      'captured-event-day-2.axtcap',
      'captured-event-day-2.truth.json',
    ],
  );
  assert.equal(existsSync(out), false);
  assert.throws(
    () => importCapture({ ...command, input: path.join(dir, 'nothing') }, { log: () => {} }),
    /ENOENT/,
  );
  writeFileSync(path.join(dir, 'empty.zip'), zipSync({ 'README.txt': strToU8('x') }));
  assert.throws(
    () => importCapture({ ...command, input: path.join(dir, 'empty.zip') }, { log: () => {} }),
    /No \.axtcap/,
  );
});

test('a recording with no timer type needs --device', () => {
  const raw = recording({ device: /** @type {any} */ (null) });
  assert.throws(() => makeFixture(raw), /--device/);
  assert.equal(makeFixture(raw, { device: 'tlink-direct' }).header.device, 'tlink-direct');
});

test('a port closed mid-frame starts over, and the reads can be split any way', () => {
  const text = [
    JSON.stringify({
      format: 2,
      device: 'tlink-direct',
      baud: 9600,
      splits: 0,
      capturedAt: '2026-12-16T09:00:00.000Z',
    }),
    captureLine({ t: 1_000, b: bytes('A000100000\rB00') }),
    captureLine({ t: 1_500, m: { kind: 'port', state: 'closed' } }),
    captureLine({ t: 2_500, m: { kind: 'port', state: 'open' } }),
    captureLine({ t: 3_000, b: bytes('A000200000\r') }),
    captureLine({ t: 13_000, b: bytes('B000210000\r') }),
  ]
    .map((line) => line.trimEnd())
    .join('\n');
  const { axtcap, truth } = makeFixture(text);
  assert.deepEqual(truth.events, [
    { type: 'start' },
    { type: 'start' },
    { type: 'finish', rawMs: 10_000, splits: [] },
  ]);
  assert.deepEqual(captureProblems(axtcap, { ...truth, draft: false }), []);
});
