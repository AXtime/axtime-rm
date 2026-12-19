-- SPDX-License-Identifier: AGPL-3.0-only
-- The stats pages (phase-18) match drivers with no member link across events by name, case and
-- outer spaces ignored. An index on that exact expression makes the lookup of a club's earlier
-- entries by name an index search instead of a scan of every entry the club ever had.
CREATE INDEX participants_name_key
  ON participants (lower(trim(first_name)) || '|' || lower(trim(last_name)));
