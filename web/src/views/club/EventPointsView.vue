<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  Event points (phase 6, P6.5; was "Event leaderboard"). Public. The class and PAX points this
  event earns, live as times come in, from the season's points tables. The race-day Leaderboard
  is the season standings as of this event (as rm's event leaderboard was), one link away.
  Class pills jump to one class, and starred classes (this device only) come first.
-->
<script setup>
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import * as seasonsApi from '../../api/seasons.js';
import { pickedClassOf, pinStarred } from '../../classPins.js';
import ClassPicker from '../../components/ClassPicker.vue';
import ClassStarButton from '../../components/ClassStarButton.vue';
import EmptyState from '../../components/EmptyState.vue';
import PageHeader from '../../components/PageHeader.vue';
import { useChanges } from '../../composables/useChanges.js';
import { useCombinedBoard } from '../../composables/useCombinedBoard.js';
import { useEventPage } from '../../composables/useEventPage.js';
import { useEventResults } from '../../composables/useEventResults.js';
import { useStarredClasses } from '../../composables/useStarredClasses.js';
import {
  BOARDS,
  boardOf,
  boardTimeText,
  classBoards,
  paxBoard,
  pointsAreSet,
  pointsText,
} from '../../leaderboard.js';
import { combinedPointsClassBoards, combinedPointsPaxBoard } from '../../multiDay.js';

const route = useRoute();
const router = useRouter();
const { club, event, eventId, multiDay, loading, error, showError } = useEventPage();
const { items, loaded, updatedAt, snapshotAt } = useEventResults(eventId, { onError: showError });

// Multi-day events (phase-14 P14.5b). A weekend that scores season points once scores them on
// its last day from the combined places: that day's boards are the combined ones, and the earlier
// days say so. A weekend that scores each day has a link to the combined results.
const myDay = computed(
  () => multiDay.value?.days.find((d) => d.eventId === eventId.value)?.dayNumber ?? 0,
);
const lastDay = computed(() => multiDay.value?.days.at(-1) ?? null);
const scoredOnce = computed(() => multiDay.value?.pointsFrom === 'combined');
const combinedPoints = computed(
  () => scoredOnce.value && myDay.value > 1 && lastDay.value?.eventId === eventId.value,
);
const { board: combinedBoard } = useCombinedBoard(
  computed(() => (combinedPoints.value ? eventId.value : null)),
  updatedAt,
);
const shownLoaded = computed(() => (combinedPoints.value ? combinedBoard.value !== null : loaded.value));
const shownCount = computed(() =>
  combinedPoints.value ? (combinedBoard.value?.lines.length ?? 0) : items.value.length,
);

const board = computed({
  get: () => boardOf(route.query.board),
  set: (value) =>
    router.replace({ query: { ...route.query, board: value === 'class' ? undefined : value } }),
});
const { starred, toggle: toggleStar } = useStarredClasses(() => String(route.params.clubShort));
const allClasses = computed(() =>
  pinStarred(
    combinedPoints.value
      ? /** @type {ReturnType<typeof classBoards>} */ (
          /** @type {unknown} */ (combinedPointsClassBoards(combinedBoard.value?.lines ?? []))
        )
      : classBoards(items.value),
    starred.value,
  ),
);
const classKeys = computed(() => allClasses.value.map((g) => g.key));
// The class pill picked, kept in the address (?class=SS) so a TV can show one class.
const pickedClass = computed({
  get: () => pickedClassOf(route.query.class, classKeys.value),
  set: (value) => router.replace({ query: { ...route.query, class: value || undefined } }),
});
const classes = computed(() =>
  allClasses.value.filter((g) => !pickedClass.value || g.key === pickedClass.value),
);
const pax = computed(() =>
  combinedPoints.value
    ? /** @type {ReturnType<typeof paxBoard>} */ (
        /** @type {unknown} */ (combinedPointsPaxBoard(combinedBoard.value?.lines ?? []))
      )
    : paxBoard(items.value),
);
// The brief highlight on what just changed, on both boards whichever shows.
/** @param {string} board @param {import('../../leaderboard.js').BoardRow} r */
const rowKey = (board, r) => `${board}:${r.driver.id}`;
const changes = useChanges(
  () => [
    ...allClasses.value.flatMap((g) => g.rows.map((r) => ({ key: rowKey('class', r), r }))),
    ...pax.value.map((r) => ({ key: rowKey('pax', r), r })),
  ],
  {
    key: ({ key }) => key,
    row: ({ r }) => [r.driver.carNumber, r.driver.className, r.timeMs],
    // Both move with other drivers' times too (class points can be a share of the winner's).
    parts: { place: ({ r }) => r.place, points: ({ r }) => r.pointsE3 },
    ready: () => (combinedPoints.value ? combinedBoard.value !== null : snapshotAt.value !== null),
    scope: () => `${eventId.value}:${combinedPoints.value}`,
  },
);
const tablesSet = computed(() =>
  combinedPoints.value
    ? pointsAreSet(
        (combinedBoard.value?.lines ?? []).map((l) => ({
          rankClass: l.rankCombinedClass,
          rankPax: l.rankCombinedPax,
          classPointsE3: l.classPointsE3,
          paxPointsE3: l.paxPointsE3,
        })),
      )
    : pointsAreSet(items.value),
);
// The season's year, for the link to its standings as of this event.
/** @type {import('vue').Ref<number | null>} */
const seasonYear = ref(null);
watch(
  event,
  async (e) => {
    seasonYear.value = null;
    if (!e) return;
    try {
      const { items } = await seasonsApi.listSeasons(e.clubId);
      if (event.value?.id === e.id) seasonYear.value = items.find((s) => s.id === e.seasonId)?.year ?? null;
    } catch {
      // Without the year the page just leaves the link out.
    }
  },
  { immediate: true },
);
const standingsHref = computed(() =>
  club.value && event.value && seasonYear.value
    ? `/c/${club.value.shortName}/seasons/${seasonYear.value}/standings?asOf=${event.value.id}${board.value === 'pax' ? '&board=pax' : ''}`
    : null,
);
/** @param {{ carNumber: string, firstName: string, lastName: string }} d */
const who = (d) => `#${d.carNumber} ${d.firstName} ${d.lastName}`;
</script>

<template>
  <section class="stack">
    <p v-if="error" class="alert" role="alert">{{ error }}</p>
    <p v-if="loading" class="muted">Loading…</p>
    <EmptyState v-else-if="!event" title="No event here" text="This event doesn’t exist or was deleted." />

    <template v-else>
      <PageHeader title="Event points" :back="club ? `/c/${club.shortName}/events/${event.id}` : ''" :back-label="event.name" />
      <p v-if="!event.countsForPoints" class="alert" role="status" data-testid="no-points">This event doesn’t count for season points. The points below show what each place would earn.</p>
      <template v-if="multiDay && club && lastDay">
        <p v-if="combinedPoints" class="muted" data-testid="points-combined">Points for the whole {{ multiDay.name }}, from the combined results of every day. It is one event in the season standings.</p>
        <p v-else-if="scoredOnce" class="alert" role="status" data-testid="points-part-of">
          Counts as part of {{ multiDay.name }}: season points come from the combined results on {{ lastDay.name }}. The points below show what each place would earn today.
          <RouterLink :to="`/c/${club.shortName}/events/${lastDay.eventId}/points`">Points for {{ multiDay.name }} →</RouterLink>
        </p>
        <p v-else-if="myDay > 1" class="muted" data-testid="points-each-day">
          Every day of {{ multiDay.name }} scores its own points.
          <RouterLink :to="`/c/${club.shortName}/events/${eventId}/results?tab=combined`">Combined results →</RouterLink>
        </p>
      </template>

      <p v-if="shownLoaded && !tablesSet" class="alert" role="status" data-testid="no-tables">Every placed driver has 0 points so far. If that’s not expected, an organizer can check the season’s points tables on the season page.</p>

      <div class="tabs" role="tablist" aria-label="Points by">
        <button
          v-for="b in BOARDS"
          :id="`board-${b.key}`"
          :key="b.key"
          type="button"
          role="tab"
          class="tab"
          :aria-selected="board === b.key"
          aria-controls="board-panel"
          @click="board = b.key"
        >{{ b.label }}</button>
      </div>

      <div id="board-panel" role="tabpanel" :aria-labelledby="`board-${board}`">
        <p v-if="!shownLoaded" class="muted">Loading points…</p>
        <EmptyState v-else-if="shownCount === 0" title="No drivers yet" text="Points appear here as times come in." />
        <template v-else-if="board === 'class'">
        <ClassPicker v-model="pickedClass" class="pills" :classes="classKeys" :starred="starred" label="Show class" />
        <div class="groups">
          <section v-for="g in classes" :key="g.key" class="card group" :class="{ pinned: starred.includes(g.key) }" :aria-labelledby="`lb-${g.key}`">
            <div class="group-head">
              <h2 :id="`lb-${g.key}`">{{ g.label }}<span v-if="g.usesPax" class="muted small"> · PAX times</span></h2>
              <ClassStarButton :name="g.key" :starred="starred.includes(g.key)" @toggle="toggleStar" />
            </div>
            <table class="board" :data-class="g.key">
              <thead>
                <tr>
                  <th scope="col" class="num">Place</th>
                  <th scope="col">Driver</th>
                  <th scope="col" class="num">{{ combinedPoints ? (g.usesPax ? 'Combined PAX' : 'Combined') : g.usesPax ? 'PAX time' : 'Best' }}</th>
                  <th scope="col" class="num">Points</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="r in g.rows" :key="r.driver.id" v-highlight="changes.at(rowKey('class', r))">
                  <td v-highlight="changes.at(rowKey('class', r), 'place')" class="num">{{ r.place || '—' }}</td>
                  <td>{{ who(r.driver) }}</td>
                  <td class="num">{{ boardTimeText(r.timeMs) }}</td>
                  <td v-highlight="changes.at(rowKey('class', r), 'points')" class="num points">{{ r.place ? pointsText(r.pointsE3) : '—' }}</td>
                </tr>
              </tbody>
            </table>
          </section>
        </div>
        </template>
        <div v-else class="card pax-card">
          <table class="board" data-testid="pax-board">
            <thead>
              <tr>
                <th scope="col" class="num">Place</th>
                <th scope="col">Driver</th>
                <th scope="col">Class</th>
                <th scope="col" class="num">{{ combinedPoints ? 'Combined PAX' : 'PAX time' }}</th>
                <th scope="col" class="num">Points</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in pax" :key="r.driver.id" v-highlight="changes.at(rowKey('pax', r))">
                <td v-highlight="changes.at(rowKey('pax', r), 'place')" class="num">{{ r.place }}</td>
                <td>{{ who(r.driver) }}</td>
                <td>{{ r.driver.className }}</td>
                <td class="num">{{ boardTimeText(r.timeMs) }}</td>
                <td v-highlight="changes.at(rowKey('pax', r), 'points')" class="num points">{{ pointsText(r.pointsE3) }}</td>
              </tr>
            </tbody>
          </table>
          <p v-if="pax.length === 0" class="muted">No PAX places yet.</p>
        </div>
      </div>
      <p v-if="standingsHref"><RouterLink :to="standingsHref" data-testid="season-standings-link">Leaderboard: season standings as of this event</RouterLink></p>
    </template>
  </section>
</template>

<style scoped>
.tabs {
  display: flex;
  gap: var(--space-1);
  overflow-x: auto;
  border-bottom: var(--border-width) solid var(--color-border);
}
.tab {
  flex: none;
  min-height: var(--tap-target);
  padding: 0 var(--space-3);
  border: 0;
  border-bottom: var(--space-1) solid transparent;
  background: none;
  color: var(--color-text);
  font: inherit;
  cursor: pointer;
}
.tab[aria-selected='true'] {
  border-bottom-color: var(--color-accent);
  font-weight: bold;
}
/* Each class is a card, and the cards flow into columns: a laptop or TV shows several classes
   at once instead of one long list (UI redesign, step 14). */
#board-panel {
  margin-top: var(--space-3);
}
.groups {
  display: grid;
  gap: var(--space-3);
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 24rem), 1fr));
  align-items: start;
}
.pills {
  margin-bottom: var(--space-3);
}
.group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin-bottom: var(--space-1);
}
.group h2 {
  margin: 0;
  font-size: var(--font-size-3);
}
/* A starred class stands out a little, as starred cars do on the results page. */
.group.pinned {
  box-shadow: inset var(--space-1) 0 0 var(--color-accent);
}
.pax-card {
  max-width: 56rem;
}
.board {
  width: 100%;
  border-collapse: collapse;
}
.board th,
.board td {
  padding: var(--space-1) var(--space-2);
  border-bottom: var(--border-width) solid var(--color-border);
  text-align: left;
}
.board .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.points {
  font-weight: bold;
}
</style>
