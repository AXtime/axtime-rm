// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiClient } from '../helpers/client.js';
import { PASSWORD, pairedComputers, until } from '../helpers/pair.js';

test('devices follow: role, term and peers to anyone, and a handoff pass signs in on the computer that took over', async (t) => {
  const { main, spare, keeper, caughtUp } = await pairedComputers(t);
  await until(caughtUp, 'the first copy');

  // Anyone can ask which computer is in charge; from a browser, the partner's pages may read it.
  const connect = await fetch(`${main.url}/api/v1/connect`, { headers: { origin: spare.url } });
  assert.equal(connect.headers.get('access-control-allow-origin'), spare.url);
  const elsewhere = await fetch(`${main.url}/api/v1/connect`, {
    headers: { origin: 'http://example.test' },
  });
  assert.equal(elsewhere.headers.get('access-control-allow-origin'), null);
  // The browser's preflight, for a page that sends the client header: the same answer.
  const preflight = await fetch(`${main.url}/api/v1/connect`, {
    method: 'OPTIONS',
    headers: {
      origin: spare.url,
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'x-axtime-client',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), spare.url);
  assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /X-AXTime-Client/i);
  // A phone that opened the partner by another local address or by name may read it too.
  for (const other of ['http://192.168.4.20:5181', 'http://timing-laptop.local:5181']) {
    const lan = await fetch(`${main.url}/api/v1/connect`, { headers: { origin: other } });
    assert.equal(lan.headers.get('access-control-allow-origin'), other);
  }
  // The partner's pages may ask it (CSP).
  const page = await fetch(`${main.url}/`);
  assert.match(
    page.headers.get('content-security-policy') ?? '',
    new RegExp(`connect-src 'self' ${spare.url}`),
  );
  const info = /** @type {any} */ (await connect.json());
  assert.equal(info.role, 'primary');
  assert.equal(info.term, 0);
  assert.ok(info.capabilities.includes('backup-computer'));
  assert.deepEqual(
    info.peers.map((/** @type {any} */ p) => p.role),
    ['standby'],
  );
  const lan = (await apiClient(spare.url).get('/lan')).body;
  assert.deepEqual(
    lan.peers.map((/** @type {any} */ p) => [p.role, p.url]),
    [['primary', main.url]],
  );

  // A pass only for a signed-in page; the request is checked.
  assert.equal((await apiClient(main.url).get('/lan/handoff')).status, 401);
  const issued = await keeper.get('/lan/handoff');
  assert.equal(issued.status, 200);
  assert.equal(typeof issued.body.pass, 'string');
  assert.equal((await apiClient(main.url).post('/lan/handoff', {})).status, 400);
  // The main computer itself doesn't accept it: nothing took over.
  assert.equal(
    (await apiClient(main.url).post('/lan/handoff', { pass: issued.body.pass })).status,
    401,
  );
  await until(caughtUp, 'the copy of the session');

  // The backup computer takes over; the page that kept the pass moves there and stays signed in.
  const took = await apiClient(spare.url).post('/backup-computer/take-over', {
    username: 'admin',
    password: PASSWORD,
    anyway: true,
  });
  assert.equal(took.status, 200, JSON.stringify(took.body));
  const moved = apiClient(spare.url);
  const redeemed = await moved.post('/lan/handoff', { pass: issued.body.pass });
  assert.equal(redeemed.status, 200, JSON.stringify(redeemed.body));
  assert.match(redeemed.headers.get('set-cookie') ?? '', /axt_sid=/);
  const me = await moved.get('/auth/me');
  assert.equal(me.body.user?.username, 'admin');
  // Once only.
  assert.equal(
    (await apiClient(spare.url).post('/lan/handoff', { pass: issued.body.pass })).status,
    401,
  );

  const after = /** @type {any} */ (await (await fetch(`${spare.url}/api/v1/connect`)).json());
  assert.equal(after.role, 'primary');
  assert.equal(after.term, 1);
});
