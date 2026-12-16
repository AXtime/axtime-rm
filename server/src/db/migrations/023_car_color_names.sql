-- SPDX-License-Identifier: AGPL-3.0-only
-- Car colors become a pick from the club's list (Club settings, "Car colors"). Every club starts on
-- the standard list (server/src/domain/clubs/carColors.js), so a saved member car whose typed color
-- is one of those names in another case or spacing ("red", " RED ", "grey") is written the way the
-- list spells it, and its picker opens on that color. Anything else ("Teal", "red w/ stripes") is
-- kept as typed: the picker shows it as the current color until someone picks one from the list.
-- Event entries are a snapshot of their day and are left alone; screens match their color loosely.
UPDATE member_cars
SET color = CASE lower(trim(color))
  WHEN 'white' THEN 'White'
  WHEN 'black' THEN 'Black'
  WHEN 'silver' THEN 'Silver'
  WHEN 'gray' THEN 'Gray'
  WHEN 'grey' THEN 'Gray'
  WHEN 'red' THEN 'Red'
  WHEN 'blue' THEN 'Blue'
  WHEN 'green' THEN 'Green'
  WHEN 'yellow' THEN 'Yellow'
  WHEN 'orange' THEN 'Orange'
  WHEN 'purple' THEN 'Purple'
  WHEN 'brown' THEN 'Brown'
  WHEN 'tan' THEN 'Tan'
  WHEN 'gold' THEN 'Gold'
  ELSE color
END
WHERE lower(trim(color)) IN ('white', 'black', 'silver', 'gray', 'grey', 'red', 'blue', 'green',
  'yellow', 'orange', 'purple', 'brown', 'tan', 'gold');

-- Queue and course screens now show each car's color (services/timing.js driverOf), and the timing
-- service keeps an event's drivers in memory until the data counter moves (007, 022), so a color
-- changed at registration moves it too.
DROP TRIGGER participants_rev_update;
CREATE TRIGGER participants_rev_update
AFTER UPDATE OF event_id, first_name, last_name, car_number, car_color, class_name, pax_class,
  pax_index_e4, is_ladies, is_fun, run_group_id, is_placeholder, checked_in, teched ON participants
BEGIN
  UPDATE data_rev_seq SET n = n + 1;
  UPDATE events SET data_rev = (SELECT n FROM data_rev_seq) WHERE id = NEW.event_id;
  UPDATE data_rev_seq SET n = n + 1;
  UPDATE events SET data_rev = (SELECT n FROM data_rev_seq) WHERE id = OLD.event_id AND OLD.event_id <> NEW.event_id;
END;
