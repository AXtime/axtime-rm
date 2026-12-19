<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  Club stats (phase-18 P18.4): how the club is doing over the last 12 months, a season, or a
  season against another. Attendance, new and returning drivers, classes, sites, every event in a
  table (each opens its own stats), and the top attenders. Club and event admins only
  (`stats.view`): it names drivers. The range lives in the address, so a link opens the same view.
-->
<script setup>
import { Download } from '@lucide/vue';
import { computed, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { clubStatsCsvUrl, getClubStats } from '../../api/stats.js';
import {
  beforeLabel,
  changeText,
  queryFromRange,
  rangeFromQuery,
  rangeTitle,
  shortDate,
  signedText,
} from '../../clubStats.js';
import BarChart from '../../components/charts/BarChart.vue';
import LineChart from '../../components/charts/LineChart.vue';
import StatTile from '../../components/charts/StatTile.vue';
import StatTiles from '../../components/charts/StatTiles.vue';
import EmptyState from '../../components/EmptyState.vue';
import FilterChips from '../../components/FilterChips.vue';
import PageHeader from '../../components/PageHeader.vue';
import SelectField from '../../components/SelectField.vue';
import { timeText } from '../../eventStats.js';
import { useClubsStore } from '../../stores/clubs.js';

const route = useRoute();
const router = useRouter();
const clubs = useClubsStore();
const club = computed(() => clubs.byShort(String(route.params.clubShort)));
const base = computed(() => `/c/${String(route.params.clubShort)}`);

/** @type {import('vue').Ref<import('../../api/stats.js').ClubStats | null>} */
const stats = ref(null);
const error = ref('');
const loading = ref(true);
/** Seasons with runs, newest first, kept from the last answer so the pickers stay filled. */
/** @type {import('vue').Ref<number[]>} */
const seasons = ref([]);
const range = computed(() => rangeFromQuery(route.query));
let asked = 0;
/** The club the seasons belong to, so another club's seasons never fill the pickers. */
let seasonsOf = '';

async function load() {
  const mine = ++asked;
  loading.value = true;
  error.value = '';
  // Never leave the last report up while another loads or after a failed load, where it could
  // pass for the one asked for.
  stats.value = null;
  if (seasonsOf !== String(route.params.clubShort)) {
    seasons.value = [];
    seasonsOf = String(route.params.clubShort);
  }
  try {
    await clubs.load();
    const target = club.value;
    if (mine !== asked) return;
    if (!target) {
      error.value = 'No such club.';
      return;
    }
    const got = await getClubStats(target.id, range.value);
    if (mine !== asked) return;
    stats.value = got;
    seasons.value = got.seasons;
  } catch (err) {
    if (mine === asked) error.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (mine === asked) loading.value = false;
  }
}
watch(() => [route.params.clubShort, route.query.season, route.query.compare], load, {
  immediate: true,
});

/** @param {Partial<ReturnType<typeof rangeFromQuery>>} change */
function setRange(change) {
  const next = { ...range.value, ...change };
  if (next.mode !== '12m' && next.season === null) next.season = seasons.value[0] ?? null;
  if (next.mode === 'compare' && (next.compare === null || next.compare === next.season)) {
    next.compare = seasons.value.find((y) => y !== next.season) ?? null;
  }
  router.replace({ query: queryFromRange(next) });
}

const mode = computed({
  get: () => range.value.mode,
  set: (/** @type {string} */ value) =>
    setRange({ mode: /** @type {'12m' | 'season' | 'compare'} */ (value) }),
});
const modeOptions = computed(() => [
  { value: '12m', label: 'Last 12 months' },
  ...(seasons.value.length ? [{ value: 'season', label: 'Season' }] : []),
  ...(seasons.value.length > 1 ? [{ value: 'compare', label: 'Compare seasons' }] : []),
]);
const seasonOptions = computed(() =>
  seasons.value.map((y) => ({ value: String(y), label: String(y) })),
);
const season = computed({
  get: () => String(range.value.season ?? ''),
  set: (/** @type {string} */ v) => setRange({ season: Number(v) }),
});
const compare = computed({
  get: () => String(range.value.compare ?? ''),
  set: (/** @type {string} */ v) => setRange({ compare: Number(v) }),
});

const s = computed(() => stats.value);
const title = computed(() =>
  s.value ? rangeTitle(s.value.range, s.value.compare?.season ?? null) : '',
);
/** History shorter than the range: say where it starts, so a thin year isn't misread. */
const shortHistory = computed(() => {
  const st = s.value;
  if (!st || st.range.kind !== '12m') return '';
  if (!st.oldestEventDate) return '';
  return st.oldestEventDate > st.range.from
    ? `This club's results start on ${shortDate(st.oldestEventDate)}, so the 12 months aren't full yet.`
    : '';
});

const entriesChart = computed(() => {
  const st = s.value;
  if (!st) return [];
  /** @param {string} label @param {typeof st.events} rows */
  const line = (label, rows) => ({
    label,
    points: rows.map((r) => ({
      x: r.number,
      y: r.entries,
      title: `${r.name}, ${shortDate(r.date)}: ${r.entries} entries`,
    })),
  });
  if (st.compare) {
    return [line(String(st.range.season), st.events), line(String(st.compare.season), st.compare.events)];
  }
  return [line('Entries', st.events)];
});

const bucketBars = computed(() =>
  (s.value?.attendance ?? []).map((b) => ({
    label: `${b.label} ${b.label === '1' ? 'event' : 'events'}`,
    value: b.drivers,
  })),
);

/** Totals side by side when comparing: [label, this, other]. */
const compareRows = computed(() => {
  const st = s.value;
  if (!st?.compare) return [];
  const a = st.totals;
  const b = st.compare.totals;
  return /** @type {[string, number, number][]} */ ([
    ['Events', a.events, b.events],
    ['Entries', a.entries, b.entries],
    ['Drivers', a.drivers, b.drivers],
    ['Entries per event', a.averageEntries, b.averageEntries],
    ['First-timers', a.firstTimers, b.firstTimers],
    ['No-shows', a.noRuns, b.noRuns],
    ['Runs', a.runs, b.runs],
  ]);
});
</script>

<template>
  <section class="stack club-stats">
    <PageHeader title="Club stats" :description="club?.name ?? ''">
      <template v-if="club && s" #actions>
        <a class="btn" :href="clubStatsCsvUrl(club.id, range)" download data-testid="club-stats-csv"><Download :size="16" aria-hidden="true" /> Events CSV</a>
      </template>
    </PageHeader>

    <div class="range">
      <FilterChips v-model="mode" :options="modeOptions" label="Range" />
      <SelectField
        v-if="range.mode !== '12m' && seasonOptions.length"
        v-model="season"
        label="Season"
        :options="seasonOptions"
      />
      <SelectField
        v-if="range.mode === 'compare' && seasonOptions.length > 1"
        v-model="compare"
        label="Against"
        :options="seasonOptions.filter((o) => o.value !== season)"
      />
    </div>

    <p v-if="error" class="alert" role="alert">{{ error }}</p>
    <p v-if="loading && !s" class="muted">Loading…</p>

    <template v-if="s">
      <h2 class="range-title" data-testid="stats-range">{{ title }}</h2>
      <p v-if="shortHistory" class="note">{{ shortHistory }}</p>

      <EmptyState
        v-if="s.totals.events === 0 && !s.compare"
        title="No events with runs in this range"
        text="Events count once they have at least one finished run."
      />

      <template v-else>
        <section class="card stack" aria-labelledby="attendance-h" data-testid="stats-attendance">
          <h2 id="attendance-h">Attendance</h2>
          <StatTiles>
            <StatTile label="Events" :value="s.totals.events" />
            <StatTile label="Entries" :value="s.totals.entries" />
            <StatTile label="Drivers" :value="s.totals.drivers" detail="each counted once" />
            <StatTile label="Entries per event" :value="s.totals.averageEntries" />
            <StatTile label="First-timers" :value="s.totals.firstTimers" />
            <StatTile
              label="No-shows"
              :value="s.totals.noRuns"
              :detail="`${s.totals.noRunsPercent}% of entries`"
            />
          </StatTiles>
          <LineChart
            v-if="entriesChart.some((l) => l.points.length)"
            :series="entriesChart"
            unit="entries"
            x-label="Event"
            :label="s.compare ? 'Entries per event, both seasons, by event number' : 'Entries per event'"
          />
        </section>

        <section v-if="s.compare" class="card stack" aria-labelledby="compare-h" data-testid="stats-compare">
          <h2 id="compare-h">{{ s.range.season }} against {{ s.compare.season }}</h2>
          <table class="table">
            <thead>
              <tr>
                <th scope="col" />
                <th scope="col" class="num">{{ s.range.season }}</th>
                <th scope="col" class="num">{{ s.compare.season }}</th>
                <th scope="col" class="num">Change</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="[label, a, b] in compareRows" :key="label">
                <th scope="row">{{ label }}</th>
                <td class="num">{{ a }}</td>
                <td class="num">{{ b }}</td>
                <td class="num">{{ changeText(a, b) }}</td>
              </tr>
            </tbody>
          </table>
        </section>

        <section class="card stack" aria-labelledby="returning-h" data-testid="stats-returning">
          <h2 id="returning-h">New and returning</h2>
          <StatTiles>
            <StatTile label="First-timers" :value="s.retention.firstTimers" />
            <StatTile
              label="Came back"
:value="s.retention.counted ? `${s.retention.cameBack} of ${s.retention.counted}` : '–'"
              :detail="s.retention.counted
                ? `${Math.round((s.retention.cameBack * 100) / s.retention.counted)}% drove at a later event`
                : 'none to count yet'"
            />
          </StatTiles>
          <p class="small muted">
            First-timers from the last 60 days (since {{ shortDate(s.retention.cutoff) }}) aren't
            counted in "came back" yet.
          </p>
          <h3>Drivers by events driven</h3>
          <BarChart :items="bucketBars" unit="drivers" label="Drivers by events driven" />
        </section>

        <section v-if="s.classes.length" class="card stack" aria-labelledby="classes-h" data-testid="stats-classes">
          <h2 id="classes-h">Classes</h2>
          <p class="small muted">Entries per class against {{ beforeLabel(s.range) }}, growing first.</p>
          <div class="scroll">
            <table class="table">
              <thead>
                <tr>
                  <th scope="col">Class</th>
                  <th scope="col" class="num">Entries</th>
                  <th scope="col" class="num">{{ beforeLabel(s.range) }}</th>
                  <th scope="col" class="num">Change</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="c in s.classes" :key="c.name">
                  <th scope="row">{{ c.name }}</th>
                  <td class="num">{{ c.entries }}</td>
                  <td class="num">{{ c.before }}</td>
                  <td class="num">{{ signedText(c.change) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section v-if="s.sites.length" class="card stack" aria-labelledby="sites-h" data-testid="stats-sites">
          <h2 id="sites-h">Sites</h2>
          <div class="scroll">
            <table class="table">
              <thead>
                <tr>
                  <th scope="col">Site</th>
                  <th scope="col" class="num">Events</th>
                  <th scope="col" class="num">Runs an hour</th>
                  <th scope="col" class="num">Course time</th>
                  <th scope="col" class="num">Cones a run</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="site in s.sites" :key="site.location">
                  <th scope="row">{{ site.location || 'No site given' }}</th>
                  <td class="num">{{ site.events }}</td>
                  <td class="num">{{ site.runsPerHour || '–' }}</td>
                  <td class="num">{{ timeText(site.courseTimeMs) }}</td>
                  <td class="num">{{ site.conesPerRun }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section v-if="s.events.length" class="card stack" aria-labelledby="events-h" data-testid="stats-events">
          <h2 id="events-h">Events</h2>
          <div class="scroll">
            <table class="table events">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Event</th>
                  <th scope="col">Site</th>
                  <th scope="col" class="num">Entries</th>
                  <th scope="col" class="num">Drove</th>
                  <th scope="col" class="num">No-shows</th>
                  <th scope="col" class="num">First-timers</th>
                  <th scope="col" class="num">Runs</th>
                  <th scope="col" class="num">Runs an hour</th>
                  <th scope="col">TTOD</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="e in s.events" :key="e.id">
                  <td class="nowrap">{{ shortDate(e.date) }}</td>
                  <th scope="row">
                    <RouterLink :to="`${base}/events/${e.id}/stats`">{{ e.name }}</RouterLink>
                  </th>
                  <td>{{ e.location }}</td>
                  <td class="num">{{ e.entries }}</td>
                  <td class="num">{{ e.showedUp }}</td>
                  <td class="num">{{ e.noRuns }}</td>
                  <td class="num">{{ e.firstTimers }}</td>
                  <td class="num">{{ e.runs }}</td>
                  <td class="num">{{ e.runsPerHour || '–' }}</td>
                  <td>
                    <template v-if="e.ttod">{{ timeText(e.ttod.ms) }} {{ e.ttod.name }}</template>
                    <template v-else>–</template>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section v-if="s.topDrivers.length" class="card stack" aria-labelledby="drivers-h" data-testid="stats-drivers">
          <h2 id="drivers-h">Most events driven</h2>
          <ol class="drivers">
            <li v-for="(d, i) in s.topDrivers" :key="`${i}-${d.name}`">
              {{ d.name }} <span class="muted">{{ d.events }} {{ d.events === 1 ? 'event' : 'events' }}</span>
            </li>
          </ol>
        </section>
      </template>
    </template>
  </section>
</template>

<style scoped>
.club-stats h2 {
  margin: 0;
  font-size: var(--font-size-3);
}
.club-stats h3 {
  margin: 0;
  font-size: var(--font-size-2);
}
.range {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: var(--space-3);
}
.range-title {
  font-size: var(--font-size-2);
}
.note {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-2);
  background: var(--color-warn-soft);
}
.small {
  font-size: var(--font-size-1);
  margin: 0;
}
.scroll {
  overflow-x: auto;
}
.table {
  width: 100%;
  border-collapse: collapse;
}
.table th,
.table td {
  padding: var(--space-1) var(--space-2);
  border-bottom: var(--border-width) solid var(--color-border-subtle);
  text-align: left;
}
.table tbody th {
  font-weight: normal;
}
.table .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.nowrap {
  white-space: nowrap;
}
.drivers {
  margin: 0;
  padding-left: var(--space-5);
  columns: 2 14rem;
}
</style>
