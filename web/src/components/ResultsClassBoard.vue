<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  The live results page's Classes view (the views redesign): the top time of the day large, the
  other top times beside it, then every class as a card with its first six drivers. A laptop or a
  TV shows the cards side by side; a phone shows one class at a time, with buttons to the next.
  PAX and Overall show their one list as a single card.
-->
<script setup>
import { ChevronLeft, ChevronRight } from '@lucide/vue';
import { computed, ref } from 'vue';
import ResultsTable from './ResultsTable.vue';
import WaitingDrivers from './WaitingDrivers.vue';

/** Drivers a class card shows before "All 12 in BS". */
const CARD_ROWS = 6;

const props = defineProps({
  /** @type {import('vue').PropType<import('../results.js').ResultGroup[]>} */
  groups: { type: Array, default: () => [] },
  /** PAX or Overall: one list instead of groups. */
  /** @type {import('vue').PropType<{ label: string, rank: 'pax' | 'overall', drivers: import('../results.js').ResultItem[] } | null>} */
  flat: { type: Object, default: null },
  /** The group list's place: by class, or overall within a run group. */
  /** @type {import('vue').PropType<'class' | 'group'>} */
  groupRank: { type: String, default: 'class' },
  /** @type {import('vue').PropType<import('../results.js').StatCard[]>} */
  cards: { type: Array, default: () => [] },
  /** Which top times just changed, by card key. */
  /** @type {import('vue').PropType<import('../composables/useChanges.js').Changes | null>} */
  cardChanges: { type: Object, default: null },
  /** What every list passes on to its rows (runs, stars, open rows, links). */
  rowProps: { type: Object, required: true },
});
const emit = defineEmits(['toggle', 'star']);

const top = computed(() => props.cards[0] ?? null);
const others = computed(() => props.cards.slice(1));

/** Cards opened to show every driver. */
const expanded = ref(new Set());
/** @param {string} key */
function expand(key) {
  const next = new Set(expanded.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  expanded.value = next;
}

// A phone shows one class at a time. It is kept by name: classes move when their first time
// comes in (timed classes lead) or a search narrows the list.
const currentKey = ref('');
const current = computed({
  get: () => Math.max(0, props.groups.findIndex((g) => g.key === currentKey.value)),
  set: (i) => {
    currentKey.value = props.groups[i]?.key ?? '';
  },
});
const shown = computed(() => props.groups[current.value] ?? null);
/** @param {number} step */
function go(step) {
  const n = props.groups.length;
  if (n > 0) current.value = (current.value + step + n) % n;
}

/** @param {import('../results.js').ResultGroup} g */
// Any finished run (a DNF too) shows the class as results, not "No runs yet".
const placed = (g) => g.drivers.some((p) => p.totalRuns > 0);
/** @param {import('../results.js').ResultGroup} g */
const rankOf = (g) =>
  props.groupRank === 'group' ? 'overall' : g.usesPax ? 'classPax' : 'class';
</script>

<template>
  <div class="class-board">
    <div v-if="top" class="tops" data-testid="ttod">
      <div v-highlight="cardChanges?.at(top.key) ?? 0" class="hero card" data-stat="ttod">
        <p class="hero-label">{{ top.label }}</p>
        <p class="hero-time">{{ top.text }}</p>
        <p v-if="top.driver" class="hero-who">
          <strong class="car-number">#{{ top.driver.carNumber }}</strong> {{ top.driver.firstName }} {{ top.driver.lastName }}
          <span class="muted">{{ top.driver.className }}</span>
        </p>
      </div>
      <ul v-if="others.length > 0" class="others">
        <li v-for="c in others" :key="c.key" v-highlight="cardChanges?.at(c.key) ?? 0" class="card" :data-stat="c.key">
          <span class="muted small">{{ c.label }}</span>
          <span class="other-line">
            <span class="other-time">{{ c.text }}</span>
            <span v-if="c.driver" class="small other-who"><span class="car-number">#{{ c.driver.carNumber }}</span> {{ c.driver.firstName }} {{ c.driver.lastName }}
              <span class="muted">{{ c.driver.className }}</span></span>
          </span>
        </li>
      </ul>
    </div>

    <section v-if="flat" class="board-card card wide-card" :aria-label="flat.label">
      <ResultsTable :drivers="flat.drivers" :rank="flat.rank" :label="flat.label" v-bind="rowProps" @toggle="emit('toggle', $event)" @star="emit('star', $event)" />
    </section>

    <template v-else-if="groups.length > 0">
      <div class="pager">
        <button class="btn pager-btn" type="button" aria-label="Previous class" @click="go(-1)"><ChevronLeft :size="20" aria-hidden="true" /></button>
        <label class="pager-pick">
          <span class="visually-hidden">Class</span>
          <select v-model.number="current">
            <option v-for="(g, i) in groups" :key="g.key" :value="i">{{ g.label }} · {{ g.drivers.length }} {{ g.drivers.length === 1 ? 'driver' : 'drivers' }}</option>
          </select>
        </label>
        <button class="btn pager-btn" type="button" aria-label="Next class" @click="go(1)"><ChevronRight :size="20" aria-hidden="true" /></button>
      </div>
      <div class="cards">
        <section
          v-for="g in groups"
          :key="g.key"
          class="board-card card"
          :class="{ current: shown?.key === g.key, waiting: !placed(g) }"
          :aria-labelledby="`board-${g.key}`"
        >
          <header class="card-head">
            <h2 :id="`board-${g.key}`">{{ g.label }}</h2>
            <span class="muted small">{{ g.drivers.length }} {{ g.drivers.length === 1 ? 'driver' : 'drivers' }}<template v-if="g.usesPax"> · PAX times</template></span>
          </header>
          <template v-if="placed(g)">
            <ResultsTable
              :drivers="expanded.has(g.key) ? g.drivers : g.drivers.slice(0, CARD_ROWS)"
              :rank="rankOf(g)"
              :label="`${g.label} results`"
              v-bind="rowProps"
              @toggle="emit('toggle', $event)"
              @star="emit('star', $event)"
            />
            <button v-if="g.drivers.length > CARD_ROWS" class="btn-link more" type="button" :aria-expanded="expanded.has(g.key)" @click="expand(g.key)">
              {{ expanded.has(g.key) ? `Top ${CARD_ROWS} only` : `All ${g.drivers.length} in ${g.label}` }}
            </button>
          </template>
          <template v-else>
            <p class="muted small waiting-note">No runs yet.</p>
            <WaitingDrivers :drivers="g.drivers" :label="`${g.label} results`" :starred="rowProps.starred" @star="emit('star', $event)" />
          </template>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.class-board {
  display: grid;
  gap: var(--space-4);
}
.tops {
  display: grid;
  gap: var(--space-3);
}
.tops p {
  margin: 0;
}
.hero {
  display: grid;
  gap: var(--space-1);
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
}
.hero-label {
  font-size: var(--font-size-1);
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.hero-time {
  color: var(--color-accent);
  font-family: var(--font-mono);
  font-size: var(--font-size-6);
  font-variant-numeric: tabular-nums;
  font-weight: bold;
  line-height: 1.1;
}
/* A phone: the other top times are one swipeable strip under the top time. */
.others {
  display: grid;
  grid-auto-columns: minmax(12rem, 70%);
  grid-auto-flow: column;
  gap: var(--space-2);
  overflow-x: auto;
  scroll-snap-type: x mandatory;
  margin: 0;
  padding: 0 0 var(--space-1);
  list-style: none;
}
.others > li {
  scroll-snap-align: start;
}
.others .card {
  display: grid;
  gap: var(--space-1);
  padding: var(--space-2) var(--space-3);
}
.other-line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 var(--space-2);
  min-width: 0;
}
.other-time {
  font-family: var(--font-mono);
  font-size: var(--font-size-3);
  font-variant-numeric: tabular-nums;
  font-weight: bold;
}
.cards {
  display: grid;
  gap: var(--space-3);
  align-items: start;
}
.board-card {
  display: grid;
  gap: var(--space-2);
  min-width: 0;
}
.board-card.waiting {
  border-style: dashed;
}
.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-2);
}
.card-head h2 {
  margin: 0;
  font-size: var(--font-size-3);
}
.more {
  justify-self: start;
  min-height: var(--tap-target);
}
.waiting-note {
  margin: 0;
}
.pager {
  display: grid;
  grid-template-columns: var(--tap-target) minmax(0, 1fr) var(--tap-target);
  gap: var(--space-2);
}
.pager-btn {
  justify-content: center;
  padding: 0;
}
.pager-pick select {
  width: 100%;
  font-weight: bold;
}
/* A phone: one class at a time. */
@media (max-width: 39.99rem) {
  .cards > .board-card:not(.current) {
    display: none;
  }
}
/* A tablet or wider: every class side by side; the pager isn't needed. */
@media (min-width: 40rem) {
  .pager {
    display: none;
  }
  .cards {
    grid-template-columns: repeat(auto-fill, minmax(22rem, 1fr));
  }
  .tops {
    grid-template-columns: minmax(16rem, 22rem) minmax(0, 1fr);
    align-items: stretch;
  }
  .others {
    grid-auto-flow: row;
    grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
    align-content: start;
    overflow-x: visible;
  }
}
</style>
