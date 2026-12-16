// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  cString,
  derivedCaptures,
  pageHeader,
  renderAll,
  scenarioFromCapture,
  scenariosHeader,
  TOOL_DIR,
} from '../../../scripts/build-fake-timer.js';
import { parseCapture } from '../../src/hardware/capture.js';

test('the fake timer firmware files are up to date (run node scripts/build-fake-timer.js)', () => {
  for (const [name, text] of renderAll()) {
    assert.equal(readFileSync(path.join(TOOL_DIR, name), 'utf8'), text, `${name} is stale`);
  }
});

test('every derived fixture is built into the firmware, with all its bytes in order', () => {
  const files = derivedCaptures();
  assert.ok(files.length >= 14);
  const header = readFileSync(path.join(TOOL_DIR, 'fake_timer/scenarios.h'), 'utf8');
  for (const file of files) {
    const s = scenarioFromCapture(readFileSync(file, 'utf8'), file);
    assert.ok(header.includes(cString(s.name)), `${s.name} missing`);
  }
  // The blob of one scenario is the capture's reads joined, read back out of the header.
  const file = files.find((f) =>
    f.endsWith(path.join('jacircuits-chrono', 'derived-ten-runs.axtcap')),
  );
  assert.ok(file);
  const { chunks } = parseCapture(readFileSync(file, 'utf8'));
  const index = files.indexOf(file);
  const blob = header
    .split(`SCENARIO_${index}_BYTES[] = {`)[1]
    .split('};')[0]
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean)
    .map(Number);
  assert.deepEqual(
    blob,
    chunks.flatMap((c) => [...c.bytes]),
  );
});

test('scenario names drop the derived- prefix and keep the device', () => {
  const text = [
    JSON.stringify({ device: 'tlink-direct', baud: 19200, splits: 0, capturedAt: null }),
    JSON.stringify({ t: 5, b: Buffer.from('B000000002\r').toString('base64') }),
    JSON.stringify({ t: 1, b: Buffer.from('A000000001\r').toString('base64') }),
    JSON.stringify({ t: 3, m: { kind: 'note', text: 'ignored' } }),
  ].join('\n');
  const s = scenarioFromCapture(text, '/x/cap-club.axtcap');
  assert.equal(s.name, 'tlink-direct/cap-club');
  assert.equal(s.baud, 19200);
  assert.deepEqual(
    s.chunks.map((c) => c.t),
    [1, 5],
  );
  const header = scenariosHeader([s]);
  assert.match(header, /Device::TLink, 0, 19200/);
  assert.match(header, /\{1, 0, 11\}, \{5, 11, 11\}/);
  assert.equal(scenarioFromCapture(text, 'derived-x.axtcap').name, 'tlink-direct/x');
  assert.throws(() => scenarioFromCapture(text.split('\n')[0], 'empty.axtcap'), /no bytes/);
});

test('C strings escape quotes, backslashes and non-ASCII', () => {
  assert.equal(cString('a "b" \\ c'), '"a \\"b\\" \\\\ c"');
  assert.equal(cString('A–G é'), '"A-G ?"');
  assert.equal(cString('what??!'), '"what?""?!"');
});

test('the page must not contain the raw string delimiter', () => {
  assert.throws(() => pageHeader('<p>)PAGE"</p>'), /delimiter/);
  assert.match(pageHeader('<p>hi</p>'), /R"PAGE\(<p>hi<\/p>\)PAGE"/);
});
