<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup>
import { RefreshCw, Wifi, WifiOff } from '@lucide/vue';
import { computed } from 'vue';
import { useConnectionStatus } from '../realtime/socket.js';
import StatusPill from './StatusPill.vue';

const { status } = useConnectionStatus();

const view = computed(
  () =>
    ({
      connected: { label: 'Connected', icon: Wifi, tone: 'ok' },
      reconnecting: { label: 'Reconnecting…', icon: RefreshCw, tone: 'warn' },
      offline: { label: 'Offline', icon: WifiOff, tone: 'bad' },
    })[status.value],
);
</script>

<template>
  <StatusPill
    :icon="view.icon"
    :label="view.label"
    :tone="view.tone"
    data-testid="connection"
    :data-status="status"
  />
</template>
