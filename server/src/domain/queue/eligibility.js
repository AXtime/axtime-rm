// SPDX-License-Identifier: AGPL-3.0-only

// Who may be queued (Chris, 2026-12-16): an event can refuse cars that aren't registered, aren't
// checked in, or haven't passed tech, so the Car Queuer can't send a car out that registration
// hasn't seen. Off by default, as rm, which queued anyone. Someone who may run timing (Time Keeper
// and admins) can queue a refused car anyway.

/**
 * What a car needs before it can be queued, each level including the ones before it:
 * - `off`: anyone, unknown cars too (rm's behaviour).
 * - `registered`: a registered driver; no "unknown car".
 * - `checked_in`: a registered driver who has checked in.
 * - `teched`: checked in and passed tech.
 */
export const QUEUE_CHECKS = /** @type {const} */ (['off', 'registered', 'checked_in', 'teched']);

/** @typedef {typeof QUEUE_CHECKS[number]} QueueCheck */

/** Why a car can't be queued, as the API sends it in `error.reason` for apps to act on. */
export const QUEUE_REFUSALS = /** @type {const} */ ([
  'not_registered',
  'not_checked_in',
  'not_teched',
]);

/** @typedef {typeof QUEUE_REFUSALS[number]} QueueRefusalReason */

/**
 * Why this car can't be queued under the event's check, or null when it can.
 * @param {QueueCheck} check
 * @param {{ carNumber: string, checkedIn?: boolean, teched?: boolean, isPlaceholder?: boolean } | null} entry
 *   The driver, or null for an unknown car.
 * @returns {{ reason: QueueRefusalReason, message: string } | null}
 */
export function queueRefusal(check, entry) {
  if (check === 'off') return null;
  if (!entry || entry.isPlaceholder) {
    return {
      reason: 'not_registered',
      message: 'Only registered cars can be queued. Send the driver to registration.',
    };
  }
  if (check === 'registered') return null;
  if (!entry.checkedIn) {
    return {
      reason: 'not_checked_in',
      message: `Car ${entry.carNumber} isn’t checked in yet. Send the driver to check-in.`,
    };
  }
  if (check === 'teched' && !entry.teched) {
    return {
      reason: 'not_teched',
      message: `Car ${entry.carNumber} hasn’t passed tech yet. Send it to tech.`,
    };
  }
  return null;
}

/**
 * The club's choice for its new events, kept in its settings as `queueCheck`; anything missing or
 * unreadable is `off`.
 * @param {{ settings?: Record<string, unknown> }} club
 * @returns {QueueCheck}
 */
export function clubQueueCheck(club) {
  const value = club.settings?.queueCheck;
  return QUEUE_CHECKS.find((check) => check === value) ?? 'off';
}
