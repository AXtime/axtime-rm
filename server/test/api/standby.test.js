// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { oneEachComputer } from '../../src/api/standby.js';
import { hashPassword } from '../../src/auth/password.js';
import { clubsRepo } from '../../src/db/repos/clubs.js';
import { loadSecretKey, SECRET_KEY_FILE } from '../../src/integrations/secretBox.js';
import { createStandbyService } from '../../src/services/standby.js';
import { newNonce, signRequest } from '../../src/standby/crypto.js';
import { NODE_FILE } from '../../src/standby/node.js';
import { aClub, aUser, TEST_HASH_PARAMS } from '../builders.js';
import { apiClient } from '../helpers/client.js';
import { startTestServer } from '../helpers/server.js';
import { tempDir } from '../helpers/tmp.js';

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
  const nothing = await keeper.post('/backup-computer/confirm', { match: true, check: '123456' });
  assert.equal(nothing.status, 404);
  assert.equal((await keeper.post('/backup-computer/confirm', { match: true })).status, 400);
  assert.equal((await keeper.del('/backup-computer/window', { x: 1 })).status, 400);
  assert.equal((await keeper.del('/backup-computer', { x: 1 })).status, 400);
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
  assert.equal((await keeper.post('/backup-computer/confirm', { match: true, check })).status, 200);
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
  const joined = await spareApi.post('/setup/backup-computer', { address: mainAddress });
  const refused = await keeper.post('/backup-computer/confirm', {
    match: false,
    check: joined.body.status.joining.check,
  });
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
  assert.equal((await api.del('/setup/backup-computer/pair')).status, 409);
  assert.equal(existsSync(path.join(spare.dataDir, NODE_FILE)), false);
});

test('backup computer: a request swapped in after the number was shown is not the one confirmed', async (t) => {
  const { main, spare, mainAddress, loginAs, spareApi } = await twoComputers(t);
  const keeper = await loginAs('keeper');
  await keeper.post('/backup-computer/window');
  const first = await spareApi.post('/setup/backup-computer', { address: mainAddress });
  const seen = first.body.status.joining.check;
  // The same spare (or someone using its public install id) starts again: new keys, new number.
  await spareApi.del('/setup/backup-computer');
  const second = await spareApi.post('/setup/backup-computer', { address: mainAddress });
  assert.equal(second.status, 200);
  const now = second.body.status.joining.check;
  // One in a million, both numbers are the same; the check below then has nothing to catch.
  if (now !== seen) {
    const stale = await keeper.post('/backup-computer/confirm', { match: true, check: seen });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.reason, 'changed');
  }
  const ok = await keeper.post('/backup-computer/confirm', { match: true, check: now });
  assert.equal(ok.status, 200);
  // Once the main computer confirmed, nobody replaces the request, not even with the same id.
  const { installId } = (await apiClient(spare.url).get('/replica/pair/info')).body;
  const { version } = (await apiClient(main.url).get('/replica/pair/info')).body;
  const swap = await apiClient(main.url).post('/replica/pair/hello', {
    commit: 'b'.repeat(64),
    name: 'Imposter',
    installId,
    version,
    port: 5181,
  });
  assert.equal(swap.status, 409);
  assert.equal(swap.body.error.reason, 'busy');
});

test('backup computer: pairs although the spare’s clock is 20 minutes out, and the spare unpairs from setup', async (t) => {
  const { main, mainAddress, loginAs, spare, spareApi } = await twoComputers(t);
  const keeper = await loginAs('keeper');
  await keeper.post('/backup-computer/window');
  // A spare service with a wrong clock, on its own data folder, talking to the real main server.
  const skewed = createStandbyService({
    dataDir: tempDir(t),
    install: { id: '00000000-0000-4000-8000-0000000000aa', name: 'Pi with no clock' },
    version: (await apiClient(main.url).get('/replica/pair/info')).body.version,
    clock: () => Date.now() - 20 * 60_000,
  });
  const joined = await skewed.join(`http://${mainAddress}`);
  const check = /** @type {any} */ (joined.joining).check;
  await keeper.post('/backup-computer/confirm', { match: true, check });
  const done = await skewed.confirmJoin(true);
  assert.equal(done.role, 'standby');
  // The main computer's signed requests check out against its own clock, not the Pi's.
  const keys = /** @type {any} */ (skewed.node().keys);
  /** @param {number} time */
  const signedAt = (time) => {
    const nonce = newNonce();
    const body = '{}';
    const signature = signRequest(keys.mac, { method: 'POST', path: '/x', time, nonce, body });
    return {
      method: 'POST',
      path: '/x',
      body,
      headers: {
        'x-axtime-time': String(time),
        'x-axtime-nonce': nonce,
        'x-axtime-signature': signature,
      },
    };
  };
  assert.equal(skewed.verify(keys, signedAt(Date.now())), true);
  assert.equal(skewed.verify(keys, signedAt(Date.now() - 20 * 60_000)), false);
  await keeper.del('/backup-computer');

  // The real spare: pair, then unpair from its setup screen (it has no accounts to sign in with).
  await keeper.post('/backup-computer/window');
  const j = await spareApi.post('/setup/backup-computer', { address: mainAddress });
  await keeper.post('/backup-computer/confirm', {
    match: true,
    check: j.body.status.joining.check,
  });
  await spareApi.post('/setup/backup-computer/confirm', { match: true });
  await until(
    async () => (await spareApi.get('/setup/backup-computer')).body.status.role === 'standby',
    'the pair',
  );
  assert.equal((await spareApi.del('/setup/backup-computer/pair', { x: 1 })).status, 400);
  const off = await spareApi.del('/setup/backup-computer/pair');
  assert.equal(off.body.status.role, 'single');
  await until(
    async () => (await keeper.get('/backup-computer')).body.status.role === 'single',
    'the main computer to hear about it',
  );
  assert.equal(existsSync(path.join(spare.dataDir, NODE_FILE)), true);
});

test('backup computer: the spare giving up after confirming stops the main computer pairing', async (t) => {
  const { mainAddress, loginAs, spareApi } = await twoComputers(t);
  const keeper = await loginAs('keeper');
  await keeper.post('/backup-computer/window');
  const j = await spareApi.post('/setup/backup-computer', { address: mainAddress });
  await spareApi.post('/setup/backup-computer/confirm', { match: true });
  await spareApi.del('/setup/backup-computer');
  const late = await keeper.post('/backup-computer/confirm', {
    match: true,
    check: j.body.status.joining.check,
  });
  assert.equal(late.status, 404);
  assert.equal((await keeper.get('/backup-computer')).body.status.role, 'single');
});

test('backup computer: the spare only contacts addresses on the local network', async (t) => {
  const { spareApi } = await twoComputers(t);
  const res = await spareApi.post('/setup/backup-computer', { address: '8.8.8.8' });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.reason, 'not_local');
});

test('backup computer: a spare that got accounts while pairing doesn’t pair, and unpairs the main computer', async (t) => {
  const { main, mainAddress, loginAs } = await twoComputers(t);
  const keeper = await loginAs('keeper');
  await keeper.post('/backup-computer/window');
  let empty = true;
  const spare = createStandbyService({
    dataDir: tempDir(t),
    install: { id: '00000000-0000-4000-8000-0000000000bb', name: 'Spare' },
    version: (await apiClient(main.url).get('/replica/pair/info')).body.version,
    canStandby: () => empty,
  });
  const joined = await spare.join(`http://${mainAddress}`);
  await keeper.post('/backup-computer/confirm', {
    match: true,
    check: /** @type {any} */ (joined.joining).check,
  });
  empty = false; // Someone finished setup in another tab.
  const done = await spare.confirmJoin(true);
  assert.equal(done.role, 'single');
  assert.equal(done.joining?.state, 'failed');
  assert.match(String(done.joining?.problem), /own accounts/);
  await until(
    async () => (await keeper.get('/backup-computer')).body.status.role === 'single',
    'the main computer to be unpaired',
  );
});

test('make this the backup computer: a computer with data of its own, typed REPLACE, kept first (P12.9c)', async (t) => {
  const { main, spare, mainAddress, loginAs } = await twoComputers(t);
  const own = spare.running.db;
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  const ownClub = aClub(own, { name: 'Spare Club', shortName: 'spare' });
  const ownPhotos = path.join(spare.running.photoFiles.root, 'members');
  mkdirSync(ownPhotos, { recursive: true });
  writeFileSync(path.join(ownPhotos, 'own.txt'), 'mine');
  loadSecretKey(spareDirOf(spare));
  aUser(own, { clubId: null, username: 'spareowner', role: 'owner', passwordHash });
  aUser(own, { clubId: ownClub.id, username: 'spareadmin', role: 'club_admin', passwordHash });
  /** @param {string} username */
  const spareLogin = async (username) => {
    const api = apiClient(spare.url);
    assert.equal((await api.post('/auth/login', { username, password: PASSWORD })).status, 200);
    return api;
  };

  // Not from the setup screen (it has accounts), and only for whoever may restore backups.
  assert.equal(
    (await apiClient(spare.url).post('/setup/backup-computer', { address: mainAddress })).status,
    409,
  );
  assert.equal(
    (
      await apiClient(spare.url).post('/backup-computer/replace', {
        address: mainAddress,
        confirm: 'REPLACE',
      })
    ).status,
    401,
  );
  const admin = await spareLogin('spareadmin');
  assert.equal(
    (await admin.post('/backup-computer/replace', { address: mainAddress, confirm: 'REPLACE' }))
      .status,
    403,
  );
  const owner = await spareLogin('spareowner');
  const unconfirmed = await owner.post('/backup-computer/replace', {
    address: mainAddress,
    confirm: 'yes',
  });
  assert.equal(unconfirmed.status, 400);
  assert.ok(unconfirmed.body.error.fields.confirm);

  const keeper = await loginAs('keeper');
  await keeper.post('/backup-computer/window');
  const joined = await owner.post('/backup-computer/replace', {
    address: mainAddress,
    confirm: 'REPLACE',
  });
  assert.equal(joined.status, 200, JSON.stringify(joined.body));
  const check = joined.body.status.joining.check;
  await keeper.post('/backup-computer/confirm', { match: true, check });
  const done = await owner.post('/backup-computer/replace/confirm', { match: true });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.status.role, 'standby');

  // Its own data was kept first, then replaced by the main computer's copy.
  const kept = spare.running.backups.list().filter((b) => b.kind === 'before-replace');
  assert.equal(kept.length, 1);
  // Its own photos and key are kept under the backup's name (backups hold neither).
  const stamp = kept[0].name.replace(/\.axtbak$/, '');
  assert.equal(
    readFileSync(path.join(spareDirOf(spare), `photos-${stamp}`, 'members', 'own.txt'), 'utf8'),
    'mine',
  );
  assert.ok(existsSync(path.join(spareDirOf(spare), `${SECRET_KEY_FILE}.${stamp}`)));
  await until(
    async () =>
      (await apiClient(spare.url).get('/backup-computer/state')).body.health?.state === 'in-sync',
    'the copy',
  );
  const clubs = clubsRepo(spare.running.db).list();
  assert.ok(!clubs.some((c) => c.shortName === 'spare'), 'its own club was replaced');
  assert.equal(clubsRepo(main.running.db).list().length, clubs.length);
});

/** @param {{ running: { photoFiles: { root: string } } }} server */
function spareDirOf(server) {
  return path.dirname(server.running.photoFiles.root);
}

test('oneEachComputer lists a computer on two networks once, at the address on the best network', () => {
  const networks = [
    { address: '192.168.8.30', netmask: '255.255.255.0' }, // event Wi-Fi, best first
    { address: '10.1.0.40', netmask: '255.255.0.0' }, // cable to the home router
  ];
  const info = { name: 'Timing laptop', installId: 'main' };
  for (const order of [
    ['http://10.1.0.20:5181', 'http://192.168.8.20:5181'],
    ['http://192.168.8.20:5181', 'http://10.1.0.20:5181'],
  ]) {
    const found = oneEachComputer(
      [
        ...order.map((address) => ({ address, ...info })),
        null, // didn't answer the probe
        { address: 'http://192.168.8.30:5181', name: 'This Pi', installId: 'me' },
        { address: 'http://172.20.0.5:5181', name: 'Other', installId: 'other' },
      ],
      'me',
      networks,
    );
    assert.deepEqual(
      found.map((c) => [c.installId, c.address]),
      [
        ['main', 'http://192.168.8.20:5181'],
        ['other', 'http://172.20.0.5:5181'],
      ],
    );
  }
});
