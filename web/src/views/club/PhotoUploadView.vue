<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  Send event photos (phase-13 P13.4). Public: anyone at the event, when the club allows it, or
  with the event's Photo PIN (the sign's QR code carries it after `#`). The phone makes the
  copies (photoCanvas.js) and sends them one photo at a time; "Your photos" shows each one's
  state. Volunteers signed in with a role keep their sign-in.
-->
<script setup>
import { Camera, ImagePlus, RotateCw, X } from '@lucide/vue';
import { computed, reactive, ref, watch } from 'vue';
import { ApiError } from '../../api/client.js';
import * as participantsApi from '../../api/participants.js';
import * as photosApi from '../../api/photos.js';
import AuthCard from '../../components/AuthCard.vue';
import EmptyState from '../../components/EmptyState.vue';
import FormField from '../../components/FormField.vue';
import PageHeader from '../../components/PageHeader.vue';
import { useEventPage } from '../../composables/useEventPage.js';
import { makeCopies } from '../../photoCanvas.js';
import {
  carsMatching,
  readUploadPin,
  sendEventPhoto,
  UPLOAD_STATUS_TEXT,
} from '../../photoUploads.js';
import { useAuthStore } from '../../stores/auth.js';

/** The credit is kept on this phone for the next visit. */
const CREDIT_KEY = 'axtime.photoCredit';

const auth = useAuthStore();
const { club, event, loading, error } = useEventPage();

/** @type {import('vue').Ref<import('../../api/photos.js').PhotoUploadInfo | null>} */
const info = ref(null);
const infoError = ref('');
const pin = ref('');
const pinBusy = ref(false);
const pinError = ref('');

/** @type {import('vue').Ref<{ id: number, carNumber: string, className: string }[]>} */
const entries = ref([]);
const form = reactive({
  caption: '',
  credit: localStorage.getItem(CREDIT_KEY) ?? '',
  consent: false,
});
const carTyped = ref('');
/** @type {import('vue').Ref<{ id: number, carNumber: string, className: string }[]>} */
const tagged = ref([]);
const matches = computed(() =>
  carsMatching(entries.value, carTyped.value).filter(
    (e) => !tagged.value.some((t) => t.id === e.id),
  ),
);
const consentError = ref('');

/**
 * One picked photo on its way.
 * @typedef {{ key: number, name: string, file: File, state: 'waiting' | 'preparing' | 'sending' | 'original' | 'done' | 'failed', error: string }} QueueItem
 */
/** @type {import('vue').Ref<QueueItem[]>} */
const queue = ref([]);
let nextKey = 1;
let running = false;

/** @type {import('vue').Ref<import('../../api/photos.js').EventPhoto[]>} */
const mine = ref([]);
/** @type {import('vue').Ref<HTMLInputElement | null>} */
const picker = ref(null);
/** @type {import('vue').Ref<HTMLInputElement | null>} */
const camera = ref(null);

const STEP_TEXT = Object.freeze({
  waiting: 'Waiting',
  preparing: 'Preparing…',
  sending: 'Sending…',
  original: 'Sending full size…',
  done: 'Sent',
  failed: 'Not sent',
});

const eventId = computed(() => event.value?.id ?? 0);
const canSend = computed(() => Boolean(info.value?.signedIn || (info.value && !info.value.needsPin)));

async function loadInfo() {
  if (!eventId.value) return;
  try {
    info.value = await photosApi.photoUploadInfo(eventId.value);
    infoError.value = '';
  } catch (err) {
    infoError.value = err instanceof Error ? err.message : String(err);
  }
}

async function loadMine() {
  if (!info.value?.signedIn) return;
  try {
    mine.value = (await photosApi.myPhotos(eventId.value)).items;
  } catch {
    // The list is a convenience; the upload itself reports its own errors.
  }
}

async function signInWithPin() {
  pinBusy.value = true;
  pinError.value = '';
  try {
    await auth.workerLogin(eventId.value, { role: 'photo_uploader', pin: pin.value });
    pin.value = '';
    await loadInfo();
    await loadMine();
  } catch (err) {
    pinError.value = err instanceof Error ? err.message : String(err);
  } finally {
    pinBusy.value = false;
  }
}

async function logOutAndStart() {
  await auth.logout();
  await loadInfo();
}

/** Visitors without a role get an upload session when they send their first photo. */
async function ensureSession() {
  if (info.value?.signedIn) return;
  await photosApi.startPhotoSession(eventId.value);
  // The new session is a sign-in: the header and the live updates follow it.
  await auth.refresh();
  await loadInfo();
}

/** @param {'picker' | 'camera'} which */
function choose(which) {
  if (!form.consent) {
    consentError.value = 'Tick the box first';
    return;
  }
  consentError.value = '';
  (which === 'camera' ? camera : picker).value?.click();
}

/** @param {Event} e */
function onChosen(e) {
  const box = /** @type {HTMLInputElement} */ (e.target);
  const files = [...(box.files ?? [])];
  box.value = '';
  for (const file of files) {
    queue.value.push({ key: nextKey++, name: file.name, file, state: 'waiting', error: '' });
  }
  run();
}

/** Sends the waiting photos one at a time, so event Wi-Fi carries one photo's copies at once. */
async function run() {
  if (running) return;
  running = true;
  try {
    localStorage.setItem(CREDIT_KEY, form.credit.trim());
    for (;;) {
      const item = queue.value.find((q) => q.state === 'waiting');
      if (!item) break;
      try {
        await ensureSession();
        await sendEventPhoto({
          eventId: eventId.value,
          file: item.file,
          fields: {
            participantIds: tagged.value.map((t) => t.id),
            caption: form.caption.trim(),
            credit: form.credit.trim(),
          },
          make: makeCopies,
          api: photosApi,
          onStep: (step) => {
            item.state = step;
          },
        });
        item.state = 'done';
        await loadMine();
      } catch (err) {
        item.state = 'failed';
        item.error = err instanceof ApiError || err instanceof Error ? err.message : String(err);
        // Limits and refusals apply to the rest too: stop rather than fail each one.
        if (err instanceof ApiError && [403, 409, 429, 507].includes(err.status)) {
          for (const q of queue.value) {
            if (q.state === 'waiting') Object.assign(q, { state: 'failed', error: item.error });
          }
        }
      }
    }
  } finally {
    running = false;
  }
}

/** @param {QueueItem} item */
function retry(item) {
  Object.assign(item, { state: 'waiting', error: '' });
  run();
}

/** @param {{ id: number, carNumber: string, className: string }} entry */
function tag(entry) {
  if (tagged.value.length >= (info.value?.limits.cars ?? 20)) return;
  tagged.value = [...tagged.value, entry];
  carTyped.value = '';
}

/** @param {number} id */
function untag(id) {
  tagged.value = tagged.value.filter((t) => t.id !== id);
}

const sending = computed(() => queue.value.some((q) => !['done', 'failed'].includes(q.state)));

// A sign's link: take the Photo PIN, then drop it from the address bar and history.
const fromSign = readUploadPin(window.location.hash);
if (window.location.hash) {
  window.history.replaceState(window.history.state, '', window.location.pathname);
}

/** Once the event has loaded (useEventPage): what this visitor may do, and the cars to tag. */
async function start() {
  await loadInfo();
  try {
    entries.value = (await participantsApi.listParticipants(eventId.value)).items;
  } catch {
    // Tagging cars is optional.
  }
  // Never over someone's other sign-in: the page asks them to log out first, and the PIN from
  // the sign stays in the box for after.
  if (fromSign && info.value?.needsPin && !info.value.signedIn && info.value.otherSignIn) {
    pin.value = fromSign;
  } else if (fromSign && info.value?.needsPin && !info.value.signedIn) {
    pin.value = fromSign;
    await signInWithPin();
  }
  await loadMine();
}

watch(eventId, (id) => {
  if (id) start();
}, { immediate: true });
</script>

<template>
  <section class="stack">
    <p v-if="error || infoError" class="alert" role="alert">{{ error || infoError }}</p>
    <p v-if="loading || (event && !info && !infoError)" class="muted">Loading…</p>
    <EmptyState v-else-if="!event" title="No event here" text="This event doesn’t exist or was deleted." />
    <EmptyState v-else-if="info && !info.enabled" title="Photos are off" text="This club isn’t taking photos." />
    <EmptyState
      v-else-if="info && !info.signedIn && !info.open"
      title="Not today"
      text="Photos can be sent on the event’s day."
    />

    <AuthCard v-else-if="info?.otherSignIn" title="Send photos" :subtitle="event.name">
      <p data-testid="photo-other-sign-in">
        This phone is signed in for something else. Sending photos here would end that sign-in, so log
        out first if you’re done with it.
      </p>
      <div class="form-actions">
        <button class="btn btn-primary" type="button" @click="logOutAndStart">Log out</button>
      </div>
    </AuthCard>

    <AuthCard v-else-if="info?.needsPin && !info.signedIn" title="Send photos" :subtitle="event.name">
      <p class="muted">Enter the Photo PIN from the sign at the event.</p>
      <p v-if="pinError" class="alert" role="alert">{{ pinError }}</p>
      <form class="form" novalidate @submit.prevent="signInWithPin">
        <FormField v-model="pin" label="Photo PIN" type="password" autocomplete="one-time-code" required />
        <div class="form-actions">
          <button class="btn btn-primary" type="submit" :disabled="pinBusy">
            {{ pinBusy ? 'Checking…' : 'Continue' }}
          </button>
        </div>
      </form>
    </AuthCard>

    <template v-else-if="info && canSend">
      <PageHeader
        title="Send photos"
        :back="club ? `/c/${club.shortName}/events/${event.id}` : ''"
        :back-label="event.name"
        :description="info.needsApproval ? 'An organizer checks each photo before it is shown.' : 'Your photos are shown as soon as they arrive.'"
      />

      <form class="card stack" novalidate @submit.prevent>
        <FormField v-model="form.credit" label="Your name for the credit" hint="Optional. Shown under your photos." autocomplete="name" />
        <FormField v-model="form.caption" label="Caption" hint="Optional, for every photo you send next." />
        <div class="tight">
          <div class="car-field">
            <label for="photo-car">Cars in the photo</label>
            <input id="photo-car" v-model="carTyped" inputmode="numeric" autocomplete="off" aria-describedby="photo-car-hint" data-testid="photo-car-input" />
            <p id="photo-car-hint" class="muted note">Optional. Type a car number, then pick it.</p>
          </div>
          <div v-if="matches.length > 0" class="chips" data-testid="photo-car-matches">
            <button v-for="m in matches" :key="m.id" class="btn" type="button" @click="tag(m)">
              {{ m.carNumber }} · {{ m.className }}
            </button>
          </div>
          <p v-else-if="carTyped.trim()" class="muted note">No car {{ carTyped.trim() }} at this event.</p>
          <ul v-if="tagged.length > 0" class="chips" data-testid="photo-cars">
            <li v-for="t in tagged" :key="t.id" class="chip">
              {{ t.carNumber }} · {{ t.className }}
              <button class="icon-btn" type="button" :aria-label="`Remove car ${t.carNumber}`" @click="untag(t.id)">
                <X :size="16" aria-hidden="true" />
              </button>
            </li>
          </ul>
        </div>
        <label class="check check-top">
          <input v-model="form.consent" type="checkbox" data-testid="photo-consent" />
          <span>Photos I send may be shown on the club’s results pages, and I took them or may share them.</span>
        </label>
        <p v-if="consentError" class="error" role="alert">{{ consentError }}</p>

        <!-- Hidden from assistive tech: the buttons below open them. -->
        <input ref="picker" class="visually-hidden" type="file" accept="image/*" multiple tabindex="-1" aria-hidden="true" data-testid="photo-upload-input" @change="onChosen" />
        <input ref="camera" class="visually-hidden" type="file" accept="image/*" capture="environment" tabindex="-1" aria-hidden="true" @change="onChosen" />
        <div class="form-actions">
          <button class="btn btn-primary" type="button" :disabled="sending" @click="choose('picker')">
            <ImagePlus :size="18" aria-hidden="true" /> Choose photos
          </button>
          <button class="btn" type="button" :disabled="sending" @click="choose('camera')">
            <Camera :size="18" aria-hidden="true" /> Take a photo
          </button>
        </div>
        <p class="muted note">Up to {{ info.limits.perHour }} photos an hour.</p>
      </form>

      <ul v-if="queue.length > 0" class="queue tight" aria-live="polite" data-testid="photo-queue">
        <li v-for="item in queue" :key="item.key" class="queue-row" :data-state="item.state">
          <span class="name">{{ item.name }}</span>
          <span :class="item.state === 'failed' ? 'error' : 'muted'">
            {{ item.state === 'failed' ? item.error || STEP_TEXT.failed : STEP_TEXT[item.state] }}
          </span>
          <button v-if="item.state === 'failed'" class="btn" type="button" @click="retry(item)">
            <RotateCw :size="14" aria-hidden="true" /> Try again
          </button>
        </li>
      </ul>

      <section v-if="mine.length > 0" class="tight" data-testid="my-photos">
        <h2>Your photos</h2>
        <ul class="grid">
          <li v-for="p in mine" :key="p.id" class="tile" :data-status="p.status">
            <img :src="photosApi.photoUrl(p.id, 'thumb')" alt="" loading="lazy" decoding="async" />
            <span class="note">{{ UPLOAD_STATUS_TEXT[p.status] }}</span>
          </li>
        </ul>
      </section>
    </template>
  </section>
</template>

<style scoped>
.tight > * + * {
  margin-top: var(--space-2);
}
.note {
  margin: 0;
  font-size: var(--font-size-1);
}
.error {
  margin: 0;
  color: var(--color-danger);
}
.car-field {
  display: grid;
  gap: var(--space-1);
}
.car-field label {
  font-weight: 600;
}
h2 {
  margin: 0;
  font-size: var(--font-size-3);
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-1) var(--space-2);
  border: var(--border-width) solid var(--color-border);
  border-radius: var(--radius-2);
}
.queue {
  margin: 0;
  padding: 0;
  list-style: none;
}
.queue-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.queue-row .name {
  flex: 1 1 10rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.grid {
  display: grid;
  /* Wide enough for each word of the state ("Waiting for approval") on its own line. */
  grid-template-columns: repeat(auto-fill, minmax(calc(var(--photo-thumb-size) * 2), 1fr));
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.tile {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}
.tile .note {
  overflow-wrap: anywhere;
}
.tile img {
  width: 100%;
  aspect-ratio: 1;
  border-radius: var(--radius-1);
  object-fit: cover;
  background: var(--color-surface-2);
}
</style>
