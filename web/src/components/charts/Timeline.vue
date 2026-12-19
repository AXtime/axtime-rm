<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  One heat from first start to last finish (phase-18 Event stats): a tick for each finish, and the
  long gaps with nothing on course shaded, so a slow stretch shows at a glance. The heat's table
  beside it holds the same numbers in words.
-->
<script setup>
import { computed } from 'vue';
import { clockTime, durationText } from '../../eventStats.js';

const props = defineProps({
  firstStart: { type: Number, required: true },
  lastFinish: { type: Number, required: true },
  /** @type {import('vue').PropType<number[]>} */
  finishes: { type: Array, required: true },
  /** @type {import('vue').PropType<{ fromAt: number, toAt: number, ms: number }[]>} */
  gaps: { type: Array, default: () => [] },
  label: { type: String, required: true },
});

const WIDTH = 1000;
const span = computed(() => Math.max(1, props.lastFinish - props.firstStart));
/** @param {number} at */
const x = (at) => ((at - props.firstStart) * WIDTH) / span.value;
</script>

<template>
  <figure class="timeline" data-testid="timeline">
    <svg :viewBox="`0 0 ${WIDTH} 32`" preserveAspectRatio="none" role="img" :aria-label="label">
      <title>{{ label }}</title>
      <rect class="course" x="0" y="8" :width="WIDTH" height="16" />
      <rect
        v-for="g in gaps"
        :key="g.fromAt"
        class="gap"
        :x="x(g.fromAt)"
        y="4"
        :width="Math.max(2, x(g.toAt) - x(g.fromAt))"
        height="24"
      >
        <title>{{ clockTime(g.fromAt) }}: {{ durationText(g.ms) }} with nothing on course</title>
      </rect>
      <line
        v-for="(f, i) in finishes"
        :key="i"
        class="tick"
        :x1="x(f)"
        :x2="x(f)"
        y1="8"
        y2="24"
        vector-effect="non-scaling-stroke"
      />
    </svg>
    <figcaption class="ends">
      <span>{{ clockTime(firstStart) }}</span>
      <span>{{ clockTime(lastFinish) }}</span>
    </figcaption>
  </figure>
</template>

<style scoped>
.timeline {
  margin: 0;
}
svg {
  display: block;
  width: 100%;
  height: 2rem;
}
.course {
  fill: var(--color-surface-2);
}
.gap {
  fill: var(--color-warn-soft);
  stroke: var(--color-warn);
  vector-effect: non-scaling-stroke;
}
.tick {
  stroke: var(--color-accent);
  stroke-width: 1;
}
.ends {
  display: flex;
  justify-content: space-between;
  font-size: var(--font-size-1);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
</style>
