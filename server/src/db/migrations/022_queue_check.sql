-- SPDX-License-Identifier: AGPL-3.0-only
-- Who may be queued (Chris, 2026-12-16): an event can refuse cars that aren't registered, checked
-- in or teched (domain/queue/eligibility.js). 'off' keeps rm's behaviour: anyone can be queued.
ALTER TABLE events ADD COLUMN queue_check TEXT NOT NULL DEFAULT 'off'
  CHECK (queue_check IN ('off', 'registered', 'checked_in', 'teched'));

-- The timing service keeps an event's drivers in memory until the data counter moves (007). The
-- queue check reads check-in and tech, so those columns now move it too.
DROP TRIGGER participants_rev_update;
CREATE TRIGGER participants_rev_update
AFTER UPDATE OF event_id, first_name, last_name, car_number, class_name, pax_class, pax_index_e4,
  is_ladies, is_fun, run_group_id, is_placeholder, checked_in, teched ON participants
BEGIN
  UPDATE data_rev_seq SET n = n + 1;
  UPDATE events SET data_rev = (SELECT n FROM data_rev_seq) WHERE id = NEW.event_id;
  UPDATE data_rev_seq SET n = n + 1;
  UPDATE events SET data_rev = (SELECT n FROM data_rev_seq) WHERE id = OLD.event_id AND OLD.event_id <> NEW.event_id;
END;
