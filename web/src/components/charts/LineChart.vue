<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  One or two lines over events (phase-18 club stats): entries per event, or the entries of two
  seasons by event number. The first line is the accent color, the second a dashed muted line,
  so the two differ by more than color, and a legend names them. Each point is a dot with its
  number on hover, and the table under it (visually hidden) is what a screen reader reads.
-->
<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

const props = defineProps({
  /**
   * @type {import('vue').PropType<{ label: string, points: { x: number, y: number,
   *   title: string }[] }[]>}
   */
  series: { type: Array, required: true },
  /** What the numbers are, for the table: "Entries". */
  unit: { type: String, required: true },
  /** What the x values are, for the table: "Event". */
  xLabel: { type: String, required: true },
  label: { type: String, required: true },
});

// Drawn in real pixels at the width it has, so text and dots stay their size on a phone and on
// a wide laptop alike (a scaled viewBox would blow them up).
const HEIGHT = 200;
const box = ref(/** @type {HTMLElement | null} */ (null));
const width = ref(640);
/** @type {ResizeObserver | null} */
let watcher = null;
onMounted(() => {
  const el = box.value;
  if (!el) return;
  width.value = Math.max(240, el.clientWidth);
  watcher = new ResizeObserver(() => {
    width.value = Math.max(240, el.clientWidth);
  });
  watcher.observe(el);
});
onBeforeUnmount(() => watcher?.disconnect());
const WIDTH = computed(() => width.value);
const PAD = { left: 36, right: 12, top: 12, bottom: 24 };

const xs = computed(() => props.series.flatMap((s) => s.points.map((p) => p.x)));
const minX = computed(() => Math.min(1, ...xs.value));
const maxX = computed(() => Math.max(minX.value + 1, ...xs.value));
/** A round top for the y axis, so the grid lines land on easy numbers. */
const top = computed(() => {
  const max = Math.max(1, ...props.series.flatMap((s) => s.points.map((p) => p.y)));
  const step = 10 ** Math.floor(Math.log10(max));
  const nice = [1, 2, 5, 10].map((f) => f * step).find((n) => n * 4 >= max) ?? step * 10;
  return Math.ceil(max / nice) * nice;
});
const ticks = computed(() => [0, 1, 2, 3, 4].map((i) => (top.value * i) / 4));

/** @param {number} x */
const px = (x) =>
  PAD.left + ((x - minX.value) * (WIDTH.value - PAD.left - PAD.right)) / (maxX.value - minX.value);
/** @param {number} y */
const py = (y) => HEIGHT - PAD.bottom - (y * (HEIGHT - PAD.top - PAD.bottom)) / top.value;

const paths = computed(() =>
  props.series.map((s) =>
    s.points.map((p, i) => `${i ? 'L' : 'M'}${px(p.x).toFixed(1)},${py(p.y).toFixed(1)}`).join(''),
  ),
);
/** Every x, for the table. */
const rows = computed(() => [...new Set(xs.value)].sort((a, b) => a - b));
/** Label only some x values when there are many, so they never run into each other. */
const xTicks = computed(() => {
  const every = Math.max(1, Math.ceil((rows.value.length * 32) / (WIDTH.value - PAD.left)));
  return rows.value.filter((_, i) => i % every === 0);
});
</script>

<template>
  <figure ref="box" class="line-chart" data-testid="line-chart">
    <ul v-if="series.length > 1" class="legend">
      <li v-for="(s, i) in series" :key="s.label">
        <svg viewBox="0 0 24 8" class="key" aria-hidden="true">
          <line :class="`line s${i}`" x1="0" y1="4" x2="24" y2="4" />
        </svg>
        {{ s.label }}
      </li>
    </ul>
    <svg :viewBox="`0 0 ${WIDTH} ${HEIGHT}`" :width="WIDTH" :height="HEIGHT" role="img" :aria-label="label">
      <title>{{ label }}</title>
      <g class="grid" aria-hidden="true">
        <g v-for="t in ticks" :key="t">
          <line :x1="PAD.left" :x2="WIDTH - PAD.right" :y1="py(t)" :y2="py(t)" />
          <text :x="PAD.left - 6" :y="py(t)" class="y-label">{{ t }}</text>
        </g>
        <text v-for="x in xTicks" :key="x" :x="px(x)" :y="HEIGHT - 6" class="x-label">{{ x }}</text>
      </g>
      <g v-for="(s, i) in series" :key="s.label">
        <path :d="paths[i]" :class="`line s${i}`" />
        <circle
          v-for="p in s.points"
          :key="p.x"
          :class="`dot s${i}`"
          :cx="px(p.x)"
          :cy="py(p.y)"
          r="4"
        >
          <title>{{ p.title }}</title>
        </circle>
      </g>
    </svg>
    <table class="visually-hidden">
      <caption>{{ label }}</caption>
      <thead>
        <tr>
          <th scope="col">{{ xLabel }}</th>
          <th v-for="s in series" :key="s.label" scope="col">{{ s.label }} ({{ unit }})</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="x in rows" :key="x">
          <th scope="row">{{ x }}</th>
          <td v-for="s in series" :key="s.label">{{ s.points.find((p) => p.x === x)?.y ?? '' }}</td>
        </tr>
      </tbody>
    </table>
  </figure>
</template>

<style scoped>
.line-chart {
  margin: 0;
}
.line-chart > svg {
  display: block;
  max-width: 100%;
  overflow: visible;
}
.grid line {
  stroke: var(--color-border-subtle);
  stroke-width: 1;
}
.grid text {
  fill: var(--color-text-muted);
  font-size: var(--font-size-0);
}
.y-label {
  text-anchor: end;
  dominant-baseline: middle;
}
.x-label {
  text-anchor: middle;
}
.line {
  fill: none;
  stroke-width: 2;
  stroke-linejoin: round;
  stroke-linecap: round;
}
.line.s0 {
  stroke: var(--color-accent);
}
.line.s1 {
  stroke: var(--color-text-muted);
  stroke-dasharray: 6 4;
}
.dot {
  stroke: var(--color-surface);
  stroke-width: 2;
}
.dot.s0 {
  fill: var(--color-accent);
}
.dot.s1 {
  fill: var(--color-text-muted);
}
.legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-4);
  margin: 0 0 var(--space-2);
  padding: 0;
  list-style: none;
  font-size: var(--font-size-1);
}
.legend li {
  display: flex;
  align-items: center;
  gap: var(--space-1);
}
.key {
  width: 1.5rem;
  height: 0.5rem;
}
</style>
