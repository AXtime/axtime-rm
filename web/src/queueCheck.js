// SPDX-License-Identifier: AGPL-3.0-only

// Who may be queued (Chris, 2026-12-16): the choices on Event setup and Club settings, and what
// the Car Queuer and Time Keeper show for a car the event's check refuses. The rule itself is the
// server's (domain/queue/eligibility.js), shared so the screen says the same before it asks.

import { QUEUE_REFUSALS, queueRefusal } from '../../server/src/domain/queue/eligibility.js';

/** @typedef {import('../../server/src/domain/queue/eligibility.js').QueueCheck} QueueCheck */

/** The setting's choices, loosest first. */
export const QUEUE_CHECK_OPTIONS = Object.freeze([
  { value: 'off', label: 'Anyone, unknown cars too' },
  { value: 'registered', label: 'Registered cars only' },
  { value: 'checked_in', label: 'Checked-in cars only' },
  { value: 'teched', label: 'Checked in and passed tech' },
]);

/** Short tags for a driver card, by refusal reason. */
const TAGS = Object.freeze({
  not_registered: 'Not registered',
  not_checked_in: 'Not checked in',
  not_teched: 'No tech',
});

/**
 * Why the event's check would refuse this entry, as a tag for its card and the message to show,
 * or null when it can be queued (or the screen doesn't know the entry's check-in and tech).
 * @param {QueueCheck | undefined} check
 * @param {{ carNumber: string, checkedIn?: boolean, teched?: boolean, isPlaceholder?: boolean } | null} entry
 *   null for an unknown car.
 * @returns {{ reason: string, tag: string, message: string } | null}
 */
export function queueBlock(check, entry) {
  // An older server sends no check-in on the queuer's list: let it decide.
  if (entry && entry.checkedIn === undefined) return null;
  const refused = queueRefusal(check ?? 'off', entry);
  return refused ? { ...refused, tag: TAGS[refused.reason] } : null;
}

/**
 * Whether an API error is the queue check refusing a car, which a Time Keeper may override.
 * @param {unknown} err
 */
export const isQueueRefusal = (err) =>
  err instanceof Error &&
  QUEUE_REFUSALS.some((reason) => reason === /** @type {{ reason?: unknown }} */ (err).reason);
