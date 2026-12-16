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
 * @param {{ port: string, device: string | null, baud: number, splits: number, notes?: string, mode?: 'live' | 'guided', console?: Record<string, string> }} options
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

/** @returns {Promise<{ items: { name: string, size: number, modifiedAt: number }[] }>} */
export const listRecordings = () => get('/timer-test/recordings');

/** @param {string} name */
export const recordingUrl = (name) => `/api/v1/timer-test/recordings/${encodeURIComponent(name)}`;
