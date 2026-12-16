<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The timer's connection settings: interface, serial port, speed, scoreboard and raw
     recordings. They belong to this computer, so they are on Server settings as well as on the
     event's Hardware page; both show this form and save the same settings. -->
<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { ApiError } from '../api/client.js';
import * as hardwareApi from '../api/hardware.js';
import {
  BAUD_OPTIONS,
  DISPLAY_OPTIONS,
  INTERFACE_OPTIONS,
  portOptions,
} from '../hardware.js';
import { useToastsStore } from '../stores/toasts.js';
import SelectField from './SelectField.vue';

const props = defineProps({
  /** @type {import('vue').PropType<import('../hardware.js').HardwareSettings>} */
  settings: { type: Object, required: true },
  /** The live event's splits, or null with no live event. */
  numberOfSplits: { type: Number, default: null },
  /** The page is busy with another timer action: saving waits until it is done. */
  disabled: { type: Boolean, default: false },
  /** The form's id: the Hardware page's setup steps link to #connection. */
  id: { type: String, default: 'connection' },
});
const emit = defineEmits({
  /** @param {import('../api/hardware.js').HardwareReply} _reply */
  saved: (_reply) => true,
  /** @param {boolean} _busy saving started or ended, so the page can hold its other actions */
  busy: (_busy) => true,
});

const toasts = useToastsStore();

/** @param {import('../hardware.js').HardwareSettings} s */
const copy = (s) => ({ ...s, baud: s.baud ?? 9600 });
/** @type {import('vue').Ref<import('../hardware.js').HardwareSettings>} */
const form = ref(copy(props.settings));
/** What the server has saved, as last seen. */
let synced = JSON.stringify(copy(props.settings));
/** @type {import('vue').Ref<Record<string, string>>} */
const fields = ref({});
const busy = ref(false);
/** @type {import('vue').Ref<{ path: string, manufacturer?: string }[]>} */
const ports = ref([]);
const portsNote = ref('');

const portChoices = computed(() => portOptions(ports.value, form.value.port));
/** The select works in strings; the setting is a number. */
const baud = computed({
  get: () => String(form.value.baud),
  set: (value) => {
    form.value.baud = Number(value);
  },
});

/** @param {import('../hardware.js').HardwareSettings} next */
function show(next) {
  form.value = copy(next);
  synced = JSON.stringify(form.value);
}
// Saved elsewhere (the other page, another admin): show what is saved now, unless this form is
// part-way through being changed.
watch(
  () => props.settings,
  (next) => {
    if (JSON.stringify(form.value) === synced) show(next);
  },
);

async function loadPorts() {
  try {
    const result = await hardwareApi.listPorts();
    ports.value = result.ports;
    portsNote.value = result.error ? `Serial ports can’t be listed: ${result.error}` : '';
  } catch (err) {
    portsNote.value = err instanceof Error ? err.message : String(err);
  }
}
onMounted(loadPorts);

async function save() {
  fields.value = {};
  busy.value = true;
  emit('busy', true);
  try {
    const reply = await hardwareApi.saveHardware(form.value);
    toasts.success('Hardware settings saved');
    show(reply.status.settings);
    emit('saved', reply);
  } catch (err) {
    // After a failed save the form keeps what was typed, so it can be sent again.
    if (err instanceof ApiError && err.fields) fields.value = err.fields;
    toasts.error(err instanceof Error ? err.message : String(err));
  } finally {
    busy.value = false;
    emit('busy', false);
  }
}
</script>

<template>
  <form :id="id" class="form card hw-connection" novalidate @submit.prevent="save">
    <h2><slot name="title">Connection</slot></h2>
    <slot />
    <label class="check">
      <input v-model="form.enabled" type="checkbox" />
      Use timing hardware
    </label>
    <SelectField v-model="form.interface" label="Interface" :options="INTERFACE_OPTIONS" :error="fields.interface" />
    <div class="port-row">
      <SelectField v-model="form.port" label="Serial port" :options="portChoices" :error="fields.port" />
      <button class="btn" type="button" @click="loadPorts">Refresh ports</button>
    </div>
    <p v-if="portsNote" class="muted">{{ portsNote }}</p>
    <SelectField
      v-model="baud"
      label="Speed (baud)"
      :options="BAUD_OPTIONS"
      :error="fields.baud"
      hint="Leave at 9600 unless the timer was set to another speed."
    />
    <SelectField v-model="form.display" label="Scoreboard" :options="DISPLAY_OPTIONS" :error="fields.display" />
    <p class="muted">The scoreboard shows each finish time. It is sent down the timer's cable, so the board must hang off the timer's interface.</p>
    <label class="check">
      <input v-model="form.recordRaw" type="checkbox" />
      Keep recordings of what the timer sends (for replaying a problem later)
    </label>
    <p class="muted">
      <template v-if="numberOfSplits === null">Splits come from the live event's settings.</template>
      <template v-else>Splits come from the live event's settings ({{ numberOfSplits }}).</template>
    </p>
    <div class="form-actions">
      <button class="btn btn-primary" type="submit" :disabled="busy || disabled">Save and connect</button>
    </div>
  </form>
</template>

<style scoped>
.port-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  align-items: end;
}
.port-row > :first-child {
  flex: 1 1 12rem;
  min-width: 0;
}
</style>
