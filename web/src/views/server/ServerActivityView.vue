<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Server settings, Activity (phase-17 P17.1): who did what, from which device and app version,
     and whether it worked, newest first, for debugging at the track. The owner sees every club's
     lines; a club admin sees their own club's. -->
<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { ROLES } from '../../../../server/src/auth/permissions.js';
import {
  APP_OPTIONS,
  actionText,
  appText,
  isError,
  resultText,
  WHEN_OPTIONS,
  whenFrom,
  whoText,
} from '../../activity.js';
import * as serverApi from '../../api/server.js';
import EmptyState from '../../components/EmptyState.vue';
import FormField from '../../components/FormField.vue';
import PageHeader from '../../components/PageHeader.vue';
import SelectField from '../../components/SelectField.vue';
import ServerShell from '../../components/ServerShell.vue';

const PAGE = 100;

const route = useRoute();
/** @type {Record<string, string>} */
const roles = ROLES;
const when = ref('today');
const who = ref('');
const app = ref('');
const errorsOnly = ref(false);
const withIp = ref(false);
/** @type {import('vue').Ref<import('../../api/server.js').ActivityRow[]>} */
const rows = ref([]);
const more = ref(false);
const loading = ref(false);
const error = ref('');
let loadCount = 0;
/** The start of the window, read when the list loads, so "Load older" and the CSV keep it. */
const from = ref(/** @type {number | undefined} */ (whenFrom('today', Date.now())));

const eventId = computed(() => {
  const n = Number(route.query.eventId);
  return Number.isInteger(n) && n > 0 ? n : undefined;
});

const filter = computed(() => ({
  eventId: eventId.value,
  who: who.value.trim() || undefined,
  app: app.value || undefined,
  errorsOnly: errorsOnly.value,
  from: from.value,
}));

const downloading = ref(false);
const csvNote = ref('');

/** Through fetch, so the request names the app and a refusal shows here. */
async function downloadCsv() {
  downloading.value = true;
  error.value = '';
  csvNote.value = '';
  try {
    const { blob, fileName, truncated } = await serverApi.downloadActivityCsv({
      ...filter.value,
      ip: withIp.value,
    });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = fileName;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    if (truncated) {
      csvNote.value = `Only the newest ${truncated.toLocaleString()} lines are in the download. Choose a shorter time to get older ones.`;
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    downloading.value = false;
  }
}

/** @param {{ older?: boolean }} [opts] */
async function load({ older = false } = {}) {
  const mine = ++loadCount;
  loading.value = true;
  error.value = '';
  if (!older) from.value = whenFrom(when.value, Date.now());
  try {
    const got = await serverApi.listActivity({
      ...filter.value,
      limit: PAGE,
      beforeAt: older ? rows.value.at(-1)?.at : undefined,
      beforeId: older ? rows.value.at(-1)?.id : undefined,
    });
    if (mine !== loadCount) return;
    rows.value = older ? [...rows.value, ...got.items] : got.items;
    more.value = got.more;
  } catch (err) {
    if (mine === loadCount) error.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (mine === loadCount) loading.value = false;
  }
}

onMounted(() => load());
watch([when, app, errorsOnly, eventId], () => load());
let typing = /** @type {ReturnType<typeof setTimeout> | undefined} */ (undefined);
watch(who, () => {
  clearTimeout(typing);
  typing = setTimeout(() => load(), 300);
});
</script>

<template>
  <ServerShell>
    <section class="stack">
      <PageHeader
        title="Activity"
        description="Who did what on this server, from which app and version, and whether it worked. Kept 60 days."
      >
        <template #actions>
          <button class="btn" type="button" :disabled="loading" @click="load()">Refresh</button>
        </template>
      </PageHeader>

      <div class="card filters" data-testid="activity-filters">
        <SelectField v-model="when" label="When" :options="WHEN_OPTIONS" />
        <FormField v-model="who" label="Who (name or role)" />
        <SelectField v-model="app" label="App" :options="APP_OPTIONS" />
        <label class="check">
          <input v-model="errorsOnly" type="checkbox" data-testid="activity-errors" />
          Problems only
        </label>
      </div>
      <p v-if="eventId" class="muted">
        Only event {{ eventId }}. <RouterLink to="/server/activity">Show every event</RouterLink>
      </p>

      <p v-if="error" class="alert" role="alert">{{ error }}</p>
      <EmptyState
        v-else-if="!loading && rows.length === 0"
        title="Nothing here"
        text="No activity matches these filters."
      />
      <div v-else class="card table-card">
        <div class="table-scroll">
          <table class="list log" data-testid="activity-log">
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Who</th>
                <th scope="col">App</th>
                <th scope="col">What</th>
                <th scope="col">Result</th>
                <th scope="col" class="num">ms</th>
                <th scope="col">Address</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in rows" :key="r.id" :class="{ problem: isError(r) }">
                <td class="num nowrap">{{ new Date(r.at).toLocaleString() }}</td>
                <td>{{ whoText(r, roles) }}</td>
                <td class="nowrap">{{ appText(r) }}</td>
                <td class="action" :class="{ mono: /^[A-Z]+ \//.test(r.action) }">{{ actionText(r) }}</td>
                <td class="nowrap">{{ resultText(r) }}</td>
                <td class="num">{{ r.ms ?? '' }}</td>
                <td class="mono nowrap">{{ r.ip ?? '' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <div class="form-actions">
        <button v-if="more" class="btn" type="button" :disabled="loading" @click="load({ older: true })">
          Load older
        </button>
        <button class="btn" type="button" :disabled="downloading" data-testid="activity-csv" @click="downloadCsv">
          Download CSV
        </button>
        <label class="check">
          <input v-model="withIp" type="checkbox" />
          Include addresses in the download
        </label>
      </div>
      <p v-if="csvNote" class="hint" data-testid="activity-csv-note">{{ csvNote }}</p>
    </section>
  </ServerShell>
</template>

<style scoped>
.filters {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
  gap: var(--space-3);
  align-items: end;
}
.check {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--tap-target);
}
.nowrap {
  white-space: nowrap;
}
.filters :deep(input:not([type='checkbox'])),
.filters :deep(select) {
  width: 100%;
  min-width: 0;
}
.action {
  min-width: 12rem;
  overflow-wrap: break-word;
}
.table-card {
  min-width: 0;
}
/* The log is wider than a phone: it scrolls inside its card, never the page. */
.table-scroll {
  overflow-x: auto;
}
tr.problem td {
  color: var(--color-danger);
}
</style>
