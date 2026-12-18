// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cannotOpenNote, fileProblem, planForRoot } from '../../src/cli/runAsOwner.js';

const axtime = { uid: 999, gid: 998 };
const root = { uid: 0, gid: 0 };
/** @param {Record<string, { uid: number, gid: number }>} owners */
const ownersOf = (owners) => (/** @type {string} */ dir) => owners[dir] ?? null;

const base = {
  platform: /** @type {NodeJS.Platform} */ ('linux'),
  uid: 0,
  command: 'doctor',
  folderGiven: false,
  installedDir: '/var/lib/axtime',
  defaultDir: '/root/.local/share/axtime',
  ownerOf: ownersOf({ '/var/lib/axtime': axtime, '/root/.local/share/axtime': root }),
};

test('sudo axtime doctor uses the service folder, as its owner', () => {
  assert.deepEqual(planForRoot(base), { dataDir: '/var/lib/axtime', switchTo: axtime });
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
  assert.deepEqual(plan, { dataDir: '/home/pi/.local/share/axtime', switchTo: pi });
});

test('no service installed: root keeps its own folder and stays root', () => {
  assert.deepEqual(planForRoot({ ...base, installedDir: null }), {
    dataDir: '/root/.local/share/axtime',
    switchTo: null,
  });
  // A folder that isn't there yet has no owner to become.
  assert.deepEqual(planForRoot({ ...base, ownerOf: () => null }), {
    dataDir: '/var/lib/axtime',
    switchTo: null,
  });
});

test('other users, systems and commands are left alone', () => {
  const unchanged = { dataDir: base.defaultDir, switchTo: null };
  assert.deepEqual(planForRoot({ ...base, uid: 1000 }), unchanged);
  assert.deepEqual(planForRoot({ ...base, platform: 'darwin' }), unchanged);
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

test('a file the owner cannot reach is named, with how to copy it', () => {
  const input = {
    command: 'import-rm',
    rest: ['old backup.zip'],
    argv: ['import-rm', 'old backup.zip', '--club', 'WAX'],
    out: undefined,
    cwd: '/home/pi',
    user: 'axtime',
    canRead: () => false,
    canWriteIn: () => false,
  };
  assert.equal(
    fileProblem(input),
    "The user axtime can't read /home/pi/old backup.zip. Copy it where it can, then use the copy:\n" +
      "  sudo cp -r '/home/pi/old backup.zip' /var/tmp/ && sudo chown -R axtime: '/var/tmp/old backup.zip'\n" +
      "  sudo axtime import-rm '/var/tmp/old backup.zip' --club WAX",
  );
  assert.equal(fileProblem({ ...input, canRead: () => true }), null);
  assert.equal(
    fileProblem({ ...input, command: 'backup', rest: [], argv: ['backup'], out: 'b.axtbak' }),
    "The user axtime can't write in /home/pi. Leave out --out: the backup goes to the data folder's backups folder, and sudo cp can copy it from there.",
  );
  assert.equal(fileProblem({ ...input, command: 'backup', rest: [], out: undefined }), null);
  assert.equal(fileProblem({ ...input, command: 'doctor', rest: [] }), null);
});
