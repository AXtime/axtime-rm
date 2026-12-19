// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hashPassword } from '../../src/auth/password.js';
import { participantsRepo } from '../../src/db/repos/participants.js';
import { statsRepo } from '../../src/db/repos/stats.js';
import { workerCheckinsRepo } from '../../src/db/repos/workerCheckins.js';
import {
  aClub,
  aMember,
  anEvent,
  aParticipant,
  aSeason,
  aUser,
  TEST_HASH_PARAMS,
} from '../builders.js';
import { apiClient } from '../helpers/client.js';
import { startTestServer } from '../helpers/server.js';

const PASSWORD = 'a long test password';

/** @param {import('node:test').TestContext} t */
async function setup(t) {
  const { url, running } = await startTestServer(t);
  const { db } = running;
  const club = aClub(db, { name: 'Home Solo', shortName: 'home' });
  const other = aClub(db, { name: 'Away Solo', shortName: 'away' });
  const season = aSeason(db, club.id, { year: 2026 });
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  for (const [username, role, clubId] of [
    ['admin', 'club_admin', club.id],
    ['ea', 'event_admin', club.id],
    ['reg', 'registrar', club.id],
    ['tk', 'time_keeper', club.id],
    ['away', 'club_admin', other.id],
  ]) {
    aUser(db, {
      clubId: /** @type {number} */ (clubId),
      username: String(username),
      role: String(role),
      passwordHash,
    });
  }
  /** @param {string} username */
  const loginAs = async (username) => {
    const api = apiClient(url);
    assert.equal((await api.post('/auth/login', { username, password: PASSWORD })).status, 200);
    return api;
  };
  return { url, db, club, season, loginAs };
}

test('event stats: permissions and validation', async (t) => {
  const { url, db, club, season, loginAs } = await setup(t);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id });
  const path = `/events/${event.id}/stats`;

  assert.equal((await apiClient(url).get(path)).status, 401);
  assert.equal((await (await loginAs('reg')).get(path)).status, 403);
  assert.equal((await (await loginAs('tk')).get(path)).status, 403);
  assert.equal((await (await loginAs('away')).get(path)).status, 403);
  const admin = await loginAs('admin');
  assert.equal((await admin.get(`${path}?extra=1`)).status, 400);
  assert.equal((await admin.get('/events/99999/stats')).status, 404);
  assert.equal((await admin.get('/events/abc/stats')).status, 404);
  assert.equal((await (await loginAs('ea')).get(path)).status, 200);
});

test('event stats: counts from registration, runs and workers', async (t) => {
  const { db, club, season, loginAs } = await setup(t);
  const regular = aMember(db, club.id, { firstName: 'Reg', lastName: 'Ular', isMember: true });
  const earlier = anEvent(db, { clubId: club.id, seasonId: season.id }, { date: '2026-04-04' });
  aParticipant(db, earlier.id, { memberId: regular.id, firstName: 'Reg', lastName: 'Ular' });
  aParticipant(db, earlier.id, { firstName: 'Walk', lastName: 'Up' });

  const event = anEvent(db, { clubId: club.id, seasonId: season.id }, { date: '2026-05-02' });
  const a = aParticipant(db, event.id, {
    memberId: regular.id,
    firstName: 'Reg',
    lastName: 'Ular',
    carNumber: '11',
    checkedIn: true,
    paid: true,
  });
  aParticipant(db, event.id, {
    firstName: 'walk',
    lastName: 'up',
    carNumber: '12',
    checkedIn: true,
  });
  aParticipant(db, event.id, { firstName: 'New', lastName: 'Driver', carNumber: '13' });
  aParticipant(db, event.id, {
    firstName: 'UNKNOWN',
    lastName: 'DRIVER',
    carNumber: '0',
    isPlaceholder: true,
  });
  workerCheckinsRepo(db).insert({
    eventId: event.id,
    participantId: a,
    name: 'Reg Ular',
    station: 'Starter',
    session: 2,
    runGroupId: null,
    checkedIn: true,
  });

  const admin = await loginAs('admin');
  for (const [carNumber, rawMs] of [
    ['11', 52_000],
    ['12', 55_500],
    ['11', 50_250],
  ]) {
    assert.equal((await admin.post(`/events/${event.id}/queue`, { carNumber })).status, 201);
    assert.equal((await admin.post(`/events/${event.id}/finish`, { rawMs })).status, 200);
  }
  // A time with no car queued is kept as an unmatched finish.
  assert.equal((await admin.post(`/events/${event.id}/finish`, { rawMs: 49_000 })).status, 200);

  const res = await admin.get(`/events/${event.id}/stats`);
  assert.equal(res.status, 200);
  const s = res.body;
  assert.equal(s.event.id, event.id);
  assert.deepEqual(
    [s.people.entries, s.people.checkedIn, s.people.paid, s.people.showedUp, s.people.noRuns],
    [3, 2, 1, 2, 1],
  );
  assert.deepEqual(
    s.people.firstTimerList.map((/** @type {any} */ e) => e.name),
    ['New Driver'],
  );
  assert.deepEqual([s.people.members, s.people.nonMembers], [1, 2]);
  assert.deepEqual([s.runs.runs, s.runs.driverRuns, s.runs.runsPerDriver], [3, 3, 1.5]);
  assert.equal(s.times.ttod.ms, 50_250);
  assert.equal(s.times.ttod.entry.carNumber, '11');
  assert.equal(s.timer.unmatchedFinishes, 1);
  assert.equal(s.timer.handTimed, 3);
  assert.equal(s.flow.heats.length, 1);
  assert.equal(s.flow.heats[0].runs, 3);
  assert.deepEqual([s.workers.assigned, s.workers.checkedIn], [1, 1]);
  assert.equal(s.photos.eventApproved, 0);
  // The page holds no contact details.
  assert.doesNotMatch(JSON.stringify(s), /email|phone|contact/i);
});

/** A date some days before today, as event dates are stored (local). */
const daysAgo = (/** @type {number} */ n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  const pad = (/** @type {number} */ x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

test('club stats: permissions and validation', async (t) => {
  const { url, db, club, loginAs } = await setup(t);
  aSeason(db, club.id, { year: 2025 });
  const path = `/clubs/${club.id}/stats`;

  assert.equal((await apiClient(url).get(path)).status, 401);
  assert.equal((await (await loginAs('reg')).get(path)).status, 403);
  assert.equal((await (await loginAs('tk')).get(path)).status, 403);
  assert.equal((await (await loginAs('away')).get(path)).status, 403);
  const admin = await loginAs('admin');
  for (const query of [
    '?extra=1',
    '?range=6m',
    '?season=26',
    '?range=12m&season=2026',
    '?compare=2025',
    '?season=2026&compare=2026',
  ]) {
    assert.equal((await admin.get(`${path}${query}`)).status, 400, query);
  }
  assert.equal((await admin.get(`${path}?season=2019`)).status, 404);
  assert.equal((await admin.get(`${path}?season=2026&compare=2019`)).status, 404);
  for (const query of ['', '?range=12m', '?season=2026', '?season=2026&compare=2025']) {
    assert.equal((await admin.get(`${path}${query}`)).status, 200, query);
  }
  const ea = await loginAs('ea');
  const res = await ea.get(path);
  assert.equal(res.status, 200);
  assert.equal(res.body.range.kind, '12m');
});

test('club stats: counts, and a corrected run in an old event shows at once', async (t) => {
  const { db, club, season, loginAs } = await setup(t);
  const old = anEvent(
    db,
    { clubId: club.id, seasonId: season.id },
    { date: daysAgo(200), locationName: 'North Lot' },
  );
  const annEntry = aParticipant(db, old.id, {
    firstName: 'Ann',
    lastName: 'Driver',
    carNumber: '1',
  });
  const ben = aParticipant(db, old.id, { firstName: 'Ben', lastName: 'Driver', carNumber: '2' });
  aParticipant(db, old.id, { firstName: 'No', lastName: 'Show', carNumber: '3' });
  // Out of the range: neither counted nor read.
  const older = anEvent(db, { clubId: club.id, seasonId: season.id }, { date: daysAgo(400) });
  aParticipant(db, older.id, { firstName: 'Ann', lastName: 'Driver', carNumber: '1' });

  const admin = await loginAs('admin');
  for (const [carNumber, rawMs] of [
    ['1', 52_000],
    ['2', 55_500],
  ]) {
    assert.equal((await admin.post(`/events/${old.id}/queue`, { carNumber })).status, 201);
    assert.equal((await admin.post(`/events/${old.id}/finish`, { rawMs })).status, 200);
  }
  const first = await admin.get(`/clubs/${club.id}/stats`);
  assert.equal(first.status, 200);
  const row = first.body.events.find((/** @type {any} */ e) => e.id === old.id);
  assert.deepEqual(
    [row.entries, row.showedUp, row.noRuns, row.firstTimers, row.runs, row.cones, row.location],
    [3, 2, 1, 2, 2, 0, 'North Lot'],
  );
  assert.equal(row.ttod.name, 'Ann Driver');
  assert.equal(first.body.totals.events, 1);

  const run = statsRepo(db)
    .runs(old.id)
    .find((r) => r.rawMs === 52_000);
  const patched = await admin.patch(`/runs/${run?.id}`, { cones: 2 });
  assert.equal(patched.status, 200);
  const second = await admin.get(`/clubs/${club.id}/stats`);
  const after = second.body.events.find((/** @type {any} */ e) => e.id === old.id);
  assert.equal(after.cones, 2);
  // 52 s + 2 cones = 56 s is slower than Ben's 55.5 s.
  assert.equal(after.ttod.name, 'Ben Driver');
  assert.doesNotMatch(JSON.stringify(second.body), /email|phone|contact/i);

  // Linking an entry to a member doesn't move data_rev, but it can change who counts as one
  // driver, so the page is worked out again. Ann's member record linked to both entries (a
  // wrong link, but one an admin can make) makes them one driver.
  const ann = aMember(db, club.id, { firstName: 'Ann', lastName: 'Driver' });
  participantsRepo(db).update(annEntry, { memberId: ann.id });
  const between = await admin.get(`/clubs/${club.id}/stats`);
  assert.equal(between.body.totals.drivers, 3);
  participantsRepo(db).update(ben, { memberId: ann.id });
  const third = await admin.get(`/clubs/${club.id}/stats`);
  assert.equal(second.body.totals.drivers, 3);
  assert.equal(third.body.totals.drivers, 2);
});

test('stats CSV: event and club, for stats.view only', async (t) => {
  const { url, db, club, season, loginAs } = await setup(t);
  const event = anEvent(
    db,
    { clubId: club.id, seasonId: season.id },
    { date: daysAgo(10), name: 'Spring Sprint', locationName: 'North Lot' },
  );
  aParticipant(db, event.id, { firstName: 'Ann', lastName: 'Driver', carNumber: '1' });
  aParticipant(db, event.id, { firstName: 'No', lastName: 'Show', carNumber: '2' });
  const admin = await loginAs('admin');
  assert.equal((await admin.post(`/events/${event.id}/queue`, { carNumber: '1' })).status, 201);
  assert.equal((await admin.post(`/events/${event.id}/finish`, { rawMs: 52_345 })).status, 200);

  /** @param {string} path @param {{ cookie?: string } | null} who */
  const get = (path, who) =>
    fetch(`${url}/api/v1${path}`, { headers: who?.cookie ? { cookie: who.cookie } : {} });
  const tk = await loginAs('tk');
  for (const path of [`/events/${event.id}/stats.csv`, `/clubs/${club.id}/stats.csv`]) {
    assert.equal((await get(path, null)).status, 401, path);
    assert.equal((await get(path, tk)).status, 403, path);
  }
  assert.equal((await get(`/events/${event.id}/stats.csv?x=1`, admin)).status, 400);
  assert.equal((await get(`/clubs/${club.id}/stats.csv?season=1999`, admin)).status, 404);

  const one = await get(`/events/${event.id}/stats.csv`, admin);
  assert.equal(one.status, 200);
  assert.match(String(one.headers.get('content-type')), /^text\/csv/);
  assert.match(String(one.headers.get('content-disposition')), /home-.*-spring-sprint-stats\.csv/);
  const bytes = Buffer.from(await one.arrayBuffer());
  // A BOM first, so Excel reads UTF-8.
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const text = bytes.subarray(3).toString('utf8');
  const lines = text.trim().split(/\r?\n/);
  assert.equal(lines[0], 'section,stat,value');
  assert.ok(lines.includes('people,entries,2'));
  assert.ok(lines.includes('people,no runs,1'));
  assert.ok(lines.includes('times,ttod,52.345 Ann Driver'));
  // The no-show's name isn't in the file.
  assert.doesNotMatch(text, /Show/);

  const all = await get(`/clubs/${club.id}/stats.csv`, admin);
  assert.equal(all.status, 200);
  const rows = (await all.text()).trim().split(/\r?\n/);
  assert.equal(rows[0].split(',')[0], 'date');
  assert.equal(rows.length, 2);
  assert.match(rows[1], /Spring Sprint,North Lot,2,2,1,1,2,1,0,0,/);
  assert.match(rows[1], /52\.345,Ann Driver$/);
});
