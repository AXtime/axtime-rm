// SPDX-License-Identifier: AGPL-3.0-only

// `axtime replay <file.axtrec>` (phase-17 P17.4): replays an event-day recording on a throwaway
// copy and says whether this RM gets the same results. Nothing touches the data folder.

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { formatReport, readRecording, replayRecording } from '../replay/replayRecording.js';

/**
 * Reads `--until`: an input number (`57`), or a time of day on the recording's day (`10:14`).
 * @param {string | undefined} text
 * @param {string} date The recording's day, `YYYY-MM-DD`.
 * @returns {{ until?: number, untilAt?: number } | null} Null when it can't be read.
 */
export function parseUntil(text, date) {
  if (text === undefined) return {};
  if (/^\d+$/.test(text)) return { until: Number(text) };
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [h, min, sec = '0'] = m.slice(1);
  if (Number(h) > 23 || Number(min) > 59 || Number(sec) > 59) return null;
  // A time on the clock of this computer, like the times the event page shows.
  const at = new Date(`${date}T${h.padStart(2, '0')}:${min}:${sec.padStart(2, '0')}`).getTime();
  // To the end of that minute (or second), so `--until 10:14` takes inputs at 10:14:30.
  return { untilAt: at + (m[3] === undefined ? 59_999 : 999) };
}

/**
 * Reads `--speed`: instant (the default), or how many times real speed.
 * @param {string | undefined} text
 * @returns {number | null}
 */
export function parseSpeed(text) {
  if (text === undefined || text === 'instant') return 0;
  const n = Number(text);
  return Number.isFinite(n) && n > 0 && n <= 100 ? n : null;
}

/**
 * @param {{ cwd: string, file: string, until?: string, speed?: string, serve: boolean,
 *   report?: string, out: (text: string) => void }} options
 * @returns {Promise<{ ok: boolean, message: string, close?: () => Promise<void> }>}
 */
export async function replayFile({ cwd, file, until, speed, serve, report, out }) {
  const full = path.resolve(cwd, file);
  let manifest;
  try {
    manifest = readRecording(full).manifest;
  } catch (err) {
    return { ok: false, message: `Could not read ${file}: ${/** @type {Error} */ (err).message}` };
  }
  const stop = parseUntil(until, String(manifest.date ?? ''));
  if (!stop) return { ok: false, message: '--until takes an input number or a time like 10:14' };
  const pace = parseSpeed(speed);
  if (pace === null)
    return { ok: false, message: '--speed takes instant, or a number like 1 or 5' };

  out(
    `Replaying event ${manifest.eventId} (${manifest.date ?? 'unknown day'}), recorded by RM ${manifest.rmVersion ?? '?'}…`,
  );
  const result = await replayRecording(full, { ...stop, speed: pace, serve });
  if (report) {
    const { close: _close, url: _url, signIn: _signIn, ...plain } = result;
    writeFileSync(path.resolve(cwd, report), `${JSON.stringify(plain, null, 2)}\n`);
  }
  const lines = [formatReport(result)];
  if (report) lines.push(`Report written to ${report}`);
  if (serve && result.url && result.signIn) {
    lines.push(
      '',
      `The replayed day is running at ${result.url}`,
      `Sign in as ${result.signIn.username}, password ${result.signIn.password}`,
      'Press Ctrl+C to stop; the copy is thrown away.',
    );
  }
  return { ok: result.result === 'same', message: lines.join('\n'), close: result.close };
}
