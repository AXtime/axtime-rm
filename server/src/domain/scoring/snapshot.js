// SPDX-License-Identifier: AGPL-3.0-only

// What a finished run did for its driver, kept on the run for the announcer (phase-04a P4A.4):
// places after the run, how they moved, and how much the run cut from the driver's best times.

/**
 * @typedef {{ rankOverall: number, rankClass: number, rankPax: number, bestMs: number, bestPaxMs: number }} ResultsOf
 * @typedef {{
 *   rankOverall: number, rankClass: number, rankPax: number,
 *   rankOverallChange: number, rankClassChange: number, rankPaxChange: number,
 *   timeOffBestMs: number, timeOffPaxMs: number,
 * }} RunSnapshot
 */

/**
 * How a place moved: new − old, as rm stored it, so a negative change is a move up. 0 when the
 * driver had no place before or has none after (rm gave the whole new place as the change).
 * @param {number} before
 * @param {number} after
 */
const change = (before, after) => (before > 0 && after > 0 ? after - before : 0);

/**
 * How much a run cut from a best time: the old best − the run's time when the run is the new
 * best, else 0. 0 too for a driver's first time (rm stored minus the run's time). Whether the
 * driver had a time, and whether the run has one, come from the total times: a PAX time can be
 * truncated to 0 ms and still be real.
 * @param {{ hadTime: boolean, runHasTime: boolean }} times
 * @param {number} oldBest
 * @param {number} newBest
 * @param {number} runTime
 */
const timeOff = ({ hadTime, runHasTime }, oldBest, newBest, runTime) =>
  hadTime && runHasTime && newBest === runTime && runTime < oldBest ? oldBest - runTime : 0;

/**
 * The snapshot for a run, from the driver's results just before and just after it was scored.
 * @param {ResultsOf} before
 * @param {ResultsOf} after
 * @param {{ totalMs: number, paxMs: number }} run The run, scored.
 * @returns {RunSnapshot}
 */
export function runSnapshot(before, after, run) {
  const times = { hadTime: before.bestMs > 0, runHasTime: run.totalMs > 0 };
  return {
    rankOverall: after.rankOverall,
    rankClass: after.rankClass,
    rankPax: after.rankPax,
    rankOverallChange: change(before.rankOverall, after.rankOverall),
    rankClassChange: change(before.rankClass, after.rankClass),
    rankPaxChange: change(before.rankPax, after.rankPax),
    timeOffBestMs: timeOff(times, before.bestMs, after.bestMs, run.totalMs),
    timeOffPaxMs: timeOff(times, before.bestPaxMs, after.bestPaxMs, run.paxMs),
  };
}

/**
 * @typedef {{
 *   rankCombinedOverall: number, rankCombinedClass: number,
 *   diffPrevCombinedOverallMs: number, diffPrevCombinedClassMs: number,
 * }} CombinedOf
 * @typedef {{
 *   rankCombinedOverall: number, rankCombinedOverallChange: number,
 *   rankCombinedClass: number, rankCombinedClassChange: number,
 *   diffPrevCombinedMs: number,
 * }} CombinedSnapshot
 */

/** No combined results: day 1, other events, or a driver with no stored combined line. */
export const NO_COMBINED_SNAPSHOT = Object.freeze({
  rankCombinedOverall: 0,
  rankCombinedOverallChange: 0,
  rankCombinedClass: 0,
  rankCombinedClassChange: 0,
  diffPrevCombinedMs: 0,
});

/**
 * What a run on day 2 or later did for the driver's combined results (phase-14 P14.5b): places
 * after it, how they moved, and the gap to the driver ahead, on the class board when the driver
 * has a combined class place, else overall. The announcer reads it as "Combined P3 in SS ▲2".
 * @param {CombinedOf | undefined} before The driver's stored combined line just before the run.
 * @param {CombinedOf | undefined} after The same line after the run was combined.
 * @returns {CombinedSnapshot}
 */
export function combinedSnapshot(before, after) {
  if (!after) return NO_COMBINED_SNAPSHOT;
  return {
    rankCombinedOverall: after.rankCombinedOverall,
    rankCombinedOverallChange: change(before?.rankCombinedOverall ?? 0, after.rankCombinedOverall),
    rankCombinedClass: after.rankCombinedClass,
    rankCombinedClassChange: change(before?.rankCombinedClass ?? 0, after.rankCombinedClass),
    diffPrevCombinedMs:
      after.rankCombinedClass > 0
        ? after.diffPrevCombinedClassMs
        : after.rankCombinedOverall > 0
          ? after.diffPrevCombinedOverallMs
          : 0,
  };
}
