// SPDX-License-Identifier: AGPL-3.0-only

/** @typedef {import('./api/announcements.js').Announcement} Announcement */

/** Banners shown at once: more would push the screen's own work out of view. */
const MOST_BANNERS = 2;
const CLOSED_KEY = 'axtime.announcements.closed';
/** Closed banners remembered on this device. */
const MOST_CLOSED = 50;

/** One message for good: RM may give an id out again, never with the same time. @param {Announcement} a */
export const announcementKey = (a) => `${a.eventId}:${a.id}:${a.at}`;

/**
 * The announcements a screen shows now: not past their time, not closed here, newest first.
 * @param {readonly Announcement[]} items Newest first.
 * @param {number} now The server's time.
 * @param {ReadonlySet<string>} closed
 */
export function currentAnnouncements(items, now, closed) {
  return items
    .filter((a) => a.showUntil > now && !closed.has(announcementKey(a)))
    .slice(0, MOST_BANNERS);
}

/** @param {Pick<Storage, 'getItem'> | null} storage @returns {Set<string>} */
export function loadClosed(storage) {
  try {
    const list = JSON.parse(storage?.getItem(CLOSED_KEY) ?? '[]');
    return new Set(Array.isArray(list) ? list.map(String) : []);
  } catch {
    return new Set();
  }
}

/**
 * Remembers a closed banner on this device.
 * @param {Pick<Storage, 'setItem'> | null} storage
 * @param {ReadonlySet<string>} closed
 * @param {Announcement} announcement
 * @returns {Set<string>}
 */
export function closeAnnouncement(storage, closed, announcement) {
  const next = [...closed, announcementKey(announcement)].slice(-MOST_CLOSED);
  try {
    storage?.setItem(CLOSED_KEY, JSON.stringify(next));
  } catch {
    // Storage is full or off: closed until the page is loaded again.
  }
  return new Set(next);
}
