// SPDX-License-Identifier: AGPL-3.0-only

// Live results sync (phase-10 P10.1): the club keys, which events are published, and the outbox
// that migration 010's triggers fill. See conversion/sync-protocol.md.

/**
 * @typedef {'event' | 'participant' | 'run' | 'stats' | 'photo'} ChangeKind
 */

/**
 * One waiting change: "this row changed (or went away), send it as it is now".
 * @typedef {object} OutboxRow
 * @property {number} id The change id; higher is newer.
 * @property {number} clubId
 * @property {number} eventId
 * @property {string} liveId
 * @property {ChangeKind} kind
 * @property {number} rowId 0 for `event` and `stats`.
 * @property {boolean} deleted
 */

/**
 * A published event.
 * @typedef {object} SyncState
 * @property {number} eventId
 * @property {number} clubId
 * @property {string} liveId
 * @property {boolean} enabled
 * @property {boolean} needsFull The whole event goes next (first publish, after a restore, or
 *   the live server asked for it).
 * @property {number} fullGen Raised with each new ask for a whole send.
 * @property {string | null} liveUrl
 * @property {number | null} lastSentAt
 * @property {string | null} lastError
 * @property {boolean} lastErrorOffline The last failure was "could not reach the server".
 */

/**
 * The club on live.axti.me that a key belongs to.
 * @typedef {{ name: string, url: string }} LiveClub
 */

/** @param {Record<string, unknown>} row @returns {OutboxRow} */
const toOutboxRow = (row) => ({
  id: Number(row.id),
  clubId: Number(row.club_id),
  eventId: Number(row.event_id),
  liveId: String(row.live_id),
  kind: /** @type {ChangeKind} */ (row.kind),
  rowId: Number(row.row_id),
  deleted: row.deleted === 1,
});

/** @param {Record<string, unknown> | undefined} row @returns {SyncState | null} */
const toState = (row) =>
  row
    ? {
        eventId: Number(row.event_id),
        clubId: Number(row.club_id),
        liveId: String(row.live_id),
        enabled: row.enabled === 1,
        needsFull: row.needs_full === 1,
        fullGen: Number(row.full_gen),
        liveUrl: row.live_url === null ? null : String(row.live_url),
        lastSentAt: row.last_sent_at === null ? null : Number(row.last_sent_at),
        lastError: row.last_error === null ? null : String(row.last_error),
        lastErrorOffline: row.last_error_offline === 1,
      }
    : null;

const STATE = `SELECT event_id, club_id, live_id, enabled, needs_full, full_gen, live_url,
  last_sent_at, last_error, last_error_offline FROM sync_state`;

/** @param {import('../sqlite.js').Db} db */
export function syncRepo(db) {
  return {
    /** @param {number} clubId @returns {string | null} */
    clubKey(clubId) {
      const row = db.prepare('SELECT club_key FROM sync_clubs WHERE club_id = ?').get(clubId);
      return row ? String(row.club_key) : null;
    },

    /**
     * Sets or (with null) removes a club's key, with the live club it belongs to when known
     * (a new key forgets the old one's club).
     * @param {number} clubId
     * @param {string | null} key
     * @param {LiveClub | null} [liveClub]
     */
    setClubKey(clubId, key, liveClub = null) {
      if (key === null) {
        db.prepare('DELETE FROM sync_clubs WHERE club_id = ?').run(clubId);
        return;
      }
      db.prepare(
        `INSERT INTO sync_clubs (club_id, club_key, updated_at, live_name, live_url)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (club_id) DO UPDATE SET club_key = excluded.club_key,
           updated_at = excluded.updated_at, live_name = excluded.live_name,
           live_url = excluded.live_url`,
      ).run(clubId, key, db.clock(), liveClub?.name ?? null, liveClub?.url ?? null);
    },

    /** The live club a club's key belongs to, when known. @param {number} clubId @returns {LiveClub | null} */
    liveClub(clubId) {
      const row = db
        .prepare('SELECT live_name, live_url FROM sync_clubs WHERE club_id = ?')
        .get(clubId);
      if (!row || row.live_name === null) return null;
      return {
        name: String(row.live_name),
        url: row.live_url === null ? '' : String(row.live_url),
      };
    },

    /** Notes which live club the key belongs to (after a test). @param {number} clubId @param {LiveClub} liveClub */
    setLiveClub(clubId, liveClub) {
      db.prepare('UPDATE sync_clubs SET live_name = ?, live_url = ? WHERE club_id = ?').run(
        liveClub.name,
        liveClub.url,
        clubId,
      );
    },

    /** @param {number} eventId @returns {SyncState | null} */
    state(eventId) {
      return toState(db.prepare(`${STATE} WHERE event_id = ?`).get(eventId));
    },

    /** @param {string} liveId @returns {SyncState | null} */
    stateByLiveId(liveId) {
      return toState(db.prepare(`${STATE} WHERE live_id = ?`).get(liveId));
    },

    /** Every published event, enabled or paused. @returns {SyncState[]} */
    states() {
      return db
        .prepare(`${STATE} ORDER BY event_id`)
        .all()
        .map((row) => /** @type {SyncState} */ (toState(row)));
    },

    /**
     * Publishes an event, or turns a paused one back on. Either way the whole event goes next,
     * since nothing was noted while it was off. The live id is kept once made.
     * @param {{ eventId: number, clubId: number, liveId: string }} args
     */
    publish({ eventId, clubId, liveId }) {
      const now = db.clock();
      db.prepare(
        `INSERT INTO sync_state (event_id, club_id, live_id, enabled, needs_full, created_at,
           updated_at) VALUES (?, ?, ?, 1, 1, ?, ?)
         ON CONFLICT (event_id) DO UPDATE SET enabled = 1, needs_full = 1,
           full_gen = full_gen + 1,
           updated_at = excluded.updated_at`,
      ).run(eventId, clubId, liveId, now, now);
    },

    /**
     * Stops noting changes for an event. What was waiting is dropped: turning it back on sends
     * the whole event anyway. The event stays on the live server.
     * @param {number} eventId
     */
    pause(eventId) {
      db.prepare('UPDATE sync_state SET enabled = 0, updated_at = ? WHERE event_id = ?').run(
        db.clock(),
        eventId,
      );
      db.prepare(
        'DELETE FROM sync_outbox WHERE live_id = (SELECT live_id FROM sync_state WHERE event_id = ?)',
      ).run(eventId);
    },

    /**
     * Marks events to be sent whole next time: one, or every published event (after a restore,
     * when change ids may have gone back).
     * @param {number} [eventId]
     */
    needFull(eventId) {
      if (eventId === undefined) {
        db.prepare('UPDATE sync_state SET needs_full = 1, full_gen = full_gen + 1').run();
      } else {
        db.prepare(
          'UPDATE sync_state SET needs_full = 1, full_gen = full_gen + 1 WHERE event_id = ?',
        ).run(eventId);
      }
    },

    /**
     * Notes an event's `stats` change again, as the event_stats triggers do (migration 010), for
     * a change they don't see: the event's numbers (phase-18 P18.7) moved, or the club turned
     * sharing them on or off. Only for a published event that has stats.
     * @param {number} eventId
     */
    noteStats(eventId) {
      const state = db
        .prepare(
          `SELECT s.club_id, s.live_id FROM sync_state s JOIN event_stats st USING (event_id)
           WHERE s.event_id = ? AND s.enabled = 1`,
        )
        .get(eventId);
      if (!state) return;
      db.prepare(`DELETE FROM sync_outbox WHERE live_id = ? AND kind = 'stats' AND row_id = 0`).run(
        state.live_id,
      );
      db.prepare(
        `INSERT INTO sync_outbox (club_id, event_id, live_id, kind, row_id, deleted)
         VALUES (?, ?, ?, 'stats', 0, 0)`,
      ).run(state.club_id, eventId, state.live_id);
    },

    /**
     * Published events that have stats, for the given clubs, each with a key that changes when
     * its numbers may (phase-18 P18.7): its own data revision and date, and a fingerprint of the
     * club's earlier events (which decide who is a first-timer), earlier as `stats.earlier()`
     * counts it (an earlier date, or the same date and a lower id): how many there are, their
     * ids added up (an event moved in or out, or deleted) and their newest data revision (data
     * revisions come from one sequence, so any change to one of them raises it).
     * @param {readonly number[]} clubIds
     * @returns {{ eventId: number, clubId: number, key: string }[]}
     */
    statsRevs(clubIds) {
      if (clubIds.length === 0) return [];
      return db
        .prepare(
          `SELECT s.event_id, s.club_id, e.data_rev, e.date,
             (SELECT COUNT(*) || '.' || TOTAL(p.id) || '.' || IFNULL(MAX(p.data_rev), 0)
              FROM events p WHERE p.club_id = e.club_id
                AND (p.date < e.date OR (p.date = e.date AND p.id < e.id))) AS earlier_rev
           FROM sync_state s
           JOIN events e ON e.id = s.event_id JOIN event_stats st ON st.event_id = s.event_id
           WHERE s.enabled = 1 AND s.club_id IN (SELECT value FROM json_each(?))
           ORDER BY s.event_id`,
        )
        .all(JSON.stringify(clubIds))
        .map((r) => ({
          eventId: Number(r.event_id),
          clubId: Number(r.club_id),
          key: `${r.data_rev}:${r.date}:${r.earlier_rev}`,
        }));
    },

    /**
     * Waiting changes, oldest first: all of them, or only one club's (so a club whose key the
     * server refuses can't fill a request ahead of the other clubs' changes).
     * @param {{ limit?: number, clubId?: number, photos?: boolean }} [options] `photos: false`
     *   leaves photo changes out (a live server that doesn't take photos, or not known yet).
     * @returns {OutboxRow[]}
     */
    pending({ limit = 1000, clubId, photos = true } = {}) {
      const where = [];
      /** @type {import('node:sqlite').SQLInputValue[]} */
      const args = [];
      if (clubId !== undefined) {
        where.push('club_id = ?');
        args.push(clubId);
      }
      if (!photos) where.push("kind <> 'photo'");
      args.push(limit);
      return db
        .prepare(
          `SELECT id, club_id, event_id, live_id, kind, row_id, deleted FROM sync_outbox
           ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id LIMIT ?`,
        )
        .all(...args)
        .map(toOutboxRow);
    },

    /**
     * Whether a club has changes waiting (photo changes only when `photos`): photo files wait
     * for these (phase-13 P13.7).
     * @param {number} clubId
     * @param {{ photos?: boolean }} [options]
     */
    hasPending(clubId, { photos = true } = {}) {
      const row = db
        .prepare(
          `SELECT 1 AS found FROM sync_outbox WHERE club_id = ?${photos ? '' : " AND kind <> 'photo'"} LIMIT 1`,
        )
        .get(clubId);
      return row !== undefined;
    },

    /**
     * Drops a club's waiting photo changes: its live server doesn't take photos.
     * @param {number} clubId
     */
    dropPhotoChanges(clubId) {
      db.prepare("DELETE FROM sync_outbox WHERE club_id = ? AND kind = 'photo'").run(clubId);
    },

    /** Clubs that have a key, by id. @returns {{ clubId: number, key: string }[]} */
    keyedClubs() {
      return db
        .prepare('SELECT club_id, club_key FROM sync_clubs ORDER BY club_id')
        .all()
        .map((r) => ({ clubId: Number(r.club_id), key: String(r.club_key) }));
    },

    /** Drops the waiting changes of clubs that no longer exist. */
    dropOrphans() {
      db.prepare('DELETE FROM sync_outbox WHERE club_id NOT IN (SELECT id FROM clubs)').run();
    },

    /** How many changes wait, per event id. @returns {Map<number, number>} */
    pendingCounts() {
      const rows = db
        .prepare('SELECT event_id, COUNT(*) AS n FROM sync_outbox GROUP BY event_id')
        .all();
      return new Map(rows.map((r) => [Number(r.event_id), Number(r.n)]));
    },

    /**
     * Takes sent changes out, by id: a newer change to the same row has a new id and stays.
     * @param {readonly number[]} ids
     */
    removeSent(ids) {
      const remove = db.prepare('DELETE FROM sync_outbox WHERE id = ?');
      for (const id of ids) remove.run(id);
    },

    /**
     * Takes out every waiting change of an event up to `throughId`: sent as part of the whole
     * event.
     * @param {string} liveId
     * @param {number} throughId
     */
    removeCoveredBy(liveId, throughId) {
      db.prepare('DELETE FROM sync_outbox WHERE live_id = ? AND id <= ?').run(liveId, throughId);
    },

    /**
     * A fresh change id, higher than any the outbox has handed out: the id every row of a
     * whole-event send carries.
     * @returns {number}
     */
    nextChangeId() {
      db.prepare(
        `INSERT INTO sqlite_sequence (name, seq) SELECT 'sync_outbox', 0
         WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'sync_outbox')`,
      ).run();
      const row = db
        .prepare(
          "UPDATE sqlite_sequence SET seq = seq + 1 WHERE name = 'sync_outbox' RETURNING seq",
        )
        .get();
      return Number(row?.seq);
    },

    /**
     * What the live server said about an event after a send. Only the event with this live id
     * is touched: its local id may belong to another event by now. A whole send clears the ask
     * for one only if no newer ask came in since (`fullGen`). A failure notes whether the server
     * could not be reached at all (`offline`) or answered with an error.
     * @param {string} liveId
     * @param {{ at: number, url?: string | null, fullGen?: number | null, error?: string | null,
     *   offline?: boolean }} result
     */
    recordSend(liveId, { at, url, fullGen = null, error = null, offline = false }) {
      if (error) {
        db.prepare(
          `UPDATE sync_state SET last_error = ?, last_error_offline = ?, updated_at = ?
           WHERE live_id = ?`,
        ).run(error, offline ? 1 : 0, at, liveId);
        return;
      }
      db.prepare(
        `UPDATE sync_state SET last_sent_at = ?, last_error = NULL, last_error_offline = 0,
           updated_at = ?,
           live_url = COALESCE(?, live_url),
           needs_full = CASE WHEN full_gen = ? THEN 0 ELSE needs_full END
         WHERE live_id = ?`,
      ).run(at, at, url ?? null, fullGen ?? -1, liveId);
    },
  };
}
