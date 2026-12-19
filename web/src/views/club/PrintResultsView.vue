<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  Printable results (phase 6, P6.6; replaces rm's report_event_results and /reports/full). Public:
  the same results the live page shows, laid out for paper: TTOD, class results with every run,
  best, gap to first and to the driver ahead, then PAX and overall. Volunteers with
  results.publish also get the CSV exports here, and the event's live.axti.me link and embed code
  to share the results online (they replace the HTML results file, Chris 2026-12-19: results
  shared online stay on live.axti.me, where drivers choose how their names show).
-->
<script setup>
import { Cloud, Download, Printer } from '@lucide/vue';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { exportUrls } from '../../api/events.js';
import { getEventSync, setEventSync } from '../../api/sync.js';
import EmptyState from '../../components/EmptyState.vue';
import { useAllRuns } from '../../composables/useAllRuns.js';
import { useCombinedBoard } from '../../composables/useCombinedBoard.js';
import { useEventPage } from '../../composables/useEventPage.js';
import { useEventResults } from '../../composables/useEventResults.js';
import { embedCode, syncStatusText } from '../../liveSync.js';
import { combinedCards, combinedClassGroups, combinedOrder } from '../../multiDay.js';
import {
  bestRunId,
  bestText,
  classGroups,
  gapText,
  overallOrder,
  paxOrder,
  runsByDriver,
  runTimeText,
  statCards,
} from '../../results.js';
import { useAuthStore } from '../../stores/auth.js';
import { useToastsStore } from '../../stores/toasts.js';

const auth = useAuthStore();
const toasts = useToastsStore();
const { club, event, eventId, loading, error, showError } = useEventPage();
const { items, stats, loaded, updatedAt } = useEventResults(eventId, { onError: showError });
const { runs, complete } = useAllRuns(eventId, { onError: showError });
// Day 2 and later of a multi-day event (phase-14 P14.5b): the combined results come first, as
// the weekend's result, then the day's own.
const combinedDay = computed(() => (event.value?.dayNumber ?? 0) > 1 && event.value?.multiDayId !== null);
const { board } = useCombinedBoard(
  computed(() => (combinedDay.value ? eventId.value : null)),
  updatedAt,
);
/** The sheet and the Print button wait for the results, every run (not just the recent ones) and, from day 2, the combined board. */
const ready = computed(
  () => loaded.value && complete.value && (!combinedDay.value || board.value !== null),
);

const groups = computed(() => classGroups(items.value));
const pax = computed(() => paxOrder(items.value).filter((p) => p.rankPax > 0));
const overall = computed(() => overallOrder(items.value));
const driverRuns = computed(() => runsByDriver(/** @type {any} */ (runs.value)));
const cards = computed(() => statCards(stats.value, items.value));
const canExport = computed(() =>
  event.value
    ? auth.can('results.publish', { clubId: event.value.clubId, eventId: event.value.id })
    : false,
);
const urls = computed(() => (event.value ? exportUrls(event.value.id) : null));
/** The event's live sync (phase-10 P10.3): its page on live.axti.me once it is published there. */
const sync = ref(/** @type {import('../../api/sync.js').EventSync | null} */ (null));
const liveLoaded = ref(false);
const publishing = ref(false);
const liveUrl = computed(() => sync.value?.liveUrl ?? null);
/** Publishing can reach live.axti.me: it's on here and the club is connected. */
const canReachLive = computed(
  () => sync.value?.liveEnabled !== false && (sync.value?.hasKey ?? sync.value?.status !== 'no_key'),
);
const settingsPath = computed(() =>
  club.value && auth.can('club.manage', { clubId: club.value.id })
    ? `/c/${club.value.shortName}/admin/settings#live`
    : '',
);
/** @type {ReturnType<typeof setTimeout> | undefined} */
let waitTimer;
onBeforeUnmount(() => clearTimeout(waitTimer));

/** @param {number} id */
async function loadSync(id) {
  let next = null;
  try {
    next = (await getEventSync(id)).sync;
  } catch {
    // No link to show; the page says how to publish.
  }
  // A reply for an event this page has moved away from is dropped.
  if (eventId.value !== id) return;
  if (next) sync.value = next;
  liveLoaded.value = true;
}

watch(
  [canExport, eventId],
  async ([may, id]) => {
    clearTimeout(waitTimer);
    publishing.value = false;
    sync.value = null;
    liveLoaded.value = false;
    if (!may || !id) return;
    await loadSync(id);
  },
  { immediate: true },
);

/**
 * One click from here to a link (Chris, 2026-12-19): publish the event, then check every 2 s,
 * for up to a minute, until live.axti.me answers with its page.
 */
async function publishForLink() {
  const id = eventId.value;
  if (!id) return;
  publishing.value = true;
  try {
    const published = (await setEventSync(id, 'publish')).sync;
    if (eventId.value !== id) return;
    sync.value = published;
  } catch (err) {
    if (eventId.value === id) publishing.value = false;
    toasts.error(err);
    return;
  }
  let tries = 30;
  const check = async () => {
    await loadSync(id);
    if (eventId.value !== id) return;
    const s = sync.value;
    if (s?.liveUrl || s?.status === 'error' || s?.status === 'no_key' || --tries <= 0) {
      publishing.value = false;
      return;
    }
    waitTimer = setTimeout(check, 2000);
  };
  await check();
}
const liveEmbed = computed(() =>
  event.value ? embedCode(liveUrl.value, `${club.value?.name ?? 'Club'} ${event.value.name} results`) : '',
);
/** @param {{ carNumber: string, firstName: string, lastName: string }} p */
const who = (p) => `${p.firstName} ${p.lastName}`;
const print = () => window.print();

const combinedTop = computed(() => combinedCards(board.value));
const combinedGroups = computed(() => (board.value ? combinedClassGroups(board.value.lines) : []));
const combinedPax = computed(() =>
  board.value ? combinedOrder(board.value.lines, 'combined-pax').filter((l) => l.rankCombinedPax > 0) : [],
);
const combinedOverall = computed(() =>
  board.value ? combinedOrder(board.value.lines, 'combined') : [],
);
/** @param {import('../../api/events.js').CombinedLine} l @param {number} i @param {boolean} pax */
const dayCell = (l, i, pax) => bestText((pax ? l.dayBestsPaxMs : l.dayBestsMs)[i] ?? 0);
/** The combined time, only once every day has one. @param {import('../../api/events.js').CombinedLine} l @param {boolean} pax */
const totalCell = (l, pax) =>
  board.value && l.combinedDays === board.value.days.length
    ? bestText(pax ? l.combinedPaxMs : l.combinedMs)
    : '—';
/** @param {{ name: string }} d @param {number} i */
const dayName = (d, i) => d.name || `Day ${i + 1}`;
</script>

<template>
  <section class="stack print-results">
    <p v-if="club && event" class="no-print"><RouterLink :to="`/c/${club.shortName}/events/${event.id}`">← {{ event.name }}</RouterLink></p>
    <p v-if="error" class="alert" role="alert">{{ error }}</p>
    <p v-if="loading" class="muted">Loading…</p>
    <EmptyState v-else-if="!event" title="No event here" text="This event doesn’t exist or was deleted." />

    <template v-else>
      <div class="head">
        <div>
          <h1>{{ event.name }}</h1>
          <p class="muted">{{ [club?.name, event.date, event.locationName].filter(Boolean).join(' · ') }}</p>
        </div>
        <button class="btn btn-primary no-print" type="button" :disabled="!ready" @click="print"><Printer :size="18" aria-hidden="true" /> Print</button>
      </div>

      <section v-if="canExport && urls" class="card no-print stack" aria-labelledby="exports-title" data-testid="exports">
        <h2 id="exports-title">Exports</h2>
        <p class="muted small">CSV files open in any spreadsheet. The results CSV has member numbers, so share it only with the club.</p>
        <ul class="exports">
          <li><a :href="urls.resultsCsv('overall', 'combined')" download><Download :size="16" aria-hidden="true" /> Results CSV (overall order)</a></li>
          <li><a :href="urls.resultsCsv('class', 'combined')" download><Download :size="16" aria-hidden="true" /> Results CSV (class order)</a></li>
          <li><a :href="urls.resultsCsv('pax', 'combined')" download><Download :size="16" aria-hidden="true" /> Results CSV (PAX order)</a></li>
          <li><a :href="urls.resultsCsv('overall', 'separate')" download><Download :size="16" aria-hidden="true" /> Results CSV with a separate penalty column</a></li>
          <template v-if="event.multiDayId !== null && event.dayNumber > 1">
            <li><a :href="urls.resultsCsv('combined-overall', 'combined')" download data-testid="combined-csv"><Download :size="16" aria-hidden="true" /> Combined results CSV (all days, overall order)</a></li>
            <li><a :href="urls.resultsCsv('combined-class', 'combined')" download><Download :size="16" aria-hidden="true" /> Combined results CSV (all days, class order)</a></li>
            <li><a :href="urls.resultsCsv('combined-pax', 'combined')" download><Download :size="16" aria-hidden="true" /> Combined results CSV (all days, PAX order)</a></li>
          </template>
          <li><a :href="urls.runsCsv" download><Download :size="16" aria-hidden="true" /> All runs CSV</a></li>
        </ul>
        <section class="stack" aria-labelledby="share-title" data-testid="share-online">
          <h3 id="share-title">Share the results online</h3>
          <template v-if="liveUrl">
            <p class="muted small">Link to the results on live.axti.me, or paste the code into a page of the club’s website to show them there.</p>
            <pre class="share-code" data-testid="share-link">{{ liveUrl }}</pre>
            <pre v-if="liveEmbed" class="share-code" data-testid="share-embed">{{ liveEmbed }}</pre>
          </template>
          <template v-else-if="liveLoaded && sync">
            <p v-if="sync.liveEnabled === false" class="muted small" data-testid="share-live-off">
              Live results are turned off on this computer, so there is no online link to share.
            </p>
            <p v-else-if="!canReachLive" class="muted small" data-testid="share-no-key">
              Connect this club to live.axti.me first<template v-if="!settingsPath"> (a club admin does this in club settings)</template>, then publish the event here for its link.
              <RouterLink v-if="settingsPath" :to="settingsPath">Club settings</RouterLink>
            </p>
            <template v-else>
              <p class="muted small" data-testid="share-not-published">
                <template v-if="publishing">Publishing to live.axti.me… the link shows here as soon as it answers.</template>
                <template v-else-if="sync.enabled">{{ syncStatusText(sync, Date.now()) }}</template>
                <template v-else>Publish this event to live.axti.me for a link to share and the code to embed its results on the club’s website. It then stays up to date by itself.</template>
              </p>
              <p v-if="!sync.enabled || publishing">
                <button class="btn btn-primary" type="button" :disabled="publishing" data-testid="share-publish" @click="publishForLink">
                  <Cloud :size="16" aria-hidden="true" /> Publish and get the link
                </button>
              </p>
            </template>
          </template>
          <p v-else-if="liveLoaded" class="muted small">The live.axti.me link couldn’t be checked. Try again in a moment.</p>
        </section>
      </section>

      <p v-if="!ready" class="muted">Loading results…</p>
      <template v-else>
        <template v-if="board">
          <h2 data-testid="print-combined">Combined results: {{ board.name }}</h2>
          <ul v-if="combinedTop.length > 0" class="ttod" data-testid="print-combined-ttod">
            <li v-for="c in combinedTop" :key="c.key"><strong>{{ c.label }}:</strong> #{{ c.driver?.carNumber }} {{ c.driver ? who(c.driver) : '' }} {{ c.text }}</li>
          </ul>
          <h3>Combined class results</h3>
          <section v-for="g in combinedGroups" :key="g.key" class="group">
            <h3>{{ g.key }}<span v-if="g.usesPax" class="muted small"> (PAX times)</span></h3>
            <table class="sheet" :data-combined-class="g.key">
              <thead>
                <tr>
                  <th scope="col" class="num">Place</th>
                  <th scope="col">Car</th>
                  <th scope="col">Driver</th>
                  <th v-for="(d, i) in board.days" :key="d.eventId" scope="col" class="num">{{ dayName(d, i) }}</th>
                  <th scope="col" class="num">Combined</th>
                  <th scope="col" class="num">Diff</th>
                  <th scope="col" class="num">Diff prev.</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="l in g.lines" :key="l.id">
                  <td class="num">{{ l.rankCombinedClass || '—' }}</td>
                  <td>#{{ l.carNumber }}</td>
                  <td>{{ who(l) }}<span v-if="g.usesPax" class="muted small"> {{ l.className }}</span></td>
                  <td v-for="(d, i) in board.days" :key="d.eventId" class="num">{{ dayCell(l, i, g.usesPax) }}</td>
                  <td class="num strong">{{ totalCell(l, g.usesPax) }}</td>
                  <td class="num">{{ l.rankCombinedClass ? gapText(l.diffCombinedClassMs) : '' }}</td>
                  <td class="num">{{ l.rankCombinedClass ? gapText(l.diffPrevCombinedClassMs) : '' }}</td>
                </tr>
              </tbody>
            </table>
          </section>

          <h3 class="page-break">Combined PAX</h3>
          <table class="sheet" data-testid="print-combined-pax">
            <thead>
              <tr>
                <th scope="col" class="num">Place</th><th scope="col">Car</th><th scope="col">Driver</th><th scope="col">Class</th>
                <th v-for="(d, i) in board.days" :key="d.eventId" scope="col" class="num">{{ dayName(d, i) }}</th>
                <th scope="col" class="num">Combined PAX</th><th scope="col" class="num">Diff</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="l in combinedPax" :key="l.id">
                <td class="num">{{ l.rankCombinedPax }}</td><td>#{{ l.carNumber }}</td><td>{{ who(l) }}</td><td>{{ l.className }}</td>
                <td v-for="(d, i) in board.days" :key="d.eventId" class="num">{{ dayCell(l, i, true) }}</td>
                <td class="num strong">{{ totalCell(l, true) }}</td><td class="num">{{ gapText(l.diffCombinedPaxMs) }}</td>
              </tr>
            </tbody>
          </table>

          <h3 class="page-break">Combined overall</h3>
          <table class="sheet" data-testid="print-combined-overall">
            <thead>
              <tr>
                <th scope="col" class="num">Place</th><th scope="col">Car</th><th scope="col">Driver</th><th scope="col">Class</th>
                <th v-for="(d, i) in board.days" :key="d.eventId" scope="col" class="num">{{ dayName(d, i) }}</th>
                <th scope="col" class="num">Combined</th><th scope="col" class="num">Diff</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="l in combinedOverall" :key="l.id">
                <td class="num">{{ l.rankCombinedOverall || '—' }}</td><td>#{{ l.carNumber }}</td><td>{{ who(l) }}</td><td>{{ l.className }}</td>
                <td v-for="(d, i) in board.days" :key="d.eventId" class="num">{{ dayCell(l, i, false) }}</td>
                <td class="num strong">{{ totalCell(l, false) }}</td><td class="num">{{ l.rankCombinedOverall ? gapText(l.diffCombinedOverallMs) : '' }}</td>
              </tr>
            </tbody>
          </table>

          <h2 class="page-break">{{ event.name }}: this day’s results</h2>
        </template>

        <ul v-if="cards.length > 0" class="ttod" data-testid="print-ttod">
          <li v-for="c in cards" :key="c.key"><strong>{{ c.label }}:</strong> #{{ c.driver?.carNumber }} {{ c.driver ? who(c.driver) : '' }} {{ c.text }}</li>
        </ul>

        <h2>Class results</h2>
        <section v-for="g in groups" :key="g.key" class="group">
          <h3>{{ g.label }}<span v-if="g.usesPax" class="muted small"> (PAX times)</span></h3>
          <table class="sheet" :data-class="g.key">
            <thead>
              <tr>
                <th scope="col" class="num">Place</th>
                <th scope="col">Car</th>
                <th scope="col">Driver</th>
                <th scope="col">Runs</th>
                <th scope="col" class="num">Best</th>
                <th scope="col" class="num">Diff</th>
                <th scope="col" class="num">Diff prev.</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in g.drivers" :key="p.id">
                <td class="num">{{ p.rankClass || '—' }}</td>
                <td>#{{ p.carNumber }}</td>
                <td>{{ who(p) }}<span v-if="g.usesPax" class="muted small"> {{ p.className }}</span></td>
                <td class="runs">
                  <span
                    v-for="r in driverRuns.get(p.id) ?? []"
                    :key="r.id"
                    :class="{ best: r.id === bestRunId(driverRuns.get(p.id) ?? [], p.bestMs) }"
                  >{{ runTimeText(r) }}</span>
                </td>
                <td class="num">{{ bestText(g.usesPax ? p.bestPaxMs : p.bestMs) }}</td>
                <td class="num">{{ gapText(p.diffClassMs) }}</td>
                <td class="num">{{ gapText(p.diffPrevClassMs) }}</td>
              </tr>
            </tbody>
          </table>
        </section>

        <h2 class="page-break">PAX</h2>
        <table class="sheet" data-testid="print-pax">
          <thead>
            <tr><th scope="col" class="num">Place</th><th scope="col">Car</th><th scope="col">Driver</th><th scope="col">Class</th><th scope="col" class="num">PAX time</th><th scope="col" class="num">Diff</th></tr>
          </thead>
          <tbody>
            <tr v-for="p in pax" :key="p.id">
              <td class="num">{{ p.rankPax }}</td><td>#{{ p.carNumber }}</td><td>{{ who(p) }}</td><td>{{ p.className }}</td>
              <td class="num">{{ bestText(p.bestPaxMs) }}</td><td class="num">{{ gapText(p.diffPaxMs) }}</td>
            </tr>
          </tbody>
        </table>

        <h2 class="page-break">Overall</h2>
        <table class="sheet" data-testid="print-overall">
          <thead>
            <tr><th scope="col" class="num">Place</th><th scope="col">Car</th><th scope="col">Driver</th><th scope="col">Class</th><th scope="col" class="num">Best</th><th scope="col" class="num">Diff</th></tr>
          </thead>
          <tbody>
            <tr v-for="p in overall" :key="p.id">
              <td class="num">{{ p.rankOverall || '—' }}</td><td>#{{ p.carNumber }}</td><td>{{ who(p) }}</td><td>{{ p.className }}</td>
              <td class="num">{{ bestText(p.bestMs) }}</td><td class="num">{{ gapText(p.diffOverallMs) }}</td>
            </tr>
          </tbody>
        </table>
      </template>
    </template>
  </section>
</template>

<style scoped>
.share-code {
  white-space: pre-wrap;
  word-break: break-all;
  margin: 0;
}
.head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--space-2);
}
.head h1,
.head p {
  margin: 0;
}
.exports {
  display: grid;
  gap: var(--space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}
.ttod {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-4);
  padding: 0;
  list-style: none;
}
.group h3 {
  margin-bottom: var(--space-1);
}
.sheet {
  width: 100%;
  border-collapse: collapse;
}
.sheet th,
.sheet td {
  padding: var(--space-1) var(--space-2);
  border-bottom: var(--border-width) solid var(--color-border);
  text-align: left;
  vertical-align: top;
}
.sheet .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.sheet .strong {
  font-weight: bold;
}
.runs span {
  display: inline-block;
  margin-right: var(--space-2);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.runs .best {
  font-weight: bold;
  text-decoration: underline;
}
@media print {
  .no-print {
    display: none;
  }
  .page-break {
    break-before: page;
  }
  .sheet tr {
    break-inside: avoid;
  }
  h2,
  h3 {
    break-after: avoid;
  }
}
</style>
