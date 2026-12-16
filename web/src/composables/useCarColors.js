// SPDX-License-Identifier: AGPL-3.0-only
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { DEFAULT_CAR_COLORS } from '../../../server/src/domain/clubs/carColors.js';
import { useAuthStore } from '../stores/auth.js';
import { useClubsStore } from '../stores/clubs.js';

/**
 * The car colors of the club on screen (the one in the URL, else the logged-in user's club): what
 * car color pickers offer and the swatch shown beside a car. Uses the standard list until the
 * clubs have loaded, so a swatch never waits on the network.
 * @returns {import('vue').ComputedRef<import('../api/clubs.js').CarColor[]>}
 */
export function useCarColors() {
  const route = useRoute();
  const auth = useAuthStore();
  const clubs = useClubsStore();
  clubs.load().catch(() => {});
  return computed(() => {
    const short = route.params.clubShort;
    const club =
      typeof short === 'string'
        ? clubs.byShort(short)
        : auth.me.clubId != null
          ? clubs.byId(auth.me.clubId)
          : null;
    return club?.carColors ?? [...DEFAULT_CAR_COLORS];
  });
}
