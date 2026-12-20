<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- "Be the backup computer" on a new computer's setup screen (phase 12, P12.6): find the main
     computer on the Wi-Fi (or type its address), compare the six-digit check number on both
     screens, and press They match. The main computer must be waiting (Pair a backup computer on
     its Backups page or live event page). With `replace` (P12.9c), the same steps on a computer
     that has data of its own: typed REPLACE, and its data is kept in a backup, then replaced by
     the main computer's copy. -->
<script setup>
import { Laptop, RefreshCw } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import * as api from '../api/backupComputer.js';
import { ApiError } from '../api/client.js';
import { REPLACE_WORD } from '../backups.js';
import FormField from './FormField.vue';

const props = defineProps({
  /** This computer has data of its own, which the copy replaces (Backups page, owners only). */
  replace: { type: Boolean, default: false },
});
const emit = defineEmits(['back', 'paired']);

const calls = props.replace
  ? {
      status: api.getBackupComputer,
      find: api.findMainComputersToReplace,
      join: (/** @type {string} */ where) => api.startReplace(where, word.value.trim()),
      confirm: api.confirmReplace,
      cancel: api.cancelReplace,
    }
  : {
      status: api.getSetupBackup,
      find: api.findMainComputers,
      join: api.joinMainComputer,
      confirm: api.confirmJoin,
      cancel: api.cancelJoin,
    };
/** The typed word, in replace mode. */
const word = ref('');
const wordError = ref('');
const wordOk = computed(() => !props.replace || word.value.trim() === REPLACE_WORD);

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

/** @param {{ quiet?: boolean }} [options] `quiet`: a background look keeps the list on screen. */
async function look({ quiet = false } = {}) {
  if (!quiet) looking.value = true;
  try {
    candidates.value = (await calls.find()).candidates;
  } catch {
    candidates.value = [];
  } finally {
    looking.value = false;
  }
}

/** Seconds between looks for the main computer while nothing is being paired. */
const LOOK_EVERY_S = 5;
/** @type {ReturnType<typeof setInterval> | undefined} */
let timer;
onMounted(async () => {
  try {
    status.value = (await calls.status()).status;
  } catch {
    // Setup carries on; the list below still works.
  }
  look();
  // Looks again by itself every few seconds, so the main computer shows up (and turns to
  // "waiting") once it is switched on or someone presses Pair a backup computer there.
  let tick = 0;
  timer = setInterval(async () => {
    tick += 1;
    if (joining.value?.state !== 'waiting') {
      if (tick % LOOK_EVERY_S === 0 && !looking.value && !busy.value && !document.hidden) {
        look({ quiet: true });
      }
      return;
    }
    try {
      status.value = (await calls.status()).status;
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
  wordError.value = '';
  if (!wordOk.value) {
    wordError.value = `Type ${REPLACE_WORD} to replace this computer’s data`;
    return;
  }
  busy.value = true;
  try {
    status.value = (await calls.join(where)).status;
  } catch (err) {
    if (err instanceof ApiError && err.fields?.confirm) wordError.value = err.fields.confirm;
    else if (err instanceof ApiError && err.fields?.address) addressError.value = err.fields.address;
    else error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

/** @param {boolean} yes */
async function confirm(yes) {
  busy.value = true;
  try {
    status.value = (await calls.confirm(yes)).status;
    if (status.value.role === 'standby') emit('paired', status.value);
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

async function again() {
  status.value = (await calls.cancel()).status;
  error.value = '';
  look();
}
</script>

<template>
  <div class="card stack" data-testid="setup-backup">
    <h2 class="title">
      <Laptop :size="20" aria-hidden="true" />
      {{ props.replace ? 'Make this the backup computer' : 'Be the backup computer' }}
    </h2>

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
      <template v-if="props.replace">
        <p class="alert" role="alert">
          Everything on this computer (its clubs, events, results and accounts) will be replaced by
          the main computer's. A backup of it is kept first, on the Backups page as
          <strong>Before this computer became a backup computer</strong>.
        </p>
        <FormField
          v-model="word"
          :label="`Type ${REPLACE_WORD} to go on`"
          :error="wordError"
          autocomplete="off"
          data-testid="replace-word"
        />
      </template>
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
          <button class="btn btn-primary" type="button" :disabled="busy || !c.accepting || !wordOk" @click="join(c.address)">
            Pair<span class="visually-hidden"> with {{ c.name }}</span>
          </button>
        </li>
      </ul>
      <p>
        <button class="btn" type="button" :disabled="looking" @click="look()">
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
          <button class="btn" type="submit" :disabled="busy || !address.trim() || !wordOk">Pair</button>
        </div>
      </form>
      <p v-if="error" class="alert" role="alert">{{ error }}</p>
      <div class="form-actions">
        <button class="btn" type="button" @click="emit('back')">{{ props.replace ? 'Cancel' : 'Back to setup' }}</button>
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
