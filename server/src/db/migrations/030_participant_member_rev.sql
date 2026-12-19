-- SPDX-License-Identifier: AGPL-3.0-only
-- The club stats page (phase-18 P18.3) keeps its numbers until an event's data counter moves (007,
-- 022, 023). It counts drivers by member link, so linking an entry to a member, or unlinking it,
-- moves the counter too.
DROP TRIGGER participants_rev_update;
CREATE TRIGGER participants_rev_update
AFTER UPDATE OF event_id, first_name, last_name, car_number, car_color, class_name, pax_class,
  pax_index_e4, is_ladies, is_fun, run_group_id, is_placeholder, checked_in, teched, member_id
  ON participants
BEGIN
  UPDATE data_rev_seq SET n = n + 1;
  UPDATE events SET data_rev = (SELECT n FROM data_rev_seq) WHERE id = NEW.event_id;
  UPDATE data_rev_seq SET n = n + 1;
  UPDATE events SET data_rev = (SELECT n FROM data_rev_seq) WHERE id = OLD.event_id AND OLD.event_id <> NEW.event_id;
END;
