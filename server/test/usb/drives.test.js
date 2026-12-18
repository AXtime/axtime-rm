// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  BACKUP_FOLDER,
  COPY_FILE,
  candidateMounts,
  checkFolderName,
  findDriveBackup,
  findUsbBackup,
  folderState,
  listDrives,
} from '../../src/usb/drives.js';
import { tempDir } from '../helpers/tmp.js';

test('drives under the extra roots are listed, with any backup already on them', async (t) => {
  const root = tempDir(t);
  mkdirSync(path.join(root, 'KINGSTON'));
  mkdirSync(path.join(root, 'AXTIME', BACKUP_FOLDER), { recursive: true });
  writeFileSync(path.join(root, 'AXTIME', BACKUP_FOLDER, COPY_FILE), '');
  writeFileSync(path.join(root, 'not-a-drive.txt'), '');
  const drives = await listDrives({
    env: { AXTIME_USB_ROOTS: root },
    systemMounts: false,
  });
  assert.deepEqual(
    drives.map((d) => [d.label, d.hasBackup]),
    [
      ['AXTIME', true],
      ['KINGSTON', false],
    ],
  );
  assert.ok(drives.every((d) => d.path.startsWith(root)));
  assert.equal(drives[0].backup?.folder, path.join(root, 'AXTIME', BACKUP_FOLDER));
});

test('a backup in a folder someone named is found, up to three folders down', async (t) => {
  const stick = tempDir(t);
  const named = path.join(stick, 'Club', 'Live backup');
  mkdirSync(path.join(named, 'uploads'), { recursive: true });
  writeFileSync(path.join(named, COPY_FILE), '');
  mkdirSync(path.join(stick, 'Photos', '2026'), { recursive: true });
  assert.equal((await findDriveBackup(stick))?.folder, named);
  // `axtime restore <drive>` finds it too.
  assert.deepEqual(await findUsbBackup(stick), {
    folder: named,
    dbFile: path.join(named, COPY_FILE),
  });

  // The newest wins: an old one in AXtime Backup must not hide today's.
  mkdirSync(path.join(stick, BACKUP_FOLDER));
  writeFileSync(path.join(stick, BACKUP_FOLDER, COPY_FILE), '');
  utimesSync(
    path.join(stick, BACKUP_FOLDER, COPY_FILE),
    new Date(2025, 5, 1),
    new Date(2025, 5, 1),
  );
  assert.equal((await findDriveBackup(stick))?.folder, named);
  assert.equal(
    /** @type {any} */ (await findUsbBackup(stick)).folder,
    named,
    'axtime restore <drive> too',
  );
  utimesSync(path.join(named, COPY_FILE), new Date(2024, 5, 1), new Date(2024, 5, 1));
  assert.equal((await findDriveBackup(stick))?.folder, path.join(stick, BACKUP_FOLDER));
  assert.equal(
    /** @type {any} */ (await findUsbBackup(stick)).folder,
    path.join(stick, BACKUP_FOLDER),
  );

  const deep = tempDir(t);
  const tooDeep = path.join(deep, 'a', 'b', 'c', 'd');
  mkdirSync(tooDeep, { recursive: true });
  writeFileSync(path.join(tooDeep, COPY_FILE), '');
  assert.equal(await findDriveBackup(deep), null);
});

test('folder names typed for a drive stay inside it, in names every OS can store', () => {
  assert.deepEqual(checkFolderName('AXtime Backup'), { segments: ['AXtime Backup'] });
  assert.deepEqual(checkFolderName(' Club / Live backup/ '), { segments: ['Club', 'Live backup'] });
  assert.deepEqual(checkFolderName('/Club\\2026'), { segments: ['Club', '2026'] });
  for (const bad of [
    '',
    '  /  ',
    '..',
    'Club/../..',
    'C:',
    'a?b',
    'name.',
    '.hidden',
    '$Backup',
    'a/b/c/d',
    'x\u0001',
  ]) {
    assert.ok('problem' in checkFolderName(bad), bad);
  }
});

test('only a new, empty or backup folder may be used (its photos and uploads are mirrored)', async (t) => {
  const dir = tempDir(t);
  assert.equal(await folderState(path.join(dir, 'new')), 'missing');
  mkdirSync(path.join(dir, 'empty'));
  writeFileSync(path.join(dir, 'empty', '.DS_Store'), '');
  assert.equal(await folderState(path.join(dir, 'empty')), 'empty');
  mkdirSync(path.join(dir, 'backup'));
  writeFileSync(path.join(dir, 'backup', COPY_FILE), '');
  assert.equal(await folderState(path.join(dir, 'backup')), 'backup');
  mkdirSync(path.join(dir, 'starting'));
  writeFileSync(path.join(dir, 'starting', 'manifest.json'), '{"installId":"x"}');
  assert.equal(await folderState(path.join(dir, 'starting')), 'backup');
  // A first copy that stopped part way: only the writer's own files.
  mkdirSync(path.join(dir, 'partial'));
  writeFileSync(path.join(dir, 'partial', 'README.txt'), 'This is a live copy of AXti.me data, …');
  writeFileSync(path.join(dir, 'partial', `${COPY_FILE}.tmp`), '');
  assert.equal(await folderState(path.join(dir, 'partial')), 'backup');
  mkdirSync(path.join(dir, 'readme-only'));
  writeFileSync(path.join(dir, 'readme-only', 'README.txt'), 'This is a live copy of AXti.me data');
  assert.equal(await folderState(path.join(dir, 'readme-only')), 'backup');
  mkdirSync(path.join(dir, 'someone-elses'));
  writeFileSync(path.join(dir, 'someone-elses', 'README.txt'), 'My notes');
  assert.equal(await folderState(path.join(dir, 'someone-elses')), 'other');
  mkdirSync(path.join(dir, 'other'));
  writeFileSync(path.join(dir, 'other', 'holiday.jpg'), '');
  assert.equal(await folderState(path.join(dir, 'other')), 'other');
  assert.equal(await folderState(path.join(dir, 'other', 'holiday.jpg')), 'not-folder');
});

test('Windows offers drive letters but never the system drive', async () => {
  const mounts = await candidateMounts('win32', { SystemDrive: 'C:' });
  assert.ok(!mounts.includes('C:\\'));
  assert.ok(mounts.every((m) => /^[D-Z]:\\$/.test(m)));
});

test('an empty folder where drives get mounted is not a drive', async (t) => {
  // A folder on this computer's own disk (an unmounted /mnt/usb) would put the "USB" backup on
  // the same disk as the data. On Linux, /mnt and /media hold such folders on most systems.
  const mounts = await candidateMounts('linux', {});
  const { statSync } = await import('node:fs');
  for (const dir of mounts) {
    assert.notEqual(statSync(dir).dev, statSync(path.dirname(dir)).dev, dir);
  }
  t.diagnostic(`mounted here: ${mounts.join(', ') || 'none'}`);
});
