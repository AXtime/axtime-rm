<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The car color picker: the club's color list (Club settings, "Car colors"). A color typed before
     the list, or brought in by an import, stays a choice until someone picks another, so editing a
     car never loses it; one the list spells differently ("red") opens on the list's "Red". -->
<script setup>
import { computed, watch } from 'vue';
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

watch(
  [model, colors],
  ([value, list]) => {
    const found = findCarColor(value, list);
    if (found && found.name !== value) model.value = found.name;
  },
  { immediate: true },
);

const options = computed(() => {
  const value = model.value.trim();
  const listed = colors.value.map((c) => ({ value: c.name, label: c.name }));
  const off = value && !findCarColor(value, colors.value);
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
