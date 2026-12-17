-- SPDX-License-Identifier: AGPL-3.0-only
-- Multi-day events (phase-14 P14.5b): a run that finishes on day 2 or later also keeps what it did
-- for the driver's combined results, for the announcer ("Combined P3 in SS ▲2, +0.412 to P2"),
-- beside the single-day snapshot of 006. 0 on day 1 and on other events. The sync wire picks its
-- fields by name, so nothing new goes to live.axti.me.
ALTER TABLE runs ADD COLUMN rank_combined_overall INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN rank_combined_overall_change INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN rank_combined_class INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN rank_combined_class_change INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN diff_prev_combined_ms INTEGER NOT NULL DEFAULT 0;
