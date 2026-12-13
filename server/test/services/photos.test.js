// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { memberCarsRepo } from '../../src/db/repos/memberCars.js';
import { membersRepo } from '../../src/db/repos/members.js';
import { participantsRepo } from '../../src/db/repos/participants.js';
import { photosRepo } from '../../src/db/repos/photos.js';
import { MIN_FREE_BYTES_FOR_EVENT_PHOTOS } from '../../src/domain/photos/settings.js';
import {
  clearStalePhotos,
  createPhotoFiles,
  photoStorage,
  REJECTED_KEEP_MS,
  UNFINISHED_KEEP_MS,
} from '../../src/services/photos.js';
import { aClub, aMember, anEvent, aParticipant, aSeason } from '../builders.js';
import { testDb } from '../helpers/db.js';
import { tempDir } from '../helpers/tmp.js';

test('write saves a copy under a generated name in the event folder', (t) => {
  const dataDir = tempDir(t);
  const files = createPhotoFiles({ dataDir, freeBytes: () => 0 });
  const bytes = Buffer.from('photo');
  const saved = files.write(12, 'display', bytes);
  assert.match(saved.file, /^12\/[0-9a-f-]{36}-d\.jpg$/);
  assert.equal(saved.bytes, 5);
  assert.equal(saved.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(readFileSync(files.resolve(saved.file), 'utf8'), 'photo');
  assert.equal(files.write('members', 'thumb', bytes).file.startsWith('members/'), true);
  assert.equal(files.write(12, 'original', bytes).file.endsWith('-o.jpg'), true);
  // No temporary file left behind.
  assert.equal(
    readdirSync(path.join(dataDir, 'photos', '12')).some((n) => n.endsWith('.partial')),
    false,
  );

  files.remove([saved.file, null, saved.file]);
  assert.equal(existsSync(files.resolve(saved.file)), false);
});

test('resolve refuses names it did not make', (t) => {
  const files = createPhotoFiles({ dataDir: tempDir(t), freeBytes: () => 0 });
  for (const bad of ['../axtime.db', '12/../../x-d.jpg', '/etc/passwd', '12/abc-d.jpg', 'x/y']) {
    assert.throws(() => files.resolve(bad), /Not a photo file name/, bad);
  }
});

test('event photos stop under 2 GB free', (t) => {
  let free = MIN_FREE_BYTES_FOR_EVENT_PHOTOS;
  const files = createPhotoFiles({ dataDir: tempDir(t), freeBytes: () => free });
  assert.equal(files.roomForEventPhotos(), true);
  free -= 1;
  assert.equal(files.roomForEventPhotos(), false);
});

test('rejected photos go after a week and unfinished uploads after a day, files too', (t) => {
  let now = 1_000_000_000;
  const db = testDb(t, { clock: () => now });
  const club = aClub(db);
  const event = anEvent(db, { clubId: club.id, seasonId: aSeason(db, club.id).id });
  const files = createPhotoFiles({ dataDir: tempDir(t), freeBytes: () => 0 });
  const photos = photosRepo(db);
  /** @param {import('../../src/db/repos/photos.js').PhotoStatus} status */
  const make = (status) => {
    const photo = photos.create({ clubId: club.id, eventId: event.id, kind: 'event' });
    const d = files.write(event.id, 'display', Buffer.from('d'));
    photos.update(photo.id, { status, displayFile: d.file, reviewedAt: now });
    return { id: photo.id, file: d.file };
  };
  const rejected = make('rejected');
  const unfinished = make('uploading');
  const approved = make('approved');

  now += UNFINISHED_KEEP_MS + 1;
  assert.equal(clearStalePhotos({ db, files }), 1);
  assert.equal(photos.getById(unfinished.id), null);
  assert.equal(existsSync(files.resolve(unfinished.file)), false);
  assert.ok(photos.getById(rejected.id));

  now += REJECTED_KEEP_MS;
  assert.equal(clearStalePhotos({ db, files }), 1);
  assert.equal(photos.getById(rejected.id), null);
  assert.equal(existsSync(files.resolve(rejected.file)), false);
  assert.ok(photos.getById(approved.id), 'approved photos are never cleared');
  assert.equal(existsSync(files.resolve(approved.file)), true);
});

test('a car photo goes when its entry is removed', (t) => {
  const db = testDb(t);
  const club = aClub(db);
  const event = anEvent(db, { clubId: club.id, seasonId: aSeason(db, club.id).id });
  const files = createPhotoFiles({ dataDir: tempDir(t), freeBytes: () => 0 });
  const photos = photosRepo(db);
  const entryId = aParticipant(db, event.id);
  const keep = aParticipant(db, event.id);
  const photo = photos.create({
    clubId: club.id,
    eventId: event.id,
    kind: 'vehicle',
    participantId: entryId,
  });
  const kept = photos.create({
    clubId: club.id,
    eventId: event.id,
    kind: 'vehicle',
    participantId: keep,
  });
  const d = files.write(event.id, 'display', Buffer.from('d'));
  photos.update(photo.id, { status: 'approved', displayFile: d.file });
  photos.update(kept.id, { status: 'approved' });

  assert.equal(clearStalePhotos({ db, files }), 0);
  participantsRepo(db).remove(entryId);
  assert.equal(clearStalePhotos({ db, files }), 1);
  assert.equal(photos.getById(photo.id), null);
  assert.equal(existsSync(files.resolve(d.file)), false);
  assert.ok(photos.getById(kept.id));
});

test('a saved car photo goes once no member’s car points at it', (t) => {
  const db = testDb(t);
  const club = aClub(db);
  const files = createPhotoFiles({ dataDir: tempDir(t), freeBytes: () => 0 });
  const photos = photosRepo(db);
  const member = aMember(db, club.id, {
    cars: [{ year: null, make: 'Mazda', model: 'MX-5', color: '', description: '' }],
  });
  const make = () => {
    const photo = photos.create({ clubId: club.id, eventId: null, kind: 'vehicle' });
    const d = files.write('members', 'display', Buffer.from('d'));
    photos.update(photo.id, { status: 'approved', displayFile: d.file });
    return { id: photo.id, file: d.file };
  };
  const used = make();
  const loose = make();
  const cars = memberCarsRepo(db);
  cars.setPhoto(/** @type {{ id: number }} */ (cars.find(member.id, member.cars[0])).id, used.id);

  assert.equal(clearStalePhotos({ db, files }), 1);
  assert.equal(photos.getById(loose.id), null);
  assert.equal(existsSync(files.resolve(loose.file)), false);
  assert.ok(photos.getById(used.id));

  // The member's car is removed: its photo goes at the next clearing.
  membersRepo(db).update(member.id, { cars: [] });
  assert.equal(clearStalePhotos({ db, files }), 1);
  assert.equal(photos.getById(used.id), null);
});

test('photoStorage reports bytes held and free space', (t) => {
  const db = testDb(t);
  const club = aClub(db);
  const event = anEvent(db, { clubId: club.id, seasonId: aSeason(db, club.id).id });
  const photos = photosRepo(db);
  const photo = photos.create({ clubId: club.id, eventId: event.id, kind: 'vehicle' });
  photos.update(photo.id, {
    displayFile: 'x',
    displayBytes: 600,
    thumbFile: 'y',
    thumbBytes: 40,
    originalFile: 'z',
    originalBytes: 4000,
  });
  const files = createPhotoFiles({ dataDir: tempDir(t), freeBytes: () => 5 });
  assert.deepEqual(photoStorage({ db, files }), {
    photos: 1,
    bytes: 4640,
    originalBytes: 4000,
    freeBytes: 5,
    roomForEventPhotos: false,
  });
});
