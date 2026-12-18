// SPDX-License-Identifier: AGPL-3.0-only

// Turns an anonymized event-day recording into a test fixture (phase-17 P17.7). Takes the file
// from Download anonymized on the event page (or scripts/make-demo-recording.js), checks it is
// anonymized (the manifest says so and every name, contact detail and note in it is a made-up
// or empty one), replays it on this RM, and writes
// server/test/fixtures/recordings/<name>.axtrec, which server/test/recordings.test.js replays.
//   node scripts/import-recording.js <file.axtrec> --name <scenario> [--refresh] [--out <folder>]
// --refresh replaces a fixture of that name (a new recording of the same scenario).
//
// Only an anonymized recording may become a fixture (AGENTS.md §2.10). Still open it and look:
// the check knows names RM stores, not a name someone typed into a free-text field it keeps.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  formatReport,
  readRecording,
  replayRecording,
} from '../server/src/replay/replayRecording.js';
import { checkAnonymized } from '../server/src/services/recordingExport.js';

export const FIXTURES = fileURLToPath(
  new URL('../server/test/fixtures/recordings/', import.meta.url),
);
/** Fixtures are kept in the repository: a recording far bigger than this isn't a good one. */
export const MAX_FIXTURE_BYTES = 2 * 1024 * 1024;

/**
 * @param {string[]} argv
 * @returns {{ input: string, name: string, refresh: boolean, out: string }}
 */
export function parseCommand(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      name: { type: 'string' },
      refresh: { type: 'boolean', default: false },
      out: { type: 'string', default: FIXTURES },
    },
  });
  if (positionals.length !== 1) throw new Error('Give one recording (.axtrec).');
  const name = String(values.name ?? '');
  if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(name)) {
    throw new Error('--name: lower-case letters, digits and dashes, like demo-day.');
  }
  return { input: positionals[0], name, refresh: values.refresh === true, out: String(values.out) };
}

/**
 * Checks and writes one fixture.
 * @param {{ input: string, name: string, refresh: boolean, out: string }} command
 * @returns {Promise<{ file: string, inputs: number, bytes: number }>}
 * @throws {Error} With what is wrong; nothing is written.
 */
export async function importRecording({ input, name, refresh, out }) {
  // Read once and judge those bytes (no stat first: the file could change in between).
  const bytes = new Uint8Array(readFileSync(input));
  if (bytes.length > MAX_FIXTURE_BYTES) {
    throw new Error(
      `${input} is ${bytes.length} bytes; a fixture is at most ${MAX_FIXTURE_BYTES}. Use a shorter day.`,
    );
  }
  const file = path.join(out, `${name}.axtrec`);
  const problems = checkAnonymized(bytes);
  if (problems.length > 0) {
    throw new Error(`Not imported:\n- ${problems.slice(0, 20).join('\n- ')}`);
  }
  const { inputs } = readRecording(bytes);
  const report = await replayRecording(bytes);
  if (report.result !== 'same') {
    throw new Error(`It doesn't replay the same on this RM:\n${formatReport(report)}`);
  }
  mkdirSync(out, { recursive: true });
  try {
    // Without --refresh, the write itself refuses a fixture already there.
    writeFileSync(file, bytes, { flag: refresh ? 'w' : 'wx' });
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'EEXIST') {
      throw new Error(`${file} exists: pass --refresh to replace it.`);
    }
    throw err;
  }
  return { file, inputs: inputs.length, bytes: bytes.length };
}

if (import.meta.main) {
  try {
    const done = await importRecording(parseCommand(process.argv.slice(2)));
    console.log(
      `Wrote ${done.file} (${done.inputs} inputs, ${done.bytes} bytes); it replays the same.`,
    );
  } catch (err) {
    console.error(/** @type {Error} */ (err).message);
    process.exitCode = 1;
  }
}
