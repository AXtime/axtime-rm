// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { writePhotoZip } from '../../src/services/photoZip.js';
import { tempDir } from '../helpers/tmp.js';

/**
 * A response that reads slowly: a tiny buffer, drained a little later, as a phone on weak Wi-Fi.
 * @returns {{ out: Writable, bytes: () => Uint8Array }}
 */
function slowReader() {
  /** @type {Buffer[]} */
  const chunks = [];
  const out = new Writable({
    highWaterMark: 1024,
    write(chunk, _enc, done) {
      chunks.push(chunk);
      setImmediate(done);
    },
  });
  return { out, bytes: () => new Uint8Array(Buffer.concat(chunks)) };
}

test('writes every file, leaves out missing ones, and waits for a slow reader', async (t) => {
  const dir = tempDir(t);
  /** @type {Record<string, Buffer>} */
  const want = {};
  const entries = [];
  for (let i = 0; i < 5; i++) {
    const data = randomBytes(200_000 + i);
    const file = path.join(dir, `${i}.jpg`);
    writeFileSync(file, data);
    want[`event-photos/photo-${i}.jpg`] = data;
    entries.push({ name: `event-photos/photo-${i}.jpg`, file, mtime: Date.UTC(2026, 5, 1) });
  }
  entries.splice(2, 0, { name: 'gone.jpg', file: path.join(dir, 'gone.jpg'), mtime: 0 });
  const empty = path.join(dir, 'empty.jpg');
  writeFileSync(empty, '');
  entries.push({ name: 'empty.jpg', file: empty, mtime: Date.UTC(2026, 5, 1) });
  want['empty.jpg'] = Buffer.alloc(0);

  const { out, bytes } = slowReader();
  assert.deepEqual(await writePhotoZip(entries, out), { files: 6, missing: 1 });
  const files = unzipSync(bytes());
  assert.deepEqual(Object.keys(files).sort(), Object.keys(want).sort());
  for (const [name, data] of Object.entries(want)) {
    assert.deepEqual(Buffer.from(files[name]), data, name);
  }
});

test('an empty list is an empty zip', async () => {
  const { out, bytes } = slowReader();
  assert.deepEqual(await writePhotoZip([], out), { files: 0, missing: 0 });
  assert.deepEqual(Object.keys(unzipSync(bytes())), []);
});

test('a reader that goes away stops the download', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'a.jpg');
  writeFileSync(file, randomBytes(500_000));
  const out = new Writable({
    highWaterMark: 1024,
    write(_chunk, _enc, done) {
      setImmediate(() => {
        out.destroy();
        done();
      });
    },
  });
  const entries = Array.from({ length: 4 }, (_, i) => ({ name: `${i}.jpg`, file, mtime: 0 }));
  await assert.rejects(writePhotoZip(entries, out));
});
