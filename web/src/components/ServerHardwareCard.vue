<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Timing hardware on Server settings (its Timer page): the serial port, speed and interface are this computer's,
     so they can be set up here before race day. The live status, the timer log, the course fixes
     and the recordings stay on the event's Hardware page. -->
<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { ApiError } from '../api/client.js';
import * as hardwareApi from '../api/hardware.js';
import { stateLabel } from '../hardware.js';
import HardwareConnectionForm from './HardwareConnectionForm.vue';

/** @type {import('vue').Ref<import('../api/hardware.js').HardwareReply | null>} */
const reply = ref(null);
const problem = ref('');
const notAllowed = ref(false);
const status = computed(() => reply.value?.status ?? null);
const live = computed(() => reply.value?.live ?? null);
const state = computed(() => (status.value ? stateLabel(status.value.state) : null));
const hardwarePage = computed(() =>
  live.value?.clubShort ? `/c/${live.value.clubShort}/events/${live.value.id}/hardware` : '',
);

/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer;
let stopped = false;

async function refresh() {
  try {
    reply.value = await hardwareApi.getHardware();
    problem.value = '';
    notAllowed.value = false;
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) {
      reply.value = null;
      notAllowed.value = true;
    } else {
      problem.value = err instanceof Error ? err.message : String(err);
    }
  }
}

// The state changes by itself after a save (connecting, then connected or why not), so it is
// read again every few seconds while the page is open and visible.
function poll() {
  if (stopped) return;
  timer = setTimeout(async () => {
    if (document.visibilityState === 'visible') await refresh();
    poll();
  }, 3000);
}

onMounted(async () => {
  await refresh();
  poll();
});
onBeforeUnmount(() => {
  stopped = true;
  clearTimeout(timer);
});
</script>

<template>
  <section v-if="notAllowed" class="card stack" data-testid="server-hardware">
    <h2 class="card-title">Connection</h2>
    <p class="muted" data-testid="server-hardware-locked">
      An event is live, so the timer belongs to that event's club right now: its staff change the
      timer on the event's Hardware page.
    </p>
  </section>
  <p v-else-if="problem && !status" class="alert" role="alert">{{ problem }}</p>
  <HardwareConnectionForm
    v-else-if="status && state"
    id="hardware"
    class="server-hw"
    :settings="status.settings"
    :number-of-splits="live ? live.numberOfSplits : null"
    data-testid="server-hardware"
    @saved="(next) => (reply = next)"
  >
    <template #title>Connection</template>
    <p v-if="problem" class="alert" role="alert" data-testid="server-hardware-problem">
      The timer's state can't be read right now, so what shows below may be out of date: {{ problem }}
    </p>
    <!-- Off needs no pill: the On/Off switch below already says so. -->
    <p v-if="status.state !== 'disabled'" class="hw-state" aria-live="polite">
      <span class="state-pill" :class="`tone-${state.tone}`" data-testid="server-hardware-state">{{ state.label }}</span>
      <span v-if="status.error">{{ status.error }}</span>
      <span v-else-if="status.garbled">
        The timer is sending data that can't be read: check the interface, the speed and the cable.
      </span>
    </p>
    <p v-if="live" class="muted">
      <strong>{{ live.name }}</strong> is live: saving here reconnects the timer during the event.
      <RouterLink v-if="hardwarePage" :to="hardwarePage">Open its Hardware page</RouterLink>
      for the timer log, course fixes and recordings.
    </p>
    <p v-else class="muted">
      The serial port and its speed belong to this computer, so the timer can be set up before race
      day. Once an event is live, its Hardware page shows what the timer sends.
    </p>
  </HardwareConnectionForm>
</template>

<style scoped>
/* As wide as the other cards on the page, with the fields kept to a readable width. */
.server-hw {
  max-width: none;
}
.server-hw > * {
  max-width: 40rem;
}
.card-title {
  font-size: var(--font-size-3);
}
.hw-state {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-3);
  align-items: center;
  overflow-wrap: anywhere;
}
.state-pill {
  display: inline-block;
  padding: var(--space-1) var(--space-3);
  border: var(--border-width) solid currentcolor;
  border-radius: var(--radius-pill);
  color: var(--color-text-muted);
  font-weight: 700;
}
.tone-ok {
  color: var(--color-ok);
}
.tone-warn {
  color: var(--color-warn);
}
.tone-bad {
  color: var(--color-danger);
}
</style>
