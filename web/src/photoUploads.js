// SPDX-License-Identifier: AGPL-3.0-only

// The event photo upload page (phase-13 P13.4): sending one photo, finding the cars to tag, the
// words for each state, and the link on the upload sign. No DOM here, so it runs in Node tests.

/** Where the upload page lives under an event. */
export const UPLOAD_PATH = 'photos/upload';

/**
 * Send one event photo: make the copies, start the record, then the display copy and thumbnail
 * (which finish it, so an approver sees it at once), then the original when there is one. A
 * failed original keeps the photo; only the full-size copy is missing.
 * @param {object} args
 * @param {number} args.eventId
 * @param {Blob} args.file
 * @param {{ participantIds?: number[], caption?: string, credit?: string }} args.fields
 * @param {(file: any, options: { car: boolean }) => Promise<import('./photoCopies.js').PhotoCopies>} args.make
 * @param {{ startEventPhoto: typeof import('./api/photos.js').startEventPhoto, putPhotoCopy: typeof import('./api/photos.js').putPhotoCopy }} args.api
 * @param {(step: 'preparing' | 'sending' | 'original') => void} [args.onStep]
 * @returns {Promise<{ photo: import('./api/photos.js').Photo, originalKept: boolean }>}
 */
export async function sendEventPhoto({ eventId, file, fields, make, api, onStep = () => {} }) {
  onStep('preparing');
  const copies = await make(file, { car: false });
  onStep('sending');
  const { photo } = await api.startEventPhoto(eventId, { ...fields, takenAt: copies.takenAt });
  await api.putPhotoCopy(photo.id, 'display', copies.display);
  const done = await api.putPhotoCopy(photo.id, 'thumb', copies.thumb);
  if (!copies.original) return { photo: done.photo, originalKept: false };
  onStep('original');
  try {
    const withOriginal = await api.putPhotoCopy(photo.id, 'original', copies.original);
    return { photo: withOriginal.photo, originalKept: true };
  } catch {
    return { photo: done.photo, originalKept: false };
  }
}

/**
 * Entries whose car number is what was typed, for tagging a photo. One number can be in two
 * classes, so every match is offered with its class.
 * @template {{ id: number, carNumber: string, className: string }} T
 * @param {readonly T[]} entries
 * @param {string} typed
 * @returns {T[]}
 */
export function carsMatching(entries, typed) {
  const wanted = typed.trim().toLowerCase();
  if (!wanted) return [];
  return entries
    .filter((e) => e.carNumber.trim().toLowerCase() === wanted)
    .sort((a, b) => a.className.localeCompare(b.className));
}

/** What the uploader reads for each state of their photo. */
export const UPLOAD_STATUS_TEXT = Object.freeze({
  uploading: 'Not finished',
  waiting: 'Waiting for approval',
  approved: 'Shown',
  hidden: 'Hidden',
  rejected: 'Not used',
});

/**
 * The address the photo upload sign's QR code opens. With the Photo PIN setting, the PIN goes
 * after `#` (browsers never send it to the server), as on the role cards. On the server's own
 * screen ("localhost") the sign uses the first network address, since phones can't open
 * localhost.
 * @param {{ origin: string, lanUrls: readonly string[], clubShort: string, eventId: number, pin?: string }} sign
 * @returns {string}
 */
export function uploadPageUrl({ origin, lanUrls, clubShort, eventId, pin }) {
  const local = /\/\/(localhost|127\.|\[::1\])/.test(origin);
  const base = local && lanUrls.length > 0 ? lanUrls[0] : origin;
  const url = `${base}/c/${encodeURIComponent(clubShort)}/events/${eventId}/${UPLOAD_PATH}`;
  return pin ? `${url}#${new URLSearchParams({ pin })}` : url;
}

/**
 * The Photo PIN from a sign's link (see uploadPageUrl).
 * @param {string} hash `location.hash`, with or without the leading `#`.
 * @returns {string}
 */
export const readUploadPin = (hash) => new URLSearchParams(hash.replace(/^#/, '')).get('pin') ?? '';
