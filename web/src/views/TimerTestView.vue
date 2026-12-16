<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { CONSOLES, findConsole } from '../../../server/src/domain/captureKit/consoles.js';
import { ApiError } from '../api/client.js';
import * as api from '../api/timerTest.js';
import FormField from '../components/FormField.vue';
import GuidedTimerTest from '../components/GuidedTimerTest.vue';
import PageHeader from '../components/PageHeader.vue';
import SelectField from '../components/SelectField.vue';
import TimerTestReview from '../components/TimerTestReview.vue';
import { useAuthStore } from '../stores/auth.js';
import { useToastsStore } from '../stores/toasts.js';
import {
  BAUD_OPTIONS,
  clockText,
  DEVICE_OPTIONS,
  entryLine,
  mergeEntries,
  SPLIT_OPTIONS,
  sizeText,
} from '../timerTest.js';

// The timer test (P5.9, the timer capture kit): pick a serial port, watch what it sends as it
// arrives, and record it to a capture file to send to the AXti.me developers. It works before
// setup (on the computer RM runs on) and from `axtime timer-test`, so a club can try a timer
// without making a club first. Polled: twice a second while recording, every few seconds
// otherwise (one page, one person).

const auth = useAuthStore();
const toasts = useToastsStore();

/** @type {import('vue').Ref<import('../timerTest.js').TimerTestStatus | null>} */
const status = ref(null);
/** @type {import('vue').Ref<import('../timerTest.js').SessionEntry[]>} */
const entries = ref([]);
const loadError = ref('');
const busy = ref(false);
/** @type {import('vue').Ref<Record<string, string>>} */
const fields = ref({});

/** @type {import('vue').Ref<{ path: string, manufacturer?: string }[]>} */
const ports = ref([]);
const portsNote = ref('');
const form = ref({
  mode: 'guided',
  port: '',
  device: 'jacircuits-chrono',
  baud: '9600',
  splits: '0',
  notes: '',
  console: '',
  consoleMode: '',
  firmware: '',
  adapter: '',
  scoreboard: false,
});
const MODE_OPTIONS = [
  { value: 'guided', label: 'Guided test: RM asks for one thing at a time (about 20 minutes)' },
  { value: 'live', label: 'Just watch and record the port' },
];
const consoleOptions = [
  { value: '', label: 'Other, or I’m not sure' },
  ...CONSOLES.map((c) => ({ value: c.id, label: `${c.brand} ${c.model}`.trim() })),
];
const chosenConsole = computed(() => findConsole(form.value.console));
const consoleModeOptions = computed(() => [
  { value: '', label: 'Not sure' },
  ...(chosenConsole.value?.modes ?? []).map((m) => ({ value: m.id, label: m.label })),
]);
// The console's interface mode says how RM reads it; a mode RM can't read yet is recorded raw.
watch(
  () => [form.value.console, form.value.consoleMode],
  () => {
    const mode = chosenConsole.value?.modes.find((m) => m.id === form.value.consoleMode);
    // A console with its mode left at "Not sure" is recorded raw, not read as whatever timer
    // type the form had before.
    if (mode) form.value.device = mode.device ?? '';
    else if (chosenConsole.value) form.value.device = '';
  },
);
const showGuided = ref(false);
const note = ref('');
const showHex = ref(false);

/** @type {import('vue').Ref<import('../api/timerTest.js').Recording[]>} */
const recordings = ref([]);
const canSend = ref(false);
/** The recording being reviewed before it's sent. */
const reviewing = ref('');
const reviewed = computed(() => recordings.value.find((r) => r.name === reviewing.value) ?? null);

const active = computed(() => status.value?.active ?? false);
const session = computed(() => status.value?.session ?? null);
const portChoices = computed(() => [
  { value: '', label: ports.value.length ? 'Choose a port' : 'No ports found' },
  ...ports.value.map((p) => ({
    value: p.path,
    label: p.manufacturer ? `${p.path} (${p.manufacturer})` : p.path,
  })),
]);
const lines = computed(() =>
  entries.value
    .slice()
    .reverse()
    .map((e) => ({ seq: e.seq, t: e.t, kind: e.kind, ...entryLine(e) })),
);

/** @type {ReturnType<typeof setTimeout> | null} */
let timer = null;
let stopped = false;

async function refresh() {
  try {
    const since = entries.value.length ? entries.value[entries.value.length - 1].seq : 0;
    let next = await api.getStatus(since);
    // Another recording (started from another tab, say) counts from 1 again: start the list over
    // with everything it has kept.
    if (since && (next.session?.file !== status.value?.session?.file || next.lastSeq < since)) {
      entries.value = [];
      next = await api.getStatus(0);
    }
    entries.value = mergeEntries(entries.value, next.entries);
    status.value = next;
    loadError.value = '';
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err);
  }
}

function poll() {
  if (stopped) return;
  timer = setTimeout(
    async () => {
      if (document.visibilityState === 'visible') await refresh();
      poll();
    },
    active.value ? 500 : 3000,
  );
}

async function loadPorts() {
  try {
    const result = await api.listPorts();
    ports.value = result.ports;
    portsNote.value = result.error ? `Serial ports can’t be listed: ${result.error}` : '';
    if (!form.value.port && result.ports.length === 1) form.value.port = result.ports[0].path;
  } catch (err) {
    portsNote.value = err instanceof Error ? err.message : String(err);
  }
}

async function loadRecordings() {
  try {
    const list = await api.listRecordings();
    recordings.value = list.items;
    canSend.value = list.canSend;
  } catch {
    recordings.value = [];
  }
}

onMounted(async () => {
  await refresh();
  if (!loadError.value) await Promise.all([loadPorts(), loadRecordings()]);
  poll();
});
onBeforeUnmount(() => {
  stopped = true;
  if (timer) clearTimeout(timer);
});

async function start() {
  fields.value = {};
  busy.value = true;
  try {
    entries.value = [];
    const picked = chosenConsole.value;
    const mode = picked?.modes.find((m) => m.id === form.value.consoleMode);
    /** @type {Record<string, string>} */
    const timerConsole = {};
    if (picked) {
      timerConsole.id = picked.id;
      timerConsole.brand = picked.brand;
      if (picked.model) timerConsole.model = picked.model;
    }
    if (mode) {
      timerConsole.modeId = mode.id;
      timerConsole.mode = mode.label;
    }
    if (form.value.firmware.trim()) timerConsole.firmware = form.value.firmware.trim();
    if (form.value.adapter.trim()) timerConsole.adapter = form.value.adapter.trim();
    status.value = await api.start({
      port: form.value.port,
      device: form.value.device || null,
      baud: Number(form.value.baud),
      splits: form.value.device === 'jacircuits-chrono' ? Number(form.value.splits) : 0,
      notes: form.value.notes,
      mode: /** @type {'live' | 'guided'} */ (form.value.mode),
      scoreboard: form.value.mode === 'guided' && form.value.device !== '' && form.value.scoreboard,
      ...(Object.keys(timerConsole).length ? { console: timerConsole } : {}),
    });
    showGuided.value = form.value.mode === 'guided';
    entries.value = mergeEntries([], status.value.entries);
  } catch (err) {
    if (err instanceof ApiError && err.fields) fields.value = err.fields;
    toasts.error(err instanceof Error ? err.message : String(err));
  } finally {
    busy.value = false;
  }
}

async function stop() {
  busy.value = true;
  try {
    status.value = await api.stop();
    await loadRecordings();
    if (status.value.session) {
      toasts.success(`Saved ${status.value.session.file}`);
      // Straight on to what was recorded, and sending it.
      reviewing.value = status.value.session.file;
    }
  } catch (err) {
    toasts.error(err instanceof Error ? err.message : String(err));
  } finally {
    busy.value = false;
  }
}

async function addNote() {
  const text = note.value.trim();
  if (!text) return;
  try {
    await api.mark({ kind: 'note', text });
    note.value = '';
    await refresh();
  } catch (err) {
    toasts.error(err instanceof Error ? err.message : String(err));
  }
}
</script>

<template>
  <section class="stack tt-page">
    <PageHeader
      title="Timer test"
      description="Watch what a timer sends, as it arrives, and record it to send to the AXti.me developers. Nothing about your club is needed or sent."
    />
    <p v-if="auth.needsSetup" class="muted" data-testid="timer-test-before-setup">
      AXti.me RM isn't set up on this computer yet, and doesn't need to be for this. Only this
      computer can open this page until it is.
    </p>
    <p v-if="loadError" class="alert" role="alert">{{ loadError }}</p>
    <p v-if="!active && session?.error" class="alert" role="alert">{{ session.error }}</p>

    <div v-if="status" class="tt-grid">
      <div class="tt-main stack">
        <form v-if="!active" class="form card" novalidate data-testid="timer-test-form" @submit.prevent="start">
          <h2>Test a timer</h2>
          <SelectField v-model="form.mode" label="What to do" :options="MODE_OPTIONS" :error="fields.mode" />
          <div class="port-row">
            <SelectField v-model="form.port" label="Serial port" :options="portChoices" :error="fields.port" />
            <button class="btn" type="button" @click="loadPorts">Refresh ports</button>
          </div>
          <p v-if="portsNote" class="muted">{{ portsNote }}</p>
          <SelectField
            v-model="form.console"
            label="Timer console"
            :options="consoleOptions"
            hint="The box the eyes plug into. RM asks about its buttons."
          />
          <SelectField
            v-if="chosenConsole"
            v-model="form.consoleMode"
            label="Interface mode it's set to"
            :options="consoleModeOptions"
            hint="In the console's setup menu. It decides what the console sends."
          />
          <SelectField
            v-model="form.device"
            label="Timer"
            :options="DEVICE_OPTIONS"
            :error="fields.device"
            hint="How to read what it sends. Every byte is recorded either way."
          />
          <SelectField v-model="form.baud" label="Speed (baud)" :options="BAUD_OPTIONS" :error="fields.baud" />
          <SelectField
            v-if="form.device === 'jacircuits-chrono'"
            v-model="form.splits"
            label="Splits"
            :options="SPLIT_OPTIONS"
            :error="fields.splits"
          />
          <label v-if="form.mode === 'guided' && form.device" class="check">
            <input v-model="form.scoreboard" type="checkbox" data-testid="timer-test-scoreboard" />
            A Race America RA6X80 scoreboard is wired to this timer (adds steps that send it times)
          </label>
          <div class="two-up">
            <FormField v-model="form.firmware" label="Firmware version (optional)" :error="fields['console.firmware']" />
            <FormField
              v-model="form.adapter"
              label="USB adapter (optional)"
              hint="Make and model of the serial-to-USB cable, if you use one."
              :error="fields['console.adapter']"
            />
          </div>
          <FormField
            v-model="form.notes"
            label="Notes (optional)"
            hint="The timer's make and model, its settings, the cable or adapter. No names, please: the recording may be used, anonymized, as test data."
            :error="fields.notes"
          />
          <p class="muted">If timing is using this port, it pauses while you record and picks up again after.</p>
          <div class="form-actions">
            <button class="btn btn-primary" type="submit" :disabled="busy || !form.port">Start recording</button>
          </div>
        </form>

        <div v-else-if="session" class="card stack tt-session" aria-live="polite">
          <div class="session-top">
            <span class="rec-pill" :class="{ lost: !session.connected }" data-testid="timer-test-state">
              {{ session.connected ? 'Recording' : 'Port closed, retrying' }}
            </span>
            <span class="mono">{{ session.port }}</span>
            <span class="muted">{{ clockText(session.elapsedMs) }}</span>
            <span class="muted">{{ sizeText(session.counts.bytes) }}</span>
            <button class="btn btn-danger" type="button" :disabled="busy" data-testid="timer-test-stop" @click="stop">
              Stop and save
            </button>
          </div>
          <p class="muted small">Saving to <span class="mono">{{ session.file }}</span><template v-if="session.pausedTiming">. Timing is paused until you stop.</template></p>
          <div v-if="session.device" class="form-actions">
            <button class="btn" type="button" data-testid="timer-test-guided-toggle" @click="showGuided = !showGuided">
              {{ showGuided ? 'Hide the guided steps' : 'Show the guided steps' }}
            </button>
          </div>
          <form class="note-row" novalidate @submit.prevent="addNote">
            <FormField v-model="note" label="Add a note at this moment" hint="What you just did: “broke the start eye”, “pressed Reset on the console”." />
            <button class="btn" type="submit" :disabled="!note.trim()">Add note</button>
          </form>
        </div>

        <TimerTestReview
          v-if="!active && reviewed"
          :recording="reviewed"
          :can-send="canSend"
          @sent="loadRecordings"
          @close="reviewing = ''"
        />

        <GuidedTimerTest v-if="active && session && (showGuided || !session.device)" :status="status" @changed="refresh" />

        <div class="card stack tt-live">
          <div class="live-head">
            <h2>What arrived</h2>
            <label class="check">
              <input v-model="showHex" type="checkbox" />
              Show bytes in hex
            </label>
          </div>
          <p v-if="!lines.length" class="muted">
            {{ active ? 'Nothing yet. Break a beam or press a button on the timer.' : 'Start recording to see what the port sends, newest first.' }}
          </p>
          <ol v-else class="live" aria-label="What arrived, newest first" data-testid="timer-test-live">
            <li v-for="line in lines" :key="line.seq" :class="`tone-${line.tone}`">
              <time class="t">{{ clockText(line.t) }}</time>
              <span class="what">{{ line.text }}</span>
              <span v-if="line.detail && (line.kind !== 'read' || showHex)" class="detail">{{ line.detail }}</span>
            </li>
          </ol>
        </div>
      </div>

      <div class="card stack tt-recordings">
        <h2>Recordings</h2>
        <p class="muted">Review one to download it as a zip or send it to the AXti.me developers. They stay here until you delete them.</p>
        <p v-if="!recordings.length" class="muted">None yet.</p>
        <ul v-else class="recs">
          <li v-for="r in recordings" :key="r.name">
            <a :href="api.recordingUrl(r.name)" download class="mono">{{ r.name }}</a>
            <span class="muted">{{ sizeText(r.size) }}</span>
            <span class="side">
              <button class="btn-link" type="button" :disabled="active" :data-testid="`timer-test-review-${r.name}`" @click="reviewing = r.name">
                {{ r.sent ? 'Sent' : 'Review and send' }}
              </button>
              <a v-if="r.truth" :href="api.recordingUrl(r.truth)" download>draft truth</a>
              <a v-if="r.report" :href="api.recordingUrl(r.report)" download>report</a>
            </span>
          </li>
        </ul>
      </div>
    </div>
  </section>
</template>

<style scoped>
.check {
  display: flex;
  gap: var(--space-2);
  align-items: start;
}
.tt-grid {
  display: grid;
  gap: var(--space-4);
  align-items: start;
}
@media (min-width: 64rem) {
  .tt-grid {
    grid-template-columns: minmax(0, 3fr) minmax(18rem, 1fr);
    max-width: 90rem;
  }
}
.tt-main > .card {
  max-width: none;
}
.port-row,
.note-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  align-items: end;
}
.port-row > :first-child,
.note-row > :first-child {
  flex: 1 1 14rem;
  min-width: 0;
}
.session-top {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-3);
  align-items: center;
}
.session-top .btn {
  margin-inline-start: auto;
}
.rec-pill {
  display: inline-block;
  padding: var(--space-1) var(--space-3);
  border: var(--border-width) solid currentcolor;
  border-radius: var(--radius-pill);
  color: var(--color-danger);
  font-weight: 700;
}
.rec-pill.lost {
  color: var(--color-warn);
}
.mono {
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
}
.small {
  font-size: var(--font-size-1);
}
.live-head {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-4);
  align-items: center;
  justify-content: space-between;
}
.live {
  list-style: none;
  margin: 0;
  padding: 0;
  font-family: var(--font-mono);
  font-size: var(--font-size-1);
  max-height: 32rem;
  overflow-y: auto;
}
.live li {
  display: flex;
  flex-wrap: wrap;
  gap: 0 var(--space-3);
  padding-block: var(--space-1);
  border-bottom: var(--border-width) solid var(--color-border-subtle);
}
.t {
  color: var(--color-text-muted);
  flex: none;
}
.what {
  overflow-wrap: anywhere;
}
.detail {
  color: var(--color-text-muted);
  overflow-wrap: anywhere;
}
.tone-raw .what {
  color: var(--color-text-muted);
}
.tone-ok .what {
  font-weight: 600;
}
.tone-warn .what {
  color: var(--color-warn);
  font-weight: 600;
}
.tone-note .what {
  color: var(--color-accent);
  font-style: italic;
}
.tone-port .what {
  color: var(--color-danger);
}
.recs {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: var(--space-2);
}
.recs .side {
  display: flex;
  gap: var(--space-3);
  flex-basis: 100%;
  font-size: var(--font-size-1);
}
.two-up {
  display: grid;
  gap: var(--space-3);
  grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
}
.recs li {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-3);
  justify-content: space-between;
}
</style>
