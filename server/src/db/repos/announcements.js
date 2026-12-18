// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A short message to everyone at the event, or to one run group (iOS plan A6).
 * @typedef {object} Announcement
 * @property {number} id
 * @property {number} eventId
 * @property {string} text
 * @property {number | null} runGroupId Null: for everyone.
 * @property {{ id: number, name: string, color: string } | null} runGroup Its group, to show.
 * @property {number} at
 * @property {number} showUntil Screens stop showing it then; the event's list keeps it.
 */

/** Most announcements a list holds: far more than a day has, and a bound on what is sent. */
export const ANNOUNCEMENTS_LISTED = 20;

const SELECT = `SELECT a.id, a.event_id, a.text, a.run_group_id, a.at, a.show_until,
  g.name AS group_name, g.color AS group_color
  FROM announcements a LEFT JOIN event_run_groups g ON g.id = a.run_group_id`;

/** @param {import('../sqlite.js').Db} db */
export function announcementsRepo(db) {
  return {
    /** The event's newest announcements, newest first. @param {number} eventId @returns {Announcement[]} */
    listByEvent(eventId) {
      return db
        .prepare(`${SELECT} WHERE a.event_id = ? ORDER BY a.id DESC LIMIT ?`)
        .all(eventId, ANNOUNCEMENTS_LISTED)
        .map(toAnnouncement);
    },

    /** @param {number} id @returns {Announcement | null} */
    getById(id) {
      const row = db.prepare(`${SELECT} WHERE a.id = ?`).get(id);
      return row ? toAnnouncement(row) : null;
    },

    /**
     * @param {{ eventId: number, text: string, runGroupId: number | null, showMs: number }} a
     * @returns {Announcement}
     */
    insert({ eventId, text, runGroupId, showMs }) {
      const at = db.clock();
      const { lastInsertRowid } = db
        .prepare(
          `INSERT INTO announcements (event_id, text, run_group_id, at, show_until)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(eventId, text, runGroupId, at, at + showMs);
      return /** @type {Announcement} */ (this.getById(Number(lastInsertRowid)));
    },

    /** @param {number} id @returns {boolean} */
    remove(id) {
      return db.prepare('DELETE FROM announcements WHERE id = ?').run(id).changes > 0;
    },
  };
}

/** @param {Record<string, unknown>} row @returns {Announcement} */
function toAnnouncement(row) {
  return {
    id: Number(row.id),
    eventId: Number(row.event_id),
    text: String(row.text),
    runGroupId: row.run_group_id == null ? null : Number(row.run_group_id),
    runGroup:
      row.run_group_id == null
        ? null
        : {
            id: Number(row.run_group_id),
            name: String(row.group_name),
            color: String(row.group_color),
          },
    at: Number(row.at),
    showUntil: Number(row.show_until),
  };
}
