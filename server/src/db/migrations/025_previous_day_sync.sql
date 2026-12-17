-- SPDX-License-Identifier: AGPL-3.0-only
-- Live sync: entries of day 2 and later now carry `previousDayId` (their link to the day before),
-- so live can list an earlier day's drivers who didn't come back on its combined board
-- (conversion/sync-protocol.md "Multi-day events", live L22). The participants trigger already
-- fires when the link changes (016); days published before this upgrade send their whole event
-- next, so live gets the links at once.
UPDATE sync_state SET needs_full = 1, full_gen = full_gen + 1
WHERE event_id IN (SELECT id FROM events WHERE multi_day_id IS NOT NULL AND day_number > 1);
