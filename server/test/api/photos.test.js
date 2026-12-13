// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { hashPassword } from '../../src/auth/password.js';
import { clubsRepo } from '../../src/db/repos/clubs.js';
import { participantsRepo } from '../../src/db/repos/participants.js';
import { photosRepo } from '../../src/db/repos/photos.js';
import { PHOTOS_DIR } from '../../src/services/photos.js';
import { aClub, anEvent, aParticipant, aSeason, aUser, TEST_HASH_PARAMS } from '../builders.js';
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
