// SPDX-License-Identifier: AGPL-3.0-only

// Cuts a long timer recording down to the part a fixture needs (P5.9, part 4): an event day's
// recording to one session, or a timer test to one script. Keeps the reads, the bytes RM sent
// and the markers inside the window, with times counted from its start.
//   node scripts/slice-capture.js <file.axtcap> --from <time> --to <time> [--out <file>]
// A time is seconds into the recording (90, 90.5), minutes and seconds (1:30), or a clock time
// with a date (2026-12-16T09:30:00Z). The slice goes to <file>-slice.axtcap unless --out says
// otherwise. Then: node scripts/import-capture.js <slice> --name <scenario>.

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { sliceCapture } from '../server/src/hardware/capture.js';

/**
 * A time from the command line as epoch ms.
 * @param {string} text
 * @param {number} startMs when the recording started
 */
export function parseTime(text, startMs) {
  const value = text.trim();
  const clock = /^(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(value);
  if (clock) return startMs + Math.round((Number(clock[1]) * 60 + Number(clock[2])) * 1000);
  if (/^\d+(\.\d+)?$/.test(value)) return startMs + Math.round(Number(value) * 1000);
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    const at = Date.parse(value);
    if (Number.isFinite(at)) return at;
  }
  throw new Error(
    `Not a time: "${text}". Use seconds (90), minutes:seconds (1:30) or a date and time.`,
  );
}

/** @param {string[]} argv */
export function parseCommand(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      from: { type: 'string' },
      to: { type: 'string' },
      out: { type: 'string' },
      force: { type: 'boolean', default: false },
    },
  });
  const [file] = positionals;
  if (!file || values.from === undefined || values.to === undefined) {
    throw new Error(
      'Usage: slice-capture.js <file.axtcap> --from <time> --to <time> [--out <file>] [--force]',
    );
  }
  return {
    file,
    from: values.from,
    to: values.to,
    out: values.out ?? `${file.replace(/\.axtcap$/, '')}-slice.axtcap`,
    force: values.force,
  };
}

/**
 * @param {ReturnType<typeof parseCommand>} command
 * @returns {{ out: string, from: number, to: number, lines: number }}
 */
export function slice(command) {
  const text = readFileSync(command.file, 'utf8');
  const startMs = Date.parse(JSON.parse(text.slice(0, text.indexOf('\n'))).capturedAt);
  if (!Number.isFinite(startMs)) throw new Error('The recording has no start time (capturedAt).');
  const from = parseTime(command.from, startMs);
  const to = parseTime(command.to, startMs);
  if (to <= from) throw new Error('--to must come after --from.');
  const out = sliceCapture(text, path.basename(command.file), { from, to });
  try {
    // 'wx' refuses a file that exists in the write itself, with no gap after a check.
    writeFileSync(command.out, out, { flag: command.force ? 'w' : 'wx' });
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'EEXIST') {
      throw new Error(`${command.out} exists. Give another --out, or --force to replace it.`);
    }
    throw err;
  }
  return { out: command.out, from, to, lines: out.trimEnd().split('\n').length - 1 };
}

if (import.meta.main) {
  try {
    const done = slice(parseCommand(process.argv.slice(2)));
    console.log(
      `${done.out}: ${done.lines} entries from ${new Date(done.from).toISOString()} to ${new Date(done.to).toISOString()}`,
    );
  } catch (err) {
    console.error(/** @type {Error} */ (err).message);
    process.exitCode = 1;
  }
}
