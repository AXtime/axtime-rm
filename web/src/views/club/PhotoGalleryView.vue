<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  An event's photos (phase-13 P13.5). Public: the approved photos, newest first, live as they
  are approved, a page at a time. Filter by car number (`?car=<entry id>` opens a car's photos,
  as the results page links them); a photo opens large, with arrows and swipes to the next.
-->
<script setup>
import { ImagePlus, X } from '@lucide/vue';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import * as participantsApi from '../../api/participants.js';
import * as photosApi from '../../api/photos.js';
import EmptyState from '../../components/EmptyState.vue';
import PageHeader from '../../components/PageHeader.vue';
import PhotoViewer from '../../components/PhotoViewer.vue';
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
      entries.value = (await participantsApi.listParticipants(id)).items;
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
          <RouterLink class="btn" :to="`/c/${club.shortName}/events/${event.id}/photos/upload`">
            <ImagePlus :size="18" aria-hidden="true" /> Send photos
          </RouterLink>
        </template>
      </PageHeader>

      <div class="filter">
        <template v-if="carId !== null">
          <span class="chip" data-testid="photo-filter">
            {{ car ? `#${car.carNumber} ${car.className}` : 'One car' }}
            <button class="icon-btn" type="button" aria-label="Show every photo" @click="filterBy(null)">
              <X :size="16" aria-hidden="true" />
            </button>
          </span>
        </template>
        <template v-else>
          <label for="gallery-car">Car number</label>
          <input id="gallery-car" v-model="typed" inputmode="numeric" autocomplete="off" />
          <button v-for="m in matches" :key="m.id" class="btn" type="button" @click="filterBy(m.id)">
            {{ m.carNumber }} · {{ m.className }}
          </button>
        </template>
      </div>

      <p v-if="!live.loaded.value && carId === null" class="muted">Loading…</p>
      <EmptyState
        v-else-if="shown.length === 0 && !busy"
        :title="carId !== null ? 'No photos of this car yet' : 'No photos yet'"
        text="Photos show here once they are approved."
      />
      <ul v-else class="grid" data-testid="gallery">
        <li v-for="p in shown" :key="p.id">
          <button class="tile" type="button" :aria-label="p.caption || `Photo ${p.cars.map((c) => `#${c.carNumber}`).join(' ')}`" @click="viewing = p.id">
            <img :src="photosApi.photoUrl(p.id, 'thumb')" alt="" loading="lazy" decoding="async" />
          </button>
        </li>
      </ul>
      <div v-if="hasMore" class="form-actions">
        <button class="btn" type="button" :disabled="busy" @click="loadMore">
          {{ busy ? 'Loading…' : 'Show older photos' }}
        </button>
      </div>

      <PhotoViewer v-model:photo-id="viewing" :photos="shown" />
    </template>
  </section>
</template>

<style scoped>
.filter {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.filter label {
  font-weight: 600;
}
.filter input {
  width: 8rem;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-1) var(--space-2);
  border: var(--border-width) solid var(--color-border);
  border-radius: var(--radius-2);
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(var(--photo-thumb-size), 1fr));
  gap: var(--space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}
.tile {
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: var(--color-surface-2);
  border-radius: var(--radius-1);
  overflow: hidden;
  cursor: pointer;
}
.tile img {
  display: block;
  width: 100%;
  aspect-ratio: 1;
  object-fit: cover;
}
</style>
