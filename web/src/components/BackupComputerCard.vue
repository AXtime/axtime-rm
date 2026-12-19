<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Backup computer (phase 12, P12.6) on the main computer: pair a spare laptop or Pi so it keeps
     a copy of everything, see which one is paired, unpair it. Pairing opens a 10-minute window;
     the spare asks from its own setup screen, and both screens show the same six-digit check
     number. Shown on the Backups page and on the live event's home page to the club admin, event
     admin and Time Keeper (Chris, 2026-12-18). -->
<script setup>
import { ArrowRightLeft, Laptop, LinkOff, MonitorSmartphone } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import * as api from '../api/backupComputer.js';
import { mainHealthLine, noticeLine } from '../backupComputer.js';
import { useBackupComputerStore } from '../stores/backupComputer.js';
import { useConfirmStore } from '../stores/confirm.js';
import { useToastsStore } from '../stores/toasts.js';
import SetupBackupComputer from './SetupBackupComputer.vue';

const props = defineProps({
  /** Smaller, for the event home page's side column. */
  compact: { type: Boolean, default: false },
  /** Offer "Make this the backup computer" on a computer with data (Backups page, P12.9c). */
  canReplace: { type: Boolean, default: false },
});
/** Showing "Make this the backup computer" instead of the card's own steps. */
const replacing = ref(false);
/** Paired as the backup computer: its home page is the backup screen now. */
const becameBackup = () => window.location.assign('/');

const toasts = useToastsStore();
const confirm = useConfirmStore();
const backupStore = useBackupComputerStore();
/** @type {import('vue').Ref<import('../api/backupComputer.js').BackupComputerStatus | null>} */
const status = ref(null);
const busy = ref(false);
const now = ref(Date.now());

/** @type {ReturnType<typeof setInterval> | undefined} */
let timer;
async function load() {
  try {
    status.value = (await api.getBackupComputer()).status;
  } catch {
    // Shown again on the next tick.
  }
}
onMounted(() => {
  load();
  // The notice of the last switch comes with the public state.
  backupStore.load();
  // Quick while the window is open (the spare's request and its check number appear here),
  // slow otherwise.
  let ticks = 0;
  timer = setInterval(() => {
    now.value = Date.now();
    ticks += 1;
    if (status.value?.window || ticks % 5 === 0) load();
  }, 1000);
});
onBeforeUnmount(() => clearInterval(timer));

const request = computed(() => status.value?.window?.request ?? null);
/** How the copy is doing (P12.7). */
const health = computed(() =>
  status.value?.role === 'primary' && status.value.health
    ? mainHealthLine(status.value.health)
    : null,
);
/** The last switch (P12.8): this computer took over, or was handed over to. */
const notice = computed(() => {
  const n = backupStore.notice;
  if (status.value?.role !== 'primary' || !n || n.kind === 'rejoined') return null;
  return noticeLine(n, status.value.peer?.name ?? 'the other computer');
});
/** A planned hand over needs a backup computer that has everything. */
const canHandOver = computed(
  () => status.value?.role === 'primary' && status.value.health?.state === 'in-sync',
);
const minutesLeft = computed(() => {
  const until = status.value?.window?.until;
  if (!until) return 0;
  const ms = Math.max(0, until - now.value);
  return `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`;
});

/** @param {() => Promise<{ status: import('../api/backupComputer.js').BackupComputerStatus }>} call */
async function act(call) {
  busy.value = true;
  try {
    status.value = (await call()).status;
    return true;
  } catch (err) {
    toasts.error(err instanceof Error ? err.message : String(err));
    return false;
  } finally {
    busy.value = false;
  }
}

async function match(/** @type {boolean} */ yes) {
  const name = request.value?.name ?? 'the backup computer';
  const check = request.value?.check ?? '';
  if (!(await act(() => api.confirmPairing(yes, check)))) {
    await load();
    return;
  }
  if (!yes) toasts.error(`Didn’t pair with ${name}. Open pairing again to try once more.`);
  else if (status.value?.role === 'primary') toasts.success(`${name} is the backup computer`);
}

async function unpair() {
  const peer = status.value?.peer;
  const ok = await confirm.ask({
    title: 'Unpair the backup computer?',
    message: `${peer?.name ?? 'It'} stops keeping a copy. You can pair it again any time.`,
    confirmLabel: 'Unpair',
  });
  if (ok && (await act(api.unpairBackupComputer))) toasts.success('Unpaired');
}

async function handOver() {
  const name = status.value?.peer?.name ?? 'the backup computer';
  const ok = await confirm.ask({
    title: `Hand over to ${name}?`,
    message: `Changes wait a few seconds while ${name} copies the last of them, then it becomes the main computer and this one its backup. Move the timer cable to ${name} after, and tablets follow it.`,
    confirmLabel: 'Hand over',
  });
  if (!ok) return;
  busy.value = true;
  try {
    await api.handOver();
    toasts.successAfterReload(`${name} is now the main computer. Move the timer cable to it.`);
    // This computer is the backup computer now: its home page is the backup screen.
    window.location.assign('/');
  } catch (err) {
    toasts.error(err instanceof Error ? err.message : String(err));
    await load();
  } finally {
    busy.value = false;
  }
}

const when = (/** @type {number} */ ms) =>
  new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
</script>

<template>
  <section
    id="backup-computer"
    class="card stack backup"
    :class="{ compact: props.compact }"
    aria-labelledby="backup-computer-title"
    data-testid="backup-computer"
  >
    <h2 id="backup-computer-title"><Laptop :size="20" aria-hidden="true" /> Backup computer</h2>

    <template v-if="!status" />

    <template v-else-if="status.role === 'standby'">
      <p data-testid="backup-computer-state">
        This computer is the backup computer for <strong>{{ status.peer?.name }}</strong>.
      </p>
      <p class="row">
        <button class="btn" type="button" :disabled="busy" @click="unpair">
          <LinkOff :size="16" aria-hidden="true" /> Unpair
        </button>
      </p>
    </template>

    <template v-else-if="status.peer">
      <p data-testid="backup-computer-state">
        <strong>{{ status.peer.name }}</strong> is the backup computer<span v-if="status.pairedAt" class="muted">, paired {{ when(status.pairedAt) }}</span>.
      </p>
      <p v-if="health" class="health" :class="`health-${health.tone}`" data-testid="backup-computer-health">
        {{ health.text }}
      </p>
      <p v-if="notice" class="muted" data-testid="backup-computer-notice">{{ notice.text }}</p>
      <p class="row">
        <button
          v-if="canHandOver && !props.compact"
          class="btn"
          type="button"
          :disabled="busy"
          data-testid="backup-computer-hand-over"
          @click="handOver"
        >
          <ArrowRightLeft :size="16" aria-hidden="true" /> Hand over to {{ status.peer.name }}
        </button>
        <button class="btn" type="button" :disabled="busy" @click="unpair">
          <LinkOff :size="16" aria-hidden="true" /> Unpair
        </button>
      </p>
    </template>

    <template v-else-if="request?.check">
      <p>
        <strong>{{ request.name }}</strong> <span class="muted">({{ request.address.replace(/^https?:\/\//, '') }})</span> wants to
        be the backup computer. Check that it shows the same number:
      </p>
      <p class="check" data-testid="backup-computer-check" aria-live="polite">
        {{ request.check.slice(0, 3) }} {{ request.check.slice(3) }}
      </p>
      <p v-if="request.confirmed" class="muted" role="status">
        Waiting for someone to press <strong>They match</strong> on {{ request.name }}…
      </p>
      <p v-else class="row">
        <button class="btn btn-primary" type="button" :disabled="busy" @click="match(true)">They match</button>
        <button class="btn" type="button" :disabled="busy" @click="match(false)">They don’t match</button>
      </p>
    </template>

    <template v-else-if="status.window">
      <p role="status" data-testid="backup-computer-state">
        Waiting for a backup computer ({{ minutesLeft }} left).
      </p>
      <ol class="steps">
        <li>Start AXti.me on the other laptop or Pi, on this Wi-Fi.</li>
        <li>On its setup screen, choose <strong>Be the backup computer</strong>.</li>
        <li>Pick this computer, then check both screens show the same number.</li>
      </ol>
      <p class="row">
        <button class="btn" type="button" :disabled="busy" @click="act(api.closePairingWindow)">Stop waiting</button>
      </p>
    </template>

    <SetupBackupComputer
      v-else-if="replacing"
      replace
      @back="replacing = false"
      @paired="becameBackup"
    />

    <template v-else>
      <p v-if="!props.compact" class="muted">
        A second laptop or Pi on the same Wi-Fi keeps a copy of everything as it happens. If this
        computer stops, move the timer cable and press Take over on the backup computer.
      </p>
      <p v-else class="muted">No backup computer paired.</p>
      <p class="row">
        <button class="btn" type="button" :disabled="busy" data-testid="backup-computer-pair" @click="act(api.openPairingWindow)">
          <MonitorSmartphone :size="16" aria-hidden="true" /> Pair a backup computer
        </button>
        <button
          v-if="props.canReplace && !props.compact"
          class="btn"
          type="button"
          data-testid="backup-computer-replace"
          @click="replacing = true"
        >
          <Laptop :size="16" aria-hidden="true" /> Make this the backup computer…
        </button>
      </p>
    </template>
  </section>
</template>

<style scoped>
.health {
  font-weight: 600;
}
.health-ok {
  color: var(--color-ok);
}
.health-warn {
  color: var(--color-warn);
}
.health-danger {
  color: var(--color-danger);
}
.health-info,
.health-muted {
  color: var(--color-text-muted);
}
.backup {
  max-width: 48rem;
}
.backup h2 {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.compact h2 {
  font-size: var(--font-size-3);
}
.row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.check {
  font-family: var(--font-mono);
  font-size: var(--font-size-6);
  font-weight: 700;
  letter-spacing: 0.1em;
  margin: 0;
}
.steps {
  margin: 0;
  padding-left: var(--space-5);
}
</style>
