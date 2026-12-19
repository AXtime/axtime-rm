// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { hashPassword } from '../../src/auth/password.js';
import {
  clientAddress,
  LOGINS_PER_MINUTE,
  limitsOf,
  REPLICA_FILES_PER_MINUTE,
  replicaFileRateLimit,
} from '../../src/auth/rateLimit.js';
import { aClub, aUser, TEST_HASH_PARAMS } from '../builders.js';
import { apiClient } from '../helpers/client.js';
import { startTestServer } from '../helpers/server.js';

const PASSWORD = 'a long test password';

/**
 * @param {import('node:test').TestContext} t
 * @param {Record<string, string>} [env]
 */
async function setup(t, env = {}) {
  const { url, running } = await startTestServer(t, { env });
  const club = aClub(running.db, { shortName: 'home' });
  aUser(running.db, {
    clubId: club.id,
    username: 'timing',
    role: 'time_keeper',
    passwordHash: await hashPassword(PASSWORD, TEST_HASH_PARAMS),
  });
  return { url };
}

test('visitors are limited per address, staff and volunteers per session', async (t) => {
  const { url } = await setup(t, { AXTIME_RATE_LIMIT: '3', AXTIME_SESSION_RATE_LIMIT: '5' });
  const staff = apiClient(url);
  // The login is a request from someone not logged in yet, so it counts: 1 of the address's 3.
  const login = await staff.post('/auth/login', { username: 'timing', password: PASSWORD });
  assert.equal(login.status, 200);

  const visitor = apiClient(url);
  assert.equal((await visitor.get('/auth/me')).status, 200);
  const last = await visitor.get('/auth/me');
  assert.equal(last.status, 200);
  assert.match(
    last.headers.get('ratelimit') ?? '',
    /r=0/,
    'the standard header says none are left',
  );
  const refused = await visitor.get('/auth/me');
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error.code, 'conflict');
  assert.match(refused.body.error.message, /Too many requests from this device/);
  assert.ok(Number(refused.headers.get('retry-after')) > 0);

  // The logged-in session on the same address has its own, separate budget.
  for (let i = 0; i < 5; i++) {
    const me = await staff.get('/auth/me');
    assert.equal(me.status, 200, `request ${i + 1}`);
    assert.equal(me.body.user.username, 'timing');
  }
  const overSession = await staff.get('/auth/me');
  assert.equal(overSession.status, 429);
  assert.match(overSession.body.error.message, /Too many requests from this device/);

  // Health is answered before any limit (monitoring and the restore wait use it).
  assert.equal((await visitor.get('/health')).status, 200);
});

test('bad bodies count against the visitor limit, and over it nothing is parsed', async (t) => {
  const { url } = await setup(t, { AXTIME_RATE_LIMIT: '2' });
  /** @param {string} body */
  const post = (body) =>
    fetch(`${url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
  assert.equal((await post('{not json')).status, 400);
  assert.equal((await post('{not json')).status, 400);
  const refused = await post('{not json');
  assert.equal(refused.status, 429, 'refused before the body is parsed');
  const body = /** @type {{ error: { message: string } }} */ (await refused.json());
  assert.match(body.error.message, /Too many requests from this device/);
});

test('logins are limited per address, the PIN login sharing the same budget', async (t) => {
  const { url } = await setup(t);
  const device = apiClient(url);
  for (let i = 0; i < LOGINS_PER_MINUTE; i++) {
    const res = await device.post('/auth/login', {
      username: 'timing',
      password: 'wrong password!',
    });
    // 401, then 429 from the per-name lockout (throttle.js), but never this limit yet.
    assert.ok(res.status === 401 || res.status === 429, String(res.status));
    assert.doesNotMatch(res.body.error.message, /from this device/);
  }
  const login = await device.post('/auth/login', { username: 'other', password: PASSWORD });
  assert.equal(login.status, 429);
  assert.equal(login.body.error.code, 'unauthorized');
  assert.match(login.body.error.message, /Too many login attempts from this device/);
  const pin = await device.post('/events/1/worker-login', { role: 'car_queuer', pin: '123456' });
  assert.equal(pin.status, 429);
  assert.match(pin.body.error.message, /Too many login attempts from this device/);
});

test('a rate limit of 0 turns every limit off', async (t) => {
  const { url } = await setup(t, { AXTIME_RATE_LIMIT: '0' });
  const device = apiClient(url);
  for (let i = 0; i < LOGINS_PER_MINUTE + 5; i++) {
    const res = await device.post('/auth/login', { username: `nobody${i}`, password: PASSWORD });
    assert.equal(res.status, 401);
  }
  const me = await device.get('/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.headers.get('ratelimit'), null);
});

test('clientAddress believes X-Forwarded-For only from a proxy on this computer, when trusted', () => {
  const via = (remoteAddress, header) => ({
    socket: { remoteAddress },
    headers: header === undefined ? {} : { 'x-forwarded-for': header },
  });
  // Not trusted: the header is anyone's to send.
  assert.equal(clientAddress(via('127.0.0.1', '203.0.113.9'), false), '127.0.0.1');
  // Trusted, from the proxy: the last address, the one the proxy added.
  assert.equal(clientAddress(via('127.0.0.1', '10.0.0.1, 203.0.113.9'), true), '203.0.113.9');
  assert.equal(clientAddress(via('::1', '2001:db8::5'), true), '2001:db8::5');
  assert.equal(clientAddress(via('::ffff:127.0.0.1', '203.0.113.7'), true), '203.0.113.7');
  // Trusted, but straight from the internet: the header is ignored.
  assert.equal(clientAddress(via('198.51.100.4', '203.0.113.9'), true), '198.51.100.4');
  // From the proxy without a header: the proxy's own address.
  assert.equal(clientAddress(via('127.0.0.1'), true), '127.0.0.1');
});

test('photo files over the copy stream are limited per address, and off with the rest', async (t) => {
  assert.equal(limitsOf().replicaFiles, REPLICA_FILES_PER_MINUTE);
  assert.equal(limitsOf({ rateLimit: 0 }).replicaFiles, 0);
  /** @param {number} replicaFiles */
  const serve = async (replicaFiles) => {
    const app = express();
    app.post('/file', replicaFileRateLimit({ replicaFiles }), (_req, res) => {
      res.json({ ok: true });
    });
    app.use(
      /**
       * @param {any} err
       * @param {import('express').Request} _req
       * @param {import('express').Response} res
       * @param {import('express').NextFunction} _next
       */
      (err, _req, res, _next) => {
        res.status(err.status ?? 500).json({ code: err.code });
      },
    );
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    t.after(() => server.close());
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    return () => fetch(`http://127.0.0.1:${port}/file`, { method: 'POST' });
  };
  const limited = await serve(2);
  assert.equal((await limited()).status, 200);
  assert.equal((await limited()).status, 200);
  const refused = await limited();
  assert.equal(refused.status, 429);
  assert.equal(/** @type {{ code: string }} */ (await refused.json()).code, 'conflict');
  const off = await serve(0);
  for (let i = 0; i < 5; i++) assert.equal((await off()).status, 200);
});
