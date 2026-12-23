// SPDX-License-Identifier: AGPL-3.0-only
import { getCurrentScope, onScopeDispose, shallowRef, toValue, watch } from 'vue';
import { changedRows, HIGHLIGHT_MS, snapshotRows } from '../highlight.js';

/**
 * One change often comes as a few messages on different streams (a finish leaves the queue, starts
 * the next car and changes the results): look once, a moment after the first.
 */
export const SETTLE_MS = 120;

/**
 * @typedef {object} Changes
 * @property {(key: string | number, part?: string) => number} at When a row, or one part of it,
 *   last changed, for `v-highlight`; 0 for not lately.
 */

/**
 * Follows a live list and notes what changed in it, for the brief highlight (`v-highlight`). Give
 * it the screen's whole data, not the filtered or sorted rows shown, so a search, a tab or a sort
 * never highlights anything. The first copy is the starting point and highlights nothing.
 * @template T
 * @param {import('vue').MaybeRefOrGetter<readonly T[]>} rows
 * @param {import('../highlight.js').RowRules<T> & {
 *   ready: () => unknown,
 *   scope?: () => unknown,
 * }} options `ready`: whether `rows` is the live, whole list (not a copy kept on the device or one
 *   still loading). While it isn't, nothing is compared, so a reconnect is compared with what
 *   showed before the drop. `scope`: what the list is of (an event); another one starts over.
 * @returns {Changes}
 */
export function useChanges(rows, { ready, scope = () => null, ...rules }) {
  /** @type {import('../highlight.js').RowSnapshot | null} */
  let before = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  /** @type {import('vue').ShallowRef<Map<string | number, Record<string, number>>>} */
  const times = shallowRef(new Map());

  function stop() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function compare() {
    timer = null;
    // Not live any more by the time it looked: the next live copy is compared instead.
    if (!ready()) return;
    const after = snapshotRows(toValue(rows), rules);
    const changes = before ? changedRows(before, after, rules) : new Map();
    before = after;
    if (changes.size === 0) return;
    const now = Date.now();
    const next = new Map(
      [...times.value].filter(([, parts]) =>
        Object.values(parts).some((at) => now - at < HIGHLIGHT_MS),
      ),
    );
    for (const [key, parts] of changes) {
      next.set(key, {
        ...next.get(key),
        ...Object.fromEntries(parts.map((/** @type {string} */ name) => [name, now])),
      });
    }
    times.value = next;
  }

  watch(
    [() => toValue(rows), () => Boolean(ready()), scope],
    ([, live, of], [, , was]) => {
      if (of !== was) {
        stop();
        before = null;
        times.value = new Map();
      }
      if (!live) return;
      if (before === null) compare();
      else timer ??= setTimeout(compare, SETTLE_MS);
    },
    { immediate: true },
  );
  if (getCurrentScope()) onScopeDispose(stop);

  return { at: (key, part = 'row') => times.value.get(key)?.[part] ?? 0 };
}
