// SPDX-License-Identifier: AGPL-3.0-only

// Capture files (`.axtcap`, phase 5): JSON Lines. The first line is a header
// ({ device, baud, splits, capturedAt, notes, derived? }); each further line is one serial read,
// { t: ms since the capture started, b: base64 bytes }. Pure: callers read and write the file.
//
// Format 2 (P5.9, the timer capture kit) adds, between the reads:
// - markers { t, m: { kind, ... } }: what the person did and said (a step began or ended, a
//   note, a time read off the timer's display, a button pressed),
// - writes { t, o: base64 }: bytes RM sent to the port (the RA6X80 scoreboard test),
// and more header fields (format, kit, rmVersion, os, arch, usb, console, firmware). A format 1
// file is a format 2 file with no markers and no writes, so one parser reads both.

import { DEVICES } from './framing.js';

export const CAPTURE_FORMAT = 2;

/**
 * @typedef {object} CaptureHeader
 * @property {import('./framing.js').Device} device
 * @property {number} baud
 * @property {number} splits
 * @property {string | null} capturedAt
 * @property {string} [notes]
 * @property {boolean} [derived] true when built from rm's formats rather than recorded
 * @property {number} [format] 2 for files the capture kit writes; absent in format 1
 * @property {string} [kit] the capture kit's version (the RM version that wrote it)
 * @property {string} [os] `process.platform` of the computer that recorded it
 * @property {string} [arch]
 * @property {{ path?: string, vendorId?: string, productId?: string, manufacturer?: string }} [usb]
 *   the port it was read from (never a serial number)
 * @property {{ id?: string, modeId?: string, brand?: string, model?: string, mode?: string, firmware?: string, adapter?: string }} [console]
 *   what the person said about their timer (`id` and `modeId` from the console catalogue)
 *
 * @typedef {{ kind: string, [key: string]: unknown }} CaptureMarker
 *
 * @typedef {object} Capture
 * @property {CaptureHeader} header
 * @property {{ t: number, bytes: Uint8Array }[]} chunks what the timer sent
 * @property {{ t: number, marker: CaptureMarker }[]} markers
 * @property {{ t: number, bytes: Uint8Array }[]} writes what RM sent to the port
 */

/**
 * Header of a recording whose timer type wasn't known (the live view's "just show the bytes").
 * It can be read and sliced, but not replayed or decoded.
 * @typedef {Omit<CaptureHeader, 'device'> & { device: null }} RawCaptureHeader
 */

/**
 * @param {string} text
 * @param {{ allowRaw?: boolean }} [options] accept a header with `device: null`
 * @returns {Capture}
 */
export function parseCapture(text, { allowRaw = false } = {}) {
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  if (lines.length === 0) throw new Error('empty capture file');
  const header = JSON.parse(lines[0]);
  if (header === null || typeof header !== 'object')
    throw new Error('capture header is not an object');
  if (!(allowRaw && header.device === null) && !DEVICES.includes(header.device)) {
    throw new Error(
      header.device === null
        ? 'this recording has no timer type, so it can only be read, not replayed'
        : `unknown device "${header.device}"`,
    );
  }
  /** @type {Capture} */
  const capture = { header, chunks: [], markers: [], writes: [] };
  lines.slice(1).forEach((line, i) => {
    const entry = JSON.parse(line);
    const t = entry?.t;
    if (!Number.isFinite(t)) throw new Error(`capture line ${i + 2}: expected { t, b }`);
    if (typeof entry.b === 'string') {
      capture.chunks.push({ t, bytes: new Uint8Array(Buffer.from(entry.b, 'base64')) });
    } else if (typeof entry.o === 'string') {
      capture.writes.push({ t, bytes: new Uint8Array(Buffer.from(entry.o, 'base64')) });
    } else if (entry.m && typeof entry.m === 'object' && typeof entry.m.kind === 'string') {
      capture.markers.push({ t, marker: entry.m });
    } else {
      throw new Error(`capture line ${i + 2}: expected { t, b }`);
    }
  });
  return capture;
}

/**
 * One line of a capture file.
 * @param {{ t: number, b?: Uint8Array, o?: Uint8Array, m?: CaptureMarker }} entry
 */
export function captureLine({ t, b, o, m }) {
  if (b) return `${JSON.stringify({ t, b: Buffer.from(b).toString('base64') })}\n`;
  if (o) return `${JSON.stringify({ t, o: Buffer.from(o).toString('base64') })}\n`;
  return `${JSON.stringify({ t, m })}\n`;
}

/**
 * A capture cut to a window: its header (with `capturedAt` moved to the start of the window, or
 * the capture's own start if later, and `slicedFrom` naming the file) and the reads, writes and
 * markers inside the window, their times counted from the new start, in the file's order. Lines
 * that aren't entries (empty, or still being written) are left out. Works on a recording with no
 * timer type too.
 * @param {string} text the whole `.axtcap`
 * @param {string} name its file name
 * @param {{ from: number, to: number }} window epoch ms, both ends kept
 * @param {{ readsOnly?: boolean }} [options] keep only what the timer sent (an event's recording
 *   leaving the club: its terms speak only of that)
 * @returns {string}
 */
export function sliceCapture(text, name, { from, to }, { readsOnly = false } = {}) {
  const lines = text.split('\n');
  const header = JSON.parse(lines[0]);
  const startMs = Date.parse(header.capturedAt);
  if (!Number.isFinite(startMs)) throw new Error('the capture has no start time (capturedAt)');
  const newStart = Math.max(startMs, from);
  const out = [
    JSON.stringify({ ...header, capturedAt: new Date(newStart).toISOString(), slicedFrom: name }),
  ];
  for (const line of lines.slice(1)) {
    /** @type {any} */
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const at = startMs + Number(entry?.t);
    if (!Number.isFinite(at) || at < from || at > to) continue;
    const t = at - newStart;
    // Rebuilt from the fields an entry may have, so nothing else in a line is carried along.
    if (typeof entry?.b === 'string') out.push(JSON.stringify({ t, b: entry.b }));
    else if (readsOnly) continue;
    else if (typeof entry?.o === 'string') out.push(JSON.stringify({ t, o: entry.o }));
    else if (entry?.m && typeof entry.m === 'object' && typeof entry.m.kind === 'string') {
      out.push(JSON.stringify({ t, m: entry.m }));
    }
  }
  return `${out.join('\n')}\n`;
}
