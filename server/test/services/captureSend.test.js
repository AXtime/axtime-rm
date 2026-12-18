// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import {
  CAPTURES_EMAIL,
  CONSENT_TEXT,
  cannotSend,
  createCaptureSender,
  EVENT_CONSENT_TEXT,
  emailDraft,
  eventSentFile,
  packCapture,
  recordingSpan,
  sentFile,
  sliceRecording,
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
  const receipt = await sender.send(
    FILE,
    { mode: 'guided', club: 'Bay Solo', note: 'café test' },
    'club-key-1',
  );
  assert.deepEqual(receipt, { id: 'CAP-7K3Q-M9XA', sentAt: '2026-12-16T02:30:00.000Z' });
  assert.equal(calls[0].url, 'https://live.example/api/v1/captures');
  const headers = calls[0].init.headers;
  // Only an RM paired with the club sends: the club's key, as sync sends it.
  assert.equal(headers.authorization, 'Bearer club-key-1');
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
  await sender.send(FILE, {}, 'k');
  const headers = calls[0].init.headers;
  assert.equal(headers['x-capture-mode'], 'guided');
  assert.equal(Array.from(decodeURIComponent(headers['x-capture-timer'])).length, 100);
});

test('when live can’t take it, the message says to use the zip, and no receipt is kept', async (t) => {
  for (const [answer, message] of /** @type {const} */ ([
    [{ status: 404 }, /isn’t taking recordings yet/],
    [{ status: 408 }, /took too long/],
    [{ status: 413 }, /too big/],
    [{ status: 401 }, /didn’t accept this club’s key/],
    [{ status: 403 }, /email it/],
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
    await assert.rejects(sender.send(FILE, { mode: 'guided' }, 'k'), message);
    assert.equal(existsSync(path.join(dir, sentFile(FILE))), false);
  }
  const off = createCaptureSender({
    dir: folder(t),
    liveUrl: 'https://x',
    enabled: false,
    version: 'x',
  });
  await assert.rejects(off.send(FILE, { mode: 'guided' }, 'k'), /turned off/);
  // Without the club's key nothing is sent: the club downloads the zip and emails it.
  const { calls, doFetch } = fakeFetch();
  const unpaired = createCaptureSender({
    dir: folder(t),
    liveUrl: 'https://x',
    enabled: true,
    version: 'x',
    fetch: doFetch,
  });
  await assert.rejects(unpaired.send(FILE, { mode: 'guided' }, null), /captures@axti\.me/);
  assert.equal(calls.length, 0);
});

test('why a send can’t go, and the mail to send with the zip instead', () => {
  assert.equal(cannotSend(true, 'k'), null);
  assert.equal(cannotSend(true, null), 'not-paired');
  assert.equal(cannotSend(false, 'k'), 'off');
  const mail = emailDraft({
    what: 'timer test',
    file: 'cap-1.zip',
    timer: 'FarmTek Polaris',
    version: '3.0.0',
    consent: 'They may be used.',
  });
  assert.equal(mail.to, CAPTURES_EMAIL);
  assert.equal(CAPTURES_EMAIL, 'captures@axti.me');
  assert.match(mail.subject, /timer test: cap-1\.zip/);
  assert.match(mail.body, /attached: cap-1\.zip/);
  assert.match(mail.body, /Timer: FarmTek Polaris\nRM version: 3\.0\.0/);
  assert.match(mail.body, /They may be used\./);
});

const HW = 'hw-20261213-160000-jacircuits-chrono.axtcap';

/** @param {import('node:test').TestContext} t */
function eventFolder(t) {
  const dir = tempDir(t);
  const header = {
    device: 'jacircuits-chrono',
    baud: 9600,
    splits: 0,
    capturedAt: '2026-12-13T16:00:00.000Z',
    notes: '',
  };
  // The last line is cut off, as when the timer is still writing.
  writeFileSync(
    path.join(dir, HW),
    `${JSON.stringify(header)}\n{"t":5,"b":"QQ=="}\n{"t":90000,"b":"QQ=="}\n{"t":12`,
  );
  writeFileSync(path.join(dir, 'hw-broken.axtcap'), 'not a header\n');
  return dir;
}

test('a raw recording spans from its header to its last whole read', (t) => {
  const dir = eventFolder(t);
  const span = recordingSpan(dir, HW);
  assert.equal(span?.startMs, Date.parse('2026-12-13T16:00:00.000Z'));
  assert.equal(span?.endMs, Date.parse('2026-12-13T16:00:00.000Z') + 90_000);
  assert.equal(recordingSpan(dir, 'hw-broken.axtcap'), null);
  assert.equal(recordingSpan(dir, 'hw-missing.axtcap'), null);
});

test('an event day zips its recordings and draft truth, and sends as event-day', async (t) => {
  const dir = eventFolder(t);
  const { calls, doFetch } = fakeFetch();
  const sender = createCaptureSender({
    dir,
    liveUrl: 'https://live.example/',
    enabled: true,
    version: '3.0.0-test',
    fetch: doFetch,
    clock: () => 0,
  });
  const start = Date.parse('2026-12-13T16:00:00.000Z');
  const day = {
    files: [HW],
    window: { from: start, to: start + 60_000 },
    truth: { format: 'axtime-event-day', runs: [] },
  };
  const files = unzipSync(sender.packEvent(day));
  assert.deepEqual(Object.keys(files).sort(), ['README.txt', 'event-day.truth.json', HW]);
  assert.match(strFromU8(files['README.txt']), new RegExp(EVENT_CONSENT_TEXT.slice(0, 40)));
  assert.equal(JSON.parse(strFromU8(files['event-day.truth.json'])).format, 'axtime-event-day');
  // Cut to the event: the read 90 s in is outside it.
  assert.equal(strFromU8(files[HW]).trim().split('\n').length, 2);

  assert.equal(sender.eventReceipt(7), null);
  const receipt = await sender.sendEvent(7, day, { club: 'Bay Solo' }, 'k');
  assert.equal(receipt.id, 'CAP-7K3Q-M9XA');
  assert.equal(calls[0].url, 'https://live.example/api/v1/captures');
  assert.equal(calls[0].init.headers['x-capture-mode'], 'event-day');
  assert.equal(calls[0].init.headers['x-capture-timer'], 'jacircuits-chrono');
  assert.equal(calls[0].init.headers['x-capture-club'], 'Bay%20Solo');
  assert.ok(existsSync(path.join(dir, eventSentFile(7))));
  assert.equal(sender.eventReceipt(7)?.id, 'CAP-7K3Q-M9XA');

  await assert.rejects(
    sender.sendEvent(8, { files: [], window: day.window, truth: {} }, {}, 'k'),
    /no timer recordings/,
  );
  assert.equal(calls.length, 1);
});

test('a recording cut to an event keeps only its reads, timed from the new start', () => {
  const header = { device: 'tlink-direct', baud: 9600, capturedAt: '2026-12-12T08:00:00.000Z' };
  const start = Date.parse(header.capturedAt);
  const day = 86_400_000;
  const text = [
    JSON.stringify(header),
    '{"t":1000,"b":"QQ=="}', // the day before, maybe another club's event
    `{"t":${day + 5000},"b":"Qg=="}`,
    `{"t":${day + 9000},"b":"Qw=="}`,
    `{"t":${day + 99000},"b":"RA=="}`, // after the event
    '{"t":12',
  ].join('\n');
  const cut = sliceRecording(text, 'hw-a.axtcap', { from: start + day, to: start + day + 10_000 });
  const lines = cut
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(lines[0].capturedAt, '2026-12-13T08:00:00.000Z');
  assert.equal(lines[0].slicedFrom, 'hw-a.axtcap');
  assert.equal(lines[0].device, 'tlink-direct');
  assert.deepEqual(lines.slice(1), [
    { t: 5000, b: 'Qg==' },
    { t: 9000, b: 'Qw==' },
  ]);
  // A window starting before the recording keeps its own start.
  const whole = sliceRecording(text, 'hw-a.axtcap', { from: 0, to: start + 2000 });
  assert.equal(JSON.parse(whole.split('\n')[0]).capturedAt, header.capturedAt);
  assert.equal(whole.trim().split('\n').length, 2);
});
