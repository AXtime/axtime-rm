<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup>
/**
 * A small status pill for RM's header (Wi-Fi, timer): an icon and a label in the tone's color.
 * On phones only the icon shows; the label stays for screen readers and tests.
 */
defineProps({
  /** A Lucide icon component. */
  icon: { type: [Object, Function], required: true },
  label: { type: String, required: true },
  /** ok, warn, bad or muted. */
  tone: { type: String, default: 'muted' },
});
</script>

<template>
  <span class="status-pill" :class="`status-pill-${tone}`" role="status" :title="label">
    <component :is="icon" :size="16" aria-hidden="true" />
    <span class="status-pill-label">{{ label }}</span>
  </span>
</template>

<style scoped>
.status-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-1) var(--space-2);
  border: var(--border-width) solid currentColor;
  border-radius: var(--radius-pill);
  font-size: var(--font-size-1);
  font-weight: 600;
  white-space: nowrap;
}
.status-pill-ok {
  color: var(--color-ok);
}
.status-pill-warn {
  color: var(--color-warn);
}
.status-pill-bad {
  color: var(--color-danger);
}
.status-pill-muted {
  color: var(--color-text-muted);
}
@media (max-width: 40rem) {
  .status-pill {
    padding: var(--space-1);
  }
  .status-pill-label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
}
</style>
