// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { copyFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listMigrations, MigrationError, migrate, schemaVersion } from '../../src/db/migrate.js';
import { multiDayRepo } from '../../src/db/repos/multiDay.js';
import { syncRepo } from '../../src/db/repos/sync.js';
import { aClub, anEvent, aSeason } from '../builders.js';
import { testDb } from '../helpers/db.js';
import { tempDir } from '../helpers/tmp.js';

/** @param {import('../../src/db/sqlite.js').Db} db */
function tables(db) {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((r) => r.name);
}

/**
 * @param {import('node:test').TestContext} t
 * @param {Record<string, string>} files
 */
function migrationsDir(t, files) {
  const dir = tempDir(t);
  for (const [name, sql] of Object.entries(files)) writeFileSync(path.join(dir, name), sql);
  return dir;
}

test('the real migrations apply to an empty database, once', (t) => {
  const db = testDb(t, { migrated: false, clock: () => 42 });
  const first = migrate(db);
  assert.deepEqual(
    first.applied.map((m) => m.version),
    listMigrations().map((m) => m.version),
  );
  assert.ok(first.version >= 1);
  assert.deepEqual(tables(db), [
    'announcements',
    'audit_log',
    'clubs',
    'data_rev_seq',
    'event_class_run_groups',
    'event_run_groups',
    'event_stats',
    'event_worker_pins',
    'events',
    'member_cars',
    'members',
    'msr_clubs',
    'multi_day_events',
    'participants',
    'photo_backup_removals',
    'photo_blocks',
    'photo_cars',
    'photos',
    'replica_log',
    'run_cone_hits',
    'runs',
    'schema_migrations',
    'season_classes',
    'season_points_table',
    'seasons',
    'sessions',
    'settings',
    'sqlite_sequence',
    'sync_clubs',
    'sync_links',
    'sync_outbox',
    'sync_rm2_keys',
    'sync_state',
    'timer_events',
    'users',
    'worker_checkins',
  ]);
  const row = db.prepare('SELECT name, applied_at FROM schema_migrations WHERE version = 1').get();
  assert.deepEqual({ ...row }, { name: 'foundations', applied_at: 42 });

  const second = migrate(db);
  assert.deepEqual(second.applied, []);
  assert.equal(second.version, first.version);
});

test('016: days published before the upgrade send their whole event next (P14.7)', (t) => {
  const db = testDb(t, { migrated: false });
  const before = tempDir(t);
  for (const m of listMigrations().filter((x) => x.version <= 15)) {
    copyFileSync(m.file, path.join(before, path.basename(m.file)));
  }
  migrate(db, { dir: before });
  const club = aClub(db);
  const scope = { clubId: club.id, seasonId: aSeason(db, club.id).id };
  // The old schema lacks later columns, so the events are written without the repo.
  const anOldEvent = (/** @type {string} */ date) => ({
    id: Number(
      db
        .prepare(
          `INSERT INTO events (club_id, season_id, name, date, cone_penalty_ms, created_at, updated_at)
           VALUES (?, ?, 'Old', ?, 2000, 0, 0)`,
        )
        .run(scope.clubId, scope.seasonId, date).lastInsertRowid,
    ),
  });
  const sat = anOldEvent('2026-05-02');
  const sun = anOldEvent('2026-05-03');
  const lone = anOldEvent('2026-06-06');
  const group = multiDayRepo(db).create({ eventId: sat.id, ...scope, name: 'Twin' });
  multiDayRepo(db).appendDay(group.id, sun.id);
  const sync = syncRepo(db);
  for (const [i, e] of [sat, sun, lone].entries()) {
    sync.publish({ eventId: e.id, clubId: club.id, liveId: `live-${i}` });
    const gen = sync.state(e.id)?.fullGen ?? null;
    sync.recordSend(`live-${i}`, { at: 1, fullGen: gen });
    assert.equal(sync.state(e.id)?.needsFull, false);
  }
  migrate(db);
  assert.equal(sync.state(sat.id)?.needsFull, true);
  assert.equal(sync.state(sun.id)?.needsFull, true);
  assert.equal(sync.state(lone.id)?.needsFull, false, 'an event that is not a day is left alone');
});

test('020: the outbox takes photos and keeps its change ids growing (P13.7)', (t) => {
  const db = testDb(t, { migrated: false });
  const before = tempDir(t);
  for (const m of listMigrations().filter((x) => x.version <= 19)) {
    copyFileSync(m.file, path.join(before, path.basename(m.file)));
  }
  migrate(db, { dir: before });
  const club = aClub(db);
  const add = db.prepare(
    `INSERT INTO sync_outbox (club_id, event_id, live_id, kind, row_id, deleted)
     VALUES (?, 1, 'live-1', 'run', ?, 0)`,
  );
  for (let i = 1; i <= 5; i++) add.run(club.id, i);
  // Sent rows are gone, but their ids must never come back.
  db.prepare('DELETE FROM sync_outbox WHERE row_id > 2').run();
  migrate(db);
  assert.deepEqual(
    db
      .prepare('SELECT id, kind FROM sync_outbox ORDER BY id')
      .all()
      .map((r) => [r.id, r.kind]),
    [
      [1, 'run'],
      [2, 'run'],
    ],
  );
  const next = db
    .prepare(
      `INSERT INTO sync_outbox (club_id, event_id, live_id, kind, row_id, deleted)
       VALUES (?, 1, 'live-1', 'photo', 9, 0)`,
    )
    .run(club.id).lastInsertRowid;
  assert.equal(Number(next), 6);
  // The triggers on other tables still write to the new table.
  const scope = { clubId: club.id, seasonId: aSeason(db, club.id).id };
  const event = anEvent(db, scope);
  syncRepo(db).publish({ eventId: event.id, clubId: club.id, liveId: 'live-2' });
  db.prepare(
    `INSERT INTO photos (club_id, event_id, kind, status, created_at) VALUES (?, ?, 'event', 'uploading', 0)`,
  ).run(club.id, event.id);
  const kinds = db
    .prepare("SELECT kind FROM sync_outbox WHERE live_id = 'live-2'")
    .all()
    .map((r) => r.kind);
  assert.ok(kinds.includes('photo'));
  assert.equal(db.prepare('PRAGMA legacy_alter_table').get()?.legacy_alter_table, 0);
});

test('023: saved car colors take the standard spelling; others stay as typed', (t) => {
  const db = testDb(t, { migrated: false });
  const before = tempDir(t);
  for (const m of listMigrations().filter((x) => x.version <= 22)) {
    copyFileSync(m.file, path.join(before, path.basename(m.file)));
  }
  migrate(db, { dir: before });
  const club = aClub(db);
  const memberId = Number(
    db
      .prepare(
        `INSERT INTO members (club_id, first_name, last_name, created_at, updated_at)
         VALUES (?, 'Test', 'Driver', 0, 0)`,
      )
      .run(club.id).lastInsertRowid,
  );
  const typed = ['red', ' BLUE ', 'grey', 'Teal', 'red w/ stripes', '', 'Silver'];
  const insert = db.prepare('INSERT INTO member_cars (member_id, color) VALUES (?, ?)');
  for (const color of typed) insert.run(memberId, color);
  migrate(db);
  const colors = db
    .prepare('SELECT color FROM member_cars ORDER BY id')
    .all()
    .map((r) => r.color);
  assert.deepEqual(colors, ['Red', 'Blue', 'Gray', 'Teal', 'red w/ stripes', '', 'Silver']);
});

test('only unapplied migrations run, in number order', (t) => {
  const db = testDb(t, { migrated: false });
  const dir = migrationsDir(t, {
    '002_b.sql': 'CREATE TABLE b (id INTEGER PRIMARY KEY);',
    '001_a.sql': 'CREATE TABLE a (id INTEGER PRIMARY KEY);',
  });
  assert.deepEqual(
    migrate(db, { dir }).applied.map((m) => m.name),
    ['a', 'b'],
  );
  writeFileSync(path.join(dir, '003_c.sql'), 'CREATE TABLE c (id INTEGER PRIMARY KEY);');
  assert.deepEqual(
    migrate(db, { dir }).applied.map((m) => m.name),
    ['c'],
  );
  assert.equal(schemaVersion(db), 3);
});

test('a failing migration is rolled back and stops the run', (t) => {
  const db = testDb(t, { migrated: false });
  const dir = migrationsDir(t, {
    '001_ok.sql': 'CREATE TABLE ok (id INTEGER PRIMARY KEY);',
    '002_bad.sql': 'CREATE TABLE half (id INTEGER PRIMARY KEY);\nCREATE TABLE ok (id INTEGER);',
    '003_never.sql': 'CREATE TABLE never (id INTEGER PRIMARY KEY);',
  });
  assert.throws(
    () => migrate(db, { dir }),
    (err) =>
      err instanceof MigrationError && /002_bad\.sql failed and was rolled back/.test(err.message),
  );
  assert.deepEqual(tables(db), ['ok', 'schema_migrations']);
  assert.equal(schemaVersion(db), 1);
});

test('refuses a database made by a newer version', (t) => {
  const db = testDb(t, { migrated: false });
  const newer = migrationsDir(t, {
    '001_a.sql': 'CREATE TABLE a (id INTEGER PRIMARY KEY);',
    '002_b.sql': 'CREATE TABLE b (id INTEGER PRIMARY KEY);',
  });
  migrate(db, { dir: newer });
  const older = migrationsDir(t, { '001_a.sql': 'CREATE TABLE a (id INTEGER PRIMARY KEY);' });
  assert.throws(
    () => migrate(db, { dir: older }),
    (err) => err instanceof MigrationError && /schema version 2/.test(err.message),
  );
});

test('rejects badly named or duplicate migration files', (t) => {
  assert.throws(
    () => listMigrations(migrationsDir(t, { '1_short.sql': '' })),
    /must look like 001_name\.sql/,
  );
  assert.throws(
    () => listMigrations(migrationsDir(t, { '001_a.sql': '', '001_b.sql': '' })),
    /share number 1/,
  );
});
