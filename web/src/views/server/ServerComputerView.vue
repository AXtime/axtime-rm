<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Server settings, This computer: where AXti.me keeps its data, the version, how it runs, and the
     disk. Mostly for support, so it can be copied into a bug report in one press. -->
<script setup>
import { Copy } from '@lucide/vue';
import { computed, onMounted, ref } from 'vue';
import * as serverApi from '../../api/server.js';
import PageHeader from '../../components/PageHeader.vue';
import RecordingLimitsCard from '../../components/RecordingLimitsCard.vue';
import ServerShell from '../../components/ServerShell.vue';
import { computerText, photoUseText, runsText, supportText } from '../../serverSettings.js';
import { useToastsStore } from '../../stores/toasts.js';

const toasts = useToastsStore();
/** @type {import('vue').Ref<import('../../api/server.js').ServerInfo | null>} */
const info = ref(null);
const error = ref('');
const report = computed(() => (info.value ? supportText(info.value) : ''));

onMounted(async () => {
  try {
    info.value = await serverApi.fetchServerInfo();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
});

async function copy() {
  try {
    await navigator.clipboard.writeText(report.value);
    toasts.success('Copied');
  } catch {
    // Clipboard access needs a secure page (https or localhost); over the event Wi-Fi it can be
    // refused, so the text is there to select by hand.
    toasts.error('Can’t copy here: select the details and copy them by hand.');
  }
}
</script>

<template>
  <ServerShell>
    <section class="stack">
      <PageHeader title="This computer" description="Where AXti.me RM runs and keeps its data." />
      <p v-if="error" class="alert" role="alert">{{ error }}</p>
      <p v-else-if="!info" class="muted">Loading…</p>
      <div v-if="info" class="card stack">
        <dl class="facts" data-testid="server-facts">
          <dt>Version</dt>
          <dd class="mono" data-testid="server-version">{{ info.version }}</dd>
          <dt>Data folder</dt>
          <dd class="mono" data-testid="data-dir">{{ info.dataDir }}</dd>
          <dt>Computer</dt>
          <dd>{{ computerText(info.install) }}</dd>
          <dt>Runs</dt>
          <dd>{{ runsText(info.install) }}</dd>
          <dt>Node.js</dt>
          <dd class="mono">{{ info.node }}</dd>
          <dt>Disk and photos</dt>
          <dd data-testid="photo-use">{{ photoUseText(info.photos) }}</dd>
        </dl>
        <p v-if="!info.photos.roomForEventPhotos" class="alert" role="status">
          Less than 2 GB is free on this disk, so event photos can't be uploaded. Car photos still work.
        </p>
        <p class="muted small">
          The data folder holds the database, backups, logs and settings. Upgrading the program
          never touches it.
        </p>
        <div>
          <button class="btn" type="button" data-testid="copy-support" @click="copy">
            <Copy :size="16" aria-hidden="true" /> Copy for a bug report
          </button>
        </div>
      </div>
      <RecordingLimitsCard />
    </section>
  </ServerShell>
</template>

<style scoped>
.facts {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: var(--space-2) var(--space-4);
  margin: 0;
}
.facts dt {
  color: var(--color-text-muted);
}
.facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.small {
  font-size: var(--font-size-1);
}
</style>
