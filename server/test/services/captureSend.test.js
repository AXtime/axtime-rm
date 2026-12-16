// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import {
  CONSENT_TEXT,
  createCaptureSender,
  packCapture,
  sentFile,
  timerLabel,
} from '../../src/services/captureSend.js';
import { tempDir } from '../helpers/tmp.js';

const FILE = 'cap-20261216-010203-jacircuits-chrono.axtcap';
const HEADER = {
  format: 2,
  device: 'jacircuits-chrono',
  baud: 9600,
  splits: 0,
  capturedAt: '2026-12-16T01:02:03.000Z',
  console: { id: 'farmtek-polaris', brand: 'FarmTek', model: 'Polaris', mode: 'JAC Chrono' },
};

/** @param {import('node:test').TestContext} t @param {{ truth?: boolean }} [options] */
function folder(t, { truth = true } = {}) {
  const dir = tempDir(t);
  writeFileSync(path.join(dir, FILE), `${JSON.stringify(HEADER)}\n{"t":5,"b":"QTEK"}\n`);
  if (truth) {
    writeFileSync(path.join(dir, FILE.replace('.axtcap', '.truth.json')), '{"events":[]}\n');
    writeFileSync(path.join(dir, FILE.replace('.axtcap', '.report.json')), '{"steps":{}}\n');
  }
  return dir;
}

/**
 * A fetch that answers as live.axti.me would, and keeps what it was sent.
 * @param {{ status?: number, body?: unknown, fail?: boolean }} [answer]
 */
function fakeFetch({ status = 201, body = { receipt: 'CAP-7K3Q-M9XA' }, fail = false } = {}) {
  /** @type {{ url: string, init: any }[]} */
  const calls = [];
  const doFetch = /** @type {typeof fetch} */ (
    /** @type {unknown} */ (
      async (/** @type {string} */ url, /** @type {any} */ init) => {
        calls.push({ url, init });
        if (fail) throw new TypeError('fetch failed');
        return new Response(JSON.stringify(body), { status });
      }
    )
  );
  return { calls, doFetch };
}

test('the zip holds the capture, its truth and report, and a README with the terms', (t) => {
  const dir = folder(t);
  const files = unzipSync(packCapture(dir, FILE, { version: '3.0.0-test', now: 0 }));
  assert.deepEqual(Object.keys(files).sort(), [
    'README.txt',
    FILE,
    FILE.replace('.axtcap', '.report.json'),
    FILE.replace('.axtcap', '.truth.json'),
  ]);
  const readme = strFromU8(files['README.txt']);
  assert.match(readme, /RM 3\.0\.0-test/);
  assert.ok(readme.includes(CONSENT_TEXT));
  // Without a truth or report, just the capture.
  const bare = unzipSync(packCapture(folder(t, { truth: false }), FILE, { version: 'x', now: 0 }));
  assert.deepEqual(Object.keys(bare).sort(), ['README.txt', FILE]);
});

test('the timer label comes from the header', (t) => {
  const dir = folder(t);
  assert.equal(timerLabel(dir, FILE), 'FarmTek Polaris / JAC Chrono');
  assert.equal(timerLabel(dir, 'missing.axtcap'), '');
});

test('send posts the zip to live with the agreed headers and keeps the receipt', async (t) => {
  const dir = folder(t);
  const { calls, doFetch } = fakeFetch();
  const sender = createCaptureSender({
    dir,
    liveUrl: 'https://live.example/',
    enabled: true,
    version: '3.0.0-test',
    fetch: doFetch,
    clock: () => Date.UTC(2026, 11, 16, 2, 30),
  });
  assert.equal(sender.receipt(FILE), null);
  const receipt = await sender.send(FILE, { mode: 'guided', club: 'Bay Solo', note: 'café test' });
  assert.deepEqual(receipt, { id: 'CAP-7K3Q-M9XA', sentAt: '2026-12-16T02:30:00.000Z' });
  assert.equal(calls[0].url, 'https://live.example/api/v1/captures');
  const headers = calls[0].init.headers;
  assert.equal(headers['content-type'], 'application/zip');
  assert.equal(headers['x-capture-consent'], 'test-data');
  assert.equal(headers['x-capture-mode'], 'guided');
  assert.equal(decodeURIComponent(headers['x-capture-timer']), 'FarmTek Polaris / JAC Chrono');
  assert.equal(decodeURIComponent(headers['x-capture-note']), 'café test');
  assert.equal(headers['x-rm-version'], '3.0.0-test');
  // The body is the zip itself.
  assert.ok(unzipSync(new Uint8Array(calls[0].init.body))[FILE]);
  assert.deepEqual(sender.receipt(FILE), receipt);
  assert.match(readFileSync(path.join(dir, sentFile(FILE)), 'utf8'), /live\.example/);
});

test('the mode comes from the header, and long labels are cut by character', async (t) => {
  const dir = tempDir(t);
  const emoji = '🚦'.repeat(120);
  writeFileSync(
    path.join(dir, FILE),
    `${JSON.stringify({ ...HEADER, mode: 'guided', console: { brand: emoji } })}\n`,
  );
  const { calls, doFetch } = fakeFetch();
  const sender = createCaptureSender({
    dir,
    liveUrl: 'https://x',
    enabled: true,
    version: 'x',
    fetch: doFetch,
  });
  await sender.send(FILE, {});
  const headers = calls[0].init.headers;
  assert.equal(headers['x-capture-mode'], 'guided');
  assert.equal(Array.from(decodeURIComponent(headers['x-capture-timer'])).length, 100);
});

test('when live can’t take it, the message says to use the zip, and no receipt is kept', async (t) => {
  for (const [answer, message] of /** @type {const} */ ([
    [{ status: 404 }, /isn’t taking recordings yet/],
    [{ status: 408 }, /took too long/],
    [{ status: 413 }, /too big/],
    [{ status: 429 }, /Try again later/],
    [{ status: 503 }, /right now/],
    [{ status: 500 }, /error 500/],
    [{ fail: true }, /can’t be reached/],
    [{ body: { receipt: '../../etc' } }, /without a receipt/],
  ])) {
    const dir = folder(t);
    const { doFetch } = fakeFetch(answer);
    const sender = createCaptureSender({
      dir,
      liveUrl: 'https://live.example',
      enabled: true,
      version: 'x',
      fetch: doFetch,
    });
    await assert.rejects(sender.send(FILE, { mode: 'guided' }), message);
    assert.equal(existsSync(path.join(dir, sentFile(FILE))), false);
  }
  const off = createCaptureSender({
    dir: folder(t),
    liveUrl: 'https://x',
    enabled: false,
    version: 'x',
  });
  await assert.rejects(off.send(FILE, { mode: 'guided' }), /turned off/);
});
