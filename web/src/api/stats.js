// SPDX-License-Identifier: AGPL-3.0-only
import { get } from './client.js';

/** @typedef {ReturnType<typeof import('../../../server/src/domain/stats/eventReport.js').eventReport>} EventStats */

/**
 * One event's stats page (phase-18 P18.1). Club and event admins only (`stats.view`).
 * @param {number} eventId
 * @returns {Promise<EventStats>}
 */
export const getEventStats = (eventId) => get(`/events/${eventId}/stats`);

/** @typedef {ReturnType<typeof import('../../../server/src/domain/stats/clubTrends.js').clubTrends>} ClubStats */

/**
 * The club stats page (phase-18 P18.3): the last 12 months, a season, or a season against
 * another. Club and event admins only (`stats.view`).
 * @param {number} clubId
 * @param {{ season?: number | null, compare?: number | null }} [range] No season: last 12 months.
 * @returns {Promise<ClubStats>}
 */
export function getClubStats(clubId, { season = null, compare = null } = {}) {
  const query = new URLSearchParams();
  if (season != null) query.set('season', String(season));
  if (season != null && compare != null) query.set('compare', String(compare));
  const text = query.toString();
  return get(`/clubs/${clubId}/stats${text ? `?${text}` : ''}`);
}

/**
 * Where the stats CSVs download from (phase-18 P18.6).
 * @param {number} eventId
 */
export const eventStatsCsvUrl = (eventId) => `/api/v1/events/${eventId}/stats.csv`;

/**
 * @param {number} clubId
 * @param {{ season?: number | null, compare?: number | null }} [range]
 */
export function clubStatsCsvUrl(clubId, { season = null, compare = null } = {}) {
  const query = new URLSearchParams();
  if (season != null) query.set('season', String(season));
  if (season != null && compare != null) query.set('compare', String(compare));
  const text = query.toString();
  return `/api/v1/clubs/${clubId}/stats.csv${text ? `?${text}` : ''}`;
}
