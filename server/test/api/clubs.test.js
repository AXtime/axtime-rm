// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hashPassword } from '../../src/auth/password.js';
import { clubsRepo } from '../../src/db/repos/clubs.js';
import { eventStatsRepo } from '../../src/db/repos/eventStats.js';
import { syncRepo } from '../../src/db/repos/sync.js';
import { DEFAULT_CAR_COLORS } from '../../src/domain/clubs/carColors.js';
import { aClub, anEvent, aSeason, aUser, TEST_HASH_PARAMS } from '../builders.js';
import { apiClient } from '../helpers/client.js';
import { startTestServer } from '../helpers/server.js';

const PASSWORD = 'a long test password';

/** @param {import('node:test').TestContext} t */
async function setup(t) {
  const { url, running } = await startTestServer(t);
  const { db } = running;
  const club = aClub(db, { name: 'Home Solo', shortName: 'home' });
  const other = aClub(db, { name: 'Away Solo', shortName: 'away' });
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  aUser(db, { clubId: null, username: 'boss', role: 'owner', passwordHash });
  aUser(db, { clubId: club.id, username: 'admin', role: 'club_admin', passwordHash });
  aUser(db, { clubId: club.id, username: 'timing', role: 'time_keeper', passwordHash });
  /** @param {string} username */
  const loginAs = async (username) => {
    const api = apiClient(url);
    assert.equal((await api.post('/auth/login', { username, password: PASSWORD })).status, 200);
    return api;
  };
  return { url, db, club, other, loginAs };
}

test('GET /clubs is public and returns only id, name, short name, photos on, queue check and car colors, sorted by name', async (t) => {
  const { url, db, club, other } = await setup(t);
  clubsRepo(db).update(club.id, { settings: { photos: { enabled: true } } });
  const res = await apiClient(url).get('/clubs');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    items: [
      {
        id: other.id,
        name: 'Away Solo',
        shortName: 'away',
        photosEnabled: false,
        photosOnScreens: false,
        queueCheck: 'off',
        carColors: DEFAULT_CAR_COLORS,
      },
      {
        id: club.id,
        name: 'Home Solo',
        shortName: 'home',
        photosEnabled: true,
        photosOnScreens: true,
        queueCheck: 'off',
        carColors: DEFAULT_CAR_COLORS,
      },
    ],
  });
  // The club can keep car photos off the event-day screens (Chris, 2026-12-16).
  clubsRepo(db).update(club.id, { settings: { photos: { enabled: true, showOnScreens: false } } });
  const off = await apiClient(url).get('/clubs');
  const home = off.body.items.find((/** @type {{ id: number }} */ c) => c.id === club.id);
  assert.equal(home.photosEnabled, true);
  assert.equal(home.photosOnScreens, false);
});

test('only the owner creates clubs', async (t) => {
  const { url, db, loginAs } = await setup(t);
  const body = { name: 'New Club', shortName: 'New-Club' };
  assert.equal((await apiClient(url).post('/clubs', body)).status, 401);
  assert.equal((await (await loginAs('admin')).post('/clubs', body)).status, 403);

  const owner = await loginAs('boss');
  const created = await owner.post('/clubs', body);
  assert.equal(created.status, 201);
  assert.equal(created.body.club.shortName, 'new-club', 'short names are lowercased');
  assert.equal(created.body.club.defaultConePenaltyMs, 2000);
  assert.equal(created.body.club.uniqueNumberPerClass, false);
  const audit = db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'club.create'");
  assert.equal(audit.get()?.n, 1);

  const dup = await owner.post('/clubs', { name: 'Again', shortName: 'home' });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.fields.shortName, 'Another club already uses this short name');

  const bad = await owner.post('/clubs', {
    name: '',
    shortName: 'has space',
    defaultConePenaltyMs: 1.5,
  });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(bad.body.error.fields).sort(), [
    'defaultConePenaltyMs',
    'name',
    'shortName',
  ]);
});

test('club admins read and change their own club settings only', async (t) => {
  const { db, club, other, loginAs } = await setup(t);
  const admin = await loginAs('admin');

  const read = await admin.get(`/clubs/${club.id}`);
  assert.equal(read.status, 200);
  assert.equal(read.body.club.name, 'Home Solo');

  const changed = await admin.patch(`/clubs/${club.id}`, {
    name: 'Home Solo Club',
    shortName: 'home-solo',
    defaultConePenaltyMs: 1000,
    uniqueNumberPerClass: true,
  });
  assert.equal(changed.status, 200);
  assert.deepEqual(
    {
      name: changed.body.club.name,
      shortName: changed.body.club.shortName,
      defaultConePenaltyMs: changed.body.club.defaultConePenaltyMs,
      uniqueNumberPerClass: changed.body.club.uniqueNumberPerClass,
    },
    {
      name: 'Home Solo Club',
      shortName: 'home-solo',
      defaultConePenaltyMs: 1000,
      uniqueNumberPerClass: true,
    },
  );
  const partial = await admin.patch(`/clubs/${club.id}`, { uniqueNumberPerClass: false });
  assert.equal(partial.body.club.name, 'Home Solo Club', 'other fields are kept');
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'club.update'").get()?.n,
    2,
  );

  // Keeping its own short name is fine; taking another club's isn't.
  assert.equal((await admin.patch(`/clubs/${club.id}`, { shortName: 'home-solo' })).status, 200);
  assert.equal((await admin.patch(`/clubs/${club.id}`, { shortName: 'away' })).status, 409);
  assert.equal((await admin.patch(`/clubs/${club.id}`, {})).status, 400);
  assert.equal(
    (await admin.patch(`/clubs/${club.id}`, { defaultConePenaltyMs: 20_000 })).status,
    400,
  );

  assert.equal((await admin.get(`/clubs/${other.id}`)).status, 403);
  assert.equal((await admin.patch(`/clubs/${other.id}`, { name: 'Mine now' })).status, 403);
});

test('club settings need club.manage; the owner can reach any club', async (t) => {
  const { url, club, other, loginAs } = await setup(t);
  const keeper = await loginAs('timing');
  assert.equal((await keeper.get(`/clubs/${club.id}`)).status, 403);
  assert.equal((await keeper.patch(`/clubs/${club.id}`, { name: 'Nope' })).status, 403);
  assert.equal((await apiClient(url).patch(`/clubs/${club.id}`, { name: 'Nope' })).status, 401);

  const owner = await loginAs('boss');
  assert.equal((await owner.patch(`/clubs/${other.id}`, { name: 'Away Club' })).status, 200);
  assert.equal((await owner.get('/clubs/999')).status, 404);
  assert.equal((await owner.patch('/clubs/999', { name: 'Ghost' })).status, 404);
});

test('photo settings (phase-13): defaults, partial changes, validation and permission', async (t) => {
  const { club, loginAs } = await setup(t);
  const admin = await loginAs('admin');

  const before = await admin.get(`/clubs/${club.id}`);
  assert.equal(before.status, 200);
  assert.deepEqual(before.body.club.photos, {
    enabled: false,
    showOnScreens: true,
    uploads: 'anyone',
    requireApproval: true,
    autoApproveVolunteers: true,
    liveEvent: true,
    liveVehicle: false,
    sendToLive: 'idle',
    keepOriginals: 'until-live',
  });

  const on = await admin.patch(`/clubs/${club.id}`, { photos: { enabled: true, uploads: 'pin' } });
  assert.equal(on.status, 200);
  assert.equal(on.body.club.photos.enabled, true);
  assert.equal(on.body.club.photos.uploads, 'pin');

  const more = await admin.patch(`/clubs/${club.id}`, { photos: { requireApproval: false } });
  assert.equal(more.status, 200);
  assert.equal(more.body.club.photos.uploads, 'pin', 'an earlier change is kept');
  assert.equal(more.body.club.photos.requireApproval, false);
  assert.equal(more.body.club.workerStations.length > 0, true, 'other settings are untouched');

  for (const photos of [{ uploads: 'everyone' }, { enabled: 'yes' }, { colour: 'red' }]) {
    const bad = await admin.patch(`/clubs/${club.id}`, { photos });
    assert.equal(bad.status, 400, JSON.stringify(photos));
  }

  const timing = await loginAs('timing');
  const denied = await timing.patch(`/clubs/${club.id}`, { photos: { enabled: false } });
  assert.equal(denied.status, 403);
});

test('car colors: standard list, own list tidied, back to standard, validation and permission', async (t) => {
  const { url, club, other, loginAs } = await setup(t);
  const admin = await loginAs('admin');

  const before = await admin.get(`/clubs/${club.id}`);
  assert.deepEqual(before.body.club.carColors, DEFAULT_CAR_COLORS);

  const own = await admin.patch(`/clubs/${club.id}`, {
    carColors: [
      { name: ' Teal ', hex: '#008080' },
      { name: 'Hot  pink', hex: '#FF69B4' },
      { name: 'teal', hex: '#000000' },
      { name: '', hex: '#ffffff' },
    ],
  });
  assert.equal(own.status, 200);
  const want = [
    { name: 'Teal', hex: '#008080' },
    { name: 'Hot pink', hex: '#ff69b4' },
  ];
  assert.deepEqual(own.body.club.carColors, want);
  assert.equal(own.body.club.workerStations.length > 0, true, 'other settings are untouched');

  const list = await apiClient(url).get('/clubs');
  assert.deepEqual(list.body.items.find((c) => c.id === club.id).carColors, want);
  assert.deepEqual(
    list.body.items.find((c) => c.id === other.id).carColors,
    DEFAULT_CAR_COLORS,
    'another club keeps its own list',
  );

  const reset = await admin.patch(`/clubs/${club.id}`, { carColors: [] });
  assert.deepEqual(reset.body.club.carColors, DEFAULT_CAR_COLORS);

  for (const carColors of [
    [{ name: 'Red', hex: 'red' }],
    [{ name: 'Red' }],
    [{ name: 'x'.repeat(31), hex: '#ff0000' }],
    [{ name: 'Red', hex: '#ff0000', extra: 1 }],
    Array.from({ length: 41 }, (_, i) => ({ name: `C${i}`, hex: '#ff0000' })),
    'Red',
  ]) {
    const bad = await admin.patch(`/clubs/${club.id}`, { carColors });
    assert.equal(bad.status, 400, JSON.stringify(carColors).slice(0, 80));
  }

  const timing = await loginAs('timing');
  const denied = await timing.patch(`/clubs/${club.id}`, { carColors: want });
  assert.equal(denied.status, 403);
  const elsewhere = await admin.patch(`/clubs/${other.id}`, { carColors: want });
  assert.equal(elsewhere.status, 403);
});

test('share event stats on live (phase-18 P18.7): off by default, validation, permission, re-notes published events', async (t) => {
  const { db, club, loginAs } = await setup(t);
  const admin = await loginAs('admin');
  const timing = await loginAs('timing');
  assert.equal((await admin.get(`/clubs/${club.id}`)).body.club.shareStatsOnLive, false);
  assert.equal((await admin.patch(`/clubs/${club.id}`, { shareStatsOnLive: 'yes' })).status, 400);
  assert.equal((await timing.patch(`/clubs/${club.id}`, { shareStatsOnLive: true })).status, 403);

  // A published event with stats gets its `stats` change noted again when the setting flips.
  const season = aSeason(db, club.id, { year: 2026 });
  const event = anEvent(db, { clubId: club.id, seasonId: season.id });
  eventStatsRepo(db).save(event.id, /** @type {any} */ ({ ttod: { participantId: null, ms: 0 } }));
  const sync = syncRepo(db);
  sync.publish({ eventId: event.id, clubId: club.id, liveId: 'live-x' });
  const statsRows = () => sync.pending().filter((r) => r.kind === 'stats');
  sync.removeSent(statsRows().map((r) => r.id));

  const on = await admin.patch(`/clubs/${club.id}`, { shareStatsOnLive: true });
  assert.equal(on.status, 200);
  assert.equal(on.body.club.shareStatsOnLive, true);
  assert.equal(statsRows().length, 1);
  sync.removeSent(statsRows().map((r) => r.id));
  // Saving the same value notes nothing.
  assert.equal((await admin.patch(`/clubs/${club.id}`, { shareStatsOnLive: true })).status, 200);
  assert.equal(statsRows().length, 0);
  assert.equal((await admin.patch(`/clubs/${club.id}`, { shareStatsOnLive: false })).status, 200);
  assert.equal(statsRows().length, 1);
  assert.equal(clubsRepo(db).getById(club.id)?.settings.shareStatsOnLive, false);
});
