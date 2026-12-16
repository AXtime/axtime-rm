// SPDX-License-Identifier: AGPL-3.0-only

// Turns a club's timer recording into a test fixture (P5.9, part 4). Takes the zip from Download
// or Send to AXti.me (a timer test or an event day), a folder holding its files, or one .axtcap,
// and writes server/test/fixtures/hardware/<device>/captured-<name>.axtcap with a draft
// .truth.json beside it: every event RM decodes and each guided step with its verdict.
//   node scripts/import-capture.js <zip | folder | file.axtcap> --name <scenario>
//     [--device <type>] [--out <fixtures folder>] [--force] [--dry-run]
// --device sets the timer type of a recording made with "just show the bytes" (once a parser
// reads it). Cut a long recording first with scripts/slice-capture.js.
//
// The draft truth is what RM reads today, so it proves nothing yet: check the steps it lists
// (mismatches, notes, display readings) against what the club says happened, correct the events,
// then set "draft" to false. server/test/hardware/captures.test.js fails while a draft is left.
// The script prints every note typed during the test: make sure none holds a name or other
// personal detail before committing (AGENTS.md §2.10).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { strFromU8, unzipSync } from 'fflate';
import { buildTruth, judgeCapture } from '../server/src/domain/captureKit/judge.js';
import { parseCapture } from '../server/src/hardware/capture.js';
import { DEVICES } from '../server/src/hardware/framing.js';
import { decodeTimeline } from '../server/src/hardware/timeline.js';

export const FIXTURES = fileURLToPath(
  new URL('../server/test/fixtures/hardware/', import.meta.url),
);
/** Fixture files this script writes start with this, as the derived ones start with `derived-`. */
export const CAPTURED_PREFIX = 'captured-';
/** A zip from RM is at most 5 MB (live's limit); a recording far bigger than this isn't one. */
const MAX_INPUT_BYTES = 64 * 1024 * 1024;

/**
 * @typedef {object} ImportCommand
 * @property {string} input a zip, a folder or one .axtcap
 * @property {string} name the scenario, in the fixture's file name
 * @property {import('../server/src/hardware/framing.js').Device} [device] for a raw recording
 * @property {string} out the fixtures folder
 * @property {boolean} force replace fixtures that exist
 * @property {boolean} dryRun
 */

/**
 * @param {string[]} argv
 * @returns {ImportCommand}
 */
export function parseCommand(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      name: { type: 'string' },
      device: { type: 'string' },
      out: { type: 'string', default: FIXTURES },
      force: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const usage =
    'Usage: import-capture.js <zip | folder | file.axtcap> --name <scenario> [--device <type>] [--out <folder>] [--force] [--dry-run]';
  const [input] = positionals;
  if (!input || !values.name) throw new Error(usage);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(values.name)) {
    throw new Error('--name is lower-case words joined by dashes, like farmtek-ten-runs');
  }
  if (values.device !== undefined && !DEVICES.includes(/** @type {any} */ (values.device))) {
    throw new Error(`--device is one of ${DEVICES.join(', ')}`);
  }
  return {
    input,
    name: values.name,
    device: /** @type {import('../server/src/hardware/framing.js').Device | undefined} */ (
      values.device
    ),
    out: values.out,
    force: values.force,
    dryRun: values['dry-run'],
  };
}

/**
 * The recordings in what was given, by file name: each `.axtcap` with its text, in name order.
 * Other files (README, report, the zip's truth) are left: the truth is built again from the
 * capture, so it always matches the file and today's parser.
 * @param {string} input
 * @returns {{ name: string, text: string }[]}
 */
export function readInput(input) {
  /** @type {{ name: string, text: string }[]} */
  const found = [];
  // Read first and fall back to a folder, rather than stat then read (the path could change
  // between the two).
  /** @type {Buffer | null} */
  let whole = null;
  try {
    whole = readFileSync(input);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'EISDIR') throw err;
  }
  if (whole === null) {
    for (const name of readdirSync(input).sort()) {
      if (name.endsWith('.axtcap')) {
        // Read, then check what was read: a size checked first could change before the read.
        const bytes = readFileSync(path.join(input, name));
        if (bytes.length > MAX_INPUT_BYTES)
          throw new Error(`${name} is too big to be a recording.`);
        found.push({ name, text: bytes.toString('utf8') });
      }
    }
  } else {
    const bytes = whole;
    if (bytes.length > MAX_INPUT_BYTES) throw new Error(`${input} is too big to be a recording.`);
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
      const files = unzipSync(bytes, {
        filter: (f) => {
          if (!f.name.endsWith('.axtcap')) return false;
          if (f.originalSize > MAX_INPUT_BYTES)
            throw new Error(`${f.name} is too big to be a recording.`);
          return true;
        },
      });
      for (const name of Object.keys(files).sort()) {
        // Only the file name: a zip entry's folders are never trusted.
        found.push({ name: path.basename(name), text: strFromU8(files[name]) });
      }
    } else {
      found.push({ name: path.basename(input), text: bytes.toString('utf8') });
    }
  }
  if (found.length === 0) throw new Error(`No .axtcap recording in ${input}.`);
  return found;
}

/**
 * The fixture for one recording: its text with the header cleaned (the timer type set if asked,
 * the port's path left out, since a Mac names the port after the adapter's serial number), and
 * a draft truth built from it.
 * @param {string} text
 * @param {{ device?: import('../server/src/hardware/framing.js').Device }} [options]
 */
export function makeFixture(text, { device } = {}) {
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  const header = JSON.parse(lines[0]);
  if (device) header.device = device;
  if (!header.device) {
    throw new Error(
      'This recording has no timer type ("just show the bytes"). Give --device once a parser reads what it sent.',
    );
  }
  header.derived = false;
  if (header.usb && typeof header.usb === 'object') {
    const { path: _path, ...usb } = header.usb;
    header.usb = usb;
  }
  const axtcap = `${[JSON.stringify(header), ...lines.slice(1)].join('\n')}\n`;
  const capture = parseCapture(axtcap);
  const timeline = decodeTimeline(capture);
  const steps = judgeCapture(capture, timeline);
  const truth = {
    ...buildTruth(capture, timeline, steps),
    source:
      'A real timer, recorded by a club with the AXti.me RM timer test or on an event day, imported with scripts/import-capture.js.',
  };
  /** Everything a person typed, to check for personal details. */
  const typed = [
    ...(header.notes ? [`notes: ${header.notes}`] : []),
    ...capture.markers.flatMap(({ marker }) => {
      if (marker.kind === 'note') return [`note: ${marker.text}`];
      if (marker.kind === 'step' && marker.note) return [`step note: ${marker.note}`];
      const button = /** @type {{ label?: string, display?: string } | undefined} */ (
        marker.button
      );
      return button ? [`button: ${button.label ?? ''} ${button.display ?? ''}`.trim()] : [];
    }),
  ];
  return { axtcap, truth, header, capture, timeline, steps, typed };
}

/**
 * Writes a file, refusing to replace one unless `force` (checked by the write itself, so nothing
 * can slip in between a check and the write).
 * @param {string} file
 * @param {string} text
 * @param {boolean} force
 */
function writeNew(file, text, force) {
  try {
    writeFileSync(file, text, { flag: force ? 'w' : 'wx' });
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'EEXIST') {
      throw new Error(`${file} exists. Choose another --name, or --force to replace it.`);
    }
    throw err;
  }
}

/**
 * Writes the fixtures for every recording given. Refuses to replace a fixture unless `force`.
 * @param {ImportCommand} command
 * @param {{ log?: (line: string) => void }} [io]
 * @returns {string[]} the files written (or that would be, with dryRun)
 */
export function importCapture(command, { log = console.log } = {}) {
  const recordings = readInput(command.input);
  const written = [];
  for (const [i, recording] of recordings.entries()) {
    const fixture = makeFixture(recording.text, { device: command.device });
    const base = `${CAPTURED_PREFIX}${command.name}${recordings.length > 1 ? `-${i + 1}` : ''}`;
    const dir = path.join(command.out, fixture.header.device);
    const files = [path.join(dir, `${base}.axtcap`), path.join(dir, `${base}.truth.json`)];
    const mismatched = fixture.steps.filter((s) => s.verdict === 'mismatch');
    log(`${recording.name} → ${path.join(fixture.header.device, base)}.axtcap`);
    log(
      `  ${fixture.capture.chunks.length} reads, ${fixture.truth.events.length} events, ${fixture.steps.length} steps (${mismatched.length} not as expected)`,
    );
    for (const step of mismatched) log(`  check ${step.script} / ${step.step}`);
    if (fixture.typed.length) {
      log('  Typed during the test (make sure none holds a name or other personal detail):');
      for (const line of fixture.typed) log(`    ${line}`);
    }
    if (!command.dryRun) {
      mkdirSync(dir, { recursive: true });
      writeNew(files[0], fixture.axtcap, command.force);
      writeNew(files[1], `${JSON.stringify(fixture.truth, null, 2)}\n`, command.force);
    }
    written.push(...files);
  }
  log(
    command.dryRun
      ? 'Dry run: nothing written.'
      : 'Now check each draft truth, correct it, and set "draft" to false.',
  );
  return written;
}

if (import.meta.main) {
  try {
    importCapture(parseCommand(process.argv.slice(2)));
  } catch (err) {
    console.error(/** @type {Error} */ (err).message);
    process.exitCode = 1;
  }
}
