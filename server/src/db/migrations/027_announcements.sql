-- SPDX-License-Identifier: AGPL-3.0-only
-- Announcements (iOS plan A6): short messages from the Time Keeper or an event admin to everyone
-- at the event, or to one run group ("Blue group to grid"). Shown on RM's own screens over the
-- event Wi-Fi, and on live.axti.me for a published event.

CREATE TABLE announcements (
  -- Never handed out twice: a late Remove must not hit a newer message.
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id      INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  text          TEXT NOT NULL,
  -- Null: for everyone. A deleted run group takes its messages along: without the group they
  -- would read as if they were for everyone.
  run_group_id  INTEGER REFERENCES event_run_groups(id) ON DELETE CASCADE,
  at            INTEGER NOT NULL,
  show_until    INTEGER NOT NULL       -- screens stop showing it then; the event's list keeps it
);
CREATE INDEX announcements_event ON announcements(event_id, id);

-- Live gets announcements inside the event's own details (sync-protocol.md "Announcements"), as
-- it does run groups, so each change sends the `event` row again.
CREATE TRIGGER sync_announcements_insert AFTER INSERT ON announcements
WHEN EXISTS (SELECT 1 FROM sync_state WHERE event_id = NEW.event_id AND enabled = 1)
BEGIN
  DELETE FROM sync_outbox
  WHERE live_id = (SELECT live_id FROM sync_state WHERE event_id = NEW.event_id) AND kind = 'event' AND row_id = 0;
  INSERT INTO sync_outbox (club_id, event_id, live_id, kind, row_id, deleted)
  SELECT club_id, event_id, live_id, 'event', 0, 0 FROM sync_state WHERE event_id = NEW.event_id;
END;

CREATE TRIGGER sync_announcements_delete AFTER DELETE ON announcements
WHEN EXISTS (SELECT 1 FROM sync_state WHERE event_id = OLD.event_id AND enabled = 1)
BEGIN
  DELETE FROM sync_outbox
  WHERE live_id = (SELECT live_id FROM sync_state WHERE event_id = OLD.event_id) AND kind = 'event' AND row_id = 0;
  INSERT INTO sync_outbox (club_id, event_id, live_id, kind, row_id, deleted)
  SELECT club_id, event_id, live_id, 'event', 0, 0 FROM sync_state WHERE event_id = OLD.event_id;
END;

-- The run group on course now goes to live too, beside the session (migration 010 sent only that).
CREATE TRIGGER sync_events_run_group AFTER UPDATE OF current_run_group_id ON events
WHEN OLD.current_run_group_id IS NOT NEW.current_run_group_id
  AND EXISTS (SELECT 1 FROM sync_state WHERE event_id = NEW.id AND enabled = 1)
BEGIN
  DELETE FROM sync_outbox
  WHERE live_id = (SELECT live_id FROM sync_state WHERE event_id = NEW.id) AND kind = 'event' AND row_id = 0;
  INSERT INTO sync_outbox (club_id, event_id, live_id, kind, row_id, deleted)
  SELECT club_id, event_id, live_id, 'event', 0, 0 FROM sync_state WHERE event_id = NEW.id;
END;
