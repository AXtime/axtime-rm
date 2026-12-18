// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { sessionStore } from '../../src/auth/sessions.js';
import {
  createHandoff,
  PASS_TTL_MS,
  passKey,
  readPass,
  signPass,
} from '../../src/services/handoff.js';
import { aClub, aUser } from '../builders.js';
import { testDb } from '../helpers/db.js';

const NOW = 1_750_000_000_000;
const MAC = randomBytes(32).toString('base64url');

test('passes: signed with a key from the pair’s signing key, any change refused', () => {
  const key = passKey(MAC);
  const body = { s: 'abc', t: 2, n: 'nonce', e: NOW };
  const pass = signPass(key, body);
  assert.deepEqual(readPass(key, pass), body);
  assert.equal(readPass(passKey(randomBytes(32).toString('base64url')), pass), null);
  const [payload, mac] = pass.split('.');
  const altered = Buffer.from(JSON.stringify({ ...body, t: 9 })).toString('base64url');
  assert.equal(readPass(key, `${altered}.${mac}`), null);
  assert.equal(readPass(key, payload), null);
  assert.equal(readPass(key, `${pass}.x`), null);
  assert.equal(readPass(key, 'not a pass'), null);
});

test('handoff: issued on the main computer, accepted once by the one that took over', (t) => {
  let now = NOW;
  const clock = () => now;
  const db = testDb(t, { clock });
  const club = aClub(db);
  const user = aUser(db, { clubId: club.id, role: 'club_admin' });
  /** @type {any} */
  let node = { role: 'primary', term: 1, keys: { enc: MAC, mac: MAC } };
  const standby = /** @type {any} */ ({ node: () => node });
  const handoff = createHandoff({ db, standby, clock });
  const { session } = sessionStore(db).create({
    userId: user.id,
    role: 'club_admin',
    clubId: club.id,
  });

  // Not on a single computer, nor on a backup computer.
  node = { ...node, role: 'single' };
  assert.equal(handoff.issue(session), null);
  node = { ...node, role: 'standby' };
  assert.equal(handoff.issue(session), null);
  node = { ...node, role: 'primary' };
  const issued = handoff.issue(session);
  assert.ok(issued);
  assert.equal(issued.expiresAt, NOW + PASS_TTL_MS);

  // The main computer itself (same term) refuses its own pass: nothing took over.
  assert.match(
    String(/** @type {any} */ (handoff.redeem(issued.pass)).problem),
    /hasn’t taken over/,
  );
  // After a takeover (higher term), the pass signs in once, as the same person.
  node = { ...node, term: 2 };
  const made = /** @type {any} */ (handoff.redeem(issued.pass));
  assert.ok(made.token, JSON.stringify(made));
  assert.equal(made.session.userId, user.id);
  assert.equal(made.session.role, 'club_admin');
  assert.equal(made.session.expiresAt, session.expiresAt);
  assert.notEqual(made.session.id, session.id);
  assert.equal(sessionStore(db).load(made.token)?.userId, user.id);
  assert.match(String(/** @type {any} */ (handoff.redeem(issued.pass)).problem), /already used/);

  // Run out, or a session that has ended, or a pass made with another key: refused.
  node = { ...node, term: 1 };
  const late = /** @type {any} */ (handoff.issue(session));
  node = { ...node, term: 2 };
  now += PASS_TTL_MS + 1;
  assert.match(String(/** @type {any} */ (handoff.redeem(late.pass)).problem), /run out/);
  now = NOW;
  node = { ...node, term: 1 };
  const gone = /** @type {any} */ (handoff.issue(session));
  sessionStore(db).destroy(session.id);
  node = { ...node, term: 2 };
  assert.match(String(/** @type {any} */ (handoff.redeem(gone.pass)).problem), /has ended/);
  node = { ...node, keys: { enc: MAC, mac: randomBytes(32).toString('base64url') } };
  assert.match(String(/** @type {any} */ (handoff.redeem(gone.pass)).problem), /isn’t valid/);
});

test('handoff: a pass never outlives its session', (t) => {
  const db = testDb(t, { clock: () => NOW });
  const club = aClub(db);
  const standby = /** @type {any} */ ({
    node: () => ({ role: 'primary', term: 0, keys: { enc: MAC, mac: MAC } }),
  });
  const handoff = createHandoff({ db, standby, clock: () => NOW });
  const { session } = sessionStore(db).create({
    userId: null,
    role: 'time_keeper',
    clubId: club.id,
    expiresAt: NOW + 60_000,
  });
  assert.equal(handoff.issue(session)?.expiresAt, NOW + 60_000);
});

test('handoff: a pass is timed by the pair’s clock, not each computer’s own', (t) => {
  const db = testDb(t, { clock: () => NOW });
  const club = aClub(db);
  const user = aUser(db, { clubId: club.id, role: 'club_admin' });
  const keys = { enc: MAC, mac: MAC };
  // The main computer's clock is the pair's.
  const main = createHandoff({
    db,
    standby: /** @type {any} */ ({
      node: () => ({ role: 'primary', term: 0, keys, clockOffset: 0 }),
    }),
    clock: () => NOW,
  });
  const { session } = sessionStore(db).create({
    userId: user.id,
    role: 'club_admin',
    clubId: club.id,
  });
  const issued = /** @type {any} */ (main.issue(session));
  const ELEVEN_MIN = 11 * 60_000;
  // The backup computer runs 11 minutes ahead; it took over a minute later. Fresh pass: accepted.
  const ahead = createHandoff({
    db,
    standby: /** @type {any} */ ({
      node: () => ({ role: 'primary', term: 1, keys, clockOffset: -ELEVEN_MIN }),
    }),
    clock: () => NOW + ELEVEN_MIN + 60_000,
  });
  assert.ok(/** @type {any} */ (ahead.redeem(issued.pass)).token);
  // One running 11 minutes behind still refuses a pass that ran out by the pair's clock.
  const late = /** @type {any} */ (main.issue(session));
  const behind = createHandoff({
    db,
    standby: /** @type {any} */ ({
      node: () => ({ role: 'primary', term: 1, keys, clockOffset: ELEVEN_MIN }),
    }),
    clock: () => NOW - ELEVEN_MIN + PASS_TTL_MS + 1,
  });
  assert.match(String(/** @type {any} */ (behind.redeem(late.pass)).problem), /run out/);
});
