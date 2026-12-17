-- SPDX-License-Identifier: AGPL-3.0-only
-- Activity log (phase-17 P17.1): its own database file, activity.db, never the main one, so these
-- busy rows stay out of backups, the change log, the USB copy and the backup computer.
-- schema_migrations is created by the migration runner itself (server/src/db/migrate.js).

CREATE TABLE activity (
  id           INTEGER PRIMARY KEY,
  at           INTEGER NOT NULL,          -- epoch ms, when the request finished
  actor        TEXT NOT NULL,             -- username, 'worker:<role>', or 'visitor'
  role         TEXT,                      -- the actor's role, null for visitors
  club_id      INTEGER,
  event_id     INTEGER,
  session      TEXT,                      -- a short hash of the session id, never the token
  ip           TEXT,
  app          TEXT NOT NULL,             -- 'web', 'ios', 'android', … or 'unknown'
  app_version  TEXT,
  action       TEXT NOT NULL,             -- 'POST /events/:eventId/timing/finish', 'socket.connect', 'reads'
  status       INTEGER,                   -- HTTP status; null for socket rows
  error_code   TEXT,                      -- the API error code of a refusal or failure
  ms           INTEGER,                   -- how long the request took
  count        INTEGER NOT NULL DEFAULT 1 -- more than 1 for a minute's worth of reads
);
CREATE INDEX activity_at ON activity(at);
CREATE INDEX activity_club_at ON activity(club_id, at);
CREATE INDEX activity_event_at ON activity(event_id, at);
