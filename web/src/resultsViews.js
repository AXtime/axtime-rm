// SPDX-License-Identifier: AGPL-3.0-only
// The live results page's three views (Table, Classes, Live): which one is open, and the pure
// pieces the Live view adds (drivers you follow, the latest finishes, place changes).
import { classGroupOf } from '../../server/src/domain/scoring/rankings.js';
import { bestRunId, gapText } from './results.js';

/** @typedef {import('./results.js').ResultItem} ResultItem */
/** @typedef {import('./results.js').ResultRun} ResultRun */

/** The views, in the order the header shows them; Table is the default. */
export const RESULT_VIEWS = Object.freeze([
  { key: 'table', label: 'Table' },
  { key: 'classes', label: 'Classes' },
  { key: 'live', label: 'Live' },
]);

/**
 * The view named in the address (`?view=live`), or table.
 * @param {unknown} value
 * @returns {'table' | 'classes' | 'live'}
 */
export function viewOf(value) {
  const key = Array.isArray(value) ? value[0] : value;
  return /** @type {any} */ (RESULT_VIEWS.some((v) => v.key === key) ? key : 'table');
}

/**
 * The runs that go in the Run 1, Run 2… columns: every finished run but reruns, which don't use
 * up a run and would push the real runs into the wrong column (the opened row still lists them).
 * @param {readonly ResultRun[]} runs
 */
export const columnRuns = (runs) => runs.filter((r) => r.penalty !== 'rerun');

/**
 * How many run columns a list needs so every row's runs line up: the most runs (reruns left
 * out) any driver in it has, at least one.
 * @param {readonly ResultItem[]} drivers
 * @param {ReadonlyMap<number, readonly ResultRun[]>} runs Finished runs by driver.
 */
export function runSlots(drivers, runs) {
  let most = 1;
  for (const p of drivers) most = Math.max(most, columnRuns(runs.get(p.id) ?? []).length);
  return most;
}

/**
 * The size of each class group (what "P3 of 12" counts), and whether it ranks on PAX.
 * @param {readonly ResultItem[]} list
 * @returns {Map<string, { size: number, usesPax: boolean }>}
 */
function classGroupSizes(list) {
  /** @type {Map<string, { size: number, usesPax: boolean }>} */
  const sizes = new Map();
  for (const p of list) {
    const key = classGroupOf(p);
    const g = sizes.get(key) ?? { size: 0, usesPax: false };
    g.size += 1;
    g.usesPax ||= p.paxClass !== '';
    sizes.set(key, g);
  }
  return sizes;
}

/**
 * @typedef {object} FollowCard
 * @property {ResultItem} driver
 * @property {string} group The class group the driver is placed in.
 * @property {number} place Class place, 0 for none yet.
 * @property {number} size Drivers in the class group.
 * @property {number} bestMs The time the class ranks on (PAX when the group runs on PAX).
 * @property {boolean} usesPax Whether that is a PAX time (the card says "Best PAX").
 * @property {ResultRun | null} lastRun
 * @property {boolean} lastIsBest
 * @property {string} gapNote "+0.212 to P10 · +2.265 to the lead", or what stands instead.
 */

/**
 * A card for each starred driver, in car number order as starred: class place, best and last run.
 * @param {readonly ResultItem[]} list All drivers.
 * @param {ReadonlySet<string>} starred Starred car numbers.
 * @param {ReadonlyMap<number, readonly ResultRun[]>} runs Finished runs by driver.
 * @returns {FollowCard[]}
 */
export function followCards(list, starred, runs) {
  const sizes = classGroupSizes(list);
  return list
    .filter((p) => starred.has(p.carNumber))
    .sort((a, b) => a.carNumber.localeCompare(b.carNumber, undefined, { numeric: true }))
    .map((driver) => {
      const group = classGroupOf(driver);
      const { size, usesPax } = sizes.get(group) ?? { size: 1, usesPax: false };
      const mine = runs.get(driver.id) ?? [];
      const lastRun = mine.at(-1) ?? null;
      const place = driver.rankClass;
      return {
        driver,
        group,
        place,
        size,
        bestMs: usesPax ? driver.bestPaxMs : driver.bestMs,
        usesPax,
        lastRun,
        lastIsBest: lastRun !== null && lastRun.id === bestRunId(mine, driver.bestMs),
        gapNote: followGapNote(driver, place),
      };
    });
}

/**
 * @param {ResultItem} p
 * @param {number} place
 */
function followGapNote(p, place) {
  if (!place) return 'No time yet';
  if (place === 1) return 'Leading the class';
  const ahead = gapText(p.diffPrevClassMs);
  const lead = gapText(p.diffClassMs);
  return [ahead && `${ahead} to P${place - 1}`, lead && `${lead} to the lead`]
    .filter(Boolean)
    .join(' · ');
}

/**
 * @typedef {object} Finish
 * @property {ResultRun} run
 * @property {ResultItem} driver
 * @property {boolean} isBest Whether this run is the driver's best now.
 * @property {number} move Places gained (+) or lost (−) in the class since the page has watched,
 *   0 when unknown.
 * @property {string} note What it did: "Now P3 in SS", "No improvement · P3 in SS", "DNF".
 */

/**
 * The newest finished runs, newest first, each with what it did to the driver's place.
 * @param {readonly ResultRun[]} allRuns Every run of the event (any order).
 * @param {readonly ResultItem[]} list All drivers.
 * @param {ReadonlyMap<number, readonly ResultRun[]>} runs Finished runs by driver.
 * @param {ReadonlyMap<number, number>} moves Recent class place changes by driver id.
 * @param {number} [limit]
 * @returns {Finish[]}
 */
export function latestFinishes(allRuns, list, runs, moves, limit = 8) {
  const byId = new Map(list.map((p) => [p.id, p]));
  /** @type {Finish[]} */
  const out = [];
  const newest = allRuns.filter((r) => r.status === 'F').sort((a, b) => b.runNumber - a.runNumber);
  for (const run of newest) {
    const driver = byId.get(run.participantId);
    if (!driver) continue;
    const isBest = run.id === bestRunId(runs.get(driver.id) ?? [], driver.bestMs);
    out.push({
      run,
      driver,
      isBest,
      move: moves.get(driver.id) ?? 0,
      note: finishNote(run, driver, isBest),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Penalty words for the feed, longer than the table's marks. */
const PENALTY_WORDS = { dnf: 'DNF', off: 'Off course', rerun: 'Rerun' };

/**
 * What a finish did, in words, for the Live view's feed.
 * @param {ResultRun} run
 * @param {ResultItem} driver
 * @param {boolean} isBest
 */
export function finishNote(run, driver, isBest) {
  const group = classGroupOf(driver);
  const place = driver.rankClass ? `P${driver.rankClass} in ${group}` : '';
  if (run.penalty) return [PENALTY_WORDS[run.penalty], place].filter(Boolean).join(' · ');
  if (isBest && driver.rankOverall === 1) return `Top time of the day · ${place}`;
  if (isBest) return `Now ${place}`;
  return ['No improvement', place].filter(Boolean).join(' · ');
}

/**
 * Class place changes between two looks at the results: places gained (+) or lost (−) by driver
 * id. A driver without a place before (a first time) or now counts as no change.
 * @param {ReadonlyMap<number, number>} before Class places by driver id.
 * @param {readonly ResultItem[]} list
 * @returns {Map<number, number>}
 */
export function placeChanges(before, list) {
  /** @type {Map<number, number>} */
  const moves = new Map();
  for (const p of list) {
    const was = before.get(p.id) ?? 0;
    if (was && p.rankClass && was !== p.rankClass) moves.set(p.id, was - p.rankClass);
  }
  return moves;
}

/**
 * Class places by driver id, to compare with later (placeChanges).
 * @param {readonly ResultItem[]} list
 * @returns {Map<number, number>}
 */
export const classPlaces = (list) => new Map(list.map((p) => [p.id, p.rankClass]));
