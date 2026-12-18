// SPDX-License-Identifier: AGPL-3.0-only
import { get, post, put } from './client.js';

// Event-day recordings (phase-17 P17.6): the event page card and Server settings.

/**
 * @typedef {{ name: string, date: string, bytes: number, sent: { id: string, sentAt: string } | null, email: import('./timerTest.js').EmailDraft | null }} RecordingFile
 * @typedef {{
 *   recording: { name: string, startedAt: number, inputs: number } | null,
 *   files: RecordingFile[],
 *   clubRecords: boolean,
 *   eventRecords: boolean,
 *   canSend: boolean,
 *   cannotSend: import('./timerTest.js').CannotSend,
 *   consentText: string,
 * }} EventRecordings
 */

/** @param {number} eventId @returns {Promise<EventRecordings>} */
export const listRecordings = (eventId) => get(`/events/${eventId}/recordings`);

/** @param {number} eventId @param {string} text */
export const addNote = (eventId, text) => post(`/events/${eventId}/recordings/marks`, { text });

/** @param {number} eventId @param {string} name */
export const downloadUrl = (eventId, name) =>
  `/api/v1/events/${eventId}/recordings/${encodeURIComponent(name)}`;

/** @param {number} eventId @param {string} name */
export const anonymizedUrl = (eventId, name) => `${downloadUrl(eventId, name)}/anonymized`;

/**
 * @param {number} eventId
 * @param {string} name
 * @param {{ consent: true, club?: string, note?: string }} body
 * @returns {Promise<{ id: string, sentAt: string }>}
 */
export const sendRecording = (eventId, name, body) =>
  post(`/events/${eventId}/recordings/${encodeURIComponent(name)}/send`, body);

/** @typedef {{ keep: number, maxMb: number, count: number, bytes: number }} RecordingLimits */

/** @returns {Promise<RecordingLimits>} */
export const getRecordingLimits = () => get('/server/recordings');

/** @param {{ keep: number, maxMb: number }} limits @returns {Promise<RecordingLimits>} */
export const setRecordingLimits = (limits) => put('/server/recordings', limits);
