// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { settingsRepo } from '../../src/db/repos/settings.js';
import { runWriter } from '../../src/usb/writer.js';
import { testDb } from '../helpers/db.js';
import { tempDir } from '../helpers/tmp.js';

// The USB writer itself, in this process (the service tests run it as the helper process):
// how photo files share the drive with the database copy (phase-13 P13.6).

/**
 * @param {import('node:test').TestContext} t
 * @param {Parameters<typeof runWriter>[2]} deps
 * @param {number} photoCount
 */
function setup(t, deps, photoCount) {
  const db = testDb(t);
  settingsRepo(db).set('something', 1);
  const dataDir = tempDir(t);
  const folder = path.join(tempDir(t), 'AXtime Backup');
  mkdirSync(folder);
  const photos = path.join(dataDir, 'photos', '5');
  mkdirSync(photos, { recursive: true });
  for (let i = 0; i < photoCount; i++) {
    writeFileSync(path.join(photos, `0f8e6c2a-1b2c-4d5e-8f90-1234567890${10 + i}-d.jpg`), 'jpeg');
  }
  /** @type {any[]} */
  const messages = [];
  /** @type {((message: { type: string }) => void)[]} */
  const listeners = [];
  runWriter(
    {
      sourceFile: db.path,
      folder,
      installId: 'this-computer',
      installName: 'Laptop',
      uploadsDir: path.join(dataDir, 'uploads'),
      photosDir: path.join(dataDir, 'photos'),
      replaceForeign: false,
      passMs: 5,
    },
    {
      postMessage: (message) => messages.push(message),
      on: (_event, listener) => listeners.push(listener),
    },
    deps,
  );
  t.after(() => {
    for (const listener of listeners) listener({ type: 'stop' });
  });
  return { messages, onStick: path.join(folder, 'photos', '5') };
}

/** @param {() => boolean} ready @param {string} what */
async function until(ready, what) {
  const deadline = Date.now() + 10_000;
  while (!ready()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const roomy = () => ({ bavail: 2 ** 30, bsize: 4096 });

test('photos are copied a slice at a time, the database status sent between slices', async (t) => {
  // Each look at the clock is 1.5 s later: two photos per slice.
  let clock = 0;
  const { messages, onStick } = setup(t, { statfs: roomy, now: () => (clock += 1500) }, 5);
  await until(() => existsSync(onStick) && readdirSync(onStick).length === 5, 'every photo');
  const statuses = messages.filter((m) => m.type === 'status');
  assert.ok(statuses.length >= 3, `a status after each slice (${statuses.length})`);
  assert.ok(statuses[0].seq > 0, 'the database copy first');
  assert.equal(
    messages.some((m) => m.type === 'problem'),
    false,
  );
});

test('a drive too full for the photos keeps room for the database and says so', async (t) => {
  const { messages, onStick } = setup(t, { statfs: () => ({ bavail: 1000, bsize: 4096 }) }, 2);
  await until(() => messages.some((m) => m.type === 'problem'), 'the problem');
  const problem = messages.find((m) => m.type === 'problem');
  assert.equal(problem.code, 'full');
  assert.match(problem.message, /too full for the photos/);
  assert.deepEqual(existsSync(onStick) ? readdirSync(onStick) : [], []);
});
