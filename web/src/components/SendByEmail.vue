<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup>
import { computed } from 'vue';
import { mailtoUrl, openMail as open } from '../sendByEmail.js';

// Download and email (Chris, 2026-12-18): only an RM connected to the club on live.axti.me may
// send a recording there, so the others download the zip and email it to the developers. One
// button saves the file and opens a mail with the details filled in; the club attaches the zip.
// Used by the timer test, the event's timer recording and the event-day recording.

const props = defineProps({
  /** @type {import('vue').PropType<import('../api/timerTest.js').EmailDraft | null>} */
  email: { type: Object, default: null },
  /**
   * Why it can't be sent from here; `too-big` when the parent says so itself.
   * @type {import('vue').PropType<import('../api/timerTest.js').CannotSend | 'too-big'>}
   */
  reason: { type: String, default: 'not-paired' },
  /** The file to download, when the parent doesn't download it itself (see `download`). */
  href: { type: String, default: '' },
  /**
   * The parent downloads the file (an anonymized copy is made first); then the mail opens.
   * @type {import('vue').PropType<(() => Promise<void>) | null>}
   */
  download: { type: Function, default: null },
  busy: { type: Boolean, default: false },
});

const mailto = computed(() => (props.email ? mailtoUrl(props.email) : ''));

const why = computed(() => {
  if (props.reason === 'too-big') return '';
  if (props.reason === 'off') return 'Sending to live.axti.me is turned off on this computer.';
  if (props.reason === 'not-allowed') {
    return 'Sending speaks for your club, so only its admins can send it to live.axti.me.';
  }
  return 'Only an RM connected to your club on live.axti.me can send it there (Club settings, live.axti.me).';
});

/** Opens the mail once the download has started, so the file is there to attach. */
function openMail() {
  open(props.email);
}

async function viaParent() {
  if (!props.download) return;
  await props.download();
  openMail();
}
</script>

<template>
  <div class="stack tight" data-testid="send-by-email">
    <p class="muted">
      {{ why }} Download it and email it to
      <a v-if="email" :href="mailto">{{ email.to }}</a><template v-else>the AXti.me developers</template>
      instead: the email opens with the details filled in, and you attach the file.
    </p>
    <div class="form-actions">
      <a v-if="!download" class="btn btn-primary" :href="href" download data-testid="download-and-email" @click="openMail">Download and email</a>
      <button v-else class="btn btn-primary" type="button" :disabled="busy" data-testid="download-and-email" @click="viaParent">Download and email</button>
      <slot />
    </div>
  </div>
</template>

<style scoped>
.tight {
  gap: var(--space-2);
}
</style>
