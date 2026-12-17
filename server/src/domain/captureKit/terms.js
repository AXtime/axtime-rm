// SPDX-License-Identifier: AGPL-3.0-only

// What a club agrees to when it sends a timer test recording (P5.9; Chris, 2026-12-16): the
// page shows it beside the box, the zip keeps it, and live.axti.me records that it was agreed.
// Recordings sent stay private; only one a developer picks becomes a test fixture, anonymized.

export const CONSENT_TEXT =
  'This recording may be used, anonymized, as test data for AXti.me RM. It holds what the timer sent, the notes typed during the test, and the club name and note below if you add them.';

/** The same agreement for an event day's recording, which also carries the day's run times. */
export const EVENT_CONSENT_TEXT =
  'This recording may be used, anonymized, as test data for AXti.me RM. It holds what the timer sent and the day’s run times (no driver names or car numbers), and the club name and note below if you add them.';

/** The same agreement for an anonymized event-day recording (phase-17 P17.6). */
export const RECORDING_CONSENT_TEXT =
  'This recording may be used as test data for AXti.me RM. It is the anonymized copy: every driver, member and worker has a made-up name, and emails, phone numbers, addresses, member numbers and notes are left out. It holds the day’s registrations, runs and timer times, and the club name and note below if you add them.';
