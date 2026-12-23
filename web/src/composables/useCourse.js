// SPDX-License-Identifier: AGPL-3.0-only
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { QUEUE_MESSAGES } from '../carQueuer.js';
import { EVENTS } from '../realtime/socket.js';
import { joinStream } from '../realtime/stream.js';
import { CHRONO_MESSAGES } from '../timeKeeper.js';

/** @typedef {import('../displays.js').CourseStart} CourseStart */
/** @typedef {import('../displays.js').QueueItem} QueueItem */

/**
 * Who is queued and on course for an event, live from the public `queue` and `chrono` streams
 * (P6.3, P6.4). `offset` is the server's clock minus this device's, from each chrono message,
 * so running clocks count from the server's start time.
 * @param {import('vue').Ref<number | null>} eventId
 * @param {{ onError?: (code: string) => void }} [options]
 */
export function useCourse(eventId, { onError } = {}) {
  /** @type {import('vue').Ref<QueueItem[]>} */
  const queue = ref([]);
  /** @type {import('vue').Ref<CourseStart[]>} */
  const starts = ref([]);
  const offset = ref(0);
  const queueLive = ref(false);
  const courseLive = ref(false);
  /** Whether both streams have sent their first copy. */
  const live = computed(() => queueLive.value && courseLive.value);
  /** @type {(() => void)[]} */
  let leaves = [];

  /** @param {{ onCourse: CourseStart[], serverTime: number }} m */
  function onChrono(m) {
    starts.value = m.onCourse;
    courseLive.value = true;
    offset.value = m.serverTime - Date.now();
  }

  watch(
    eventId,
    (id) => {
      for (const leave of leaves) leave();
      leaves = [];
      queue.value = [];
      starts.value = [];
      queueLive.value = false;
      courseLive.value = false;
      if (id === null) return;
      leaves = [
        joinStream(id, 'queue', EVENTS.QUEUE_INIT, QUEUE_MESSAGES, {
          onInit: (s) => {
            queue.value = s.items;
            queueLive.value = true;
          },
          onMessage: (_name, m) => {
            queue.value = m.items;
          },
          onError: (code) => onError?.(code),
        }),
        joinStream(id, 'chrono', EVENTS.CHRONO_STATE, CHRONO_MESSAGES, {
          onInit: onChrono,
          onMessage: (_name, m) => onChrono(m),
          onError: (code) => onError?.(code),
        }),
      ];
    },
    { immediate: true },
  );

  onBeforeUnmount(() => {
    for (const leave of leaves) leave();
  });

  return { queue, starts, offset, live };
}
