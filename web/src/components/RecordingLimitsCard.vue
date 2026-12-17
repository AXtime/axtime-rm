<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup>
import { onMounted, ref } from 'vue';
import * as api from '../api/recordings.js';
import { useConfirmStore } from '../stores/confirm.js';
import { useToastsStore } from '../stores/toasts.js';
import FormField from './FormField.vue';

// Server settings, This computer: how many event-day recordings (phase-17) this computer keeps
// and how much room they may take. The oldest go first once either is reached.

const toasts = useToastsStore();
const confirm = useConfirmStore();
/** @type {import('vue').Ref<import('../api/recordings.js').RecordingLimits | null>} */
const limits = ref(null);
const keep = ref('');
const maxMb = ref('');
const busy = ref(false);
const error = ref('');
/** @type {import('vue').Ref<Record<string, string>>} */
const fields = ref({});

/** @param {import('../api/recordings.js').RecordingLimits} next */
function show(next) {
  limits.value = next;
  keep.value = String(next.keep);
  maxMb.value = String(next.maxMb);
}

onMounted(async () => {
  try {
    show(await api.getRecordingLimits());
  } catch {
    // No server.manage here, or the server is away: the card stays hidden.
  }
});

async function save() {
  error.value = '';
  fields.value = {};
  const k = Number(keep.value.trim());
  const m = Number(maxMb.value.trim());
  if (!Number.isInteger(k) || k < 1 || k > 500) fields.value.keep = 'Enter 1 to 500';
  if (!Number.isInteger(m) || m < 10 || m > 100_000) fields.value.maxMb = 'Enter 10 to 100,000 MB';
  if (Object.keys(fields.value).length > 0) return;
  // Lower limits remove the oldest recordings at once, for good: say so first, counting what's
  // there now (recordings made since the page opened too). If that can't be read, don't save.
  /** @type {import('../api/recordings.js').RecordingLimits} */
  let now;
  try {
    now = await api.getRecordingLimits();
    limits.value = now;
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
    return;
  }
  if (now.count > 0 && (k < now.count || m * 1024 * 1024 < now.bytes)) {
    const ok = await confirm.ask({
      title: 'Remove old recordings?',
      message:
        'With these limits, the oldest recordings on this computer are removed now, and can’t be brought back. Download any you still need first.',
      confirmLabel: 'Save and remove',
    });
    if (!ok) return;
  }
  busy.value = true;
  try {
    show(await api.setRecordingLimits({ keep: k, maxMb: m }));
    toasts.success('Saved');
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

/** @param {number} bytes */
const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1);
</script>

<template>
  <form v-if="limits" class="form card" novalidate data-testid="recording-limits" @submit.prevent="save">
    <h2>Event-day recordings</h2>
    <p class="muted">
      {{ limits.count }} {{ limits.count === 1 ? 'recording' : 'recordings' }} on this computer, {{ mb(limits.bytes) }} MB.
      The oldest go first once either limit is reached.
    </p>
    <p v-if="error" class="alert" role="alert">{{ error }}</p>
    <FormField v-model="keep" label="Keep at most (recordings)" :error="fields.keep" />
    <FormField v-model="maxMb" label="Room for them (MB)" :error="fields.maxMb" />
    <div class="form-actions">
      <button class="btn btn-primary" type="submit" :disabled="busy">Save</button>
    </div>
  </form>
</template>
