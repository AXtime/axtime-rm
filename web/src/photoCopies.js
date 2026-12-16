// SPDX-License-Identifier: AGPL-3.0-only

// The phone makes every copy of a photo (phase-13 "Design"): RM, often on a Raspberry Pi, never
// decodes pixels. The server still checks each copy and strips metadata such as GPS.

/** Largest side and JPEG quality of each copy. Car photos need less than event photos. */
export const COPY_SIZES = Object.freeze({
  display: { maxSide: 2048, quality: 0.82 },
  carDisplay: { maxSide: 1600, quality: 0.82 },
  thumb: { maxSide: 480, quality: 0.75 },
  original: { maxSide: 12000, quality: 0.92, maxBytes: 30 * 1024 * 1024 },
});

/**
 * The size a picture gets when its longer side is cut to `maxSide`; never enlarged.
 * @param {number} width
 * @param {number} height
 * @param {number} maxSide
 */
export function fitWithin(width, height, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * The Exif orientation of a JPEG (1 to 8), or 1 when it has none. A camera that saved the photo
 * sideways says so here; the server drops Exif, so such an original must be redrawn upright.
 * @param {Uint8Array} bytes
 * @returns {number}
 */
export function jpegOrientation(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return 1;
    const marker = bytes[at + 1];
    // Image data starts: no Exif before it.
    if (marker === 0xda || marker === 0xd9) return 1;
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (length < 2) return 1;
    const start = at + 4;
    const end = at + 2 + length;
    if (end > bytes.length) return 1;
    if (marker === 0xe1 && isExif(bytes, start)) return tiffOrientation(bytes, start + 6, end);
    at = end;
  }
  return 1;
}

/** @param {Uint8Array} bytes @param {number} at */
const isExif = (bytes, at) =>
  bytes[at] === 0x45 &&
  bytes[at + 1] === 0x78 &&
  bytes[at + 2] === 0x69 &&
  bytes[at + 3] === 0x66 &&
  bytes[at + 4] === 0 &&
  bytes[at + 5] === 0;

/**
 * @param {Uint8Array} bytes
 * @param {number} tiff Where the TIFF header starts.
 * @param {number} end
 */
function tiffOrientation(bytes, tiff, end) {
  if (tiff + 8 > end) return 1;
  const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
  if (!little && !(bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d)) return 1;
  /** @param {number} at */
  const u16 = (at) =>
    little ? bytes[at] | (bytes[at + 1] << 8) : (bytes[at] << 8) | bytes[at + 1];
  /** @param {number} at */
  const u32 = (at) =>
    little
      ? (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0
      : ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return 1;
  const count = u16(ifd);
  for (let i = 0; i < count; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) return 1;
    if (u16(entry) === 0x0112) {
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/**
 * @typedef {object} PhotoCopies
 * @property {Blob} display
 * @property {Blob} thumb
 * @property {Blob | null} original Null when the original is too big to keep.
 * @property {number} takenAt When the photo was chosen, as the phone's clock says.
 */

/**
 * Take a car photo for an entry: make the copies, then send them (P13.2). The photo is the
 * entry's once the display copy and thumbnail are in; the original follows, and a failure there
 * only means it isn't kept.
 * @param {object} args
 * @param {number} args.eventId
 * @param {number} args.participantId
 * @param {File} args.file
 * @param {(step: string) => void} [args.onStep]
 * @param {Pick<typeof import('./api/photos.js'), 'startCarPhoto' | 'putPhotoCopy'>} args.api
 * @param {(file: File, options: { car: boolean }) => Promise<PhotoCopies>} args.make Makes the
 *   copies (`makeCopies` in photoCanvas.js; tests pass their own, since it needs a browser).
 * @returns {Promise<{ photo: import('./api/photos.js').Photo, originalKept: boolean }>}
 */
export async function sendCarPhoto({ eventId, participantId, file, onStep = () => {}, api, make }) {
  onStep('Preparing photo…');
  const copies = await make(file, { car: true });
  onStep('Sending photo…');
  const { photo } = await api.startCarPhoto(eventId, participantId, copies.takenAt);
  await api.putPhotoCopy(photo.id, 'display', copies.display);
  const done = await api.putPhotoCopy(photo.id, 'thumb', copies.thumb);
  if (!copies.original) return { photo: done.photo, originalKept: false };
  onStep('Sending full size…');
  try {
    const withOriginal = await api.putPhotoCopy(photo.id, 'original', copies.original);
    return { photo: withOriginal.photo, originalKept: true };
  } catch {
    return { photo: done.photo, originalKept: false };
  }
}

/**
 * Take a photo of a member's car on their page (Chris, 2026-12-16): make the copies, send the
 * display copy and thumbnail, then put it on the car. A saved car photo is for recognising the
 * car, so no original is sent (as with "Use for this car next time").
 * @param {object} args
 * @param {number} args.memberId
 * @param {import('./api/photos.js').CarIdentity} args.car
 * @param {File} args.file
 * @param {(step: string) => void} [args.onStep]
 * @param {Pick<typeof import('./api/photos.js'), 'startMemberCarPhoto' | 'putPhotoCopy' | 'setMemberCarPhoto'>} args.api
 * @param {(file: File, options: { car: boolean }) => Promise<PhotoCopies>} args.make
 * @returns {Promise<import('./api/photos.js').Photo>}
 */
export async function sendMemberCarPhoto({ memberId, car, file, onStep = () => {}, api, make }) {
  onStep('Preparing photo…');
  const copies = await make(file, { car: true });
  onStep('Sending photo…');
  const { photo } = await api.startMemberCarPhoto(memberId, copies.takenAt);
  await api.putPhotoCopy(photo.id, 'display', copies.display);
  await api.putPhotoCopy(photo.id, 'thumb', copies.thumb);
  const done = await api.setMemberCarPhoto(memberId, photo.id, car);
  return done.photo;
}
