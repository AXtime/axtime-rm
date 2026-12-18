<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- "Be the backup computer" on a new computer's setup screen (phase 12, P12.6): find the main
     computer on the Wi-Fi (or type its address), compare the six-digit check number on both
     screens, and press They match. The main computer must be waiting (Pair a backup computer on
     its Backups page or live event page). -->
<script setup>
import { Laptop, RefreshCw } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import * as api from '../api/backupComputer.js';
import { ApiError } from '../api/client.js';
import FormField from './FormField.vue';

const emit = defineEmits(['back', 'paired']);

/** @type {import('vue').Ref<import('../api/backupComputer.js').BackupCandidate[]>} */
const candidates = ref([]);
const looking = ref(false);
const address = ref('');
const addressError = ref('');
const error = ref('');
const busy = ref(false);
/** @type {import('vue').Ref<import('../api/backupComputer.js').BackupComputerStatus | null>} */
const status = ref(null);

const joining = computed(() => status.value?.joining ?? null);

async function look() {
  looking.value = true;
  try {
    candidates.value = (await api.findMainComputers()).candidates;
  } catch {
    candidates.value = [];
  } finally {
    looking.value = false;
  }
}

/** @type {ReturnType<typeof setInterval> | undefined} */
let timer;
onMounted(async () => {
  try {
    status.value = (await api.getSetupBackup()).status;
  } catch {
    // Setup carries on; the list below still works.
  }
  look();
  timer = setInterval(async () => {
    if (joining.value?.state !== 'waiting') return;
    try {
      status.value = (await api.getSetupBackup()).status;
      if (status.value.role === 'standby') emit('paired', status.value);
    } catch {
      // Try again next second.
    }
  }, 1000);
});
onBeforeUnmount(() => clearInterval(timer));

/** @param {string} where */
async function join(where) {
  error.value = '';
  addressError.value = '';
  busy.value = true;
  try {
    status.value = (await api.joinMainComputer(where)).status;
  } catch (err) {
    if (err instanceof ApiError && err.fields?.address) addressError.value = err.fields.address;
    else error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

/** @param {boolean} yes */
async function confirm(yes) {
  busy.value = true;
  try {
    status.value = (await api.confirmJoin(yes)).status;
    if (status.value.role === 'standby') emit('paired', status.value);
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

async function again() {
  status.value = (await api.cancelJoin()).status;
  error.value = '';
  look();
}
</script>

<template>
  <div class="card stack" data-testid="setup-backup">
    <h2 class="title"><Laptop :size="20" aria-hidden="true" /> Be the backup computer</h2>

    <template v-if="joining?.state === 'comparing'">
      <p>Check that <strong>{{ joining.name }}</strong> shows the same number:</p>
      <p class="check" data-testid="setup-backup-check">{{ joining.check.slice(0, 3) }} {{ joining.check.slice(3) }}</p>
      <p v-if="error" class="alert" role="alert">{{ error }}</p>
      <div class="form-actions">
        <button class="btn" type="button" :disabled="busy" @click="confirm(false)">They don’t match</button>
        <button class="btn btn-primary" type="button" :disabled="busy" @click="confirm(true)">They match</button>
      </div>
    </template>

    <template v-else-if="joining?.state === 'waiting'">
      <p role="status">
        Waiting for someone to press <strong>They match</strong> on {{ joining.name }}…
      </p>
    </template>

    <template v-else-if="joining && joining.state !== 'paired'">
      <p class="alert" role="alert">
        {{
          joining.state === 'refused'
            ? `Didn’t pair: the numbers didn’t match, or ${joining.name} stopped waiting.`
            : joining.problem
        }}
      </p>
      <div class="form-actions">
        <button class="btn" type="button" @click="emit('back')">Back</button>
        <button class="btn btn-primary" type="button" @click="again">Try again</button>
      </div>
    </template>

    <template v-else>
      <p class="muted">
        This computer keeps a copy of everything on the main computer as it happens, and can take
        over if that one stops. First press <strong>Pair a backup computer</strong> on the main
        computer (its Backups page, or the live event's page).
      </p>
      <h3>AXti.me computers on this Wi-Fi</h3>
      <p v-if="looking" class="muted">Looking…</p>
      <p v-else-if="candidates.length === 0" class="muted">
        None found. Check the main computer is on this Wi-Fi, or type its address below.
      </p>
      <ul v-else class="list" data-testid="setup-backup-candidates">
        <li v-for="c in candidates" :key="c.address" class="item">
          <span>
            <strong>{{ c.name }}</strong><br />
            <span class="muted small">
              {{ c.clubs.join(', ') }}<template v-if="c.liveEvent"> · live: {{ c.liveEvent }}</template>
              <template v-if="!c.accepting"> · not waiting for a backup computer</template>
            </span>
          </span>
          <button class="btn btn-primary" type="button" :disabled="busy || !c.accepting" @click="join(c.address)">
            Pair<span class="visually-hidden"> with {{ c.name }}</span>
          </button>
        </li>
      </ul>
      <p>
        <button class="btn" type="button" :disabled="looking" @click="look">
          <RefreshCw :size="16" aria-hidden="true" /> Look again
        </button>
      </p>
      <form class="form" novalidate @submit.prevent="join(address)">
        <FormField
          v-model="address"
          label="Or type the main computer's address"
          hint="As on its PIN cards, for example 192.168.8.20 or axtime.local"
          :error="addressError"
        />
        <div class="form-actions">
          <button class="btn" type="submit" :disabled="busy || !address.trim()">Pair</button>
        </div>
      </form>
      <p v-if="error" class="alert" role="alert">{{ error }}</p>
      <div class="form-actions">
        <button class="btn" type="button" @click="emit('back')">Back to setup</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.title {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.check {
  font-family: var(--font-mono);
  font-size: var(--font-size-6);
  font-weight: 700;
  letter-spacing: 0.1em;
  margin: 0;
}
.list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-1) 0;
  border-bottom: var(--border-width) solid var(--color-border);
}
.small {
  font-size: var(--font-size-1);
}
</style>
