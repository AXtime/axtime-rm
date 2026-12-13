<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A car photo's thumbnail as a picture only (P13.2), for rows that are already a button, such
     as the Car Queuer's matches. Nothing when there is no photo. -->
<script setup>
import { photoUrl } from '../api/photos.js';

defineProps({
  /** The photo, or null for none. */
  photoId: { type: Number, default: null },
});
</script>

<template>
  <img
    v-if="photoId !== null"
    class="photo-thumb"
    :src="photoUrl(photoId, 'thumb')"
    alt=""
    loading="lazy"
    decoding="async"
    data-testid="photo-thumb"
  />
</template>

<style scoped>
.photo-thumb {
  flex: none;
  width: var(--photo-thumb-size);
  height: var(--photo-thumb-size);
  border-radius: var(--radius-1);
  object-fit: cover;
  background: var(--color-surface-2);
}
</style>
