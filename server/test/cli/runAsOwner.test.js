// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  cannotOpenNote,
  canReadFile,
  canWriteTo,
  fileProblem,
  planForRoot,
} from '../../src/cli/runAsOwner.js';

const axtime = { uid: 999, gid: 998 };
const root = { uid: 0, gid: 0 };
/** @param {Record<string, { uid: number, gid: number }>} owners */
const ownersOf = (owners) => (/** @type {string} */ dir) => owners[dir] ?? null;

const base = {
  platform: /** @type {NodeJS.Platform} */ ('linux'),
  uid: 0,
  command: 'doctor',
  folderGiven: false,
  packaged: true,
  installedDir: '/var/lib/axtime',
  defaultDir: '/root/.local/share/axtime',
  ownerOf: ownersOf({ '/var/lib/axtime': axtime, '/root/.local/share/axtime': root }),
};

test('sudo axtime doctor uses the service folder, as its owner', () => {
  assert.deepEqual(planForRoot(base), {
    dataDir: '/var/lib/axtime',
    switchTo: axtime,
    problem: null,
  });
  for (const command of ['reset-password', 'demo', 'backup', 'restore', 'import-rm']) {
    assert.deepEqual(planForRoot({ ...base, command }).switchTo, axtime, command);
  }
});

test('a folder given with --data-dir wins, and its owner is used', () => {
  const pi = { uid: 1000, gid: 1000 };
  const plan = planForRoot({
    ...base,
    folderGiven: true,
    defaultDir: '/home/pi/.local/share/axtime',
    ownerOf: ownersOf({ '/home/pi/.local/share/axtime': pi }),
  });
  assert.deepEqual(plan, { dataDir: '/home/pi/.local/share/axtime', switchTo: pi, problem: null });
});

test('no service installed: root keeps its own folder and stays root', () => {
  assert.deepEqual(planForRoot({ ...base, installedDir: null }), {
    dataDir: '/root/.local/share/axtime',
    switchTo: null,
    problem: null,
  });
});

test("a missing service folder is refused, not made as root's", () => {
  const plan = planForRoot({ ...base, ownerOf: () => null });
  assert.equal(plan.switchTo, null);
  assert.match(
    plan.problem ?? '',
    /\/var\/lib\/axtime is missing\. Run sudo axtime install-service/,
  );
  // A --data-dir folder that isn't there yet is the command's own business (restore makes it).
  assert.equal(planForRoot({ ...base, folderGiven: true, ownerOf: () => null }).problem, null);
});

test('other users, systems and commands are left alone', () => {
  const unchanged = { dataDir: base.defaultDir, switchTo: null, problem: null };
  assert.deepEqual(planForRoot({ ...base, uid: 1000 }), unchanged);
  assert.deepEqual(planForRoot({ ...base, platform: 'darwin' }), unchanged);
  // A source checkout reads its code from disk, maybe under a home folder axtime can't open.
  assert.deepEqual(planForRoot({ ...base, packaged: false }), unchanged);
  for (const command of ['start', 'install-service', 'uninstall-service', 'upgrade', 'replay']) {
    assert.deepEqual(planForRoot({ ...base, command }), unchanged, command);
  }
});

test('a user who cannot open the folder is told to use sudo', () => {
  const input = {
    platform: /** @type {NodeJS.Platform} */ ('linux'),
    uid: 1000,
    command: 'reset-password',
    dataDir: '/var/lib/axtime',
    argv: ['reset-password', 'chris smith', '--service'],
    canOpen: () => false,
  };
  assert.equal(
    cannotOpenNote(input),
    "This user can't open the data folder /var/lib/axtime. Run it with sudo instead:\n" +
      "  sudo axtime reset-password 'chris smith'",
  );
  assert.equal(cannotOpenNote({ ...input, canOpen: () => true }), null);
  assert.equal(cannotOpenNote({ ...input, uid: 0 }), null);
  assert.equal(cannotOpenNote({ ...input, command: 'start' }), null);
  assert.equal(cannotOpenNote({ ...input, platform: 'darwin' }), null);
});

test('folders and files the owner can read and write', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'axtime-owner-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, 'backup'));
  writeFileSync(path.join(dir, 'backup', 'members.json'), '[]');
  assert.equal(canReadFile(path.join(dir, 'backup')), true);
  assert.equal(canReadFile(path.join(dir, 'missing.zip')), true, 'the command says it is missing');
  assert.equal(canWriteTo(path.join(dir, 'new.axtbak')), true);
  assert.equal(canWriteTo(path.join(dir, 'no-folder', 'new.axtbak')), false);
  assert.equal(canWriteTo(path.join(dir, 'backup')), false, 'a folder is not a file');
  // Root reads anything, and Windows file modes don't stop reading.
  if (process.getuid?.() === 0 || process.platform === 'win32') return;
  chmodSync(path.join(dir, 'backup', 'members.json'), 0o000);
  assert.equal(canReadFile(path.join(dir, 'backup')), false);
});

test('a file the owner cannot reach is named, with how to copy it', () => {
  const input = {
    command: 'import-rm',
    rest: ['old backup.zip'],
    argv: ['--data-dir', 'old backup.zip', 'import-rm', 'old backup.zip', '--club', 'WAX'],
    fileIndex: 3,
    out: undefined,
    cwd: '/home/pi',
    user: 'axtime',
    canRead: () => false,
    canWriteTo: () => false,
  };
  assert.equal(
    fileProblem(input),
    "The user axtime can't read /home/pi/old backup.zip. Copy it where it can, then use the copy:\n" +
      "  sudo cp -r '/home/pi/old backup.zip' /var/tmp/ && sudo chown -R axtime: '/var/tmp/old backup.zip'\n" +
      "  sudo axtime --data-dir 'old backup.zip' import-rm '/var/tmp/old backup.zip' --club WAX",
  );
  assert.equal(fileProblem({ ...input, canRead: () => true }), null);
  assert.equal(
    fileProblem({ ...input, command: 'backup', rest: [], argv: ['backup'], out: 'b.axtbak' }),
    "The user axtime can't write /home/pi/b.axtbak. Leave out --out: the backup goes to the data folder's backups folder, and sudo cp can copy it from there.",
  );
  assert.equal(fileProblem({ ...input, command: 'backup', rest: [], out: undefined }), null);
  assert.equal(fileProblem({ ...input, command: 'doctor', rest: [] }), null);
});
