// SPDX-License-Identifier: AGPL-3.0-only

// The brief highlight on what just changed on a live screen: what counts as a change, and how it
// looks. The rules and timing match the iOS app's. Pure functions; `composables/useChanges.js`
// follows a screen's live list with them, and the `v-highlight` directive (`highlightDirective.js`)
// draws the tint.

/** How long the tint shows: in, hold, then fade out. */
export const HIGHLIGHT_MS = 2000;
const IN_MS = 200;
const HOLD_MS = 600;

/** Rows by key, each with its parts as text, to compare the next copy with. */
/** @typedef {Map<string | number, Record<string, string>>} RowSnapshot */
/** Keys that changed, each with the parts to highlight. */
/** @typedef {Map<string | number, string[]>} RowChanges */

/**
 * @template T
 * @typedef {object} RowRules
 * @property {(row: T) => string | number} key What makes it the same row in the next copy.
 * @property {(row: T) => unknown} row The row's own content: a change highlights the whole row.
 * @property {Record<string, (row: T) => unknown>} [parts] Values that also change because of
 *   someone else (a place): a change highlights only that part, unless the whole row is.
 * @property {boolean} [ordered] The order means something (a queue): a row moved relative to the
 *   others highlights. Rows that only step up because one ahead left don't.
 */

/**
 * @template T
 * @param {readonly T[]} rows
 * @param {RowRules<T>} rules
 * @returns {RowSnapshot}
 */
export function snapshotRows(rows, { key, row, parts = {} }) {
  const text = (/** @type {unknown} */ value) => JSON.stringify(value) ?? '';
  return new Map(
    rows.map((r) => [
      key(r),
      {
        row: text(row(r)),
        ...Object.fromEntries(Object.entries(parts).map(([name, of]) => [name, text(of(r))])),
      },
    ]),
  );
}

/**
 * What to highlight between two copies of a list: `row` for a new row or one whose own content
 * changed, else the names of the parts that changed. Rows that left highlight nothing.
 * @param {RowSnapshot} before
 * @param {RowSnapshot} after
 * @param {{ ordered?: boolean }} [options]
 * @returns {RowChanges}
 */
export function changedRows(before, after, { ordered = false } = {}) {
  const moved = ordered ? movedKeys([...before.keys()], [...after.keys()]) : new Set();
  /** @type {RowChanges} */
  const changes = new Map();
  for (const [key, now] of after) {
    const old = before.get(key);
    if (!old || old.row !== now.row || moved.has(key)) {
      changes.set(key, ['row']);
      continue;
    }
    const parts = Object.keys(now).filter((name) => now[name] !== old[name]);
    if (parts.length > 0) changes.set(key, parts);
  }
  return changes;
}

/**
 * The keys that moved relative to the others: every key in both lists except the longest run of
 * them still in the same order. Two neighbours that swapped both count, since nothing says which
 * of them was moved.
 * @param {readonly (string | number)[]} before
 * @param {readonly (string | number)[]} after
 * @returns {Set<string | number>}
 */
export function movedKeys(before, after) {
  const place = new Map(before.map((key, i) => [key, i]));
  const kept = after.filter((key) => place.has(key));
  const at = kept.map((key) => /** @type {number} */ (place.get(key)));
  if (at.every((p, i) => i === 0 || p > at[i - 1])) return new Set();

  // Longest increasing subsequence; a queue is short, so the simple way is quick enough.
  /** @type {number[]} */
  const length = [];
  /** @type {number[]} */
  const previous = [];
  let end = 0;
  for (let i = 0; i < at.length; i++) {
    length[i] = 1;
    previous[i] = -1;
    for (let j = 0; j < i; j++) {
      if (at[j] < at[i] && length[j] + 1 > length[i]) {
        length[i] = length[j] + 1;
        previous[i] = j;
      }
    }
    if (length[i] > length[end]) end = i;
  }
  const still = new Set();
  for (let i = end; i !== -1; i = previous[i]) still.add(kept[i]);

  const moved = new Set(kept.filter((key) => !still.has(key)));
  const wasIn = before.filter((key) => moved.has(key) || still.has(key));
  const [only] = moved;
  if (moved.size === 1) {
    const other = wasIn[kept.indexOf(only)];
    if (Math.abs(kept.indexOf(only) - wasIn.indexOf(only)) === 1) moved.add(other);
  }
  return moved;
}

/**
 * The tint as Web Animations keyframes. It is an inset shadow added over what the element already
 * has, so a row's own fill and outline stay. No movement and no blinking; with reduced motion the
 * tint comes and goes without fading.
 * @param {boolean} reducedMotion
 * @returns {{ boxShadow: string, offset?: number }[]}
 */
export function highlightKeyframes(reducedMotion) {
  const on = { boxShadow: 'inset 0 0 0 50vmax var(--color-changed)' };
  const off = { boxShadow: 'inset 0 0 0 50vmax transparent' };
  if (reducedMotion) return [on, on];
  return [
    off,
    { ...on, offset: IN_MS / HIGHLIGHT_MS },
    { ...on, offset: (IN_MS + HOLD_MS) / HIGHLIGHT_MS },
    off,
  ];
}

// --- What the screens compare --------------------------------------------------------------

/**
 * A finished run's own content. Its places are left out: later runs by others change them.
 * @param {{ participantId: number, rawMs: number, cones: number, penalty: string,
 *   totalMs: number, paxMs: number, status?: string, splits?: readonly number[] }} r
 */
export const runContent = (r) => [
  r.participantId,
  r.status,
  r.rawMs,
  r.cones,
  r.penalty,
  r.totalMs,
  r.paxMs,
  r.splits ?? [],
];

/** Rules for a list of finished runs. */
export const RUN_RULES = Object.freeze({
  key: (/** @type {{ id: number }} */ r) => r.id,
  row: runContent,
});

/** Rules for a run's own page, the only place that lists the cones by station. */
export const RUN_PAGE_RULES = Object.freeze({
  key: RUN_RULES.key,
  row: (/** @type {import('./runPages.js').ListRun} */ r) => [runContent(r), r.coneHits],
  parts: { place: (/** @type {import('./runPages.js').ListRun} */ r) => r.rankClass },
});

/**
 * Rules for an event's drivers: their own times, runs and entry are the row; their places are the
 * parts `overall`, `pax` and `class`, as `ResultsTable` shows them. Gaps are left out, since they
 * move with the driver ahead.
 */
export const RESULT_RULES = Object.freeze({
  key: (/** @type {import('./results.js').ResultItem} */ p) => p.id,
  row: (/** @type {import('./results.js').ResultItem} */ p) => [
    p.carNumber,
    p.firstName,
    p.lastName,
    p.className,
    p.carColor,
    p.runGroupId,
    p.bestMs,
    p.bestPaxMs,
    p.totalRuns,
    p.totalCones,
  ],
  parts: {
    overall: (/** @type {import('./results.js').ResultItem} */ p) => p.rankOverall,
    pax: (/** @type {import('./results.js').ResultItem} */ p) => p.rankPax,
    class: (/** @type {import('./results.js').ResultItem} */ p) => p.rankClass,
  },
});

/** Rules for the top-time cards: a new holder or a new time. */
export const CARD_RULES = Object.freeze({
  key: (/** @type {{ key: string }} */ c) => c.key,
  row: (/** @type {import('./results.js').StatCard} */ c) => [c.text, c.driver?.id],
});

/** Rules for a combined board of a multi-day event (`CombinedTable`). */
export const COMBINED_RULES = Object.freeze({
  key: (/** @type {import('./api/events.js').CombinedLine} */ l) => l.id,
  row: (/** @type {import('./api/events.js').CombinedLine} */ l) => [
    l.carNumber,
    l.firstName,
    l.lastName,
    l.className,
    l.combinedFlags,
    l.dayBestsMs,
    l.dayBestsPaxMs,
    l.combinedMs,
    l.combinedPaxMs,
  ],
  parts: {
    overall: (/** @type {import('./api/events.js').CombinedLine} */ l) => l.rankCombinedOverall,
    pax: (/** @type {import('./api/events.js').CombinedLine} */ l) => l.rankCombinedPax,
    class: (/** @type {import('./api/events.js').CombinedLine} */ l) => l.rankCombinedClass,
  },
});

/**
 * @typedef {{ id: number, participantId: number, driverRunNumber: number, cones?: number,
 *   penalty?: string, driver: { carNumber: string, firstName: string, lastName: string,
 *   className: string, carColor?: string, runGroupId: number | null } }} QueuedCar
 */

/**
 * The queue with each car's status, for `QUEUE_RULES`: the first cars are the ones on course.
 * @param {readonly QueuedCar[]} queue
 * @param {number} onCourse
 */
export const queueRows = (queue, onCourse) =>
  queue.map((item, i) => ({ item, onCourse: i < onCourse }));

/** Rules for the queue: a car added, moved by someone, called for cones, or gone on course. */
export const QUEUE_RULES = Object.freeze({
  ordered: true,
  key: (/** @type {{ item: QueuedCar }} */ q) => q.item.id,
  row: (/** @type {{ item: QueuedCar, onCourse: boolean }} */ { item, onCourse }) => [
    onCourse,
    item.participantId,
    item.driverRunNumber,
    item.cones,
    item.penalty,
    item.driver.carNumber,
    item.driver.firstName,
    item.driver.lastName,
    item.driver.className,
    item.driver.carColor,
    item.driver.runGroupId,
  ],
});

/**
 * A start's key on the screens that list the cars on course.
 * @param {{ id?: number | null, at: number }} start
 */
export const startKey = (start) => start.id ?? `at${start.at}`;

/** Rules for the cars on course (`courseCars`): a start, its car, and the calls on it. */
export const COURSE_RULES = Object.freeze({
  key: (/** @type {import('./displays.js').CourseCar} */ c) => startKey(c.start),
  row: (/** @type {import('./displays.js').CourseCar} */ c) => [
    c.item?.participantId,
    c.item?.driverRunNumber,
    c.item?.cones,
    c.item?.penalty,
    c.item?.driver.carNumber,
    c.item?.driver.firstName,
    c.item?.driver.lastName,
    c.item?.driver.className,
    c.item?.driver.carColor,
  ],
});

/**
 * An entry's name, number, class and car, which every registration-day screen shows.
 * @param {import('./api/participants.js').Participant} p
 */
export const entryContent = (p) => [
  p.carNumber,
  p.firstName,
  p.lastName,
  p.className,
  p.carYear,
  p.carMake,
  p.carModel,
  p.carColor,
];
