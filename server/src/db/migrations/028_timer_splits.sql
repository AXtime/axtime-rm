-- SPDX-License-Identifier: AGPL-3.0-only
-- Split times as they arrive (phase 12, P12.10). Each split the timer sends is kept as a `split`
-- timer event naming the start it belongs to (`start_id`) and which split it is (`split_index`,
-- 1 for the first split timer), so a computer that takes over, or one restored from a USB stick,
-- can give the timer back the cars on course with the splits they had already passed.
ALTER TABLE timer_events ADD COLUMN split_index INTEGER;
