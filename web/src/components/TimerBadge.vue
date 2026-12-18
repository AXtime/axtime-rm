<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup>
import { Timer, TimerOff } from '@lucide/vue';
import { computed } from 'vue';
import { headerTimer } from '../hardware.js';
import { useTimerStatus } from '../realtime/socket.js';
import StatusPill from './StatusPill.vue';

// The timing hardware beside Wi-Fi, so everyone at the event sees when the timer drops out.
// Hidden when timing hardware is off, or while RM can't be reached (its state is unknown then).
const timer = useTimerStatus();
const view = computed(() => headerTimer(timer.value));
</script>

<template>
  <StatusPill
    v-if="view && timer"
    :icon="view.working ? Timer : TimerOff"
    :label="view.label"
    :tone="view.tone"
    data-testid="timer-status"
    :data-state="timer.state"
  />
</template>
