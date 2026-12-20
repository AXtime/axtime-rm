<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  The live results page's tools (P6.2, the views redesign): Class / PAX / Overall / Run group tabs,
  the find-a-driver box and the class chips. One row on a laptop (tabs beside the search), stacked
  on a phone. Every view of the page shows the same tools, so a driver's choices carry over.
-->
<script setup>
import ClassPicker from './ClassPicker.vue';
import SearchField from './SearchField.vue';

defineProps({
  /** @type {import('vue').PropType<readonly { key: string, label: string }[]>} */
  tabs: { type: Array, required: true },
  /** Class chips to pick from; none hides the row. */
  /** @type {import('vue').PropType<string[]>} */
  classes: { type: Array, default: () => [] },
});
const tab = defineModel('tab', { type: String, required: true });
const text = defineModel('text', { type: String, default: '' });
const pickedClass = defineModel('pickedClass', { type: String, default: '' });
</script>

<template>
  <div class="res-tools">
    <div class="tools-row">
      <div class="tabs" role="tablist" aria-label="Results by">
        <button
          v-for="t in tabs"
          :id="`tab-${t.key}`"
          :key="t.key"
          type="button"
          role="tab"
          class="tab"
          :aria-selected="tab === t.key"
          aria-controls="results-panel"
          @click="tab = t.key"
        >{{ t.label }}</button>
      </div>
      <SearchField v-model="text" class="search" label="Find a driver: car number, name or class" placeholder="Car number, name or class" data-testid="results-search" />
    </div>
    <ClassPicker v-if="classes.length > 0" v-model="pickedClass" class="classes" :classes="classes" />
  </div>
</template>

<style scoped>
.res-tools {
  display: grid;
  gap: var(--space-2);
  padding: var(--space-1) 0 var(--space-2);
  background: var(--color-bg);
}
.tools-row {
  display: grid;
  gap: var(--space-2);
}
/* A segmented switch: the open tab is a raised pill, the others plain text. */
.tabs {
  display: flex;
  gap: var(--space-1);
  overflow-x: auto;
  padding: var(--space-1);
  border: var(--border-width) solid var(--color-border);
  border-radius: var(--radius-2);
  background: var(--color-surface);
}
.tab {
  flex: 1 0 auto;
  min-height: var(--tap-target);
  padding: 0 var(--space-3);
  border: 0;
  border-radius: var(--radius-1);
  background: none;
  color: var(--color-text-muted);
  font: inherit;
  white-space: nowrap;
  cursor: pointer;
}
.tab[aria-selected='true'] {
  background: var(--color-surface-2);
  box-shadow: inset 0 0 0 var(--border-width) var(--color-border);
  color: var(--color-text);
  font-weight: bold;
}
/* A tablet or wider: the tabs and the search share one row. */
@media (min-width: 40rem) {
  .tools-row {
    grid-template-columns: auto minmax(0, 1fr);
    align-items: center;
  }
}
</style>
