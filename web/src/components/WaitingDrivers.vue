<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  A class or run group nobody has run in yet (the results views redesign): its drivers' names on a
  line instead of rows of dashes, each with its star, so a driver can follow their car before
  their class runs.
-->
<script setup>
import { Star } from '@lucide/vue';

defineProps({
  /** @type {import('vue').PropType<import('../results.js').ResultItem[]>} */
  drivers: { type: Array, required: true },
  label: { type: String, required: true },
  /** @type {import('vue').PropType<Set<string>>} */
  starred: { type: Set, default: () => new Set() },
});
const emit = defineEmits(['star']);
</script>

<template>
  <ol class="waiting-drivers" :aria-label="label">
    <li v-for="p in drivers" :key="p.id" :data-car="p.carNumber">
      <button
        class="icon-btn star"
        type="button"
        :aria-pressed="starred.has(p.carNumber)"
        :aria-label="`${starred.has(p.carNumber) ? 'Unstar' : 'Star'} #${p.carNumber} ${p.firstName} ${p.lastName}`"
        @click="emit('star', p.carNumber)"
      ><Star :size="16" aria-hidden="true" :fill="starred.has(p.carNumber) ? 'currentColor' : 'none'" /></button>
      <span><strong class="car-number">#{{ p.carNumber }}</strong> {{ p.firstName }} {{ p.lastName }}</span>
    </li>
  </ol>
</template>

<style scoped>
.waiting-drivers {
  display: flex;
  flex-wrap: wrap;
  gap: 0 var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}
.waiting-drivers li {
  display: inline-flex;
  align-items: center;
}
.star[aria-pressed='true'] {
  color: var(--color-warn);
}
</style>
