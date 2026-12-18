<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The red bar on the main computer's event role and admin screens when its backup computer
     stops answering (phase 12, P12.7; Chris, 2026-12-18: on all event role screens). Signed-in
     staff only: the main computer's backup health is for them. -->
<script setup>
import { CopyX } from '@lucide/vue';
import { computed, onBeforeUnmount, watch } from 'vue';
import { mainHealthLine } from '../backupComputer.js';
import { useAuthStore } from '../stores/auth.js';
import { useBackupComputerStore } from '../stores/backupComputer.js';

const auth = useAuthStore();
const backup = useBackupComputerStore();
/** @type {(() => void) | undefined} */
let stop;
watch(
  // Every signed-in screen checks, not only a paired one: pairing in another tab or on
  // another screen must bring the bar without a reload.
  () => auth.loggedIn,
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
  backup.role === 'primary' && backup.health?.state === 'lost-contact'
    ? mainHealthLine(backup.health)
    : null,
);
</script>

<template>
  <p v-if="line" class="backup-bar" role="alert" data-testid="backup-contact-bar">
    <CopyX :size="16" aria-hidden="true" />
    <span>
      {{ line.text }}{{ backup.peerName ? ` (${backup.peerName})` : '' }}. Check it is on and
      on this Wi-Fi.
      <RouterLink v-if="auth.can('backups.manage')" to="/server/backups">Backups</RouterLink>
    </span>
  </p>
</template>

<style scoped>
.backup-bar {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  padding: var(--space-1) var(--space-4);
  font-size: var(--font-size-1);
  color: var(--color-text);
  background: var(--color-danger-soft);
  border-bottom: var(--border-width) solid var(--color-danger);
}
.backup-bar svg {
  flex: none;
  color: var(--color-danger);
}
</style>
