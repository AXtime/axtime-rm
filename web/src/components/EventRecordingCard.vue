<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { download as apiDownload } from '../api/client.js';
import * as api from '../api/recordings.js';
import { mailtoUrl, openMail } from '../sendByEmail.js';
import { useToastsStore } from '../stores/toasts.js';
import AppDialog from './AppDialog.vue';
import FormField from './FormField.vue';

// Event-day recording (phase-17 P17.6) on the event page: whether today is being recorded, a
// note to find a moment later, and the event's recordings to download (full, or anonymized) or
// send to the AXti.me developers (the anonymized copy only, with the box ticked). Only for the
// club's admins (events.manage): anyone else gets 403 and the card stays hidden.

const props = defineProps({
  eventId: { type: Number, required: true },
  clubName: { type: String, default: '' },
});
const toasts = useToastsStore();

/** @type {import('vue').Ref<import('../api/recordings.js').EventRecordings | null>} */
const data = ref(null);
const note = ref('');
const noteBusy = ref(false);
const error = ref('');
/** The recording being sent, while the Send dialog is open. */
const sending = ref(/** @type {string | null} */ (null));
const sendOpen = computed({
  get: () => sending.value !== null,
  set: (open) => {
    if (!open) sending.value = null;
  },
});
const consent = ref(false);
const club = ref('');
const sendNote = ref('');
const sendBusy = ref(false);
const sendError = ref('');
const downloading = ref('');
/** The recording whose anonymized copy was saved for Download and email. */
const emailed = ref('');

let loads = 0;
/** @param {boolean} [refresh] A refresh keeps what it shows when the server doesn't answer. */
async function load(refresh = false) {
  const mine = ++loads;
  const eventId = props.eventId;
  try {
    const answer = await api.listRecordings(eventId);
    if (mine === loads) data.value = answer;
  } catch {
    if (mine === loads && !refresh) data.value = null;
  }
}
// A page left open shows a recording that starts, grows or is packed without a reload.
const REFRESH_MS = 15_000;
const timer = setInterval(() => {
  if (document.visibilityState !== 'hidden') load(true);
}, REFRESH_MS);
onBeforeUnmount(() => clearInterval(timer));

watch(
  () => props.eventId,
  () => {
    data.value = null;
    error.value = '';
    load();
  },
  { immediate: true },
);

/** Every recording of the event, today's first. */
const rows = computed(() => {
  if (!data.value) return [];
  const now = data.value.recording;
  /** @type {{ name: string, label: string, bytes: number | null, sent: { id: string, sentAt: string } | null, live: boolean, email: import('../api/timerTest.js').EmailDraft | null }[]} */
  const out = [];
  if (now) out.push({ name: now.name, label: `Today, ${now.inputs} so far`, bytes: null, sent: null, live: true, email: null });
  for (const f of data.value.files) {
    out.push({
      name: f.name,
      label: dayLabel(f),
      bytes: f.bytes,
      sent: f.sent,
      live: false,
      email: f.email ?? null,
    });
  }
  return out;
});

/** @param {import('../api/recordings.js').RecordingFile} f */
function dayLabel(f) {
  const part = /-(\d+)\.axtrec$/.exec(f.name.replace(/^event-\d+-\d{4}-\d{2}-\d{2}/, ''));
  return part ? `${f.date}, part ${part[1]}` : f.date;
}

/** @param {number | null} bytes */
function size(bytes) {
  if (bytes === null) return '';
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const off = computed(() => {
  if (!data.value) return '';
  if (!data.value.eventRecords) return 'Recording is off for this event (Event setup).';
  if (!data.value.clubRecords) return 'Recording is off for this club (Club settings).';
  return '';
});

async function addNote() {
  const text = note.value.trim();
  if (!text) return;
  noteBusy.value = true;
  error.value = '';
  try {
    await api.addNote(props.eventId, text);
    note.value = '';
    toasts.success('Note added to the recording');
    await load();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    noteBusy.value = false;
  }
}

/**
 * Downloads through fetch, so a refusal (the leak check) shows here instead of as a file.
 * @param {string} url
 * @param {string} fileName
 */
async function download(url, fileName) {
  downloading.value = url;
  error.value = '';
  try {
    // The client's download names the app in the request, as every request does.
    const { blob } = await apiDownload(url.replace(/^\/api\/v1/, ''), fileName);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    downloading.value = '';
  }
}

/**
 * Saves the anonymized copy, then opens the mail to send it with (not connected to live).
 * @param {{ name: string, email?: import('../api/timerTest.js').EmailDraft | null }} row
 */
async function downloadAndEmail(row) {
  await download(
    api.anonymizedUrl(props.eventId, row.name),
    row.name.replace(/\.axtrec$/, '-anonymized.axtrec'),
  );
  if (error.value) return;
  emailed.value = row.name;
  // Making the copy can take a while, after which a browser may not open the mail by itself:
  // the row then shows a link to it as well.
  openMail(row.email);
}

/** @param {string} name */
function openSend(name) {
  sending.value = name;
  consent.value = false;
  club.value = props.clubName;
  sendNote.value = '';
  sendError.value = '';
}

async function send() {
  const name = sending.value;
  if (!name || !consent.value) return;
  sendBusy.value = true;
  sendError.value = '';
  try {
    const receipt = await api.sendRecording(props.eventId, name, {
      consent: true,
      ...(club.value.trim() ? { club: club.value.trim() } : {}),
      ...(sendNote.value.trim() ? { note: sendNote.value.trim() } : {}),
    });
    toasts.success(`Sent. Your receipt is ${receipt.id}.`);
    sending.value = null;
    await load();
  } catch (err) {
    sendError.value = err instanceof Error ? err.message : String(err);
  } finally {
    sendBusy.value = false;
  }
}
</script>

<template>
  <section v-if="data" class="card stack recording" data-testid="event-recording">
    <h2>Event-day recording</h2>
    <p v-if="off" class="muted" data-testid="event-recording-off">{{ off }}</p>
    <template v-else-if="data.recording">
      <p data-testid="event-recording-now">
        Recording since {{ new Date(data.recording.startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) }}.
        If something goes wrong, add a note so it’s easy to find later.
      </p>
      <form class="note" novalidate @submit.prevent="addNote">
        <FormField v-model="note" label="Note" hint="For example, “timer missed car 42”." data-testid="event-recording-note" />
        <button class="btn" type="submit" :disabled="noteBusy || !note.trim()" data-testid="event-recording-add-note">Add note</button>
      </form>
    </template>
    <p v-else class="muted">Today’s recording starts with the first change of the day.</p>

    <ul v-if="rows.length > 0" class="files">
      <li v-for="row in rows" :key="row.name" :data-testid="`event-recording-${row.name}`">
        <div class="file-head">
          <strong>{{ row.label }}</strong>
          <span class="muted">{{ size(row.bytes) }}</span>
        </div>
        <div class="file-actions">
          <button class="btn" type="button" :disabled="downloading !== ''" @click="download(api.downloadUrl(eventId, row.name), row.name)">Download</button>
          <button class="btn" type="button" :disabled="downloading !== ''" data-testid="event-recording-anonymized" @click="download(api.anonymizedUrl(eventId, row.name), row.name.replace(/\.axtrec$/, '-anonymized.axtrec'))">Download anonymized</button>
          <button v-if="data.canSend && !row.live" class="btn" type="button" @click="openSend(row.name)">Send to AXti.me</button>
          <button v-else-if="!row.live && row.email" class="btn" type="button" :disabled="downloading !== ''" data-testid="event-recording-email" @click="downloadAndEmail(row)">Download and email</button>
        </div>
        <p v-if="emailed === row.name && row.email" class="small" data-testid="event-recording-email-open">
          Saved. <a :href="mailtoUrl(row.email)">Open the email to {{ row.email.to }}</a> and attach the file.
        </p>
        <p v-if="row.sent" class="muted small">
          Sent {{ new Date(row.sent.sentAt).toLocaleString() }}, receipt <span class="mono">{{ row.sent.id }}</span>
        </p>
      </li>
    </ul>
    <p class="muted small">
      The full recording holds the club’s people, so keep it within the club. The anonymized copy
      gives everyone a made-up name and leaves out contact details: that one is safe to send.
    </p>
    <p v-if="!data.canSend && rows.some((r) => !r.live)" class="muted small" data-testid="event-recording-email-why">
      {{ data.cannotSend === 'off' ? 'Sending to live.axti.me is turned off on this computer.' : 'Only an RM connected to your club on live.axti.me can send it there (Club settings, live.axti.me).' }}
      Download and email saves the anonymized copy and opens an email to the AXti.me developers;
      attach the file to it.
    </p>
    <p v-if="error" class="alert" role="alert">{{ error }}</p>

    <AppDialog v-model:open="sendOpen" title="Send to AXti.me">
      <form class="stack" novalidate @submit.prevent="send">
        <p>The anonymized copy goes to live.axti.me with your club’s key, where only the AXti.me developers can see it.</p>
        <label class="check check-top">
          <input v-model="consent" type="checkbox" data-testid="event-recording-consent" />
          {{ data.consentText }}
        </label>
        <FormField v-model="club" label="Club (optional)" hint="So we can thank you, or ask about it." />
        <FormField v-model="sendNote" label="What happened (optional)" hint="For example, a time that looked wrong." />
        <p v-if="sendError" class="alert" role="alert">{{ sendError }}</p>
        <div class="form-actions">
          <button class="btn btn-primary" type="submit" :disabled="!consent || sendBusy" data-testid="event-recording-send">Send</button>
          <button class="btn" type="button" @click="sending = null">Cancel</button>
        </div>
      </form>
    </AppDialog>
  </section>
</template>

<style scoped>
.recording h2 {
  margin: 0;
}
.note {
  display: grid;
  gap: var(--space-2);
}
.note .btn {
  justify-self: start;
}
.files {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: var(--space-3);
}
.file-head {
  display: flex;
  justify-content: space-between;
  gap: var(--space-2);
}
.file-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-1);
}
.small {
  font-size: var(--font-size-1);
}
.mono {
  font-family: var(--font-mono);
}
</style>
