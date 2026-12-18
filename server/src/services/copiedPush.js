// SPDX-License-Identifier: AGPL-3.0-only

// A backup computer's screens follow the copy (phase 12, P12.7b). On the main computer the
// timing service tells the streams after each operation; on a backup computer the changes arrive
// as changesets, so after each applied batch this works out which events and runs changed and
// has the timing service tell their streams, at most once per event every 500 ms (trailing
// edge: the last change of a burst always goes out, so a screen never stops one change behind).

import { readChangeset } from '../db/changeset.js';
import { copiedRowsRepo } from '../db/repos/copiedRows.js';
import { eventsRepo } from '../db/repos/events.js';
import { SCORED_COLUMNS } from '../db/repos/participants.js';
import { EVENTS, STREAMS } from '../realtime/events.js';
import { regSnapshotOf } from '../realtime/snapshots.js';
import { announcementsPublisher } from './announcements.js';

/** At most one push per event in this long. */
export const PUSH_EVERY_MS = 500;

/** Tables no screen of an event shows: changes to them push nothing. */
const UNSEEN = new Set([
  'audit_log',
  'event_worker_pins',
  'schema_migrations',
  'sessions',
  'settings',
  'sqlite_sequence',
  'users',
]);
/** …and so are these families. */
const UNSEEN_PREFIXES = ['replica_', 'sync_', 'recording', 'msr_', 'photo', 'backup'];

/** Tables the registration stream (check-in, tech, the Time Keeper's driver names) shows. */
const REG_TABLES = new Set(['participants', 'worker_checkins']);

/**
 * @typedef {{ runIds: Set<number>, removedRunIds: Set<number>, reg: boolean, announcements: boolean }} EventChanges
 */

/**
 * Whether a change shows on the registration stream: an added or removed row, or an update to
 * more than the cached results the timing service writes back after every finish.
 * @param {string} table
 * @param {import('../db/changeset.js').RowChange} change
 * @param {string[]} columns
 */
function changesRegistration(table, change, columns) {
  if (change.op !== 'update' || table !== 'participants') return true;
  return columns.some(
    (name, i) =>
      change.new?.[i] !== undefined &&
      name !== 'id' &&
      name !== 'updated_at' &&
      !SCORED_COLUMNS.has(name),
  );
}

/**
 * Which events and runs a batch of change log entries touched. Read after the batch is applied
 * (an UPDATE carries only the changed columns, so a row's event is read from the row itself).
 * A change to anything that isn't one event's (classes, PAX indexes, a season) counts for the
 * live event.
 * @param {import('../db/sqlite.js').Db} db
 * @param {ReturnType<typeof copiedRowsRepo>} rows
 * @param {{ changeset: Uint8Array }[]} entries
 * @returns {Map<number, EventChanges>}
 */
export function changedEvents(db, rows, entries) {
  /** @type {Map<number, EventChanges>} */
  const changed = new Map();
  /** @param {number | null} eventId */
  const of = (eventId) => {
    if (eventId === null || !Number.isSafeInteger(eventId)) return null;
    let entry = changed.get(eventId);
    if (!entry) {
      entry = { runIds: new Set(), removedRunIds: new Set(), reg: false, announcements: false };
      changed.set(eventId, entry);
    }
    return entry;
  };
  let broad = false;
  for (const { changeset } of entries) {
    for (const change of readChangeset(changeset)) {
      const { table } = change;
      if (UNSEEN.has(table) || UNSEEN_PREFIXES.some((p) => table.startsWith(p))) continue;
      const columns = rows.columns(table);
      /** @param {string} name */
      const columnValue = (name) => {
        const i = columns.indexOf(name);
        if (i < 0) return undefined;
        const v = change.new?.[i] ?? change.old?.[i];
        return typeof v === 'number' ? v : undefined;
      };
      if (table === 'events') {
        of(columnValue('id') ?? null);
      } else if (table === 'run_cone_hits') {
        const runId = columnValue('run_id');
        if (runId !== undefined) of(rows.eventOfRun(runId))?.runIds.add(runId);
      } else if (columns.includes('event_id')) {
        const id = columnValue('id');
        // A delete and an insert carry every column; an update carries the key and what changed.
        let eventId = columnValue('event_id') ?? null;
        if (eventId === null && id !== undefined && columns.includes('id')) {
          eventId = rows.eventOf(table, id);
        }
        const entry = of(eventId);
        if (entry && REG_TABLES.has(table) && changesRegistration(table, change, columns)) {
          entry.reg = true;
        }
        if (entry && table === 'announcements') entry.announcements = true;
        if (entry && table === 'runs' && id !== undefined) {
          if (change.op === 'delete') entry.removedRunIds.add(id);
          else entry.runIds.add(id);
        }
      } else if (table === 'multi_day_events') {
        // Its rules decide every day's combined results, whichever event is live.
        const id = columnValue('id');
        if (id !== undefined) for (const day of rows.daysOf(id)) of(day);
      } else {
        broad = true;
      }
    }
  }
  if (broad) of(eventsRepo(db).getLive()?.id ?? null);
  return changed;
}

/**
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {{ publishCopied: (eventId: number, changed: { runIds: Iterable<number>, removedRunIds: Iterable<number> }) => void }} deps.timing
 * @param {import('../realtime/hub.js').Hub} [deps.hub] For the registration and announcements streams.
 * @param {() => void} [deps.refreshAll] When a batch can't be read: every screen and cache starts
 *   again from the database, so nothing stays stale.
 * @param {import('../log.js').Logger} [deps.log]
 * @param {(fn: () => void, ms: number) => unknown} [deps.setTimer]
 * @param {(timer: any) => void} [deps.clearTimer]
 */
export function createCopiedPush({
  db,
  timing,
  hub,
  refreshAll = () => {},
  log,
  setTimer = (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimer = (t) => clearTimeout(t),
}) {
  const rows = copiedRowsRepo(db);
  const regSnapshot = regSnapshotOf(db);
  const publishAnnouncements = hub && announcementsPublisher({ db, hub });
  /** @type {Map<number, EventChanges>} Waiting for the event's window to end. */
  const waiting = new Map();
  /** @type {Map<number, unknown>} Events inside their 500 ms window. */
  const windows = new Map();

  /** @param {number} eventId @param {EventChanges} changes */
  function push(eventId, changes) {
    try {
      timing.publishCopied(eventId, changes);
      // A driver registered, edited or checked in on the main computer: the check-in, tech and
      // Time Keeper screens name runs from this stream.
      if (changes.reg) hub?.publish(eventId, STREAMS.REG, EVENTS.REG_INIT, regSnapshot(eventId));
      if (changes.announcements) publishAnnouncements?.(eventId);
    } catch (err) {
      log?.warn(`Backup computer: could not update the screens of event ${eventId}`, { err });
    }
    windows.set(
      eventId,
      setTimer(() => {
        windows.delete(eventId);
        const next = waiting.get(eventId);
        if (next) {
          waiting.delete(eventId);
          push(eventId, next);
        }
      }, PUSH_EVERY_MS),
    );
  }

  return {
    /**
     * After a batch was applied.
     * @param {{ changeset: Uint8Array }[]} entries
     */
    applied(entries) {
      let changed;
      try {
        changed = changedEvents(db, rows, entries);
      } catch (err) {
        log?.warn('Backup computer: could not read which events changed', { err });
        refreshAll();
        return;
      }
      for (const [eventId, changes] of changed) {
        if (!windows.has(eventId)) {
          push(eventId, changes);
          continue;
        }
        const pending = waiting.get(eventId);
        if (!pending) {
          waiting.set(eventId, changes);
          continue;
        }
        pending.reg ||= changes.reg;
        pending.announcements ||= changes.announcements;
        for (const id of changes.runIds) {
          pending.runIds.add(id);
          pending.removedRunIds.delete(id);
        }
        for (const id of changes.removedRunIds) {
          pending.removedRunIds.add(id);
          pending.runIds.delete(id);
        }
      }
    },

    /** The database was swapped for a new copy: forget tables and anything waiting. */
    reset() {
      rows.reset();
      for (const timer of windows.values()) clearTimer(timer);
      windows.clear();
      waiting.clear();
    },
  };
}
