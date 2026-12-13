// SPDX-License-Identifier: AGPL-3.0-only
import { del, post, request } from './client.js';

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

/** @param {number} id @returns {Promise<{ ok: true, seq: number | null }>} */
export const deletePhoto = (id) => del(`/photos/${id}`);

/**
 * Where an `<img>` loads a copy from. A copy never changes under its photo's id, so browsers
 * keep it.
 * @param {number} id
 * @param {PhotoCopy} copy
 */
export const photoUrl = (id, copy) => `/api/v1/photos/${id}/${copy}.jpg`;
