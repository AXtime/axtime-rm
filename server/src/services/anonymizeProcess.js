// SPDX-License-Identifier: AGPL-3.0-only

// Anonymizing an event-day recording in a helper process (phase-17 P17.6): rewriting a big
// club's `start.db` and searching it takes long enough that, on the server's own thread, it would
// hold up timer frames and screens mid-event. So it runs as the same program with the hidden
// `anonymize-recording <in> <out>` command (worker threads can't load our modules inside the
// single executable; see usb/writerProcess.js), one at a time.

import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isSea } from 'node:sea';
import { fileURLToPath } from 'node:url';
import { anonymizeRecording, LeakError } from './recordingExport.js';

export const ANONYMIZE_COMMAND = 'anonymize-recording';
const CLI = fileURLToPath(new URL('../cli.js', import.meta.url));

/** Exit codes of the helper. */
const EXIT_LEAK = 3;
const EXIT_FAILED = 4;

/** The anonymized copy couldn't be made; the message says why, never with personal values. */
export class AnonymizeError extends Error {
  /** @param {string} message @param {boolean} leak */
  constructor(message, leak) {
    super(message);
    this.name = 'AnonymizeError';
    this.leak = leak;
  }
}

/** Anonymizing in turn: at most one helper runs. */
let queue = Promise.resolve();

/**
 * The anonymized copy of a recording, made in a helper process.
 * @param {Uint8Array} bytes A `.axtrec`.
 * @returns {Promise<Uint8Array>}
 * @throws {AnonymizeError}
 */
export function anonymizeInHelper(bytes) {
  const run = queue.then(() => runHelper(bytes));
  queue = run.then(
    () => {},
    () => {},
  );
  return run;
}

/**
 * Files go through the disk with promises, so a big recording's copy doesn't hold up the server.
 * @param {Uint8Array} bytes
 * @returns {Promise<Uint8Array>}
 */
async function runHelper(bytes) {
  const dir = await mkdtemp(path.join(tmpdir(), 'axtime-anonymize-'));
  const input = path.join(dir, 'in.axtrec');
  const output = path.join(dir, 'out.axtrec');
  try {
    await writeFile(input, bytes);
    const { code, said } = await new Promise((resolve, reject) => {
      const args = isSea()
        ? [ANONYMIZE_COMMAND, input, output]
        : [CLI, ANONYMIZE_COMMAND, input, output];
      const child = spawn(process.execPath, args, {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += chunk;
      });
      child.on('error', (err) => {
        reject(new AnonymizeError(`The anonymized copy couldn’t be made: ${err.message}`, false));
      });
      child.on('close', (exitCode) => resolve({ code: exitCode, said: out }));
    });
    if (code === 0) return new Uint8Array(await readFile(output));
    let message = '';
    try {
      message = String(JSON.parse(said.trim().split('\n').at(-1) ?? '{}').message ?? '');
    } catch {
      // Nothing readable: the generic message below.
    }
    throw new AnonymizeError(
      message || `The anonymized copy couldn’t be made (the helper stopped with ${code}).`,
      code === EXIT_LEAK,
    );
  } catch (err) {
    if (err instanceof AnonymizeError) throw err;
    throw new AnonymizeError(
      `The anonymized copy couldn’t be made: ${/** @type {Error} */ (err).message}`,
      false,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The helper's side: `axtime anonymize-recording <in> <out>`. Prints one JSON line with a message
 * a person can read when it can't.
 * @param {string} input
 * @param {string} output
 * @returns {number} The exit code.
 */
export function runAnonymizeCommand(input, output) {
  try {
    writeFileSync(output, anonymizeRecording(new Uint8Array(readFileSync(input))));
    return 0;
  } catch (err) {
    const leak = err instanceof LeakError;
    const message = leak
      ? /** @type {Error} */ (err).message
      : `The anonymized copy couldn’t be made: ${/** @type {Error} */ (err).message}`;
    process.stdout.write(`${JSON.stringify({ message })}\n`);
    return leak ? EXIT_LEAK : EXIT_FAILED;
  }
}
