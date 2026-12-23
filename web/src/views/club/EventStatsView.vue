<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  Event stats (phase-18 P18.2): the numbers a club gets asked for, for one event. People, runs,
  times, the flow of the day, workers, timer and photos, live during the day (asked again at most
  every 5 seconds while results or registration change) and final after. Club and event admins
  only (`stats.view`): it names drivers without runs and first-timers.
-->
<script setup>
import { Download, Printer } from '@lucide/vue';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { eventStatsCsvUrl, getEventStats } from '../../api/stats.js';
import BarChart from '../../components/charts/BarChart.vue';
import StatTile from '../../components/charts/StatTile.vue';
import StatTiles from '../../components/charts/StatTiles.vue';
import Timeline from '../../components/charts/Timeline.vue';
import PageHeader from '../../components/PageHeader.vue';
import { useEventPage } from '../../composables/useEventPage.js';
import { formatEventDate } from '../../eventForm.js';
import {
  clockTime,
  coneRateText,
  durationText,
  entryText,
  gapText,
  IDLE_REFRESH_MS,
  noRunsLabel,
  REFRESH_MS,
  shareText,
  throttle,
  timeText,
  workerRows,
} from '../../eventStats.js';
import { EVENTS } from '../../realtime/socket.js';
import { joinStream } from '../../realtime/stream.js';
import { REG_MESSAGES } from '../../registration.js';
import { RESULTS_MESSAGES } from '../../timeKeeper.js';

const { club, event, eventId, loading, error } = useEventPage();
/** @type {import('vue').Ref<import('../../api/stats.js').EventStats | null>} */
const stats = ref(null);
const loadError = ref('');
let asked = 0;

async function read() {
  const id = eventId.value;
  if (id === null) return;
  const mine = ++asked;
  try {
    const got = await getEventStats(id);
    if (mine !== asked || id !== eventId.value) return;
    stats.value = got;
    loadError.value = '';
  } catch (err) {
    if (mine === asked) loadError.value = err instanceof Error ? err.message : String(err);
  }
}

const refresh = throttle(read, REFRESH_MS);
/** @type {(() => void)[]} */
let leave = [];
// Some numbers change with no stream message (a reset start, a time with no car, a photo sent),
// so a live page also asks again now and then.
const idle = setInterval(() => {
  if (stats.value && !stats.value.event.final) refresh.call();
}, IDLE_REFRESH_MS);
watch(
  eventId,
  (id) => {
    for (const stop of leave) stop();
    leave = [];
    refresh.stop();
    stats.value = null;
    if (id === null) return;
    read();
    // Every message of both streams, even ones that change nothing here, so the stream's seq
    // stays whole (AGENTS.md, realtime gotcha).
    const handlers = { onInit: () => refresh.call(), onMessage: () => refresh.call() };
    leave = [
      joinStream(id, 'results', EVENTS.RESULTS_INIT, RESULTS_MESSAGES, handlers),
      joinStream(id, 'reg', EVENTS.REG_INIT, REG_MESSAGES, handlers),
    ];
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  clearInterval(idle);
  for (const stop of leave) stop();
  refresh.stop();
  asked++;
});

const base = computed(() =>
  club.value && event.value ? `/c/${club.value.shortName}/events/${event.value.id}` : '',
);
const s = computed(() => stats.value);
const hasRuns = computed(() => (s.value?.runs.runs ?? 0) > 0);
const peopleExtras = computed(() => {
  const p = s.value?.people;
  if (!p) return [];
  return [
    ['Members', p.members],
    ['Non-members', p.nonMembers],
    ['Ladies', p.ladies],
    ['Rookies', p.rookies],
    ['FUN', p.fun],
  ].filter(([, n]) => Number(n) > 0);
});
const classBars = computed(() =>
  (s.value?.people.classes ?? []).map((c) => ({ label: c.name, value: c.count })),
);
const groupBars = computed(() =>
  (s.value?.people.runGroups ?? []).map((g) => ({ label: g.name, value: g.count, color: g.color })),
);
const stationBars = computed(() =>
  (s.value?.runs.coneStations ?? []).map((c) => ({ label: `#${c.station}`, value: c.cones })),
);
const ttods = computed(() => {
  const t = s.value?.times;
  if (!t) return [];
  return /** @type {const} */ ([
    ['TTOD', t.ttod],
    ['PAX TTOD', t.pax],
    ['Ladies’ TTOD', t.womens],
    ['FUN TTOD', t.fun],
  ]).filter(([, stat]) => stat.entry);
});
const funCounts = computed(() => {
  const r = s.value?.runs;
  if (!r) return [];
  return /** @type {const} */ ([
    ['Cone killer', r.coneKiller, r.coneKiller.count === 1 ? 'cone' : 'cones'],
    ['Most DNFs', r.mostDnfs, r.mostDnfs.count === 1 ? 'DNF' : 'DNFs'],
    ['Most reruns', r.mostReruns, r.mostReruns.count === 1 ? 'rerun' : 'reruns'],
  ]).filter(([, stat]) => stat.entry && stat.count > 0);
});
const timerHeats = computed(() => s.value?.timer.heats ?? []);
const timerTotal = computed(() => {
  const t = s.value?.timer;
  return t
    ? t.unmatchedFinishes + t.resetStarts + t.resetFinishes + t.removedStarts + t.handTimed
    : 0;
});
</script>

<template>
  <section class="stack event-stats">
    <PageHeader
      title="Stats"
      :back="base"
      :back-label="event?.name ?? ''"
      :description="event ? formatEventDate(event.date) : ''"
    >
      <template v-if="s" #actions>
        <span class="status" :class="{ final: s.event.final }" data-testid="stats-status">
          {{ s.event.final ? 'Final' : 'Live: updates as runs come in' }}
        </span>
        <RouterLink class="btn" :to="`${base}/stats/print`"><Printer :size="16" aria-hidden="true" /> Print report</RouterLink>
        <a class="btn" :href="eventStatsCsvUrl(s.event.id)" download><Download :size="16" aria-hidden="true" /> CSV</a>
      </template>
    </PageHeader>
    <p v-if="error || loadError" class="alert" role="alert">{{ error || loadError }}</p>
    <p v-if="(loading && !event) || (event && !s && !loadError)" class="muted">Loading…</p>

    <template v-if="s">
      <section v-if="s.weekend" class="card stack" aria-labelledby="weekend-h" data-testid="stats-weekend">
        <h2 id="weekend-h">Weekend so far</h2>
        <StatTiles live>
          <StatTile label="Days" :value="s.weekend.days" />
          <StatTile label="Drivers" :value="s.weekend.drivers" detail="each counted once" />
          <StatTile label="Entries" :value="s.weekend.entries" />
          <StatTile label="Runs" :value="s.weekend.runs" />
          <StatTile label="Cones" :value="s.weekend.cones" />
        </StatTiles>
      </section>

      <section class="card stack" aria-labelledby="people-h" data-testid="stats-people">
        <h2 id="people-h">People</h2>
        <StatTiles live>
          <StatTile label="Entries" :value="s.people.entries" :detail="`${s.people.drivers} drivers`" />
          <StatTile label="Checked in" :value="s.people.checkedIn" :detail="shareText(s.people.checkedIn, s.people.entries)" />
          <StatTile label="Teched" :value="s.people.teched" :detail="shareText(s.people.teched, s.people.entries)" />
          <StatTile label="Paid" :value="s.people.paid" :detail="shareText(s.people.paid, s.people.entries)" />
          <StatTile
            :label="noRunsLabel(s.event.final)"
            :value="s.people.noRuns"
            :detail="`${s.people.noRunsCheckedIn} checked in, ${s.people.noRunsNotCheckedIn} not`"
          />
          <StatTile label="First-timers" :value="s.people.firstTimers" detail="first event at the club" />
        </StatTiles>
        <p v-if="peopleExtras.length" class="extras">
          <span v-for="[name, n] in peopleExtras" :key="name">{{ name }} <strong>{{ n }}</strong></span>
        </p>
        <div v-if="s.people.entries > 0" class="cols">
          <div class="stack-sm">
            <h3>Classes by size</h3>
            <BarChart :items="classBars" unit="entries" label="Entries per class" />
          </div>
          <div v-if="groupBars.length" class="stack-sm">
            <h3>Run groups</h3>
            <BarChart :items="groupBars" unit="entries" label="Entries per run group" />
          </div>
        </div>
        <div class="cols">
          <details v-if="s.people.noRunsList.length" data-testid="stats-no-runs">
            <summary>{{ noRunsLabel(s.event.final) }} ({{ s.people.noRuns }})</summary>
            <ul class="names">
              <li v-for="e in s.people.noRunsList" :key="e.id">
                {{ entryText(e) }}<span class="muted">{{ e.checkedIn ? ' · checked in' : '' }}</span>
              </li>
            </ul>
          </details>
          <details v-if="s.people.firstTimerList.length" data-testid="stats-first-timers">
            <summary>First-timers ({{ s.people.firstTimers }})</summary>
            <ul class="names">
              <li v-for="e in s.people.firstTimerList" :key="e?.id">{{ entryText(e) }}</li>
            </ul>
          </details>
        </div>
      </section>

      <section class="card stack" aria-labelledby="runs-h" data-testid="stats-runs">
        <h2 id="runs-h">Runs</h2>
        <p v-if="!hasRuns" class="muted">No runs yet.</p>
        <template v-else>
          <StatTiles live>
            <StatTile label="Runs" :value="s.runs.runs" :detail="`${s.runs.runsPerDriver} per driver`" />
            <StatTile label="Cones" :value="s.runs.cones" :detail="coneRateText(s.runs.runsPerCone)" />
            <StatTile label="DNFs" :value="s.runs.dnfs" />
            <StatTile label="Off course" :value="s.runs.offCourse" />
            <StatTile label="Reruns" :value="s.runs.reruns" />
          </StatTiles>
          <div v-if="stationBars.length" class="stack-sm">
            <h3>Cones by station</h3>
            <BarChart :items="stationBars" unit="cones" label="Cones per Cone Counter station" />
          </div>
          <p v-if="funCounts.length" class="extras">
            <span v-for="[name, stat, unit] in funCounts" :key="name">
              {{ name }}: <strong>{{ stat.entry?.name }}</strong> ({{ stat.count }} {{ unit }})
            </span>
          </p>
        </template>
      </section>

      <section v-if="hasRuns" class="card stack" aria-labelledby="times-h" data-testid="stats-times">
        <h2 id="times-h">Times</h2>
        <StatTiles live>
          <StatTile v-for="[name, stat] in ttods" :key="name" :label="name" :value="timeText(stat.ms)" :detail="entryText(stat.entry)" />
          <StatTile
            v-if="s.times.closestClass"
            label="Closest class"
            :value="s.times.closestClass.group"
            :detail="`1st to 2nd: ${gapText(s.times.closestClass.gapMs)} s`"
          />
          <StatTile label="Course time" :value="timeText(s.times.courseTimeMs)" detail="median clean run" />
        </StatTiles>
        <div class="cols">
          <div v-if="s.times.classGaps.length" class="stack-sm">
            <h3>Class gaps, 1st to 2nd</h3>
            <table class="table">
              <thead><tr><th scope="col">Class</th><th scope="col">Gap</th><th scope="col">1st</th></tr></thead>
              <tbody>
                <tr v-for="g in s.times.classGaps" :key="g.group">
                  <td>{{ g.group }}</td>
                  <td class="num">{{ gapText(g.gapMs) }}</td>
                  <td>{{ g.first?.name }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-if="s.times.improvements.length" class="stack-sm">
            <h3>Biggest improvements</h3>
            <table class="table">
              <thead><tr><th scope="col">Driver</th><th scope="col">First</th><th scope="col">Best</th><th scope="col">Gained</th></tr></thead>
              <tbody>
                <tr v-for="i in s.times.improvements" :key="i.entry?.id">
                  <td>{{ i.entry?.name }}</td>
                  <td class="num">{{ timeText(i.firstMs) }}</td>
                  <td class="num">{{ timeText(i.bestMs) }}</td>
                  <td class="num">{{ gapText(i.gainMs) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section v-if="hasRuns" class="card stack" aria-labelledby="flow-h" data-testid="stats-flow">
        <h2 id="flow-h">Flow of the day</h2>
        <StatTiles live>
          <StatTile label="First start" :value="clockTime(s.flow.firstStart)" />
          <StatTile label="Last finish" :value="clockTime(s.flow.lastFinish)" />
          <StatTile label="Runs per hour" :value="s.flow.runsPerHour" detail="while heats ran" />
          <StatTile
            label="Longest gap"
            :value="s.flow.longestGap ? durationText(s.flow.longestGap.ms) : 'None'"
            :detail="s.flow.longestGap ? `at ${clockTime(s.flow.longestGap.fromAt)}, heat ${s.flow.longestGap.session}` : 'nothing over 30 s'"
          />
        </StatTiles>
        <div v-for="h in s.flow.heats" :key="h.session" class="stack-sm heat" :data-testid="`stats-heat-${h.session}`">
          <h3>
            Heat {{ h.session }}
            <span class="muted heat-sum">{{ clockTime(h.firstStart) }}–{{ clockTime(h.lastFinish) }} · {{ durationText(h.lengthMs) }} · {{ h.runs }} runs · {{ h.runsPerHour }} an hour</span>
          </h3>
          <Timeline
            :first-start="h.firstStart"
            :last-finish="h.lastFinish"
            :finishes="h.finishes"
            :gaps="h.gaps"
            :label="`Heat ${h.session}: ${h.runs} runs from ${clockTime(h.firstStart)} to ${clockTime(h.lastFinish)}, ${h.gaps.length} long gaps`"
          />
          <ul v-if="h.gaps.length" class="gaps">
            <li v-for="g in h.gaps" :key="g.fromAt">
              <strong>{{ durationText(g.ms) }}</strong> with nothing on course at {{ clockTime(g.fromAt) }}
              <span v-if="g.before || g.after" class="muted">
                (after #{{ g.before?.carNumber ?? '?' }}, before #{{ g.after?.carNumber ?? '?' }})
              </span>
            </li>
          </ul>
        </div>
      </section>

      <section v-if="s.workers.assigned > 0" class="card stack" aria-labelledby="workers-h" data-testid="stats-workers">
        <h2 id="workers-h">Workers</h2>
        <StatTiles live>
          <StatTile label="Assigned" :value="s.workers.assigned" />
          <StatTile label="Checked in" :value="s.workers.checkedIn" :detail="shareText(s.workers.checkedIn, s.workers.assigned)" />
        </StatTiles>
        <div class="cols">
          <div v-for="h in s.workers.heats" :key="h.session" class="stack-sm">
            <h3>Heat {{ h.session }}</h3>
            <table class="table">
              <thead><tr><th scope="col">Station</th><th scope="col">Assigned</th><th scope="col">Checked in</th></tr></thead>
              <tbody>
                <tr v-for="w in workerRows(h.stations).rows" :key="w.station" :class="{ short: w.checkedIn < w.assigned }">
                  <td>{{ w.station }}</td>
                  <td class="num">{{ w.assigned }}</td>
                  <td class="num">{{ w.checkedIn }}</td>
                </tr>
              </tbody>
            </table>
            <p v-if="workerRows(h.stations).empty.length" class="muted small">
              Nobody on: {{ workerRows(h.stations).empty.join(', ') }}
            </p>
          </div>
        </div>
      </section>

      <section class="card stack" aria-labelledby="timer-h" data-testid="stats-timer">
        <h2 id="timer-h">Timer</h2>
        <p v-if="!hasRuns && timerTotal === 0" class="muted">No runs yet.</p>
        <StatTiles v-else live>
          <StatTile label="Times with no car" :value="s.timer.unmatchedFinishes" detail="finishes nothing was queued for" />
          <StatTile label="Reset starts" :value="s.timer.resetStarts" />
          <StatTile label="Reset finishes" :value="s.timer.resetFinishes" />
          <StatTile label="Starts removed" :value="s.timer.removedStarts" />
          <StatTile label="Hand-timed runs" :value="s.timer.handTimed" detail="manual timer or typed in" />
        </StatTiles>
        <table v-if="timerTotal > 0 && timerHeats.length > 1" class="table">
          <thead>
            <tr><th scope="col">Heat</th><th scope="col">No car</th><th scope="col">Reset starts</th><th scope="col">Reset finishes</th><th scope="col">Starts removed</th><th scope="col">Hand-timed</th></tr>
          </thead>
          <tbody>
            <tr v-for="h in timerHeats" :key="h.session">
              <td>{{ h.session }}</td>
              <td class="num">{{ h.unmatchedFinishes }}</td>
              <td class="num">{{ h.resetStarts }}</td>
              <td class="num">{{ h.resetFinishes }}</td>
              <td class="num">{{ h.removedStarts }}</td>
              <td class="num">{{ h.handTimed }}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section class="card stack" aria-labelledby="photos-h" data-testid="stats-photos">
        <h2 id="photos-h">Photos</h2>
        <StatTiles live>
          <StatTile label="Event photos" :value="s.photos.eventApproved" detail="approved" />
          <StatTile label="Car photos" :value="s.photos.carPhotos" />
          <StatTile label="Waiting for review" :value="s.photos.waiting" />
        </StatTiles>
        <p v-if="base" class="links">
          <RouterLink :to="`${base}/photos`">Gallery</RouterLink>
          <RouterLink v-if="s.photos.waiting" :to="`${base}/photos/review`">Review photos</RouterLink>
        </p>
      </section>
    </template>
  </section>
</template>

<style scoped>
.event-stats h2 {
  margin: 0;
  font-size: var(--font-size-3);
}
.event-stats h3 {
  margin: 0;
  font-size: var(--font-size-2);
}
.stack-sm > * + * {
  margin-top: var(--space-2);
}
.status {
  padding: var(--space-1) var(--space-3);
  border-radius: var(--radius-pill);
  background: var(--color-accent-soft);
  font-size: var(--font-size-1);
  font-weight: 600;
}
.status.final {
  background: var(--color-surface-2);
}
.cols {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr));
  gap: var(--space-4);
}
.extras {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-4);
  margin: 0;
}
.names {
  margin: var(--space-2) 0 0;
  padding-left: var(--space-4);
}
.heat-sum {
  display: block;
  font-size: var(--font-size-1);
  font-weight: normal;
}
.gaps {
  margin: 0;
  padding-left: var(--space-4);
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
.table .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.short td {
  background: var(--color-warn-soft);
}
.small {
  font-size: var(--font-size-1);
  margin: 0;
}
.links {
  display: flex;
  gap: var(--space-4);
  margin: 0;
}
</style>
