<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A member's car photo on their page (Chris, 2026-12-16): a tile with the saved photo, which
     opens the larger copy, or a button to add one. Taking a photo here saves it on the car straight
     away (it isn't part of the form's save), so the member's next entry with that car starts with
     it. A car not saved yet, or changed in the form, gets a photo once the member is saved. -->
<script setup>
import { Camera, ImagePlus, RotateCw, Trash2 } from '@lucide/vue';
import { computed, ref } from 'vue';
import * as photosApi from '../../../api/photos.js';
import AppDialog from '../../../components/AppDialog.vue';
import { makeCopies } from '../../../photoCanvas.js';
import { sendMemberCarPhoto } from '../../../photoCopies.js';
import { useConfirmStore } from '../../../stores/confirm.js';
import { useToastsStore } from '../../../stores/toasts.js';

const props = defineProps({
  memberId: { type: Number, required: true },
  /** The saved photo, or null. */
  photoId: { type: Number, default: null },
  /**
   * The car as saved, which names it to the server; null while the row is new or edited.
   * @type {import('vue').PropType<import('../../../api/photos.js').CarIdentity | null>}
   */
  car: { type: Object, default: null },
  /** Short name for labels, like "car 1". */
  label: { type: String, required: true },
  /** The club uses photos: offer taking one. */
  canTake: { type: Boolean, default: false },
});
/**
 * `changed` says which car's photo changed, by the car it was for when the change started and its
 * old photo, not by its place in the list: rows can be removed while a photo uploads.
 * @typedef {{ photoId: number | null, car: import('../../../api/photos.js').CarIdentity | null, previous: number | null }} PhotoChange
 */
const emit = defineEmits(['changed']);

const toasts = useToastsStore();
const confirm = useConfirmStore();

/** @type {import('vue').Ref<HTMLInputElement | null>} */
const input = ref(null);
const step = ref('');
const failed = ref('');
/** @type {File | null} */
let lastFile = null;
const viewOpen = ref(false);
const ready = computed(() => props.canTake && props.car !== null);

function choose() {
  if (ready.value && step.value === '') input.value?.click();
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
  const car = props.car;
  const previous = props.photoId;
  if (!car) return;
  lastFile = file;
  failed.value = '';
  try {
    const photo = await sendMemberCarPhoto({
      memberId: props.memberId,
      car,
      file,
      api: photosApi,
      make: makeCopies,
      onStep: (text) => {
        step.value = text;
      },
    });
    lastFile = null;
    emit('changed', /** @type {PhotoChange} */ ({ photoId: photo.id, car, previous }));
    toasts.success(`Saved the photo of ${props.label}`);
  } catch (err) {
    failed.value = err instanceof Error ? err.message : String(err);
  } finally {
    step.value = '';
  }
}

function retry() {
  if (lastFile && step.value === '') send(lastFile);
}

async function remove() {
  const id = props.photoId;
  const car = props.car;
  if (id === null) return;
  const ok = await confirm.ask({
    title: `Remove the photo of ${props.label}?`,
    message: 'The saved photo is deleted now. Past events keep their own copies.',
    confirmLabel: 'Remove photo',
    danger: true,
  });
  if (!ok) return;
  try {
    await photosApi.deletePhoto(id);
    viewOpen.value = false;
    emit('changed', /** @type {PhotoChange} */ ({ photoId: null, car, previous: id }));
    toasts.success('Photo removed');
  } catch (err) {
    toasts.error(err);
  }
}
</script>

<template>
  <div class="member-car-photo" data-testid="member-car-photo">
    <input
      v-if="canTake"
      ref="input"
      class="visually-hidden"
      type="file"
      accept="image/*"
      capture="environment"
      tabindex="-1"
      aria-hidden="true"
      data-testid="member-car-photo-input"
      @change="onChosen"
    />
    <button
      v-if="photoId !== null"
      class="tile"
      type="button"
      :aria-label="`Photo of ${label}, show larger`"
      @click="viewOpen = true"
    >
      <img :src="photosApi.photoUrl(photoId, 'thumb')" alt="" loading="lazy" decoding="async" />
    </button>
    <button
      v-else-if="canTake"
      class="tile empty"
      type="button"
      :disabled="!ready || step !== ''"
      :title="ready ? undefined : 'Save the member first'"
      :aria-label="ready ? `Add a photo of ${label}` : `Add a photo of ${label} (save the member first)`"
      @click="choose"
    >
      <ImagePlus :size="24" aria-hidden="true" />
      <span>Add photo</span>
    </button>
    <span v-else class="tile empty none" aria-hidden="true"><Camera :size="20" /></span>
    <span v-if="step" class="muted small" role="status">{{ step }}</span>
    <span v-if="failed" class="failed small" role="alert">
      {{ failed }}
      <button class="btn" type="button" :disabled="step !== ''" @click="retry">
        <RotateCw :size="16" aria-hidden="true" /> Try again
      </button>
    </span>

    <AppDialog v-if="photoId !== null" v-model:open="viewOpen" :title="`Photo of ${label}`" closable>
      <img class="big" :src="photosApi.photoUrl(photoId, 'display')" :alt="`Photo of ${label}`" />
      <p v-if="canTake && !ready" class="muted">Save the member to replace this photo.</p>
      <div class="form-actions">
        <button class="btn" type="button" @click="remove"><Trash2 :size="18" aria-hidden="true" /> Remove</button>
        <button
          v-if="canTake"
          class="btn btn-primary"
          type="button"
          :disabled="!ready"
          @click="viewOpen = false; choose()"
        >
          <Camera :size="18" aria-hidden="true" /> Replace
        </button>
      </div>
    </AppDialog>
  </div>
</template>

<style scoped>
.member-car-photo {
  display: grid;
  gap: var(--space-1);
  justify-items: start;
  align-content: start;
}
.tile {
  display: grid;
  place-content: center;
  justify-items: center;
  gap: var(--space-1);
  width: calc(var(--photo-thumb-size) * 2);
  height: calc(var(--photo-thumb-size) * 2);
  padding: 0;
  overflow: hidden;
  border: var(--border-width) solid var(--color-border);
  border-radius: var(--radius-2);
  background: var(--color-surface-2);
  color: var(--color-text-muted);
  font-size: var(--font-size-1);
  cursor: zoom-in;
}
.tile:not(.empty) {
  display: block;
}
.tile img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.tile.empty {
  border-style: dashed;
  cursor: pointer;
}
.tile.empty:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}
.tile.none {
  cursor: default;
}
.failed {
  display: grid;
  gap: var(--space-1);
  justify-items: start;
  max-width: calc(var(--photo-thumb-size) * 4);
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
