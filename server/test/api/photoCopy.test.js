// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  createPhotoCopier,
  listPhotoFiles,
  photoDifference,
} from '../../src/services/photoCopy.js';
import { createPhotoFiles } from '../../src/services/photos.js';
import { newNonce, proofOf, seal, signRequest } from '../../src/standby/crypto.js';
import { loadNode } from '../../src/standby/node.js';
import { apiClient } from '../helpers/client.js';
import { pairedComputers, until } from '../helpers/pair.js';
import { tempDir } from '../helpers/tmp.js';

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

  // The pair's proof (P12.9c): refused unsigned or malformed, answered when signed.
  assert.equal((await anyone.post('/replica/prove', { challenge: 'x' })).status, 400);
  const challenge = newNonce();
  assert.equal((await anyone.post('/replica/prove', { challenge })).status, 401);
  const proveBody = JSON.stringify({ challenge });
  const proveNonce = newNonce();
  const proved = await fetch(`${main.url}/api/v1/replica/prove`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-AXTime-Time': String(time),
      'X-AXTime-Nonce': proveNonce,
      'X-AXTime-Signature': signRequest(keys.mac, {
        method: 'POST',
        path: '/api/v1/replica/prove',
        time,
        nonce: proveNonce,
        body: proveBody,
      }),
    },
    body: proveBody,
  });
  assert.equal(proved.status, 200);
  assert.equal(/** @type {any} */ (await proved.json()).proof, proofOf(keys.mac, challenge));
});

test('photo copier: an odd answer changes nothing, and one file that fails doesn\u2019t stop the rest', async (t) => {
  const photoFiles = createPhotoFiles({ dataDir: tempDir(t) });
  const mine = `3/${randomUUID()}-d.jpg`;
  putPhoto(photoFiles.root, mine, 'mine');
  const key = Buffer.alloc(32, 7).toString('base64url');
  const bad = `3/${randomUUID()}-o.jpg`;
  const good = `3/${randomUUID()}-t.jpg`;
  /** @type {any} */
  let list = { files: null };
  const copier = createPhotoCopier({
    photoFiles,
    key: () => key,
    inSync: () => true,
    post: async (route, body) => {
      if (route === '/replica/photos') return list;
      if (/** @type {any} */ (body).file === bad) throw new Error('timed out');
      return { sealed: seal(key, Buffer.from('good bytes')).toString('base64') };
    },
  });
  assert.deepEqual(await copier.pass(), { fetched: 0, removed: 0, left: 0 });
  assert.ok(existsSync(path.join(photoFiles.root, ...mine.split('/'))), 'kept');
  list = { files: [bad, good] };
  assert.deepEqual(await copier.pass(), { fetched: 1, removed: 1, left: 0 });
  assert.equal(readFileSync(path.join(photoFiles.root, ...good.split('/')), 'utf8'), 'good bytes');
});

test('stopping the photo copier ends a photo request under way at once (a takeover waits on it)', async (t) => {
  const photoFiles = createPhotoFiles({ dataDir: tempDir(t) });
  const key = Buffer.alloc(32, 7).toString('base64url');
  const file = `3/${randomUUID()}-o.jpg`;
  let asked = false;
  const copier = createPhotoCopier({
    photoFiles,
    key: () => key,
    inSync: () => true,
    post: (route, _body, { signal }) => {
      if (route === '/replica/photos') return Promise.resolve({ files: [file] });
      asked = true;
      // A large photo on weak Wi-Fi: only the signal ends it.
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    },
  });
  copier.start();
  await until(() => asked, 'the photo request');
  const started = Date.now();
  await copier.stop();
  assert.ok(Date.now() - started < 1000, 'stopped without waiting for the request');
  assert.equal(copier.copied(), 0);
});
