<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Take over on the backup computer (phase 12, P12.8b): a short checklist ticked by hand (hold
     cars, the main computer off, the timer cable moved here, which ticks itself when a serial port
     appears), then today's Time Keeper PIN or a sign-in, then Take over now. Behind "take over
     anyway" (the main computer still answers but can't time) it also asks for typed TAKE OVER.
     Nothing changes on this computer until Take over now. -->
<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import * as api from '../api/backupComputer.js';
import { ApiError } from '../api/client.js';
import { pickTimerPort, TAKE_OVER_WORDS } from '../backupComputer.js';
import { BAUD_OPTIONS, INTERFACE_OPTIONS, portOptions } from '../hardware.js';
import { useBackupComputerStore } from '../stores/backupComputer.js';
import { useToastsStore } from '../stores/toasts.js';
import AppDialog from './AppDialog.vue';
import FormField from './FormField.vue';
import SelectField from './SelectField.vue';

const props = defineProps({
  /** The main computer still answers: also ask for typed TAKE OVER. */
  anyway: { type: Boolean, default: false },
});
const open = defineModel('open', { type: Boolean, default: false });

const backup = useBackupComputerStore();
const toasts = useToastsStore();

const mainName = computed(() => backup.peerName ?? 'the main computer');
const heardAt = computed(() => backup.takeOver?.heardAt ?? backup.health?.heardAt ?? null);
const behindBy = computed(() => backup.takeOver?.behindBy ?? 0);
const lastSpoke = computed(() =>
  heardAt.value
    ? new Date(heardAt.value).toLocaleTimeString([], {
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
      })
    : null,
);

const held = ref(false);
const mainOff = ref(false);
/** 'timer' or 'none' (manual timing). */
const cable = ref('timer');
const port = ref('');
const iface = ref('');
const baud = ref('9600');
/** @type {import('vue').Ref<{ path: string, manufacturer?: string }[]>} */
const ports = ref([]);
/** @type {import('vue').Ref<string[] | null>} */
const atOpen = ref(null);
const portsError = ref('');
const found = ref('');
let defaultsSet = false;
let mainPort = '';

const how = ref('pin');
const pin = ref('');
const username = ref('');
const password = ref('');
const typed = ref('');
const busy = ref(false);
const problem = ref('');

/** @type {ReturnType<typeof setInterval> | undefined} */
let poll;
async function listPorts() {
  try {
    const answer = await api.getTakeOverPorts();
    ports.value = answer.ports;
    portsError.value = answer.error ?? '';
    if (!defaultsSet) {
      defaultsSet = true;
      const main = answer.mainTimer;
      mainPort = main?.port ?? '';
      iface.value = main?.interface ?? '';
      baud.value = String(main?.baud ?? 9600);
      if (main && !main.enabled) cable.value = 'none';
    }
    const picked = pickTimerPort(answer.ports, atOpen.value, mainPort);
    if (atOpen.value === null) atOpen.value = answer.ports.map((p) => p.path);
    // A port that appears is the cable just moved: chosen and said so, even over a choice made.
    if (picked?.found && found.value !== picked.path) {
      port.value = picked.path;
      found.value = picked.path;
      cable.value = 'timer';
    } else if (!port.value && picked) {
      port.value = picked.path;
    }
  } catch {
    // Tried again on the next tick.
  }
}

function reset() {
  held.value = false;
  mainOff.value = false;
  cable.value = 'timer';
  port.value = '';
  ports.value = [];
  atOpen.value = null;
  found.value = '';
  defaultsSet = false;
  mainPort = '';
  pin.value = '';
  username.value = '';
  password.value = '';
  typed.value = '';
  problem.value = '';
}

watch(
  open,
  (value) => {
    clearInterval(poll);
    if (!value) return;
    reset();
    listPorts();
    poll = setInterval(listPorts, 2000);
  },
  { immediate: true },
);
onBeforeUnmount(() => clearInterval(poll));

const foundPort = computed(() => ports.value.find((p) => p.path === found.value) ?? null);
const portChoices = computed(() => portOptions(ports.value, port.value));
const cableReady = computed(
  () => cable.value === 'none' || (port.value !== '' && iface.value !== '' && baud.value !== ''),
);
const confirmReady = computed(() =>
  how.value === 'pin' ? pin.value.trim() !== '' : username.value.trim() !== '' && password.value !== '',
);
const wordsReady = computed(
  () => !props.anyway || typed.value.trim().toUpperCase() === TAKE_OVER_WORDS,
);
const ready = computed(
  () => held.value && mainOff.value && cableReady.value && confirmReady.value && wordsReady.value,
);

async function submit() {
  if (!ready.value || busy.value) return;
  busy.value = true;
  problem.value = '';
  try {
    await api.takeOver({
      ...(how.value === 'pin'
        ? { pin: pin.value.trim() }
        : { username: username.value.trim(), password: password.value }),
      ...(props.anyway ? { anyway: true } : {}),
      // null: no timer cable, so this computer's timer is turned off.
      timer:
        cable.value === 'timer'
          ? { port: port.value, interface: iface.value, baud: Number(baud.value) }
          : null,
    });
    const live = backup.liveEvent;
    // The page loads again as the main computer's: signed in (the answer set the cookie), with
    // every control and the registration list, and sockets that no longer follow a copy.
    toasts.successAfterReload('This is now the main computer. Tell the starter to go.');
    window.location.assign(live ? `/c/${live.clubShort}/events/${live.id}/time-keeper` : '/');
  } catch (err) {
    problem.value =
      err instanceof ApiError || err instanceof Error ? err.message : String(err);
    pin.value = '';
    password.value = '';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AppDialog v-model:open="open" :title="props.anyway ? 'Take over anyway' : 'Take over'" :locked="busy">
    <form class="stack take-over" novalidate data-testid="take-over" @submit.prevent="submit">
      <p v-if="props.anyway" class="warn-box">
        {{ mainName }} still answers. Only take over if it can’t time (a frozen screen, a broken
        timer port). It stops taking changes as soon as it hears this computer took over.
      </p>
      <p v-else-if="behindBy > 0" class="warn-box">
        This computer was {{ behindBy }} {{ behindBy === 1 ? 'change' : 'changes' }} behind when
        contact was lost. Check the last runs against the timer once it times.
      </p>

      <ul class="checklist">
        <li>
          <label class="check">
            <input v-model="held" type="checkbox" data-testid="take-over-held" />
            Hold cars at the start
          </label>
        </li>
        <li>
          <label class="check">
            <input v-model="mainOff" type="checkbox" data-testid="take-over-main-off" />
            <span>
              Make sure <strong>{{ mainName }}</strong> is off or unplugged
              <span v-if="lastSpoke" class="muted">(it last spoke at {{ lastSpoke }})</span>
            </span>
          </label>
        </li>
        <li>
          <fieldset class="cable">
            <legend>Move the timer cable to this computer</legend>
            <div class="row">
              <label class="check">
                <input v-model="cable" type="radio" value="timer" data-testid="take-over-cable" />
                Timer cable
              </label>
              <label class="check">
                <input v-model="cable" type="radio" value="none" data-testid="take-over-no-cable" />
                No timer cable (Manual Timer)
              </label>
            </div>
            <template v-if="cable === 'timer'">
              <p v-if="foundPort" class="found" role="status" data-testid="take-over-found">
                Found the timer: {{ foundPort.manufacturer ? `${foundPort.manufacturer} ` : '' }}({{ foundPort.path }})
              </p>
              <p v-else-if="!port" class="muted" role="status">
                Plug the timer cable in: it is found by itself.
              </p>
              <p v-if="portsError" class="muted">{{ portsError }}</p>
              <SelectField v-model="port" label="Serial port" :options="portChoices" />
              <SelectField v-model="iface" label="Interface" :options="INTERFACE_OPTIONS" hint="From the main computer’s settings." />
              <SelectField v-model="baud" label="Speed (baud)" :options="BAUD_OPTIONS" />
            </template>
          </fieldset>
        </li>
      </ul>

      <fieldset class="confirm">
        <legend>Confirm</legend>
        <div class="row" role="radiogroup" aria-label="Confirm with">
          <label class="check"><input v-model="how" type="radio" value="pin" /> Time Keeper PIN</label>
          <label class="check"><input v-model="how" type="radio" value="sign-in" /> Sign in</label>
        </div>
        <FormField
          v-if="how === 'pin'"
          v-model="pin"
          label="Today’s Time Keeper PIN"
          type="password"
          autocomplete="off"
          data-testid="take-over-pin"
        />
        <template v-else>
          <FormField v-model="username" label="Username" autocomplete="username" />
          <FormField v-model="password" label="Password" type="password" autocomplete="current-password" />
        </template>
        <FormField
          v-if="props.anyway"
          v-model="typed"
          :label="`Type ${TAKE_OVER_WORDS}`"
          autocomplete="off"
          data-testid="take-over-words"
        />
      </fieldset>

      <p v-if="problem" class="error" role="alert" data-testid="take-over-problem">{{ problem }}</p>

      <div class="form-actions">
        <button class="btn" type="button" :disabled="busy" @click="open = false">Cancel</button>
        <button class="btn btn-danger" type="submit" :disabled="!ready || busy" data-testid="take-over-now">
          {{ busy ? 'Taking over…' : 'Take over now' }}
        </button>
      </div>
    </form>
  </AppDialog>
</template>

<style scoped>
.checklist {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: var(--space-2);
}
.checklist > li {
  padding: var(--space-2) var(--space-3);
  border: var(--border-width) solid var(--color-border);
  border-radius: var(--radius-2);
}
.check {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 0;
}
.cable,
.confirm {
  display: grid;
  gap: var(--space-2);
  border: none;
  padding: 0;
  margin: 0;
}
.cable legend,
.confirm legend {
  font-weight: 600;
  padding: 0;
}
.cable .row {
  gap: var(--space-4);
}
.row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-4);
}
.found {
  color: var(--color-ok);
  font-weight: 600;
}
.warn-box {
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-2);
  background: var(--color-warn-soft);
}
.error {
  color: var(--color-danger);
}
.form-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}
</style>
