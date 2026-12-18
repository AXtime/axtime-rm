// SPDX-License-Identifier: AGPL-3.0-only

// Event-day recordings as tests (phase-17 P17.7): every fixture in fixtures/recordings/ is a
// recorded day, anonymized; this RM must replay it and reach the same results at every
// checkpoint. A failure prints the replay's report: the first input whose results differ and
// what changed. If the change is intended (a scoring fix), say so in KNOWN_DIFFERENCES.md and
// the PR, and record the scenario again (scripts/import-recording.js --refresh).

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatReport, replayRecording } from '../src/replay/replayRecording.js';
import { checkAnonymized } from '../src/services/recordingExport.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/recordings/', import.meta.url));
const files = readdirSync(FIXTURES).filter((f) => f.endsWith('.axtrec'));

test('there is at least one recording fixture', () => {
  assert.ok(files.length > 0);
});

for (const name of files) {
  test(`recording ${name} is anonymized and replays the same`, async () => {
    const bytes = new Uint8Array(readFileSync(path.join(FIXTURES, name)));
    assert.deepEqual(checkAnonymized(bytes), []);
    const report = await replayRecording(bytes);
    assert.equal(report.result, 'same', formatReport(report));
  });
}
