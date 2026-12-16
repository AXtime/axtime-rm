<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A car photo on an entry (P13.2): its thumbnail, which opens the larger copy, and for the
     registration, check-in and tech desks a button to take (or retake) one with the phone's
     camera. The phone makes the copies; RM keeps them (photoCopies.js). -->
<script setup>
import { BookmarkPlus, Camera, RotateCw, Trash2 } from '@lucide/vue';
import { computed, ref, watch } from 'vue';
import * as photosApi from '../api/photos.js';
import { makeCopies } from '../photoCanvas.js';
import { sendCarPhoto } from '../photoCopies.js';
import { useConfirmStore } from '../stores/confirm.js';
import { useToastsStore } from '../stores/toasts.js';
import AppDialog from './AppDialog.vue';

const props = defineProps({
  eventId: { type: Number, required: true },
  participantId: { type: Number, required: true },
  carNumber: { type: String, required: true },
  /** The entry's car photo, or null. */
  photoId: { type: Number, default: null },
  /** Offer taking, retaking and removing the photo. */
  canTake: { type: Boolean, default: false },
  /** The entry's member, or null: a member's car photo can be kept for next time (P13.3). */
  memberId: { type: Number, default: null },
  /** A larger thumbnail with the button's label beside it (the check-in sheet). */
  large: { type: Boolean, default: false },
});
const emit = defineEmits(['changed']);

const toasts = useToastsStore();
const confirm = useConfirmStore();

// Shown at once after a photo is taken, before the pushed entry arrives.
const current = ref(props.photoId);
watch(
  () => props.photoId,
  (id) => {
    current.value = id;
  },
);

/** @type {import('vue').Ref<HTMLInputElement | null>} */
const input = ref(null);
const step = ref('');
const failed = ref('');
/** @type {File | null} */
let lastFile = null;
const viewOpen = ref(false);
const label = computed(() => `car ${props.carNumber}`);

function choose() {
  input.value?.click();
}

/** @param {Event} e */
function onChosen(e) {
  const box = /** @type {HTMLInputElement} */ (e.target);
  const file = box.files?.[0] ?? null;
  box.value = '';
  if (file) send(file);
}

/** @param {File} file */
async function send(file) {
  lastFile = file;
  failed.value = '';
  try {
    const { photo, originalKept } = await sendCarPhoto({
      eventId: props.eventId,
      participantId: props.participantId,
      file,
      api: photosApi,
      make: makeCopies,
      onStep: (text) => {
        step.value = text;
      },
    });
    current.value = photo.id;
    lastFile = null;
    emit('changed', photo.id);
    toasts.success(
      originalKept ? `Saved the photo of ${label.value}` : `Saved the photo of ${label.value} (full size not kept)`,
    );
  } catch (err) {
    failed.value = err instanceof Error ? err.message : String(err);
  } finally {
    step.value = '';
  }
}

function retry() {
  if (lastFile && step.value === '') send(lastFile);
}

const saving = ref(false);
async function saveForNextTime() {
  const id = current.value;
  if (id === null || saving.value) return;
  saving.value = true;
  try {
    await photosApi.saveForCar(id);
    toasts.success(`Saved for ${label.value} next time`);
  } catch (err) {
    toasts.error(err);
  } finally {
    saving.value = false;
  }
}

async function remove() {
  const id = current.value;
  if (id === null) return;
  const ok = await confirm.ask({
    title: 'Remove the car photo?',
    message: `The photo of ${label.value} is deleted from this computer.`,
    confirmLabel: 'Remove',
    danger: true,
  });
  if (!ok) return;
  try {
    await photosApi.deletePhoto(id);
    current.value = null;
    viewOpen.value = false;
    emit('changed', null);
  } catch (err) {
    toasts.error(err);
  }
}
</script>

<template>
  <span class="car-photo" :class="{ large }" data-testid="car-photo">
    <button
      v-if="current !== null"
      class="thumb"
      type="button"
      :aria-label="`Photo of ${label}, show larger`"
      @click="viewOpen = true"
    >
      <img :src="photosApi.photoUrl(current, 'thumb')" alt="" loading="lazy" decoding="async" />
    </button>
    <template v-if="canTake">
      <!-- Hidden from assistive tech: the button below opens it. -->
      <input
        ref="input"
        class="visually-hidden"
        type="file"
        accept="image/*"
        capture="environment"
        tabindex="-1"
        aria-hidden="true"
        data-testid="car-photo-input"
        @change="onChosen"
      />
      <button
        v-if="current === null || large"
        class="btn take"
        :class="{ 'icon-only': !large }"
        type="button"
        :disabled="step !== ''"
        :aria-label="large ? undefined : `Take a photo of ${label}`"
        @click="choose"
      >
        <Camera :size="20" aria-hidden="true" />
        <span v-if="large">{{ current === null ? 'Take car photo' : 'Retake photo' }}</span>
      </button>
    </template>
    <span v-if="step" class="muted step" role="status">{{ step }}</span>
    <span v-if="failed" class="failed" role="alert">
      {{ failed }}
      <button class="btn" type="button" :disabled="step !== ''" @click="retry"><RotateCw :size="16" aria-hidden="true" /> Try again</button>
    </span>

    <AppDialog v-if="current !== null" v-model:open="viewOpen" :title="`Car ${carNumber}`" closable>
      <img class="big" :src="photosApi.photoUrl(current, 'display')" :alt="`Photo of ${label}`" />
      <div v-if="canTake" class="form-actions">
        <button class="btn" type="button" @click="remove"><Trash2 :size="18" aria-hidden="true" /> Remove</button>
        <button v-if="memberId !== null" class="btn" type="button" :disabled="saving" @click="saveForNextTime">
          <BookmarkPlus :size="18" aria-hidden="true" /> Use for this car next time
        </button>
        <button class="btn btn-primary" type="button" @click="viewOpen = false; choose()">
          <Camera :size="18" aria-hidden="true" /> Retake
        </button>
      </div>
    </AppDialog>
  </span>
</template>

<style scoped>
.car-photo {
  display: inline-flex;
  flex-wrap: wrap;
  flex: none;
  gap: var(--space-2);
  align-items: center;
}
.thumb {
  width: var(--photo-thumb-size);
  height: var(--photo-thumb-size);
  padding: 0;
  overflow: hidden;
  border: var(--border-width) solid var(--color-border);
  border-radius: var(--radius-1);
  background: var(--color-surface-2);
  cursor: zoom-in;
}
.large .thumb {
  width: calc(var(--photo-thumb-size) * 2);
  height: calc(var(--photo-thumb-size) * 2);
}
.thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.take {
  gap: var(--space-1);
}
.icon-only {
  min-width: var(--tap-target);
  justify-content: center;
}
.failed {
  display: inline-flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  align-items: center;
  color: var(--color-danger);
}
.big {
  display: block;
  max-width: 100%;
  max-height: var(--photo-view-max-height);
  margin: 0 auto;
  border-radius: var(--radius-1);
}
</style>
