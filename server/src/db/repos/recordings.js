// SPDX-License-Identifier: AGPL-3.0-only

// The database side of event-day recordings (phase-17 P17.2): the trimmed copy of the database
// a recording starts from (`start.db`), and the rows the results digest is made of.

import { rmSync } from 'node:fs';
import { constants as sqliteConstants } from 'node:sqlite';
import { snapshotDatabase } from '../backup.js';
import { openDatabase } from '../sqlite.js';

/**
 * What a recording's `start.db` does with each table (phase-17 "The recording file"):
 * - `keep`: copied whole;
 * - `trim`: only the rows of the recorded event (and the other days of its multi-day event),
 *   its club and season, and the club's members;
 * - `empty`: no rows. Users, sessions, PIN hashes, keys, the change log, sync state and photos
 *   are never part of a recording.
 * A table added by a later migration must be listed here, or the recordings test fails, so
 * nothing new slips into recordings unnoticed.
 * @type {Readonly<Record<string, 'keep' | 'trim' | 'empty'>>}
 */
export const RECORDING_TABLES = Object.freeze({
  schema_migrations: 'keep',
  sqlite_sequence: 'keep',
  data_rev_seq: 'keep',

  clubs: 'trim',
  seasons: 'trim',
  season_classes: 'trim',
  season_points_table: 'trim',
  multi_day_events: 'trim',
  events: 'trim',
  event_run_groups: 'trim',
  event_class_run_groups: 'trim',
  event_stats: 'trim',
  participants: 'trim',
  members: 'trim',
  member_cars: 'trim',
  runs: 'trim',
  run_cone_hits: 'trim',
  timer_events: 'trim',
  worker_checkins: 'trim',
  settings: 'trim',

  announcements: 'empty',
  audit_log: 'empty',
  event_worker_pins: 'empty',
  sessions: 'empty',
  users: 'empty',
  replica_log: 'empty',
  sync_outbox: 'empty',
  sync_state: 'empty',
  sync_clubs: 'empty',
  sync_links: 'empty',
  sync_rm2_keys: 'empty',
  msr_clubs: 'empty',
  photos: 'empty',
  photo_cars: 'empty',
  photo_blocks: 'empty',
  photo_backup_removals: 'empty',
});

/**
 * Settings a replay needs: the timer settings (shared and per computer, `hardware@<install>`)
 * and which club is the demo club. Everything else (sync epochs, live URLs, the USB folder) is
 * about this computer or the live site, not the event.
 */
const KEPT_SETTINGS_SQL = "key NOT IN ('hardware', 'demo') AND key NOT LIKE 'hardware@%'";

/** Each `trim` table's DELETE, in an order where every rule only reads tables already trimmed. */
const TRIM_STEPS = [
  // The recorded event, plus the other days of its multi-day event (combined results need them).
  `DELETE FROM events WHERE id != :eventId AND (
     multi_day_id IS NULL
     OR multi_day_id IS NOT (SELECT multi_day_id FROM events WHERE id = :eventId))`,
  'DELETE FROM clubs WHERE id NOT IN (SELECT club_id FROM events)',
  `DELETE FROM seasons WHERE id NOT IN (SELECT season_id FROM events)
     AND id NOT IN (SELECT season_id FROM multi_day_events
                    WHERE id IN (SELECT multi_day_id FROM events))`,
  'DELETE FROM season_classes WHERE season_id NOT IN (SELECT id FROM seasons)',
  'DELETE FROM season_points_table WHERE season_id NOT IN (SELECT id FROM seasons)',
  `DELETE FROM multi_day_events
     WHERE id NOT IN (SELECT multi_day_id FROM events WHERE multi_day_id IS NOT NULL)`,
  'DELETE FROM event_run_groups WHERE event_id NOT IN (SELECT id FROM events)',
  'DELETE FROM event_class_run_groups WHERE event_id NOT IN (SELECT id FROM events)',
  'DELETE FROM event_stats WHERE event_id NOT IN (SELECT id FROM events)',
  'DELETE FROM participants WHERE event_id NOT IN (SELECT id FROM events)',
  // Every member of the club, not only those entered when recording starts: a walk-up
  // registered from the member list during the day must find their member row on replay.
  'DELETE FROM members WHERE club_id NOT IN (SELECT id FROM clubs)',
  'DELETE FROM member_cars WHERE member_id NOT IN (SELECT id FROM members)',
  'DELETE FROM runs WHERE event_id NOT IN (SELECT id FROM events)',
  'DELETE FROM run_cone_hits WHERE run_id NOT IN (SELECT id FROM runs)',
  'DELETE FROM timer_events WHERE event_id NOT IN (SELECT id FROM events)',
  'DELETE FROM worker_checkins WHERE event_id NOT IN (SELECT id FROM events)',
  `DELETE FROM settings WHERE ${KEPT_SETTINGS_SQL}`,
  // Photos aren't in a recording, so nothing may point at one.
  'UPDATE participants SET vehicle_photo_id = NULL WHERE vehicle_photo_id IS NOT NULL',
  'UPDATE member_cars SET photo_id = NULL WHERE photo_id IS NOT NULL',
];

/**
 * Every row of a recording's `start.db`, read only (P17.7: checking that an imported recording
 * really is anonymized), with each table's columns in order.
 * @param {string} file
 * @returns {{ rows: Record<string, Record<string, unknown>[]>, columns: Record<string, string[]>, freePages: number }}
 *   `freePages`: pages a VACUUM would have cleared, where old values can linger.
 */
export function snapshotRows(file) {
  const copy = openDatabase(file, { readOnly: true });
  try {
    const tables = copy
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
         ORDER BY name`,
      )
      .all()
      .map((r) => String(r.name));
    /** @type {Record<string, string[]>} */
    const columns = {};
    /** @type {Record<string, Record<string, unknown>[]>} */
    const rows = {};
    for (const t of tables) {
      // The names come from a file someone sent: quoted, so an odd one can't break the SQL.
      const quoted = `"${t.replaceAll('"', '""')}"`;
      columns[t] = copy.raw
        .prepare(`PRAGMA table_info(${quoted})`)
        .all()
        .map((c) => String(c.name));
      rows[t] = copy.prepare(`SELECT * FROM ${quoted} ORDER BY rowid`).all();
    }
    const freePages = Number(copy.raw.prepare('PRAGMA freelist_count').get()?.freelist_count ?? 0);
    return { rows, columns, freePages };
  } finally {
    copy.close();
  }
}

/**
 * Anonymizes a recording's `start.db` in place (P17.5): every row of every table goes through
 * `rewrite` (people first, so a member's made-up name is the one their entries get), then the
 * file is `VACUUM`ed so the old values don't stay behind in free pages. Revision counters that
 * the rename's triggers bump are put back.
 * @param {string} file
 * @param {(table: string, row: Record<string, unknown>) => Record<string, unknown>} rewrite
 * @returns {{ before: Record<string, Record<string, unknown>[]>, after: Record<string, Record<string, unknown>[]>, columns: Record<string, string[]> }}
 *   Every row before and after (for the leak check), and each table's columns in order.
 */
export function anonymizeSnapshot(file, rewrite) {
  const copy = openDatabase(file, { copy: true });
  try {
    const tables = copy
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
         ORDER BY name`,
      )
      .all()
      .map((r) => String(r.name));
    const order = ['members', 'participants', 'worker_checkins'];
    tables.sort((a, b) => {
      const ia = order.indexOf(a);
      const ib = order.indexOf(b);
      return (ia < 0 ? order.length : ia) - (ib < 0 ? order.length : ib);
    });
    /** @type {Record<string, string[]>} */
    const columns = {};
    for (const t of tables) {
      columns[t] = copy.raw
        .prepare(`PRAGMA table_info(${t})`)
        .all()
        .map((c) => String(c.name));
    }
    /** @param {string} t */
    const rowsOf = (t) => copy.prepare(`SELECT rowid AS _rowid, * FROM ${t} ORDER BY rowid`).all();
    /** @type {Record<string, Record<string, unknown>[]>} */
    const before = {};
    copy.transaction(() => {
      const revs = copy.prepare('SELECT id, data_rev FROM events').all();
      const seq = copy.prepare('SELECT n FROM data_rev_seq').all();
      for (const t of tables) {
        before[t] = [];
        for (const { _rowid, ...row } of rowsOf(t)) {
          before[t].push(row);
          const next = rewrite(t, row);
          const changed = Object.keys(row).filter((c) => next[c] !== row[c]);
          if (changed.length === 0) continue;
          copy
            .prepare(`UPDATE ${t} SET ${changed.map((c) => `${c} = ?`).join(', ')} WHERE rowid = ?`)
            .run(
              .../** @type {any[]} */ (changed.map((c) => next[c])),
              /** @type {any} */ (_rowid),
            );
        }
      }
      for (const r of revs) {
        copy.prepare('UPDATE events SET data_rev = ? WHERE id = ?').run(r.data_rev, r.id);
      }
      for (const r of seq) copy.prepare('UPDATE data_rev_seq SET n = ?').run(r.n);
      for (const [table, rule] of Object.entries(RECORDING_TABLES)) {
        if (rule === 'empty') copy.prepare(`DELETE FROM ${table}`).run();
      }
    });
    copy.exec('VACUUM');
    /** @type {Record<string, Record<string, unknown>[]>} */
    const after = {};
    for (const t of tables) after[t] = rowsOf(t).map(({ _rowid, ...row }) => row);
    return { before, after, columns };
  } finally {
    copy.close();
  }
}

/**
 * Writes the trimmed copy of the database a recording of `eventId` starts from: a consistent
 * snapshot (`VACUUM INTO`, so timing carries on meanwhile), then every row outside the event
 * removed as `RECORDING_TABLES` says, then `VACUUM` so removed rows don't stay behind in free
 * pages. Triggers stay (a replay needs them); the outbox rows they write while trimming are
 * removed with the rest.
 * @param {import('../sqlite.js').Db} db The live database.
 * @param {number} eventId
 * @param {string} file Where to write it; must not exist. Removed again if trimming fails.
 */
export function snapshotEvent(db, eventId, file) {
  snapshotDatabase(db, file);
  /** @type {import('../sqlite.js').Db | undefined} */
  let copy;
  try {
    // A copy: rollback journal (one file to zip) and foreign keys off, so a DELETE never
    // cascades into rows the rules below keep.
    copy = openDatabase(file, { copy: true });
    const target = copy;
    target.transaction(() => {
      for (const sql of TRIM_STEPS)
        target.prepare(sql).run(sql.includes(':eventId') ? { eventId } : {});
      for (const [table, rule] of Object.entries(RECORDING_TABLES)) {
        if (rule === 'empty') target.prepare(`DELETE FROM ${table}`).run();
      }
    });
    copy.exec('VACUUM');
    copy.close();
  } catch (err) {
    try {
      copy?.close();
    } catch {
      // Already closed.
    }
    rmSync(file, { force: true });
    throw err;
  }
}

/**
 * @typedef {{
 *   id: number, carNumber: string, className: string, paxClass: string, paxIndexE4: number,
 *   runGroup: string | null, checkedIn: boolean, teched: boolean, bestMs: number,
 *   bestPaxMs: number, rankOverall: number, rankPax: number, rankClass: number,
 *   classPointsE3: number, paxPointsE3: number, combinedMs: number | null,
 *   combinedPaxMs: number | null, rankCombinedOverall: number | null,
 *   rankCombinedPax: number | null, rankCombinedClass: number | null,
 *   combinedDays: number | null, combinedFlags: number | null,
 * }} DigestEntryRow
 * @typedef {{
 *   participantId: number, runNumber: number, driverRunNumber: number, session: number,
 *   status: 'Q' | 'F', rawMs: number, cones: number, penalty: string, totalMs: number,
 *   paxMs: number,
 * }} DigestRunRow
 */

/** @param {unknown} v */
const numOrNull = (v) => (v == null ? null : Number(v));

/** @param {import('../sqlite.js').Db} db */
export function recordingsRepo(db) {
  /** @type {Map<string, string[]>} */
  const columns = new Map();
  return {
    /**
     * What the results digest (domain/recording/digest.js) is made of, for one event. The run
     * group is given by name, since ids differ between a recording and its replay.
     * @param {number} eventId
     * @returns {{ entries: DigestEntryRow[], runs: DigestRunRow[] }}
     */
    digestRows(eventId) {
      const entries = db
        .prepare(
          `SELECT p.id, p.car_number, p.class_name, p.pax_class, p.pax_index_e4, g.name AS run_group,
             p.checked_in, p.teched, p.best_ms, p.best_pax_ms, p.rank_overall, p.rank_pax,
             p.rank_class, p.class_points_e3, p.pax_points_e3, p.combined_ms, p.combined_pax_ms,
             p.rank_combined_overall, p.rank_combined_pax, p.rank_combined_class,
             p.combined_days, p.combined_flags
           FROM participants p LEFT JOIN event_run_groups g ON g.id = p.run_group_id
           WHERE p.event_id = ? ORDER BY p.id`,
        )
        .all(eventId)
        .map((r) => ({
          id: Number(r.id),
          carNumber: String(r.car_number),
          className: String(r.class_name),
          paxClass: String(r.pax_class),
          paxIndexE4: Number(r.pax_index_e4),
          runGroup: r.run_group == null ? null : String(r.run_group),
          checkedIn: Boolean(r.checked_in),
          teched: Boolean(r.teched),
          bestMs: Number(r.best_ms),
          bestPaxMs: Number(r.best_pax_ms),
          rankOverall: Number(r.rank_overall),
          rankPax: Number(r.rank_pax),
          rankClass: Number(r.rank_class),
          classPointsE3: Number(r.class_points_e3),
          paxPointsE3: Number(r.pax_points_e3),
          combinedMs: numOrNull(r.combined_ms),
          combinedPaxMs: numOrNull(r.combined_pax_ms),
          rankCombinedOverall: numOrNull(r.rank_combined_overall),
          rankCombinedPax: numOrNull(r.rank_combined_pax),
          rankCombinedClass: numOrNull(r.rank_combined_class),
          combinedDays: numOrNull(r.combined_days),
          combinedFlags: numOrNull(r.combined_flags),
        }));
      const runs = db
        .prepare(
          `SELECT participant_id, run_number, driver_run_number, session, status, raw_ms, cones,
             penalty, total_ms, pax_ms
           FROM runs WHERE event_id = ? ORDER BY run_number, id`,
        )
        .all(eventId)
        .map((r) => ({
          participantId: Number(r.participant_id),
          runNumber: Number(r.run_number),
          driverRunNumber: Number(r.driver_run_number),
          session: Number(r.session),
          status: /** @type {'Q' | 'F'} */ (String(r.status)),
          rawMs: Number(r.raw_ms),
          cones: Number(r.cones),
          penalty: String(r.penalty),
          totalMs: Number(r.total_ms),
          paxMs: Number(r.pax_ms),
        }));
      return { entries, runs };
    },

    /**
     * Which event or club a write names, from the first part of its path (`/runs/12/cones` names
     * run 12, so its event). Null when the row doesn't exist.
     * @param {'events' | 'participants' | 'runs' | 'worker-checkins' | 'members' | 'seasons' | 'clubs'} kind
     * @param {number} id
     * @returns {{ eventId: number | null, clubId: number } | null}
     */
    scopeOf(kind, id) {
      const sql = {
        events: 'SELECT id AS event_id, club_id FROM events WHERE id = ?',
        participants: `SELECT e.id AS event_id, e.club_id FROM participants p
          JOIN events e ON e.id = p.event_id WHERE p.id = ?`,
        runs: 'SELECT e.id AS event_id, e.club_id FROM runs r JOIN events e ON e.id = r.event_id WHERE r.id = ?',
        'worker-checkins': `SELECT e.id AS event_id, e.club_id FROM worker_checkins w
          JOIN events e ON e.id = w.event_id WHERE w.id = ?`,
        members: 'SELECT NULL AS event_id, club_id FROM members WHERE id = ?',
        seasons: 'SELECT NULL AS event_id, club_id FROM seasons WHERE id = ?',
        clubs: 'SELECT NULL AS event_id, id AS club_id FROM clubs WHERE id = ?',
      }[kind];
      const row = db.prepare(sql).get(id);
      if (!row) return null;
      return {
        eventId: row.event_id == null ? null : Number(row.event_id),
        clubId: Number(row.club_id),
      };
    },

    /**
     * A table's column names in order, as a changeset lists their values.
     * @param {string} table
     * @returns {string[]}
     */
    columnsOf(table) {
      let names = columns.get(table);
      if (!names) {
        if (!(table in RECORDING_TABLES)) return [];
        names = db
          .prepare(`PRAGMA table_info("${table.replaceAll('"', '""')}")`)
          .all()
          .map((r) => String(r.name));
        columns.set(table, names);
      }
      return names;
    },

    /**
     * Which event or club one changed row belongs to, so a change no recorded input made reaches
     * only that event's recording. `row` holds what the change carries (all of an inserted or
     * deleted row; the key and changed columns of an update), and the rest is looked up in the
     * live database, where an updated row still is. Null for rows no recording holds (settings,
     * sessions, users…) and rows that can't be placed.
     * @param {string} table
     * @param {Record<string, unknown>} row
     * @returns {{ eventId: number | null, clubId: number | null } | null}
     */
    rowScope(table, row) {
      const num = (/** @type {unknown} */ v) => (v === undefined || v === null ? null : Number(v));
      /** @param {string} sql @param {unknown} id @returns {{ eventId: number | null, clubId: number | null } | null} */
      const lookup = (sql, id) => {
        if (id === undefined || id === null) return null;
        const r = db.prepare(sql).get(/** @type {any} */ (id));
        return r ? { eventId: num(r.event_id), clubId: num(r.club_id) } : null;
      };
      const ofEvent = (/** @type {unknown} */ eventId) =>
        lookup('SELECT id AS event_id, club_id FROM events WHERE id = ?', eventId) ??
        (eventId == null ? null : { eventId: num(eventId), clubId: null });
      switch (table) {
        case 'events':
          return {
            eventId: num(row.id),
            clubId: num(row.club_id) ?? ofEvent(row.id)?.clubId ?? null,
          };
        case 'participants':
        case 'runs':
        case 'timer_events':
        case 'worker_checkins':
        case 'event_run_groups': {
          if (row.event_id !== undefined) return ofEvent(row.event_id);
          const found = lookup(`SELECT event_id FROM ${table} WHERE id = ?`, row.id);
          return found ? ofEvent(found.eventId) : null;
        }
        case 'event_class_run_groups':
        case 'event_stats':
          return ofEvent(row.event_id);
        case 'run_cone_hits': {
          const found = lookup('SELECT event_id FROM runs WHERE id = ?', row.run_id);
          return found ? ofEvent(found.eventId) : null;
        }
        case 'clubs':
          return { eventId: null, clubId: num(row.id) };
        case 'members':
        case 'seasons':
        case 'multi_day_events':
          return row.club_id !== undefined
            ? { eventId: null, clubId: num(row.club_id) }
            : lookup(`SELECT NULL AS event_id, club_id FROM ${table} WHERE id = ?`, row.id);
        case 'member_cars': {
          const memberId =
            row.member_id ??
            lookup(
              'SELECT member_id AS event_id, NULL AS club_id FROM member_cars WHERE id = ?',
              row.id,
            )?.eventId;
          return lookup('SELECT NULL AS event_id, club_id FROM members WHERE id = ?', memberId);
        }
        case 'season_classes':
        case 'season_points_table':
          return lookup(
            'SELECT NULL AS event_id, club_id FROM seasons WHERE id = ?',
            row.season_id ??
              lookup(
                `SELECT season_id AS event_id, NULL AS club_id FROM ${table} WHERE id = ?`,
                row.id,
              )?.eventId,
          );
        default:
          return null;
      }
    },

    /**
     * The newest id in each table (P17.4): taken before a replayed request, so `idsAfter` can
     * say which rows it added. Only tables with an integer `id`, named by the caller from a fixed
     * list (services/recording.js INSERTED_TABLES).
     * @param {readonly string[]} tables
     * @returns {Record<string, number>}
     */
    idMarks(tables) {
      /** @type {Record<string, number>} */
      const marks = {};
      for (const t of tables) {
        if (!/^[a-z_]+$/.test(t)) continue;
        marks[t] = Number(db.prepare(`SELECT coalesce(max(id), 0) AS n FROM "${t}"`).get()?.n ?? 0);
      }
      return marks;
    },

    /**
     * Ids of the rows added since `idMarks`, oldest first.
     * @param {Record<string, number>} marks
     * @returns {Record<string, number[]>}
     */
    idsAfter(marks) {
      /** @type {Record<string, number[]>} */
      const out = {};
      for (const [t, mark] of Object.entries(marks)) {
        out[t] = db
          .prepare(`SELECT id FROM "${t}" WHERE id > ? ORDER BY id`)
          .all(mark)
          .map((r) => Number(r.id));
      }
      return out;
    },

    /**
     * A user a replay signs in as (P17.4): `start.db` holds no users, so each recorded actor is
     * made again with the same id, role and club, and no password.
     * @param {{ id: number, role: string, clubId: number | null }} actor
     */
    addReplayUser({ id, role, clubId }) {
      const now = db.clock();
      db.prepare(
        `INSERT OR IGNORE INTO users (id, club_id, username, display_name, email, password_hash,
           role, must_change_password, disabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, '', NULL, ?, 0, 0, ?, ?)`,
      ).run(id, clubId, `replay-${id}`, `Replay ${role}`, role, now, now);
    },

    /**
     * A PIN row a replayed worker session hangs on (P17.4); the hash matches no PIN.
     * @param {{ eventId: number, role: string }} worker
     * @returns {number} Its id.
     */
    addReplayPin({ eventId, role }) {
      return Number(
        db
          .prepare(
            `INSERT INTO event_worker_pins (event_id, role, pin_hash, expires_at)
             VALUES (?, ?, 'replay', ?)`,
          )
          .run(eventId, role, 8_640_000_000_000_000).lastInsertRowid,
      );
    },

    /**
     * Applies a recorded `change` input (P17.4). Its rows already hold what triggers wrote on
     * the day, so a row the triggers just wrote again is replaced with the recorded one, and a
     * change to a row that isn't there is left out.
     * @param {Uint8Array} changeset
     * @returns {boolean} Whether it applied without being aborted.
     */
    applyChange(changeset) {
      const {
        SQLITE_CHANGESET_DATA,
        SQLITE_CHANGESET_CONFLICT,
        SQLITE_CHANGESET_REPLACE,
        SQLITE_CHANGESET_OMIT,
      } = sqliteConstants;
      return db.raw.applyChangeset(changeset, {
        onConflict: (type) =>
          type === SQLITE_CHANGESET_DATA || type === SQLITE_CHANGESET_CONFLICT
            ? SQLITE_CHANGESET_REPLACE
            : SQLITE_CHANGESET_OMIT,
      });
    },

    /**
     * Every table in the database, for the test that each one has a rule.
     * @returns {string[]}
     */
    tableNames() {
      return db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((r) => String(r.name));
    },
  };
}
