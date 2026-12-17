// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listMigrations, migrate, schemaVersion } from '../../../src/db/migrate.js';
import { auditRepo } from '../../../src/db/repos/audit.js';
import { eventStatsRepo } from '../../../src/db/repos/eventStats.js';
import { multiDayRepo } from '../../../src/db/repos/multiDay.js';
import {
  RECORDING_TABLES,
  recordingsRepo,
  snapshotEvent,
} from '../../../src/db/repos/recordings.js';
import { sessionsRepo } from '../../../src/db/repos/sessions.js';
import { settingsRepo } from '../../../src/db/repos/settings.js';
import { syncRepo } from '../../../src/db/repos/sync.js';
import { workerPinsRepo } from '../../../src/db/repos/workerPins.js';
import { openDatabase } from '../../../src/db/sqlite.js';
import { checkpoint, eventDigest } from '../../../src/domain/recording/digest.js';
import { createHub } from '../../../src/realtime/hub.js';
import { createTimingService } from '../../../src/services/timing.js';
import { aClub, aMember, anEvent, aParticipant, aSeason, aUser } from '../../builders.js';
import { testDb } from '../../helpers/db.js';
import { tempDir } from '../../helpers/tmp.js';

/** Secrets the test plants, so it can search the copy's bytes for them. */
const SECRETS = {
  passwordHash: 'scrypt$planted-password-hash',
  pinHash: 'scrypt$planted-pin-hash',
  session: 'planted-session-id-0123456789',
  clubKey: 'planted-club-key-abcdef',
  otherDriver: 'Otherclubperson',
};

/** @param {import('node:test').TestContext} t */
function setup(t) {
  const db = testDb(t);
  const timing = createTimingService({ db, hub: createHub({ clock: () => 0 }), clock: () => 0 });
  const who = { actor: 'keeper' };

  const club = aClub(db);
  const season = aSeason(db, club.id);
  const day1 = anEvent(db, { clubId: club.id, seasonId: season.id }, { date: '2026-05-01' });
  const day2 = anEvent(db, { clubId: club.id, seasonId: season.id }, { date: '2026-05-02' });
  const md = multiDayRepo(db).create({
    eventId: day1.id,
    clubId: club.id,
    seasonId: season.id,
    name: 'Weekend',
  });
  multiDayRepo(db).appendDay(md.id, day2.id);
  const otherEvent = anEvent(db, { clubId: club.id, seasonId: season.id }, { date: '2026-06-01' });

  const ada = aMember(db, club.id, { firstName: 'Ada', lastName: 'Lane' });
  const bea = aMember(db, club.id, { firstName: 'Bea', lastName: 'Moss' });
  aMember(db, club.id, { firstName: 'Walkup', lastName: 'Member' });
  for (const event of [day1, day2]) {
    aParticipant(db, event.id, { carNumber: '1', memberId: ada.id, firstName: 'Ada' });
    aParticipant(db, event.id, {
      carNumber: '2',
      memberId: bea.id,
      firstName: 'Bea',
      className: 'STR',
    });
    for (const [car, rawMs, cones] of [
      ['1', 45000, 0],
      ['2', 47000, 1],
    ]) {
      assert.equal(
        timing.apply(event.id, 'queueAdd', { carNumber: car, session: 1 }, who).ok,
        true,
      );
      assert.equal(timing.apply(event.id, 'finishNext', { rawMs }, who).ok, true);
      if (cones) {
        const runId = Number(
          db.prepare('SELECT id FROM runs WHERE event_id = ? ORDER BY id DESC').get(event.id)?.id,
        );
        assert.equal(
          timing.apply(event.id, 'setCones', { runId, station: 1, cones }, who).ok,
          true,
        );
      }
    }
  }
  assert.equal(timing.apply(day2.id, 'queueAdd', { carNumber: '1', session: 1 }, who).ok, true);
  aParticipant(db, otherEvent.id, { carNumber: '9', firstName: SECRETS.otherDriver });

  const otherClub = aClub(db);
  const otherSeason = aSeason(db, otherClub.id);
  const elsewhere = anEvent(db, { clubId: otherClub.id, seasonId: otherSeason.id });
  aParticipant(db, elsewhere.id, { firstName: SECRETS.otherDriver });

  const user = aUser(db, { clubId: club.id, passwordHash: SECRETS.passwordHash });
  workerPinsRepo(db).put({
    eventId: day2.id,
    role: 'timekeeper',
    pinHash: SECRETS.pinHash,
    expiresAt: 2_000_000_000_000,
  });
  sessionsRepo(db).insert({
    id: SECRETS.session,
    userId: user.id,
    workerPinId: null,
    clubId: club.id,
    eventId: null,
    role: 'club_admin',
    expiresAt: 2_000_000_000_000,
  });
  syncRepo(db).setClubKey(club.id, SECRETS.clubKey);
  auditRepo(db).record({ actor: 'someone', clubId: club.id, action: 'club.update' });
  const settings = settingsRepo(db);
  settings.set('hardware', { device: 'jacircuits' });
  settings.set('hardware@install-1', { port: '/dev/ttyUSB0' });
  settings.set('sync.epoch', 'epoch-1');
  settings.set('usbBackup@install-1', { folder: '/media/stick' });

  return { db, timing, club, season, day1, day2, otherEvent, otherClub, elsewhere };
}

/** @param {import('../../../src/db/sqlite.js').Db} db @param {string} sql */
const count = (db, sql) => Number(db.prepare(sql).get()?.n);

test('every table has a recording rule', (t) => {
  const db = testDb(t);
  const tables = recordingsRepo(db).tableNames();
  const missing = tables.filter((name) => !(name in RECORDING_TABLES));
  assert.deepEqual(missing, [], 'add new tables to RECORDING_TABLES (keep, trim or empty)');
  const gone = Object.keys(RECORDING_TABLES).filter((name) => !tables.includes(name));
  assert.deepEqual(gone, [], 'RECORDING_TABLES names a table that no longer exists');
});

test('the trimmed copy holds only the event, its other days, club, season and members', (t) => {
  const { db, club, season, day1, day2 } = setup(t);
  const dir = tempDir(t);
  const file = path.join(dir, 'start.db');
  snapshotEvent(db, day2.id, file);

  const copy = openDatabase(file, { copy: true });
  t.after(() => copy.close());
  const ids = (/** @type {string} */ sql) =>
    copy
      .prepare(sql)
      .all()
      .map((r) => Number(r.id));
  assert.deepEqual(ids('SELECT id FROM events ORDER BY id'), [day1.id, day2.id]);
  assert.deepEqual(ids('SELECT id FROM clubs'), [club.id]);
  assert.deepEqual(ids('SELECT id FROM seasons'), [season.id]);
  assert.equal(count(copy, 'SELECT count(*) AS n FROM multi_day_events'), 1);
  assert.equal(count(copy, 'SELECT count(*) AS n FROM participants'), 4);
  // All the club's members, so a walk-up registered from the member list replays.
  assert.equal(count(copy, 'SELECT count(*) AS n FROM members'), 3);
  assert.equal(count(copy, 'SELECT count(*) AS n FROM runs WHERE event_id = ' + day2.id), 3);
  assert.ok(count(copy, 'SELECT count(*) AS n FROM run_cone_hits') > 0);
  assert.ok(count(copy, 'SELECT count(*) AS n FROM event_run_groups') > 0);
  for (const [table, rule] of Object.entries(RECORDING_TABLES)) {
    if (rule === 'empty') assert.equal(count(copy, `SELECT count(*) AS n FROM ${table}`), 0, table);
  }
  assert.deepEqual(
    copy
      .prepare('SELECT key FROM settings ORDER BY key')
      .all()
      .map((r) => r.key),
    ['hardware', 'hardware@install-1'],
  );
  // The result rows came across as they are, so the digest is the live one.
  const digestOf = (/** @type {import('../../../src/db/sqlite.js').Db} */ d) =>
    checkpoint(
      eventDigest({
        ...recordingsRepo(d).digestRows(day2.id),
        stats: eventStatsRepo(d).get(day2.id),
        onCourse: 0,
      }),
    );
  assert.equal(digestOf(copy), digestOf(db));
});

test('a one-day event keeps no other event of the club', (t) => {
  const { db, otherEvent } = setup(t);
  const file = path.join(tempDir(t), 'start.db');
  snapshotEvent(db, otherEvent.id, file);
  const copy = openDatabase(file, { copy: true });
  t.after(() => copy.close());
  const ids = copy
    .prepare('SELECT id FROM events')
    .all()
    .map((r) => Number(r.id));
  assert.deepEqual(ids, [otherEvent.id]);
  assert.equal(count(copy, 'SELECT count(*) AS n FROM multi_day_events'), 0);
  assert.equal(count(copy, 'SELECT count(*) AS n FROM participants'), 1);
});

test('no secret or other person is left anywhere in the file, free pages included', (t) => {
  const { db, day2 } = setup(t);
  const file = path.join(tempDir(t), 'start.db');
  snapshotEvent(db, day2.id, file);
  const bytes = readFileSync(file).toString('latin1');
  for (const [name, secret] of Object.entries(SECRETS)) {
    assert.equal(bytes.includes(secret), false, `${name} found in start.db`);
  }
});

test('the copy opens on a newer RM and migrates forward', (t) => {
  const { db, day2 } = setup(t);
  const file = path.join(tempDir(t), 'start.db');
  snapshotEvent(db, day2.id, file);
  const copy = openDatabase(file);
  t.after(() => copy.close());
  assert.equal(schemaVersion(copy), listMigrations().at(-1)?.version);
  migrate(copy);
  assert.equal(copy.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
  assert.deepEqual(copy.prepare('PRAGMA foreign_key_check').all(), []);
});

test('a failed snapshot leaves no file behind', (t) => {
  const { db, day2 } = setup(t);
  const dir = tempDir(t);
  const file = path.join(dir, 'start.db');
  snapshotEvent(db, day2.id, file);
  // The file exists now, so VACUUM INTO refuses: nothing is overwritten.
  assert.throws(() => snapshotEvent(db, day2.id, file));
  assert.ok(readFileSync(file).length > 0);
});
