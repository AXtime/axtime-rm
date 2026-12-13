// SPDX-License-Identifier: AGPL-3.0-only
import { onBeforeUnmount, ref, watch } from 'vue';
import { STREAMS } from '../../../server/src/realtime/events.js';
import { removePhotoFrom, upsertPhoto } from '../photoUploads.js';
import { EVENTS } from '../realtime/socket.js';
import { joinStream } from '../realtime/stream.js';

/** @typedef {import('../api/photos.js').EventPhoto} EventPhoto */

/**
 * An event's photos kept live (phase-13 P13.5): the public `photos` stream (approved photos, the
 * newest page; `more` says older ones can be fetched) or the approvers' `photo-review` stream
 * (every finished photo).
 * @param {import('vue').Ref<number | null>} eventId
 * @param {'public' | 'review'} which
 */
export function usePhotoStream(eventId, which) {
  /** @type {import('vue').Ref<EventPhoto[]>} */
  const items = ref([]);
  const more = ref(false);
  const loaded = ref(false);
  const error = ref('');
  /** @type {(() => void) | null} */
  let leave = null;

  const names =
    which === 'public'
      ? {
          stream: STREAMS.PHOTOS,
          init: EVENTS.PHOTOS_INIT,
          upsert: EVENTS.PHOTOS_UPSERT,
          remove: EVENTS.PHOTOS_REMOVE,
        }
      : {
          stream: STREAMS.PHOTO_REVIEW,
          init: EVENTS.PHOTO_REVIEW_INIT,
          upsert: EVENTS.PHOTO_REVIEW_UPSERT,
          remove: EVENTS.PHOTO_REVIEW_REMOVE,
        };

  watch(
    eventId,
    (id) => {
      leave?.();
      leave = null;
      items.value = [];
      more.value = false;
      loaded.value = false;
      error.value = '';
      if (id === null) return;
      leave = joinStream(id, names.stream, names.init, [names.upsert, names.remove], {
        onInit: (snapshot) => {
          // A resync keeps older pages already loaded below the newest one.
          const older = items.value.filter(
            (p) => snapshot.items.length > 0 && p.id < snapshot.items.at(-1).id,
          );
          items.value = [...snapshot.items, ...older];
          if (older.length === 0) more.value = Boolean(snapshot.more);
          loaded.value = true;
          error.value = '';
        },
        onMessage: (name, message) => {
          if (name === names.upsert) items.value = upsertPhoto(items.value, message.photo);
          else items.value = removePhotoFrom(items.value, message.id);
        },
        onError: (code) => {
          error.value =
            code === 'forbidden' || code === 'unauthorized'
              ? 'You don’t have permission to see these photos.'
              : 'Couldn’t load the photos. Retrying when the connection is back.';
        },
      });
    },
    { immediate: true },
  );

  onBeforeUnmount(() => leave?.());

  return { items, more, loaded, error };
}
