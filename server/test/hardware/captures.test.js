// SPDX-License-Identifier: AGPL-3.0-only

// Every real capture fixture (`captured-*`, from scripts/import-capture.js) decodes to the events
// its truth states, however the reads are split (phase 5 test plan, section 4; P5.9 part 4). The
// derived fixtures are checked by fixtures.test.js against their scenarios.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { CAPTURED_PREFIX, FIXTURES } from '../../../scripts/import-capture.js';
import { DEVICES } from '../../src/hardware/framing.js';
import { captureProblems } from '../helpers/captureTruth.js';

const captured = DEVICES.flatMap((device) =>
  readdirSync(path.join(FIXTURES, device))
    .filter((name) => name.startsWith(CAPTURED_PREFIX) && name.endsWith('.axtcap'))
    .map((name) => ({ device, name, file: path.join(FIXTURES, device, name) })),
);

for (const { device, name, file } of captured) {
  test(`${device}/${name} decodes to its truth`, () => {
    const truthFile = file.replace(/\.axtcap$/, '.truth.json');
    const truth = JSON.parse(readFileSync(truthFile, 'utf8'));
    assert.deepEqual(captureProblems(readFileSync(file, 'utf8'), truth), []);
  });
}
