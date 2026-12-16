<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The timer's connection settings: On/Off, then interface, serial port, speed, scoreboard and raw
     recordings. They belong to this computer, so they are on Server settings (Timer) as well as on
     the event's Hardware page; both show this form and save the same settings. -->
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
    <fieldset class="onoff">
      <legend>Timing hardware</legend>
      <div class="onoff-choices">
        <label class="onoff-choice" :class="{ on: form.enabled }">
          <input v-model="form.enabled" type="radio" :value="true" />
          On
        </label>
        <label class="onoff-choice" :class="{ on: !form.enabled }">
          <input v-model="form.enabled" type="radio" :value="false" />
          Off
        </label>
      </div>
    </fieldset>
    <!-- Off hides the rest: those choices only matter with a timer, and are kept for next time. -->
    <p v-if="!form.enabled" class="muted" data-testid="hardware-off-note">
      Off: times come only from the Manual Timer and the Time Keeper. Turn it on to choose the timer
      and its port.
    </p>
    <template v-else>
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
      <SelectField
        v-model="form.display"
        label="Scoreboard"
        :options="DISPLAY_OPTIONS"
        :error="fields.display"
        hint="Shows each finish time. It is sent down the timer's cable, so the board must hang off the timer's interface."
      />
      <label class="check">
        <input v-model="form.recordRaw" type="checkbox" />
        Keep recordings of what the timer sends (for replaying a problem later)
      </label>
      <p class="muted">
        <template v-if="numberOfSplits === null">Splits come from the live event's settings.</template>
        <template v-else>Splits come from the live event's settings ({{ numberOfSplits }}).</template>
      </p>
    </template>
    <div class="form-actions">
      <button class="btn btn-primary" type="submit" :disabled="busy || disabled">
        {{ form.enabled ? 'Save and connect' : 'Save' }}
      </button>
    </div>
  </form>
</template>

<style scoped>
/* On/Off as two big halves of one control, easy to hit on a tablet and plain about the state
   (the old "Use timing hardware" box sat apart from the state it changed). */
.onoff {
  margin: 0;
  padding: 0;
  border: 0;
}
.onoff legend {
  margin-bottom: var(--space-1);
  font-weight: 600;
}
.onoff-choices {
  display: inline-flex;
  border: var(--border-width) solid var(--color-field-border);
  border-radius: var(--radius-2);
  overflow: hidden;
}
.onoff-choice {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 5rem;
  min-height: var(--tap-target);
  padding: 0 var(--space-4);
  background: var(--color-field);
  color: var(--color-text);
  font-weight: 600;
  cursor: pointer;
}
/* The radio covers its half, unseen, so a tap anywhere on it chooses it. */
.onoff-choice input {
  position: absolute;
  inset: 0;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}
.onoff-choice.on {
  background: var(--color-accent);
  color: var(--color-accent-text);
}
.onoff-choice:has(:focus-visible) {
  outline: var(--focus-width) solid var(--color-focus);
  outline-offset: calc(-1 * var(--focus-width));
}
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
