// SPDX-License-Identifier: AGPL-3.0-only
import { announcementsRepo } from '../db/repos/announcements.js';
import { EVENTS, STREAMS } from '../realtime/events.js';

/**
 * Sends an event's announcements, as they are now, to every open screen of it.
 * @param {{ db: import('../db/sqlite.js').Db, hub: import('../realtime/hub.js').Hub }} deps
 * @returns {(eventId: number) => void}
 */
export function announcementsPublisher({ db, hub }) {
  const announcements = announcementsRepo(db);
  return (eventId) => {
    hub.publish(eventId, STREAMS.ANNOUNCEMENTS, EVENTS.ANNOUNCEMENTS_UPDATE, {
      items: announcements.listByEvent(eventId),
      serverTime: db.clock(),
    });
  };
}
