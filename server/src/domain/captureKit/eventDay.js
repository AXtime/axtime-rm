// SPDX-License-Identifier: AGPL-3.0-only

// Event-day mode (P5.9, part 3b): a real event's raw timer recordings (the `hw-*.axtcap` files
// the hardware manager keeps) sent with the runs RM accepted that day, as a draft truth. A club
// sends it after the event; a developer replays the bytes and compares them with the runs.
// Nothing here names a driver or a car: runs carry their numbers and times only.

/** How far before the event's first and after its last timer time a recording is kept. */
export const EVENT_DAY_MARGIN_MS = 15 * 60_000;

/**
 * @typedef {object} DayRun
 * @property {number} id
 * @property {number} runNumber
 * @property {number} driverRunNumber
 * @property {number} session
 * @property {string} status
 * @property {number} rawMs
 * @property {number} cones
 * @property {string} penalty
 * @property {number[]} splits
 * @property {number | null} finishedAt
 *
 * @typedef {object} DayTimerEvent
 * @property {string} source
 * @property {string} kind
 * @property {number | null} rawMs
 * @property {string | null} stamp
 * @property {number | null} runId
 * @property {number} at
 *
 * @typedef {object} DayEvent
 * @property {string} date
 * @property {number} numberOfSplits
 * @property {number} conePenaltyMs
 * @property {number} maxRunsPerDriver
 * @property {number} sessions
 *
 * @typedef {{ name: string, startMs: number, endMs: number }} RecordingSpan
 */

/**
 * When the timer fed this event: from the first to the last time it sent for it, widened by the
 * margin. Only the timer's own times count: the recordings are shared by every club on the
 * computer, so a run timed by hand, or another event that day, must not pull them in. Null when
 * the timer sent nothing for this event.
 * @param {{ timerEvents: DayTimerEvent[] }} day
 * @returns {{ from: number, to: number } | null}
 */
export function eventWindow({ timerEvents }) {
  const times = timerEvents.filter((e) => e.source === 'hardware').map((e) => e.at);
  if (times.length === 0) return null;
  let from = times[0];
  let to = times[0];
  for (const t of times) {
    if (t < from) from = t;
    if (t > to) to = t;
  }
  return { from: from - EVENT_DAY_MARGIN_MS, to: to + EVENT_DAY_MARGIN_MS };
}

/**
 * The recordings that overlap the day, oldest first.
 * @param {RecordingSpan[]} recordings
 * @param {{ from: number, to: number } | null} window
 * @returns {RecordingSpan[]}
 */
export function recordingsForDay(recordings, window) {
  if (!window) return [];
  return recordings
    .filter((r) => r.endMs >= window.from && r.startMs <= window.to)
    .sort((a, b) => a.startMs - b.startMs || a.name.localeCompare(b.name));
}

/**
 * The draft truth for a day: its timing settings, every run by number, and every time RM
 * received, linked to its run by number. No event name, place, driver, car or class.
 * @param {{ event: DayEvent, runs: DayRun[], timerEvents: DayTimerEvent[], recordings: string[] }} day
 */
export function eventDayTruth({ event, runs, timerEvents, recordings }) {
  /** @type {Map<number, number>} */
  const numbers = new Map(runs.map((r) => [r.id, r.runNumber]));
  return {
    format: 'axtime-event-day',
    version: 1,
    draft: true,
    event: {
      date: event.date,
      numberOfSplits: event.numberOfSplits,
      conePenaltyMs: event.conePenaltyMs,
      maxRunsPerDriver: event.maxRunsPerDriver,
      sessions: event.sessions,
    },
    recordings: [...recordings],
    runs: [...runs]
      .sort((a, b) => a.runNumber - b.runNumber)
      .map((r) => ({
        run: r.runNumber,
        driverRun: r.driverRunNumber,
        session: r.session,
        status: r.status,
        rawMs: r.rawMs,
        cones: r.cones,
        penalty: r.penalty,
        splits: [...r.splits],
        finishedAt: r.finishedAt,
      })),
    timerEvents: timerEvents.map((e) => ({
      source: e.source,
      kind: e.kind,
      rawMs: e.rawMs,
      stamp: e.stamp,
      run: e.runId == null ? null : (numbers.get(e.runId) ?? null),
      at: e.at,
    })),
  };
}
