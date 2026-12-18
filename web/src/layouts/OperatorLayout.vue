<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Race-day consoles: the event bar instead of the club menu, and the whole window for the work. -->
<script setup>
import AnnouncementBanner from '../components/AnnouncementBanner.vue';
import AppHeader from '../components/AppHeader.vue';
import BackupContactBar from '../components/BackupContactBar.vue';
import BackupStatusStrip from '../components/BackupStatusStrip.vue';
import DemoBanner from '../components/DemoBanner.vue';
import EventBar from '../components/EventBar.vue';
import SignInEndingBanner from '../components/SignInEndingBanner.vue';
import SkipLink from '../components/SkipLink.vue';
import UsbBackupBar from '../components/UsbBackupBar.vue';
</script>

<template>
  <div class="layout layout-operator">
    <SkipLink />
    <AppHeader />
    <BackupStatusStrip />
    <DemoBanner />
    <SignInEndingBanner />
    <UsbBackupBar />
    <BackupContactBar />
    <EventBar />
    <AnnouncementBanner />
    <main id="main" class="layout-main" tabindex="-1">
      <slot />
    </main>
  </div>
</template>
