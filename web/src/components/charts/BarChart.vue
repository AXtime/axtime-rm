<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  Horizontal bars for one measure (phase-18 stats pages): classes by size, cones by station.
  One series, so one color (the accent) unless an item brings its own (a run group's color, shown
  beside its name so identity never rests on color alone). Every bar carries its number as text,
  and the list itself is the table a screen reader reads.
-->
<script setup>
import { computed } from 'vue';

const props = defineProps({
  /** @type {import('vue').PropType<{ label: string, value: number, color?: string, detail?: string }[]>} */
  items: { type: Array, required: true },
  /** What the numbers are, for screen readers: "entries", "cones". */
  unit: { type: String, required: true },
  label: { type: String, required: true },
});
const max = computed(() => Math.max(1, ...props.items.map((i) => i.value)));
</script>

<template>
  <ul class="bar-chart" :aria-label="label" data-testid="bar-chart">
    <li v-for="item in items" :key="item.label" class="row" :title="`${item.label}: ${item.value} ${unit}`">
      <span class="name">
        <span v-if="item.color" class="swatch" :style="{ background: item.color }" aria-hidden="true" />
        {{ item.label }}
      </span>
      <span class="track" aria-hidden="true">
        <span
          class="bar"
          :style="{ width: `${(item.value * 100) / max}%`, ...(item.color ? { background: item.color } : {}) }"
        />
      </span>
      <span class="value">
        {{ item.value }}<span class="visually-hidden"> {{ unit }}</span>
        <span v-if="item.detail" class="detail">{{ item.detail }}</span>
      </span>
    </li>
  </ul>
</template>

<style scoped>
.bar-chart {
  display: grid;
  grid-template-columns: minmax(4rem, max-content) 1fr max-content;
  gap: var(--space-1) var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.row {
  display: contents;
}
.name {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  overflow-wrap: anywhere;
}
.swatch {
  width: 0.75rem;
  height: 0.75rem;
  border-radius: var(--radius-1);
  border: var(--border-width) solid var(--color-border);
  flex-shrink: 0;
}
.track {
  display: flex;
  align-items: center;
}
.bar {
  display: block;
  min-width: 2px; /* tokens-ok: a zero-width bar still shows where it starts */
  height: 0.75rem;
  border-radius: 0 var(--radius-1) var(--radius-1) 0;
  background: var(--color-accent);
}
.value {
  font-variant-numeric: tabular-nums;
  text-align: right;
}
.detail {
  margin-left: var(--space-1);
  color: var(--color-text-muted);
  font-size: var(--font-size-1);
}
.row:hover .name,
.row:hover .value {
  font-weight: 600;
}
</style>
