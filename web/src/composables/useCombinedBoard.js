// SPDX-License-Identifier: AGPL-3.0-only
import { onBeforeUnmount, ref, watch } from 'vue';
import * as eventsApi from '../api/events.js';

/** @typedef {import('../api/events.js').CombinedBoard} CombinedBoard */

/**
 * The combined board of a multi-day event's day (phase-14 P14.5), read from the public
 * `/events/:id/combined` and read again a moment after results stop changing, so a burst of
 * finishes costs one read. The board isn't merged from the results stream: the earlier days'
 * drivers who didn't come back aren't on this day's stream.
 * @param {import('vue').Ref<number | null>} boardEventId The day whose board to show (day 2 or
 *   later); null for none.
 * @param {import('vue').Ref<unknown>} changedAt Moves when the results change (`updatedAt` of
 *   `useEventResults`).
 * @param {{ delayMs?: number }} [options]
 */
export function useCombinedBoard(boardEventId, changedAt, { delayMs = 1500 } = {}) {
  /** @type {import('vue').Ref<CombinedBoard | null>} */
  const board = ref(null);
  // Reads can overlap (the first load and a refresh after updates): only the newest may land.
  let reads = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;

  async function reload() {
    const id = boardEventId.value;
    const mine = ++reads;
    if (id === null) {
      board.value = null;
      return;
    }
    try {
      const { board: got } = await eventsApi.getCombined(id);
      if (mine === reads && boardEventId.value === id) board.value = got;
    } catch {
      // Keep the board we have; the next update tries again.
    }
  }

  watch(
    boardEventId,
    () => {
      board.value = null;
      reload();
    },
    { immediate: true },
  );
  watch(changedAt, () => {
    if (boardEventId.value === null) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(reload, delayMs);
  });
  onBeforeUnmount(() => {
    reads++;
    if (timer) clearTimeout(timer);
  });

  return { board, reload };
}
