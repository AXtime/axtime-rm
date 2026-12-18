<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup>
import { computed, ref, watch } from 'vue';
import * as api from '../api/timerTest.js';
import { useToastsStore } from '../stores/toasts.js';
import { CONSENT_TEXT, reportLines, sizeText, verdictText } from '../timerTest.js';
import FormField from './FormField.vue';
import SendByEmail from './SendByEmail.vue';

// Review a timer test recording before it goes anywhere (P5.9, part 3): what RM made of it,
// then a zip to download, or Send to AXti.me, which uploads it to live.axti.me from an RM
// connected to the club there; any other RM offers Download and email (Chris, 2026-12-18).
// Uploads stay private there; nothing goes to GitHub (Chris, 2026-12-16). Shown in a dialog by
// TimerTestView: below the form it was off screen, so Review and send seemed to do nothing.

const props = defineProps({
  /** @type {import('vue').PropType<import('../api/timerTest.js').Recording>} */
  recording: { type: Object, required: true },
  canSend: { type: Boolean, default: false },
  /** @type {import('vue').PropType<import('../api/timerTest.js').CannotSend>} */
  cannotSend: { type: String, default: null },
});
const emit = defineEmits(['sent', 'close', 'sending']);
const toasts = useToastsStore();

/** @type {import('vue').Ref<any>} */
const report = ref(null);
/** @type {import('vue').Ref<any>} */
const truth = ref(null);
const consent = ref(false);
const club = ref('');
const note = ref('');
const sending = ref(false);
// The dialog stays open while a send is under way, so its answer (and the receipt) isn't lost.
watch(sending, (value) => emit('sending', value));
const error = ref('');

/** @param {string | null} name */
async function loadJson(name) {
  if (!name) return null;
  try {
    const res = await fetch(api.recordingUrl(name), { credentials: 'same-origin' });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

watch(
  () => props.recording.name,
  async () => {
    consent.value = false;
    error.value = '';
    [report.value, truth.value] = await Promise.all([
      loadJson(props.recording.report),
      loadJson(props.recording.truth),
    ]);
  },
  { immediate: true },
);

const lines = computed(() => (report.value ? reportLines(report.value) : []));
/** @type {import('vue').ComputedRef<import('../timerTest.js').StepResult[]>} */
const steps = computed(() => truth.value?.steps ?? []);

async function send() {
  if (!consent.value) return;
  sending.value = true;
  error.value = '';
  try {
    const receipt = await api.send(props.recording.name, {
      consent: true,
      ...(club.value.trim() ? { club: club.value.trim() } : {}),
      ...(note.value.trim() ? { note: note.value.trim() } : {}),
    });
    toasts.success(`Sent. Your receipt is ${receipt.id}.`);
    emit('sent');
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <div class="stack review" data-testid="timer-test-review">
    <p class="muted small">
      <span class="mono">{{ recording.name }}</span> · {{ sizeText(recording.size) }}
    </p>

    <section class="stack tight">
      <h3>What RM made of it</h3>
      <ul v-if="lines.length" class="facts" data-testid="timer-test-review-report">
        <li v-for="line in lines" :key="line.label" :class="`tone-${line.tone}`">
          <strong>{{ line.label }}:</strong> {{ line.text }}
        </li>
      </ul>
      <p v-else class="muted">No report for this recording: it has only what the timer sent.</p>

      <details v-if="steps.length">
        <summary>{{ steps.length }} steps</summary>
        <ol class="steps">
          <li v-for="(s, i) in steps" :key="i">
            <span class="mono">{{ s.script }} / {{ s.button?.label ?? s.step }}</span>
            <span :class="`tone-${verdictText(s).tone}`">{{ verdictText(s).label }}</span>
            <span class="muted">{{ verdictText(s).detail }}</span>
            <span v-if="s.note" class="muted">“{{ s.note }}”</span>
          </li>
        </ol>
      </details>
    </section>

    <section class="stack tight send">
      <h3>Send it</h3>
      <p v-if="recording.sent" class="tone-ok" data-testid="timer-test-sent">
        Sent {{ new Date(recording.sent.sentAt).toLocaleString() }}. Receipt
        <strong class="mono">{{ recording.sent.id }}</strong>: quote it if you write to us about this
        recording.
      </p>
      <form v-else-if="canSend" class="stack" novalidate @submit.prevent="send">
        <label class="check">
          <input v-model="consent" type="checkbox" data-testid="timer-test-consent" />
          {{ CONSENT_TEXT }}
        </label>
        <div class="two-up">
          <FormField v-model="club" label="Club (optional)" hint="So we can thank you, or ask about it." />
          <FormField v-model="note" label="Anything else we should know (optional)" hint="A time that looked wrong, a button that did nothing." />
        </div>
        <p class="muted small">
          It goes to live.axti.me with your club’s key, where only the AXti.me developers can
          see it.
        </p>
        <p v-if="error" class="alert" role="alert">{{ error }}</p>
        <div class="form-actions">
          <button class="btn btn-primary" type="submit" :disabled="!consent || sending" data-testid="timer-test-send">
            {{ sending ? 'Sending…' : 'Send to AXti.me' }}
          </button>
          <a class="btn" :href="api.zipUrl(recording.name)" download data-testid="timer-test-zip">Download the zip</a>
          <button class="btn" type="button" :disabled="sending" @click="emit('close')">Close</button>
        </div>
      </form>
      <SendByEmail v-else :email="recording.email" :reason="cannotSend ?? 'off'" :href="api.zipUrl(recording.name)">
        <button class="btn" type="button" @click="emit('close')">Close</button>
      </SendByEmail>
      <div v-if="recording.sent" class="form-actions">
        <a class="btn" :href="api.zipUrl(recording.name)" download data-testid="timer-test-zip">Download the zip</a>
        <button class="btn" type="button" @click="emit('close')">Close</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.review h3 {
  margin: 0;
  font-size: var(--font-size-2);
}
.tight {
  gap: var(--space-2);
}
.send {
  padding-top: var(--space-3);
  border-top: var(--border-width) solid var(--color-border-subtle);
}
.two-up {
  display: grid;
  gap: var(--space-3);
  grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
}
.mono {
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
}
.facts,
.steps {
  margin: 0;
  padding-inline-start: var(--space-4);
  display: grid;
  gap: var(--space-1);
}
.steps li {
  display: flex;
  flex-wrap: wrap;
  gap: 0 var(--space-2);
}
.check {
  display: flex;
  gap: var(--space-2);
  align-items: start;
  font-weight: 400;
}
.small {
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
</style>
