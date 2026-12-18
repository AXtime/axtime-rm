// SPDX-License-Identifier: AGPL-3.0-only
import { get, post } from './client.js';

// The timer test API (P5.9): watch and record a serial port, before or after setup.

/** @typedef {import('../timerTest.js').TimerTestStatus} TimerTestStatus */

/**
 * @param {number} [since] the last entry the page has
 * @returns {Promise<TimerTestStatus>}
 */
export const getStatus = (since = 0) => get(`/timer-test${since ? `?since=${since}` : ''}`);

/** @returns {Promise<{ ports: { path: string, manufacturer?: string }[], error?: string }>} */
export const listPorts = () => get('/timer-test/ports');

/**
 * @param {{ port: string, device: string | null, baud: number, splits: number, notes?: string, mode?: 'live' | 'guided', scoreboard?: boolean, console?: Record<string, string> }} options
 * @returns {Promise<TimerTestStatus>}
 */
export const start = (options) => post('/timer-test/start', options);

/** @returns {Promise<TimerTestStatus>} */
export const stop = () => post('/timer-test/stop', {});

/**
 * @param {{ kind: string, [key: string]: unknown }} marker
 * @returns {Promise<{ t: number }>}
 */
export const mark = (marker) => post('/timer-test/mark', marker);

/**
 * The mail to send with a downloaded zip when this RM can't upload it (not connected to the
 * club on live.axti.me, or sending turned off).
 * @typedef {{ to: string, subject: string, body: string }} EmailDraft
 * @typedef {'off' | 'not-paired' | 'not-allowed' | null} CannotSend
 */

/**
 * @typedef {{ name: string, size: number, modifiedAt: number, truth: string | null, report: string | null, sent: { id: string, sentAt: string } | null, email: EmailDraft | null }} Recording
 * @returns {Promise<{ items: Recording[], canSend: boolean, cannotSend: CannotSend }>}
 */
export const listRecordings = () => get('/timer-test/recordings');

/** @param {string} name */
export const zipUrl = (name) => `/api/v1/timer-test/recordings/${encodeURIComponent(name)}/zip`;

/**
 * Sends a recording to live.axti.me (private there), with the club's agreement.
 * @param {string} name
 * @param {{ consent: true, club?: string, note?: string }} body
 * @returns {Promise<{ id: string, sentAt: string }>}
 */
export const send = (name, body) =>
  post(`/timer-test/recordings/${encodeURIComponent(name)}/send`, body);

/** @param {string} name */
export const recordingUrl = (name) => `/api/v1/timer-test/recordings/${encodeURIComponent(name)}`;

/**
 * An event day's raw timer recordings (P5.9, part 3b), for the club to download or send.
 * @typedef {{ recordings: { name: string, startMs: number, endMs: number, size: number }[], runs: number, timerEvents: number, tooBig: boolean, canSend: boolean, cannotSend: CannotSend, email: EmailDraft | null, sent: { id: string, sentAt: string } | null }} EventRecording
 * @param {number} eventId
 * @returns {Promise<EventRecording>}
 */
export const getEventRecording = (eventId) => get(`/events/${eventId}/timer-recording`);

/** @param {number} eventId */
export const eventZipUrl = (eventId) => `/api/v1/events/${eventId}/timer-recording/zip`;

/**
 * @param {number} eventId
 * @param {{ consent: true, club?: string, note?: string }} body
 * @returns {Promise<{ id: string, sentAt: string }>}
 */
export const sendEvent = (eventId, body) => post(`/events/${eventId}/timer-recording/send`, body);
