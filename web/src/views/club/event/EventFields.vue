<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The settings of an event: used by the New event page and Event setup. Edits the `form` object
     it is given (from eventForm.js); the parent saves it. -->
<script setup>
import { computed } from 'vue';
import FormField from '../../../components/FormField.vue';
import SelectField from '../../../components/SelectField.vue';
import { QUEUE_CHECK_OPTIONS } from '../../../queueCheck.js';

/** Event-day recording (phase 17): the club's switch decides, or this event isn't recorded. */
const recordingOptions = [
  { value: 'club', label: 'As the club’s settings say (on unless the club turned it off)' },
  { value: 'off', label: 'Off for this event' },
];

const props = defineProps({
  /** @type {import('vue').PropType<import('../../../eventForm.js').EventForm>} */
  form: { type: Object, required: true },
  fields: { type: Object, default: () => ({}) },
  /** @type {import('vue').PropType<{ id: number, year: number }[]>} */
  seasons: { type: Array, required: true },
  /**
   * A multi-day event's word on season points (phase-14 P14.5b): `part` locks the switch on an
   * earlier day of a weekend scored once, `whole` explains it on the last day.
   * @type {import('vue').PropType<{ kind: 'part' | 'whole', text: string } | null>}
   */
  pointsNote: { type: Object, default: null },
});

/** @param {string} key */
const err = (key) => /** @type {Record<string, string>} */ (props.fields)[key] ?? '';
const seasonOptions = computed(() =>
  props.seasons.map((s) => ({ value: String(s.id), label: `${s.year} season` })),
);
const coneModes = [
  { value: 'advanced', label: 'Advanced (cones per run, by station)' },
  { value: 'basic', label: 'Basic (cones on the run only)' },
];
</script>

<template>
  <div class="event-fields stack">
    <fieldset>
      <legend>Event</legend>
      <div class="grid">
        <FormField v-model="form.name" label="Event name" :error="err('name')" required />
        <FormField v-model="form.date" label="Date" type="date" :error="err('date')" required />
        <SelectField v-model="form.seasonId" label="Season" :options="seasonOptions" :error="err('seasonId')" />
        <FormField v-model="form.locationName" label="Location" :error="err('locationName')" />
        <FormField v-model="form.courseDesigner" label="Course designer" :error="err('courseDesigner')" />
      </div>
    </fieldset>

    <fieldset v-if="form.resultsSettled !== undefined">
      <legend>Settled results</legend>
      <label class="check">
        <input v-model="form.resultsSettled" type="checkbox" />
        Keep the results as they were published
      </label>
      <p class="muted">
        Nothing scores this event again. Untick and save to correct its runs: the next change or
        recalculation scores the whole event with RM 3's rules, which can move places and points. Importing
        the RM 2 backup again brings the published results back.
      </p>
    </fieldset>

    <fieldset>
      <legend>Points</legend>
      <div class="grid">
        <div class="points-switch">
          <label class="check">
            <input v-model="form.countsForPoints" type="checkbox" :disabled="pointsNote?.kind === 'part'" />
            Counts for season points
          </label>
          <p v-if="pointsNote" class="muted small" data-testid="points-note">{{ pointsNote.text }}</p>
        </div>
        <FormField
          v-model="form.eventNumber"
          label="Event number in the season"
          :error="err('eventNumber')"
          hint="0 if it isn't a points event"
        />
      </div>
    </fieldset>

    <fieldset>
      <legend>Runs</legend>
      <div class="grid">
        <FormField v-model="form.sessions" label="Sessions (heats)" :error="err('sessions')" />
        <FormField
          v-model="form.maxRunsPerDriver"
          label="Runs that count per driver"
          :error="err('maxRunsPerDriver')"
          hint="0 for no limit"
        />
        <FormField v-model="form.conePenaltySeconds" label="Cone penalty (seconds)" :error="err('conePenaltyMs')" />
        <FormField v-model="form.numberOfSplits" label="Split times" :error="err('numberOfSplits')" hint="0 if the timer has no splits" />
        <SelectField v-model="form.coneCounterMode" label="Cone counting" :options="coneModes" :error="err('coneCounterMode')" />
        <SelectField
          v-model="form.queueCheck"
          label="Who can be queued"
          :options="QUEUE_CHECK_OPTIONS"
          :error="err('queueCheck')"
          hint="The Car Queuer can't queue anyone else; the Time Keeper can still queue them"
        />
        <SelectField
          v-model="form.recording"
          label="Event-day recording"
          :options="recordingOptions"
          :error="err('recording')"
          hint="A record of the day on this computer, to find out later what went wrong. Turning it off removes today’s."
        />
        <label class="check">
          <input v-model="form.uniqueNumberPerClass" type="checkbox" />
          Car numbers only need to be unique within a class
        </label>
      </div>
    </fieldset>
  </div>
</template>

<style scoped>
.points-switch p {
  margin: var(--space-1) 0 0;
}
fieldset {
  display: grid;
  gap: var(--space-3);
  border: 0;
  padding: 0;
  margin: 0;
}
legend {
  font-weight: 600;
  font-size: var(--font-size-3);
  margin-bottom: var(--space-2);
}
.grid {
  display: grid;
  gap: var(--space-3);
  grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
}
.event-fields :deep(.field) {
  align-content: start;
}
.event-fields :deep(.field input),
.event-fields :deep(.field select) {
  width: 100%;
  min-width: 0;
}
</style>
