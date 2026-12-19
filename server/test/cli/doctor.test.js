// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import {
  backupComputerCheck,
  formatReport,
  isLoopbackHost,
  isLoopbackUrl,
  photosCheck,
  probeHost,
  runDoctor,
} from '../../src/cli/doctor.js';
import { migrate } from '../../src/db/migrate.js';
import { photosRepo } from '../../src/db/repos/photos.js';
import { DB_FILE_NAME, openDatabase } from '../../src/db/sqlite.js';
import { saveNode, singleNode } from '../../src/standby/node.js';
import { aClub, aUser } from '../builders.js';
import { testDb } from '../helpers/db.js';

/** @param {import('node:test').TestContext} t */
function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'axtime-doctor-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const noPorts = async () => ({
  ok: /** @type {const} */ (true),
  ports: [{ path: '/dev/ttyUSB0' }],
});
const byLabel = (/** @type {import('../../src/cli/doctor.js').Check[]} */ checks) =>
  Object.fromEntries(checks.map((c) => [c.label, c]));

test('formatReport lines up the checks and sums up the problems', () => {
  const text = formatReport([
    { status: 'info', label: 'Node.js', detail: 'v26' },
    { status: 'ok', label: 'Port', detail: '5181 is free' },
    { status: 'warn', label: 'Database', detail: 'not created yet' },
  ]);
  assert.equal(
    text,
    [
      'AXti.me RM doctor: paste this when asking for help.',
      '',
      '      Node.js   v26',
      'OK    Port      5181 is free',
      'WARN  Database  not created yet',
      '',
      'No problems; 1 warning.',
    ].join('\n'),
  );
  assert.match(
    formatReport([{ status: 'fail', label: 'Port', detail: 'x' }]),
    /1 problem found\.$/,
  );
});

test('a fresh data folder: no database yet, free port, serial ports listed', async (t) => {
  const dir = tempDir(t);
  const { checks, failed } = await runDoctor(
    { env: { AXTIME_DATA_DIR: dir, AXTIME_PORT: '0', AXTIME_HOST: '127.0.0.1' }, cwd: dir },
    { listPorts: noPorts, groups: () => ['ada', 'dialout'] },
  );
  const c = byLabel(checks);
  assert.equal(failed, false);
  assert.equal(c['Data folder'].detail, dir);
  assert.equal(c['Data folder writable'].status, 'ok');
  assert.equal(c.Database.status, 'warn');
  assert.equal(c.Port.status, 'ok');
  assert.equal(c['Serial ports'].detail, '/dev/ttyUSB0');
  assert.equal(c['Serial access'], undefined);
});

test('a set-up database, a port in use and a user outside dialout', async (t) => {
  const dir = tempDir(t);
  const db = openDatabase(path.join(dir, DB_FILE_NAME));
  migrate(db);
  aUser(db, { username: 'owner' });
  db.close();
  // Something that isn't AXti.me holds the port.
  const blocker = createServer((socket) => socket.end('HTTP/1.1 404 Not Found\r\n\r\n'));
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => blocker.close());
  const port = /** @type {import('node:net').AddressInfo} */ (blocker.address()).port;
  const { checks, failed } = await runDoctor(
    {
      env: { AXTIME_DATA_DIR: dir, AXTIME_PORT: String(port), AXTIME_HOST: '127.0.0.1' },
      cwd: dir,
    },
    {
      listPorts: async () => ({ ok: /** @type {const} */ (false), error: 'binding missing' }),
      groups: () => ['ada'],
    },
  );
  const c = byLabel(checks);
  assert.equal(failed, true);
  assert.equal(c.Database.status, 'ok');
  assert.match(c.Database.detail, /^schema \d+, [\d.]+ MB$/);
  assert.equal(c['Setup wizard'].detail, 'done');
  assert.equal(c.Port.status, 'fail');
  assert.match(c.Port.detail, /in use by another program/);
  assert.equal(c['Serial ports'].status, 'warn');
  if (process.platform === 'linux') assert.equal(c['Serial access'].status, 'warn');
  // Nothing personal: no usernames in the report.
  assert.equal(formatReport(checks).includes('owner'), false);
});

test('the doctor changes nothing: no data folder, config file, WAL switch or migrations table', async (t) => {
  const parent = tempDir(t);
  const missing = path.join(parent, 'not-yet');
  const fresh = await runDoctor(
    { env: { AXTIME_DATA_DIR: missing, AXTIME_PORT: '0', AXTIME_HOST: '127.0.0.1' }, cwd: parent },
    { listPorts: noPorts, groups: () => ['dialout'] },
  );
  assert.equal(existsSync(missing), false);
  const c = byLabel(fresh.checks);
  assert.equal(c['Data folder writable'].status, 'warn');
  assert.equal(c.Database.status, 'warn');

  // An existing database that was never set up stays exactly as it was.
  const dir = tempDir(t);
  const file = path.join(dir, DB_FILE_NAME);
  const plain = new DatabaseSync(file);
  plain.exec('CREATE TABLE note (id INTEGER)');
  plain.close();
  const { checks } = await runDoctor(
    { env: { AXTIME_DATA_DIR: dir, AXTIME_PORT: '0', AXTIME_HOST: '127.0.0.1' }, cwd: dir },
    { listPorts: noPorts, groups: () => ['dialout'] },
  );
  assert.match(byLabel(checks).Database.detail, /^schema 0 /);
  assert.deepEqual(readdirSync(dir), [DB_FILE_NAME]);
  // Closed here, not in t.after: after hooks run in the order added, so the temp folder would
  // be deleted first while this connection still holds the file (EPERM on Windows).
  const after = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(after.prepare('PRAGMA journal_mode').get()?.journal_mode, 'delete');
    assert.deepEqual(
      after
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((r) => r.name),
      ['note'],
    );
  } finally {
    after.close();
  }
});

test('a loopback bind gives phones no address and says how to fix it', async (t) => {
  const dir = tempDir(t);
  for (const host of ['127.0.0.1', '::1']) {
    const { checks } = await runDoctor(
      { env: { AXTIME_DATA_DIR: dir, AXTIME_PORT: '0', AXTIME_HOST: host }, cwd: dir },
      { listPorts: noPorts, groups: () => ['dialout'] },
    );
    const phones = byLabel(checks)['Phones connect to'];
    assert.equal(phones.status, 'warn');
    assert.match(phones.detail, /only listens on .*"0\.0\.0\.0"/);
  }
});

test('loopback and probe addresses', () => {
  assert.equal(probeHost('0.0.0.0'), '127.0.0.1');
  assert.equal(probeHost('::'), '[::1]');
  assert.equal(probeHost('::1'), '[::1]');
  assert.equal(probeHost('192.168.4.2'), '192.168.4.2');
  for (const host of ['localhost', '127.0.0.1', '127.1.2.3', '::1', '[::1]']) {
    assert.equal(isLoopbackHost(host), true, host);
  }
  assert.equal(isLoopbackHost('192.168.4.2'), false);
  assert.equal(isLoopbackUrl('http://[::1]:5181'), true);
  assert.equal(isLoopbackUrl('http://127.0.0.1:5181'), true);
  assert.equal(isLoopbackUrl('http://10.0.0.5:5181'), false);
});

test('a running AXti.me bound to one address is found there, not on 127.0.0.1', async (t) => {
  const dir = tempDir(t);
  const server = createHttpServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ status: 'ok', version: '3.0.0' }));
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '::1', () => resolve(undefined));
    });
  } catch {
    t.skip('no IPv6 loopback here');
    return;
  }
  t.after(() => server.close());
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  const { checks } = await runDoctor(
    { env: { AXTIME_DATA_DIR: dir, AXTIME_PORT: String(port), AXTIME_HOST: '::1' }, cwd: dir },
    { listPorts: noPorts, groups: () => ['dialout'] },
  );
  assert.match(byLabel(checks).Port.detail, /AXti\.me is already running there/);
});

test('photos: what they hold, and a warning when event photos would be refused (P13.6)', (t) => {
  const db = testDb(t);
  const club = aClub(db);
  photosRepo(db).create({ clubId: club.id, eventId: null, kind: 'vehicle' });
  /** @type {{ status: string, label: string, detail: string }[]} */
  const seen = [];
  /** @param {any} status @param {string} label @param {string} detail */
  const add = (status, label, detail) => seen.push({ status, label, detail });
  photosCheck(db, '/data', add, () => 50 * 2 ** 30);
  photosCheck(db, '/data', add, () => 2 ** 30);
  assert.deepEqual(
    seen.map((c) => [c.status, c.label]),
    [
      ['ok', 'Photos'],
      ['warn', 'Photos'],
    ],
  );
  assert.match(seen[0].detail, /^1 \(0\.0 GB, originals 0\.0 GB\); 50\.0 GB free$/);
  assert.match(seen[1].detail, /only 1\.0 GB free, so new event photos are refused/);
});

test('backupComputerCheck: role, term and whether the partner answers, no names (P12.9c)', async (t) => {
  const dir = tempDir(t);
  /** @type {import('../../src/cli/doctor.js').Check[]} */
  let checks = [];
  const add = (
    /** @type {any} */ status,
    /** @type {string} */ label,
    /** @type {string} */ detail,
  ) => checks.push({ status, label, detail });
  await backupComputerCheck(dir, add, /** @type {any} */ (async () => assert.fail('not asked')));
  assert.equal(byLabel(checks)['Backup computer'].detail, 'not paired');

  const key = () => randomBytes(32).toString('base64url');
  saveNode(dir, {
    ...singleNode(),
    role: 'primary',
    term: 2,
    peer: {
      installId: '00000000-0000-4000-8000-0000000000c1',
      name: 'Spare laptop',
      address: 'http://192.168.1.9:5181',
    },
    keys: { enc: key(), mac: key() },
    pairedAt: 1,
  });
  /** @param {any} answer */
  const answering = (answer) =>
    /** @type {any} */ (async () => ({ ok: true, json: async () => answer }));
  const run = async (/** @type {any} */ fetchImpl) => {
    checks = [];
    await backupComputerCheck(dir, add, fetchImpl);
    return byLabel(checks);
  };
  let c = await run(answering({ role: 'standby', term: 2 }));
  assert.equal(c['Backup computer'].detail, 'this is the main computer (term 2)');
  assert.equal(c.Partner.status, 'ok');
  assert.match(c.Partner.detail, /backup computer answers at 192\.168\.1\.9:5181/);
  assert.ok(!JSON.stringify(checks).includes('Spare laptop'), 'no computer names');
  c = await run(answering({ role: 'primary', term: 3 }));
  assert.match(c.Partner.detail, /took over \(term 3\)/);
  c = await run(
    /** @type {any} */ (
      async () => {
        throw new Error('off');
      }
    ),
  );
  assert.equal(c.Partner.status, 'warn');
  assert.match(c.Partner.detail, /doesn't answer/);
});
