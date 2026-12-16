// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { clubsRepo } from '../../src/db/repos/clubs.js';
import { eventsRepo } from '../../src/db/repos/events.js';
import { memberCarsRepo } from '../../src/db/repos/memberCars.js';
import { membersRepo } from '../../src/db/repos/members.js';
import { participantsRepo } from '../../src/db/repos/participants.js';
import { photosRepo } from '../../src/db/repos/photos.js';
import {
  DEMO_CAR_STYLES,
  DEMO_EVENT_PHOTOS,
  DEMO_PHOTO_CREDIT,
  demoCarPhotoName,
} from '../../src/domain/demoPhotos.js';
import { cleanJpeg } from '../../src/domain/photos/jpeg.js';
import { PHOTO_LIMITS, photoSettingsOf } from '../../src/domain/photos/settings.js';
import { createHub } from '../../src/realtime/hub.js';
import {
  createDemoService,
  DEMO_PHOTOS_DIR,
  DEMO_PHOTOS_PAST,
  DEMO_PHOTOS_TODAY,
} from '../../src/services/demo.js';
import { createPhotoFiles } from '../../src/services/photos.js';
import { createTimingService } from '../../src/services/timing.js';
import { aClub, anEvent, aSeason, aUser, TEST_HASH_PARAMS } from '../builders.js';
import { testDb } from '../helpers/db.js';
import { tempDir } from '../helpers/tmp.js';

const TODAY = '2026-06-13';
const NOW = Date.UTC(2026, 5, 13, 15);

/** @param {import('node:test').TestContext} t */
function setup(t) {
  const db = testDb(t, { clock: () => NOW });
  aUser(db, { clubId: null, username: 'owner', role: 'owner' });
  const timing = createTimingService({ db, hub: createHub(), clock: () => NOW });
  const files = createPhotoFiles({ dataDir: tempDir(t), freeBytes: () => 100e9 });
  const demo = createDemoService({
    db,
    timing,
    clock: () => NOW,
    hashParams: TEST_HASH_PARAMS,
    photoFiles: files,
    members: 40,
    pause: async () => {},
  });
  return { db, files, demo };
}

/** Every file under a folder, relative to it with / between parts. @param {string} dir */
function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
}

test('every sample photo the demo can use is there, as a display copy and a thumbnail within the limits', () => {
  const names = new Set(DEMO_EVENT_PHOTOS.map((p) => p.name));
  for (const style of new Set(Object.values(DEMO_CAR_STYLES))) {
    for (const color of [
      'Red',
      'Blue',
      'White',
      'Black',
      'Silver',
      'Gray',
      'Yellow',
      'Green',
      'Orange',
    ]) {
      names.add(`car-${style}-${color.toLowerCase()}`);
    }
  }
  for (const name of names) {
    for (const [suffix, limits] of /** @type {const} */ ([
      ['d', PHOTO_LIMITS.display],
      ['t', PHOTO_LIMITS.thumb],
    ])) {
      const bytes = readFileSync(path.join(DEMO_PHOTOS_DIR, `${name}-${suffix}.jpg`));
      assert.ok(bytes.length <= limits.maxBytes, `${name}-${suffix} is too big`);
      const read = cleanJpeg(bytes, { maxDimension: limits.maxDimension });
      assert.equal(read.ok, true, `${name}-${suffix}`);
    }
  }
  // Nothing in the folder that the demo doesn't use, so the executable carries no dead weight.
  const used = new Set([...names].flatMap((n) => [`${n}-d.jpg`, `${n}-t.jpg`]));
  for (const file of readdirSync(DEMO_PHOTOS_DIR)) {
    if (file.endsWith('.jpg')) assert.ok(used.has(file), `${file} is not used`);
  }
});

test('the demo club has photos on, saved car photos, car photos at today’s event and event photos', async (t) => {
  const { db, files, demo } = setup(t);
  await demo.add({ today: TODAY });
  const status = /** @type {import('../../src/services/demo.js').DemoStatus} */ (demo.status());
  const club = /** @type {import('../../src/db/repos/clubs.js').Club} */ (
    clubsRepo(db).getById(status.clubId)
  );
  assert.equal(photoSettingsOf(club).enabled, true);
  const photos = photosRepo(db);

  // A saved photo for each member's car that has one drawn, and none for the rest.
  let saved = 0;
  for (const member of membersRepo(db).listAll(club.id)) {
    for (const car of memberCarsRepo(db).list(member.id)) {
      const drawn = demoCarPhotoName({ model: car.model, color: car.color }) !== null;
      assert.equal(car.photoId !== null, drawn, `${car.make} ${car.model}`);
      if (car.photoId === null) continue;
      saved++;
      const photo = /** @type {import('../../src/db/repos/photos.js').Photo} */ (
        photos.getById(car.photoId)
      );
      assert.equal(photo.eventId, null);
      assert.equal(photo.status, 'approved');
      assert.ok(files.has(/** @type {string} */ (photo.displayFile)));
      assert.ok(files.has(/** @type {string} */ (photo.thumbFile)));
    }
  }
  assert.ok(saved > 20, `${saved} saved car photos`);

  // Today's entries start with their car's saved photo.
  const today = participantsRepo(db).listByEvent(/** @type {number} */ (status.todayEventId));
  for (const entry of today) {
    const drawn = demoCarPhotoName({ model: entry.carModel, color: entry.carColor }) !== null;
    assert.equal(entry.vehiclePhotoId !== null, drawn, `#${entry.carNumber}`);
    if (entry.vehiclePhotoId === null) continue;
    const photo = /** @type {import('../../src/db/repos/photos.js').Photo} */ (
      photos.getById(entry.vehiclePhotoId)
    );
    assert.equal(photo.kind, 'vehicle');
    assert.equal(photo.status, 'approved');
    assert.equal(photo.participantId, entry.id);
    assert.ok(files.has(/** @type {string} */ (photo.displayFile)));
  }

  // Approved event photos at every event, credited, tagged with a driver of a car like the one
  // the photo shows.
  for (const event of eventsRepo(db).listByClub(club.id)) {
    const list = photos.listByEvent(event.id, { kind: 'event' });
    const wanted = event.id === status.todayEventId ? DEMO_PHOTOS_TODAY : DEMO_PHOTOS_PAST;
    assert.equal(list.length, wanted, event.name);
    const entries = new Map(
      participantsRepo(db)
        .listByEvent(event.id)
        .map((e) => [e.id, e]),
    );
    const tags = photos.carsOf(list.map((p) => p.id));
    for (const photo of list) {
      assert.equal(photo.status, 'approved');
      assert.equal(photo.credit, DEMO_PHOTO_CREDIT);
      assert.ok(photo.caption.length > 0);
      assert.ok(photo.width && photo.height && photo.takenAt);
      assert.ok(files.has(/** @type {string} */ (photo.displayFile)));
      assert.ok(files.has(/** @type {string} */ (photo.thumbFile)));
      const looks = DEMO_EVENT_PHOTOS.filter((p) => p.caption === photo.caption && p.car).map((p) =>
        demoCarPhotoName(/** @type {{ model: string, color: string }} */ (p.car)),
      );
      for (const participantId of tags.get(photo.id) ?? []) {
        const entry = entries.get(participantId);
        assert.ok(entry, 'tagged with an entry of the same event');
        assert.ok(
          looks.includes(demoCarPhotoName({ model: entry.carModel, color: entry.carColor })),
          'tagged with a driver of a car like the one shown',
        );
      }
    }
  }
});

test('the photos are the same every time, and removing or refreshing the demo deletes its files', async (t) => {
  const { db, files, demo } = setup(t);
  // Another club's photo file stays.
  const club = aClub(db, { shortName: 'real' });
  const event = anEvent(db, { clubId: club.id, seasonId: aSeason(db, club.id).id });
  const kept = files.write(
    event.id,
    'display',
    readFileSync(path.join(DEMO_PHOTOS_DIR, 'event-grid-d.jpg')),
  );

  await demo.add({ today: TODAY });
  const first = photosRepo(db)
    .filesOfClub(/** @type {number} */ (demo.status()?.clubId))
    .sort();
  assert.ok(first.length > 0);
  const firstCount = filesUnder(files.root).length;
  assert.equal(firstCount, first.length + 1);

  const refreshed = await demo.refresh({ today: TODAY });
  assert.equal(refreshed.ok, true);
  const second = photosRepo(db).filesOfClub(/** @type {number} */ (demo.status()?.clubId));
  // Same number of photos (the same seed), all new files, none of the old ones left.
  assert.equal(second.length, first.length);
  assert.equal(filesUnder(files.root).length, firstCount);
  for (const file of first) assert.equal(second.includes(file), false);

  assert.equal(demo.remove().removed, true);
  assert.deepEqual(filesUnder(files.root), [kept.file]);
});

test('without the photo files the demo has no photos and photos stay off', async (t) => {
  const db = testDb(t, { clock: () => NOW });
  aUser(db, { clubId: null, username: 'owner', role: 'owner' });
  const timing = createTimingService({ db, hub: createHub(), clock: () => NOW });
  const demo = createDemoService({
    db,
    timing,
    hashParams: TEST_HASH_PARAMS,
    members: 10,
    pause: async () => {},
  });
  await demo.add({ today: TODAY });
  const clubId = /** @type {number} */ (demo.status()?.clubId);
  const club = /** @type {import('../../src/db/repos/clubs.js').Club} */ (
    clubsRepo(db).getById(clubId)
  );
  assert.equal(photoSettingsOf(club).enabled, false);
  assert.deepEqual(photosRepo(db).filesOfClub(clubId), []);
});
