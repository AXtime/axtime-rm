<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The timer-gap notice on the Time Keeper (phase 12, P12.10): after a takeover or a USB restore,
     the cars that were on course or next when the timer cable moved to this computer. A car may
     have finished while nothing was timing, with its time on the timer console. Each one gets
     Enter time, Give a rerun or It's fine; a car the timer finishes after the switch drops off by
     itself. -->
<script setup>
import { TimerOff } from '@lucide/vue';
import { ref, watch } from 'vue';
import * as timingApi from '../api/timing.js';
import { useToastsStore } from '../stores/toasts.js';
import { parseTime } from '../timeKeeper.js';

const props = defineProps({
  eventId: { type: Number, required: true },
  /** Changes whenever the queue does, so cars finished meanwhile drop off. */
  queueKey: { type: [String, Number], default: '' },
  disabled: { type: Boolean, default: false },
});

const toasts = useToastsStore();
/** @type {import('vue').Ref<import('../api/timing.js').TimerGap | null>} */
const gap = ref(null);
/** The run whose time is being typed, and the text. */
const typing = ref(/** @type {number | null} */ (null));
const text = ref('');
const busy = ref(false);
const problem = ref('');

async function load() {
  try {
    gap.value = (await timingApi.getTimerGap(props.eventId)).gap;
  } catch {
    // Not a reason to stop the Time Keeper: the notice comes back with the next queue change.
  }
}
watch(() => [props.eventId, props.queueKey], load, { immediate: true });

/** @param {number} at */
const clockTime = (at) =>
  new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });

/** @param {import('../api/timing.js').TimerGapCar} car */
const carName = (car) =>
  car.driver
    ? `#${car.driver.carNumber} ${car.driver.firstName} ${car.driver.lastName}`.trim()
    : `Run ${car.runNumber}`;

/** @param {import('../api/timing.js').TimerGapCar} car */
function enterTime(car) {
  typing.value = car.runId;
  text.value = '';
  problem.value = '';
}

/**
 * @param {import('../api/timing.js').TimerGapCar} car
 * @param {{ action: 'time', rawMs: number } | { action: 'rerun' | 'fine' }} body
 * @param {string} done
 */
async function settle(car, body, done) {
  busy.value = true;
  problem.value = '';
  try {
    await timingApi.settleTimerGap(car.runId, body);
    typing.value = null;
    toasts.success(`${carName(car)}: ${done}`);
    await load();
  } catch (err) {
    problem.value = /** @type {Error} */ (err).message;
  } finally {
    busy.value = false;
  }
}

/** @param {import('../api/timing.js').TimerGapCar} car */
function saveTime(car) {
  const rawMs = parseTime(text.value);
  if (rawMs === null) {
    problem.value = 'Type the time as seconds, like 45.123, or 1:02.5.';
    return;
  }
  settle(car, { action: 'time', rawMs }, 'time entered');
}
</script>

<template>
  <section v-if="gap" class="gap-notice" role="status" aria-labelledby="gap-title" data-testid="timer-gap">
    <h2 id="gap-title" class="gap-title">
      <TimerOff :size="18" aria-hidden="true" />
      Check these cars against the timer console
    </h2>
    <p class="gap-text">
      Nothing was timed while the timer moved to this computer
      ({{ gap.reason === 'took-over' ? 'took over' : 'restored from the USB backup' }} at
      {{ clockTime(gap.at) }}). A car that finished then has its time on the timer console only.
      A car still on course finishes as usual.
    </p>
    <ul class="gap-cars">
      <li v-for="car in gap.cars" :key="car.runId" class="gap-car" :data-testid="`timer-gap-${car.runId}`">
        <span class="gap-car-name">
          <strong>{{ carName(car) }}</strong>
          <span class="muted">{{ car.driver ? ` ${car.driver.className}` : '' }} · {{ car.onCourse ? 'was on course' : 'was next to start' }}</span>
        </span>
        <form v-if="typing === car.runId" class="gap-time" @submit.prevent="saveTime(car)">
          <label class="visually-hidden" :for="`gap-time-${car.runId}`">Time for {{ carName(car) }}</label>
          <input
            :id="`gap-time-${car.runId}`"
            v-model="text"
            class="gap-input"
            inputmode="decimal"
            autocomplete="off"
            placeholder="45.123"
            data-testid="timer-gap-time"
          />
          <button class="btn btn-small btn-primary" type="submit" :disabled="busy || disabled">Save</button>
          <button class="btn btn-small btn-quiet" type="button" :disabled="busy" @click="typing = null">Cancel</button>
        </form>
        <span v-else class="gap-actions">
          <button class="btn btn-small" type="button" :disabled="busy || disabled" data-testid="timer-gap-enter" @click="enterTime(car)">Enter time</button>
          <button class="btn btn-small" type="button" :disabled="busy || disabled" data-testid="timer-gap-rerun" @click="settle(car, { action: 'rerun' }, 'rerun given')">Give a rerun</button>
          <button class="btn btn-small btn-quiet" type="button" :disabled="busy || disabled" data-testid="timer-gap-fine" @click="settle(car, { action: 'fine' }, 'nothing changed')">It’s fine</button>
        </span>
      </li>
    </ul>
    <p v-if="problem" class="gap-problem" role="alert">{{ problem }}</p>
  </section>
</template>

<style scoped>
.gap-notice {
  margin: 0 0 var(--space-3);
  padding: var(--space-3) var(--space-4);
  background: var(--color-warn-soft);
  border: var(--border-width) solid var(--color-warn);
  border-radius: var(--radius-2);
}
.gap-title {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0 0 var(--space-1);
  font-size: var(--font-size-2);
}
.gap-text {
  margin: 0 0 var(--space-2);
  font-size: var(--font-size-1);
}
.gap-cars {
  display: grid;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.gap-car {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.gap-actions,
.gap-time {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.gap-input {
  width: 8rem;
}
.gap-problem {
  margin: var(--space-2) 0 0;
  color: var(--color-danger);
  font-size: var(--font-size-1);
}
</style>
