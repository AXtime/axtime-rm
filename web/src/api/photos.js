// SPDX-License-Identifier: AGPL-3.0-only
import { del, get, patch, post, put, request } from './client.js';

/**
 * A photo as the API shows it (phase-13).
 * @typedef {object} Photo
 * @property {number} id
 * @property {number | null} eventId
 * @property {'vehicle' | 'event'} kind
 * @property {'uploading' | 'waiting' | 'approved' | 'hidden' | 'rejected'} status
 * @property {number | null} width
 * @property {number | null} height
 * @property {boolean} hasOriginal
 * @property {string} caption
 * @property {string} credit
 * @property {number | null} takenAt
 * @property {number} createdAt
 */

/** @typedef {'display' | 'thumb' | 'original'} PhotoCopy */

/**
 * Start a car photo for an entry (P13.2); the copies follow with `putPhotoCopy`.
 * @param {number} eventId
 * @param {number} participantId
 * @param {number} [takenAt]
 * @returns {Promise<{ photo: Photo }>}
 */
export const startCarPhoto = (eventId, participantId, takenAt) =>
  post(`/events/${eventId}/photos`, { kind: 'vehicle', participantId, takenAt });

/**
 * Send one copy of a photo as a JPEG.
 * @param {number} id
 * @param {PhotoCopy} copy
 * @param {Blob} file
 * @returns {Promise<{ photo: Photo, seq: number | null }>}
 */
export const putPhotoCopy = (id, copy, file) =>
  request('PUT', `/photos/${id}/${copy}`, undefined, { file });

/**
 * "Use for this car next time" (P13.3): keep a car photo on the member's car.
 * @param {number} id
 * @returns {Promise<{ photo: Photo }>}
 */
export const saveForCar = (id) => post(`/photos/${id}/save-for-car`);

/**
 * A car as the member page shows it: what names it when a photo is put on it.
 * @typedef {{ year: number | null, make: string, model: string, color: string }} CarIdentity
 */

/**
 * Start a car photo from a member's page; the display copy and thumbnail follow with
 * `putPhotoCopy`, then `setMemberCarPhoto` puts it on the car.
 * @param {number} memberId
 * @param {number} [takenAt]
 * @returns {Promise<{ photo: Photo }>}
 */
export const startMemberCarPhoto = (memberId, takenAt) =>
  post(`/members/${memberId}/car-photos`, { takenAt });

/**
 * Put a finished photo on one of the member's cars, replacing its saved photo.
 * @param {number} memberId
 * @param {number} photoId
 * @param {CarIdentity} car
 * @returns {Promise<{ photo: Photo }>}
 */
export const setMemberCarPhoto = (memberId, photoId, car) =>
  put(`/members/${memberId}/car-photo`, { photoId, car });

/** @param {number} id @returns {Promise<{ ok: true, seq: number | null }>} */
export const deletePhoto = (id) => del(`/photos/${id}`);

/**
 * Where an `<img>` loads a copy from. A copy never changes under its photo's id, so browsers
 * keep it.
 * @param {number} id
 * @param {PhotoCopy} copy
 */
export const photoUrl = (id, copy) => `/api/v1/photos/${id}/${copy}.jpg`;

/**
 * The event's photos as one zip (P13.6): approved photos, and car photos for event staff.
 * @param {number} eventId
 * @param {'original' | 'display'} copy Full size, or the smaller copies people see.
 */
export const photoZipUrl = (eventId, copy) => `/api/v1/events/${eventId}/photos.zip?copy=${copy}`;

/**
 * A car an event photo is tagged with (P13.4): car number and class, never a name.
 * @typedef {{ participantId: number, carNumber: string, className: string }} PhotoCar
 */

/**
 * An event photo with its car tags. `fromVisitor` (approvers' lists only): sent by someone at the
 * event without a role, the only photos "Block this uploader" applies to.
 * @typedef {Photo & { cars: PhotoCar[], fromVisitor?: boolean }} EventPhoto
 */

/**
 * What the upload page needs before anyone picks a photo (P13.4).
 * @typedef {object} PhotoUploadInfo
 * @property {boolean} enabled Photos are on for this club.
 * @property {boolean} needsPin Only people with the event's Photo PIN may send photos.
 * @property {boolean} signedIn This visitor can send photos now.
 * @property {boolean} otherSignIn Signed in for something else (another event's role, another
 *   club), which an upload session would replace.
 * @property {boolean} needsApproval This visitor's photos wait for an approver.
 * @property {boolean} open It is the event's day (visitors without a role send only then).
 * @property {number} opensAt
 * @property {number} closesAt
 * @property {{ perHour: number, cars: number, caption: number, credit: number }} limits
 */

/** @param {number} eventId @returns {Promise<PhotoUploadInfo>} */
export const photoUploadInfo = (eventId) => get(`/events/${eventId}/photo-upload`);

/**
 * Start an upload session for a visitor without a role (P13.4).
 * @param {number} eventId
 * @returns {Promise<{ ok: true, created: boolean }>}
 */
export const startPhotoSession = (eventId) => post(`/events/${eventId}/photo-sessions`, {});

/**
 * Start an event photo; the copies follow with `putPhotoCopy`.
 * @param {number} eventId
 * @param {{ participantIds?: number[], caption?: string, credit?: string, takenAt?: number }} fields
 * @returns {Promise<{ photo: Photo }>}
 */
export const startEventPhoto = (eventId, fields) =>
  post(`/events/${eventId}/photos`, { kind: 'event', ...fields });

/**
 * This visitor's own uploads to an event, in every state.
 * @param {number} eventId
 * @returns {Promise<{ items: EventPhoto[] }>}
 */
export const myPhotos = (eventId) => get(`/events/${eventId}/photos?mine=1`);

/**
 * The public gallery, a page at a time (P13.5): approved photos, newest first.
 * @param {number} eventId
 * @param {{ before?: number, car?: number }} [page] `car`: only photos tagged with that entry.
 * @returns {Promise<{ items: EventPhoto[], more: boolean }>}
 */
export function galleryPage(eventId, { before, car } = {}) {
  const query = new URLSearchParams({ public: '1' });
  if (before !== undefined) query.set('before', String(before));
  if (car !== undefined) query.set('car', String(car));
  return get(`/events/${eventId}/photos?${query}`);
}

/**
 * An approver changes a photo (P13.5).
 * @param {number} id
 * @param {{ status?: 'approved' | 'hidden' | 'rejected', caption?: string, credit?: string, participantIds?: number[] }} changes
 * @returns {Promise<{ photo: EventPhoto }>}
 */
export const updatePhoto = (id, changes) => patch(`/photos/${id}`, changes);

/**
 * @param {number} eventId
 * @param {number[]} photoIds
 * @returns {Promise<{ approved: number[] }>}
 */
export const approvePhotos = (eventId, photoIds) =>
  post(`/events/${eventId}/photos/approve`, { photoIds });

/**
 * "Block this uploader": rejects their waiting photos and refuses their next ones at this event.
 * @param {number} eventId
 * @param {number} photoId
 * @returns {Promise<{ rejected: number[] }>}
 */
export const blockUploader = (eventId, photoId) =>
  post(`/events/${eventId}/photo-blocks`, { photoId });
