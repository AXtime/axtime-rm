// SPDX-License-Identifier: AGPL-3.0-only
import { clubsRepo } from '../db/repos/clubs.js';
import { eventsRepo } from '../db/repos/events.js';
import { participantsRepo } from '../db/repos/participants.js';
import { photosRepo } from '../db/repos/photos.js';
import { photoSettingsOf } from '../domain/photos/settings.js';

/**
 * A photo as the API shows it: no session, address or user ids.
 * @param {import('../db/repos/photos.js').Photo} photo
 */
export const photoView = (photo) => ({
  id: photo.id,
  eventId: photo.eventId,
  kind: photo.kind,
  status: photo.status,
  width: photo.width,
  height: photo.height,
  hasOriginal: photo.originalFile !== null,
  caption: photo.caption,
  credit: photo.credit,
  takenAt: photo.takenAt,
  createdAt: photo.createdAt,
});

/**
 * A car an event photo is tagged with: what the picker and the gallery show (car number and
 * class, since one number can be in two classes). No names (phase-13 "Privacy").
 * @typedef {{ participantId: number, carNumber: string, className: string }} PhotoCar
 */

/** Approved photos in one page of the public gallery (and the `photos` stream's snapshot). */
export const PUBLIC_PAGE = 60;

/** Statuses the approvers' list shows; `uploading` photos aren't finished yet. */
export const REVIEW_STATUSES = /** @type {const} */ (['waiting', 'approved', 'hidden', 'rejected']);

/**
 * Event photos for the gallery, the approvers and the upload page, with their car tags (phase-13
 * P13.4). Public lists hold only approved photos while photos are on, and leave out tags of
 * entries that chose "No photo tags".
 * @param {import('../db/sqlite.js').Db} db
 */
export function eventPhotoViews(db) {
  const photos = photosRepo(db);
  const participants = participantsRepo(db);
  const clubs = clubsRepo(db);
  const events = eventsRepo(db);

  /**
   * @param {import('../db/repos/photos.js').Photo[]} list
   * @param {{ forPublic: boolean }} options
   */
  function withCars(list, { forPublic }) {
    const tags = photos.carsOf(list.map((p) => p.id));
    /** @type {Map<number, import('../db/repos/participants.js').Participant | null>} */
    const entries = new Map();
    /** @param {number} id */
    const entryOf = (id) => {
      if (!entries.has(id)) entries.set(id, participants.getById(id));
      return entries.get(id) ?? null;
    };
    return list.map((photo) => {
      /** @type {PhotoCar[]} */
      const cars = [];
      for (const id of tags.get(photo.id) ?? []) {
        const entry = entryOf(id);
        if (!entry || (forPublic && entry.photoOptOut)) continue;
        cars.push({ participantId: id, carNumber: entry.carNumber, className: entry.className });
      }
      const item = { ...photoView(photo), cars };
      // Approvers see whether a visitor sent it ("Block this uploader" is only for those).
      return forPublic ? item : { ...item, fromVisitor: photo.uploadedByRole === 'photo_uploader' };
    });
  }

  /** @param {number} eventId */
  function photosOn(eventId) {
    const event = events.getById(eventId);
    const club = event ? clubs.getById(event.clubId) : null;
    return Boolean(club && photoSettingsOf(club).enabled);
  }

  return {
    withCars,

    /**
     * Approved event photos, newest first, a page at a time: the public gallery. `more` says
     * whether older ones follow (ask again with `beforeId` set to the last id).
     * @param {number} eventId
     * @param {{ beforeId?: number, participantId?: number, limit?: number }} [page]
     */
    publicList(eventId, { beforeId, participantId, limit = PUBLIC_PAGE } = {}) {
      if (!photosOn(eventId)) return { items: [], more: false };
      // A car's photos skip tags of an entry that chose "No photo tags".
      if (participantId !== undefined && participants.getById(participantId)?.photoOptOut) {
        return { items: [], more: false };
      }
      const found = photos.listByEvent(eventId, {
        kind: 'event',
        statuses: ['approved'],
        participantId,
        beforeId,
        limit: limit + 1,
      });
      return {
        items: withCars(found.slice(0, limit), { forPublic: true }),
        more: found.length > limit,
      };
    },

    /**
     * Every finished event photo, for approvers; `statuses` narrows it.
     * @param {number} eventId
     * @param {readonly import('../db/repos/photos.js').PhotoStatus[]} [statuses]
     */
    reviewList(eventId, statuses = REVIEW_STATUSES) {
      return withCars(photos.listByEvent(eventId, { kind: 'event', statuses }), {
        forPublic: false,
      });
    },

    /** An upload session's own photos, every state. @param {number} eventId @param {string} session */
    mine(eventId, session) {
      return withCars(photos.listBySession(eventId, session), { forPublic: false });
    },

    /**
     * One photo for the public stream, or null when the public doesn't see it.
     * @param {import('../db/repos/photos.js').Photo} photo
     */
    publicOne(photo) {
      if (photo.kind !== 'event' || photo.status !== 'approved' || photo.eventId === null) {
        return null;
      }
      if (!photosOn(photo.eventId)) return null;
      return withCars([photo], { forPublic: true })[0];
    },
  };
}
