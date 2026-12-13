-- SPDX-License-Identifier: AGPL-3.0-only
-- Photos (phase-13 P13.1): car photos on entries and event photos. The files live in the data
-- folder's photos/ folder, outside .axtbak backups (conversion/phase-13-photos.md); these rows
-- say which files belong to what. Times are epoch ms.
CREATE TABLE photos (
  -- AUTOINCREMENT: an id is never given out twice, because photo URLs are cached by id for good.
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id             INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  event_id            INTEGER REFERENCES events(id) ON DELETE CASCADE,  -- null: a member's saved car photo
  kind                TEXT NOT NULL CHECK (kind IN ('vehicle', 'event')),
  participant_id      INTEGER REFERENCES participants(id) ON DELETE SET NULL,  -- a car photo's entry
  status              TEXT NOT NULL
                        CHECK (status IN ('uploading', 'waiting', 'approved', 'hidden', 'rejected')),
  display_file        TEXT,            -- paths relative to photos/, generated names
  thumb_file          TEXT,
  original_file       TEXT,            -- null until it arrives, and once cleared after reaching live
  width               INTEGER,
  height              INTEGER,
  display_bytes       INTEGER,
  thumb_bytes         INTEGER,
  original_width      INTEGER,
  original_height     INTEGER,
  original_bytes      INTEGER,
  sha256              TEXT,            -- of the display copy
  thumb_sha256        TEXT,
  original_sha256     TEXT,
  original_on_live_at INTEGER,
  caption             TEXT NOT NULL DEFAULT '',
  credit              TEXT NOT NULL DEFAULT '',
  uploaded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,  -- null: anonymous or PIN upload
  upload_session      TEXT,            -- hash of the session that uploaded it
  upload_address      TEXT,            -- for limits and blocking; never public
  taken_at            INTEGER,
  created_at          INTEGER NOT NULL,
  reviewed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at         INTEGER
);
CREATE INDEX photos_event_status ON photos(event_id, status);
CREATE INDEX photos_club ON photos(club_id);

-- Car-number tags on event photos.
CREATE TABLE photo_cars (
  photo_id       INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  PRIMARY KEY (photo_id, participant_id)
);
CREATE INDEX photo_cars_participant ON photo_cars(participant_id);

-- "Block this uploader", for one event.
CREATE TABLE photo_blocks (
  id                 INTEGER PRIMARY KEY,
  event_id           INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  upload_session     TEXT,
  upload_address     TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at         INTEGER NOT NULL
);
CREATE INDEX photo_blocks_event ON photo_blocks(event_id);

ALTER TABLE participants ADD COLUMN vehicle_photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL;
ALTER TABLE participants ADD COLUMN photo_opt_out INTEGER NOT NULL DEFAULT 0;
ALTER TABLE member_cars ADD COLUMN photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL;
