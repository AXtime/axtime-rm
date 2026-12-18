<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Results and displays: minimal chrome, big type. -->
<script setup>
import AnnouncementBanner from '../components/AnnouncementBanner.vue';
import AppHeader from '../components/AppHeader.vue';
import BackupStatusStrip from '../components/BackupStatusStrip.vue';
import DemoBanner from '../components/DemoBanner.vue';
import SkipLink from '../components/SkipLink.vue';
</script>

<template>
  <div class="layout layout-public">
    <SkipLink />
    <AppHeader />
    <BackupStatusStrip />
    <DemoBanner />
    <AnnouncementBanner v-if="$route.name !== 'event-timer-display'" />
    <main id="main" class="layout-main" tabindex="-1">
      <slot />
    </main>
  </div>
</template>
