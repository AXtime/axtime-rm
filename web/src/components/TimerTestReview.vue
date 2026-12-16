<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup>
import { computed, ref, watch } from 'vue';
import * as api from '../api/timerTest.js';
import { useToastsStore } from '../stores/toasts.js';
import { CONSENT_TEXT, reportLines, verdictText } from '../timerTest.js';
import FormField from './FormField.vue';

// Review a timer test recording before it goes anywhere (P5.9, part 3): what RM made of it,
// then a zip to download, or Send to AXti.me, which uploads it to live.axti.me with no account.
// Uploads stay private there; nothing goes to GitHub (Chris, 2026-12-16).

const props = defineProps({
  /** @type {import('vue').PropType<import('../api/timerTest.js').Recording>} */
  recording: { type: Object, required: true },
  canSend: { type: Boolean, default: false },
});
const emit = defineEmits(['sent', 'close']);
const toasts = useToastsStore();

/** @type {import('vue').Ref<any>} */
const report = ref(null);
/** @type {import('vue').Ref<any>} */
const truth = ref(null);
const consent = ref(false);
const club = ref('');
const note = ref('');
const sending = ref(false);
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
  <div class="card stack review" data-testid="timer-test-review">
    <div class="head">
      <h2>Review and send</h2>
      <button class="btn" type="button" @click="emit('close')">Close</button>
    </div>
    <p class="mono">{{ recording.name }}</p>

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

    <div class="send stack">
      <a class="btn" :href="api.zipUrl(recording.name)" download data-testid="timer-test-zip">Download the zip</a>
      <template v-if="recording.sent">
        <p class="tone-ok" data-testid="timer-test-sent">
          Sent {{ new Date(recording.sent.sentAt).toLocaleString() }}. Receipt
          <strong class="mono">{{ recording.sent.id }}</strong>: quote it if you write to us about this
          recording.
        </p>
      </template>
      <form v-else-if="canSend" class="stack" novalidate @submit.prevent="send">
        <label class="check">
          <input v-model="consent" type="checkbox" data-testid="timer-test-consent" />
          {{ CONSENT_TEXT }}
        </label>
        <FormField v-model="club" label="Club (optional)" hint="So we can thank you, or ask about it." />
        <FormField v-model="note" label="Anything else we should know (optional)" />
        <p class="muted small">
          It goes to live.axti.me, where only the AXti.me developers can see it. No account is
          needed.
        </p>
        <p v-if="error" class="alert" role="alert">{{ error }}</p>
        <div class="form-actions">
          <button class="btn btn-primary" type="submit" :disabled="!consent || sending" data-testid="timer-test-send">
            Send to AXti.me
          </button>
        </div>
      </form>
      <p v-else class="muted">
        Sending to live.axti.me is turned off on this computer. Download the zip and email it to
        the AXti.me developers instead.
      </p>
    </div>
  </div>
</template>

<style scoped>
.review {
  max-width: none;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.head h2 {
  margin: 0;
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
.send > .btn {
  justify-self: start;
}
.check {
  display: flex;
  gap: var(--space-2);
  align-items: start;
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
