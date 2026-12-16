// SPDX-License-Identifier: AGPL-3.0-only
import { computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

/**
 * The photo shown large on a photos page, kept in the address as `?photo=<id>`. Opening a photo
 * adds a history entry, so a phone's Back button (or the back swipe) closes the viewer instead of
 * leaving the page; moving to the next photo replaces it, and closing goes back to where the
 * viewer was opened from. A link with `?photo=` opens that photo.
 * @returns {import('vue').WritableComputedRef<number | null>}
 */
export function useOpenPhoto() {
  const route = useRoute();
  const router = useRouter();
  /** Whether the open photo's history entry is one this page added (so Back removes it). */
  let pushed = false;

  const current = computed(() => {
    const n = Number(route.query.photo);
    return Number.isInteger(n) && n > 0 ? n : null;
  });
  // Back pressed, or the query changed some other way: the entry is gone.
  watch(current, (id) => {
    if (id === null) pushed = false;
  });

  return computed({
    get: () => current.value,
    set: (id) => {
      if (id === current.value) return;
      const { photo: _photo, ...rest } = route.query;
      if (id === null) {
        if (pushed) {
          pushed = false;
          router.back();
        } else {
          router.replace({ query: rest });
        }
      } else if (current.value === null) {
        pushed = true;
        router.push({ query: { ...rest, photo: String(id) } });
      } else {
        router.replace({ query: { ...rest, photo: String(id) } });
      }
    },
  });
}
