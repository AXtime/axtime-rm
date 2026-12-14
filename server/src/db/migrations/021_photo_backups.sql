-- SPDX-License-Identifier: AGPL-3.0-only
-- Photo backups on live (phase-13 P13.7, rm-live L21): when live last said it holds every file of
-- the photo (original, display copy and thumbnail) in the club's private photo backups. Cleared
-- when a new key is saved (it may be another club on live) and when the original arrives late.
ALTER TABLE photos ADD COLUMN backup_at INTEGER;
CREATE INDEX photos_club_backup ON photos(club_id, backup_at);

-- Files to take off live's photo backups: noted when a backed-up photo's record goes (deleted, or
-- cleared a week after it was rejected). The sender deletes each one on live unless another of the
-- club's photos still has the same file (a saved car photo is a copy with the same bytes).
CREATE TABLE photo_backup_removals (
  -- No foreign key: a club's removal deletes its photos, and this trigger runs while it does.
  club_id INTEGER NOT NULL,
  sha256  TEXT NOT NULL,
  PRIMARY KEY (club_id, sha256)
);

CREATE TRIGGER photo_backup_removals_on_delete AFTER DELETE ON photos
WHEN OLD.backup_at IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO photo_backup_removals (club_id, sha256)
  SELECT OLD.club_id, sha
  FROM (SELECT OLD.sha256 AS sha UNION ALL SELECT OLD.thumb_sha256 UNION ALL SELECT OLD.original_sha256)
  WHERE sha IS NOT NULL;
END;
