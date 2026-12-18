// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hashPassword } from '../../src/auth/password.js';
import { eventsRepo } from '../../src/db/repos/events.js';
import { workerPinsRepo } from '../../src/db/repos/workerPins.js';
import {
  createTakeOverCheck,
  TRIES_PER_MINUTE,
  takeOverOffer,
} from '../../src/services/takeover.js';
import { aClub, anEvent, aSeason, aUser, TEST_HASH_PARAMS } from '../builders.js';
import { testDb } from '../helpers/db.js';

const NOW = 1_750_000_000_000;

test('takeOverOffer: only once the main computer, heard since start, has gone silent', () => {
  const health = { seq: 40, behindBy: 0, heardAt: NOW, problem: null, unpaired: false };
  /** @param {any} state */
  const reason = (state, more = {}) =>
    takeOverOffer('standby', { ...health, state, ...more }).reason;
  assert.equal(reason('in-sync'), 'talking');
  assert.equal(reason('catching-up'), 'talking');
  assert.equal(reason('waiting', { heardAt: null }), 'never-heard');
  assert.equal(reason('problem'), 'problem');
  assert.equal(reason('lost-contact', { seq: 0 }), 'no-copy');
  assert.equal(takeOverOffer('primary', null).reason, 'not-backup');
  // A whole copy taken before the main computer's first logged change is at change 0.
  const zero = { ...health, seq: 0, state: /** @type {const} */ ('lost-contact') };
  assert.equal(takeOverOffer('standby', zero, true).offered, true);
  assert.equal(
    takeOverOffer('standby', { ...health, state: 'lost-contact' }, false).reason,
    'no-copy',
  );
  const offer = takeOverOffer('standby', { ...health, state: 'lost-contact', behindBy: 3 });
  assert.equal(offer.offered, true);
  assert.equal(offer.behindBy, 3, 'it says when it was behind');
});

test('take over check: today’s Time Keeper PIN or a sign-in with timing.manage, nothing written', async (t) => {
  const db = testDb(t, { clock: () => NOW });
  const club = aClub(db);
  const other = aClub(db);
  const season = aSeason(db, club.id);
  const live = anEvent(db, { clubId: club.id, seasonId: season.id });
  const notLive = anEvent(db, { clubId: club.id, seasonId: season.id });
  eventsRepo(db).setLive(live.id);
  const hash = (/** @type {string} */ secret) => hashPassword(secret, TEST_HASH_PARAMS);
  const pins = workerPinsRepo(db);
  pins.put({
    eventId: notLive.id,
    role: 'time_keeper',
    pinHash: await hash('111111'),
    expiresAt: NOW + 1e6,
  });
  pins.put({
    eventId: live.id,
    role: 'registrar',
    pinHash: await hash('222222'),
    expiresAt: NOW + 1e6,
  });
  const passwordHash = await hash('a long password');
  aUser(db, { clubId: club.id, username: 'reg', role: 'registrar', passwordHash });
  aUser(db, { clubId: other.id, username: 'away', role: 'club_admin', passwordHash });
  aUser(db, { clubId: club.id, username: 'boss', role: 'club_admin', passwordHash });
  let now = NOW;
  const { check } = createTakeOverCheck({ db, clock: () => now });
  const logged = () => db.prepare('SELECT COUNT(*) AS n FROM replica_log').get()?.n;
  let before = logged();

  assert.equal((await check({ pin: '111111' }, 'a')).ok, false, 'a PIN of another event');
  assert.equal((await check({ pin: '222222' }, 'b')).ok, false, 'a role that may not time');
  assert.equal((await check({ username: 'reg', password: 'a long password' }, 'c')).ok, false);
  assert.equal((await check({ username: 'away', password: 'a long password' }, 'd')).ok, false);
  assert.equal((await check({ username: 'boss', password: 'wrong' }, 'e')).ok, false);
  const boss = await check({ username: 'boss', password: 'a long password' }, 'f');
  assert.ok('who' in boss && boss.who.role === 'club_admin');

  pins.put({
    eventId: live.id,
    role: 'time_keeper',
    pinHash: await hash('333333'),
    expiresAt: NOW + 1e6,
  });
  before = logged();
  const keeper = await check({ pin: '333333' }, 'g');
  assert.ok('who' in keeper && keeper.who.eventId === live.id && keeper.who.workerPinId !== null);

  // Wrong tries are counted per address, in memory.
  for (let i = 0; i < TRIES_PER_MINUTE; i++) await check({ pin: '000000' }, 'h');
  const blocked = await check({ pin: '333333' }, 'h');
  assert.ok(!('who' in blocked) && blocked.tooMany);
  now += 61_000;
  assert.ok('who' in (await check({ pin: '333333' }, 'h')));
  // Checking wrote nothing.
  assert.equal(logged(), before);
});
