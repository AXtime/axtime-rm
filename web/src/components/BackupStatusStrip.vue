<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- On a backup computer, over every page (phase 12, P12.7): what it is, how its copy is doing,
     and the switch between its read-only Time Keeper and the announcer for the live event. -->
<script setup>
import { CopyCheck } from '@lucide/vue';
import { computed, onBeforeUnmount, watch } from 'vue';
import { useRoute } from 'vue-router';
import { backupHealthLine, rememberBackupScreen } from '../backupComputer.js';
import { useBackupComputerStore } from '../stores/backupComputer.js';

const backup = useBackupComputerStore();
const route = useRoute();
/** @type {(() => void) | undefined} */
let stop;
// Follows the role, so a computer paired while this page is open starts checking too.
watch(
  () => backup.isBackup,
  (on) => {
    if (on && !stop) stop = backup.watch();
    if (!on && stop) {
      stop();
      stop = undefined;
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => stop?.());

const line = computed(() =>
  backupHealthLine(backup.health, backup.peerName ?? 'the main computer'),
);
const base = computed(() =>
  backup.liveEvent
    ? `/c/${backup.liveEvent.clubShort}/events/${backup.liveEvent.id}`
    : null,
);
const showing = computed(() => (route.name === 'event-announcer' ? 'announcer' : 'time-keeper'));
</script>

<template>
  <div
    v-if="backup.isBackup"
    class="backup-strip"
    :class="`backup-strip-${line.tone}`"
    role="status"
    data-testid="backup-strip"
  >
    <CopyCheck :size="18" aria-hidden="true" />
    <p class="backup-strip-text">
      <strong>Backup computer</strong>
      <span>{{ line.text }}</span>
      <span v-if="backup.liveEvent" class="backup-strip-event">· {{ backup.liveEvent.name }}</span>
    </p>
    <nav v-if="base" class="backup-strip-switch" aria-label="Backup screen">
      <RouterLink
        :to="`${base}/time-keeper`"
        :aria-current="showing === 'time-keeper' ? 'page' : undefined"
        @click="rememberBackupScreen('time-keeper')"
      >Time Keeper</RouterLink>
      <RouterLink
        :to="`${base}/announcer`"
        :aria-current="showing === 'announcer' ? 'page' : undefined"
        @click="rememberBackupScreen('announcer')"
      >Announcer</RouterLink>
    </nav>
  </div>
</template>

<style scoped>
.backup-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-3);
  padding: var(--space-1) var(--space-4);
  font-size: var(--font-size-1);
  background: var(--color-surface-2);
  border-bottom: var(--border-width) solid var(--color-border);
}
.backup-strip > svg {
  flex: none;
}
.backup-strip-ok > svg {
  color: var(--color-ok);
}
.backup-strip-info > svg,
.backup-strip-muted > svg {
  color: var(--color-text-muted);
}
.backup-strip-warn {
  background: var(--color-warn-soft);
}
.backup-strip-danger {
  background: var(--color-danger-soft);
  border-bottom-color: var(--color-danger);
}
.backup-strip-danger > svg {
  color: var(--color-danger);
}
.backup-strip-text {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin: 0;
  flex: 1 1 auto;
}
.backup-strip-event {
  color: var(--color-text-muted);
}
.backup-strip-switch {
  display: flex;
  gap: var(--space-1);
}
.backup-strip-switch a {
  padding: var(--space-1) var(--space-2);
  border: var(--border-width) solid var(--color-border);
  border-radius: var(--radius-pill);
  color: var(--color-text);
  text-decoration: none;
}
.backup-strip-switch a[aria-current='page'] {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-accent-text);
}
</style>
