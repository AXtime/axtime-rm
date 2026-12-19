// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hashPassword } from '../../src/auth/password.js';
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
