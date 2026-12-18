// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { listPhotoFiles, photoDifference } from '../../src/services/photoCopy.js';
import { newNonce, signRequest } from '../../src/standby/crypto.js';
import { loadNode } from '../../src/standby/node.js';
import { apiClient } from '../helpers/client.js';
import { pairedComputers, until } from '../helpers/pair.js';

/** @param {string} root @param {string} relative @param {string} text */
function putPhoto(root, relative, text) {
  const file = path.join(root, ...relative.split('/'));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

test('photoDifference and listPhotoFiles: stored names only, fetch what is missing, remove the rest', () => {
  const a = `3/${randomUUID()}-d.jpg`;
  const b = `members/${randomUUID()}-o.jpg`;
  const c = `3/${randomUUID()}-t.jpg`;
  assert.deepEqual(photoDifference([a, b, '../../etc/passwd', '3/x.jpg'], [b, c]), {
    fetch: [a],
    remove: [c],
  });
  assert.deepEqual(listPhotoFiles(path.join(tmpdir(), `axtime-no-photos-${randomUUID()}`)), []);
});

test('photo files reach the backup computer, sealed, and go when the main computer removes them (P12.9c)', async (t) => {
  const { main, spare, mainDir, event, caughtUp } = await pairedComputers(t);
  await until(caughtUp, 'the first copy');
  const mainRoot = main.running.photoFiles.root;
  const spareRoot = spare.running.photoFiles.root;
  const kept = `${event.id}/${randomUUID()}-d.jpg`;
  const original = `members/${randomUUID()}-o.jpg`;
  putPhoto(mainRoot, kept, 'event photo bytes');
  putPhoto(mainRoot, original, 'original photo bytes');
  // Not a stored name: never offered.
  putPhoto(mainRoot, `${event.id}/notes.txt`, 'x');
  // On the backup computer only: removed.
  const stale = `${event.id}/${randomUUID()}-t.jpg`;
  putPhoto(spareRoot, stale, 'old');

  const copier = /** @type {any} */ (spare.running).photoCopier;
  const done = await copier.pass();
  assert.deepEqual(done, { fetched: 2, removed: 1, left: 0 });
  assert.equal(readFileSync(path.join(spareRoot, ...kept.split('/')), 'utf8'), 'event photo bytes');
  assert.equal(
    readFileSync(path.join(spareRoot, ...original.split('/')), 'utf8'),
    'original photo bytes',
  );
  assert.equal(existsSync(path.join(spareRoot, ...stale.split('/'))), false);
  assert.equal(existsSync(path.join(spareRoot, String(event.id), 'notes.txt')), false);

  // Unsigned requests for the list or a file are refused.
  const anyone = apiClient(main.url);
  assert.equal((await anyone.post('/replica/photos', {})).status, 401);
  assert.equal((await anyone.post('/replica/photo', { file: kept })).status, 401);
  // Signed by the backup computer, a name outside the photos folder is refused (400).
  const keys = /** @type {any} */ (loadNode(mainDir).keys);
  const body = JSON.stringify({ file: '../axtime.db' });
  const time = Date.now();
  const nonce = newNonce();
  const res = await fetch(`${main.url}/api/v1/replica/photo`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-AXTime-Time': String(time),
      'X-AXTime-Nonce': nonce,
      'X-AXTime-Signature': signRequest(keys.mac, {
        method: 'POST',
        path: '/api/v1/replica/photo',
        time,
        nonce,
        body,
      }),
    },
    body,
  });
  assert.equal(res.status, 400);
});
