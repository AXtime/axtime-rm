-- SPDX-License-Identifier: AGPL-3.0-only
-- Photos to live.axti.me (phase-13 P13.7, conversion/sync-protocol.md "Photos"). A photo of a
-- published event is a `photo` change in the outbox, like an entry or a run. The triggers note
-- every change that can move what live shows; the sender decides when it is read whether the
-- photo goes as a record or as removed (approved, the club's photo settings, "No photo tags").

-- The outbox takes the new kind. SQLite can't change a CHECK, so the table is made again. The
-- triggers on other tables name `sync_outbox`; with legacy_alter_table on, the rename leaves them
-- as they are and they find the new table by its name. AUTOINCREMENT's counter is carried over by
-- hand: change ids must keep growing, or live would ignore the next changes as old.
PRAGMA legacy_alter_table = ON;

CREATE TEMP TABLE sync_outbox_seq AS
  SELECT seq FROM sqlite_sequence WHERE name = 'sync_outbox';

CREATE TABLE sync_outbox_new (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id   INTEGER NOT NULL,
  event_id  INTEGER NOT NULL,
  live_id   TEXT NOT NULL,
  kind      TEXT NOT NULL CHECK (kind IN ('event', 'participant', 'run', 'stats', 'photo')),
  row_id    INTEGER NOT NULL,
  deleted   INTEGER NOT NULL DEFAULT 0,
  UNIQUE (live_id, kind, row_id)
);
INSERT INTO sync_outbox_new (id, club_id, event_id, live_id, kind, row_id, deleted)
  SELECT id, club_id, event_id, live_id, kind, row_id, deleted FROM sync_outbox;
DROP TABLE sync_outbox;
ALTER TABLE sync_outbox_new RENAME TO sync_outbox;
CREATE INDEX sync_outbox_event ON sync_outbox(event_id, id);

DELETE FROM sqlite_sequence WHERE name IN ('sync_outbox', 'sync_outbox_new');
INSERT INTO sqlite_sequence (name, seq) SELECT 'sync_outbox', seq FROM sync_outbox_seq;
DROP TABLE sync_outbox_seq;

PRAGMA legacy_alter_table = OFF;

-- When live last said it holds both of a photo's public files (display copy and thumbnail).
-- Null: not known yet, so the sender asks. Cleared when the club's key changes.
ALTER TABLE photos ADD COLUMN live_files_at INTEGER;

-- A photo changes: only the columns live shows or that decide whether it shows.
CREATE TRIGGER sync_photos_insert AFTER INSERT ON photos
WHEN NEW.event_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM sync_state WHERE event_id = NEW.event_id AND enabled = 1)
BEGIN
  DELETE FROM sync_outbox
  WHERE live_id = (SELECT live_id FROM sync_state WHERE event_id = NEW.event_id) AND kind = 'photo' AND row_id = NEW.id;
  INSERT INTO sync_outbox (club_id, event_id, live_id, kind, row_id, deleted)
  SELECT club_id, event_id, live_id, 'photo', NEW.id, 0 FROM sync_state WHERE event_id = NEW.event_id;
END;

CREATE TRIGGER sync_photos_update AFTER UPDATE OF kind, participant_id, status, sha256, thumb_sha256,
  width, height, caption, credit, taken_at ON photos
WHEN NEW.event_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM sync_state WHERE event_id = NEW.event_id AND enabled = 1)
BEGIN
  DELETE FROM sync_outbox
  WHERE live_id = (SELECT live_id FROM sync_state WHERE event_id = NEW.event_id) AND kind = 'photo' AND row_id = NEW.id;
  INSERT INTO sync_outbox (club_id, event_id, live_id, kind, row_id, deleted)
  SELECT club_id, event_id, live_id, 'photo', NEW.id, 0 FROM sync_state WHERE event_id = NEW.event_id;
END;

CREATE TRIGGER sync_photos_delete AFTER DELETE ON photos
WHEN OLD.event_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM sync_state WHERE event_id = OLD.event_id AND enabled = 1)
BEGIN
  DELETE FROM sync_outbox
  WHERE live_id = (SELECT live_id FROM sync_state WHERE event_id = OLD.event_id) AND kind = 'photo' AND row_id = OLD.id;
  INSERT INTO sync_outbox (club_id, event_id, live_id, kind, row_id, deleted)
  SELECT club_id, event_id, live_id, 'photo', OLD.id, 1 FROM sync_state WHERE event_id = OLD.event_id;
END;

-- A photo's car tags.
CREATE TRIGGER sync_photo_cars_insert AFTER INSERT ON photo_cars
BEGIN
  DELETE FROM sync_outbox
  WHERE kind = 'photo' AND row_id = NEW.photo_id AND live_id = (
    SELECT s.live_id FROM sync_state s JOIN photos p ON p.event_id = s.event_id WHERE p.id = NEW.photo_id);
  INSERT INTO sync_outbox (club_id, event_id, live_id, kind, row_id, deleted)
  SELECT s.club_id, s.event_id, s.live_id, 'photo', p.id, 0
  FROM sync_state s JOIN photos p ON p.event_id = s.event_id
  WHERE p.id = NEW.photo_id AND s.enabled = 1;
END;

CREATE TRIGGER sync_photo_cars_delete AFTER DELETE ON photo_cars
BEGIN
  DELETE FROM sync_outbox
  WHERE kind = 'photo' AND row_id = OLD.photo_id AND live_id = (
    SELECT s.live_id FROM sync_state s JOIN photos p ON p.event_id = s.event_id WHERE p.id = OLD.photo_id);
  INSERT INTO sync_outbox (club_id, event_id, live_id, kind, row_id, deleted)
  SELECT s.club_id, s.event_id, s.live_id, 'photo', p.id, 0
  FROM sync_state s JOIN photos p ON p.event_id = s.event_id
  WHERE p.id = OLD.photo_id AND s.enabled = 1;
END;

-- An entry's car photo is replaced, or the entry turns "No photo tags" on or off: its old and new
-- car photo, and the event photos it is tagged in.
CREATE TRIGGER sync_participants_photos AFTER UPDATE OF vehicle_photo_id, photo_opt_out ON participants
WHEN (OLD.vehicle_photo_id IS NOT NEW.vehicle_photo_id OR OLD.photo_opt_out IS NOT NEW.photo_opt_out)
  AND EXISTS (SELECT 1 FROM sync_state WHERE event_id = NEW.event_id AND enabled = 1)
BEGIN
  DELETE FROM sync_outbox
  WHERE live_id = (SELECT live_id FROM sync_state WHERE event_id = NEW.event_id) AND kind = 'photo'
    AND row_id IN (
      SELECT id FROM photos WHERE event_id = NEW.event_id AND (
        id IN (OLD.vehicle_photo_id, NEW.vehicle_photo_id)
        OR id IN (SELECT photo_id FROM photo_cars WHERE participant_id = NEW.id)));
  INSERT INTO sync_outbox (club_id, event_id, live_id, kind, row_id, deleted)
  SELECT s.club_id, s.event_id, s.live_id, 'photo', p.id, 0
  FROM sync_state s JOIN photos p ON p.event_id = s.event_id
  WHERE s.event_id = NEW.event_id AND (
    p.id IN (OLD.vehicle_photo_id, NEW.vehicle_photo_id)
    OR p.id IN (SELECT photo_id FROM photo_cars WHERE participant_id = NEW.id));
END;

-- The club's photo settings change (photos on or off, which photos go to live): every photo of
-- its published events.
CREATE TRIGGER sync_clubs_photos AFTER UPDATE OF settings_json ON clubs
WHEN json_extract(OLD.settings_json, '$.photos') IS NOT json_extract(NEW.settings_json, '$.photos')
BEGIN
  DELETE FROM sync_outbox
  WHERE kind = 'photo' AND live_id IN (
    SELECT live_id FROM sync_state WHERE club_id = NEW.id AND enabled = 1);
  INSERT INTO sync_outbox (club_id, event_id, live_id, kind, row_id, deleted)
  SELECT s.club_id, s.event_id, s.live_id, 'photo', p.id, 0
  FROM sync_state s JOIN photos p ON p.event_id = s.event_id
  WHERE s.club_id = NEW.id AND s.enabled = 1;
END;
