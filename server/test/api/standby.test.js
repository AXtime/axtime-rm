// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { hashPassword } from '../../src/auth/password.js';
import { loadSecretKey, SECRET_KEY_FILE } from '../../src/integrations/secretBox.js';
import { newNonce, signRequest } from '../../src/standby/crypto.js';
import { NODE_FILE } from '../../src/standby/node.js';
import { aClub, aUser, TEST_HASH_PARAMS } from '../builders.js';
import { apiClient } from '../helpers/client.js';
import { startTestServer } from '../helpers/server.js';

const PASSWORD = 'a long test password';

/** @param {() => Promise<boolean>} ready @param {string} what */
async function until(ready, what) {
  const deadline = Date.now() + 15_000;
  while (!(await ready())) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * A main computer with a club and its staff, and an empty spare beside it.
 * @param {import('node:test').TestContext} t
 */
async function twoComputers(t) {
  const env = { AXTIME_RATE_LIMIT: '0' };
  const main = await startTestServer(t, { env });
  const spare = await startTestServer(t, { env });
  const { db } = main.running;
  const club = aClub(db);
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  aUser(db, { clubId: null, username: 'owner', role: 'owner', passwordHash });
  aUser(db, { clubId: club.id, username: 'keeper', role: 'time_keeper', passwordHash });
  aUser(db, { clubId: club.id, username: 'registrar', role: 'registrar', passwordHash });
  /** @param {string} username */
  const loginAs = async (username) => {
    const api = apiClient(main.url);
    assert.equal((await api.post('/auth/login', { username, password: PASSWORD })).status, 200);
    return api;
  };
  const mainAddress = main.url.replace(/^http:\/\//, '');
  return { main, spare, mainAddress, loginAs, spareApi: apiClient(spare.url) };
}

test('backup computer: who may see, open the window, confirm and unpair', async (t) => {
  const { main, loginAs } = await twoComputers(t);
  assert.equal((await apiClient(main.url).get('/backup-computer')).status, 401);
  assert.equal((await apiClient(main.url).post('/backup-computer/window')).status, 401);

  const registrar = await loginAs('registrar');
  const seen = await registrar.get('/backup-computer');
  assert.equal(seen.status, 200);
  assert.equal(seen.body.status.role, 'single');
  assert.equal((await registrar.post('/backup-computer/window')).status, 403);
  assert.equal((await registrar.del('/backup-computer/window')).status, 403);
  assert.equal((await registrar.post('/backup-computer/confirm', { match: true })).status, 403);
  assert.equal((await registrar.del('/backup-computer')).status, 403);

  const keeper = await loginAs('keeper');
  assert.equal((await keeper.post('/backup-computer/window', { x: 1 })).status, 400);
  assert.equal((await keeper.post('/backup-computer/confirm', {})).status, 400);
  const opened = await keeper.post('/backup-computer/window');
  assert.equal(opened.status, 200);
  assert.ok(opened.body.status.window.until > Date.now());
  // Nothing to compare yet.
  assert.equal((await keeper.post('/backup-computer/confirm', { match: true })).status, 404);
  const closed = await keeper.del('/backup-computer/window');
  assert.equal(closed.body.status.window, null);
});

test('backup computer: pairing copies the key and saves the pair on both computers', async (t) => {
  const { main, spare, mainAddress, loginAs, spareApi } = await twoComputers(t);
  const keeper = await loginAs('keeper');

  // Closed window: the spare is refused.
  const early = await spareApi.post('/setup/backup-computer', { address: mainAddress });
  assert.equal(early.status, 403);
  assert.equal(early.body.error.reason, 'closed');
  assert.equal((await spareApi.post('/setup/backup-computer', {})).status, 400);
  assert.equal((await spareApi.post('/setup/backup-computer', { address: 'a b c' })).status, 400);

  await keeper.post('/backup-computer/window');
  const info = await apiClient(main.url).get('/replica/pair/info');
  assert.equal(info.body.accepting, true);

  const joined = await spareApi.post('/setup/backup-computer', { address: mainAddress });
  assert.equal(joined.status, 200);
  const check = joined.body.status.joining.check;
  assert.match(check, /^\d{6}$/);
  assert.equal(joined.body.status.joining.state, 'comparing');

  // The main computer shows the same number.
  const asked = (await keeper.get('/backup-computer')).body.status.window.request;
  assert.equal(asked.check, check);

  // Both say they match, in either order.
  assert.equal((await keeper.post('/backup-computer/confirm', { match: true })).status, 200);
  const spareSaid = await spareApi.post('/setup/backup-computer/confirm', { match: true });
  assert.equal(spareSaid.status, 200);
  await until(
    async () => (await spareApi.get('/setup/backup-computer')).body.status.role === 'standby',
    'the spare to become the backup computer',
  );

  const mainStatus = (await keeper.get('/backup-computer')).body.status;
  assert.equal(mainStatus.role, 'primary');
  const spareInfo = (await apiClient(spare.url).get('/replica/pair/info')).body;
  assert.equal(mainStatus.peer.installId, spareInfo.installId);
  assert.equal(spareInfo.role, 'standby');
  const mainNode = JSON.parse(readFileSync(path.join(main.dataDir, NODE_FILE), 'utf8'));
  const spareNode = JSON.parse(readFileSync(path.join(spare.dataDir, NODE_FILE), 'utf8'));
  assert.equal(mainNode.role, 'primary');
  assert.equal(spareNode.role, 'standby');
  assert.deepEqual(mainNode.keys, spareNode.keys);
  assert.equal(
    readFileSync(path.join(spare.dataDir, SECRET_KEY_FILE), 'utf8').trim(),
    loadSecretKey(main.dataDir).toString('base64'),
  );
  const actions = main.running.db
    .prepare("SELECT action FROM audit_log WHERE action LIKE 'standby.%' ORDER BY id")
    .all()
    .map((row) => row.action);
  assert.deepEqual(actions, ['standby.window.open', 'standby.pair.confirm']);

  // Paired: no second window, and unsigned or wrongly signed unpairs are refused.
  assert.equal((await keeper.post('/backup-computer/window')).status, 409);
  const unsigned = await apiClient(main.url).post('/replica/unpair', {
    installId: spareNode.peer.installId,
  });
  assert.equal(unsigned.status, 401);
  const body = JSON.stringify({ installId: mainNode.peer.installId });
  const time = Date.now();
  const nonce = newNonce();
  const forged = await fetch(`${main.url}/api/v1/replica/unpair`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-axtime-time': String(time),
      'x-axtime-nonce': nonce,
      'x-axtime-signature': signRequest(Buffer.alloc(32, 7).toString('base64'), {
        method: 'POST',
        path: '/api/v1/replica/unpair',
        time,
        nonce,
        body,
      }),
    },
    body,
  });
  assert.equal(forged.status, 401);

  // Unpairing on the main computer tells the backup computer.
  const unpaired = await keeper.del('/backup-computer');
  assert.equal(unpaired.body.status.role, 'single');
  await until(
    async () => (await spareApi.get('/setup/backup-computer')).body.status.role === 'single',
    'the spare to hear about the unpair',
  );
});

test('backup computer: "They don’t match" on the main computer refuses and closes the window', async (t) => {
  const { mainAddress, loginAs, spareApi } = await twoComputers(t);
  const keeper = await loginAs('keeper');
  await keeper.post('/backup-computer/window');
  await spareApi.post('/setup/backup-computer', { address: mainAddress });
  const refused = await keeper.post('/backup-computer/confirm', { match: false });
  assert.equal(refused.status, 200);
  assert.equal(refused.body.status.window, null);
  const spareSaid = await spareApi.post('/setup/backup-computer/confirm', { match: true });
  assert.equal(spareSaid.body.status.joining.state, 'refused');
  assert.equal((await spareApi.get('/setup/backup-computer')).body.status.role, 'single');
});

test('backup computer: one spare at a time, and the same version only', async (t) => {
  const { main, mainAddress, loginAs, spareApi } = await twoComputers(t);
  const keeper = await loginAs('keeper');
  await keeper.post('/backup-computer/window');
  assert.equal(
    (await spareApi.post('/setup/backup-computer', { address: mainAddress })).status,
    200,
  );
  const hello = {
    commit: 'a'.repeat(64),
    name: 'Other spare',
    installId: '00000000-0000-4000-8000-000000000001',
    port: 5181,
  };
  const other = apiClient(main.url);
  const { version } = (await other.get('/replica/pair/info')).body;
  const busy = await other.post('/replica/pair/hello', { ...hello, version });
  assert.equal(busy.status, 409);
  assert.equal(busy.body.error.reason, 'busy');
  const old = await other.post('/replica/pair/hello', { ...hello, version: '2.3.7' });
  assert.equal(old.status, 409);
  assert.equal(old.body.error.reason, 'version');
  assert.equal((await other.post('/replica/pair/hello', { ...hello })).status, 400);
});

test('backup computer: the spare side only works while the spare has no accounts', async (t) => {
  const { main, spare } = await twoComputers(t);
  const api = apiClient(main.url);
  assert.equal((await api.get('/setup/backup-computer')).status, 409);
  assert.equal((await api.post('/setup/backup-computer', { address: '10.0.0.1' })).status, 409);
  assert.equal((await api.post('/setup/backup-computer/confirm', { match: true })).status, 409);
  assert.equal((await api.del('/setup/backup-computer')).status, 409);
  assert.equal(existsSync(path.join(spare.dataDir, NODE_FILE)), false);
});
