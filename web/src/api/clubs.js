// SPDX-License-Identifier: AGPL-3.0-only
import { get, patch, post } from './client.js';

/** @typedef {import('../../../server/src/domain/clubs/carColors.js').CarColor} CarColor */

/** @typedef {{ id: number, name: string, shortName: string, photosEnabled: boolean, photosOnScreens?: boolean, queueCheck?: import('../queueCheck.js').QueueCheck, carColors?: CarColor[] }} ClubSummary */

/** @returns {Promise<{ items: ClubSummary[] }>} */
export const listClubs = () => get('/clubs');

/**
 * @typedef {object} Club
 * @property {number} id
 * @property {string} name
 * @property {string} shortName
 * @property {boolean} uniqueNumberPerClass
 * @property {import('../queueCheck.js').QueueCheck} [queueCheck] Who may be queued at new events.
 * @property {boolean} [recordEventDays] Event-day recordings (phase 17), on by default.
 * @property {boolean} [shareStatsOnLive] Event stats on live.axti.me (phase-18 P18.7), off by default.
 * @property {number} defaultConePenaltyMs
 * @property {string[]} [workerStations] The stations in use (settings page only).
 * @property {CarColor[]} [carColors] The car colors pickers offer (its own list or the standard one).
 * @property {PhotoSettings} [photos] Photo settings with defaults filled in (settings page only).
 */

/**
 * Photo settings (phase-13).
 * @typedef {object} PhotoSettings
 * @property {boolean} enabled
 * @property {boolean} showOnScreens Car photos on the event-day screens.
 * @property {'anyone' | 'pin'} uploads
 * @property {boolean} requireApproval
 * @property {boolean} autoApproveVolunteers
 * @property {boolean} liveEvent
 * @property {boolean} liveVehicle
 * @property {'idle' | 'after-event' | 'never'} sendToLive
 * @property {'until-live' | 'always'} keepOriginals
 */

/** @typedef {{ name?: string, shortName?: string, defaultConePenaltyMs?: number, uniqueNumberPerClass?: boolean, queueCheck?: import('../queueCheck.js').QueueCheck, workerStations?: string[], carColors?: CarColor[], photos?: Partial<PhotoSettings>, recordEventDays?: boolean, shareStatsOnLive?: boolean }} ClubChanges */

/** @param {number} id @returns {Promise<{ club: Club }>} */
export const getClub = (id) => get(`/clubs/${id}`);

/** @param {ClubChanges} body @returns {Promise<{ club: Club }>} */
export const createClub = (body) => post('/clubs', body);

/** @param {number} id @param {ClubChanges} changes @returns {Promise<{ club: Club }>} */
export const updateClub = (id, changes) => patch(`/clubs/${id}`, changes);
