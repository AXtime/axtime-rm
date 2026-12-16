<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  Check event photos (phase-13 P13.5), for club and event admins and the Photographer: waiting
  photos first, live as they arrive. Approve several at once, or open one to approve, hide or
  reject it, fix its caption, credit and cars, or block the visitor who sent it.
-->
<script setup>
import { Ban, Check, Download, EyeOff, ImagePlus, Images, Trash2, X } from '@lucide/vue';
import { computed, reactive, ref, watch } from 'vue';
import * as participantsApi from '../../api/participants.js';
import * as photosApi from '../../api/photos.js';
import EmptyState from '../../components/EmptyState.vue';
import FilterChips from '../../components/FilterChips.vue';
import PageHeader from '../../components/PageHeader.vue';
import PhotoViewer from '../../components/PhotoViewer.vue';
import { useEventPage } from '../../composables/useEventPage.js';
import { useOpenPhoto } from '../../composables/useOpenPhoto.js';
import { usePhotoStream } from '../../composables/usePhotoStream.js';
import {
  carsMatching,
  countByStatus,
  neighbour,
  REVIEW_FILTERS,
  upsertPhoto,
} from '../../photoUploads.js';
import { useConfirmStore } from '../../stores/confirm.js';
import { useToastsStore } from '../../stores/toasts.js';

const { club, event, eventId, loading, error } = useEventPage();
const review = usePhotoStream(eventId, 'review');
const confirm = useConfirmStore();
const toasts = useToastsStore();

const filter = ref('waiting');
const counts = computed(() => countByStatus(review.items.value));
const filterOptions = computed(() =>
  REVIEW_FILTERS.map((f) => ({ value: f.status, label: f.label, count: counts.value[f.status] })),
);
const shown = computed(() => review.items.value.filter((p) => p.status === filter.value));

/** Waiting photos ticked for "Approve". */
const picked = ref(/** @type {Set<number>} */ (new Set()));
watch(filter, () => {
  picked.value = new Set();
});
/** @param {number} id */
function togglePick(id) {
  const next = new Set(picked.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  picked.value = next;
}
const busy = ref(false);

/** Ids per approve request (the API's limit, ApprovePhotosSchema). */
const APPROVE_BATCH = 500;

/** @param {number[]} ids */
async function approve(ids) {
  if (ids.length === 0 || !eventId.value) return;
  busy.value = true;
  try {
    // The server takes up to APPROVE_BATCH ids at once; "Approve all" can pick more.
    let count = 0;
    for (let i = 0; i < ids.length; i += APPROVE_BATCH) {
      const batch = ids.slice(i, i + APPROVE_BATCH);
      count += (await photosApi.approvePhotos(eventId.value, batch)).approved.length;
    }
    picked.value = new Set();
    toasts.success(count === 1 ? 'Photo approved' : `${count} photos approved`);
  } catch (err) {
    toasts.error(err);
  } finally {
    busy.value = false;
  }
}

// The photo shown large, in the address, so Back closes it.
const viewing = useOpenPhoto();
/** @type {import('vue').Ref<{ id: number, carNumber: string, className: string }[]>} */
const entries = ref([]);
const edit = reactive({ caption: '', credit: '', typed: '' });
/** @type {import('vue').Ref<number[]>} */
const editCars = ref([]);
const current = computed(() => review.items.value.find((p) => p.id === viewing.value) ?? null);
const matches = computed(() =>
  carsMatching(entries.value, edit.typed).filter((e) => !editCars.value.includes(e.id)),
);
/** @param {number} id */
const entryLabel = (id) => {
  const e = entries.value.find((x) => x.id === id);
  return e ? `#${e.carNumber} ${e.className}` : `#?`;
};

// Opening another photo starts its edit form from what it holds.
watch(viewing, () => {
  const p = current.value;
  edit.caption = p?.caption ?? '';
  edit.credit = p?.credit ?? '';
  edit.typed = '';
  editCars.value = p ? p.cars.map((c) => c.participantId) : [];
});

/**
 * @param {number} id
 * @param {Parameters<typeof photosApi.updatePhoto>[1]} changes
 * @param {string} done
 */
async function change(id, changes, done) {
  busy.value = true;
  // A photo that changes state leaves this list: the large view moves on to the next one.
  const next = changes.status ? (neighbour(shown.value, id, 1) ?? neighbour(shown.value, id, -1)) : null;
  try {
    const { photo } = await photosApi.updatePhoto(id, changes);
    if (changes.status && viewing.value === id) viewing.value = next?.id ?? null;
    // Shown at once; the stream brings the same.
    review.items.value = upsertPhoto(review.items.value, photo);
    toasts.success(done);
  } catch (err) {
    toasts.error(err);
  } finally {
    busy.value = false;
  }
}

function saveDetails() {
  const p = current.value;
  if (!p) return;
  change(
    p.id,
    { caption: edit.caption, credit: edit.credit, participantIds: editCars.value },
    'Photo details saved',
  );
}

async function block() {
  const p = current.value;
  if (!p || !eventId.value) return;
  const ok = await confirm.ask({
    title: 'Block this uploader?',
    message:
      'Their waiting photos are rejected, and their phone can’t send photos to this event any more. Photos already shown stay.',
    confirmLabel: 'Block',
    danger: true,
  });
  if (!ok) return;
  try {
    const { rejected } = await photosApi.blockUploader(eventId.value, p.id);
    toasts.success(
      rejected.length === 1 ? 'Blocked; 1 photo rejected' : `Blocked; ${rejected.length} photos rejected`,
    );
  } catch (err) {
    toasts.error(err);
  }
}

watch(
  eventId,
  async (id) => {
    if (!id) return;
    try {
      entries.value = (await participantsApi.listParticipants(id)).items;
    } catch {
      // Car tags show as numbers only.
    }
  },
  { immediate: true },
);
</script>

<template>
  <section class="stack">
    <p v-if="error || review.error.value" class="alert" role="alert">{{ error || review.error.value }}</p>
    <p v-if="loading" class="muted">Loading…</p>
    <EmptyState v-else-if="!event" title="No event here" text="This event doesn’t exist or was deleted." />

    <template v-else>
      <PageHeader
        title="Check photos"
        :back="club ? `/c/${club.shortName}/events/${event.id}` : ''"
        :back-label="event.name"
        description="Photos people send wait here until someone approves them. Approved photos show on the event’s Photos page."
      >
        <template #actions>
          <RouterLink v-if="club" class="btn" :to="`/c/${club.shortName}/events/${event.id}/photos`">
            <Images :size="18" aria-hidden="true" /> Photos page
          </RouterLink>
          <RouterLink v-if="club" class="btn" :to="`/c/${club.shortName}/events/${event.id}/photos/upload`">
            <ImagePlus :size="18" aria-hidden="true" /> Send photos
          </RouterLink>
          <a class="btn" :href="photosApi.photoZipUrl(event.id, 'original')" download data-testid="download-photos">
            <Download :size="18" aria-hidden="true" /> Download all
          </a>
          <a class="btn" :href="photosApi.photoZipUrl(event.id, 'display')" download title="The smaller copies people see on screen">
            <Download :size="18" aria-hidden="true" /> Download smaller
          </a>
        </template>
      </PageHeader>

      <FilterChips v-model="filter" :options="filterOptions" label="Show" />

      <div v-if="filter === 'waiting' && shown.length > 0" class="form-actions bulk">
        <button class="btn" type="button" @click="picked = new Set(shown.map((p) => p.id))">Select all</button>
        <button class="btn btn-primary" type="button" :disabled="busy || picked.size === 0" data-testid="approve-picked" @click="approve([...picked])">
          <Check :size="18" aria-hidden="true" /> Approve {{ picked.size || '' }}
        </button>
      </div>

      <p v-if="!review.loaded.value" class="muted">Loading…</p>
      <EmptyState
        v-else-if="shown.length === 0"
        :title="filter === 'waiting' ? 'Nothing waiting' : 'No photos here'"
        :text="filter === 'waiting' ? 'New photos show here as they arrive.' : 'Photos move here when their state changes.'"
      />
      <ul v-else class="grid" data-testid="review-grid">
        <li v-for="p in shown" :key="p.id" class="tile" :data-status="p.status">
          <button class="open" type="button" :aria-label="`Open photo ${p.id}`" @click="viewing = p.id">
            <img :src="photosApi.photoUrl(p.id, 'thumb')" alt="" loading="lazy" decoding="async" />
          </button>
          <span v-if="filter === 'waiting'" class="pick">
            <input type="checkbox" :checked="picked.has(p.id)" :aria-label="`Select photo ${p.id}`" @change="togglePick(p.id)" />
          </span>
          <span v-if="p.credit || p.cars.length" class="muted note">
            {{ [p.credit, ...p.cars.map((c) => `#${c.carNumber}`)].filter(Boolean).join(' · ') }}
          </span>
        </li>
      </ul>

      <PhotoViewer v-model:photo-id="viewing" :photos="shown">
        <template #default="{ photo }">
          <p v-if="photo.status === 'rejected'" class="muted actions">Rejected photos are deleted after a week.</p>
          <div v-else class="form-actions actions">
            <button v-if="photo.status !== 'approved'" class="btn btn-primary" type="button" :disabled="busy" @click="change(photo.id, { status: 'approved' }, 'Photo approved')">
              <Check :size="18" aria-hidden="true" /> Approve
            </button>
            <button v-if="photo.status === 'approved'" class="btn" type="button" :disabled="busy" @click="change(photo.id, { status: 'hidden' }, 'Photo hidden')">
              <EyeOff :size="18" aria-hidden="true" /> Hide
            </button>
            <button class="btn btn-danger" type="button" :disabled="busy" @click="change(photo.id, { status: 'rejected' }, 'Photo rejected')">
              <Trash2 :size="18" aria-hidden="true" /> Reject
            </button>
            <button v-if="photo.fromVisitor" class="btn" type="button" @click="block">
              <Ban :size="18" aria-hidden="true" /> Block this uploader
            </button>
          </div>
          <form v-if="photo.status !== 'rejected'" class="details" novalidate @submit.prevent="saveDetails">
            <label for="photo-caption">Caption</label>
            <input id="photo-caption" v-model="edit.caption" maxlength="200" />
            <label for="photo-credit">Credit</label>
            <input id="photo-credit" v-model="edit.credit" maxlength="80" />
            <label for="photo-cars">Cars</label>
            <div class="cars">
              <span v-for="id in editCars" :key="id" class="chip">
                {{ entryLabel(id) }}
                <button class="icon-btn" type="button" :aria-label="`Remove ${entryLabel(id)}`" @click="editCars = editCars.filter((x) => x !== id)">
                  <X :size="16" aria-hidden="true" />
                </button>
              </span>
              <input id="photo-cars" v-model="edit.typed" inputmode="numeric" autocomplete="off" placeholder="Car number" />
              <button v-for="m in matches" :key="m.id" class="btn" type="button" @click="editCars = [...editCars, m.id]; edit.typed = ''">
                {{ m.carNumber }} · {{ m.className }}
              </button>
            </div>
            <div class="form-actions">
              <button class="btn" type="submit" :disabled="busy">Save details</button>
            </div>
          </form>
        </template>
      </PhotoViewer>
    </template>
  </section>
</template>

<style scoped>
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(var(--photo-thumb-size), 1fr));
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.tile {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.open {
  display: block;
  padding: 0;
  border: 0;
  border-radius: var(--radius-1);
  overflow: hidden;
  background: var(--color-surface-2);
  cursor: pointer;
}
.open img {
  display: block;
  width: 100%;
  aspect-ratio: 1;
  object-fit: cover;
}
.pick {
  position: absolute;
  top: var(--space-1);
  left: var(--space-1);
  display: flex;
  padding: var(--space-1);
  border-radius: var(--radius-1);
  background: var(--color-surface);
}
.note {
  font-size: var(--font-size-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.actions {
  margin-top: var(--space-3);
}
.details {
  display: grid;
  gap: var(--space-1);
  margin-top: var(--space-3);
}
.details label {
  font-weight: 600;
}
.cars {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.cars input {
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
</style>
