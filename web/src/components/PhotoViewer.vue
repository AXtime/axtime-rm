<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- An event photo large (P13.5): the display copy, its caption, credit and cars, arrows (and
     the arrow keys, and a swipe) to the photo before or after it in the list. The approvers'
     page puts its buttons in the slot. It closes with its Close button, a tap outside, Escape,
     or Back when the page keeps the photo in the address (useOpenPhoto). -->
<script setup>
import { ChevronLeft, ChevronRight } from '@lucide/vue';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { photoUrl } from '../api/photos.js';
import { neighbour, swipeStep } from '../photoUploads.js';
import AppDialog from './AppDialog.vue';

const props = defineProps({
  /** @type {import('vue').PropType<import('../api/photos.js').EventPhoto[]>} */
  photos: { type: Array, required: true },
  /** The photo shown, or null when closed. */
  photoId: { type: Number, default: null },
});
const emit = defineEmits(['update:photoId']);

const photo = computed(() => props.photos.find((p) => p.id === props.photoId) ?? null);
const open = computed({
  get: () => photo.value !== null,
  set: (value) => {
    if (!value) emit('update:photoId', null);
  },
});
const before = computed(() => (photo.value ? neighbour(props.photos, photo.value.id, -1) : null));
const after = computed(() => (photo.value ? neighbour(props.photos, photo.value.id, 1) : null));
const title = computed(() => {
  const cars = photo.value?.cars ?? [];
  return cars.length > 0 ? `Photo of car ${cars.map((c) => c.carNumber).join(', ')}` : 'Photo';
});

/** @param {1 | -1} step */
function go(step) {
  const next = step === 1 ? after.value : before.value;
  if (next) emit('update:photoId', next.id);
}

/** @param {KeyboardEvent} e */
function onKey(e) {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  if (e.key === 'ArrowRight') go(1);
  else if (e.key === 'ArrowLeft') go(-1);
}

/** @type {{ x: number, y: number } | null} */
let start = null;
/** @param {PointerEvent} e */
function onDown(e) {
  start = { x: e.clientX, y: e.clientY };
}
/** @param {PointerEvent} e */
function onUp(e) {
  if (!start) return;
  const step = swipeStep(e.clientX - start.x, e.clientY - start.y);
  start = null;
  if (step !== 0) go(step);
}

// Arrow keys while open, and swipes on the picture: extras for keyboards and touch, since the
// Newer and Older buttons do the same.
/** @type {import('vue').Ref<HTMLElement | null>} */
const area = ref(null);
watch(area, (el, old) => {
  old?.removeEventListener('pointerdown', onDown);
  old?.removeEventListener('pointerup', onUp);
  el?.addEventListener('pointerdown', onDown);
  el?.addEventListener('pointerup', onUp);
});
watch(
  open,
  (isOpen) => {
    if (isOpen) window.addEventListener('keydown', onKey);
    else window.removeEventListener('keydown', onKey);
  },
  { immediate: true },
);
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <AppDialog v-if="photo" v-model:open="open" :title="title" closable wide>
    <div ref="area" class="viewer">
      <img class="big" draggable="false" :src="photoUrl(photo.id, 'display')" :alt="photo.caption || title" data-testid="photo-viewer-img" />
    </div>
    <p v-if="photo.caption" class="caption">{{ photo.caption }}</p>
    <p v-if="photo.credit" class="muted credit">Photo: {{ photo.credit }}</p>
    <p v-if="photo.cars.length > 0" class="muted credit">
      {{ photo.cars.map((c) => `#${c.carNumber} ${c.className}`).join(' · ') }}
    </p>
    <slot :photo="photo" />
    <div class="nav">
      <button class="btn" type="button" :disabled="!before" @click="go(-1)">
        <ChevronLeft :size="18" aria-hidden="true" /> Newer
      </button>
      <button class="btn" type="button" :disabled="!after" @click="go(1)">
        Older <ChevronRight :size="18" aria-hidden="true" />
      </button>
    </div>
  </AppDialog>
</template>

<style scoped>
.viewer {
  touch-action: pan-y;
}
.big {
  display: block;
  max-width: 100%;
  max-height: var(--photo-view-max-height);
  margin: 0 auto;
  border-radius: var(--radius-1);
  user-select: none;
}
.caption,
.credit {
  margin: var(--space-2) 0 0;
}
.nav {
  display: flex;
  justify-content: space-between;
  gap: var(--space-2);
  margin-top: var(--space-3);
}
</style>
