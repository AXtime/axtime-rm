<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  Live results (phase 6, P6.2; replaces rm's liveresults, newlr.html and Results.html). Public:
  drivers open it on their phones on the event Wi-Fi. Tabs for class (default), PAX, overall and
  run group, TTOD cards, search, and each driver opens to show every run. Updates arrive live
  from the results and runs streams; a dropped connection shows a banner and catches up by itself.
-->
<script setup>
import { Activity, Download, LayoutGrid, Rows3 } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import * as eventsApi from '../../api/events.js';
import CombinedTable from '../../components/CombinedTable.vue';
import EmptyState from '../../components/EmptyState.vue';
import ResultsClassBoard from '../../components/ResultsClassBoard.vue';
import ResultsLiveBoard from '../../components/ResultsLiveBoard.vue';
import ResultsTable from '../../components/ResultsTable.vue';
import ResultsTools from '../../components/ResultsTools.vue';
import TtodCard from '../../components/TtodCard.vue';
import WaitingDrivers from '../../components/WaitingDrivers.vue';
import { useAllRuns } from '../../composables/useAllRuns.js';
import { useChanges } from '../../composables/useChanges.js';
import { useCombinedBoard } from '../../composables/useCombinedBoard.js';
import { useEventResults } from '../../composables/useEventResults.js';
import { useInstallPrompt } from '../../composables/useInstallPrompt.js';
import { useRecentMoves } from '../../composables/useRecentMoves.js';
import { useSeasonRanks } from '../../composables/useSeasonRanks.js';
import {
  CARD_RULES,
  COMBINED_RULES,
  RESULT_RULES,
  RUN_RULES,
  runContent,
} from '../../highlight.js';
import {
  boardEventOf,
  COMBINED_TABS,
  combinedCards,
  combinedClassGroups,
  combinedOrder,
  combinedTexts,
  hasCombinedTimes,
} from '../../multiDay.js';
import { useConnectionStatus } from '../../realtime/socket.js';
import {
  classGroups,
  loadStarred,
  overallOrder,
  paxOrder,
  RESULT_TABS,
  runGroupGroups,
  runsByDriver,
  searchResults,
  starredTables,
  statCards,
  tabOf,
  toggleStarred,
  updatedText,
} from '../../results.js';
import { followCards, latestFinishes, RESULT_VIEWS, viewOf } from '../../resultsViews.js';
import { useClubsStore } from '../../stores/clubs.js';

const route = useRoute();
const router = useRouter();
const clubs = useClubsStore();
const club = computed(() => clubs.byShort(String(route.params.clubShort)));
const loading = ref(true);
const error = ref('');
/** @type {import('vue').Ref<import('../../api/events.js').Event | null>} */
const event = ref(null);
const eventId = computed(() => event.value?.id ?? null);
let loadCount = 0;

/** @param {string} code */
const showError = (code) => {
  error.value = code === 'forbidden' ? 'You can’t see this event’s results.' : code;
};
const { items, stats, loaded, updatedAt, snapshotAt } = useEventResults(eventId, {
  onError: showError,
});
const { canInstall, install } = useInstallPrompt();
const { runs, settled } = useAllRuns(eventId, { onError: showError });
const { ranks: seasonRanks, refresh: refreshSeasonRanks } = useSeasonRanks(eventId);
const { status } = useConnectionStatus();
const runCount = computed(() => runs.value.length);
const { moves, reset: resetMoves } = useRecentMoves(items, runCount, snapshotAt);
watch(eventId, resetMoves);

// Multi-day events (phase-14 P14.5): day 2 and later also have the combined boards, and open on
// them once any day has a time; every day links to the last day's combined board.
/** @type {import('vue').Ref<import('../../api/events.js').MultiDay | null>} */
const multiDay = ref(null);
const myDay = computed(
  () => multiDay.value?.days.find((d) => d.eventId === event.value?.id)?.dayNumber ?? 0,
);
const combinedDay = computed(() => myDay.value > 1);
const lastDay = computed(() => multiDay.value?.days.at(-1) ?? null);
const COMBINED_KEYS = new Set(COMBINED_TABS.map((t) => t.key));
const tabs = computed(() => (combinedDay.value ? [...COMBINED_TABS, ...RESULT_TABS] : RESULT_TABS));

const tab = computed({
  get: () => {
    const asked = Array.isArray(route.query.tab) ? route.query.tab[0] : route.query.tab;
    if (combinedDay.value && COMBINED_KEYS.has(String(asked))) return String(asked);
    if (asked == null && combinedDay.value && hasCombinedTimes(shownBoard.value)) return 'combined';
    return tabOf(asked);
  },
  set: (value) =>
    router.replace({
      query: { ...route.query, tab: value === 'class' && !combinedDay.value ? undefined : value },
    }),
});
const combinedTab = computed(() => COMBINED_KEYS.has(tab.value));
/** The single-day tab, for the parts of the page only those have (starred, run groups). */
const dayTab = computed(() =>
  /** @type {'class' | 'pax' | 'overall' | 'group'} */ (combinedTab.value ? 'overall' : tab.value),
);
// The view (Table, Classes, Live) is in the address like the tab, so a shared link opens it.
const view = computed(() => viewOf(route.query.view));
const VIEW_ICONS = { table: Rows3, classes: LayoutGrid, live: Activity };
/** @param {string} key */
const viewTo = (key) => ({ query: { ...route.query, view: key === 'table' ? undefined : key } });

const text = ref('');
const pickedClass = ref('');
const storage = typeof localStorage === 'undefined' ? null : localStorage;
const starred = ref(loadStarred(storage));
/** @type {import('vue').Ref<Set<number>>} */
const open = ref(new Set());

const runGroups = computed(() => new Map((event.value?.runGroups ?? []).map((g) => [g.id, g])));
const driverRuns = computed(() => runsByDriver(/** @type {any} */ (runs.value)));
const follows = computed(() => followCards(items.value, starred.value, driverRuns.value));
const finishes = computed(() =>
  latestFinishes(/** @type {any} */ (runs.value), items.value, driverRuns.value, moves.value, 10),
);
const found = computed(() => searchResults(items.value, text.value));
const cards = computed(() => statCards(stats.value, items.value));
const allClasses = computed(() => classGroups(items.value).map((g) => g.key));
const groups = computed(() => {
  switch (tab.value) {
    case 'class':
      return classGroups(found.value).filter((g) => !pickedClass.value || g.key === pickedClass.value);
    case 'group':
      return runGroupGroups(found.value, event.value?.runGroups ?? []);
    default:
      return [];
  }
});
const flat = computed(() => (tab.value === 'pax' ? paxOrder(found.value) : overallOrder(found.value)));
/** @param {{ drivers: import('../../results.js').ResultItem[] }} g */
// Any finished run, DNFs and reruns included, puts a class in the results: only a class nobody
// has run in yet is a list of names.
const hasTimes = (g) => g.drivers.some((p) => p.totalRuns > 0);
// The Classes view shows every class (a phone pages through them), so it ignores the class chips.
// Classes with times first, so a card of names-only waiting classes doesn't lead the board.
const boardGroups = computed(() => {
  const groups =
    tab.value === 'group'
      ? runGroupGroups(found.value, event.value?.runGroups ?? [])
      : classGroups(found.value);
  return [...groups.filter(hasTimes), ...groups.filter((g) => !hasTimes(g))];
});
const flatBoard = computed(() => ({
  label: tab.value === 'pax' ? 'PAX results' : 'Overall results',
  rank: /** @type {'pax' | 'overall'} */ (tab.value === 'pax' ? 'pax' : 'overall'),
  drivers: flat.value,
}));
const classCounts = computed(() =>
  classGroups(found.value).map((g) => ({ key: g.key, count: g.drivers.length })),
);
const starredLists = computed(() =>
  combinedTab.value ? [] : starredTables(items.value, starred.value, dayTab.value),
);
const combinedFound = computed(() =>
  shownBoard.value
    ? /** @type {import('../../api/events.js').CombinedLine[]} */ (
        searchResults(/** @type {any} */ (shownBoard.value.lines), text.value)
      )
    : [],
);
const combinedFlat = computed(() =>
  combinedOrder(combinedFound.value, tab.value === 'combined-pax' ? 'combined-pax' : 'combined'),
);
const combinedGroups = computed(() => combinedClassGroups(combinedFound.value));

// The combined board: this day's from day 2 on, day 2's on day 1 (its rows' "Combined: P3").
const boardEventId = computed(() => boardEventOf(multiDay.value, event.value?.id));
// Day 1 doesn't hear day 2's finishes on its own stream, so it also follows day 2's results.
const { updatedAt: boardUpdatedAt } = useEventResults(
  computed(() => (myDay.value === 1 ? boardEventId.value : null)),
);
const { board, reload: loadBoard } = useCombinedBoard(
  boardEventId,
  computed(() => [updatedAt.value, boardUpdatedAt.value]),
);
const shownBoard = computed(() => (combinedDay.value ? board.value : null));
const rowCombined = computed(() => combinedTexts(board.value, myDay.value));
const combinedTopCards = computed(() => combinedCards(shownBoard.value));

// The brief highlight on what just changed. Followed on the event's whole data, not on what a tab
// or a search shows, so switching views highlights nothing.
const live = () => snapshotAt.value !== null && settled.value;
const scope = () => eventId.value;
const changes = useChanges(
  computed(() => items.value.map((p) => ({ ...p, runs: driverRuns.value.get(p.id) ?? [] }))),
  {
    ...RESULT_RULES,
    // The rows show every run, so a cone on an old run counts too.
    row: (p) => [RESULT_RULES.row(p), p.runs.map(runContent)],
    ready: live,
    scope,
  },
);
const runChanges = useChanges(runs, { ...RUN_RULES, ready: () => settled.value, scope });
const cardChanges = useChanges(cards, { ...CARD_RULES, ready: live, scope });
const combinedChanges = useChanges(() => shownBoard.value?.lines ?? [], {
  ...COMBINED_RULES,
  ready: () => shownBoard.value !== null,
  scope,
});
const combinedCardChanges = useChanges(combinedTopCards, {
  ...CARD_RULES,
  ready: () => shownBoard.value !== null,
  scope,
});
const sideChanges = computed(() => (combinedTab.value ? combinedCardChanges : cardChanges));
/** On a combined tab the top times are the combined ones. */
const sideCards = computed(() => (combinedTab.value ? combinedTopCards.value : cards.value));

// "Updated 3 s ago", ticking.
const now = ref(Date.now());
const updated = computed(() => updatedText(updatedAt.value, now.value));

/** A run opens its detail page (splits, cones by station, places after it). */
/** @param {{ id: number }} r */
const runHref = (r) => `/c/${club.value?.shortName}/events/${event.value?.id}/runs/${r.id}`;
/** A car's photos on the event's Photos page (phase-13), while the club shows photos. */
const photosHref = computed(() =>
  club.value?.photosEnabled
    ? (/** @type {{ id: number }} */ d) =>
        `/c/${club.value?.shortName}/events/${event.value?.id}/photos?car=${d.id}`
    : null,
);

/** What every result list passes on to its rows. */
const rowProps = computed(() => ({
  runs: driverRuns.value,
  runGroups: runGroups.value,
  starred: starred.value,
  open: open.value,
  runHref,
  photosHref: photosHref.value,
  seasonRanks: seasonRanks.value,
  combinedTexts: rowCombined.value,
  changes,
}));

/** @param {number} id */
function toggle(id) {
  const next = new Set(open.value);
  if (next.has(id)) next.delete(id);
  else {
    next.add(id);
    refreshSeasonRanks();
    // Day 1 doesn't hear day 2's results: read its board again for the row's combined place.
    if (myDay.value === 1) loadBoard();
  }
  open.value = next;
}
/** @param {string} carNumber */
function star(carNumber) {
  starred.value = toggleStarred(starred.value, carNumber, storage);
}

async function load() {
  const mine = ++loadCount;
  loading.value = true;
  error.value = '';
  event.value = null;
  multiDay.value = null;
  try {
    await clubs.load();
    const { event: got, multiDay: days } = await eventsApi.getEvent(Number(route.params.id));
    if (mine !== loadCount || got.clubId !== club.value?.id) return;
    event.value = got;
    multiDay.value = days ?? null;
  } catch (err) {
    if (mine === loadCount) error.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (mine === loadCount) loading.value = false;
  }
}

/**
 * Run groups (and the multi-day chain) come with the event, not the results stream, so fetch them
 * again quietly whenever a fresh results snapshot arrives (a reconnect, or a registration change that may have moved
 * drivers into a new group) and when a driver shows up in a group this page doesn't know.
 */
async function refreshRunGroups() {
  const id = eventId.value;
  if (id === null) return;
  const mine = loadCount;
  try {
    const { event: got, multiDay: days } = await eventsApi.getEvent(id);
    if (mine === loadCount && event.value?.id === got.id) {
      event.value = { ...event.value, runGroups: got.runGroups };
      // Linking or unlinking a day also sends a fresh snapshot: pick up the new chain, so the
      // combined tabs come or go, and read the board again (or drop it).
      if (JSON.stringify(days ?? null) !== JSON.stringify(multiDay.value)) {
        multiDay.value = days ?? null;
        loadBoard();
      }
    }
  } catch {
    // Keep the groups we have; the next snapshot tries again.
  }
}
watch(snapshotAt, (at, before) => {
  if (at !== null && before !== null) refreshRunGroups();
});
watch(
  () => items.value.some((p) => p.runGroupId !== null && !runGroups.value.has(p.runGroupId)),
  (unknown) => {
    if (unknown && event.value) refreshRunGroups();
  },
);

/** @type {ReturnType<typeof setInterval> | null} */
let ticker = null;
onMounted(() => {
  load();
  ticker = setInterval(() => {
    now.value = Date.now();
  }, 1000);
});
onBeforeUnmount(() => {
  loadCount++;
  if (ticker) clearInterval(ticker);
});
watch(() => route.params.id, load);
</script>

<template>
  <section class="results-page" :class="`view-${view}`">
    <p v-if="error" class="alert" role="alert">{{ error }}</p>
    <p v-if="loading" class="muted">Loading…</p>
    <EmptyState v-else-if="!event" title="No event here" text="This event doesn’t exist or was deleted." />
    <template v-else>
      <!-- One line on a laptop (the way back, the title, the views, how fresh it is); two on a
           phone (back and title, then the views and how fresh it is). -->
      <header class="res-head">
        <div class="res-title">
          <RouterLink v-if="club" class="res-back" :to="`/c/${club.shortName}/events/${event.id}`">← {{ event.name }}</RouterLink>
          <span v-if="club" class="res-sep" aria-hidden="true">/</span>
          <h1>Results</h1>
        </div>
        <div class="res-bar">
          <nav class="views" aria-label="Results view">
            <RouterLink
              v-for="v in RESULT_VIEWS"
              :key="v.key"
              class="view-link"
              :to="viewTo(v.key)"
              :aria-current="view === v.key ? 'page' : undefined"
              replace
            ><component :is="VIEW_ICONS[v.key]" :size="16" aria-hidden="true" />{{ v.label }}</RouterLink>
          </nav>
          <span class="res-status muted small" data-testid="updated" aria-live="off">
            <span>{{ runs.length }} {{ runs.length === 1 ? 'run' : 'runs' }}</span><span class="status-sep" aria-hidden="true"> · </span><span class="fresh">{{ updated }}</span>
          </span>
          <button v-if="canInstall" class="btn" type="button" @click="install"><Download :size="18" aria-hidden="true" /> Install app</button>
        </div>
      </header>
      <p v-if="multiDay && club" class="muted" data-testid="multi-day-banner">
        Day {{ myDay }} of {{ multiDay.name }}<template v-if="lastDay && lastDay.eventId !== event.id"> ·
          <RouterLink :to="`/c/${club.shortName}/events/${lastDay.eventId}/results?tab=combined`">Combined results on {{ lastDay.name }} →</RouterLink></template>
      </p>
      <p v-if="status !== 'connected'" class="alert" role="status" data-testid="reconnecting">
        Reconnecting… the results below may be behind and will catch up by themselves.
      </p>

      <!-- The Table view's top times: one strip across the page. -->
      <aside v-if="(view === 'table' || combinedTab) && sideCards.length > 0" class="ttod" :data-testid="combinedTab ? 'combined-ttod' : 'ttod'" aria-label="Top times">
        <TtodCard v-for="card in sideCards" :key="card.key" v-highlight="sideChanges.at(card.key)" :card="card" />
      </aside>

      <section v-if="view === 'table' && starredLists.length > 0" class="card" aria-labelledby="starred-title" data-testid="starred">
        <h2 id="starred-title" class="small-heading">Starred <span class="muted small">· {{ tabs.find((t) => t.key === tab)?.label }} places</span></h2>
        <ResultsTable
          v-for="list in starredLists"
          :key="list.key"
          :drivers="list.drivers"
          :rank="list.rank"
          label="Starred drivers"
          v-bind="rowProps"
          inline-runs
          @toggle="toggle"
          @star="star"
        />
      </section>

      <!-- Tabs, search and classes; in the Table view they stay at the top while the list scrolls. -->
      <ResultsTools
        v-model:tab="tab"
        v-model:text="text"
        v-model:picked-class="pickedClass"
        class="tools"
        :tabs="tabs"
        :classes="tab === 'class' && view !== 'classes' && loaded && found.length > 0 ? allClasses : []"
      />

      <div id="results-panel" role="tabpanel" :aria-labelledby="`tab-${tab}`">
        <template v-if="combinedTab">
          <p v-if="!shownBoard" class="muted">Loading combined results…</p>
          <p v-else-if="combinedFound.length === 0" class="muted">No driver matches “{{ text }}”.</p>
          <template v-else-if="tab === 'combined-class'">
            <section v-for="g in combinedGroups" :key="g.key" class="group" :aria-labelledby="`group-combined-${g.key}`">
              <h2 :id="`group-combined-${g.key}`" class="group-title">
                {{ g.key }} <span class="muted small">({{ g.lines.length }})<template v-if="g.usesPax"> · PAX times</template></span>
              </h2>
              <CombinedTable :lines="g.lines" :days="shownBoard.days" :kind="g.usesPax ? 'classPax' : 'class'" :label="`${g.key} combined results`" :changes="combinedChanges" />
            </section>
          </template>
          <CombinedTable
            v-else
            :lines="combinedFlat"
            :days="shownBoard.days"
            :kind="tab === 'combined-pax' ? 'pax' : 'overall'"
            :label="tab === 'combined-pax' ? 'Combined PAX results' : 'Combined results'"
            :changes="combinedChanges"
          />
        </template>
        <p v-else-if="!loaded" class="muted">Loading results…</p>
        <EmptyState v-else-if="items.length === 0" title="No drivers yet" text="Results appear here as soon as drivers are registered." />
        <p v-else-if="found.length === 0" class="muted">No driver matches “{{ text }}”.</p>

        <ResultsClassBoard
          v-else-if="view === 'classes'"
          :groups="tab === 'class' || tab === 'group' ? boardGroups : []"
          :flat="tab === 'pax' || tab === 'overall' ? flatBoard : null"
          :group-rank="tab === 'group' ? 'group' : 'class'"
          :cards="cards"
          :card-changes="cardChanges"
          :row-props="rowProps"
          @toggle="toggle"
          @star="star"
        />

        <ResultsLiveBoard
          v-else-if="view === 'live'"
          v-model:picked-class="pickedClass"
          :follows="follows"
          :finishes="finishes"
          :cards="cards"
          :card-changes="cardChanges"
          :changes="changes"
          :run-changes="runChanges"
          :classes="classCounts"
          :show-classes="tab === 'class'"
          @star="star"
        >
          <template v-if="tab === 'class' || tab === 'group'">
            <section v-for="g in groups" :key="g.key" class="group" :class="{ waiting: !hasTimes(g) }" :aria-labelledby="`group-${tab}-${g.key}`">
              <h2 :id="`group-${tab}-${g.key}`" class="group-title">
                {{ g.label }} <span class="muted small">({{ g.drivers.length }})<template v-if="g.usesPax"> · PAX times</template><template v-if="!hasTimes(g)"> · no runs yet</template></span>
              </h2>
              <ResultsTable
                v-if="hasTimes(g)"
                :drivers="g.drivers"
                :rank="tab === 'group' ? 'overall' : g.usesPax ? 'classPax' : 'class'"
                :label="`${g.label} results`"
                v-bind="rowProps"
                :moves="tab === 'class' ? moves : undefined"
                @toggle="toggle"
                @star="star"
              />
              <WaitingDrivers v-else :drivers="g.drivers" :label="`${g.label} results`" :starred="starred" @star="star" />
            </section>
          </template>
          <ResultsTable
            v-else
            :drivers="flat"
            :rank="tab === 'pax' ? 'pax' : 'overall'"
            :label="tab === 'pax' ? 'PAX results' : 'Overall results'"
            v-bind="rowProps"
            @toggle="toggle"
            @star="star"
          />
        </ResultsLiveBoard>

        <template v-else-if="tab === 'class' || tab === 'group'">
          <section v-for="g in groups" :key="g.key" class="group" :class="{ waiting: !hasTimes(g) }" :aria-labelledby="`group-${tab}-${g.key}`">
            <h2 :id="`group-${tab}-${g.key}`" class="group-title">
              {{ g.label }} <span class="muted small">({{ g.drivers.length }})<template v-if="g.usesPax"> · PAX times</template><template v-if="!hasTimes(g)"> · no runs yet</template></span>
            </h2>
            <ResultsTable
              v-if="hasTimes(g)"
              :drivers="g.drivers"
              :rank="tab === 'group' ? 'overall' : g.usesPax ? 'classPax' : 'class'"
              :label="`${g.label} results`"
              v-bind="rowProps"
              inline-runs
              align-runs
              @toggle="toggle"
              @star="star"
            />
            <!-- Nobody in the group has a time yet: their names on a line, not rows of dashes. -->
            <WaitingDrivers v-else :drivers="g.drivers" :label="`${g.label} results`" :starred="starred" @star="star" />
          </section>
        </template>

        <ResultsTable
          v-else
          :drivers="flat"
          :rank="tab === 'pax' ? 'pax' : 'overall'"
          :label="tab === 'pax' ? 'PAX results' : 'Overall results'"
          v-bind="rowProps"
          inline-runs
          align-runs
          @toggle="toggle"
          @star="star"
        />
      </div>
    </template>
  </section>
</template>

<style scoped>
.results-page {
  /* Named so the Live view's class chips hide exactly when its class list shows (both by width). */
  container: results-page / inline-size;
  display: grid;
  gap: var(--space-3);
}
.res-head {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-4);
  align-items: center;
  justify-content: space-between;
}
/* The way back, then the title, on one line like PageHeader's `back`. */
.res-title {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-2);
  align-items: baseline;
}
.res-head h1 {
  margin: 0;
  font-size: var(--font-size-4);
}
.res-sep {
  color: var(--color-text-muted);
}
.res-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-3);
}
.views {
  display: flex;
  gap: var(--space-1);
}
.view-link {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  min-height: var(--tap-target);
  padding: 0 var(--space-3);
  border: var(--border-width) solid var(--color-border);
  border-radius: var(--radius-pill);
  color: var(--color-text);
  font-size: var(--font-size-1);
  text-decoration: none;
}
.view-link[aria-current='page'] {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-weight: bold;
}
.res-status {
  white-space: nowrap;
}
/* A phone: the views on the left, the run count over how fresh it is on the right. */
@media (max-width: 39.99rem) {
  .res-head {
    gap: var(--space-2);
  }
  .res-bar {
    width: 100%;
    gap: var(--space-2);
  }
  .view-link {
    padding: 0 var(--space-2);
  }
  .res-status {
    display: grid;
    margin-left: auto;
    text-align: right;
  }
  .status-sep {
    display: none;
  }
}
/* The Table view's top times: one swipeable strip on a phone, one row across a wider screen. */
.ttod {
  display: grid;
  grid-auto-columns: minmax(9.5rem, 42%);
  grid-auto-flow: column;
  gap: var(--space-2);
  overflow-x: auto;
  scroll-snap-type: x mandatory;
  padding-bottom: var(--space-1);
}
.ttod > * {
  scroll-snap-align: start;
}
.ttod :deep(.ttod-card) {
  padding: var(--space-2) var(--space-3);
}
.ttod :deep(.ttod-card[data-stat='ttod']) {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
}
.ttod :deep(.value) {
  font-size: var(--font-size-3);
  font-weight: bold;
}
.ttod :deep(.who),
.ttod :deep(.label) {
  overflow: hidden;
  font-size: var(--font-size-1);
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (min-width: 40rem) {
  .ttod {
    grid-auto-flow: row;
    grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr));
    overflow-x: visible;
  }
}
.small-heading {
  margin: 0 0 var(--space-2);
  font-size: var(--font-size-2);
}
.view-table .tools {
  position: sticky;
  top: 0;
  z-index: 2;
}
/* A laptop: the Live view's class list on the left takes the place of the class chips. */
@container results-page (min-width: 70rem) {
  .view-live .tools :deep(.classes) {
    display: none;
  }
}
.group-title {
  margin: var(--space-4) 0 var(--space-1);
  font-size: var(--font-size-3);
}
.group.waiting {
  padding: 0 var(--space-3) var(--space-3);
  border: var(--border-width) dashed var(--color-border);
  border-radius: var(--radius-2);
  margin-top: var(--space-3);
}
.group.waiting .group-title {
  margin-top: var(--space-3);
}
</style>
