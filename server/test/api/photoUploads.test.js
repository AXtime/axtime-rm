// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { io as connect } from 'socket.io-client';
import { hashPassword } from '../../src/auth/password.js';
import { tokenToId } from '../../src/auth/sessions.js';
import { clubsRepo } from '../../src/db/repos/clubs.js';
import { participantsRepo } from '../../src/db/repos/participants.js';
import { photosRepo } from '../../src/db/repos/photos.js';
import { workerPinsRepo } from '../../src/db/repos/workerPins.js';
import { UPLOAD_LIMITS } from '../../src/domain/photos/uploads.js';
import { EVENTS, STREAMS } from '../../src/realtime/events.js';
import { aClub, anEvent, aParticipant, aSeason, aUser, TEST_HASH_PARAMS } from '../builders.js';
import { apiClient } from '../helpers/client.js';
import { tinyJpeg } from '../helpers/jpeg.js';
import { startTestServer } from '../helpers/server.js';

// Event photo uploads (phase-13 P13.4): upload sessions, the Photo PIN, who waits for approval,
// limits, the disk guard and the photo streams.

const PASSWORD = 'a long test password';

/** Today's date on this computer, as events store it. */
function today() {
  const d = new Date();
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * @param {import('node:test').TestContext} t
 * @param {Record<string, unknown>} [photoSettings]
 */
async function setup(t, photoSettings = {}) {
  const { url, running } = await startTestServer(t, { env: { AXTIME_RATE_LIMIT: '0' } });
  const { db } = running;
  const club = aClub(db, { shortName: 'home' });
  clubsRepo(db).update(club.id, { settings: { photos: { enabled: true, ...photoSettings } } });
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id }, { date: today() });
  const entry = aParticipant(db, event.id, { carNumber: '42' });
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  for (const [username, role] of /** @type {const} */ ([
    ['boss', 'event_admin'],
    ['queuer', 'car_queuer'],
  ])) {
    aUser(db, { clubId: club.id, username, role, passwordHash });
  }
  /** @param {string} username */
  const loginAs = async (username) => {
    const api = apiClient(url);
    assert.equal((await api.post('/auth/login', { username, password: PASSWORD })).status, 200);
    return api;
  };
  /** A visitor with an upload session from the upload page. */
  const guest = async () => {
    const api = apiClient(url);
    const res = await api.post(`/events/${event.id}/photo-sessions`, {});
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return api;
  };
  /**
   * Send one copy as the browser does.
   * @param {{ cookie: string | null }} api @param {number} id @param {string} copy
   */
  const putCopy = async (api, id, copy) => {
    /** @type {Record<string, string>} */
    const headers = { 'content-type': 'image/jpeg', 'x-axtime-upload': '1' };
    if (api.cookie) headers.cookie = api.cookie;
    const res = await fetch(`${url}/api/v1/photos/${id}/${copy}`, {
      method: 'PUT',
      headers,
      body: new Uint8Array(tinyJpeg()),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  /**
   * Upload a whole event photo; returns the finished photo.
   * @param {Awaited<ReturnType<typeof guest>>} api
   * @param {Record<string, unknown>} [fields]
   */
  const upload = async (api, fields = {}) => {
    const created = await api.post(`/events/${event.id}/photos`, { kind: 'event', ...fields });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.photo.id;
    assert.equal((await putCopy(api, id, 'display')).status, 200);
    const done = await putCopy(api, id, 'thumb');
    assert.equal(done.status, 200, JSON.stringify(done.body));
    return done.body.photo;
  };
  /** @param {string} username @param {string} role */
  const pinFor = async (username, role) => {
    const boss = await loginAs(username);
    const made = await boss.post(`/events/${event.id}/worker-pins`, { roles: [role] });
    assert.equal(made.status, 201);
    return made.body.items[0].pin;
  };
  /** @param {string} role @param {string} pin */
  const pinLogin = async (role, pin) => {
    const api = apiClient(url);
    const res = await api.post(`/events/${event.id}/worker-login`, { role, pin });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return api;
  };
  return {
    url,
    running,
    db,
    club,
    event,
    entry,
    loginAs,
    guest,
    putCopy,
    upload,
    pinFor,
    pinLogin,
  };
}

/** @param {{ cookie: string | null }} api */
const sessionIdOf = (api) => tokenToId(String(api.cookie).split('=')[1]);

test('anyone at the event gets an upload session; their photo waits for approval', async (t) => {
  const { url, db, event, entry, guest, upload } = await setup(t);
  const info = await apiClient(url).get(`/events/${event.id}/photo-upload`);
  assert.equal(info.status, 200);
  assert.equal(info.body.enabled, true);
  assert.equal(info.body.needsPin, false);
  assert.equal(info.body.signedIn, false);
  assert.equal(info.body.needsApproval, true);
  assert.equal(info.body.open, true);
  assert.equal(info.body.limits.perHour, UPLOAD_LIMITS.perHour);

  // Without a session, starting a photo needs one.
  assert.equal(
    (await apiClient(url).post(`/events/${event.id}/photos`, { kind: 'event' })).status,
    401,
  );

  const visitor = await guest();
  assert.equal((await visitor.get(`/events/${event.id}/photo-upload`)).body.signedIn, true);
  // A second ask keeps the session.
  const again = await visitor.post(`/events/${event.id}/photo-sessions`, {});
  assert.equal(again.status, 200);
  assert.equal(again.body.created, false);

  const photo = await upload(visitor, {
    participantIds: [entry, entry],
    caption: '  Turn 3  ',
    credit: 'Sam',
  });
  assert.equal(photo.status, 'waiting');
  assert.equal(photo.caption, 'Turn 3');
  assert.equal(photo.credit, 'Sam');

  const stored = /** @type {import('../../src/db/repos/photos.js').Photo} */ (
    photosRepo(db).getById(photo.id)
  );
  assert.equal(stored.uploadSession, sessionIdOf(visitor));
  assert.ok(stored.uploadAddress);
  assert.deepEqual(photosRepo(db).carsOf([photo.id]).get(photo.id), [entry]);

  // Their own uploads, in every state; the public sees none of it yet.
  const mine = await visitor.get(`/events/${event.id}/photos?mine=1`);
  assert.deepEqual(
    mine.body.items.map((/** @type {any} */ p) => [p.id, p.status, p.cars[0].carNumber]),
    [[photo.id, 'waiting', '42']],
  );
  assert.equal(mine.body.items[0].uploadSession, undefined);
  assert.deepEqual((await apiClient(url).get(`/events/${event.id}/photos`)).body.items, []);
  assert.deepEqual((await apiClient(url).get(`/events/${event.id}/photos?mine=1`)).body.items, []);
  // The uploader sees their waiting photo; others don't.
  const thumb = await fetch(`${url}/api/v1/photos/${photo.id}/thumb.jpg`, {
    headers: { cookie: String(visitor.cookie) },
  });
  assert.equal(thumb.status, 200);
  assert.match(String(thumb.headers.get('cache-control')), /^private/);
  assert.equal((await fetch(`${url}/api/v1/photos/${photo.id}/thumb.jpg`)).status, 404);
  const audit = db
    .prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'photo.event.upload'")
    .get();
  assert.equal(audit?.n, 1);
});

test('a guest can only upload: no other photo, no car photos, no other role screens', async (t) => {
  const { db, event, entry, guest, upload, putCopy } = await setup(t);
  const visitor = await guest();
  const other = await guest();
  const created = await visitor.post(`/events/${event.id}/photos`, { kind: 'event' });
  // Another session can't send this photo's files.
  assert.equal((await putCopy(other, created.body.photo.id, 'display')).status, 403);
  assert.equal(
    (await visitor.post(`/events/${event.id}/photos`, { kind: 'vehicle', participantId: entry }))
      .status,
    403,
  );
  assert.equal((await visitor.get(`/events/${event.id}/worker-pins`)).status, 403);
  assert.equal((await visitor.patch(`/participants/${entry}`, { carNumber: '9' })).status, 403);
  const photo = await upload(visitor);
  // Their waiting photo can be withdrawn by them, not by another guest.
  assert.equal((await other.del(`/photos/${photo.id}`)).status, 403);
  assert.equal((await visitor.del(`/photos/${photo.id}`)).status, 200);
  assert.equal(photosRepo(db).getById(photo.id), null);
});

test('validation of a new event photo', async (t) => {
  const { db, club, event, guest } = await setup(t);
  const visitor = await guest();
  const otherSeason = aSeason(db, club.id);
  const elsewhere = anEvent(db, { clubId: club.id, seasonId: otherSeason.id }, { date: today() });
  const foreign = aParticipant(db, elsewhere.id);
  for (const bad of [
    { kind: 'event', participantIds: [foreign] },
    { kind: 'event', participantIds: ['1'] },
    { kind: 'event', participantIds: Array.from({ length: 21 }, (_, i) => i + 1) },
    { kind: 'event', caption: 'x'.repeat(UPLOAD_LIMITS.caption + 1) },
    { kind: 'event', credit: 5 },
    { kind: 'event', extra: true },
    { kind: 'poster' },
  ]) {
    const res = await visitor.post(`/events/${event.id}/photos`, bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
  }
  assert.equal((await visitor.post(`/events/${event.id}/photo-sessions`, { pin: 1 })).status, 400);
});

test('upload sessions: photos off, other days, blocked devices', async (t) => {
  const { url, db, club, event } = await setup(t);
  const season = aSeason(db, club.id);
  const past = anEvent(db, { clubId: club.id, seasonId: season.id }, { date: '2020-05-01' });
  const closed = await apiClient(url).post(`/events/${past.id}/photo-sessions`, {});
  assert.equal(closed.status, 409);
  assert.equal((await apiClient(url).get(`/events/${past.id}/photo-upload`)).body.open, false);

  db.prepare(
    "INSERT INTO photo_blocks (event_id, upload_address, created_at) VALUES (?, '127.0.0.1', 0)",
  ).run(event.id);
  db.prepare(
    "INSERT INTO photo_blocks (event_id, upload_address, created_at) VALUES (?, '::ffff:127.0.0.1', 0)",
  ).run(event.id);
  assert.equal((await apiClient(url).post(`/events/${event.id}/photo-sessions`, {})).status, 403);
  db.prepare('DELETE FROM photo_blocks').run();

  clubsRepo(db).update(club.id, { settings: { photos: { enabled: false } } });
  assert.equal((await apiClient(url).post(`/events/${event.id}/photo-sessions`, {})).status, 409);
  assert.equal((await apiClient(url).get(`/events/${event.id}/photo-upload`)).body.enabled, false);
  assert.equal((await apiClient(url).post('/events/999/photo-sessions', {})).status, 404);
});

test('with the Photo PIN setting, uploads need the PIN', async (t) => {
  const { url, db, club, event, guest, upload, putCopy, pinFor, pinLogin } = await setup(t);
  const early = await guest();
  const started = await early.post(`/events/${event.id}/photos`, { kind: 'event' });
  assert.equal(started.status, 201);
  clubsRepo(db).update(club.id, { settings: { photos: { enabled: true, uploads: 'pin' } } });

  const info = await apiClient(url).get(`/events/${event.id}/photo-upload`);
  assert.equal(info.body.needsPin, true);
  assert.equal((await apiClient(url).post(`/events/${event.id}/photo-sessions`, {})).status, 409);
  // A session from before the setting changed no longer uploads.
  assert.equal((await early.get(`/events/${event.id}/photo-upload`)).body.signedIn, false);
  assert.equal((await early.post(`/events/${event.id}/photos`, { kind: 'event' })).status, 403);
  // Nor finishes a photo it started before.
  assert.equal((await putCopy(early, started.body.photo.id, 'display')).status, 403);

  const pin = await pinFor('boss', 'photo_uploader');
  // The PIN login page doesn't list the Photo PIN; the upload page asks for it.
  const roles = await apiClient(url).get(`/events/${event.id}/worker-roles`);
  assert.deepEqual(roles.body.items, []);
  const withPin = await pinLogin('photo_uploader', pin);
  assert.equal((await withPin.get(`/events/${event.id}/photo-upload`)).body.signedIn, true);
  const photo = await upload(withPin);
  assert.equal(photo.status, 'waiting');
  // A new Photo PIN ends sessions made with the old one.
  assert.ok(workerPinsRepo(db).getForLogin(event.id, 'photo_uploader'));
  await pinFor('boss', 'photo_uploader');
  assert.equal((await withPin.post(`/events/${event.id}/photos`, { kind: 'event' })).status, 401);
});

test('who waits: the Photographer and admins never; volunteers by setting; approval off', async (t) => {
  const { db, club, event, guest, upload, loginAs, pinFor, pinLogin } = await setup(t);
  const photographer = await pinLogin('photographer', await pinFor('boss', 'photographer'));
  assert.equal((await upload(photographer)).status, 'approved');
  assert.equal((await upload(await loginAs('boss'))).status, 'approved');
  const queuer = await loginAs('queuer');
  assert.equal((await upload(queuer)).status, 'approved');

  clubsRepo(db).update(club.id, {
    settings: { photos: { enabled: true, autoApproveVolunteers: false } },
  });
  assert.equal((await upload(queuer)).status, 'waiting');
  assert.equal((await upload(photographer)).status, 'approved');

  clubsRepo(db).update(club.id, {
    settings: { photos: { enabled: true, requireApproval: false } },
  });
  assert.equal((await upload(await guest())).status, 'approved');
  // A volunteer who already has a sign-in keeps it rather than getting an upload session.
  const kept = await queuer.post(`/events/${event.id}/photo-sessions`, {});
  assert.equal(kept.body.created, false);
});

test('the Photographer sees every photo and the original; the public only approved ones', async (t) => {
  const { url, event, entry, db, guest, upload, putCopy, pinFor, pinLogin, loginAs } =
    await setup(t);
  const visitor = await guest();
  const waiting = await upload(visitor, { participantIds: [entry] });
  const photographer = await pinLogin('photographer', await pinFor('boss', 'photographer'));
  const approved = await upload(photographer, { participantIds: [entry] });
  assert.equal((await putCopy(photographer, approved.id, 'original')).status, 200);

  const review = await photographer.get(`/events/${event.id}/photos`);
  assert.deepEqual(
    review.body.items.map((/** @type {any} */ p) => p.id),
    [approved.id, waiting.id],
  );
  const onlyWaiting = await photographer.get(`/events/${event.id}/photos?status=waiting`);
  assert.deepEqual(
    onlyWaiting.body.items.map((/** @type {any} */ p) => p.id),
    [waiting.id],
  );
  assert.equal((await photographer.get(`/events/${event.id}/photos?status=nope`)).status, 400);
  assert.equal(
    (
      await fetch(`${url}/api/v1/photos/${waiting.id}/thumb.jpg`, {
        headers: { cookie: String(photographer.cookie) },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await fetch(`${url}/api/v1/photos/${approved.id}/original.jpg`, {
        headers: { cookie: String(photographer.cookie) },
      })
    ).status,
    200,
  );

  const gallery = await apiClient(url).get(`/events/${event.id}/photos`);
  assert.deepEqual(
    gallery.body.items.map((/** @type {any} */ p) => [p.id, p.cars.length]),
    [[approved.id, 1]],
  );
  const shown = await fetch(`${url}/api/v1/photos/${approved.id}/display.jpg`);
  assert.equal(shown.status, 200);
  assert.match(String(shown.headers.get('cache-control')), /^public/);
  assert.equal((await fetch(`${url}/api/v1/photos/${approved.id}/original.jpg`)).status, 404);

  // "No photo tags": the car drops out of public tags, not the approvers' list.
  participantsRepo(db).update(entry, { photoOptOut: true });
  const tagless = await apiClient(url).get(`/events/${event.id}/photos`);
  assert.deepEqual(tagless.body.items[0].cars, []);
  const stillTagged = await photographer.get(`/events/${event.id}/photos?status=approved`);
  assert.equal(stillTagged.body.items[0].cars.length, 1);

  // The Photographer may remove any event photo.
  assert.equal((await photographer.del(`/photos/${waiting.id}`)).status, 200);
  // Car photos' originals stay with the event's admins.
  const stored = /** @type {import('../../src/db/repos/photos.js').Photo} */ (
    photosRepo(db).getById(approved.id)
  );
  const car = photosRepo(db).create({
    clubId: stored.clubId,
    eventId: event.id,
    kind: 'vehicle',
    participantId: entry,
  });
  photosRepo(db).update(car.id, { status: 'approved', originalFile: stored.originalFile });
  /** @param {{ cookie: string | null }} who */
  const carOriginal = async (who) =>
    (
      await fetch(`${url}/api/v1/photos/${car.id}/original.jpg`, {
        headers: { cookie: String(who.cookie) },
      })
    ).status;
  assert.equal(await carOriginal(photographer), 404);
  assert.equal(await carOriginal(await loginAs('boss')), 200);
});

test('limits: 50 photos an hour per session and per device; the waiting cap', async (t) => {
  const { db, club, event, guest, putCopy } = await setup(t);
  const photos = photosRepo(db);
  const visitor = await guest();
  const session = sessionIdOf(visitor);
  for (let i = 0; i < UPLOAD_LIMITS.perHour; i += 1) {
    photos.create({ clubId: club.id, eventId: event.id, kind: 'event', uploadSession: session });
  }
  const over = await visitor.post(`/events/${event.id}/photos`, { kind: 'event' });
  assert.equal(over.status, 429);
  db.prepare('DELETE FROM photos').run();

  // Per device: a new session from the same address doesn't reset it.
  for (let i = 0; i < UPLOAD_LIMITS.perHour; i += 1) {
    photos.create({
      clubId: club.id,
      eventId: event.id,
      kind: 'event',
      uploadAddress: '127.0.0.1',
    });
    photos.create({
      clubId: club.id,
      eventId: event.id,
      kind: 'event',
      uploadAddress: '::ffff:127.0.0.1',
    });
  }
  assert.equal((await visitor.post(`/events/${event.id}/photos`, { kind: 'event' })).status, 429);
  // An hour later they count no more.
  db.prepare('UPDATE photos SET created_at = created_at - 3600001').run();
  assert.equal((await visitor.post(`/events/${event.id}/photos`, { kind: 'event' })).status, 201);
  db.prepare('DELETE FROM photos').run();

  // A photo started just under the cap can't send copies past it.
  const started = await visitor.post(`/events/${event.id}/photos`, { kind: 'event' });
  assert.equal(started.status, 201);
  const big = photos.create({ clubId: club.id, eventId: event.id, kind: 'event' });
  photos.update(big.id, {
    status: 'waiting',
    originalBytes: UPLOAD_LIMITS.waitingBytesPerEvent - 10,
  });
  assert.equal((await putCopy(visitor, started.body.photo.id, 'display')).status, 409);
  photos.update(big.id, { originalBytes: UPLOAD_LIMITS.waitingBytesPerEvent });
  assert.equal((await visitor.post(`/events/${event.id}/photos`, { kind: 'event' })).status, 409);
});

test('the disk guard refuses event photos but not car photos', async (t) => {
  const { running, event, entry, guest, loginAs, putCopy } = await setup(t);
  const visitor = await guest();
  const started = await visitor.post(`/events/${event.id}/photos`, { kind: 'event' });
  running.photoFiles.roomForEventPhotos = () => false;
  const refused = await visitor.post(`/events/${event.id}/photos`, { kind: 'event' });
  assert.equal(refused.status, 507);
  // A photo started before the disk ran low can't send its copies either.
  assert.equal((await putCopy(visitor, started.body.photo.id, 'display')).status, 507);
  const boss = await loginAs('boss');
  const car = await boss.post(`/events/${event.id}/photos`, {
    kind: 'vehicle',
    participantId: entry,
  });
  assert.equal(car.status, 201);
  assert.equal((await putCopy(boss, car.body.photo.id, 'display')).status, 200);
});

test('photo streams: approved photos to everyone, every photo to approvers', async (t) => {
  const { url, event, entry, guest, upload, loginAs } = await setup(t);
  /** @param {string | null} cookie */
  const socketFor = (cookie) => {
    const socket = connect(url, {
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: cookie ? { cookie } : {},
    });
    t.after(() => socket.close());
    return socket;
  };
  /**
   * @param {import('socket.io-client').Socket} socket
   * @param {string} stream
   */
  const join = (socket, stream) =>
    new Promise((resolve) =>
      socket.emit(EVENTS.STREAM_JOIN, { eventId: event.id, stream }, resolve),
    );

  /**
   * Resolves with the first `count` messages of one kind.
   * @param {import('socket.io-client').Socket} socket
   * @param {string} name
   * @param {number} count
   * @returns {Promise<any[]>}
   */
  const collect = (socket, name, count) =>
    new Promise((resolve) => {
      /** @type {any[]} */
      const got = [];
      socket.on(name, (m) => {
        got.push(m);
        if (got.length === count) resolve(got);
      });
    });

  const viewer = socketFor(null);
  const viewerInit = new Promise((resolve) => viewer.once(EVENTS.PHOTOS_INIT, resolve));
  assert.equal(/** @type {any} */ (await join(viewer, STREAMS.PHOTOS)).ok, true);
  assert.deepEqual(/** @type {any} */ (await viewerInit).items, []);
  // The approvers' stream isn't for the public, or for a guest.
  assert.equal(/** @type {any} */ (await join(viewer, STREAMS.PHOTO_REVIEW)).ok, false);
  const visitor = await guest();
  const guestSocket = socketFor(visitor.cookie);
  assert.equal(/** @type {any} */ (await join(guestSocket, STREAMS.PHOTO_REVIEW)).ok, false);

  const boss = await loginAs('boss');
  const approver = socketFor(boss.cookie);
  assert.equal(/** @type {any} */ (await join(approver, STREAMS.PHOTO_REVIEW)).ok, true);
  const reviewDone = collect(approver, EVENTS.PHOTO_REVIEW_UPSERT, 2);
  const publicDone = collect(viewer, EVENTS.PHOTOS_UPSERT, 1);

  const waiting = await upload(visitor);
  const approved = await upload(boss);
  // In order, so a public message for the waiting photo would have come first.
  const reviewMessages = await reviewDone;
  const publicMessages = await publicDone;
  assert.deepEqual(
    reviewMessages.map((m) => [m.photo.id, m.photo.status]),
    [
      [waiting.id, 'waiting'],
      [approved.id, 'approved'],
    ],
  );
  assert.deepEqual(
    publicMessages.map((m) => m.photo.id),
    [approved.id],
  );
  assert.equal(publicMessages[0].photo.uploadSession, undefined);

  // Hidden: it leaves the gallery; approvers see the new state (P13.5).
  const removed = collect(viewer, EVENTS.PHOTOS_REMOVE, 1);
  const reviewHidden = collect(approver, EVENTS.PHOTO_REVIEW_UPSERT, 1);
  assert.equal((await boss.patch(`/photos/${approved.id}`, { status: 'hidden' })).status, 200);
  assert.deepEqual(
    (await removed).map((m) => m.id),
    [approved.id],
  );
  assert.equal((await reviewHidden).at(-1).photo.status, 'hidden');

  // An entry's new number or "No photo tags" reaches the photos it is tagged in.
  const tagged = await upload(boss, { participantIds: [entry] });
  const publicTags = collect(viewer, EVENTS.PHOTOS_UPSERT, 1);
  const reviewTags = collect(approver, EVENTS.PHOTO_REVIEW_UPSERT, 1);
  assert.equal((await boss.patch(`/participants/${entry}`, { photoOptOut: true })).status, 200);
  const shown = (await publicTags).at(-1).photo;
  assert.equal(shown.id, tagged.id);
  assert.deepEqual(shown.cars, []);
  const reviewed = (await reviewTags).at(-1).photo;
  assert.equal(reviewed.id, tagged.id);
  assert.equal(reviewed.cars[0].participantId, entry);
});

test('a sign-in for something else is never replaced by an upload session', async (t) => {
  const { url, db, club, event } = await setup(t);
  const season = aSeason(db, club.id);
  const dayTwo = anEvent(db, { clubId: club.id, seasonId: season.id }, { date: today() });
  const boss = apiClient(url);
  await boss.post('/auth/login', { username: 'boss', password: PASSWORD });
  const made = await boss.post(`/events/${dayTwo.id}/worker-pins`, { roles: ['time_keeper'] });
  const keeper = apiClient(url);
  await keeper.post(`/events/${dayTwo.id}/worker-login`, {
    role: 'time_keeper',
    pin: made.body.items[0].pin,
  });
  const cookie = keeper.cookie;
  const info = await keeper.get(`/events/${event.id}/photo-upload`);
  assert.equal(info.body.otherSignIn, true);
  assert.equal(info.body.signedIn, false);
  const refused = await keeper.post(`/events/${event.id}/photo-sessions`, {});
  assert.equal(refused.status, 409);
  assert.equal(keeper.cookie, cookie);
  assert.equal((await keeper.get('/auth/me')).body.role, 'time_keeper');
});

test('upload sessions count against the anonymous rate limit, by address', async (t) => {
  const { url, running } = await startTestServer(t, { env: { AXTIME_RATE_LIMIT: '5' } });
  const { db } = running;
  const club = aClub(db, { shortName: 'home' });
  clubsRepo(db).update(club.id, { settings: { photos: { enabled: true } } });
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id }, { date: today() });
  const visitor = apiClient(url);
  assert.equal((await visitor.post(`/events/${event.id}/photo-sessions`, {})).status, 201);
  let limited = false;
  for (let i = 0; i < 10 && !limited; i += 1) {
    limited = (await visitor.get(`/events/${event.id}/photo-upload`)).status === 429;
  }
  assert.equal(limited, true);
});

// ---- P13.5: approval -------------------------------------------------------------------------

test('approvers approve, hide and reject; edits are audited and checked', async (t) => {
  const { url, db, club, event, entry, guest, upload, loginAs } = await setup(t);
  const visitor = await guest();
  const photo = await upload(visitor, { participantIds: [entry] });
  const boss = await loginAs('boss');
  const route = `/photos/${photo.id}`;

  assert.equal((await apiClient(url).patch(route, { status: 'approved' })).status, 401);
  assert.equal((await visitor.patch(route, { status: 'approved' })).status, 403);
  assert.equal((await (await loginAs('queuer')).patch(route, { status: 'approved' })).status, 403);
  const otherSeason = aSeason(db, club.id);
  const elsewhere = anEvent(db, { clubId: club.id, seasonId: otherSeason.id }, { date: today() });
  for (const bad of [
    {},
    { status: 'waiting' },
    { caption: 'x'.repeat(UPLOAD_LIMITS.caption + 1) },
    { participantIds: [aParticipant(db, elsewhere.id)] },
    { extra: 1 },
  ]) {
    assert.equal((await boss.patch(route, bad)).status, 400, JSON.stringify(bad));
  }

  const approved = await boss.patch(route, { status: 'approved', caption: 'Turn 3', credit: 'S' });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.photo.status, 'approved');
  assert.equal(approved.body.photo.caption, 'Turn 3');
  let gallery = await apiClient(url).get(`/events/${event.id}/photos`);
  assert.deepEqual(
    gallery.body.items.map((/** @type {any} */ p) => p.id),
    [photo.id],
  );
  assert.equal(gallery.body.more, false);

  // Tags edited: removed here.
  assert.deepEqual((await boss.patch(route, { participantIds: [] })).body.photo.cars, []);
  assert.equal((await boss.patch(route, { status: 'hidden' })).body.photo.status, 'hidden');
  gallery = await apiClient(url).get(`/events/${event.id}/photos`);
  assert.deepEqual(gallery.body.items, []);
  assert.equal((await fetch(`${url}/api/v1/photos/${photo.id}/thumb.jpg`)).status, 404);
  assert.equal((await boss.patch(route, { status: 'approved' })).status, 200);
  assert.equal((await boss.patch(route, { status: 'rejected' })).status, 200);
  // Rejected is final.
  assert.equal((await boss.patch(route, { status: 'approved' })).status, 409);
  const audits = db
    .prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'photo.event.update'")
    .get();
  assert.equal(audits?.n, 5);
  // A car photo isn't edited here.
  const car = await boss.post(`/events/${event.id}/photos`, {
    kind: 'vehicle',
    participantId: entry,
  });
  assert.equal((await boss.patch(`/photos/${car.body.photo.id}`, { caption: 'x' })).status, 404);
});

test('approve several at once: only waiting photos of the event', async (t) => {
  const { url, event, guest, upload, loginAs } = await setup(t);
  const visitor = await guest();
  const first = await upload(visitor);
  const second = await upload(visitor);
  const boss = await loginAs('boss');
  const mine = await upload(boss);
  const route = `/events/${event.id}/photos/approve`;
  assert.equal((await apiClient(url).post(route, { photoIds: [first.id] })).status, 401);
  assert.equal((await visitor.post(route, { photoIds: [first.id] })).status, 403);
  assert.equal((await boss.post(route, { photoIds: [] })).status, 400);
  assert.equal((await boss.post(route, { photoIds: ['1'] })).status, 400);
  const res = await boss.post(route, { photoIds: [first.id, second.id, mine.id, 9999] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.approved, [first.id, second.id]);
  const gallery = await apiClient(url).get(`/events/${event.id}/photos`);
  assert.equal(gallery.body.items.length, 3);
});

test('block this uploader: waiting photos rejected, the session ended, the device refused', async (t) => {
  const { url, event, guest, upload, loginAs, db } = await setup(t);
  const visitor = await guest();
  const first = await upload(visitor);
  const second = await upload(visitor);
  const other = await upload(await guest());
  const boss = await loginAs('boss');
  const team = await upload(boss);
  const route = `/events/${event.id}/photo-blocks`;
  assert.equal((await visitor.post(route, { photoId: first.id })).status, 403);
  assert.equal((await (await loginAs('queuer')).post(route, { photoId: first.id })).status, 403);
  assert.equal((await boss.post(route, {})).status, 400);
  assert.equal((await boss.post(route, { photoId: 9999 })).status, 400);
  assert.equal((await boss.post(route, { photoId: team.id })).status, 409);

  const blocked = await boss.post(route, { photoId: first.id });
  assert.equal(blocked.status, 201);
  assert.deepEqual(blocked.body.rejected.sort(), [first.id, second.id].sort());
  assert.equal(photosRepo(db).getById(first.id)?.status, 'rejected');
  // The session is gone, and this device gets no new one.
  assert.equal((await visitor.post(`/events/${event.id}/photos`, { kind: 'event' })).status, 401);
  assert.equal((await apiClient(url).post(`/events/${event.id}/photo-sessions`, {})).status, 403);
  // Another visitor's waiting photo from the same address stays; a volunteer there still sends.
  assert.equal(photosRepo(db).getById(other.id)?.status, 'waiting');
  assert.equal((await upload(await loginAs('queuer'))).status, 'approved');
});

test('block refuses a volunteer’s photo even after their PIN sign-in ended', async (t) => {
  const { db, event, upload, pinFor, pinLogin, loginAs } = await setup(t);
  const photographer = await pinLogin('registrar', await pinFor('boss', 'registrar'));
  const photo = await upload(photographer);
  db.prepare('DELETE FROM sessions WHERE user_id IS NULL').run();
  const boss = await loginAs('boss');
  const res = await boss.post(`/events/${event.id}/photo-blocks`, { photoId: photo.id });
  assert.equal(res.status, 409);
});

test('the public gallery comes a page at a time, and by car', async (t) => {
  const { url, db, club, event, entry } = await setup(t);
  const photos = photosRepo(db);
  /** @type {number[]} */
  const ids = [];
  for (let i = 0; i < 61; i += 1) {
    const p = photos.create({
      clubId: club.id,
      eventId: event.id,
      kind: 'event',
      status: 'approved',
    });
    ids.push(p.id);
  }
  photos.setCars(ids[0], [entry]);
  const api = apiClient(url);
  const first = await api.get(`/events/${event.id}/photos`);
  assert.equal(first.body.items.length, 60);
  assert.equal(first.body.more, true);
  assert.equal(first.body.items[0].id, ids[60]);
  const last = first.body.items.at(-1).id;
  const second = await api.get(`/events/${event.id}/photos?before=${last}`);
  assert.deepEqual(
    second.body.items.map((/** @type {any} */ p) => p.id),
    [ids[0]],
  );
  assert.equal(second.body.more, false);
  const byCar = await api.get(`/events/${event.id}/photos?car=${entry}`);
  assert.deepEqual(
    byCar.body.items.map((/** @type {any} */ p) => p.id),
    [ids[0]],
  );
  assert.equal((await api.get(`/events/${event.id}/photos?before=x`)).status, 400);
  participantsRepo(db).update(entry, { photoOptOut: true });
  assert.deepEqual((await api.get(`/events/${event.id}/photos?car=${entry}`)).body.items, []);
});

test('the photo download: a zip of approved photos, car photos for event staff (P13.6)', async (t) => {
  const { url, event, entry, db, guest, upload, putCopy, pinFor, pinLogin, loginAs } =
    await setup(t);
  const boss = await loginAs('boss');
  const visitor = await guest();
  await upload(visitor); // waiting: not in the zip
  const mine = await upload(boss, { credit: 'Zoë Q.' });
  assert.equal(mine.status, 'approved');
  assert.equal((await putCopy(boss, mine.id, 'original')).status, 200);
  const car = await boss.post(`/events/${event.id}/photos`, {
    kind: 'vehicle',
    participantId: entry,
  });
  assert.equal(car.status, 201, JSON.stringify(car.body));
  assert.equal((await putCopy(boss, car.body.photo.id, 'display')).status, 200);
  assert.equal((await putCopy(boss, car.body.photo.id, 'thumb')).status, 200);

  /** @param {{ cookie: string | null }} api @param {string} [query] */
  const download = async (api, query = '') => {
    const res = await fetch(`${url}/api/v1/events/${event.id}/photos.zip${query}`, {
      headers: api.cookie ? { cookie: api.cookie } : {},
    });
    const bytes = new Uint8Array(await res.arrayBuffer());
    return { res, files: res.status === 200 ? unzipSync(bytes) : null };
  };
  const all = await download(boss);
  assert.equal(all.res.status, 200);
  assert.equal(all.res.headers.get('content-type'), 'application/zip');
  assert.match(
    String(all.res.headers.get('content-disposition')),
    /attachment; filename="?\d{4}-\d\d-\d\d-.+-photos\.zip/,
  );
  const original = photosRepo(db).getById(mine.id);
  assert.deepEqual(Object.keys(all.files ?? {}).sort(), [
    `car-photos/42-${participantsRepo(db).getById(entry)?.className}-${car.body.photo.id}.jpg`,
    `event-photos/photo-${mine.id}-Zoe-Q.jpg`,
  ]);
  assert.deepEqual(
    Buffer.from(all.files?.[`event-photos/photo-${mine.id}-Zoe-Q.jpg`] ?? []),
    Buffer.from(tinyJpeg()),
  );
  assert.ok(original?.originalFile);

  // An approver without events.manage gets the event photos only; others nothing.
  const photographer = await pinLogin('photographer', await pinFor('boss', 'photographer'));
  const theirs = await download(photographer, '?copy=display');
  assert.deepEqual(Object.keys(theirs.files ?? {}), [`event-photos/photo-${mine.id}-Zoe-Q.jpg`]);
  assert.equal((await download(visitor)).res.status, 403);
  assert.equal((await download({ cookie: null })).res.status, 401);
  assert.equal((await download(await loginAs('queuer'))).res.status, 403);
  assert.equal((await download(boss, '?copy=huge')).res.status, 400);
});
