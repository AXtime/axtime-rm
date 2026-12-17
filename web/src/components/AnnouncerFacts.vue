<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  What one finish did for the driver (P6.3): class place and how it moved, time cut from their
  best, gap to the class leader, overall and PAX place. Used by the last finish card and the feed.
  On day 2 or later of a multi-day event, a second line says what it did for the combined results
  (phase-14 P14.5b).
-->
<script setup>
import { computed } from 'vue';
import { combinedFact, leaderGapText, moveLabel, moveText, timeOffText } from '../announcer.js';

const props = defineProps({
  /** @type {import('vue').PropType<import('../announcer.js').FeedItem>} */
  item: { type: Object, required: true },
});
const combined = computed(() =>
  props.item.run.penalty ? null : combinedFact(props.item.run, props.item.group),
);
</script>

<template>
  <p v-if="!item.run.penalty && item.run.rankClass > 0" class="facts">
    <span>
      {{ item.run.rankClass === 1 ? 'Leads' : `P${item.run.rankClass} in` }} {{ item.group }}<template v-if="item.usesPax"> (PAX)</template>
      <span v-if="moveText(item.run.rankClassChange)" class="move" :aria-label="moveLabel(item.run.rankClassChange)">{{ moveText(item.run.rankClassChange) }}</span>
    </span>
    <span v-if="timeOffText(item.run.timeOffBestMs)">{{ timeOffText(item.run.timeOffBestMs) }}</span>
    <span v-if="leaderGapText(item)" class="muted">{{ leaderGapText(item) }}</span>
    <span class="muted">Overall P{{ item.run.rankOverall }}<template v-if="item.run.rankPax"> · PAX P{{ item.run.rankPax }}</template></span>
  </p>
  <p v-if="combined" class="facts combined" data-testid="combined-fact">
    <span>
      <strong>Combined</strong> {{ combined.place }}
      <span v-if="moveText(combined.change)" class="move" :aria-label="moveLabel(combined.change)">{{ moveText(combined.change) }}</span>
    </span>
    <span v-if="combined.gap">{{ combined.gap }}</span>
    <span v-if="combined.overall" class="muted">Combined {{ combined.overall }}</span>
  </p>
</template>

<style scoped>
.facts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-3);
  margin: var(--space-1) 0 0;
}
.combined {
  margin-top: 0;
}
.move {
  margin-left: var(--space-1);
  font-weight: bold;
}
</style>
