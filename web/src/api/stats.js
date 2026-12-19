// SPDX-License-Identifier: AGPL-3.0-only
import { get } from './client.js';

/** @typedef {ReturnType<typeof import('../../../server/src/domain/stats/eventReport.js').eventReport>} EventStats */

/**
 * One event's stats page (phase-18 P18.1). Club and event admins only (`stats.view`).
 * @param {number} eventId
 * @returns {Promise<EventStats>}
 */
export const getEventStats = (eventId) => get(`/events/${eventId}/stats`);
