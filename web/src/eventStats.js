// SPDX-License-Identifier: AGPL-3.0-only
// Words and numbers for the Event stats page (phase-18 P18.2). Pure, so they are tested without a
// browser (server/test/web/event-stats.test.js). Times arrive as integer ms and are formatted
// here for display only.

import { formatMs } from './timeKeeper.js';

/** How often the page asks for the numbers again while results or registration change. */
export const REFRESH_MS = 5_000;

/**
 * And on a slow timer while the day isn't over: timer resets, times with no car and photos send
 * no results or registration message.
 */
export const IDLE_REFRESH_MS = 30_000;

/**
 * A wall-clock time, for first start, last finish and gaps.
 * @param {number | null} ms Epoch ms.
 */
export function clockTime(ms) {
  if (ms == null) return '–';
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/**
 * A length of time in words a timing crew reads at a glance: "45 s", "6 min", "1 h 12 min".
 * @param {number} ms
 */
export function durationText(ms) {
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest ? `${Math.floor(minutes / 60)} h ${rest} min` : `${minutes / 60} h`;
}

/**
 * A time in seconds, or a dash when there is none.
 * @param {number} ms
 */
export const timeText = (ms) => (ms > 0 ? formatMs(ms) : '–');

/**
 * A gap between two times: 0 is a tie and reads 0.000, not a dash.
 * @param {number} ms
 */
export const gapText = (ms) => formatMs(Math.max(0, ms));

/**
 * "12 of 74" with the share when it says something.
 * @param {number} n
 * @param {number} of
 */
export function shareText(n, of) {
  if (of === 0) return '–';
  return `${n} of ${of} (${Math.round((n * 100) / of)}%)`;
}

/**
 * Entries without runs are only no-shows once the day is over (results settled or the date
 * past); during the day they are still waiting.
 * @param {boolean} final
 */
export const noRunsLabel = (final) => (final ? 'No-shows' : 'No runs yet');

/**
 * "a cone every 6.1 runs".
 * @param {number} runsPerCone
 */
export const coneRateText = (runsPerCone) =>
  runsPerCone > 0 ? `a cone every ${runsPerCone} runs` : 'no cones';

/**
 * The name and car of an entry a stat points to.
 * @param {{ name: string, carNumber: string, className: string } | null} entry
 */
export const entryText = (entry) =>
  entry ? `${entry.name} · #${entry.carNumber} ${entry.className}` : '';

/**
 * Throttles `fn` to at most once every `ms`: the first call runs at once, calls inside the window
 * make one more run when it ends. Returns the throttled function and a stop for unmount.
 * @param {() => void} fn
 * @param {number} ms
 * @param {{ setTimeout: (f: () => void, wait: number) => unknown, clearTimeout: (t: any) => void, now: () => number }} [timers]
 */
export function throttle(
  fn,
  ms,
  // Wrapped: a browser's setTimeout refuses to be called as a method of another object.
  timers = {
    setTimeout: (/** @type {() => void} */ f, /** @type {number} */ wait) => setTimeout(f, wait),
    clearTimeout: (/** @type {any} */ t) => clearTimeout(t),
    now: () => Date.now(),
  },
) {
  let last = -Infinity;
  /** @type {unknown} */
  let timer = null;
  const run = () => {
    timer = null;
    last = timers.now();
    fn();
  };
  const call = () => {
    if (timer !== null) return;
    const wait = last + ms - timers.now();
    if (wait <= 0) run();
    else timer = timers.setTimeout(run, wait);
  };
  const stop = () => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  };
  return { call, stop };
}

/**
 * Worker stations to show for a heat: those with someone assigned, and the names of the ones
 * nobody was put on.
 * @param {{ station: string, assigned: number, checkedIn: number }[]} stations
 */
export function workerRows(stations) {
  return {
    rows: stations.filter((s) => s.assigned > 0),
    empty: stations.filter((s) => s.assigned === 0).map((s) => s.station),
  };
}
