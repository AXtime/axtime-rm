// SPDX-License-Identifier: AGPL-3.0-only

// Cars on course (phase-04b "On-course state"): a fold over the timer events since the last
// clear, so the same code tracks the live state and rebuilds it after a restart. Starts queue up
// in order (first started, first finished); a finish takes the oldest start; reset start drops
// the newest; reset finish puts the last finished car's start back at the front; remove start
// takes out one chosen car that left the course without finishing (Time Keeper "Left course").

/**
 * @typedef {{ id: number | null, at: number, stamp: string | null }} Start
 * `id` is the start's timer event id, which a `remove_start` names.
 * @typedef {{ onCourse: Start[], finished: Start[] }} ChronoState
 * `finished` keeps the starts of the last few finished cars, newest last, for reset finish.
 * @typedef {{ kind: string, at: number, id?: number, stamp?: string | null, startId?: number | null, rawMs?: number | null, splitIndex?: number | null }} TimerEventLike
 * @typedef {{ id: number | null, at: number, stamp: string | null, splits: Record<number, number> }} CourseCar
 * A car on course with the split times it has passed, by split number (1 for the first).
 */

/** How many finished starts reset finish can bring back. */
export const RESET_DEPTH = 10;

/** @returns {ChronoState} */
export const emptyChrono = () => ({ onCourse: [], finished: [] });

/**
 * @param {ChronoState} state
 * @param {TimerEventLike} event
 * @returns {ChronoState}
 */
export function applyTimerEvent(state, event) {
  switch (event.kind) {
    case 'start':
      return {
        ...state,
        onCourse: [
          ...state.onCourse,
          { id: event.id ?? null, at: event.at, stamp: event.stamp ?? null },
        ],
      };
    case 'reset_start':
      return { ...state, onCourse: state.onCourse.slice(0, -1) };
    case 'finish': {
      const [first, ...rest] = state.onCourse;
      if (!first) return state;
      return { onCourse: rest, finished: [...state.finished, first].slice(-RESET_DEPTH) };
    }
    case 'reset_finish': {
      const last = state.finished.at(-1);
      if (!last) return state;
      return { onCourse: [last, ...state.onCourse], finished: state.finished.slice(0, -1) };
    }
    case 'remove_start':
      // The car is gone for good: reset finish can't bring it back, so `finished` is untouched.
      return {
        ...state,
        onCourse: state.onCourse.filter((s) => s.id === null || s.id !== event.startId),
      };
    case 'clear':
      return emptyChrono();
    default:
      return state;
  }
}

/** @param {readonly TimerEventLike[]} events */
export const chronoFrom = (events) => events.reduce(applyTimerEvent, emptyChrono());

/**
 * The cars on course after these events, oldest first, each with the split times it passed
 * (phase 12, P12.10): a `split` event names its car by the start's timer event id. A split of a car
 * whose start was reset or removed is dropped with it; a car put back by reset finish keeps its own.
 * @param {readonly TimerEventLike[]} events
 * @returns {CourseCar[]}
 */
export function courseWithSplits(events) {
  /** @type {Map<number, Record<number, number>>} */
  const splits = new Map();
  for (const e of events) {
    if (e.kind !== 'split' || e.startId == null || e.splitIndex == null || e.rawMs == null)
      continue;
    splits.set(e.startId, { ...splits.get(e.startId), [e.splitIndex]: e.rawMs });
  }
  return chronoFrom(events).onCourse.map((start) => ({
    ...start,
    splits: (start.id !== null && splits.get(start.id)) || {},
  }));
}
