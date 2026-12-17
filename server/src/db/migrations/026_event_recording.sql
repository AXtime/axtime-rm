-- SPDX-License-Identifier: AGPL-3.0-only
-- Event-day recordings (phase-17 P17.3): an event follows its club's "Record event days" switch
-- ('club', the default) or turns recording off for itself ('off'). Chris, 2026-12-17: on by
-- default, with an off switch per club and per event.
ALTER TABLE events ADD COLUMN recording TEXT NOT NULL DEFAULT 'club'
  CHECK (recording IN ('club', 'off'));
