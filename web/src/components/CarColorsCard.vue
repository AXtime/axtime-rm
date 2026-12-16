<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup>
// Car colors on Club settings: the list every car color picker offers (member cars, registration,
// check-in), each with the swatch screens show beside a car. Saving an empty list, or "Use the
// standard list", goes back to the standard colors.
import { ArrowDown, ArrowUp, Plus, Trash2 } from '@lucide/vue';
import { ref, watch } from 'vue';
import {
  DEFAULT_CAR_COLORS,
  MAX_CAR_COLOR_NAME,
  MAX_CAR_COLORS,
} from '../../../server/src/domain/clubs/carColors.js';
import { updateClub } from '../api/clubs.js';
import { useClubsStore } from '../stores/clubs.js';
import { useToastsStore } from '../stores/toasts.js';

const props = defineProps({
  clubId: { type: Number, required: true },
  /** @type {import('vue').PropType<import('../api/clubs.js').CarColor[]>} */
  colors: { type: Array, required: true },
});

const clubs = useClubsStore();
const toasts = useToastsStore();
/** Each row keeps a key of its own, so moving a row doesn't move another row's typing. */
let nextKey = 0;
/** @param {readonly import('../api/clubs.js').CarColor[]} list */
const rowsOf = (list) => list.map((c) => ({ key: nextKey++, name: c.name, hex: c.hex }));
const rows = ref(rowsOf(props.colors));
watch(
  () => props.colors,
  (list) => {
    rows.value = rowsOf(list);
  },
);
const busy = ref(false);
const error = ref('');

/** @param {number} index @param {number} by */
function move(index, by) {
  const next = [...rows.value];
  const [row] = next.splice(index, 1);
  next.splice(index + by, 0, row);
  rows.value = next;
}

function add() {
  rows.value.push({ key: nextKey++, name: '', hex: '#888888' });
}

function useStandard() {
  rows.value = rowsOf(DEFAULT_CAR_COLORS);
}

async function save() {
  busy.value = true;
  error.value = '';
  try {
    const carColors = rows.value.map(({ name, hex }) => ({ name, hex }));
    const { club } = await updateClub(props.clubId, { carColors });
    rows.value = rowsOf(club.carColors ?? []);
    // The pickers and swatches read the club list.
    await clubs.load({ force: true });
    toasts.success('Car colors saved');
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="form card" novalidate data-testid="car-colors" @submit.prevent="save">
    <h2>Car colors</h2>
    <p class="muted">
      The colors to pick from for a car. Screens show the swatch beside each car so volunteers can spot
      it. Changing a name here doesn’t change cars that already have a color.
    </p>
    <p v-if="error" class="alert" role="alert">{{ error }}</p>
    <ul class="colors">
      <li v-for="(row, i) in rows" :key="row.key">
        <input v-model="row.hex" type="color" class="swatch" :aria-label="`${row.name || `Color ${i + 1}`} swatch`" />
        <input v-model="row.name" class="name" :aria-label="`Color ${i + 1} name`" :maxlength="MAX_CAR_COLOR_NAME" />
        <button class="icon-btn" type="button" :aria-label="`Move ${row.name || `color ${i + 1}`} up`" :disabled="i === 0" @click="move(i, -1)">
          <ArrowUp :size="16" aria-hidden="true" />
        </button>
        <button class="icon-btn" type="button" :aria-label="`Move ${row.name || `color ${i + 1}`} down`" :disabled="i === rows.length - 1" @click="move(i, 1)">
          <ArrowDown :size="16" aria-hidden="true" />
        </button>
        <button class="icon-btn" type="button" :aria-label="`Remove ${row.name || `color ${i + 1}`}`" @click="rows.splice(i, 1)">
          <Trash2 :size="16" aria-hidden="true" />
        </button>
      </li>
    </ul>
    <p v-if="rows.length === 0" class="muted">No colors: saving goes back to the standard list.</p>
    <div class="row-actions">
      <button v-if="rows.length < MAX_CAR_COLORS" class="btn" type="button" @click="add">
        <Plus :size="18" aria-hidden="true" /> Add color
      </button>
      <button class="btn" type="button" @click="useStandard">Use the standard list</button>
    </div>
    <div class="form-actions">
      <button class="btn btn-primary" type="submit" :disabled="busy">Save car colors</button>
    </div>
  </form>
</template>

<style scoped>
.colors {
  display: grid;
  gap: var(--space-2);
  padding: 0;
  margin: 0;
  list-style: none;
}
/* A grid, so the name box gives way on a phone instead of pushing the buttons off the screen. */
.colors li {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) repeat(3, auto);
  gap: var(--space-2);
  align-items: center;
}
.name {
  width: 100%;
  min-width: 0;
}
.swatch {
  flex: none;
  width: var(--tap-target);
  height: var(--tap-target);
  padding: 0;
  border: var(--border-width) solid var(--color-border);
  border-radius: var(--radius-1);
  background: none;
}
.row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
</style>
