<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- One number with its label and a short line under it (phase-18 stats pages). -->
<script setup>
defineProps({
  label: { type: String, required: true },
  value: { type: [String, Number], required: true },
  detail: { type: String, default: '' },
});
</script>

<template>
  <li class="stat-tile" data-testid="stat-tile">
    <span class="label">{{ label }}</span>
    <strong class="value">{{ value }}</strong>
    <span v-if="detail" class="detail">{{ detail }}</span>
  </li>
</template>

<style scoped>
.stat-tile {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-3);
  background: var(--color-surface);
  border: var(--border-width) solid var(--color-border);
  border-radius: var(--radius-2);
  min-width: 0;
}
.label {
  font-size: var(--font-size-1);
  font-weight: 600;
  color: var(--color-text-muted);
}
.value {
  font-size: var(--font-size-4);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.detail {
  font-size: var(--font-size-1);
  color: var(--color-text-muted);
  overflow-wrap: anywhere;
}
</style>
