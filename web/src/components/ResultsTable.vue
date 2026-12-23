<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  A ranked list of drivers (P6.1), for overall, PAX or one class group. `rank` says which place,
  time and gap each row shows. Rows open to show the driver's runs; only open rows render them,
  so 300 drivers stay light without a virtual list.
-->
<script setup>
import { computed } from 'vue';
import { runSlots } from '../resultsViews.js';
import { seasonRankText } from '../standings.js';
import DriverRow from './DriverRow.vue';

const props = defineProps({
  /** @type {import('vue').PropType<import('../results.js').ResultItem[]>} */
  drivers: { type: Array, required: true },
  /** @type {import('vue').PropType<'overall' | 'pax' | 'class' | 'classPax'>} */
  rank: { type: String, default: 'overall' },
  /** @type {import('vue').PropType<Map<number, import('../results.js').ResultRun[]>>} */
  runs: { type: Map, default: () => new Map() },
  /** @type {import('vue').PropType<Map<number, { name: string, color: string, label?: string }>>} */
  runGroups: { type: Map, default: () => new Map() },
  /** @type {import('vue').PropType<Set<string>>} */
  starred: { type: Set, default: () => new Set() },
  /** @type {import('vue').PropType<Set<number>>} */
  open: { type: Set, default: () => new Set() },
  label: { type: String, default: 'Results' },
  canStar: { type: Boolean, default: true },
  /** Show every run's time in the row when the list is wide enough (a laptop or a TV). */
  inlineRuns: { type: Boolean, default: false },
  /** @type {import('vue').PropType<((run: import('../results.js').ResultRun) => string) | null>} */
  runHref: { type: Function, default: null },
  /** Where a driver's car photos are (phase-13), shown in open rows; none when null. */
  /** @type {import('vue').PropType<((driver: import('../results.js').ResultItem) => string) | null>} */
  photosHref: { type: Function, default: null },
  /** Season places by entry id (P7.3), shown in open rows. */
  /** @type {import('vue').PropType<Map<number, import('../api/events.js').SeasonRank>>} */
  seasonRanks: { type: Map, default: () => new Map() },
  /** Combined places in words by entry id (phase-14, multi-day events), shown in open rows. */
  /** @type {import('vue').PropType<Map<number, string>>} */
  combinedTexts: { type: Map, default: () => new Map() },
  /** Line every row's runs up in columns under a Run 1, Run 2… header (the Table view). */
  alignRuns: { type: Boolean, default: false },
  /** Class places gained or lost lately by entry id (the Live view). */
  /** @type {import('vue').PropType<Map<number, number>>} */
  moves: { type: Map, default: () => new Map() },
  /** What just changed, by entry id, to highlight for a moment. */
  /** @type {import('vue').PropType<import('../composables/useChanges.js').Changes | null>} */
  changes: { type: Object, default: null },
});
const emit = defineEmits(['toggle', 'star']);

/** @param {import('../results.js').ResultItem} p */
function columns(p) {
  switch (props.rank) {
    case 'pax':
      return { place: p.rankPax, bestMs: p.bestPaxMs, gapMs: p.diffPrevPaxMs };
    case 'class':
      return { place: p.rankClass, bestMs: p.bestMs, gapMs: p.diffPrevClassMs };
    case 'classPax':
      return { place: p.rankClass, bestMs: p.bestPaxMs, gapMs: p.diffPrevClassMs };
    default:
      return { place: p.rankOverall, bestMs: p.bestMs, gapMs: p.diffPrevOverallMs };
  }
}
const rows = computed(() => props.drivers.map((p) => ({ p, ...columns(p) })));
/** The place this list shows, as `RESULT_RULES` names it. */
const placePart = computed(() => (props.rank === 'classPax' ? 'class' : props.rank));
const slots = computed(() => (props.alignRuns ? runSlots(props.drivers, props.runs) : 0));
const timeLabel = computed(() => (props.rank === 'pax' || props.rank === 'classPax' ? 'PAX' : 'Best'));
</script>

<template>
  <div class="results-table">
  <!-- Column names for sighted readers on a wide list; each row's place, name and times carry
       their own labels for screen readers. -->
  <div v-if="slots > 0 && inlineRuns" class="head" aria-hidden="true" :style="{ '--run-slots': slots }">
    <span class="h-place">Pos</span>
    <span />
    <span>Driver</span>
    <span class="h-runs"><span v-for="n in slots" :key="n">Run {{ n }}</span></span>
    <span class="h-best">{{ timeLabel }}</span>
  </div>
  <ol class="rows" :aria-label="label">
    <DriverRow
      v-for="row in rows"
      :key="row.p.id"
      :driver="row.p"
      :place="row.place"
      :best-ms="row.bestMs"
      :gap-ms="row.gapMs"
      :runs="runs.get(row.p.id) ?? []"
      :run-group="row.p.runGroupId === null ? null : (runGroups.get(row.p.runGroupId) ?? null)"
      :starred="starred.has(row.p.carNumber)"
      :open="open.has(row.p.id)"
      :can-star="canStar"
      :inline-runs="inlineRuns"
      :run-href="runHref"
      :season-text="open.has(row.p.id) ? seasonRankText(seasonRanks.get(row.p.id)) : ''"
      :combined-text="open.has(row.p.id) ? (combinedTexts.get(row.p.id) ?? '') : ''"
      :photos-href="open.has(row.p.id) && photosHref ? photosHref(row.p) : ''"
      :run-slots="slots"
      :move="moves.get(row.p.id) ?? 0"
      :changed-at="changes?.at(row.p.id) ?? 0"
      :place-changed-at="changes?.at(row.p.id, placePart) ?? 0"
      @toggle="emit('toggle', $event)"
      @star="emit('star', $event)"
    />
  </ol>
  </div>
</template>

<style scoped>
.results-table {
  /* Rows can lay out by the list's own width (DriverRow shows the runs inline when it is wide). */
  container-type: inline-size;
}
.rows {
  margin: 0;
  padding: 0;
  list-style: none;
}
.head {
  display: none;
}
/* The same columns as a wide DriverRow (its .with-runs .line), so the names sit over them. */
@container (min-width: 44rem) {
  .head {
    --run-col: 6.5rem;
    display: grid;
    grid-template-columns: var(--space-6) var(--tap-target) minmax(12rem, 1fr) minmax(0, max-content) auto;
    gap: var(--space-2);
    padding: var(--space-1) 0;
    border-bottom: var(--border-width) solid var(--color-border);
    color: var(--color-text-muted);
    font-size: var(--font-size-0);
    letter-spacing: 0.05em;
    text-transform: uppercase;
  }
  .h-place {
    text-align: right;
  }
  .h-runs {
    display: grid;
    grid-template-columns: repeat(auto-fill, var(--run-col));
    justify-content: start;
    width: calc(var(--run-slots) * var(--run-col) + (var(--run-slots) - 1) * var(--space-2));
    max-width: 100%;
    gap: 0 var(--space-2);
    text-align: right;
  }
  .h-best {
    min-width: 5rem;
    text-align: right;
  }
}
</style>
