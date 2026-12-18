<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  Announcements on the event page (iOS plan A6): everyone reads the day's list; the Time Keeper
  and admins also write and remove them. Hidden for a visitor while there are none.
-->
<script setup>
import { computed, reactive, ref, toRef } from 'vue';
import * as api from '../api/announcements.js';
import { ApiError } from '../api/client.js';
import { useAnnouncements } from '../composables/useAnnouncements.js';
import { useConfirmStore } from '../stores/confirm.js';
import { useToastsStore } from '../stores/toasts.js';
import FormField from './FormField.vue';
import RunGroupBadge from './RunGroupBadge.vue';
import SelectField from './SelectField.vue';

const props = defineProps({
  eventId: { type: Number, required: true },
  /** @type {import('vue').PropType<import('../api/events.js').RunGroup[]>} */
  runGroups: { type: Array, default: () => [] },
  canPost: { type: Boolean, default: false },
});
const confirm = useConfirmStore();
const toasts = useToastsStore();
const { items } = useAnnouncements(toRef(props, 'eventId'));

const form = reactive({ text: '', runGroupId: '', showMinutes: '30' });
/** @type {import('vue').Ref<Record<string, string>>} */
const errors = ref({});
const busy = ref(false);
const groupOptions = computed(() => [
  { value: '', label: 'Everyone' },
  ...props.runGroups.map((g) => ({ value: String(g.id), label: g.name })),
]);
const SHOW_OPTIONS = [
  { value: '30', label: '30 minutes' },
  { value: '120', label: '2 hours' },
  { value: '720', label: 'All day' },
];

/** @param {unknown} err */
function showError(err) {
  if (err instanceof ApiError && err.fields) errors.value = err.fields;
  else toasts.error(err);
}

async function send() {
  busy.value = true;
  errors.value = {};
  try {
    await api.createAnnouncement(props.eventId, {
      text: form.text,
      runGroupId: form.runGroupId === '' ? null : Number(form.runGroupId),
      showMinutes: Number(form.showMinutes),
    });
    form.text = '';
    toasts.success('Announced');
  } catch (err) {
    showError(err);
  } finally {
    busy.value = false;
  }
}

/** @param {import('../api/announcements.js').Announcement} a */
async function remove(a) {
  const ok = await confirm.ask({
    title: 'Remove this announcement?',
    message: `“${a.text}” goes from every screen.`,
    confirmLabel: 'Remove',
  });
  if (!ok) return;
  try {
    await api.deleteAnnouncement(a.id);
  } catch (err) {
    toasts.error(err);
  }
}

/** @param {number} at */
const timeText = (at) => new Date(at).toLocaleTimeString(undefined, { timeStyle: 'short' });
</script>

<template>
  <section v-if="canPost || items.length > 0" class="card stack" aria-labelledby="announcements-title" data-testid="announcements-card">
    <h2 id="announcements-title">Announcements</h2>
    <form v-if="canPost" class="form" novalidate @submit.prevent="send">
      <FormField v-model="form.text" label="Message" hint="Shows on every screen of this event, and on live.axti.me if it’s published there." :error="errors.text" />
      <SelectField v-model="form.runGroupId" label="For" :options="groupOptions" :error="errors.runGroupId" />
      <SelectField v-model="form.showMinutes" label="Show it for" :options="SHOW_OPTIONS" :error="errors.showMinutes" />
      <button class="btn btn-primary" type="submit" :disabled="busy || !form.text.trim()">Announce</button>
    </form>
    <ul v-if="items.length > 0" class="list">
      <li v-for="a in items" :key="a.id">
        <p class="message">{{ a.text }}</p>
        <p class="muted small"><RunGroupBadge v-if="a.runGroup" :group="a.runGroup" /><template v-else>Everyone</template> · {{ timeText(a.at) }}</p>
        <button v-if="canPost" class="btn" type="button" :aria-label="`Remove: ${a.text}`" @click="remove(a)">Remove</button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
h2 {
  margin: 0;
  font-size: var(--font-size-3);
}
.form {
  display: grid;
  gap: var(--space-2);
}
.form .btn {
  justify-self: start;
}
.list {
  display: grid;
  gap: var(--space-3);
  padding: 0;
  margin: 0;
  list-style: none;
}
.message {
  overflow-wrap: anywhere;
}
.small {
  font-size: var(--font-size-1);
}
</style>
