// SPDX-License-Identifier: AGPL-3.0-only

// The timer-gap notice (phase 12, P12.10). While the timer cable moves to the computer that took
// over, or to one restored from a USB stick, nothing is timed: a car may finish unseen. The cars
// on course at the switch, and the first one waiting (it may have started meanwhile), are kept
// here for the Time Keeper to check against the timer console: **Enter time**, **Give a rerun** or
// **It's fine**. A car the timer finishes after the switch drops off by itself.

import { eventsRepo } from '../db/repos/events.js';
import { runsRepo } from '../db/repos/runs.js';
import { settingsRepo } from '../db/repos/settings.js';
import { timerEventsRepo } from '../db/repos/timerEvents.js';
import { chronoFrom } from '../domain/queue/chrono.js';

/**
 * @typedef {'took-over' | 'usb-restore'} GapReason
 * @typedef {{ at: number, reason: GapReason, runIds: number[] }} TimerGap
 */

/** @param {number} eventId */
export const timerGapKey = (eventId) => `timerGap:${eventId}`;

/**
 * Notes a timer gap on the live event, if it has cars that could be caught in it. Reads only the
 * database, so it works in the server and in `axtime restore`.
 * @param {import('../db/sqlite.js').Db} db
 * @param {{ reason: GapReason, at: number }} gap
 * @returns {{ eventId: number, runIds: number[] } | null} what was noted
 */
export function noteTimerGap(db, { reason, at }) {
  const live = eventsRepo(db).getLive();
  if (!live) return null;
  const onCourse = chronoFrom(timerEventsRepo(db).sinceLastClear(live.id)).onCourse.length;
  const runIds = runsRepo(db)
    .listByEvent(live.id)
    .filter((r) => r.status === 'Q')
    .sort((a, b) => a.runNumber - b.runNumber)
    .slice(0, onCourse + 1)
    .map((r) => r.id);
  const settings = settingsRepo(db);
  if (runIds.length === 0) {
    settings.remove(timerGapKey(live.id));
    return null;
  }
  settings.set(timerGapKey(live.id), /** @type {TimerGap} */ ({ at, reason, runIds }));
  return { eventId: live.id, runIds };
}

/**
 * The notice for one event: the cars still waiting for the Time Keeper's check.
 * @param {import('../db/sqlite.js').Db} db
 */
export function timerGapStore(db) {
  const settings = settingsRepo(db);
  const runs = runsRepo(db);
  const timerEvents = timerEventsRepo(db);

  /** @param {number} eventId @returns {TimerGap | null} */
  const stored = (eventId) => {
    const gap = /** @type {TimerGap | null} */ (settings.get(timerGapKey(eventId), null));
    return gap && Array.isArray(gap.runIds) ? gap : null;
  };

  return {
    /**
     * The cars of the gap still queued, in queue order, and whether each is on course. Null when
     * there is no notice or every car is settled.
     * @param {number} eventId
     * @returns {{ at: number, reason: GapReason, cars: { runId: number, participantId: number, runNumber: number, onCourse: boolean }[] } | null}
     */
    get(eventId) {
      const gap = stored(eventId);
      if (!gap) return null;
      const queued = runs
        .listByEvent(eventId)
        .filter((r) => r.status === 'Q')
        .sort((a, b) => a.runNumber - b.runNumber);
      const onCourse = chronoFrom(timerEvents.sinceLastClear(eventId)).onCourse.length;
      const wanted = new Set(gap.runIds);
      const cars = queued.flatMap((run, index) =>
        wanted.has(run.id)
          ? [
              {
                runId: run.id,
                participantId: run.participantId,
                runNumber: run.runNumber,
                onCourse: index < onCourse,
              },
            ]
          : [],
      );
      return cars.length === 0 ? null : { at: gap.at, reason: gap.reason, cars };
    },

    /**
     * Takes one car off the notice (checked, given a time or a rerun), and any finished since; the
     * notice goes with the last one.
     * @param {number} eventId
     * @param {number} runId
     */
    settle(eventId, runId) {
      const gap = stored(eventId);
      if (!gap) return;
      // Cars finished meanwhile go too, so the notice is gone once nothing is left to check.
      const queued = new Set(
        runs
          .listByEvent(eventId)
          .filter((r) => r.status === 'Q')
          .map((r) => r.id),
      );
      const runIds = gap.runIds.filter((id) => id !== runId && queued.has(id));
      if (runIds.length === 0) settings.remove(timerGapKey(eventId));
      else if (runIds.length !== gap.runIds.length)
        settings.set(timerGapKey(eventId), { ...gap, runIds });
    },

    /** @param {number} eventId */
    dismiss(eventId) {
      settings.remove(timerGapKey(eventId));
    },
  };
}
