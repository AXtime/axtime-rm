<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A car's color: a swatch from the club's color list with the color's name, so volunteers can
     spot the car and the color is never the only signal. A color that isn't on the club's list
     (typed before the list, or imported) shows its name without a swatch. Nothing when empty. -->
<script setup>
import { computed } from 'vue';
import { findCarColor } from '../../../server/src/domain/clubs/carColors.js';
import { useCarColors } from '../composables/useCarColors.js';

const props = defineProps({
  color: { type: String, default: '' },
});

const colors = useCarColors();
const found = computed(() => findCarColor(props.color, colors.value));
const name = computed(() => found.value?.name ?? props.color.trim());
</script>

<template>
  <span v-if="name" class="car-color" data-testid="car-color">
    <span v-if="found" class="swatch" :style="{ background: found.hex }" aria-hidden="true" />{{ name }}
  </span>
</template>

<style scoped>
.car-color {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  white-space: nowrap;
}
/* A rounded square, unlike the round run group dot beside it. The border keeps white and black
   cars visible on every theme. */
.swatch {
  display: inline-block;
  flex: none;
  width: var(--space-3);
  height: var(--space-3);
  border: var(--border-width) solid var(--color-text-muted);
  border-radius: var(--radius-1);
}
</style>
