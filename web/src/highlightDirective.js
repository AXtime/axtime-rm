// SPDX-License-Identifier: AGPL-3.0-only
import { HIGHLIGHT_MS, highlightKeyframes } from './highlight.js';

/** @type {WeakMap<Element, Animation[]>} */
const running = new WeakMap();

const reducedMotion = () =>
  globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/**
 * Tints `el` for a change at `at`. A row that shows up mid-highlight (another tab, a car that went
 * from the line to the course) joins it where it is; an old change shows nothing.
 * @param {HTMLElement} el
 * @param {number} at When it changed (`Date.now()`), 0 for never.
 */
function play(el, at) {
  // An element that now shows another row (a Chrono box, the last finish) drops the old one's tint.
  for (const animation of running.get(el) ?? []) animation.cancel();
  running.delete(el);
  const elapsed = Date.now() - at;
  if (elapsed >= HIGHLIGHT_MS || typeof el.animate !== 'function') return;
  // A table row paints under its cells, whose own fills would cover it: tint the cells.
  const targets = el instanceof HTMLTableRowElement ? [...el.cells] : [el];
  running.set(
    el,
    targets.map((target) => {
      const animation = target.animate(highlightKeyframes(reducedMotion()), {
        id: 'highlight',
        duration: HIGHLIGHT_MS,
        composite: 'add',
      });
      animation.currentTime = Math.max(0, elapsed);
      return animation;
    }),
  );
}

/**
 * `v-highlight="changes.at(row.id)"`: briefly tints an element when the time of its last change
 * (from `useChanges`) moves on. The same change never plays twice.
 * @type {import('vue').ObjectDirective<HTMLElement, number>}
 */
export const vHighlight = {
  mounted: (el, { value }) => play(el, value),
  updated: (el, { value, oldValue }) => {
    if (value !== oldValue) play(el, value);
  },
};
