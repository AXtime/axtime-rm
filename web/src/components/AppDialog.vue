<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A modal built on <dialog>: focus trapping, Escape and the backdrop come from the browser.
     `closable` adds a Close button and closes on a tap outside the dialog, for dialogs with
     nothing to lose (a photo viewer); forms leave it off, so a stray tap can't throw away what
     was typed. `wide` makes room for a picture. `locked` keeps Escape from closing it while work
     is under way. -->
<script setup>
import { X } from '@lucide/vue';
import { nextTick, ref, useId, watch } from 'vue';

const props = defineProps({
  title: { type: String, required: true },
  closable: { type: Boolean, default: false },
  wide: { type: Boolean, default: false },
  /** Escape does nothing while true: for a dialog with work under way (a send) that must finish. */
  locked: { type: Boolean, default: false },
});
const open = defineModel('open', { type: Boolean, default: false });
/** @type {import('vue').Ref<HTMLDialogElement | null>} */
const dialog = ref(null);
const titleId = useId();

watch(
  open,
  async (value) => {
    await nextTick();
    const el = dialog.value;
    if (!el) return;
    if (value && !el.open) el.showModal();
    if (!value && el.open) el.close();
  },
  { immediate: true },
);

/**
 * Whether a point is outside the dialog's box: on its backdrop. A tap on the backdrop reaches the
 * <dialog> itself, as does one on its padding, so the target alone can't tell them apart.
 * @param {MouseEvent} e
 */
function outside(e) {
  const el = dialog.value;
  if (!el || e.target !== el) return false;
  const box = el.getBoundingClientRect();
  return e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom;
}

// Both ends of the tap must be outside: a drag that starts on the picture (a swipe to the next
// photo) and ends on the backdrop doesn't close it.
let downOutside = false;
/** @param {PointerEvent} e */
function onDown(e) {
  downOutside = props.closable && outside(e);
}
/** @param {MouseEvent} e */
function onClick(e) {
  if (props.closable && downOutside && outside(e)) open.value = false;
  downOutside = false;
}
// Listened to here, not in the template: the keyboard's way out is Escape, which the browser
// gives every modal <dialog>.
watch(dialog, (el, old) => {
  old?.removeEventListener('pointerdown', onDown);
  old?.removeEventListener('click', onClick);
  el?.addEventListener('pointerdown', onDown);
  el?.addEventListener('click', onClick);
});
</script>

<template>
  <dialog
    ref="dialog"
    class="app-dialog"
    :class="{ wide }"
    :aria-labelledby="titleId"
    @cancel="locked && $event.preventDefault()"
    @close="open = false"
  >
    <div class="head">
      <h2 :id="titleId">{{ title }}</h2>
      <button v-if="closable" class="icon-btn" type="button" aria-label="Close" data-testid="dialog-close" @click="open = false">
        <X :size="20" aria-hidden="true" />
      </button>
    </div>
    <slot />
  </dialog>
</template>

<style scoped>
.app-dialog {
  /* Centered on the screen both ways. The browser does this for a modal <dialog> with
     `margin: auto`, but the reset in base.css (`* { margin: 0 }`) took it away and pinned every
     dialog to the top left corner. */
  inset: 0;
  margin: auto;
  width: min(32rem, calc(100vw - 2 * var(--space-4)));
  max-height: calc(100dvh - 2 * var(--space-4));
  overflow-y: auto;
  padding: var(--space-5);
  border: var(--border-width) solid var(--color-border);
  border-radius: var(--radius-3);
  background: var(--color-surface);
  box-shadow: var(--shadow-2);
  color: var(--color-text);
}
.app-dialog.wide {
  width: min(64rem, calc(100vw - 2 * var(--space-4)));
}
.app-dialog::backdrop {
  background: var(--color-backdrop);
}
.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-2);
}
h2 {
  margin-top: 0;
}
</style>
