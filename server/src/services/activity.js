// SPDX-License-Identifier: AGPL-3.0-only

// The activity log (phase-17 P17.1): who did what, from which device and app version, and whether
// it worked, for an admin debugging at the track. Entries wait in memory and are saved once a
// second in one transaction, so a request never waits for the disk; reads are only counted, per
// minute, so fifty phones on the results page don't bury the rest. Nothing here may stop or slow
// timing: a failure to save is logged once and the batch is dropped.

import { activityRepo } from '../db/repos/activity.js';

/** @typedef {import('../db/repos/activity.js').ActivityEntry} ActivityEntry */
/** @typedef {import('../db/repos/activity.js').ActivityFilter} ActivityFilter */

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** How long the log is kept (Chris, 2026-12-17: 60 days or 100 MB, whichever is smaller). */
export const ACTIVITY_LIMITS = Object.freeze({
  maxAgeMs: 60 * DAY_MS,
  maxBytes: 100 * 1024 * 1024,
});

/** A batch past this size is saved at once instead of waiting for the next second. */
const FLUSH_AT = 2000;

/**
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db The activity database (db/activity.js).
 * @param {() => number} [deps.clock]
 * @param {import('../log.js').Logger} [deps.log]
 * @param {{ maxAgeMs: number, maxBytes: number }} [deps.limits]
 */
export function createActivityLog({ db, clock = Date.now, log, limits = ACTIVITY_LIMITS }) {
  const repo = activityRepo(db);
  /** @type {ActivityEntry[]} */
  let pending = [];
  /** Counted lines (reads and the like) of each minute, by what they count. */
  /** @type {Map<string, ActivityEntry>} */
  const reads = new Map();
  let warned = false;
  /** @type {ReturnType<typeof setInterval> | null} */
  let flushTimer = null;
  /** @type {ReturnType<typeof setInterval> | null} */
  let pruneTimer = null;

  /** @param {boolean} all Also the minute still being counted. */
  function takeReads(all) {
    const thisMinute = Math.floor(clock() / MINUTE_MS) * MINUTE_MS;
    for (const [key, entry] of reads) {
      if (all || entry.at < thisMinute) {
        pending.push(entry);
        reads.delete(key);
      }
    }
  }

  function flush({ allReads = false } = {}) {
    takeReads(allReads);
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    try {
      repo.insertMany(batch);
    } catch (err) {
      if (!warned) {
        warned = true;
        log?.warn(`Could not save the activity log: ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  return {
    /**
     * Adds one line. Fields left out are empty.
     * @param {Partial<ActivityEntry> & Pick<ActivityEntry, 'action'>} entry
     */
    record(entry) {
      pending.push({
        at: entry.at ?? clock(),
        actor: entry.actor ?? 'visitor',
        role: entry.role ?? null,
        clubId: entry.clubId ?? null,
        eventId: entry.eventId ?? null,
        session: entry.session ?? null,
        ip: entry.ip ?? null,
        app: entry.app ?? 'unknown',
        appVersion: entry.appVersion ?? null,
        action: entry.action,
        status: entry.status ?? null,
        errorCode: entry.errorCode ?? null,
        ms: entry.ms ?? null,
        count: entry.count ?? 1,
      });
      if (pending.length >= FLUSH_AT) flush();
    },

    /**
     * Counts one line in its minute instead of writing it: one line per minute for each kind of
     * thing (who, action, result and, for visitors, address). Visitors' reads, connects and
     * refusals go this way, so fifty phones, or someone sending junk, can't bury the rest.
     * @param {{ actor: string, action: string, status?: number | null, ip?: string | null, app?: string, errorCode?: string | null, at?: number }} line
     */
    count({
      actor,
      action,
      status = null,
      ip = null,
      app = 'unknown',
      errorCode = null,
      at = clock(),
    }) {
      const minute = Math.floor(at / MINUTE_MS) * MINUTE_MS;
      const key = JSON.stringify([minute, actor, action, status, ip, errorCode, app]);
      const entry = reads.get(key);
      if (entry) {
        entry.count += 1;
        return;
      }
      reads.set(key, {
        at: minute,
        actor,
        role: null,
        clubId: null,
        eventId: null,
        session: null,
        ip,
        app,
        appVersion: null,
        action,
        status,
        errorCode,
        ms: null,
        count: 1,
      });
    },

    /**
     * Counts one read in its minute: visitors' and staff's apart, by result.
     * @param {{ staff: boolean, app?: string, at?: number, status?: number }} read
     */
    countRead({ staff, app = 'unknown', at = clock(), status = 200 }) {
      this.count({ actor: staff ? 'staff' : 'visitor', action: 'reads', status, app, at });
    },

    /**
     * Lines matching the filter, newest first. What is waiting is saved first, so a line made a
     * moment ago shows.
     * @param {ActivityFilter} [filter]
     */
    list(filter) {
      // The minute still being counted too: a later count in that minute adds another line.
      flush({ allReads: true });
      return repo.list(filter);
    },

    /** Saves what is waiting now. */
    flush() {
      flush();
    },

    /** Removes what is past the limits. @returns {number} lines removed */
    prune() {
      try {
        return repo.prune({ olderThan: clock() - limits.maxAgeMs, maxBytes: limits.maxBytes });
      } catch (err) {
        log?.warn(`Could not prune the activity log: ${err instanceof Error ? err.message : err}`);
        return 0;
      }
    },

    /** Saves every second and prunes every hour (and once now). */
    start() {
      if (flushTimer) return;
      this.prune();
      flushTimer = setInterval(() => flush(), 1000);
      flushTimer.unref();
      pruneTimer = setInterval(() => this.prune(), 60 * MINUTE_MS);
      pruneTimer.unref();
    },

    /** Saves everything, counts of the current minute included, and stops the timers. */
    stop() {
      if (flushTimer) clearInterval(flushTimer);
      if (pruneTimer) clearInterval(pruneTimer);
      flushTimer = null;
      pruneTimer = null;
      flush({ allReads: true });
    },
  };
}
