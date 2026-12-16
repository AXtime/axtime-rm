// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { hashPassword } from '../../src/auth/password.js';
import { clubsRepo } from '../../src/db/repos/clubs.js';
import { membersRepo } from '../../src/db/repos/members.js';
import { participantsRepo } from '../../src/db/repos/participants.js';
import { photosRepo } from '../../src/db/repos/photos.js';
import { PHOTOS_DIR } from '../../src/services/photos.js';
import {
  aClub,
  aMember,
  anEvent,
  aParticipant,
  aSeason,
  aUser,
  someClasses,
  TEST_HASH_PARAMS,
} from '../builders.js';
import { apiClient } from '../helpers/client.js';
import { exifWithGps, segment, tinyJpeg, withSegments } from '../helpers/jpeg.js';
import { startTestServer } from '../helpers/server.js';

const PASSWORD = 'a long test password';

/** @param {import('node:test').TestContext} t */
async function setup(t) {
  const { url, running, dataDir } = await startTestServer(t);
  const { db } = running;
  const club = aClub(db, { shortName: 'home' });
  clubsRepo(db).update(club.id, { settings: { photos: { enabled: true } } });
  const other = aClub(db, { shortName: 'away' });
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id });
  const entry = { id: aParticipant(db, event.id) };
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  for (const [username, role, clubId] of /** @type {const} */ ([
    ['reg', 'registrar', club.id],
    ['tech', 'tech_inspector', club.id],
    ['desk', 'worker_checkin', club.id],
    ['queuer', 'car_queuer', club.id],
    ['away', 'club_admin', other.id],
    ['boss', 'event_admin', club.id],
    ['admin', 'club_admin', club.id],
  ])) {
    aUser(db, { clubId, username, role, passwordHash });
  }
  /** @param {string} username */
  const loginAs = async (username) => {
    const api = apiClient(url);
    assert.equal((await api.post('/auth/login', { username, password: PASSWORD })).status, 200);
    return api;
  };
  /**
   * Send one copy as the browser does: the raw file with the upload header.
   * @param {{ cookie: string | null }} api
   * @param {number} id
   * @param {string} copy
   * @param {Buffer} bytes
   * @param {{ header?: boolean }} [options]
   */
  const putCopy = async (api, id, copy, bytes, { header = true } = {}) => {
    /** @type {Record<string, string>} */
    const headers = { 'content-type': 'image/jpeg' };
    if (header) headers['x-axtime-upload'] = '1';
    if (api.cookie) headers.cookie = api.cookie;
    const res = await fetch(`${url}/api/v1/photos/${id}/${copy}`, {
      method: 'PUT',
      headers,
      body: new Uint8Array(bytes),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  /** @param {string | null} file */
  const onDisk = (file) => file !== null && existsSync(path.join(dataDir, PHOTOS_DIR, file));
  /** @param {string | null} file */
  const fileOf = (file) => path.join(dataDir, PHOTOS_DIR, String(file));
  /** @param {{ cookie: string | null } | null} api @param {number} id @param {string} copy */
  const getCopy = async (api, id, copy) => {
    /** @type {Record<string, string>} */
    const headers = {};
    if (api?.cookie) headers.cookie = api.cookie;
    const res = await fetch(`${url}/api/v1/photos/${id}/${copy}.jpg`, { headers });
    return {
      status: res.status,
      type: res.headers.get('content-type'),
      bytes: Buffer.from(await res.arrayBuffer()),
      cache: res.headers.get('cache-control'),
    };
  };
  const audits = (/** @type {string} */ action) =>
    db.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE action = ?').get(action)?.n;
  /**
   * Take a whole car photo for an entry.
   * @param {Awaited<ReturnType<typeof loginAs>>} api
   * @param {number} participantId
   */
  const takePhoto = async (api, participantId) => {
    const created = await api.post(`/events/${event.id}/photos`, {
      kind: 'vehicle',
      participantId,
    });
    assert.equal(created.status, 201);
    const id = created.body.photo.id;
    assert.equal((await putCopy(api, id, 'display', tinyJpeg())).status, 200);
    const done = await putCopy(api, id, 'thumb', tinyJpeg());
    assert.equal(done.status, 200);
    return done.body.photo;
  };
  return {
    url,
    db,
    club,
    other,
    event,
    entry,
    loginAs,
    putCopy,
    getCopy,
    onDisk,
    fileOf,
    audits,
    takePhoto,
  };
}

test('starting a car photo: permissions, validation, photos turned off', async (t) => {
  const { url, db, club, event, entry, loginAs } = await setup(t);
  const route = `/events/${event.id}/photos`;
  const body = { kind: 'vehicle', participantId: entry.id };

  assert.equal((await apiClient(url).post(route, body)).status, 401);
  assert.equal((await (await loginAs('queuer')).post(route, body)).status, 403);
  assert.equal((await (await loginAs('away')).post(route, body)).status, 403);

  const reg = await loginAs('reg');
  for (const bad of [
    {},
    { kind: 'event', participantId: entry.id },
    { kind: 'vehicle', participantId: 'x' },
    { kind: 'vehicle', participantId: entry.id, takenAt: -1 },
    { kind: 'vehicle', participantId: entry.id, extra: 1 },
  ]) {
    assert.equal((await reg.post(route, bad)).status, 400, JSON.stringify(bad));
  }
  const elsewhere = anEvent(db, { clubId: club.id, seasonId: event.seasonId });
  const stranger = { id: aParticipant(db, elsewhere.id) };
  const wrongEntry = await reg.post(route, { kind: 'vehicle', participantId: stranger.id });
  assert.equal(wrongEntry.status, 400);
  assert.ok(wrongEntry.body.error.fields.participantId);

  for (const who of ['reg', 'desk', 'tech']) {
    const res = await (await loginAs(who)).post(route, { ...body, takenAt: 1_700_000_000_000 });
    assert.equal(res.status, 201, `${who} ${JSON.stringify(res.body)}`);
    assert.equal(res.body.photo.status, 'uploading');
    assert.equal(res.body.photo.kind, 'vehicle');
    assert.equal(res.body.photo.takenAt, 1_700_000_000_000);
    assert.equal(res.body.photo.uploadSession, undefined, 'no session details');
  }

  clubsRepo(db).update(club.id, { settings: { photos: { enabled: false } } });
  assert.equal((await reg.post(route, body)).status, 409);
});

test('a finished car photo becomes the entry’s, with metadata stripped', async (t) => {
  const { db, event, entry, loginAs, putCopy, getCopy, onDisk, audits } = await setup(t);
  const reg = await loginAs('reg');
  const created = await reg.post(`/events/${event.id}/photos`, {
    kind: 'vehicle',
    participantId: entry.id,
  });
  const id = created.body.photo.id;

  // Copies: upload header required, JPEG checked from the bytes, permission checked.
  assert.equal((await putCopy(reg, id, 'display', tinyJpeg(), { header: false })).status, 415);
  assert.equal((await putCopy(reg, id, 'display', Buffer.from('not a jpeg'))).status, 400);
  assert.equal((await putCopy(await loginAs('queuer'), id, 'display', tinyJpeg())).status, 403);
  assert.equal((await putCopy(await loginAs('away'), id, 'display', tinyJpeg())).status, 403);
  assert.equal((await putCopy(reg, 999_999, 'display', tinyJpeg())).status, 404);

  const gps = withSegments(tinyJpeg(), [exifWithGps(), segment(0xfe, Buffer.from('comment'))]);
  const display = await putCopy(reg, id, 'display', gps);
  assert.equal(display.status, 200);
  assert.equal(display.body.photo.status, 'uploading', 'waits for the thumbnail');
  assert.equal(display.body.photo.width, 16);
  assert.equal(participantsRepo(db).getById(entry.id)?.vehiclePhotoId, null);

  const thumb = await putCopy(reg, id, 'thumb', tinyJpeg());
  assert.equal(thumb.status, 200);
  assert.equal(thumb.body.photo.status, 'approved');
  assert.equal(typeof thumb.body.seq, 'number', 'pushed to the registration desks');
  assert.equal(participantsRepo(db).getById(entry.id)?.vehiclePhotoId, id);
  assert.equal(audits('photo.vehicle.set'), 1);
  assert.equal((await putCopy(reg, id, 'thumb', tinyJpeg())).status, 409, 'already complete');

  const stored = /** @type {import('../../src/db/repos/photos.js').Photo} */ (
    photosRepo(db).getById(id)
  );
  assert.ok(onDisk(stored.displayFile) && onDisk(stored.thumbFile));
  const served = await getCopy(reg, id, 'display');
  assert.equal(served.status, 200);
  assert.equal(served.type, 'image/jpeg');
  assert.equal(served.bytes.includes(Buffer.from('Exif')), false, 'Exif with GPS removed');
  assert.equal(served.bytes.includes(Buffer.from('comment')), false);
  assert.match(served.cache ?? '', /public/);

  // The original comes later, and only event admins can fetch it.
  assert.equal((await putCopy(reg, id, 'original', tinyJpeg())).status, 200);
  assert.equal(photosRepo(db).getById(id)?.originalWidth, 16);
  assert.equal((await putCopy(reg, id, 'original', tinyJpeg())).status, 409, 'sent once');
  assert.equal((await getCopy(reg, id, 'original')).status, 404);
  const boss = await loginAs('boss');
  const original = await getCopy(boss, id, 'original');
  assert.equal(original.status, 200);
  assert.match(original.cache ?? '', /private/);
});

test('a new photo replaces the old one, files included', async (t) => {
  const { db, entry, loginAs, onDisk, takePhoto } = await setup(t);
  const tech = await loginAs('tech');
  const first = await takePhoto(tech, entry.id);
  const old = /** @type {import('../../src/db/repos/photos.js').Photo} */ (
    photosRepo(db).getById(first.id)
  );
  const second = await takePhoto(await loginAs('desk'), entry.id);
  assert.equal(participantsRepo(db).getById(entry.id)?.vehiclePhotoId, second.id);
  assert.equal(photosRepo(db).getById(first.id), null);
  assert.equal(onDisk(old.displayFile), false);
  assert.equal(onDisk(old.thumbFile), false);
});

test('who sees a car photo: volunteers always; others unless opted out or photos off', async (t) => {
  const { url, db, club, event, entry, loginAs, getCopy, takePhoto } = await setup(t);
  const photo = await takePhoto(await loginAs('reg'), entry.id);
  const anyone = apiClient(url);
  const queuer = await loginAs('queuer');
  const listed = async (/** @type {ReturnType<typeof apiClient>} */ api) =>
    (await api.get(`/events/${event.id}/participants`)).body.items[0].vehiclePhotoId;

  assert.equal((await getCopy(null, photo.id, 'thumb')).status, 200);
  assert.equal(await listed(anyone), photo.id);
  assert.equal(await listed(queuer), photo.id);

  // The driver opts out at check-in: the public no longer sees it, the volunteers still do.
  const desk = await loginAs('desk');
  const optOut = await desk.patch(`/participants/${entry.id}`, { photoOptOut: true });
  assert.equal(optOut.status, 200);
  assert.equal(optOut.body.participant.photoOptOut, true);
  assert.equal((await desk.patch(`/participants/${entry.id}`, { photoOptOut: 'yes' })).status, 400);
  assert.equal((await getCopy(null, photo.id, 'thumb')).status, 404);
  assert.equal(await listed(anyone), null);
  assert.equal(await listed(queuer), photo.id);
  const forVolunteer = await getCopy(queuer, photo.id, 'thumb');
  assert.equal(forVolunteer.status, 200);
  assert.match(forVolunteer.cache ?? '', /^private/, 'no shared cache keeps an opted-out photo');

  await desk.patch(`/participants/${entry.id}`, { photoOptOut: false });
  clubsRepo(db).update(club.id, { settings: { photos: { enabled: false } } });
  assert.equal((await getCopy(null, photo.id, 'display')).status, 404);
  assert.equal(await listed(anyone), null);
  assert.equal((await getCopy(null, photo.id, 'original')).status, 404);
});

test('a missing file is a 404 nobody keeps; deleting the event takes its files', async (t) => {
  const { db, event, entry, loginAs, getCopy, onDisk, fileOf, takePhoto } = await setup(t);
  const reg = await loginAs('reg');
  const photo = await takePhoto(reg, entry.id);
  const stored = /** @type {import('../../src/db/repos/photos.js').Photo} */ (
    photosRepo(db).getById(photo.id)
  );
  const second = await takePhoto(reg, aParticipant(db, event.id));
  const kept = /** @type {import('../../src/db/repos/photos.js').Photo} */ (
    photosRepo(db).getById(second.id)
  );
  // As after a restore without the photos folder.
  rmSync(fileOf(stored.displayFile), { force: true });
  const missing = await getCopy(reg, photo.id, 'display');
  assert.equal(missing.status, 404);
  assert.equal(missing.cache, 'no-store');

  const boss = await loginAs('boss');
  const gone = await boss.del(`/events/${event.id}?confirm=${encodeURIComponent(event.name)}`);
  assert.equal(gone.status, 204);
  assert.equal(onDisk(kept.displayFile), false);
  assert.equal(onDisk(kept.thumbFile), false);
});

test('removing a car photo: permissions, entry cleared, files gone', async (t) => {
  const { url, db, entry, loginAs, onDisk, audits, takePhoto } = await setup(t);
  const photo = await takePhoto(await loginAs('reg'), entry.id);
  const stored = /** @type {import('../../src/db/repos/photos.js').Photo} */ (
    photosRepo(db).getById(photo.id)
  );
  assert.equal((await apiClient(url).del(`/photos/${photo.id}`)).status, 401);
  assert.equal((await (await loginAs('queuer')).del(`/photos/${photo.id}`)).status, 403);
  assert.equal((await (await loginAs('away')).del(`/photos/${photo.id}`)).status, 403);

  const res = await (await loginAs('tech')).del(`/photos/${photo.id}`);
  assert.equal(res.status, 200);
  assert.equal(participantsRepo(db).getById(entry.id)?.vehiclePhotoId, null);
  assert.equal(photosRepo(db).getById(photo.id), null);
  assert.equal(onDisk(stored.displayFile), false);
  assert.equal(audits('photo.delete'), 1);
  assert.equal((await (await loginAs('tech')).del(`/photos/${photo.id}`)).status, 404);
});

test('a car photo saved on the member’s car starts their next entry (P13.3)', async (t) => {
  const { url, db, club, event, loginAs, getCopy, onDisk, audits, takePhoto } = await setup(t);
  someClasses(db, event.seasonId);
  const member = aMember(db, club.id, {
    cars: [{ year: 2019, make: 'Mazda', model: 'MX-5', color: 'Red', description: '' }],
  });
  const reg = await loginAs('reg');
  const first = await reg.post(`/events/${event.id}/participants`, {
    memberId: member.id,
    carNumber: '8',
    className: 'SS',
  });
  assert.equal(first.status, 201);
  const entryId = first.body.participant.id;
  assert.equal(first.body.participant.vehiclePhotoId, null, 'nothing saved yet');
  const photo = await takePhoto(reg, entryId);
  const route = `/photos/${photo.id}/save-for-car`;

  assert.equal((await apiClient(url).post(route)).status, 401);
  assert.equal((await (await loginAs('queuer')).post(route)).status, 403);
  assert.equal((await (await loginAs('away')).post(route)).status, 403);
  const walkUp = await takePhoto(reg, aParticipant(db, event.id));
  assert.equal((await reg.post(`/photos/${walkUp.id}/save-for-car`)).status, 409, 'not a member');

  const saved = await (await loginAs('tech')).post(route);
  assert.equal(saved.status, 201);
  assert.equal(saved.body.photo.eventId, null);
  assert.equal(audits('photo.member_car.set'), 1);
  const cars = membersRepo(db).getById(member.id)?.cars ?? [];
  assert.equal(cars[0].photoId, saved.body.photo.id);
  const savedRow = /** @type {import('../../src/db/repos/photos.js').Photo} */ (
    photosRepo(db).getById(saved.body.photo.id)
  );
  assert.match(String(savedRow.displayFile), /^members\//);
  assert.equal(savedRow.originalFile, null, 'no original kept for a saved photo');
  // Staff see it; nobody else.
  assert.equal((await getCopy(reg, savedRow.id, 'thumb')).status, 200);
  assert.equal((await getCopy(null, savedRow.id, 'thumb')).status, 404);

  // Editing the member keeps the photo with its car.
  membersRepo(db).update(member.id, {
    cars: [
      { year: 2010, make: 'Honda', model: 'S2000', color: 'Black', description: '' },
      { year: 2019, make: 'mazda', model: 'MX-5 ', color: 'red', description: 'track car' },
    ],
  });
  assert.equal(membersRepo(db).getById(member.id)?.cars[1].photoId, savedRow.id);

  // The next event: the entry for that car starts with a copy of the saved photo.
  const next = anEvent(db, { clubId: club.id, seasonId: event.seasonId });
  const second = await reg.post(`/events/${next.id}/participants`, {
    memberId: member.id,
    carNumber: '8',
    className: 'SS',
    carYear: 2019,
    carMake: 'Mazda',
    carModel: 'MX-5',
    carColor: 'Red',
  });
  assert.equal(second.status, 201);
  const copyId = second.body.participant.vehiclePhotoId;
  assert.equal(typeof copyId, 'number');
  assert.notEqual(copyId, savedRow.id);
  assert.equal(photosRepo(db).getById(copyId)?.eventId, next.id);

  // Removing the saved photo leaves past entries' photos alone.
  const gone = await reg.del(`/photos/${savedRow.id}`);
  assert.equal(gone.status, 200);
  assert.equal(membersRepo(db).getById(member.id)?.cars[1].photoId, null);
  assert.equal(onDisk(savedRow.displayFile), false);
  assert.equal(participantsRepo(db).getById(entryId)?.vehiclePhotoId, photo.id);
  assert.ok(photosRepo(db).getById(copyId));
});

test('saving for a car the member doesn’t have yet adds the car', async (t) => {
  const { db, club, event, loginAs, takePhoto } = await setup(t);
  const member = aMember(db, club.id);
  const entryId = aParticipant(db, event.id, {
    memberId: member.id,
    carMake: 'Subaru',
    carModel: 'BRZ',
  });
  const reg = await loginAs('reg');
  const photo = await takePhoto(reg, entryId);
  assert.equal((await reg.post(`/photos/${photo.id}/save-for-car`)).status, 201);
  const cars = membersRepo(db).getById(member.id)?.cars ?? [];
  assert.equal(cars.length, 1);
  assert.equal(cars[0].make, 'Subaru');
  assert.equal(typeof cars[0].photoId, 'number');
});

test('saved photos survive car edits and merges; a removed entry photo stays removed', async (t) => {
  const { db, club, event, loginAs, takePhoto } = await setup(t);
  someClasses(db, event.seasonId);
  const car = { year: 2019, make: 'Mazda', model: 'Mx5', color: 'Red', description: '' };
  const member = aMember(db, club.id, { cars: [car] });
  const reg = await loginAs('reg');
  const entryId = (
    await reg.post(`/events/${event.id}/participants`, {
      memberId: member.id,
      carNumber: '8',
      className: 'SS',
    })
  ).body.participant.id;
  const photo = await takePhoto(reg, entryId);
  const savedId = (await reg.post(`/photos/${photo.id}/save-for-car`)).body.photo.id;

  // A typo fixed in place keeps the photo.
  membersRepo(db).update(member.id, { cars: [{ ...car, model: 'MX-5' }] });
  assert.equal(membersRepo(db).getById(member.id)?.cars[0].photoId, savedId);

  // Merging a duplicate that has the saved photo moves it to the kept member's same car.
  const kept = aMember(db, club.id, { cars: [{ ...car, model: 'MX-5' }] });
  const admin = await loginAs('admin');
  const merged = await admin.post(`/clubs/${club.id}/members/merge`, {
    keepId: kept.id,
    mergeIds: [member.id],
  });
  assert.equal(merged.status, 200, JSON.stringify(merged.body));
  assert.equal(membersRepo(db).getById(kept.id)?.cars[0].photoId, savedId);

  // The entry's photo removed on purpose doesn't come back with an unrelated save.
  assert.equal((await reg.del(`/photos/${photo.id}`)).status, 200);
  const edited = await reg.patch(`/participants/${entryId}`, {
    carYear: 2019,
    carMake: 'Mazda',
    carModel: 'Mx5',
    carColor: 'Red',
    paid: true,
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.participant.vehiclePhotoId, null);
});

test('saving for a new car refuses a member who already has 20 cars, or photos turned off', async (t) => {
  const { db, club, event, loginAs, takePhoto } = await setup(t);
  const cars = Array.from({ length: 20 }, (_, i) => ({
    year: null,
    make: 'Make',
    model: `Model ${i}`,
    color: '',
    description: '',
  }));
  const member = aMember(db, club.id, { cars });
  const entryId = aParticipant(db, event.id, { memberId: member.id, carMake: 'Subaru' });
  const reg = await loginAs('reg');
  const photo = await takePhoto(reg, entryId);
  assert.equal((await reg.post(`/photos/${photo.id}/save-for-car`)).status, 409);
  assert.equal(membersRepo(db).getById(member.id)?.cars.length, 20);
  clubsRepo(db).update(club.id, { settings: { photos: { enabled: false } } });
  assert.equal((await reg.post(`/photos/${photo.id}/save-for-car`)).status, 409);
});

test('a car photo taken on the member page: permissions, validation, replaces the old one', async (t) => {
  const { url, db, club, other, event, loginAs, putCopy, getCopy, onDisk, audits } = await setup(t);
  someClasses(db, event.seasonId);
  const car = { year: 2019, make: 'Mazda', model: 'MX-5', color: 'Red' };
  const member = aMember(db, club.id, { cars: [{ ...car, description: '' }] });
  const stranger = aMember(db, other.id, { cars: [{ ...car, description: '' }] });
  const start = `/members/${member.id}/car-photos`;
  const attach = `/members/${member.id}/car-photo`;

  // Starting: signed in with members.manage at this club only; strict body.
  assert.equal((await apiClient(url).post(start, {})).status, 401);
  assert.equal((await (await loginAs('queuer')).post(start, {})).status, 403);
  assert.equal((await (await loginAs('tech')).post(start, {})).status, 403);
  assert.equal((await (await loginAs('away')).post(start, {})).status, 403);
  const reg = await loginAs('reg');
  assert.equal((await reg.post(start, { takenAt: -1 })).status, 400);
  assert.equal((await reg.post(start, { participantId: 1 })).status, 400);
  assert.equal((await reg.post(`/members/999999/car-photos`, {})).status, 404);

  /** Starts and sends a photo's two small copies. */
  const upload = async () => {
    const started = await reg.post(start, { takenAt: 1_700_000_000_000 });
    assert.equal(started.status, 201);
    assert.equal(started.body.photo.eventId, null);
    const id = started.body.photo.id;
    assert.equal(
      (await putCopy(reg, id, 'original', tinyJpeg())).status,
      409,
      'a saved car photo has no original',
    );
    assert.equal((await putCopy(reg, id, 'display', tinyJpeg())).status, 200);
    const thumb = await putCopy(reg, id, 'thumb', tinyJpeg());
    assert.equal(thumb.status, 200);
    assert.equal(thumb.body.photo.status, 'uploading', 'not finished until it is on the car');
    return id;
  };
  const firstId = await upload();
  // Someone without members.manage can't send copies of it.
  assert.equal((await putCopy(await loginAs('queuer'), firstId, 'thumb', tinyJpeg())).status, 403);

  // Attaching: validation, permission, the car must still be there.
  assert.equal((await reg.put(attach, { photoId: firstId })).status, 400);
  assert.equal((await reg.put(attach, { photoId: 'x', car })).status, 400);
  assert.equal(
    (await (await loginAs('queuer')).put(attach, { photoId: firstId, car })).status,
    403,
  );
  assert.equal(
    (await reg.put(attach, { photoId: firstId, car: { ...car, color: 'Blue' } })).status,
    409,
    'a car this member doesn’t have',
  );
  clubsRepo(db).update(other.id, { settings: { photos: { enabled: true } } });
  const away = await loginAs('away');
  assert.equal(
    (await away.put(`/members/${stranger.id}/car-photo`, { photoId: firstId, car })).status,
    404,
    'another club’s photo',
  );
  const set = await reg.put(attach, { photoId: firstId, car: { ...car, make: ' mazda ' } });
  assert.equal(set.status, 200);
  assert.equal(set.body.photo.status, 'approved');
  assert.equal(membersRepo(db).getById(member.id)?.cars[0].photoId, firstId);
  assert.equal(audits('photo.member_car.set'), 1);
  assert.equal((await reg.put(attach, { photoId: firstId, car })).status, 409, 'once only');
  const first = /** @type {import('../../src/db/repos/photos.js').Photo} */ (
    photosRepo(db).getById(firstId)
  );
  assert.match(String(first.displayFile), /^members\//);
  assert.equal((await getCopy(reg, firstId, 'thumb')).status, 200);
  assert.equal((await getCopy(null, firstId, 'thumb')).status, 404);

  // A new photo replaces the old one, files included.
  const secondId = await upload();
  assert.equal((await reg.put(attach, { photoId: secondId, car })).status, 200);
  assert.equal(membersRepo(db).getById(member.id)?.cars[0].photoId, secondId);
  assert.equal(photosRepo(db).getById(firstId), null);
  assert.equal(onDisk(first.displayFile), false);

  // It carries into the member's next entry with that car.
  const entry = await reg.post(`/events/${event.id}/participants`, {
    memberId: member.id,
    carNumber: '8',
    className: 'SS',
    carYear: 2019,
    carMake: 'Mazda',
    carModel: 'MX-5',
    carColor: 'Red',
  });
  assert.equal(entry.status, 201);
  assert.equal(typeof entry.body.participant.vehiclePhotoId, 'number');

  // Photos turned off: no new ones.
  clubsRepo(db).update(club.id, { settings: { photos: { enabled: false } } });
  assert.equal((await reg.post(start, {})).status, 409);
});

test('entries from the CSV import start with the member car’s saved photo', async (t) => {
  const { db, club, event, loginAs, putCopy } = await setup(t);
  someClasses(db, event.seasonId);
  const car = { year: 2019, make: 'Mazda', model: 'MX-5', color: 'Red' };
  const member = aMember(db, club.id, {
    firstName: 'Pat',
    lastName: 'Driver',
    clubMemberNo: 'M-77',
    cars: [{ ...car, description: '' }],
  });
  const reg = await loginAs('reg');
  const started = await reg.post(`/members/${member.id}/car-photos`, {});
  const id = started.body.photo.id;
  await putCopy(reg, id, 'display', tinyJpeg());
  await putCopy(reg, id, 'thumb', tinyJpeg());
  assert.equal(
    (await reg.put(`/members/${member.id}/car-photo`, { photoId: id, car })).status,
    200,
  );

  const csv = [
    'First Name,Last Name,Member Number,Car Number,Class,Year,Make,Model,Color',
    'Pat,Driver,M-77,8,SS,2019,Mazda,MX-5,Red',
  ].join('\n');
  const imported = await reg.post(`/events/${event.id}/participants/import?mode=apply`, { csv });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  assert.equal(imported.body.counts.registered, 1);
  const [entry] = participantsRepo(db).listByEvent(event.id);
  assert.equal(entry.memberId, member.id);
  assert.equal(typeof entry.vehiclePhotoId, 'number');
  assert.notEqual(entry.vehiclePhotoId, id);
});

test('entries carried to the next day of a multi-day event start with the saved photo', async (t) => {
  const { db, club, event, loginAs, putCopy } = await setup(t);
  const car = { year: 2019, make: 'Mazda', model: 'MX-5', color: 'Red' };
  const member = aMember(db, club.id, { cars: [{ ...car, description: '' }] });
  const admin = await loginAs('admin');
  const started = await admin.post(`/members/${member.id}/car-photos`, {});
  const id = started.body.photo.id;
  await putCopy(admin, id, 'display', tinyJpeg());
  await putCopy(admin, id, 'thumb', tinyJpeg());
  assert.equal(
    (await admin.put(`/members/${member.id}/car-photo`, { photoId: id, car })).status,
    200,
  );
  aParticipant(db, event.id, {
    memberId: member.id,
    carNumber: '8',
    carYear: 2019,
    carMake: 'Mazda',
    carModel: 'MX-5',
    carColor: 'Red',
  });

  // Add next day with its entries.
  const next = await admin.post(`/events/${event.id}/next-day`, { carryEntries: true });
  assert.equal(next.status, 201, JSON.stringify(next.body));
  const [carried] = participantsRepo(db)
    .listByEvent(next.body.event.id)
    .filter((p) => p.memberId === member.id);
  assert.equal(typeof carried.vehiclePhotoId, 'number');

  // The carry-over button on a day made without its entries.
  const third = await admin.post(`/events/${next.body.event.id}/next-day`, {});
  assert.equal(third.status, 201);
  const carry = await admin.post(`/events/${third.body.event.id}/carry-over`, {});
  assert.equal(carry.status, 200);
  const [again] = participantsRepo(db)
    .listByEvent(third.body.event.id)
    .filter((p) => p.memberId === member.id);
  assert.equal(typeof again.vehiclePhotoId, 'number');
});
