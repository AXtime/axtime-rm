<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup>
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ApiError } from '../../api/client.js';
import { getClub, updateClub } from '../../api/clubs.js';
import { fromClubForm, toClubForm } from '../../clubForm.js';
import CarColorsCard from '../../components/CarColorsCard.vue';
import ClubForm from '../../components/ClubForm.vue';
import EmptyState from '../../components/EmptyState.vue';
import LiveConnectCard from '../../components/LiveConnectCard.vue';
import MsrCard from '../../components/MsrCard.vue';
import PageHeader from '../../components/PageHeader.vue';
import PhotoSettingsCard from '../../components/PhotoSettingsCard.vue';
import SelectField from '../../components/SelectField.vue';
import { QUEUE_CHECK_OPTIONS } from '../../queueCheck.js';
import { useClubsStore } from '../../stores/clubs.js';
import { useToastsStore } from '../../stores/toasts.js';

const route = useRoute();
const router = useRouter();
const clubs = useClubsStore();
const toasts = useToastsStore();

const summary = computed(() => clubs.byShort(String(route.params.clubShort)));
const form = ref(toClubForm());
/** Who may be queued at the club's new events; each event can change it on Event setup. */
const queueCheck = ref(/** @type {import('../../queueCheck.js').QueueCheck} */ ('off'));
const loading = ref(true);
const busy = ref(false);
const error = ref('');
/** @type {import('vue').Ref<Record<string, string>>} */
const fields = ref({});
/** The club whose settings are in the form; null until they have loaded. */
/** @type {import('vue').Ref<number | null>} */
const loadedId = ref(null);
/** Ignores a slow response for a club the page has already left. */
let loadCount = 0;

// The form only shows once this club's own settings have loaded, so a failed or stale load can
// never be saved over the real settings. Reloads when the router reuses the page for another club.
async function load() {
  const count = ++loadCount;
  loading.value = true;
  loadedId.value = null;
  error.value = '';
  fields.value = {};
  try {
    await clubs.load();
    const target = summary.value;
    if (!target) return;
    const { club } = await getClub(target.id);
    if (count !== loadCount) return;
    form.value = toClubForm(club);
    queueCheck.value = club.queueCheck ?? 'off';
    stations.value = (club.workerStations ?? []).join('\n');
    photos.value = club.photos ?? null;
    carColors.value = club.carColors ?? null;
    recordEventDays.value = club.recordEventDays !== false;
    shareStats.value = club.shareStatsOnLive === true;
    loadedId.value = club.id;
  } catch (err) {
    if (count === loadCount) error.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (count === loadCount) loading.value = false;
  }
}

watch(() => route.params.clubShort, load, { immediate: true });

/** The club's car colors, shown once its settings have loaded. */
/** @type {import('vue').Ref<import('../../api/clubs.js').CarColor[] | null>} */
const carColors = ref(null);

/** Photo settings (phase-13), shown once the club's settings have loaded. */
/** @type {import('vue').Ref<import('../../api/clubs.js').PhotoSettings | null>} */
const photos = ref(null);

// Event-day recordings (phase 17): on by default; each event can turn its own off on Event setup.
const recordEventDays = ref(true);
const recordingBusy = ref(false);
const recordingError = ref('');
async function saveRecording() {
  const target = summary.value;
  if (!target || loadedId.value !== target.id) return;
  recordingBusy.value = true;
  recordingError.value = '';
  try {
    const { club } = await updateClub(target.id, { recordEventDays: recordEventDays.value });
    recordEventDays.value = club.recordEventDays !== false;
    toasts.success(recordEventDays.value ? 'Event days are recorded' : 'Event days are not recorded');
  } catch (err) {
    recordingError.value = err instanceof Error ? err.message : String(err);
  } finally {
    recordingBusy.value = false;
  }
}

// Event stats on live.axti.me (phase-18 P18.7): counts only, off unless the club turns it on.
const shareStats = ref(false);
const shareBusy = ref(false);
const shareError = ref('');
async function saveShareStats() {
  const target = summary.value;
  if (!target || loadedId.value !== target.id) return;
  shareBusy.value = true;
  shareError.value = '';
  try {
    const { club } = await updateClub(target.id, { shareStatsOnLive: shareStats.value });
    shareStats.value = club.shareStatsOnLive === true;
    toasts.success(
      shareStats.value ? 'Event stats are shared on live.axti.me' : 'Event stats are not shared',
    );
  } catch (err) {
    shareError.value = err instanceof Error ? err.message : String(err);
  } finally {
    shareBusy.value = false;
  }
}

// Worker stations (P3.7): one per line. An empty list goes back to the standard list.
const stations = ref('');
const stationsBusy = ref(false);
const stationsError = ref('');
async function saveStations() {
  const target = summary.value;
  if (!target || loadedId.value !== target.id) return;
  stationsBusy.value = true;
  stationsError.value = '';
  try {
    const workerStations = stations.value.split('\n').filter((line) => line.trim() !== '');
    const { club } = await updateClub(target.id, { workerStations });
    stations.value = (club.workerStations ?? []).join('\n');
    toasts.success('Worker stations saved');
  } catch (err) {
    stationsError.value = err instanceof Error ? err.message : String(err);
  } finally {
    stationsBusy.value = false;
  }
}

async function save() {
  const target = summary.value;
  if (!target || loadedId.value !== target.id) return;
  error.value = '';
  const { body, fields: problems } = fromClubForm(form.value);
  fields.value = problems;
  if (Object.keys(problems).length > 0) return;
  busy.value = true;
  try {
    const { club } = await updateClub(target.id, { ...body, queueCheck: queueCheck.value });
    form.value = toClubForm(club);
    queueCheck.value = club.queueCheck ?? 'off';
    loadedId.value = club.id;
    await clubs.load({ force: true });
    toasts.success('Club settings saved');
    // A new short name changes this page's address.
    if (club.shortName !== route.params.clubShort) {
      await router.replace({ name: 'club-settings', params: { clubShort: club.shortName } });
    }
  } catch (err) {
    if (err instanceof ApiError && err.fields) fields.value = err.fields;
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="stack">
    <PageHeader title="Club settings" />
    <p v-if="error" class="alert" role="alert">{{ error }}</p>
    <p v-if="loading" class="muted">Loading…</p>
    <EmptyState v-else-if="!summary" title="No club here" text="There is no club with this address." />
    <p v-else-if="loadedId !== summary.id">
      <button class="btn" type="button" @click="load">Try again</button>
    </p>
    <div v-else class="settings-grid">
      <ClubForm v-model="form" class="card" :fields="fields" :busy="busy" submit-label="Save" @submit="save">
        <SelectField
          v-model="queueCheck"
          label="Who can be queued at new events"
          :options="QUEUE_CHECK_OPTIONS"
          :error="fields.queueCheck"
          hint="Each event can change it on Event setup"
        />
        <template #actions>
          <RouterLink class="btn" :to="`/c/${summary.shortName}`">Back to club</RouterLink>
        </template>
      </ClubForm>
      <form class="form card" novalidate @submit.prevent="saveStations">
        <h2>Worker stations</h2>
        <p class="muted">The jobs volunteers sign up for at worker check-in, one per line. Leave it empty to use the standard list.</p>
        <p v-if="stationsError" class="alert" role="alert">{{ stationsError }}</p>
        <div class="field">
          <label for="worker-stations">Stations</label>
          <textarea id="worker-stations" v-model="stations" rows="10" autocomplete="off" />
        </div>
        <div class="form-actions">
          <button class="btn btn-primary" type="submit" :disabled="stationsBusy">Save stations</button>
        </div>
      </form>
      <form class="form card" novalidate data-testid="club-recording" @submit.prevent="saveRecording">
        <h2>Event-day recordings</h2>
        <p class="muted">
          On an event’s day, RM keeps a record of it on this computer: how the day started, every
          change in order, and how it ended. If something goes wrong, the record can be replayed to
          find out why, and an anonymized copy can be sent to the AXti.me developers. Passwords and
          PINs are never in it. Each event can turn its own off on Event setup.
        </p>
        <p v-if="recordingError" class="alert" role="alert">{{ recordingError }}</p>
        <label class="check">
          <input v-model="recordEventDays" type="checkbox" data-testid="club-record-event-days" />
          Record event days
        </label>
        <p v-if="!recordEventDays" class="muted">Turning it off removes today’s recordings.</p>
        <div class="form-actions">
          <button class="btn btn-primary" type="submit" :disabled="recordingBusy">Save recording setting</button>
        </div>
      </form>
      <CarColorsCard v-if="carColors" :club-id="summary.id" :colors="carColors" />
      <PhotoSettingsCard v-if="photos" :club-id="summary.id" :settings="photos" />
      <LiveConnectCard :club-id="summary.id" />
      <form class="form card" novalidate data-testid="club-share-stats" @submit.prevent="saveShareStats">
        <h2>Event stats on live.axti.me</h2>
        <p class="muted">
          Published events can show a “By the numbers” card on live.axti.me: entries, drivers,
          first-timers, runs, cones, DNFs, reruns, runs per hour and classes by size. Only counts
          go: never names, paid, check-in or contact details. The full stats page stays here.
        </p>
        <p v-if="shareError" class="alert" role="alert">{{ shareError }}</p>
        <label class="check">
          <input v-model="shareStats" type="checkbox" data-testid="club-share-stats-on" />
          Share event stats on live.axti.me
        </label>
        <div class="form-actions">
          <button class="btn btn-primary" type="submit" :disabled="shareBusy">Save stats setting</button>
        </div>
      </form>
      <MsrCard :club-id="summary.id" />
    </div>
  </section>
</template>

<style scoped>
.field {
  display: grid;
  gap: var(--space-1);
}
.field label {
  font-weight: 600;
}
/* The club form and the stations sit side by side as cards once there is room (UI redesign,
   step 11), instead of one narrow column down the left of a laptop screen. */
.settings-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 22rem), 32rem));
  gap: var(--space-4);
  align-items: start;
}
.settings-grid > .form {
  max-width: none;
}
textarea {
  width: 100%;
}
</style>

