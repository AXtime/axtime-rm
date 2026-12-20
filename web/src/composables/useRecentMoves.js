// SPDX-License-Identifier: AGPL-3.0-only
import { ref, watch } from 'vue';
import { classPlaces, placeChanges } from '../resultsViews.js';

/** How many runs a place change stays shown for. */
export const MOVE_RUNS = 10;

/**
 * Class place changes seen while the page is open (the Live view's ▲2 / ▼1), each kept for the
 * next MOVE_RUNS runs. The server sends places, not their history, so a page opened mid-event
 * shows changes from then on.
 * @param {import('vue').Ref<import('../results.js').ResultItem[]>} items
 * @param {import('vue').Ref<number>} runCount Finished runs so far.
 */
export function useRecentMoves(items, runCount) {
  /** @type {Map<number, number>} */
  let before = new Map();
  /** @type {Map<number, { move: number, at: number }>} */
  const seen = new Map();
  /** @type {import('vue').Ref<Map<number, number>>} */
  const moves = ref(new Map());

  function publish() {
    for (const [id, m] of seen) if (runCount.value - m.at >= MOVE_RUNS) seen.delete(id);
    moves.value = new Map([...seen].map(([id, m]) => [id, m.move]));
  }

  watch(
    items,
    (list) => {
      // The first look (or a new event's) is the baseline: nothing has moved yet.
      if (before.size > 0) {
        for (const [id, move] of placeChanges(before, list)) {
          const old = seen.get(id);
          seen.set(id, { move: (old?.move ?? 0) + move, at: runCount.value });
        }
      }
      before = classPlaces(list);
      publish();
    },
    { immediate: true },
  );
  watch(runCount, publish);

  /** Forget everything (another event opened). */
  function reset() {
    before = new Map();
    seen.clear();
    moves.value = new Map();
  }
  return { moves, reset };
}
