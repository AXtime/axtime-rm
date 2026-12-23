<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  One driver in a result list (P6.1): place, car, name, class, best time and the gap to the
  driver ahead. Tapping the row opens every run with cones and penalties, best run marked. The
  star keeps "my car" highlighted on this device.
-->
<script setup>
import { ChevronDown, ChevronRight, Star } from '@lucide/vue';
import { computed } from 'vue';
import { bestRunId, bestText, gapText } from '../results.js';
import { columnRuns } from '../resultsViews.js';
import CarColor from './CarColor.vue';
import RunGroupBadge from './RunGroupBadge.vue';
import TimeCell from './TimeCell.vue';

const props = defineProps({
  /** @type {import('vue').PropType<import('../results.js').ResultItem>} */
  driver: { type: Object, required: true },
  /** Place in this list, 0 for none yet. */
  place: { type: Number, default: 0 },
  /** The time this list ranks on (total or PAX). */
  bestMs: { type: Number, default: 0 },
  /** Gap to the driver ahead in this list. */
  gapMs: { type: Number, default: 0 },
  /** @type {import('vue').PropType<import('../results.js').ResultRun[]>} */
  runs: { type: Array, default: () => [] },
  /** @type {import('vue').PropType<{ name: string, color: string, label?: string } | null>} */
  runGroup: { type: Object, default: null },
  starred: { type: Boolean, default: false },
  /** Show the star button (screens without "my car" leave it out). */
  canStar: { type: Boolean, default: true },
  open: { type: Boolean, default: false },
  /** Where a run opens (its detail page with splits and cones by station), or null for no link. */
  /** @type {import('vue').PropType<((run: import('../results.js').ResultRun) => string) | null>} */
  runHref: { type: Function, default: null },
  /** Show every run's time in the row when the list is wide enough (UI redesign step 8). */
  inlineRuns: { type: Boolean, default: false },
  /** The driver's season place (P7.3), shown with the runs; '' for none. */
  seasonText: { type: String, default: '' },
  /** The driver's combined places on a multi-day event (phase-14), shown with the runs. */
  combinedText: { type: String, default: '' },
  /** Where this car's photos are, when the club shows photos (phase-13); none when empty. */
  photosHref: { type: String, default: '' },
  /** Run columns in this list, so every row's runs line up under the same run number. */
  runSlots: { type: Number, default: 0 },
  /** Class places gained (+) or lost (−) lately (the Live view), 0 for none. */
  move: { type: Number, default: 0 },
  /** When the driver's own times, and their place here, last changed (the brief highlight). */
  changedAt: { type: Number, default: 0 },
  placeChangedAt: { type: Number, default: 0 },
});
const emit = defineEmits(['toggle', 'star']);

const best = computed(() => bestRunId(props.runs, props.driver.bestMs));
/** Empty columns after the driver's runs, so a driver with fewer runs still lines up. */
/** The runs shown in the row: in aligned columns, reruns are left out (columnRuns). */
const inline = computed(() => (props.runSlots > 0 ? columnRuns(props.runs) : props.runs));
const emptySlots = computed(() => Math.max(0, props.runSlots - inline.value.length));
const placeLabel = computed(() => {
  const at = props.place ? `Place ${props.place}` : 'No place yet';
  if (props.move > 0) return `${at}, up ${props.move}`;
  return props.move < 0 ? `${at}, down ${-props.move}` : at;
});
const who = computed(() => `#${props.driver.carNumber} ${props.driver.firstName} ${props.driver.lastName}`);
</script>

<template>
  <li class="driver-row" :class="{ starred, open, 'with-runs': inlineRuns, aligned: runSlots > 0, unplaced: !place }" :data-car="driver.carNumber">
    <div v-highlight="changedAt" class="line">
      <span v-highlight="placeChangedAt" class="place" :aria-label="placeLabel">
        {{ place || '–' }}
        <span v-if="move > 0" class="move up" aria-hidden="true">▲{{ move }}</span>
        <span v-else-if="move < 0" class="move down" aria-hidden="true">▼{{ -move }}</span>
      </span>
      <span v-if="!canStar" aria-hidden="true" />
      <button
        v-else
        class="icon-btn star"
        type="button"
        :aria-pressed="starred"
        :aria-label="starred ? `Unstar ${who}` : `Star ${who}`"
        @click="emit('star', driver.carNumber)"
      >
        <Star :size="18" aria-hidden="true" :fill="starred ? 'currentColor' : 'none'" />
      </button>
      <button class="who" type="button" :aria-expanded="open" @click="emit('toggle', driver.id)">
        <span class="name">
          <strong class="car-number">#{{ driver.carNumber }}</strong> {{ driver.firstName }} {{ driver.lastName }}
        </span>
        <span class="muted small meta">
          {{ driver.className }}<template v-if="driver.isFun"> · FUN</template>
          <template v-if="driver.carColor"> · <CarColor :color="driver.carColor" /></template>
          <template v-if="runGroup"> · <RunGroupBadge :group="runGroup" /></template>
        </span>
        <component :is="open ? ChevronDown : ChevronRight" class="chevron" :size="16" aria-hidden="true" />
      </button>
      <!-- A glance at every run for sighted readers on a wide list; the opened list below is the
           accessible one, with links. -->
      <span v-if="inlineRuns" class="runs-inline" aria-hidden="true" :style="runSlots ? { '--run-slots': runSlots } : undefined">
        <TimeCell v-for="r in inline" :key="r.id" :run="r" :best="r.id === best" />
        <span v-for="n in emptySlots" :key="`empty-${n}`" class="empty-slot">·</span>
      </span>
      <span class="best">
        <span class="time">{{ bestText(bestMs) }}</span>
        <span class="muted small gap">{{ gapText(gapMs) }}</span>
      </span>
    </div>
    <ol v-if="open" class="runs" :aria-label="`Runs of ${who}`">
      <li v-for="r in runs" :key="r.id">
        <span class="muted small">Run {{ r.driverRunNumber || '–' }}</span>
        <RouterLink v-if="runHref" :to="runHref(r)" class="run-link"><TimeCell :run="r" :best="r.id === best" /></RouterLink>
        <TimeCell v-else :run="r" :best="r.id === best" />
      </li>
      <li v-if="runs.length === 0" class="muted small">No runs yet.</li>
      <li v-if="combinedText" class="small season" data-testid="combined-rank">{{ combinedText }}</li>
      <li v-if="seasonText" class="small season" data-testid="season-rank">{{ seasonText }}</li>
      <li v-if="photosHref" class="small"><RouterLink :to="photosHref">Photos of #{{ driver.carNumber }}</RouterLink></li>
    </ol>
  </li>
</template>

<style scoped>
.driver-row {
  border-bottom: var(--border-width) solid var(--color-border);
}
.driver-row.starred {
  background: var(--color-surface);
  box-shadow: inset var(--space-1) 0 0 var(--color-accent);
}
.line {
  display: grid;
  /* minmax(0, …) lets a long name wrap instead of pushing the best time off a phone screen. */
  grid-template-columns: var(--space-6) var(--tap-target) minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--tap-target);
}
.runs-inline {
  display: none;
}
/* A wide list (laptop, TV): name, then every run, then the best time. */
@container (min-width: 44rem) {
  .with-runs .line {
    grid-template-columns: var(--space-6) var(--tap-target) minmax(10rem, 16rem) minmax(0, 1fr) auto;
  }
  .runs-inline {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-3);
    font-size: var(--font-size-1);
    color: var(--color-text-muted);
  }
  /* Aligned run columns (the Table view): the name takes the spare width, then each run under
     its run number, then the best, so the times sit together instead of across a gap. */
  .with-runs.aligned .line {
    grid-template-columns: var(--space-6) var(--tap-target) minmax(12rem, 1fr) minmax(0, max-content) auto;
  }
  .runs-inline[style] {
    --run-col: 6.5rem;
    display: grid;
    /* Too many runs for the width: they wrap onto a second line, the same in every row and the
       header, so the columns still line up. */
    grid-template-columns: repeat(auto-fill, var(--run-col));
    justify-content: start;
    width: calc(var(--run-slots) * var(--run-col) + (var(--run-slots) - 1) * var(--space-2));
    max-width: 100%;
    gap: 0 var(--space-2);
    text-align: right;
  }
  .runs-inline :deep(.time-cell.best) {
    justify-self: end;
  }
}
/* The best run pops: accent text on a soft accent fill with a thin accent outline (Chris,
   2026-12-20, from the redesign mockup). The words "(best)" stay for screen readers. */
.runs-inline :deep(.time-cell.best),
.runs :deep(.time-cell.best) {
  padding: 0 var(--space-1);
  border-radius: var(--radius-1);
  background: var(--color-accent-soft);
  box-shadow: inset 0 0 0 var(--border-width) color-mix(in srgb, var(--color-accent) 60%, transparent);
  color: var(--color-accent);
  text-decoration: none;
}
.empty-slot {
  color: var(--color-border);
}
.move {
  display: block;
  font-size: var(--font-size-0);
  font-weight: normal;
  line-height: 1;
}
.move.up {
  color: var(--color-ok);
}
.move.down {
  color: var(--color-danger);
}
.place {
  font-weight: bold;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.who {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  min-width: 0;
  align-items: center;
  column-gap: var(--space-2);
  min-height: var(--tap-target);
  padding: var(--space-1) 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.name,
.meta {
  overflow-wrap: anywhere;
}
.meta {
  grid-column: 1;
}
.chevron {
  grid-row: 1 / span 2;
  grid-column: 2;
}
/* The best time and gap (`.line >`: the best run's TimeCell also has a `best` class). */
.line > .best {
  display: grid;
  justify-items: end;
  min-width: 5rem;
}
.time {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-weight: bold;
}
.runs {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-4);
  margin: 0;
  padding: 0 0 var(--space-3) calc(var(--space-6) + var(--tap-target) + var(--space-4));
  list-style: none;
}
.runs li {
  display: grid;
}
.run-link {
  color: inherit;
}
.runs .season {
  flex-basis: 100%;
}
.unplaced .who {
  color: var(--color-text-muted);
}
</style>
