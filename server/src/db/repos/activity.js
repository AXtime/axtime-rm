// SPDX-License-Identifier: AGPL-3.0-only

// Rows of the activity log (phase-17 P17.1), in activity.db (db/activity.js), not axtime.db.

/**
 * One line of the activity log.
 * @typedef {object} ActivityEntry
 * @property {number} at Epoch ms.
 * @property {string} actor Username, 'worker:<role>' or 'visitor'.
 * @property {string | null} role
 * @property {number | null} clubId
 * @property {number | null} eventId
 * @property {string | null} session A short hash of the session id.
 * @property {string | null} ip
 * @property {string} app 'web', 'ios', 'android', … or 'unknown'.
 * @property {string | null} appVersion
 * @property {string} action For example 'POST /events/:eventId/timing/finish' or 'socket.connect'.
 * @property {number | null} status HTTP status; null for socket rows.
 * @property {string | null} errorCode
 * @property {number | null} ms
 * @property {number} count More than 1 for a minute's worth of reads.
 */

/** @typedef {ActivityEntry & { id: number }} ActivityRow */

/**
 * What the Activity page filters by. `clubIds` limits the rows to those clubs (a club admin's
 * view); `undefined` means every row (the owner's).
 * @typedef {object} ActivityFilter
 * @property {number[]} [clubIds]
 * @property {number} [eventId]
 * @property {string} [who] Matches the start of the actor or the role.
 * @property {string} [app]
 * @property {boolean} [errorsOnly] Status 400 and up.
 * @property {number} [from] Epoch ms, inclusive.
 * @property {number} [to] Epoch ms, exclusive.
 * @property {{ at: number, id: number }} [before] Pages back: rows after this one in the list.
 * @property {number} [limit]
 */

const COLUMNS = `id, at, actor, role, club_id, event_id, session, ip, app, app_version, action,
  status, error_code, ms, count`;

/** @param {Record<string, any>} row @returns {ActivityRow} */
function fromRow(row) {
  return {
    id: Number(row.id),
    at: Number(row.at),
    actor: row.actor,
    role: row.role,
    clubId: row.club_id === null ? null : Number(row.club_id),
    eventId: row.event_id === null ? null : Number(row.event_id),
    session: row.session,
    ip: row.ip,
    app: row.app,
    appVersion: row.app_version,
    action: row.action,
    status: row.status === null ? null : Number(row.status),
    errorCode: row.error_code,
    ms: row.ms === null ? null : Number(row.ms),
    count: Number(row.count),
  };
}

/** LIKE wildcards in what someone typed match only themselves. @param {string} text */
function likePrefix(text) {
  return `${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** @param {import('../sqlite.js').Db} db */
export function activityRepo(db) {
  return {
    /**
     * Saves a batch in one transaction (one disk flush, not one per request).
     * @param {readonly ActivityEntry[]} entries
     */
    insertMany(entries) {
      if (entries.length === 0) return;
      const insert = db.prepare(
        `INSERT INTO activity (at, actor, role, club_id, event_id, session, ip, app, app_version,
           action, status, error_code, ms, count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      db.transaction(() => {
        for (const e of entries) {
          insert.run(
            e.at,
            e.actor,
            e.role,
            e.clubId,
            e.eventId,
            e.session,
            e.ip,
            e.app,
            e.appVersion,
            e.action,
            e.status,
            e.errorCode,
            e.ms,
            e.count,
          );
        }
      });
    },

    /**
     * Rows matching the filter, newest first (by time: a minute's counted reads are saved after
     * the lines of that minute but belong at its start).
     * @param {ActivityFilter} [filter]
     * @returns {ActivityRow[]}
     */
    list({ clubIds, eventId, who, app, errorsOnly, from, to, before, limit = 200 } = {}) {
      /** @type {string[]} */
      const where = [];
      /** @type {(string | number)[]} */
      const params = [];
      if (clubIds) {
        if (clubIds.length === 0) return [];
        where.push(`club_id IN (${clubIds.map(() => '?').join(', ')})`);
        params.push(...clubIds);
      }
      if (eventId !== undefined) {
        where.push('event_id = ?');
        params.push(eventId);
      }
      if (who) {
        where.push("(actor LIKE ? ESCAPE '\\' OR role LIKE ? ESCAPE '\\')");
        params.push(likePrefix(who), likePrefix(who));
      }
      if (app) {
        where.push('app = ?');
        params.push(app);
      }
      if (errorsOnly) where.push('status >= 400');
      if (from !== undefined) {
        where.push('at >= ?');
        params.push(from);
      }
      if (to !== undefined) {
        where.push('at < ?');
        params.push(to);
      }
      if (before !== undefined) {
        where.push('(at < ? OR (at = ? AND id < ?))');
        params.push(before.at, before.at, before.id);
      }
      const sql = `SELECT ${COLUMNS} FROM activity
        ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY at DESC, id DESC LIMIT ?`;
      return db
        .prepare(sql)
        .all(...params, limit)
        .map((row) => fromRow(row));
    },

    /**
     * Removes rows older than `olderThan`, then the oldest rows until the log uses at most
     * `maxBytes`. Freed pages are reused by later rows, so the file stops growing at about that
     * size without a VACUUM.
     * @param {{ olderThan: number, maxBytes: number }} limits
     * @returns {number} Rows removed.
     */
    prune({ olderThan, maxBytes }) {
      let removed = Number(
        db.prepare('DELETE FROM activity WHERE at < ?').run(olderThan).changes ?? 0,
      );
      for (let round = 0; round < 50 && this.usedBytes() > maxBytes; round++) {
        const total = Number(db.prepare('SELECT COUNT(*) AS n FROM activity').get()?.n ?? 0);
        if (total === 0) break;
        // A tenth at a time: the size is per page, so one row more or less changes nothing.
        const cut = Math.max(1, Math.ceil(total / 10));
        removed += Number(
          db
            .prepare(
              'DELETE FROM activity WHERE id IN (SELECT id FROM activity ORDER BY at, id LIMIT ?)',
            )
            .run(cut).changes ?? 0,
        );
      }
      return removed;
    },

    /** Bytes of the file in use (free pages left by pruning don't count). @returns {number} */
    usedBytes() {
      const pages = Number(db.prepare('PRAGMA page_count').get()?.page_count ?? 0);
      const free = Number(db.prepare('PRAGMA freelist_count').get()?.freelist_count ?? 0);
      const size = Number(db.prepare('PRAGMA page_size').get()?.page_size ?? 4096);
      return (pages - free) * size;
    },
  };
}
