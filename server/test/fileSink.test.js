// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { test } from 'node:test';
import { fileSink } from '../src/fileSink.js';

test('fileSink writes chunks queued while the file is still opening, in order', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'axtime-sink-'));
  try {
    const file = path.join(dir, 'out.bin');
    const sink = fileSink(file);
    for (let i = 0; i < 5; i++) sink.write(Buffer.alloc(1000, i));
    sink.end();
    await once(sink, 'finish');
    const bytes = readFileSync(file);
    assert.equal(bytes.length, 5000);
    assert.deepEqual([bytes[0], bytes[1999], bytes[4999]], [0, 1, 4]);

    await pipeline(Readable.from([Buffer.from('a'), Buffer.from('bc')]), fileSink(file));
    assert.equal(readFileSync(file, 'utf8'), 'abc');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fileSink passes on an error opening the file', async () => {
  await assert.rejects(
    pipeline(Readable.from([Buffer.from('x')]), fileSink('/nonexistent-dir/x/out.bin')),
    { code: 'ENOENT' },
  );
});

test('fileSink destroyed during a write closes the file only after that write, without throwing', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'axtime-sink-'));
  try {
    const sink = fileSink(path.join(dir, 'out.bin'));
    // Once the first write is back, the file is open.
    await new Promise((resolve) => sink.write(Buffer.alloc(1), resolve));
    const closed = new Promise((resolve) => sink.on('close', resolve));
    sink.on('error', () => {});
    sink.write(Buffer.alloc(4 * 1024 * 1024, 1));
    sink.destroy(new Error('cancelled'));
    await closed;
    assert.equal(sink.destroyed, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Inside the single executable, fs.createWriteStream crashes on Node 26.14 ("h.writev is not a
// function", see fileSink.js), and only a packaged build shows it. Keep it out of the server.
test('server code writes files with fileSink, not fs.createWriteStream', () => {
  const src = path.join(import.meta.dirname, '..', 'src');
  /** @type {string[]} */
  const found = [];
  (function walk(/** @type {string} */ dir) {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.js') && name !== 'fileSink.js') {
        if (/\bcreateWriteStream\b/.test(readFileSync(full, 'utf8'))) found.push(full);
      }
    }
  })(src);
  assert.deepEqual(found, []);
});
