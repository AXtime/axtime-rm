<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A row of stat tiles that wraps to fit the screen (phase-18). -->
<script setup>
import { provide } from 'vue';

const props = defineProps({
  /** The numbers update by themselves: a tile whose number changes is highlighted for a moment. */
  live: { type: Boolean, default: false },
});
provide('statTilesLive', () => props.live);
</script>

<template>
  <ul class="stat-tiles"><slot /></ul>
</template>

<style scoped>
.stat-tiles {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 8.5rem), 1fr));
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
</style>
