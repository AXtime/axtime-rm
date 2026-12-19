<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!--
  Printable event report (phase-18 P18.6): an event's numbers (one sheet for a typical event) to
  hand or email to a board or region: people, runs, times, classes by size, the flow of each heat
  and workers. Names are left off unless "Include names" is ticked, since a report like this
  travels further than the club. Club and event admins only (`stats.view`).
-->
<script setup>
import { Printer } from '@lucide/vue';
import { computed, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { getEventStats } from '../../api/stats.js';
import EmptyState from '../../components/EmptyState.vue';
import { useEventPage } from '../../composables/useEventPage.js';
import { formatEventDate } from '../../eventForm.js';
import { clockTime, durationText, entryText, gapText, noRunsLabel, timeText } from '../../eventStats.js';

const { club, event, eventId, loading, error } = useEventPage();
/** @type {import('vue').Ref<import('../../api/stats.js').EventStats | null>} */
const stats = ref(null);
const loadError = ref('');
const withNames = ref(false);

watch(
  eventId,
  async (id) => {
    stats.value = null;
    loadError.value = '';
    if (id === null) return;
    try {
      const got = await getEventStats(id);
      if (id === eventId.value) stats.value = got;
    } catch (err) {
      loadError.value = err instanceof Error ? err.message : String(err);
    }
  },
  { immediate: true },
);

const s = computed(() => stats.value);
const back = computed(() =>
  club.value && event.value ? `/c/${club.value.shortName}/events/${event.value.id}/stats` : '',
);
/** A TTOD line: the time, and the driver when names are on. */
const ttods = computed(() => {
  const t = s.value?.times;
  if (!t) return [];
  return /** @type {const} */ ([
    ['TTOD', t.ttod],
    ['PAX TTOD', t.pax],
    ['Ladies’ TTOD', t.womens],
    ['FUN TTOD', t.fun],
  ])
    .filter(([, stat]) => stat.ms > 0)
    .map(([label, stat]) => ({
      label,
      text: withNames.value && stat.entry ? `${timeText(stat.ms)} ${entryText(stat.entry)}` : timeText(stat.ms),
    }));
});
/** [label, value] pairs for a section's numbers. */
const people = computed(() => {
  const p = s.value?.people;
  if (!p) return [];
  return [
    ['Entries', p.entries],
    ['Drivers', p.drivers],
    ['Checked in', p.checkedIn],
    ['Teched', p.teched],
    ['Paid', p.paid],
    [noRunsLabel(Boolean(s.value?.event.final)), p.noRuns],
    ['First-timers', p.firstTimers],
    ['Members', p.members],
    ['Non-members', p.nonMembers],
    ['Ladies', p.ladies],
    ['Rookies', p.rookies],
    ['FUN', p.fun],
  ];
});
const runs = computed(() => {
  const r = s.value?.runs;
  if (!r) return [];
  return [
    ['Runs', r.runs],
    ['Runs per driver', r.runsPerDriver],
    ['Cones', r.cones],
    ['Cones per run', r.conesPerRun],
    ['DNFs', r.dnfs],
    ['Off course', r.offCourse],
    ['Reruns', r.reruns],
  ];
});
const print = () => window.print();
</script>

<template>
  <section class="stack print-stats">
    <p v-if="back" class="no-print"><RouterLink :to="back">← Stats</RouterLink></p>
    <p v-if="error || loadError" class="alert" role="alert">{{ error || loadError }}</p>
    <p v-if="loading" class="muted">Loading…</p>
    <EmptyState v-else-if="!event" title="No event here" text="This event doesn’t exist or was deleted." />

    <template v-else>
      <div class="head">
        <div>
          <h1>{{ event.name }}: event report</h1>
          <p class="muted">
            {{ [club?.name, formatEventDate(event.date), event.locationName].filter(Boolean).join(' · ') }}
          </p>
        </div>
        <div class="controls no-print">
          <label class="check"><input v-model="withNames" type="checkbox" data-testid="include-names" /> Include names</label>
          <button class="btn btn-primary" type="button" :disabled="!s" @click="print">
            <Printer :size="18" aria-hidden="true" /> Print
          </button>
        </div>
      </div>
      <p v-if="!s" class="muted">Loading…</p>

      <template v-else>
        <div class="cols">
          <section aria-labelledby="p-people">
            <h2 id="p-people">People</h2>
            <table class="sheet">
              <tbody>
                <tr v-for="[label, value] in people" :key="label">
                  <th scope="row">{{ label }}</th>
                  <td class="num">{{ value }}</td>
                </tr>
              </tbody>
            </table>
          </section>
          <section aria-labelledby="p-runs">
            <h2 id="p-runs">Runs</h2>
            <table class="sheet">
              <tbody>
                <tr v-for="[label, value] in runs" :key="label">
                  <th scope="row">{{ label }}</th>
                  <td class="num">{{ value }}</td>
                </tr>
              </tbody>
            </table>
          </section>
          <section aria-labelledby="p-times">
            <h2 id="p-times">Times</h2>
            <table class="sheet" data-testid="print-times">
              <tbody>
                <tr v-for="t in ttods" :key="t.label">
                  <th scope="row">{{ t.label }}</th>
                  <td class="num">{{ t.text }}</td>
                </tr>
                <tr v-if="s.times.courseTimeMs > 0">
                  <th scope="row">Course time</th>
                  <td class="num">{{ timeText(s.times.courseTimeMs) }}</td>
                </tr>
                <tr v-if="s.times.closestClass">
                  <th scope="row">Closest class</th>
                  <td class="num">{{ s.times.closestClass.group }} ({{ gapText(s.times.closestClass.gapMs) }})</td>
                </tr>
              </tbody>
            </table>
          </section>
        </div>

        <section v-if="s.people.classes.length" aria-labelledby="p-classes">
          <h2 id="p-classes">Classes by size</h2>
          <p class="classes">
            <span v-for="c in s.people.classes" :key="c.name">{{ c.name }} {{ c.count }}</span>
          </p>
        </section>

        <section v-if="s.flow.heats.length" aria-labelledby="p-flow">
          <h2 id="p-flow">Flow of the day</h2>
          <table class="sheet wide">
            <thead>
              <tr>
                <th scope="col">Heat</th>
                <th scope="col" class="num">First start</th>
                <th scope="col" class="num">Last finish</th>
                <th scope="col" class="num">Length</th>
                <th scope="col" class="num">Runs</th>
                <th scope="col" class="num">Runs an hour</th>
                <th scope="col" class="num">Longest gap</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="h in s.flow.heats" :key="h.session">
                <th scope="row">{{ h.session }}</th>
                <td class="num">{{ clockTime(h.firstStart) }}</td>
                <td class="num">{{ clockTime(h.lastFinish) }}</td>
                <td class="num">{{ durationText(h.lengthMs) }}</td>
                <td class="num">{{ h.runs }}</td>
                <td class="num">{{ h.runsPerHour }}</td>
                <td class="num">{{ h.gaps[0] ? durationText(h.gaps[0].ms) : '–' }}</td>
              </tr>
            </tbody>
          </table>
        </section>

        <section v-if="s.workers.assigned" aria-labelledby="p-workers">
          <h2 id="p-workers">Workers</h2>
          <p>{{ s.workers.checkedIn }} of {{ s.workers.assigned }} assigned workers checked in.</p>
        </section>

        <section v-if="withNames && (s.people.firstTimerList.length || s.people.noRunsList.length)" class="cols" data-testid="print-names">
          <div v-if="s.people.firstTimerList.length">
            <h2>First-timers</h2>
            <p class="names">{{ s.people.firstTimerList.map((e) => entryText(e)).join(', ') }}</p>
          </div>
          <div v-if="s.people.noRunsList.length">
            <h2>{{ noRunsLabel(s.event.final) }}</h2>
            <p class="names">{{ s.people.noRunsList.map((e) => entryText(e)).join(', ') }}</p>
          </div>
        </section>
      </template>
    </template>
  </section>
</template>

<style scoped>
.print-stats h1 {
  margin: 0;
  font-size: var(--font-size-4);
}
.print-stats h2 {
  margin: 0 0 var(--space-2);
  font-size: var(--font-size-2);
}
.head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: start;
  gap: var(--space-3);
}
.controls {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}
.check {
  display: flex;
  align-items: center;
  gap: var(--space-1);
}
.cols {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
  gap: var(--space-4);
}
.sheet {
  width: 100%;
  border-collapse: collapse;
}
.sheet th,
.sheet td {
  padding: var(--space-1) var(--space-2);
  border-bottom: var(--border-width) solid var(--color-border-subtle);
  text-align: left;
}
.sheet tbody th {
  font-weight: normal;
}
.sheet .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.classes {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-3);
  margin: 0;
}
.names {
  margin: 0;
}
@media print {
  .no-print {
    display: none;
  }
  /* Smaller type and tighter gaps so a typical event fits one sheet; a very big one (many
     classes, or names included) runs onto a second page, sections kept whole. */
  .print-stats {
    font-size: var(--font-size-1);
  }
  .cols {
    gap: var(--space-2);
  }
  section {
    break-inside: avoid;
  }
}
</style>
