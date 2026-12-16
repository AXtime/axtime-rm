<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  An event's photos (phase-13 P13.5). Public: the approved photos, newest first, live as they
  are approved, a page at a time. Filter by car number (`?car=<entry id>` opens a car's photos,
  as the results page links them); a photo opens large, with arrows and swipes to the next.
-->
<script setup>
import { Camera, ImagePlus, Images, X } from '@lucide/vue';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import * as participantsApi from '../../api/participants.js';
import * as photosApi from '../../api/photos.js';
import EmptyState from '../../components/EmptyState.vue';
import PageHeader from '../../components/PageHeader.vue';
import PhotoViewer from '../../components/PhotoViewer.vue';
import SearchField from '../../components/SearchField.vue';
import { useEventPage } from '../../composables/useEventPage.js';
import { useOpenPhoto } from '../../composables/useOpenPhoto.js';
import { usePhotoStream } from '../../composables/usePhotoStream.js';
import { appendPhotos, carsMatching } from '../../photoUploads.js';

const route = useRoute();
const router = useRouter();
const { club, event, eventId, loading, error } = useEventPage();
const live = usePhotoStream(
  computed(() => (club.value?.photosEnabled ? (event.value?.id ?? null) : null)),
  'public',
  { onChange: keepInStep },
);

/**
 * Older pages and a car's photos follow the live changes too: a photo hidden or edited while
 * they show it is taken away or updated; after a fresh snapshot the older pages start again.
 * @param {{ upsert?: import('../../api/photos.js').EventPhoto, removeId?: number, reset?: true }} change
 */
function keepInStep(change) {
  if (change.reset) {
    older.value = [];
    olderCursor.value = null;
    olderMore.value = true;
    // A car's list may have missed changes too: load it again from the start.
    if (carId.value !== null) {
      carPhotos.value = [];
      carCursor.value = null;
      carMore.value = false;
      loadCar();
    }
    return;
  }
  const id = change.upsert?.id ?? change.removeId;
  /** @param {import('../../api/photos.js').EventPhoto[]} list */
  const apply = (list) =>
    change.upsert
      ? list.map((p) => (p.id === id ? /** @type {any} */ (change.upsert) : p))
      : list.filter((p) => p.id !== id);
  older.value = apply(older.value);
  carPhotos.value = apply(carPhotos.value);
  // A car's newly approved photo joins its list.
  if (change.upsert && carId.value !== null && change.upsert.cars.some((c) => c.participantId === carId.value)) {
    carPhotos.value = appendPhotos(carPhotos.value, [change.upsert]);
  } else if (change.upsert && carId.value !== null) {
    carPhotos.value = carPhotos.value.filter((p) => p.id !== id);
  }
}

/** @type {import('vue').Ref<{ id: number, carNumber: string, className: string }[]>} */
const entries = ref([]);
/** The car list arrived, so "no car with that number" is true and not just "not loaded yet". */
const entriesLoaded = ref(false);
const typed = ref('');
const matches = computed(() => carsMatching(entries.value, typed.value));

/** The car filter, from the address so a link opens it. */
const carId = computed(() => {
  const n = Number(route.query.car);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
});
const car = computed(() => entries.value.find((e) => e.id === carId.value) ?? null);

/** A car's photos come from the API (they may be anywhere in the event's pages). */
/** @type {import('vue').Ref<import('../../api/photos.js').EventPhoto[]>} */
const carPhotos = ref([]);
const carMore = ref(false);
/** Where the next page of a car's photos starts (the oldest id the server sent). */
/** @type {import('vue').Ref<number | null>} */
const carCursor = ref(null);
/** Older pages of the whole gallery, below the live newest page. */
/** @type {import('vue').Ref<import('../../api/photos.js').EventPhoto[]>} */
const older = ref([]);
const olderMore = ref(true);
/** @type {import('vue').Ref<number | null>} */
const olderCursor = ref(null);
const busy = ref(false);
const loadError = ref('');

const shown = computed(() => {
  if (carId.value !== null) return carPhotos.value;
  return appendPhotos(live.items.value, older.value);
});
const hasMore = computed(() =>
  carId.value !== null
    ? carMore.value
    : olderCursor.value === null
      ? live.more.value
      : olderMore.value,
);
/** "12 photos", "3 photos of #42 SS": what's on the page now (older pages load on demand). */
const countText = computed(() => {
  const n = shown.value.length;
  const photos = `${n} ${n === 1 ? 'photo' : 'photos'}`;
  if (carId.value !== null) return car.value ? `${photos} of #${car.value.carNumber}` : photos;
  return hasMore.value ? `Newest ${photos}` : photos;
});
/** A typed number that matches no car, so the box says so instead of doing nothing. */
const noMatch = computed(
  () => entriesLoaded.value && typed.value.trim() !== '' && matches.value.length === 0,
);
/** How many car tags a tile shows before "+N" (a group shot can have many). */
const TILE_TAGS = 3;

/** @param {import('../../api/photos.js').EventPhoto} p */
function tileLabel(p) {
  const cars = p.cars.map((c) => `#${c.carNumber}`).join(' ');
  return p.caption || (cars ? `Photo of ${cars}` : 'Photo');
}

// The photo shown large, in the address, so Back closes it.
const viewing = useOpenPhoto();

async function loadCar() {
  const wanted = carId.value;
  if (wanted === null || !eventId.value) return;
  busy.value = true;
  try {
    const page = await photosApi.galleryPage(eventId.value, { car: wanted });
    // Another car was picked while this one loaded.
    if (carId.value !== wanted) return;
    carPhotos.value = page.items;
    carMore.value = page.more;
    carCursor.value = page.items.at(-1)?.id ?? null;
    loadError.value = '';
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

async function loadMore() {
  // From the oldest photo the server sent, not the last one shown: a photo approved late keeps
  // its (low) id and would skip the pages between.
  const wanted = carId.value;
  const before = wanted !== null ? carCursor.value : (olderCursor.value ?? live.cursor.value);
  if (before === null || !eventId.value || busy.value) return;
  busy.value = true;
  try {
    const page = await photosApi.galleryPage(eventId.value, {
      before,
      car: wanted ?? undefined,
    });
    if (carId.value !== wanted) return;
    if (wanted !== null) {
      carPhotos.value = appendPhotos(carPhotos.value, page.items);
      carMore.value = page.more;
      carCursor.value = page.items.at(-1)?.id ?? carCursor.value;
    } else {
      older.value = appendPhotos(older.value, page.items);
      olderMore.value = page.more;
      olderCursor.value = page.items.at(-1)?.id ?? olderCursor.value;
    }
    loadError.value = '';
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

/** @param {number | null} id */
function filterBy(id) {
  typed.value = '';
  router.replace({ query: id === null ? {} : { car: String(id) } });
}

watch(
  eventId,
  async (id) => {
    if (!id) return;
    try {
      entriesLoaded.value = false;
      entries.value = (await participantsApi.listParticipants(id)).items;
      entriesLoaded.value = true;
    } catch {
      // Filtering by car is optional.
    }
  },
  { immediate: true },
);
watch([carId, eventId], loadCar, { immediate: true });
</script>

<template>
  <section class="stack">
    <p v-if="error || loadError || live.error.value" class="alert" role="alert">
      {{ error || loadError || live.error.value }}
    </p>
    <p v-if="loading" class="muted">Loading…</p>
    <EmptyState v-else-if="!event" title="No event here" text="This event doesn’t exist or was deleted." />
    <EmptyState v-else-if="!club?.photosEnabled" title="No photos" text="This club isn’t showing photos." />

    <template v-else>
      <PageHeader
        title="Photos"
        :back="club ? `/c/${club.shortName}/events/${event.id}` : ''"
        :back-label="event.name"
      >
        <template #actions>
          <RouterLink class="btn btn-primary" :to="`/c/${club.shortName}/events/${event.id}/photos/upload`">
            <ImagePlus :size="18" aria-hidden="true" /> Send photos
          </RouterLink>
        </template>
      </PageHeader>

      <search class="gallery-tools" aria-label="Find a car's photos">
        <div class="gallery-find">
          <template v-if="carId !== null">
            <span class="car-chip" data-testid="photo-filter">
              <Camera :size="16" aria-hidden="true" />
              {{ car ? `#${car.carNumber} ${car.className}` : 'One car' }}
              <button class="icon-btn" type="button" aria-label="Show every photo" @click="filterBy(null)">
                <X :size="16" aria-hidden="true" />
              </button>
            </span>
          </template>
          <template v-else>
            <SearchField
              v-model="typed"
              class="gallery-search"
              label="Car number"
              placeholder="Car number"
              inputmode="numeric"
              @keydown.enter="matches.length === 1 && filterBy(matches[0].id)"
            />
            <button v-for="m in matches" :key="m.id" class="btn" type="button" @click="filterBy(m.id)">
              {{ m.carNumber }} · {{ m.className }}
            </button>
            <span v-if="noMatch" class="muted">No car #{{ typed.trim() }} at this event.</span>
          </template>
        </div>
        <p v-if="shown.length > 0" class="muted gallery-count" data-testid="gallery-count">{{ countText }}</p>
      </search>

      <p v-if="!live.loaded.value && carId === null" class="muted">Loading…</p>
      <EmptyState
        v-else-if="shown.length === 0 && !busy"
        :icon="Images"
        :title="carId !== null ? 'No photos of this car yet' : 'No photos yet'"
        :text="
          carId !== null
            ? 'Photos tagged with this car show here once they are approved.'
            : 'Took pictures today? Send them with Send photos. They show here once they are approved.'
        "
      >
        <button v-if="carId !== null" class="btn" type="button" @click="filterBy(null)">Show every photo</button>
      </EmptyState>
      <ul v-else class="grid" data-testid="gallery">
        <li v-for="p in shown" :key="p.id">
          <button class="tile" type="button" :aria-label="tileLabel(p)" @click="viewing = p.id">
            <img :src="photosApi.photoUrl(p.id, 'thumb')" alt="" loading="lazy" decoding="async" />
            <span v-if="p.cars.length > 0" class="tile-tags" aria-hidden="true">
              <span v-for="c in p.cars.slice(0, TILE_TAGS)" :key="c.participantId" class="tile-tag">#{{ c.carNumber }}</span>
              <span v-if="p.cars.length > TILE_TAGS" class="tile-tag">+{{ p.cars.length - TILE_TAGS }}</span>
            </span>
            <span v-if="p.caption || p.credit" class="tile-caption" aria-hidden="true">
              <span v-if="p.caption" class="tile-caption-text">{{ p.caption }}</span>
              <span v-if="p.credit" class="tile-credit">Photo: {{ p.credit }}</span>
            </span>
          </button>
        </li>
      </ul>
      <div v-if="hasMore" class="gallery-more">
        <button class="btn" type="button" :disabled="busy" @click="loadMore">
          {{ busy ? 'Loading…' : 'Show older photos' }}
        </button>
      </div>

      <PhotoViewer v-model:photo-id="viewing" :photos="shown" />
    </template>
  </section>
</template>

<style scoped>
/* Search on the left, the count on the right; they stack on a phone. */
.gallery-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-4);
  padding: var(--space-3);
  border: var(--border-width) solid var(--color-border);
  border-radius: var(--radius-3);
  background: var(--color-surface);
}
.gallery-find {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.gallery-search {
  width: 14rem;
  max-width: 100%;
}
.gallery-count {
  margin: 0;
  font-variant-numeric: tabular-nums;
}
.car-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--tap-target);
  padding-inline: var(--space-3) var(--space-1);
  border: var(--border-width) solid var(--color-accent);
  border-radius: var(--radius-pill);
  background: var(--color-accent-soft);
  font-weight: 600;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(var(--photo-tile-min), 1fr));
  gap: var(--space-2);
  /* Only the sides and bottom: the page's .stack spaces it from the search bar above. */
  margin-inline: 0;
  margin-bottom: 0;
  padding: 0;
  list-style: none;
}
@media (min-width: 60rem) {
  .grid {
    grid-template-columns: repeat(auto-fill, minmax(var(--photo-tile-min-wide), 1fr));
    gap: var(--space-3);
  }
}
.tile {
  position: relative;
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: var(--color-surface-2);
  border-radius: var(--radius-2);
  overflow: hidden;
  cursor: pointer;
  color: var(--color-photo-label);
}
.tile:focus-visible {
  outline: var(--focus-width) solid var(--color-focus);
  outline-offset: 2px;
}
.tile img {
  display: block;
  width: 100%;
  aspect-ratio: 4 / 3;
  object-fit: cover;
  transition: transform 0.2s ease;
}
@media (hover: hover) {
  .tile:hover img {
    transform: scale(1.04);
  }
}
@media (prefers-reduced-motion: reduce) {
  .tile img {
    transition: none;
  }
}
/* Car numbers sit on the photo's top corner, readable on any picture. */
.tile-tags {
  position: absolute;
  top: var(--space-2);
  left: var(--space-2);
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}
.tile-tag {
  padding: 0 var(--space-2);
  border-radius: var(--radius-pill);
  background: var(--color-photo-tag);
  font-size: var(--font-size-0);
  font-weight: 700;
  line-height: var(--line-height);
  font-variant-numeric: tabular-nums;
}
.tile-caption {
  position: absolute;
  inset: auto 0 0;
  display: grid;
  padding: var(--space-5) var(--space-2) var(--space-2);
  background: linear-gradient(to top, var(--color-photo-scrim), transparent);
  font-size: var(--font-size-0);
  text-align: left;
}
.tile-caption-text,
.tile-credit {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.tile-caption-text {
  font-size: var(--font-size-1);
  font-weight: 600;
}
.tile-credit {
  opacity: 0.85;
}
.gallery-more {
  display: flex;
  justify-content: center;
}
</style>
