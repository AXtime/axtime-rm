<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup>
import { computed, ref, watch } from 'vue';
import { BUTTON_FUNCTIONS, findConsole } from '../../../server/src/domain/captureKit/consoles.js';
import { BUTTON_SCRIPT, RECORD_BUTTON } from '../../../server/src/domain/captureKit/judge.js';
import { CLOCK_WRAP_MS, familyOf, findStep, scriptsFor } from '../../../server/src/domain/captureKit/scripts.js';
import * as api from '../api/timerTest.js';
import { useToastsStore } from '../stores/toasts.js';
import {
  clockText,
  latestResult,
  msToWrap,
  parseDisplayTime,
  scoreboardText,
  seconds,
  verdictText,
} from '../timerTest.js';
import FormField from './FormField.vue';
import SelectField from './SelectField.vue';

// The guided timer test (P5.9): one short step at a time, each with what RM expects the timer
// to report, then a verdict from what it really sent. Console buttons from the catalogue, and
// Record a button for any other key. The steps and their judging live in the server's domain
// (domain/captureKit), so the page and the draft truth agree.

const props = defineProps({
  /** @type {import('vue').PropType<import('../timerTest.js').TimerTestStatus>} */
  status: { type: Object, required: true },
});
const emit = defineEmits(['changed']);
const toasts = useToastsStore();

const session = computed(() => /** @type {import('../timerTest.js').SessionInfo} */ (props.status.session));
const consoleInfo = computed(() => session.value?.console ?? null);
const catalogue = computed(() => findConsole(consoleInfo.value?.id));
const scripts = computed(() =>
  scriptsFor({
    device: /** @type {any} */ (session.value?.device ?? null),
    splits: session.value?.splits ?? 0,
    scoreboard: Boolean(session.value?.scoreboard),
  }),
);
const open = computed(() => props.status.step);
const busy = ref(false);
const note = ref('');
const showNote = ref(false);
/** The step waiting for a display reading, after Done. */
const askDisplay = ref(/** @type {{ script: string, step: string, board: boolean } | null} */ (null));
const displayText = ref('');
const displayError = ref('');
/** @type {import('vue').Ref<import('../timerTest.js').StepResult | null>} */
const lastResult = ref(null);

const button = ref({ label: '', shift: false, does: 'other', carOnCourse: false, display: '' });
const functionOptions = BUTTON_FUNCTIONS.map((f) => ({ value: f.id, label: f.label }));

/** The open step's text and settings. */
const openStep = computed(() => {
  const o = open.value;
  if (!o) return null;
  if (o.script === BUTTON_SCRIPT) {
    const known = catalogue.value?.buttons.find((b) => b.id === o.step);
    const label = known?.label ?? button.value.label;
    return { text: `Press ${label || 'the button'} now, then answer below.`, waitMs: 0, display: false, board: false, beforeWrap: false };
  }
  const step = findStep(o.script, o.step);
  return step
    ? { text: step.text, waitMs: step.waitMs ?? 0, display: Boolean(step.display), board: Boolean(step.send), beforeWrap: Boolean(step.beforeWrap) }
    : null;
});

const elapsed = computed(() => session.value?.elapsedMs ?? 0);
const waitLeft = computed(() => {
  if (!open.value || !openStep.value?.waitMs) return 0;
  return Math.max(0, openStep.value.waitMs - (elapsed.value - open.value.t));
});
const wrapMs = computed(() => {
  const family = familyOf(/** @type {any} */ (session.value?.device ?? null));
  return family === 'chrono' || family === 'tlink' ? CLOCK_WRAP_MS[family] : null;
});
const wrapLeft = computed(() =>
  wrapMs.value ? msToWrap(props.status.clock, elapsed.value, wrapMs.value) : null,
);
/** Start the car in the last 20 seconds before the wrap, so it finishes after it. */
const wrapReady = computed(() => wrapLeft.value !== null && wrapLeft.value <= 20_000);

watch(open, (now, before) => {
  if (now && !before) {
    note.value = '';
    showNote.value = false;
  }
});

/** @param {Record<string, unknown>} marker */
async function send(marker) {
  busy.value = true;
  try {
    const res = await api.mark(marker);
    emit('changed');
    return res;
  } catch (err) {
    toasts.error(err instanceof Error ? err.message : String(err));
    return null;
  } finally {
    busy.value = false;
  }
}

/** @param {string} script @param {string} step @param {Record<string, unknown>} [extra] */
async function begin(script, step, extra = {}) {
  lastResult.value = null;
  askDisplay.value = null;
  await send({ kind: 'step', phase: 'begin', script, step, ...extra });
}

/** @param {'done' | 'skipped' | 'other'} outcome */
async function finish(outcome) {
  const o = open.value;
  if (!o) return;
  const text = note.value.trim();
  if (outcome === 'other' && !text) {
    showNote.value = true;
    return;
  }
  const wantsDisplay = outcome === 'done' && openStep.value?.display;
  const board = Boolean(openStep.value?.board);
  const res = await send({
    kind: 'step',
    phase: 'end',
    script: o.script,
    step: o.step,
    outcome,
    ...(text ? { note: text } : {}),
  });
  if (!res) return;
  lastResult.value = res.result ?? null;
  if (wantsDisplay) {
    askDisplay.value = { script: o.script, step: o.step, board };
    displayText.value = '';
    displayError.value = '';
  }
}

async function sendDisplay() {
  const target = askDisplay.value;
  if (!target) return;
  const ms = parseDisplayTime(displayText.value);
  if (ms === null) {
    displayError.value = 'Type the time as it shows, like 45.223';
    return;
  }
  const res = await send({ kind: 'display', script: target.script, step: target.step, ms });
  if (!res) return;
  lastResult.value = res.result ?? lastResult.value;
  askDisplay.value = null;
}

/** The volunteer's answer that the display showed nothing is recorded too: it tells a missing
 * time apart from a question left unanswered. */
async function sendNoDisplay() {
  const target = askDisplay.value;
  if (!target) return;
  const res = await send({ kind: 'display', script: target.script, step: target.step, ms: null });
  if (!res) return;
  lastResult.value = res.result ?? lastResult.value;
  askDisplay.value = null;
}

async function recordButton() {
  const b = button.value;
  if (!b.label.trim()) {
    toasts.error('Type the label on the key first.');
    return;
  }
  await begin(BUTTON_SCRIPT, RECORD_BUTTON, {
    button: {
      label: b.label.trim(),
      shift: b.shift,
      does: b.does,
      carOnCourse: b.carOnCourse,
      ...(b.display.trim() ? { display: b.display.trim() } : {}),
    },
  });
}

/** @param {{ id: string, label: string, does: string }} known */
async function pressKnown(known) {
  await begin(BUTTON_SCRIPT, known.id, { button: { id: known.id, label: known.label } });
}

/** @param {string} script @param {string} step */
function resultOf(script, step) {
  const r = latestResult(props.status.steps, script, step);
  return r ? verdictText(r) : null;
}

const lastVerdict = computed(() => (lastResult.value ? verdictText(lastResult.value) : null));
const display = computed(() => lastResult.value?.display ?? null);
const recorded = computed(() => props.status.steps.filter((r) => r.script === BUTTON_SCRIPT && r.step === RECORD_BUTTON));
</script>

<template>
  <div class="stack guided" data-testid="guided-test">
    <div v-if="open && openStep" class="card stack step-now" aria-live="polite" data-testid="guided-step">
      <p class="eyebrow">Now</p>
      <p class="instruction">{{ openStep.text }}</p>
      <p v-if="openStep.beforeWrap" class="wrap" data-testid="guided-wrap">
        <template v-if="wrapLeft === null">
          RM hasn't seen the timer's clock yet. Break the start eye once, then press reset start
          (Clear), and RM can count down.
        </template>
        <template v-else-if="wrapReady"><strong>Start the car now.</strong> The clock wraps in {{ clockText(wrapLeft) }}.</template>
        <template v-else>The clock wraps in {{ clockText(wrapLeft) }}. Wait for the word to start.</template>
      </p>
      <p v-if="waitLeft > 0" class="muted">Wait {{ Math.ceil(waitLeft / 1000) }} s more.</p>
      <FormField
        v-if="showNote"
        v-model="note"
        label="What happened?"
        hint="In your own words: what you did, and what the timer or its display did."
      />
      <div class="form-actions">
        <button class="btn btn-primary" type="button" :disabled="busy || waitLeft > 0" data-testid="guided-done" @click="finish('done')">
          Done
        </button>
        <button class="btn" type="button" :disabled="busy" data-testid="guided-skip" @click="finish('skipped')">Skip</button>
        <button class="btn" type="button" :disabled="busy" data-testid="guided-other" @click="finish('other')">
          {{ showNote ? 'Save what happened' : 'Something else happened' }}
        </button>
      </div>
    </div>

    <div v-else-if="askDisplay" class="card stack step-now" data-testid="guided-display">
      <p class="eyebrow">One more thing</p>
      <form class="inline-form" novalidate @submit.prevent="sendDisplay">
        <FormField
          v-model="displayText"
          :label="askDisplay.board ? 'What does the scoreboard show?' : 'What time does the timer’s own display show?'"
          hint="Exactly as it shows, like 45.223"
          :error="displayError"
        />
        <button class="btn btn-primary" type="submit" :disabled="busy">Save</button>
        <button class="btn" type="button" :disabled="busy" data-testid="guided-display-none" @click="sendNoDisplay">
          {{ askDisplay.board ? 'It shows nothing' : 'It shows no time' }}
        </button>
      </form>
    </div>

    <p v-if="lastVerdict && !open" class="result" :class="`tone-${lastVerdict.tone}`" role="status" data-testid="guided-result">
      <strong>{{ lastVerdict.label }}.</strong> {{ lastVerdict.detail }}
      <template v-if="lastResult?.scoreboard">{{ scoreboardText(lastResult.scoreboard) }}</template>
      <template v-if="display && display.diffMs !== null">
        The display showed {{ seconds(display.displayMs) }}:
        {{ display.diffMs === 0 ? 'the same as RM.' : `RM is ${Math.abs(display.diffMs)} ms ${display.diffMs > 0 ? 'longer' : 'shorter'}.` }}
      </template>
    </p>

    <div v-if="!scripts.length" class="card">
      <p class="muted">
        The guided steps need a timer type. Choose one next time, or use Record a button and notes
        below.
      </p>
    </div>
    <div v-for="script in scripts" :key="script.id" class="card stack script" :data-testid="`guided-script-${script.id}`">
      <div class="script-head">
        <h3>{{ script.title }}</h3>
        <span class="muted">about {{ script.minutes }} min<template v-if="script.asked"> · please do this one</template></span>
      </div>
      <p class="muted">{{ script.about }}</p>
      <ol class="steps">
        <li v-for="step in script.steps" :key="step.id">
          <span class="step-text">{{ step.text }}</span>
          <span v-if="resultOf(script.id, step.id)" class="chip" :class="`tone-${resultOf(script.id, step.id)?.tone}`">
            {{ resultOf(script.id, step.id)?.label }}
          </span>
          <button
            class="btn"
            type="button"
            :disabled="busy || Boolean(open)"
            :data-testid="`guided-begin-${script.id}-${step.id}`"
            @click="begin(script.id, step.id)"
          >
            {{ resultOf(script.id, step.id) ? 'Again' : 'Begin' }}
          </button>
        </li>
      </ol>
    </div>

    <div class="card stack script" data-testid="guided-buttons">
      <div class="script-head">
        <h3>Console buttons</h3>
        <span v-if="catalogue" class="muted">{{ catalogue.brand }} {{ catalogue.model }}</span>
      </div>
      <p class="muted">
        A button may send something to the computer, change what the next eye sends, or send
        nothing. Either answer helps.
      </p>
      <p v-if="catalogue?.note" class="muted">{{ catalogue.note }}</p>
      <ol v-if="catalogue?.buttons.length" class="steps">
        <li v-for="known in catalogue.buttons" :key="known.id">
          <span class="step-text"><strong>{{ known.label }}</strong>: {{ known.does }}</span>
          <span v-if="resultOf('buttons', known.id)" class="chip" :class="`tone-${resultOf('buttons', known.id)?.tone}`">
            {{ resultOf('buttons', known.id)?.detail || resultOf('buttons', known.id)?.label }}
          </span>
          <button class="btn" type="button" :disabled="busy || Boolean(open)" @click="pressKnown(known)">
            {{ resultOf('buttons', known.id) ? 'Again' : 'Press it' }}
          </button>
        </li>
      </ol>
      <form class="stack record-button" novalidate data-testid="guided-record-button" @submit.prevent="recordButton">
        <h4>Record a button</h4>
        <FormField v-model="button.label" label="Label on the key" hint="As printed, like “Clear” or “3”." />
        <label class="check"><input v-model="button.shift" type="checkbox" /> Shift (or a second key) was held</label>
        <SelectField v-model="button.does" label="What it does" :options="functionOptions" />
        <label class="check"><input v-model="button.carOnCourse" type="checkbox" /> A car was on course</label>
        <FormField v-model="button.display" label="What the display showed after (optional)" />
        <div class="form-actions">
          <button class="btn" type="submit" :disabled="busy || Boolean(open)">Record this button</button>
        </div>
        <ul v-if="recorded.length" class="recorded">
          <li v-for="(r, i) in recorded" :key="i">
            <strong>{{ r.button?.label }}</strong>: {{ verdictText(r).detail }}
          </li>
        </ul>
      </form>
    </div>
  </div>
</template>

<style scoped>
.step-now {
  max-width: none;
  border-inline-start: var(--space-1) solid var(--color-accent);
}
.eyebrow {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-1);
  font-weight: 700;
  text-transform: uppercase;
}
.instruction {
  margin: 0;
  font-size: var(--font-size-4);
  font-weight: 600;
}
.wrap {
  margin: 0;
}
.inline-form {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  align-items: end;
}
.inline-form > :first-child {
  flex: 1 1 14rem;
}
.result {
  margin: 0;
}
.script {
  max-width: none;
}
.script-head {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-3);
  align-items: baseline;
  justify-content: space-between;
}
.script-head h3,
.record-button h4 {
  margin: 0;
}
.steps,
.recorded {
  margin: 0;
  padding-inline-start: var(--space-4);
  display: grid;
  gap: var(--space-2);
}
.steps li {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-2);
  align-items: center;
}
.step-text {
  flex: 1 1 16rem;
}
.chip {
  padding: 0 var(--space-2);
  border: var(--border-width) solid currentcolor;
  border-radius: var(--radius-pill);
  font-size: var(--font-size-1);
}
.tone-ok {
  color: var(--color-ok);
}
.tone-warn {
  color: var(--color-warn);
}
.tone-muted {
  color: var(--color-text-muted);
}
.check {
  display: flex;
  gap: var(--space-2);
  align-items: center;
}
</style>
