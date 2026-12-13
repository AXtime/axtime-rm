// SPDX-License-Identifier: AGPL-3.0-only

// Reads and cleans JPEG files without decoding them (phase-13 P13.1). The phone makes every copy
// of a photo (conversion/phase-13-photos.md, "Three copies"), so the server only checks that a
// file is a whole JPEG, reads its size from the frame header, and removes the blocks that can
// carry personal data: Exif (GPS location, camera serial, owner name), XMP, Photoshop/IPTC,
// comments, and the extra images some phones append after the end marker, which carry their own
// Exif. A Raspberry Pi does this in milliseconds, with no image library.

/** @typedef {{ ok: true, width: number, height: number, bytes: Uint8Array } | { ok: false, problem: string }} JpegResult */

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const APP0 = 0xe0;
const APP2 = 0xe2;
const APP14 = 0xee;

// Frame headers that carry the image size: every SOFn except DHT (C4), JPG (C8) and DAC (CC).
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

const ICC = [0x49, 0x43, 0x43, 0x5f, 0x50, 0x52, 0x4f, 0x46, 0x49, 0x4c, 0x45, 0x00]; // ICC_PROFILE\0
const ADOBE = [0x41, 0x64, 0x6f, 0x62, 0x65]; // Adobe

/**
 * @param {Uint8Array} bytes
 * @param {number} at
 * @param {readonly number[]} sig
 */
function startsWith(bytes, at, sig) {
  if (at + sig.length > bytes.length) return false;
  for (let i = 0; i < sig.length; i++) if (bytes[at + i] !== sig[i]) return false;
  return true;
}

/**
 * Whether a segment is kept. APP0 (JFIF) holds only the pixel density; APP2 ICC_PROFILE keeps the
 * colours right and APP14 Adobe says how the colours are stored, so dropping either would change
 * how the photo looks. Every other APPn and COM is dropped: that is where Exif, XMP, IPTC, MPF and
 * maker notes live. Non-APP segments (tables, frame and scan headers) are the image itself.
 * @param {Uint8Array} bytes
 * @param {number} marker
 * @param {number} dataStart First byte after the length field.
 */
function keepSegment(bytes, marker, dataStart) {
  if (marker === 0xfe) return false;
  if (marker < APP0 || marker > 0xef) return true;
  if (marker === APP0) return true;
  if (marker === APP2) return startsWith(bytes, dataStart, ICC);
  if (marker === APP14) return startsWith(bytes, dataStart, ADOBE);
  return false;
}

/**
 * After a scan header, the entropy-coded data runs until a byte 0xFF followed by anything other
 * than 0x00 (a stuffed byte) or a restart marker (D0–D7).
 * @param {Uint8Array} bytes
 * @param {number} from
 * @returns {number} Index of the 0xFF that starts the next marker, or -1 if the file ends first.
 */
function endOfScan(bytes, from) {
  for (let i = from; i < bytes.length - 1; i++) {
    if (bytes[i] !== 0xff) continue;
    const next = bytes[i + 1];
    if (next === 0x00 || (next >= 0xd0 && next <= 0xd7) || next === 0xff) continue;
    return i;
  }
  return -1;
}

/**
 * Checks a JPEG and returns a copy with the personal-data blocks removed. The input is not
 * changed. Everything after the end marker is dropped.
 *
 * @param {Uint8Array} input
 * @param {{ maxDimension: number }} limits Largest width or height accepted.
 * @returns {JpegResult}
 */
export function cleanJpeg(input, { maxDimension }) {
  // A request body can be anything (a parsed string or array); only bytes are a photo.
  if (typeof input === 'string' || Array.isArray(input) || !(input instanceof Uint8Array)) {
    return { ok: false, problem: 'not-jpeg' };
  }
  const bytes = input;
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== SOI) {
    return { ok: false, problem: 'not-jpeg' };
  }
  /** @type {Array<[number, number]>} byte ranges to keep, in order */
  const keep = [[0, 2]];
  let width = 0;
  let height = 0;
  let scans = 0;
  let i = 2;
  for (;;) {
    if (i >= bytes.length) return { ok: false, problem: 'truncated' };
    if (bytes[i] !== 0xff) return { ok: false, problem: 'corrupt' };
    // Any number of 0xFF fill bytes may come before a marker.
    let m = i + 1;
    while (m < bytes.length && bytes[m] === 0xff) m++;
    if (m >= bytes.length) return { ok: false, problem: 'truncated' };
    const marker = bytes[m];
    if (marker === EOI) {
      keep.push([m - 1, m + 1]);
      break;
    }
    if (marker === SOI || marker === 0x00) return { ok: false, problem: 'corrupt' };
    // Standalone markers carry no length (TEM and stray restart markers).
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      keep.push([m - 1, m + 1]);
      i = m + 1;
      continue;
    }
    if (m + 3 > bytes.length) return { ok: false, problem: 'truncated' };
    const length = (bytes[m + 1] << 8) | bytes[m + 2];
    if (length < 2) return { ok: false, problem: 'corrupt' };
    const end = m + 1 + length;
    if (end > bytes.length) return { ok: false, problem: 'truncated' };
    if (SOF.has(marker)) {
      if (length < 8) return { ok: false, problem: 'corrupt' };
      if (width === 0) {
        height = (bytes[m + 4] << 8) | bytes[m + 5];
        width = (bytes[m + 6] << 8) | bytes[m + 7];
      }
    }
    if (marker === SOS) {
      if (width === 0 || height === 0) return { ok: false, problem: 'no-frame' };
      scans++;
      const next = endOfScan(bytes, end);
      if (next < 0) return { ok: false, problem: 'truncated' };
      keep.push([m - 1, next]);
      i = next;
      continue;
    }
    if (keepSegment(bytes, marker, m + 3)) keep.push([m - 1, end]);
    i = end;
  }
  if (scans === 0) return { ok: false, problem: 'no-frame' };
  if (width > maxDimension || height > maxDimension) return { ok: false, problem: 'too-large' };

  const total = keep.reduce((sum, [a, b]) => sum + (b - a), 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const [a, b] of keep) {
    out.set(bytes.subarray(a, b), at);
    at += b - a;
  }
  return { ok: true, width, height, bytes: out };
}

/** Words for each problem, for the API's validation message. */
export const JPEG_PROBLEMS = Object.freeze({
  'not-jpeg': 'This is not a JPEG photo.',
  truncated: 'The photo is incomplete. Try uploading it again.',
  corrupt: 'The photo file is damaged.',
  'no-frame': 'The photo file is damaged.',
  'too-large': 'The photo is larger than allowed.',
});
