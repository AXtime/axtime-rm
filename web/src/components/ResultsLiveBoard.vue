<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  The live results page's Live view (the views redesign): the drivers you starred as cards (class
  place, best, last run, how far to the car ahead), what the latest finishes did, and the results
  with ▲/▼ for places that changed lately. A laptop adds a class list on the left and the top
  times on the right; a phone stacks it all, the drivers you follow first.
-->
<script setup>
import { Star } from '@lucide/vue';
import { ref } from 'vue';
import { bestText } from '../results.js';
import TimeCell from './TimeCell.vue';

defineProps({
  /** @type {import('vue').PropType<import('../resultsViews.js').FollowCard[]>} */
  follows: { type: Array, default: () => [] },
  /** @type {import('vue').PropType<import('../resultsViews.js').Finish[]>} */
  finishes: { type: Array, default: () => [] },
  /** @type {import('vue').PropType<import('../results.js').StatCard[]>} */
  cards: { type: Array, default: () => [] },
  /** Which top times just changed, by card key. */
  /** @type {import('vue').PropType<import('../composables/useChanges.js').Changes | null>} */
  cardChanges: { type: Object, default: null },
  /** Which drivers and runs just changed, by id. */
  /** @type {import('vue').PropType<import('../composables/useChanges.js').Changes | null>} */
  changes: { type: Object, default: null },
  /** @type {import('vue').PropType<import('../composables/useChanges.js').Changes | null>} */
  runChanges: { type: Object, default: null },
  /** Class groups for the class list on a laptop, with how many drivers each has. */
  /** @type {import('vue').PropType<{ key: string, count: number }[]>} */
  classes: { type: Array, default: () => [] },
  /** Show the class list (the Class tab). */
  showClasses: { type: Boolean, default: false },
});
const emit = defineEmits(['star']);
const pickedClass = defineModel('pickedClass', { type: String, default: '' });

/** A phone shows the three newest finishes until asked for more. */
const PHONE_FINISHES = 3;
const moreFinishes = ref(false);

/** @param {number} move */
const moveText = (move) => (move > 0 ? `▲${move}` : move < 0 ? `▼${-move}` : '');
/** @param {number} move */
const moveWords = (move) => (move > 0 ? `up ${move}` : move < 0 ? `down ${-move}` : '');
</script>

<template>
  <div class="live-wrap">
  <div class="live-board">
    <nav v-if="showClasses && classes.length > 0" class="rail" aria-label="Classes">
      <ul>
        <li>
          <button type="button" class="rail-item" :aria-pressed="pickedClass === ''" @click="pickedClass = ''"><span>All classes</span></button>
        </li>
        <li v-for="c in classes" :key="c.key">
          <button type="button" class="rail-item" :aria-pressed="pickedClass === c.key" @click="pickedClass = pickedClass === c.key ? '' : c.key">
            <span>{{ c.key }}</span><span class="count">{{ c.count }}</span>
          </button>
        </li>
      </ul>
    </nav>

    <section class="follow" aria-labelledby="follow-title" data-testid="following">
      <h2 id="follow-title" class="section-title">Following</h2>
      <p v-if="follows.length === 0" class="muted small follow-hint">
        Tap <Star :size="14" aria-hidden="true" /><span class="visually-hidden">the star</span> beside any driver to follow them here.
      </p>
      <div v-else class="follow-cards">
        <article v-for="f in follows" :key="f.driver.id" v-highlight="changes?.at(f.driver.id) ?? 0" class="card follow-card" :data-car="f.driver.carNumber">
          <header class="follow-head">
            <button
              class="icon-btn star"
              type="button"
              :aria-label="`Unstar #${f.driver.carNumber} ${f.driver.firstName} ${f.driver.lastName}`"
              aria-pressed="true"
              @click="emit('star', f.driver.carNumber)"
            ><Star :size="18" fill="currentColor" aria-hidden="true" /></button>
            <h3><strong class="car-number">#{{ f.driver.carNumber }}</strong> {{ f.driver.firstName }} {{ f.driver.lastName }}</h3>
            <span class="muted small">{{ f.group }}</span>
          </header>
          <dl class="follow-facts">
            <div>
              <dt>Class</dt>
              <dd v-highlight="changes?.at(f.driver.id, 'class') ?? 0" class="place">{{ f.place ? `P${f.place}` : '–' }}<span class="muted small"> of {{ f.size }}</span></dd>
            </div>
            <div>
              <dt>{{ f.usesPax ? 'Best PAX' : 'Best' }}</dt>
              <dd class="mono">{{ bestText(f.bestMs) }}</dd>
            </div>
            <div class="last">
              <dt>Last run</dt>
              <dd><TimeCell v-if="f.lastRun" :run="f.lastRun" :best="f.lastIsBest" /><template v-else>–</template></dd>
            </div>
          </dl>
          <p class="muted small follow-gap">{{ f.gapNote }}</p>
        </article>
      </div>
    </section>

    <section class="finishes card" aria-labelledby="finishes-title" data-testid="just-finished">
      <h2 id="finishes-title" class="section-title">Just finished</h2>
      <p v-if="finishes.length === 0" class="muted small">No runs yet.</p>
      <ol v-else class="finish-list" :class="{ more: moreFinishes }">
        <li v-for="(f, i) in finishes" :key="f.run.id" v-highlight="runChanges?.at(f.run.id) ?? 0" :class="{ extra: i >= PHONE_FINISHES }">
          <span class="run-no muted">#{{ f.run.runNumber }}</span>
          <span class="finish-who">
            <strong class="car-number">#{{ f.driver.carNumber }}</strong> {{ f.driver.firstName }} {{ f.driver.lastName }}
            <span class="muted small finish-note">{{ f.note }}<template v-if="f.move">
              <span class="move" :class="f.move > 0 ? 'up' : 'down'" aria-hidden="true"> {{ moveText(f.move) }}</span><span class="visually-hidden">, {{ moveWords(f.move) }}</span></template></span>
          </span>
          <TimeCell :run="f.run" :best="f.isBest" />
        </li>
      </ol>
      <button v-if="finishes.length > PHONE_FINISHES" class="btn-link show-more" type="button" :aria-expanded="moreFinishes" @click="moreFinishes = !moreFinishes">
        {{ moreFinishes ? 'Fewer' : 'More finishes' }}
      </button>
    </section>

    <div class="list">
      <slot />
    </div>

    <section v-if="cards.length > 0" class="tops card" aria-labelledby="tops-title" data-testid="ttod">
      <h2 id="tops-title" class="section-title">Top times</h2>
      <ul class="tops-list">
        <li v-for="c in cards" :key="c.key" v-highlight="cardChanges?.at(c.key) ?? 0" :data-stat="c.key">
          <span class="muted small top-label">{{ c.label }}</span>
          <span v-if="c.driver" class="small top-who"><span class="car-number">#{{ c.driver.carNumber }}</span> {{ c.driver.firstName }} {{ c.driver.lastName }}</span>
          <span class="top-value">{{ c.text }}</span>
        </li>
      </ul>
    </section>
  </div>
  </div>
</template>

<style scoped>
.live-wrap {
  /* Lays out by its own width, so a side panel (the demo guide) doesn't squeeze three columns. */
  container-type: inline-size;
}
.live-board {
  display: grid;
  grid-template-areas: 'follow' 'finishes' 'list' 'tops';
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-4);
  align-items: start;
}
.rail {
  grid-area: rail;
  display: none;
}
.follow {
  grid-area: follow;
  min-width: 0;
}
.finishes {
  grid-area: finishes;
}
.list {
  grid-area: list;
  min-width: 0;
}
.tops {
  grid-area: tops;
}
.section-title {
  margin: 0 0 var(--space-2);
  font-size: var(--font-size-2);
}
.follow-hint {
  margin: 0;
}
.follow-cards {
  /* Holds the cards' screen-reader-only text, which would otherwise widen the page. */
  position: relative;
  display: grid;
  grid-auto-columns: minmax(16rem, 85%);
  grid-auto-flow: column;
  gap: var(--space-3);
  overflow-x: auto;
  scroll-snap-type: x mandatory;
  padding-bottom: var(--space-1);
}
.follow-card {
  display: grid;
  gap: var(--space-2);
  padding: var(--space-3);
  scroll-snap-align: start;
}
.follow-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.follow-head h3 {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: var(--font-size-2);
  font-weight: normal;
  overflow-wrap: anywhere;
}
.star {
  color: var(--color-warn);
}
.follow-facts {
  display: flex;
  align-items: flex-end;
  gap: var(--space-3);
  margin: 0;
}
.follow-facts dt {
  color: var(--color-text-muted);
  font-size: var(--font-size-0);
  letter-spacing: 0.05em;
  text-transform: uppercase;
}
.follow-facts dd {
  margin: 0;
  font-size: var(--font-size-3);
  font-weight: bold;
}
.follow-facts .place {
  font-size: var(--font-size-4);
  white-space: nowrap;
}
.follow-facts .last {
  margin-left: auto;
  text-align: right;
}
.follow-facts .last dd {
  font-size: var(--font-size-2);
}
.follow-gap {
  margin: 0;
}
.finish-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.finish-list li {
  display: grid;
  grid-template-columns: 2.5rem minmax(0, 1fr) auto;
  gap: var(--space-2);
  align-items: baseline;
  padding: var(--space-2) 0;
  border-top: var(--border-width) solid var(--color-border-subtle);
}
.run-no {
  font-family: var(--font-mono);
  font-size: var(--font-size-0);
}
.finish-who {
  min-width: 0;
  overflow-wrap: anywhere;
}
.finish-note {
  display: block;
}
.move.up {
  color: var(--color-ok);
}
.move.down {
  color: var(--color-danger);
}
.show-more {
  min-height: var(--tap-target);
}
.tops-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.tops-list li {
  display: grid;
  grid-template-columns: 7rem minmax(0, 1fr) auto;
  gap: var(--space-2);
  align-items: baseline;
  padding: var(--space-1) 0;
  border-top: var(--border-width) solid var(--color-border-subtle);
}
.top-who {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.top-value {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-weight: bold;
  white-space: nowrap;
}
.rail ul {
  display: grid;
  gap: var(--space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}
.rail-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: var(--tap-target);
  padding: 0 var(--space-3);
  border: 0;
  border-radius: var(--radius-1);
  background: none;
  color: var(--color-text);
  font: inherit;
  cursor: pointer;
}
.rail-item[aria-pressed='true'] {
  background: var(--color-accent);
  color: var(--color-accent-text);
  font-weight: bold;
}
.count {
  color: inherit;
  font-size: var(--font-size-0);
  opacity: 0.8;
}
/* A phone: three finishes until "More finishes". */
@container (max-width: 39.99rem) {
  .finish-list:not(.more) .extra {
    display: none;
  }
}
@container (min-width: 40rem) {
  .follow-cards {
    grid-auto-flow: row;
    grid-template-columns: repeat(auto-fill, minmax(17rem, 1fr));
    overflow-x: visible;
  }
  .show-more {
    display: none;
  }
  .live-board {
    grid-template-areas: 'follow follow' 'list finishes' 'list tops';
    grid-template-columns: minmax(0, 1fr) minmax(16rem, 20rem);
  }
}
/* A laptop or TV: classes on the left, results in the middle, the feed and top times right. */
@container (min-width: 70rem) {
  .live-board {
    grid-template-areas: 'rail follow finishes' 'rail list finishes' 'rail list tops';
    grid-template-columns: 11rem minmax(0, 1fr) minmax(18rem, 20rem);
    grid-template-rows: auto auto 1fr;
  }
  .live-board:not(:has(.rail)) {
    grid-template-areas: 'follow finishes' 'list finishes' 'list tops';
    grid-template-columns: minmax(0, 1fr) minmax(18rem, 20rem);
  }
  .rail {
    display: block;
    position: sticky;
    top: var(--space-3);
  }
}
/* A best run looks the same as in the Table view's run columns. */
.live-board :deep(.time-cell.best) {
  padding: 0 var(--space-1);
  border-radius: var(--radius-1);
  background: var(--color-accent-soft);
  box-shadow: inset 0 0 0 var(--border-width) color-mix(in srgb, var(--color-accent) 60%, transparent);
  color: var(--color-accent);
  text-decoration: none;
}
</style>
