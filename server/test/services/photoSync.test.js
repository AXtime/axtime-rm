// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { clubsRepo } from '../../src/db/repos/clubs.js';
import { participantsRepo } from '../../src/db/repos/participants.js';
import { photosRepo } from '../../src/db/repos/photos.js';
import { settingsRepo } from '../../src/db/repos/settings.js';
import { syncRepo } from '../../src/db/repos/sync.js';
import { createPhotoFetch } from '../../src/services/photoFetch.js';
import { createPhotoFiles } from '../../src/services/photos.js';
import { createSync, NO_PHOTOS_KEY } from '../../src/services/sync.js';
import {
  createSyncSender,
  liveClient,
  PHOTO_BACKUP_FULL_WAIT_MS,
  PHOTO_FULL_WAIT_MS,
  PHOTO_PASS_MS,
} from '../../src/services/syncSender.js';
import { createTimingService } from '../../src/services/timing.js';
import { aClub, anEvent, aParticipant, aSeason } from '../builders.js';
import { testDb } from '../helpers/db.js';
import { startFakeLive } from '../helpers/fakeLive.js';
import { progressiveJpeg, segment, tinyJpeg, withSegments } from '../helpers/jpeg.js';
import { tempDir } from '../helpers/tmp.js';

const KEY = 'home-club-key-0001';

/**
 * A club with photos on and one published event with three entries, a live stand-in, and a
 * sender that can read photo files.
 * @param {import('node:test').TestContext} t
 * @param {{ livePhotos?: boolean, liveBackups?: boolean, date?: string, photoSettings?: Record<string, unknown> }} [options]
 *   `liveBackups`: live keeps photo backups (L21); off unless a test is about them.
 */
async function setup(
  t,
  { livePhotos = true, liveBackups = false, date = '2025-06-15', photoSettings = {} } = {},
) {
  const live = await startFakeLive(t, {
    keys: { [KEY]: 'home' },
    photos: livePhotos,
    photoBackups: liveBackups,
  });
  let now = Date.UTC(2025, 5, 15, 18);
  const clock = () => now;
  const db = testDb(t, { clock });
  const club = aClub(db);
  clubsRepo(db).update(club.id, { settings: { photos: { enabled: true, ...photoSettings } } });
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id }, { date });
  const entries = ['1', '2', '3'].map((n) => aParticipant(db, event.id, { carNumber: n }));
  const sync = createSync({ db, clock });
  sync.setClubKey(club.id, KEY);
  const state = sync.publish(event.id);
  const files = createPhotoFiles({ dataDir: tempDir(t), freeBytes: () => 1e12 });
  const photos = photosRepo(db);
  /** @type {string[]} */
  const reads = [];
  /** Runs before each photo file read (a test adds a run here, as if results came in). */
  let beforeRead = () => {};
  /** A sender as RM starts one (a restart forgets what it knew about live). */
  const newSender = () => {
    const made = createSyncSender({
      sync,
      client: liveClient({ baseUrl: live.url, clock }),
      clock,
      timers: /** @type {any} */ ({ setTimeout: () => ({}), clearTimeout: () => {} }),
      readPhotoFile: async (file) => {
        beforeRead();
        reads.push(file);
        return new Uint8Array(await readFile(files.resolve(file)));
      },
      removePhotoFiles: (gone) => files.remove(gone),
    });
    t.after(() => made.stop());
    return made;
  };
  const sender = newSender();
  let made = 0;

  /**
   * A finished photo with its two files on disk.
   * @param {{ kind?: 'event' | 'vehicle', status?: string, participantId?: number, tags?: number[], original?: boolean }} [fields]
   *   `original`: with a full-size copy too.
   */
  function aPhoto({
    kind = 'event',
    status = 'approved',
    participantId,
    tags = [],
    original = false,
  } = {}) {
    made += 1;
    const photo = photos.create({
      clubId: club.id,
      eventId: event.id,
      kind,
      participantId: participantId ?? null,
    });
    const display = files.write(
      event.id,
      'display',
      withSegments(tinyJpeg(), [segment(0xfe, `d${made}`)]),
    );
    const thumb = files.write(
      event.id,
      'thumb',
      withSegments(progressiveJpeg(), [segment(0xfe, `t${made}`)]),
    );
    photos.setCars(photo.id, tags);
    if (original) {
      const full = files.write(
        event.id,
        'original',
        withSegments(tinyJpeg(), [segment(0xfe, `o${made}`)]),
      );
      photos.update(photo.id, {
        originalFile: full.file,
        originalBytes: full.bytes,
        originalSha256: full.sha256,
      });
    }
    return /** @type {import('../../src/db/repos/photos.js').Photo} */ (
      photos.update(photo.id, {
        status: /** @type {any} */ (status),
        displayFile: display.file,
        displayBytes: display.bytes,
        sha256: display.sha256,
        thumbFile: thumb.file,
        thumbBytes: thumb.bytes,
        thumbSha256: thumb.sha256,
        width: 2048,
        height: 1365,
        caption: `Photo ${made}`,
      })
    );
  }

  const liveId = /** @type {string} */ (state?.liveId);
  return {
    db,
    files,
    club,
    event,
    entries,
    sync,
    sender,
    newSender,
    season,
    live,
    photos,
    reads,
    liveId,
    aPhoto,
    /** @param {() => void} fn */
    onRead(fn) {
      beforeRead = fn;
    },
    /** @param {number} ms */
    tick(ms) {
      now += ms;
    },
    /** The photo records live shows for the event, by RM photo id. */
    livePhotos() {
      const shown = live.event(liveId) ?? {};
      return Object.fromEntries(
        Object.entries(shown)
          .filter(([k]) => k.startsWith('photo:'))
          .map(([k, v]) => [Number(k.slice(6)), /** @type {any} */ (v)]),
      );
    },
    /** SHA-256s of the files live's photo backups hold for the club (L21). */
    liveBackups: () => [...(live.state.photoBackupFiles.get('home')?.keys() ?? [])].sort(),
    /** SHA-256s of the files live holds for the club. */
    liveFiles: () => [...(live.state.photoFiles.get('home')?.keys() ?? [])].sort(),
    /** Paths of the requests live got, in order. */
    paths: () => live.state.requests.map((r) => r.path),
    timing: createTimingService({ db, clock }),
  };
}

test('approved event photos go to live with their files; waiting ones do not (P13.7)', async (t) => {
  const s = await setup(t);
  const shown = s.aPhoto({ tags: [s.entries[0], s.entries[1]] });
  const waiting = s.aPhoto({ status: 'waiting' });
  participantsRepo(s.db).update(s.entries[1], { photoOptOut: true });
  assert.equal(await s.sender.sendNow(), true);

  const records = s.livePhotos();
  assert.deepEqual(Object.keys(records).map(Number), [shown.id]);
  assert.equal(records[shown.id].sha256, shown.sha256);
  assert.equal(records[shown.id].caption, 'Photo 1');
  // "No photo tags" leaves that entry's tag out.
  assert.deepEqual(records[shown.id].participantIds, [s.entries[0]]);
  assert.deepEqual(s.liveFiles(), [shown.sha256, shown.thumbSha256].sort());
  assert.ok(!s.liveFiles().includes(/** @type {string} */ (waiting.sha256)));
  // Results (the ingest) went before any photo file.
  const paths = s.paths();
  assert.ok(paths.indexOf('/api/v1/ingest') < paths.indexOf('/api/v1/photos/missing'));
  assert.notEqual(s.photos.getById(shown.id)?.liveFilesAt, null);

  // Approving the waiting one sends it; nothing is sent twice.
  const filesBefore = s.reads.length;
  s.photos.update(waiting.id, { status: 'approved' });
  assert.equal(await s.sender.sendNow(), true);
  assert.deepEqual(Object.keys(s.livePhotos()).map(Number).sort(), [shown.id, waiting.id].sort());
  assert.equal(s.reads.length, filesBefore + 2);
  assert.equal(await s.sender.sendNow(), true);
  assert.equal(s.reads.length, filesBefore + 2);
  assert.deepEqual(syncRepo(s.db).pending(), []);
});

test('hidden, deleted or settings turned off: the photo leaves live', async (t) => {
  const s = await setup(t);
  const a = s.aPhoto();
  const b = s.aPhoto();
  await s.sender.sendNow();
  assert.equal(Object.keys(s.livePhotos()).length, 2);

  s.photos.update(a.id, { status: 'hidden' });
  s.photos.remove(b.id);
  await s.sender.sendNow();
  assert.deepEqual(s.livePhotos(), {});

  s.photos.update(a.id, { status: 'approved' });
  await s.sender.sendNow();
  assert.deepEqual(Object.keys(s.livePhotos()).map(Number), [a.id]);
  clubsRepo(s.db).update(s.club.id, {
    settings: { photos: { enabled: true, liveEvent: false } },
  });
  await s.sender.sendNow();
  assert.deepEqual(s.livePhotos(), {});

  // A whole send holds only what live shows.
  clubsRepo(s.db).update(s.club.id, { settings: { photos: { enabled: true } } });
  s.sync.resync(s.event.id);
  await s.sender.sendNow();
  assert.deepEqual(Object.keys(s.livePhotos()).map(Number), [a.id]);
  assert.deepEqual(s.live.event(s.liveId), s.sync.snapshot(s.event.id));
});

test('car photos go only with car photos on live, and not for "No photo tags"', async (t) => {
  const s = await setup(t);
  const entries = participantsRepo(s.db);
  const car = s.aPhoto({ kind: 'vehicle', participantId: s.entries[0] });
  entries.update(s.entries[0], { vehiclePhotoId: car.id });
  await s.sender.sendNow();
  assert.deepEqual(s.livePhotos(), {});
  assert.deepEqual(s.liveFiles(), []);

  clubsRepo(s.db).update(s.club.id, {
    settings: { photos: { enabled: true, liveVehicle: true } },
  });
  await s.sender.sendNow();
  assert.deepEqual(s.livePhotos()[car.id]?.participantIds, [s.entries[0]]);
  assert.equal(s.liveFiles().length, 2);

  entries.update(s.entries[0], { photoOptOut: true });
  await s.sender.sendNow();
  assert.deepEqual(s.livePhotos(), {});

  // A new car photo replaces the old one on live.
  entries.update(s.entries[0], { photoOptOut: false });
  const newer = s.aPhoto({ kind: 'vehicle', participantId: s.entries[0] });
  entries.update(s.entries[0], { vehiclePhotoId: newer.id });
  await s.sender.sendNow();
  assert.deepEqual(Object.keys(s.livePhotos()).map(Number), [newer.id]);
});

test('photo files stop as soon as results wait, and go on after them', async (t) => {
  const s = await setup(t);
  s.aPhoto();
  s.aPhoto();
  await s.sender.sendNow(); // records and the first send of files
  const sent = s.liveFiles().length;
  assert.equal(sent, 4);

  // New photos; a finish comes in while the first file is read.
  const c = s.aPhoto();
  s.aPhoto();
  let finished = false;
  s.onRead(() => {
    if (finished) return;
    finished = true;
    s.timing.apply(s.event.id, 'queueAdd', { carNumber: '1', session: 1 }, { actor: 't' });
    s.timing.apply(s.event.id, 'finishNext', { rawMs: 45_000 }, { actor: 't' });
  });
  await s.sender.sendNow();
  // Only the file being read when the finish came in went: the rest waited for the results.
  assert.equal(s.liveFiles().length, sent + 1);
  assert.equal(s.photos.getById(c.id)?.liveFilesAt, null);
  const before = s.live.state.requests.length;
  await s.sender.sendNow();
  const after = s.live.state.requests.slice(before).map((r) => r.path);
  assert.equal(after[0], '/api/v1/ingest', 'the run goes first');
  assert.equal(s.liveFiles().length, sent + 4);
});

test('a pass spends at most its time on photo files', async (t) => {
  const s = await setup(t);
  for (let i = 0; i < 3; i++) s.aPhoto();
  await s.sender.sendNow(); // records and files
  const held = s.liveFiles().length;
  for (let i = 0; i < 3; i++) s.aPhoto();
  s.onRead(() => s.tick(PHOTO_PASS_MS));
  // The records go, then one file before the pass's time is up.
  await s.sender.sendNow();
  assert.equal(s.liveFiles().length, held + 1);
});

test('a full photo space on live (507) stops photo files for that club for a while', async (t) => {
  const s = await setup(t);
  const a = s.aPhoto();
  s.live.state.photoFailWith.push({ status: 507 });
  assert.equal(await s.sender.sendNow(), true, 'results are fine');
  assert.match(String(s.sender.photoMessage(s.club.id)), /photo space/);
  assert.deepEqual(s.liveFiles(), []);
  const before = s.live.state.requests.length;
  await s.sender.sendNow();
  assert.equal(s.live.state.requests.length, before, 'nothing asked while it is full');
  s.tick(PHOTO_FULL_WAIT_MS);
  await s.sender.sendNow();
  assert.deepEqual(s.liveFiles(), [a.sha256, a.thumbSha256].sort());
  assert.equal(s.sender.photoMessage(s.club.id), null);
});

test('a failed photo file send is tried again later; files count only once live has them', async (t) => {
  const s = await setup(t);
  const a = s.aPhoto();
  await s.sender.sendNow(); // records and files
  s.live.state.photoFiles.clear();
  s.photos.clearLiveFiles({ clubId: s.club.id });
  s.live.state.photoFailWith.push({ status: 503 });
  await s.sender.sendNow();
  assert.equal(s.photos.getById(a.id)?.liveFilesAt, null);
  assert.match(String(s.sender.photoMessage(s.club.id)), /HTTP 503/);
  const before = s.live.state.requests.length;
  await s.sender.sendNow();
  assert.equal(s.live.state.requests.length, before, 'it waits before trying again');
  s.tick(60_000);
  await s.sender.sendNow();
  assert.deepEqual(s.liveFiles(), [a.sha256, a.thumbSha256].sort());
  assert.notEqual(s.photos.getById(a.id)?.liveFilesAt, null);
});

test('with "after the event", photo files wait for the end of the event day', async (t) => {
  const s = await setup(t, { photoSettings: { sendToLive: 'after-event' } });
  const a = s.aPhoto();
  await s.sender.sendNow();
  assert.ok(s.livePhotos()[a.id], 'the record goes; live shows it once the files arrive');
  assert.deepEqual(s.liveFiles(), []);
  s.tick(24 * 60 * 60 * 1000);
  await s.sender.sendNow();
  assert.deepEqual(s.liveFiles(), [a.sha256, a.thumbSha256].sort());
});

test('a live server without photos gets no photo kinds, and gets them once it takes photos', async (t) => {
  const s = await setup(t, { livePhotos: false });
  const a = s.aPhoto();
  await s.sender.sendNow();
  const kinds = s.live.state.requests
    .filter((r) => r.path === '/api/v1/ingest')
    .flatMap((r) =>
      r.body.events.flatMap((/** @type {any} */ e) =>
        e.changes.map((/** @type {any} */ c) => c.kind),
      ),
    );
  assert.ok(!kinds.includes('photo'));
  assert.ok(!s.paths().some((p) => p.startsWith('/api/v1/photos')));
  assert.deepEqual(syncRepo(s.db).pending(), [], 'its photo changes were dropped');
  assert.deepEqual(settingsRepo(s.db).get(NO_PHOTOS_KEY, []), [s.club.id]);

  // Live gets photo storage; the next look at its capabilities sends the event whole.
  s.live.state.photos = true;
  s.tick(10 * 60_000);
  s.photos.update(a.id, { caption: 'Changed' });
  await s.sender.sendNow();
  assert.equal(s.livePhotos()[a.id]?.caption, 'Changed');
  assert.deepEqual(s.liveFiles(), [a.sha256, a.thumbSha256].sort());
  assert.deepEqual(settingsRepo(s.db).get(NO_PHOTOS_KEY, []), []);
});

test('a photo file missing from this computer is skipped, not asked about again', async (t) => {
  const s = await setup(t);
  const a = s.aPhoto();
  const b = s.aPhoto();
  s.photos.update(a.id, {
    displayFile: `${s.event.id}/00000000-0000-4000-8000-000000000000-d.jpg`,
  });
  await s.sender.sendNow();
  assert.equal(s.photos.getById(a.id)?.liveFilesAt, null);
  assert.notEqual(s.photos.getById(b.id)?.liveFilesAt, null);
  const before = s.live.state.requests.length;
  await s.sender.sendNow();
  assert.equal(s.live.state.requests.length, before);
});

test('after a restart with live unreachable, the event shows offline, not waiting', async (t) => {
  const s = await setup(t);
  s.live.state.down = true;
  assert.equal(await s.sender.sendNow(), false);
  const state = s.sync.state(s.event.id);
  assert.equal(state?.lastErrorOffline, true);
  assert.match(String(state?.lastError), /could not be reached/);
});

test('after a restart, photo files still waiting go without any new change', async (t) => {
  const s = await setup(t, { photoSettings: { sendToLive: 'after-event' } });
  const a = s.aPhoto();
  await s.sender.sendNow();
  assert.deepEqual(s.liveFiles(), []);
  s.tick(24 * 60 * 60 * 1000);
  const restarted = s.newSender();
  assert.deepEqual(syncRepo(s.db).pending(), []);
  await restarted.sendNow();
  assert.deepEqual(s.liveFiles(), [a.sha256, a.thumbSha256].sort());
});

test("one club's refused key doesn't hold up another club's photo files", async (t) => {
  const s = await setup(t);
  const other = aClub(s.db);
  const otherEvent = anEvent(s.db, { clubId: other.id, seasonId: aSeason(s.db, other.id).id });
  s.sync.setClubKey(other.id, 'revoked-club-key-0009');
  s.sync.publish(otherEvent.id);
  const a = s.aPhoto();
  assert.equal(await s.sender.sendNow(), false, 'the other club failed');
  assert.match(String(s.sync.state(otherEvent.id)?.lastError), /club key/);
  assert.deepEqual(s.liveFiles(), [a.sha256, a.thumbSha256].sort());
});

test('photo backups: every file of approved photos goes; originals go here once live has them', async (t) => {
  const s = await setup(t, { liveBackups: true });
  const a = s.aPhoto({ original: true });
  const waiting = s.aPhoto({ status: 'waiting', original: true });
  const originalFile = /** @type {string} */ (a.originalFile);
  assert.equal(await s.sender.sendNow(), true);

  assert.deepEqual(
    s.liveBackups(),
    [a.sha256, a.thumbSha256, a.originalSha256].map(String).sort(),
    'a waiting photo may still be rejected: not backed up',
  );
  // Public files went first.
  const paths = s.paths();
  assert.ok(
    paths.indexOf('/api/v1/photos/missing') < paths.findIndex((p) => p.includes('photo-backups')),
  );
  const after = s.photos.getById(a.id);
  assert.notEqual(after?.backupAt, null);
  assert.notEqual(after?.originalOnLiveAt, null);
  assert.equal(after?.originalFile, null, '"Keep originals until they are on live"');
  assert.equal(s.files.has(originalFile), false);
  assert.equal(s.photos.getById(waiting.id)?.backupAt, null);

  // Nothing is sent twice.
  const reads = s.reads.length;
  assert.equal(await s.sender.sendNow(), true);
  assert.equal(s.reads.length, reads);
});

test('photo backups keep local originals with "always", and need the capability', async (t) => {
  const s = await setup(t, { liveBackups: true, photoSettings: { keepOriginals: 'always' } });
  const a = s.aPhoto({ original: true });
  assert.equal(await s.sender.sendNow(), true);
  assert.equal(s.liveBackups().length, 3);
  assert.equal(s.photos.getById(a.id)?.originalFile, a.originalFile);
  assert.equal(s.files.has(/** @type {string} */ (a.originalFile)), true);

  const none = await setup(t);
  const b = none.aPhoto({ original: true });
  assert.equal(await none.sender.sendNow(), true);
  assert.deepEqual(none.liveBackups(), []);
  assert.equal(none.photos.getById(b.id)?.backupAt, null);
  assert.equal(none.photos.getById(b.id)?.originalFile, b.originalFile);
});

test('a full photo backup space (507) waits an hour and says so; results still go', async (t) => {
  const s = await setup(t, { liveBackups: true });
  const a = s.aPhoto({ original: true });
  s.live.state.photoBackupFailWith.push({ status: 507 });
  assert.equal(await s.sender.sendNow(), true, 'results went');
  assert.match(String(s.sender.photoMessage(s.club.id)), /photo backup space/);
  assert.equal(s.photos.getById(a.id)?.backupAt, null);
  assert.equal(await s.sender.sendNow(), true);
  assert.deepEqual(s.liveBackups(), [], 'waits');
  s.tick(PHOTO_BACKUP_FULL_WAIT_MS);
  assert.equal(await s.sender.sendNow(), true);
  assert.equal(s.liveBackups().length, 3);
  assert.equal(s.sender.photoMessage(s.club.id), null);
});

test("a removed photo's files come off live's backups, unless another photo has them", async (t) => {
  const s = await setup(t, { liveBackups: true, photoSettings: { keepOriginals: 'always' } });
  const a = s.aPhoto({ original: true });
  const b = s.aPhoto();
  assert.equal(await s.sender.sendNow(), true);
  assert.equal(s.liveBackups().length, 5);
  // A saved car photo is a copy with the same bytes: b's display copy stays for it.
  const saved = s.photos.create({
    clubId: s.club.id,
    eventId: null,
    kind: 'vehicle',
    participantId: null,
  });
  s.photos.update(saved.id, { status: 'approved', sha256: b.sha256 });
  s.photos.remove(a.id);
  s.photos.remove(b.id);
  assert.equal(await s.sender.sendNow(), true);
  assert.deepEqual(s.liveBackups(), [String(b.sha256)]);
  assert.equal(s.photos.hasBackupRemovals(s.club.id), false);
});

test('a key for another club on live forgets the backups; relinking the same club keeps them', async (t) => {
  const s = await setup(t, { liveBackups: true });
  const a = s.aPhoto({ original: true });
  assert.equal(await s.sender.sendNow(), true);
  assert.notEqual(s.photos.getById(a.id)?.backupAt, null);
  assert.equal(s.photos.getById(a.id)?.originalFile, null, 'its original is only on live now');
  // `hello` named the club the backups went to: the same club again keeps them, even after a
  // key pasted by hand (no club to compare when it is saved).
  s.sync.setClubKey(s.club.id, KEY);
  assert.deepEqual(s.sync.notePhotoBackupClub(s.club.id, 'https://home.test'), {
    changed: false,
    originalsOnlyOnOldClub: 0,
  });
  assert.notEqual(s.photos.getById(a.id)?.backupAt, null);
  // Another club: everything goes again, and the originals deleted here are counted as lost to it.
  assert.deepEqual(s.sync.notePhotoBackupClub(s.club.id, 'https://away.test'), {
    changed: true,
    originalsOnlyOnOldClub: 1,
  });
  assert.equal(s.photos.getById(a.id)?.backupAt, null);
});

test('a file taken off live is sent again for a later photo with the same bytes', async (t) => {
  const s = await setup(t, { liveBackups: true, photoSettings: { keepOriginals: 'always' } });
  const a = s.aPhoto();
  // The photo's record goes after its display copy went: that file is queued to come off live.
  s.onRead(() => {
    if (s.reads.length === 2) s.photos.remove(a.id);
  });
  assert.equal(await s.sender.sendNow(), true);
  s.onRead(() => {});
  assert.equal(await s.sender.sendNow(), true);
  assert.deepEqual(s.liveBackups(), [], 'taken off live');
  // A saved car photo with the same display copy: it must go up again, not count as sent.
  const saved = s.photos.create({
    clubId: s.club.id,
    eventId: null,
    kind: 'vehicle',
    participantId: null,
  });
  s.photos.update(saved.id, {
    status: 'approved',
    displayFile: a.displayFile,
    sha256: a.sha256,
    thumbFile: a.thumbFile,
    thumbSha256: a.thumbSha256,
  });
  assert.equal(await s.sender.sendNow(), true);
  assert.deepEqual(s.liveBackups(), [a.sha256, a.thumbSha256].map(String).sort());
  assert.notEqual(s.photos.getById(saved.id)?.backupAt, null);
});

test('an original that arrives while the other files go is not marked, nor deleted', async (t) => {
  const s = await setup(t, { liveBackups: true });
  const a = s.aPhoto();
  let added = false;
  // Reads: the public display copy and thumbnail, then the backup's display copy and thumbnail.
  // The original arrives just before the last one, once the backup's list was made.
  s.onRead(() => {
    if (added || s.reads.length !== 3) return;
    added = true;
    const full = s.files.write(
      s.event.id,
      'original',
      withSegments(tinyJpeg(), [segment(0xfe, 'late')]),
    );
    s.photos.update(a.id, {
      originalFile: full.file,
      originalBytes: full.bytes,
      originalSha256: full.sha256,
      backupAt: null,
    });
  });
  assert.equal(await s.sender.sendNow(), true);
  assert.ok(added);
  const after = /** @type {import('../../src/db/repos/photos.js').Photo} */ (
    s.photos.getById(a.id)
  );
  assert.equal(after.backupAt, null, 'its original isn\u2019t on live yet');
  assert.notEqual(after.originalFile, null, 'not deleted before live has it');
  assert.ok(s.files.has(String(after.originalFile)));
  // The next pass sends the original too, then marks it and clears it here.
  assert.equal(await s.sender.sendNow(), true);
  assert.ok(s.liveBackups().includes(String(after.originalSha256)));
  assert.notEqual(s.photos.getById(a.id)?.backupAt, null);
  assert.equal(s.photos.getById(a.id)?.originalFile, null);
});

test('a photo removed while its backup goes has its sent files taken off live', async (t) => {
  const s = await setup(t, { liveBackups: true });
  const a = s.aPhoto();
  s.onRead(() => {
    // Before the backup's first file: its list is made, its record goes.
    if (s.reads.length === 2) s.photos.remove(a.id);
  });
  assert.equal(await s.sender.sendNow(), true);
  // Its removal is a change for live, so the backup stopped after the first file.
  assert.equal(s.liveBackups().length, 1);
  assert.equal(s.photos.hasBackupRemovals(s.club.id), true);
  assert.equal(await s.sender.sendNow(), true);
  assert.deepEqual(s.liveBackups(), []);
});

test('a slow link never sends the same backup file twice', async (t) => {
  const s = await setup(t, { liveBackups: true });
  s.aPhoto({ original: true });
  assert.equal(await s.sender.sendNow(), true); // public files and part of the backups
  // Each read takes the whole pass's photo time.
  s.onRead(() => s.tick(PHOTO_PASS_MS));
  for (let i = 0; i < 5 && s.liveBackups().length < 3; i += 1) await s.sender.sendNow();
  assert.equal(s.liveBackups().length, 3);
  const puts = s.paths().filter((p) => p.startsWith('/api/v1/photo-backups/'));
  assert.equal(puts.length, new Set(puts).size, 'each file once');
});

test('fetch photos from live puts back the files missing here, checked by fingerprint', async (t) => {
  const s = await setup(t, { liveBackups: true, photoSettings: { keepOriginals: 'always' } });
  const a = s.aPhoto({ original: true });
  const b = s.aPhoto();
  assert.equal(await s.sender.sendNow(), true);
  const fetcher = createPhotoFetch({
    db: s.db,
    files: s.files,
    sync: s.sync,
    client: liveClient({ baseUrl: s.live.url }),
  });
  assert.equal(fetcher.status(s.club.id).missing, 0);
  // As after a restore on another computer: the records are here, the files aren't.
  const gone = [a.displayFile, a.thumbFile, a.originalFile, b.displayFile].map(String);
  s.files.remove(gone);
  // One of them live no longer has.
  s.live.state.photoBackupFiles.get('home')?.delete(String(b.sha256));
  assert.equal(fetcher.status(s.club.id).missing, 4);
  assert.deepEqual(fetcher.start(s.club.id), { ok: true });
  await fetcher.idle(s.club.id);
  const done = fetcher.status(s.club.id);
  assert.deepEqual(
    { missing: done.missing, fetched: done.fetched, failed: done.failed, running: done.running },
    { missing: 1, fetched: 3, failed: 1, running: false },
  );
  for (const f of gone.slice(0, 3)) assert.equal(s.files.has(f), true);

  // Without a key there is nothing to fetch from.
  s.sync.setClubKey(s.club.id, null);
  assert.equal('problem' in fetcher.start(s.club.id), true);
});
