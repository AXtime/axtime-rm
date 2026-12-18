<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup>
import { computed, ref, watch } from 'vue';
import * as api from '../api/timerTest.js';
import { useToastsStore } from '../stores/toasts.js';
import { EVENT_CONSENT_TEXT } from '../timerTest.js';
import FormField from './FormField.vue';
import SendByEmail from './SendByEmail.vue';

// Event-day mode of the timer capture kit (P5.9, part 3b): after an event, the club sends the
// raw timer recordings from that day with the runs RM accepted (numbers and times, no names), so
// the developers can check RM against a real day. A zip to download, or Send to AXti.me, which
// keeps it private on live.axti.me (Chris, 2026-12-16), from an RM connected to the club there;
// any other RM offers Download and email (Chris, 2026-12-18). Shown only to people with events.manage
// for the event's club (club and event admins): anyone else gets 403 and the card stays hidden.

const props = defineProps({
  eventId: { type: Number, required: true },
  clubName: { type: String, default: '' },
});
const toasts = useToastsStore();

/** @type {import('vue').Ref<import('../api/timerTest.js').EventRecording | null>} */
const day = ref(null);
const open = ref(false);
const consent = ref(false);
const club = ref('');
const note = ref('');
const sending = ref(false);
const error = ref('');

// Each load counts, so a slow answer for an event the page has left never shows under another.
let loads = 0;

async function load() {
  const mine = ++loads;
  const eventId = props.eventId;
  try {
    const answer = await api.getEventRecording(eventId);
    if (mine === loads) day.value = answer;
  } catch {
    // No events.manage here (or the server is away): the card stays hidden.
    if (mine === loads) day.value = null;
  }
}

watch(
  () => props.eventId,
  () => {
    // Another event: nothing of the last one stays on screen while its own answer comes.
    day.value = null;
    error.value = '';
    consent.value = false;
    club.value = props.clubName;
    load();
  },
  { immediate: true },
);

// The club's name arrives with the clubs list, sometimes after the page.
watch(
  () => props.clubName,
  (name) => {
    if (!club.value) club.value = name;
  },
);

const size = computed(() => {
  const bytes = (day.value?.recordings ?? []).reduce((sum, r) => sum + r.size, 0);
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
});

async function send() {
  if (!consent.value) return;
  sending.value = true;
  error.value = '';
  try {
    const receipt = await api.sendEvent(props.eventId, {
      consent: true,
      ...(club.value.trim() ? { club: club.value.trim() } : {}),
      ...(note.value.trim() ? { note: note.value.trim() } : {}),
    });
    toasts.success(`Sent. Your receipt is ${receipt.id}.`);
    consent.value = false;
    await load();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <section v-if="day" class="card stack" data-testid="event-timer-recording">
    <div class="head">
      <h2>Send this event’s timer recording to AXti.me</h2>
      <button v-if="!open" class="btn" type="button" @click="open = true">Show</button>
    </div>
    <template v-if="open">
      <p v-if="day.recordings.length === 0" class="muted" data-testid="event-timer-recording-none">
        There’s no timer recording from this event. RM keeps one when “Keep raw recordings” is on
        in the timer settings and the timer is plugged in, and keeps only the newest few.
      </p>
      <template v-else>
        <p>
          {{ day.recordings.length }} {{ day.recordings.length === 1 ? 'recording' : 'recordings' }}
          ({{ size }}) of what the timer sent, with {{ day.runs }} runs and {{ day.timerEvents }}
          timer times. The AXti.me developers replay them to check RM against a real day.
        </p>
        <a v-if="day.canSend && !day.tooBig" class="btn send-zip" :href="api.eventZipUrl(eventId)" download data-testid="event-timer-zip">Download the zip</a>
        <p v-if="day.sent" class="tone-ok" data-testid="event-timer-sent">
          Sent {{ new Date(day.sent.sentAt).toLocaleString() }}. Receipt
          <strong class="mono">{{ day.sent.id }}</strong>: quote it if you write to us about this
          event.
        </p>
        <template v-if="day.canSend && day.tooBig">
          <p class="muted" data-testid="event-timer-too-big">
            This recording is too big to send to live.axti.me (over 5 MB).
          </p>
          <SendByEmail :email="day.email" reason="too-big" :href="api.eventZipUrl(eventId)" />
        </template>
        <form v-else-if="day.canSend" class="stack" novalidate @submit.prevent="send">
          <label class="check">
            <input v-model="consent" type="checkbox" data-testid="event-timer-consent" />
            {{ EVENT_CONSENT_TEXT }}
          </label>
          <FormField v-model="club" label="Club (optional)" hint="So we can thank you, or ask about it." />
          <FormField v-model="note" label="Anything else we should know (optional)" hint="For example, a time that looked wrong." />
          <p class="muted small">
            It goes to live.axti.me with your club’s key, where only the AXti.me developers can
            see it.
          </p>
          <div class="form-actions">
            <button class="btn btn-primary" type="submit" :disabled="!consent || sending" data-testid="event-timer-send">
              {{ day.sent ? 'Send again' : 'Send to AXti.me' }}
            </button>
          </div>
        </form>
        <SendByEmail v-else :email="day.email" :reason="day.cannotSend ?? 'off'" :href="api.eventZipUrl(eventId)" />
      </template>
      <p v-if="error" class="alert" role="alert">{{ error }}</p>
    </template>
  </section>
</template>

<style scoped>
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.head h2 {
  margin: 0;
}
.send-zip {
  justify-self: start;
}
.mono {
  font-family: var(--font-mono);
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
</style>
