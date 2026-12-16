<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup>
// Photo settings on Club settings (phase-13 P13.1; Chris, 2026-12-12). Saved as a whole card:
// the server merges what is sent, so this only sends the settings on this card.
import { computed, ref, watch } from 'vue';
import { updateClub } from '../api/clubs.js';
import { useToastsStore } from '../stores/toasts.js';
import SelectField from './SelectField.vue';

const props = defineProps({
  clubId: { type: Number, required: true },
  /** @type {import('vue').PropType<import('../api/clubs.js').PhotoSettings>} */
  settings: { type: Object, required: true },
});

const toasts = useToastsStore();
/** @type {import('vue').Ref<import('../api/clubs.js').PhotoSettings>} */
const form = ref({ ...props.settings });
watch(
  () => props.settings,
  (value) => {
    form.value = { ...value };
  },
);
const busy = ref(false);
const error = ref('');

const UPLOADS = [
  { value: 'anyone', label: 'Anyone at the event' },
  { value: 'pin', label: 'Only with the Photo PIN' },
];
const SEND = [
  { value: 'idle', label: 'When results have nothing to send' },
  { value: 'after-event', label: 'After the event' },
  { value: 'never', label: 'Never' },
];
const KEEP = [
  { value: 'until-live', label: 'Until they are on live.axti.me' },
  { value: 'always', label: 'Always' },
];

/** Anything uploaded goes public at once: say so beside the switch. */
const openAndUnchecked = computed(
  () => form.value.enabled && form.value.uploads === 'anyone' && !form.value.requireApproval,
);

async function save() {
  busy.value = true;
  error.value = '';
  try {
    const { club } = await updateClub(props.clubId, { photos: { ...form.value } });
    if (club.photos) form.value = { ...club.photos };
    toasts.success('Photo settings saved');
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="form card" novalidate @submit.prevent="save">
    <h2>Photos</h2>
    <p class="muted">
      Car photos taken at registration, check-in and tech, and event photos from anyone at the event.
      Photos are kept outside backups, in their own folder.
    </p>
    <p v-if="error" class="alert" role="alert">{{ error }}</p>
    <label class="check">
      <input v-model="form.enabled" type="checkbox" />
      Use photos
    </label>
    <template v-if="form.enabled">
      <label class="check check-top">
        <input v-model="form.showOnScreens" type="checkbox" />
        <span>
          Show car photos on event screens
          <span class="muted">Car Queuer, Time Keeper, Cone Counter and the check-in list, to help spot each car.</span>
        </span>
      </label>
      <SelectField v-model="form.uploads" label="Who can upload event photos" :options="UPLOADS" />
      <label class="check check-top">
        <input v-model="form.requireApproval" type="checkbox" />
        <span>
          Approve photos before they show
          <span class="muted">Photographers' photos and car photos never need approval.</span>
        </span>
      </label>
      <p v-if="openAndUnchecked" class="alert" role="status">
        Anyone on the event Wi-Fi can upload, and their photos show at once.
      </p>
      <label class="check">
        <input v-model="form.autoApproveVolunteers" type="checkbox" />
        Volunteers' event photos show without approval
      </label>
      <label class="check">
        <input v-model="form.liveEvent" type="checkbox" />
        Show event photos on live.axti.me
      </label>
      <label class="check check-top">
        <input v-model="form.liveVehicle" type="checkbox" />
        <span>
          Show car photos on live.axti.me
          <span class="muted">Car photos can show licence plates and people.</span>
        </span>
      </label>
      <SelectField v-model="form.sendToLive" label="Send photos to live.axti.me" :options="SEND" />
      <SelectField v-model="form.keepOriginals" label="Keep full-size originals on this computer" :options="KEEP" />
    </template>
    <div class="form-actions">
      <button class="btn btn-primary" type="submit" :disabled="busy">Save photo settings</button>
    </div>
  </form>
</template>

<style scoped>
.check .muted {
  display: block;
}
</style>
