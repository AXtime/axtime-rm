<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Marks a driver the event's queue check refuses ("Not checked in", "No tech"), on the Car
     Queuer's and Time Keeper's driver cards, with the full reason as its tooltip. -->
<script setup>
import { Ban } from '@lucide/vue';

defineProps({
  /** @type {import('vue').PropType<{ tag: string, message: string }>} */
  block: { type: Object, required: true },
});
</script>

<template>
  <span class="queue-block" data-testid="queue-block" :title="block.message">
    <Ban :size="14" aria-hidden="true" />{{ block.tag }}
  </span>
</template>

<style scoped>
.queue-block {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: 0 var(--space-2);
  border-radius: var(--radius-pill);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: var(--font-size-0);
  font-weight: 600;
  white-space: nowrap;
}
</style>
