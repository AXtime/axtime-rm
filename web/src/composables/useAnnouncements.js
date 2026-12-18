// SPDX-License-Identifier: AGPL-3.0-only
import { onBeforeUnmount, ref, watch } from 'vue';
import { STREAMS } from '../../../server/src/realtime/events.js';
import { EVENTS } from '../realtime/socket.js';
import { joinStream } from '../realtime/stream.js';

/**
 * An event's announcements, newest first, live from the public `announcements` stream (iOS plan
 * A6). `offset` is the server's clock minus this device's.
 * @param {import('vue').Ref<number | null>} eventId
 */
export function useAnnouncements(eventId) {
  /** @type {import('vue').Ref<import('../api/announcements.js').Announcement[]>} */
  const items = ref([]);
  const offset = ref(0);
  /** @type {(() => void) | null} */
  let leave = null;

  /** @param {any} message */
  function take(message) {
    items.value = message.items;
    offset.value = message.serverTime - Date.now();
  }

  watch(
    eventId,
    (id) => {
      leave?.();
      leave = null;
      items.value = [];
      if (id === null) return;
      leave = joinStream(
        id,
        STREAMS.ANNOUNCEMENTS,
        EVENTS.ANNOUNCEMENTS_INIT,
        [EVENTS.ANNOUNCEMENTS_UPDATE],
        { onInit: take, onMessage: (_name, message) => take(message) },
      );
    },
    { immediate: true },
  );
  onBeforeUnmount(() => leave?.());

  return { items, offset };
}
