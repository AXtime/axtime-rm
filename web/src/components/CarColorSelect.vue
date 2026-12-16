<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The car color picker: the club's color list (Club settings, "Car colors"). A color typed before
     the list, or brought in by an import, stays a choice until someone picks another, so editing a
     car never loses it. One the list spells differently ("grey") shows as the list's "Gray" but is
     kept as typed until someone picks a color, so saving another field never rewrites it. -->
<script setup>
import { computed } from 'vue';
import { findCarColor } from '../../../server/src/domain/clubs/carColors.js';
import { useCarColors } from '../composables/useCarColors.js';
import SelectField from './SelectField.vue';

defineProps({
  label: { type: String, default: 'Color' },
  error: { type: String, default: '' },
  hint: { type: String, default: '' },
});
const model = defineModel({ type: String, default: '' });
const colors = useCarColors();

const options = computed(() => {
  const value = model.value.trim();
  const found = findCarColor(value, colors.value);
  // The matching color's option carries the stored spelling, so the picker opens on it as is.
  const listed = colors.value.map((c) => ({
    value: c === found ? model.value : c.name,
    label: c.name,
  }));
  const off = value && !found;
  return [
    { value: '', label: 'No color' },
    ...(off ? [{ value: model.value, label: `${value} (not on the club’s list)` }] : []),
    ...listed,
  ];
});
</script>

<template>
  <SelectField v-model="model" :label="label" :options="options" :error="error" :hint="hint" />
</template>
