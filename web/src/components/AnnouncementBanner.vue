<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  What the Time Keeper or an admin just announced (iOS plan A6), on top of every screen of the
  event until its time is up or someone closes it here. `on-display` is the timer display's: big,
  and nobody stands at a TV to close it.
-->
<script setup>
import { Megaphone, X } from '@lucide/vue';
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import {
  announcementKey,
  closeAnnouncement,
  currentAnnouncements,
  loadClosed,
} from '../announcements.js';
import { useAnnouncements } from '../composables/useAnnouncements.js';
import { useNow } from '../composables/useNow.js';
import RunGroupBadge from './RunGroupBadge.vue';

const props = defineProps({ onDisplay: { type: Boolean, default: false } });

const route = useRoute();
const eventId = computed(() => {
  const id = /^\/c\/[^/]+\/events\/(\d+)(\/|$)/.exec(route.path)?.[1];
  return id === undefined ? null : Number(id);
});
const { items, offset } = useAnnouncements(eventId);
const now = useNow(5000);
const storage = typeof localStorage === 'undefined' ? null : localStorage;
const closed = ref(loadClosed(storage));
const shown = computed(() =>
  currentAnnouncements(
    items.value,
    now.value + offset.value,
    props.onDisplay ? new Set() : closed.value,
  ),
);

/** @param {import('../api/announcements.js').Announcement} a */
function close(a) {
  closed.value = closeAnnouncement(storage, closed.value, a);
}
</script>

<template>
  <div class="announcements" :class="{ 'on-display': onDisplay }" role="status" data-testid="announcements">
    <p v-for="a in shown" :key="announcementKey(a)" class="announcement">
      <Megaphone :size="onDisplay ? 32 : 18" aria-hidden="true" />
      <span class="text"><RunGroupBadge v-if="a.runGroup" :group="a.runGroup" class="to" />{{ a.text }}</span>
      <button v-if="!onDisplay" class="icon-btn" type="button" aria-label="Close announcement" @click="close(a)">
        <X :size="18" aria-hidden="true" />
      </button>
    </p>
  </div>
</template>

<style scoped>
.announcement {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  padding: var(--space-2) var(--space-4);
  color: var(--color-text);
  background: var(--color-accent-soft);
  border-bottom: var(--border-width) solid var(--color-accent);
}
.announcement svg {
  flex: none;
}
.text {
  flex: 1;
  min-width: 0;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.to {
  margin-right: var(--space-2);
  vertical-align: bottom;
}
.on-display .announcement {
  font-size: var(--font-size-5);
}
@media print {
  .announcements {
    display: none;
  }
}
</style>
