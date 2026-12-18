// SPDX-License-Identifier: AGPL-3.0-only
import { del, post } from './client.js';

/** @typedef {import('../../../server/src/db/repos/announcements.js').Announcement} Announcement */

/**
 * @param {number} eventId
 * @param {{ text: string, runGroupId: number | null, showMinutes: number }} body
 * @returns {Promise<{ announcement: Announcement }>}
 */
export const createAnnouncement = (eventId, body) => post(`/events/${eventId}/announcements`, body);

/** @param {number} id */
export const deleteAnnouncement = (id) => del(`/announcements/${id}`);
