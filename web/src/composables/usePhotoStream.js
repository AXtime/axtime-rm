// SPDX-License-Identifier: AGPL-3.0-only
import { onBeforeUnmount, ref, watch } from 'vue';
import { STREAMS } from '../../../server/src/realtime/events.js';
import { removePhotoFrom, upsertPhoto } from '../photoUploads.js';
import { EVENTS } from '../realtime/socket.js';
import { joinStream } from '../realtime/stream.js';

/** @typedef {import('../api/photos.js').EventPhoto} EventPhoto */

/**
 * An event's photos kept live (phase-13 P13.5): the public `photos` stream (approved photos, the
 * newest page; `more` says older ones can be fetched from before `cursor`) or the approvers'
 * `photo-review` stream (every finished photo).
 * @param {import('vue').Ref<number | null>} eventId
 * @param {'public' | 'review'} which
 * @param {{ onChange?: (change: { upsert?: EventPhoto, removeId?: number, reset?: true }) => void }} [options]
 *   Told of every change, so a page holding more photos (older pages, one car's) keeps them in
 *   step; `reset` after a fresh snapshot.
 */
export function usePhotoStream(eventId, which, { onChange } = {}) {
  /** @type {import('vue').Ref<EventPhoto[]>} */
  const items = ref([]);
  const more = ref(false);
  /** The oldest id of the snapshot's page: older pages are fetched from before it. */
  /** @type {import('vue').Ref<number | null>} */
  const cursor = ref(null);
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
      cursor.value = null;
      loaded.value = false;
      error.value = '';
      if (id === null) return;
      leave = joinStream(id, names.stream, names.init, [names.upsert, names.remove], {
        onInit: (snapshot) => {
          items.value = snapshot.items;
          more.value = Boolean(snapshot.more);
          cursor.value = snapshot.items.at(-1)?.id ?? null;
          loaded.value = true;
          error.value = '';
          onChange?.({ reset: true });
        },
        onMessage: (name, message) => {
          if (name === names.upsert) {
            items.value = upsertPhoto(items.value, message.photo);
            onChange?.({ upsert: message.photo });
          } else {
            items.value = removePhotoFrom(items.value, message.id);
            onChange?.({ removeId: message.id });
          }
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

  return { items, more, cursor, loaded, error };
}
