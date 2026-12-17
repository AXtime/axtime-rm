// SPDX-License-Identifier: AGPL-3.0-only
import * as v from 'valibot';

// Bodies for the event-day recordings API (phase-17 P17.6).

const Text = (/** @type {number} */ max, /** @type {string} */ what) =>
  v.pipe(v.string(`${what} must be text`), v.trim(), v.maxLength(max, `${what} is too long`));

/** A note typed on the event page, so the moment is easy to find in the replay. */
export const MarkSchema = v.strictObject({
  text: v.pipe(Text(500, 'The note'), v.nonEmpty('Type a note')),
});

/** Send to AXti.me: only with the box ticked. */
export const SendRecordingSchema = v.strictObject({
  consent: v.literal(true, 'Tick the box to agree before sending'),
  club: v.optional(Text(100, 'The club name')),
  note: v.optional(Text(500, 'The note')),
});

/** How many recordings this computer keeps, and how much room they may take. */
export const RecordingLimitsSchema = v.strictObject({
  keep: v.pipe(
    v.number('Enter how many to keep'),
    v.integer('Enter a whole number'),
    v.minValue(1, 'Keep at least 1'),
    v.maxValue(500, 'Keep at most 500'),
  ),
  maxMb: v.pipe(
    v.number('Enter the room in MB'),
    v.integer('Enter a whole number of MB'),
    v.minValue(10, 'Give them at least 10 MB'),
    v.maxValue(100_000, 'At most 100,000 MB'),
  ),
});
