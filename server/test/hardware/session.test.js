// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseCapture } from '../../src/hardware/capture.js';
import {
  createCaptureSessions,
  sessionFileName,
  toHex,
  toText,
} from '../../src/hardware/session.js';
import { tempDir } from '../helpers/tmp.js';

function fakePort() {
  const port =
    /** @type {EventEmitter & { closed: boolean, close: () => Promise<void>, written: number[][], write: (bytes: Uint8Array) => Promise<void> }} */ (
      new EventEmitter()
    );
  port.closed = false;
  port.close = async () => {
    port.closed = true;
  };
  port.written = [];
  port.write = async (bytes) => {
    port.written.push([...bytes]);
  };
  return port;
}

/** Timers the test fires by hand. */
function fakeTimers() {
  /** @type {{ fn: () => void | Promise<void>, id: number }[]} */
  const pending = [];
  let id = 0;
  return {
    pending,
    setTimer: (/** @type {() => void} */ fn) => {
      pending.push({ fn, id: ++id });
      return id;
    },
    clearTimer: (/** @type {number} */ handle) => {
      const i = pending.findIndex((p) => p.id === handle);
      if (i !== -1) pending.splice(i, 1);
    },
    async fire() {
      const next = pending.shift();
      await next?.fn();
    },
  };
}

const bytes = (/** @type {string} */ s) => new Uint8Array(Buffer.from(s, 'latin1'));

/**
 * @param {import('node:test').TestContext} t
 * @param {object} [options]
 * @param {(path: string, options?: { baudRate?: number }) => Promise<any>} [options.openPort]
 * @param {any} [options.hardware]
 * @param {(dir: string) => string} [options.folder] the captures folder, from a fresh temp folder
 */
function setup(t, { openPort, hardware, folder = (d) => d } = {}) {
  const dir = folder(tempDir(t));
  let now = Date.UTC(2026, 11, 16, 1, 2, 3);
  const timers = fakeTimers();
  /** @type {ReturnType<typeof fakePort>[]} */
  const opened = [];
  /** @type {{ path: string, options?: { baudRate?: number } }[]} */
  const calls = [];
  const sessions = createCaptureSessions({
    dir,
    version: '3.0.0-test',
    clock: () => now,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    host: { platform: 'linux', arch: 'arm64' },
    hardware,
    openPort:
      openPort ??
      (async (p, o) => {
        calls.push({ path: p, options: o });
        const port = fakePort();
        opened.push(port);
        return port;
      }),
  });
  return {
    dir,
    sessions,
    timers,
    opened,
    calls,
    tick: (/** @type {number} */ ms) => {
      now += ms;
    },
  };
}

test('hex and text views of the bytes', () => {
  assert.equal(toHex(new Uint8Array([0, 15, 255])), '00 0f ff');
  assert.equal(toText(bytes('A1\r\n\x80')), 'A1␍␊·');
});

test('records the bytes, decodes them, and keeps markers and writes in the file', async (t) => {
  const { dir, sessions, opened, calls, tick } = setup(t);
  const started = await sessions.start({
    port: '/dev/ttyUSB0',
    device: 'jacircuits-chrono',
    baud: 9600,
    notes: 'practice day',
    console: { brand: 'JA Circuits' },
    usb: { path: '/dev/ttyUSB0', vendorId: '0403', productId: '6001', serialNumber: 'SECRET' },
  });
  assert.equal(calls[0].options?.baudRate, 9600);
  assert.equal(started.file, 'cap-20261216-010203-jacircuits-chrono.axtcap');
  tick(100);
  opened[0].emit('data', Buffer.from('A123456\r\n', 'latin1'));
  tick(50);
  sessions.mark({ kind: 'note', text: 'broke the start eye' });
  tick(10_000);
  // A finish split over two reads, as serial ports do.
  opened[0].emit('data', Buffer.from('B1334', 'latin1'));
  opened[0].emit('data', Buffer.from('56\r\n', 'latin1'));
  await sessions.write(new Uint8Array([0x80, 13, 10]));

  const status = sessions.status();
  assert.equal(status.active, true);
  assert.equal(status.session?.counts.bytes, 9 + 5 + 4);
  const finish = status.entries.find((e) => e.kind === 'message' && e.message.kind === 'finish');
  assert.ok(finish && finish.kind === 'message');
  assert.deepEqual(
    finish.events.map((e) => (e.type === 'finish' ? e.rawMs : e.type)),
    [10_000],
  );
  // Only what came after a given entry.
  const since = status.entries[2].seq;
  assert.ok(sessions.status(since).entries.every((e) => e.seq > since));

  const summary = await sessions.stop();
  assert.equal(opened[0].closed, true);
  assert.equal(summary?.counts.markers, 1);
  assert.equal(sessions.status().active, false);
  assert.equal(sessions.status().session?.file, started.file);

  const capture = parseCapture(readFileSync(path.join(dir, started.file), 'utf8'));
  assert.equal(capture.header.format, 2);
  assert.equal(capture.header.kit, '3.0.0-test');
  assert.equal(capture.header.os, 'linux');
  assert.deepEqual(capture.header.usb, {
    path: '/dev/ttyUSB0',
    vendorId: '0403',
    productId: '6001',
  });
  assert.doesNotMatch(readFileSync(path.join(dir, started.file), 'utf8'), /SECRET/);
  assert.deepEqual(
    capture.chunks.map((c) => c.t),
    [100, 10_150, 10_150],
  );
  assert.deepEqual(
    capture.markers.map((m) => m.marker.kind),
    ['port', 'note'],
  );
  assert.deepEqual(
    capture.writes.map((w) => [...w.bytes]),
    [[0x80, 13, 10]],
  );
  assert.deepEqual(opened[0].written, [[0x80, 13, 10]]);
});

test('without a timer type the bytes are recorded but not decoded', async (t) => {
  const { dir, sessions, opened } = setup(t);
  const { file } = await sessions.start({ port: 'COM3', device: null });
  assert.match(file, /-raw\.axtcap$/);
  opened[0].emit('data', Buffer.from('hello\r', 'latin1'));
  const kinds = sessions.status().entries.map((e) => e.kind);
  assert.deepEqual(kinds, ['port', 'read']);
  await sessions.stop();
  assert.equal(
    parseCapture(readFileSync(path.join(dir, file), 'utf8'), { allowRaw: true }).chunks.length,
    1,
  );
});

test('an unplugged port is opened again, and the file says when', async (t) => {
  const { dir, sessions, opened, timers } = setup(t);
  const { file } = await sessions.start({ port: '/dev/ttyUSB0', device: 'tlink-direct' });
  opened[0].emit('close');
  assert.equal(sessions.status().session?.connected, false);
  await timers.fire();
  assert.equal(opened.length, 2);
  assert.equal(sessions.status().session?.connected, true);
  // Bytes from the old port after the replug are ignored.
  opened[0].emit('data', Buffer.from('X', 'latin1'));
  opened[1].emit('data', Buffer.from('Y', 'latin1'));
  await sessions.stop();
  const capture = parseCapture(readFileSync(path.join(dir, file), 'utf8'));
  assert.deepEqual(
    capture.markers.map((m) => m.marker.state),
    ['open', 'closed', 'open'],
  );
  assert.deepEqual(
    capture.chunks.map((c) => Buffer.from(c.bytes).toString()),
    ['Y'],
  );
});

test('a port that will not open leaves no file and says why', async (t) => {
  const { dir, sessions } = setup(t, {
    openPort: async () => {
      throw new Error('Error: No such file or directory, cannot open /dev/ttyUSB9');
    },
  });
  await assert.rejects(sessions.start({ port: '/dev/ttyUSB9', device: null }), (err) => {
    assert.equal(/** @type {any} */ (err).code, 'port');
    assert.match(/** @type {Error} */ (err).message, /was not found/);
    return true;
  });
  assert.equal(sessions.active, false);
  assert.equal(existsSync(path.join(dir, sessionFileName(dir, 0, null))), false);
});

test('one at a time; marks and writes need a running session', async (t) => {
  const { sessions } = setup(t);
  assert.throws(() => sessions.mark({ kind: 'note', text: 'x' }), /No recording/);
  await assert.rejects(sessions.write(new Uint8Array([1])), /No recording/);
  await sessions.start({ port: 'COM3', device: null });
  await assert.rejects(sessions.start({ port: 'COM4', device: null }), /already running/);
  await sessions.stop();
  assert.equal(await sessions.stop(), sessions.status().session);
});

test('borrows the port from timing, and refuses while cars are on course', async (t) => {
  let onCourse = 1;
  let state = 'connected';
  /** @type {string[]} */
  const calls = [];
  const hardware = {
    status: () => /** @type {any} */ ({ state, onCourse, settings: { enabled: true } }),
    stop: async () => {
      calls.push('stop');
      state = 'stopped';
    },
    start: async () => {
      calls.push('start');
      state = 'connected';
    },
  };
  const { sessions } = setup(t, { hardware });
  await assert.rejects(sessions.start({ port: 'COM3', device: null }), /cars on course/);
  onCourse = 0;
  const started = await sessions.start({ port: 'COM3', device: null });
  assert.equal(started.pausedTiming, true);
  assert.deepEqual(calls, ['stop']);
  await sessions.stop();
  assert.deepEqual(calls, ['stop', 'start']);
});

test('names taken in the same second get a number', (t) => {
  const dir = tempDir(t);
  const ms = Date.UTC(2026, 0, 2, 3, 4, 5);
  assert.equal(sessionFileName(dir, ms, null), 'cap-20260102-030405-raw.axtcap');
  writeFileSync(path.join(dir, 'cap-20260102-030405-raw.axtcap'), '');
  writeFileSync(path.join(dir, 'cap-20260102-030405-raw-2.axtcap'), '');
  assert.equal(sessionFileName(dir, ms, null), 'cap-20260102-030405-raw-3.axtcap');
});

test('a guided step is judged when it ends, and stop writes the draft truth and report', async (t) => {
  const { dir, sessions, opened, tick } = setup(t);
  const started = await sessions.start({
    port: '/dev/ttyUSB0',
    device: 'jacircuits-chrono',
    mode: 'guided',
    console: { id: 'farmtek-polaris', modeId: 'jac-chrono', brand: 'FarmTek' },
  });
  tick(1_000);
  assert.deepEqual(
    sessions.mark({ kind: 'step', phase: 'begin', script: 'basics', step: 'one-car' }),
    {
      t: 1_000,
    },
  );
  assert.deepEqual(sessions.status().step, { script: 'basics', step: 'one-car', t: 1_000 });
  tick(1_000);
  opened[0].emit('data', Buffer.from('A100000\r\n', 'latin1'));
  assert.deepEqual(sessions.status().clock, { stamp: '100000', t: 2_000 });
  tick(45_223);
  opened[0].emit('data', Buffer.from('B145223\r\n', 'latin1'));
  tick(1_000);
  const ended = sessions.mark({
    kind: 'step',
    phase: 'end',
    script: 'basics',
    step: 'one-car',
    outcome: 'done',
  });
  assert.equal(ended.result?.verdict, 'matched');
  assert.equal(sessions.status().step, null);

  // A button from the catalogue that sends nothing.
  sessions.mark({
    kind: 'step',
    phase: 'begin',
    script: 'buttons',
    step: 'horn',
    button: { id: 'horn', label: 'Horn' },
  });
  tick(5_000);
  const horn = sessions.mark({
    kind: 'step',
    phase: 'end',
    script: 'buttons',
    step: 'horn',
    outcome: 'done',
  });
  assert.equal(horn.result?.button?.outcome, 'none');
  assert.deepEqual(
    sessions.status().steps.map((s) => s.verdict),
    ['matched', 'recorded'],
  );

  // Steps the test doesn't have, and an end with no begin.
  assert.throws(
    () => sessions.mark({ kind: 'step', phase: 'begin', script: 'basics', step: 'nope' }),
    (err) => /** @type {any} */ (err).code === 'validation',
  );
  // A step the timer can't do: this one has no split eyes.
  assert.throws(
    () => sessions.mark({ kind: 'step', phase: 'begin', script: 'splits', step: 'every-split' }),
    (err) => /** @type {any} */ (err).code === 'validation',
  );
  assert.throws(
    () => sessions.mark({ kind: 'step', phase: 'begin', script: 'buttons', step: 'not-a-key' }),
    (err) => /** @type {any} */ (err).code === 'validation',
  );
  assert.throws(
    () =>
      sessions.mark({
        kind: 'step',
        phase: 'end',
        script: 'basics',
        step: 'idle',
        outcome: 'done',
      }),
    (err) => /** @type {any} */ (err).code === 'conflict',
  );

  const summary = await sessions.stop();
  const stem = started.file.replace(/\.axtcap$/, '');
  assert.deepEqual(summary?.files, {
    truth: `${stem}.truth.json`,
    report: `${stem}.report.json`,
  });
  const truth = JSON.parse(readFileSync(path.join(dir, `${stem}.truth.json`), 'utf8'));
  assert.deepEqual(truth.events, [
    { type: 'start' },
    { type: 'finish', rawMs: 45_223, splits: [] },
  ]);
  assert.deepEqual(
    truth.steps.map((/** @type {any} */ s) => [s.step, s.verdict]),
    [
      ['one-car', 'matched'],
      ['horn', 'recorded'],
    ],
  );
  assert.equal(truth.console.id, 'farmtek-polaris');
  const report = JSON.parse(readFileSync(path.join(dir, `${stem}.report.json`), 'utf8'));
  assert.deepEqual(report.steps, { matched: 1, mismatch: 0, recorded: 1, skipped: 0 });
  // The page still shows the steps after the recording stops.
  assert.equal(sessions.status().steps.length, 2);
});

test('without a timer type only the report is written', async (t) => {
  const { dir, sessions, opened } = setup(t);
  const started = await sessions.start({ port: '/dev/ttyUSB0', device: null });
  opened[0].emit('data', Buffer.from('hi\r\n', 'latin1'));
  const summary = await sessions.stop();
  assert.deepEqual(summary?.files, { report: started.file.replace(/\.axtcap$/, '.report.json') });
  assert.ok(!existsSync(path.join(dir, started.file.replace(/\.axtcap$/, '.truth.json'))));
});

/** A fake hardware manager that has the port, and the calls made to it. */
function fakeHardware() {
  /** @type {string[]} */
  const calls = [];
  let state = 'connected';
  return {
    calls,
    status: () => /** @type {any} */ ({ state, onCourse: 0, settings: { enabled: true } }),
    stop: async () => {
      calls.push('stop');
      state = 'stopped';
    },
    start: async () => {
      calls.push('start');
      state = 'connected';
    },
  };
}

test('a second start while the first is still opening the port is refused', async (t) => {
  const hardware = fakeHardware();
  const { sessions } = setup(t, { hardware });
  const first = sessions.start({ port: 'COM3', device: null });
  assert.equal(sessions.active, true);
  await assert.rejects(sessions.start({ port: 'COM4', device: null }), /already running/);
  await first;
  await sessions.stop();
  assert.deepEqual(hardware.calls, ['stop', 'start']);
});

test('a start that fails after timing stopped gives timing its port back', async (t) => {
  const hardware = fakeHardware();
  // The captures folder can't be made: a file has its name.
  const { sessions } = setup(t, {
    hardware,
    folder: (d) => {
      writeFileSync(path.join(d, 'captures'), '');
      return path.join(d, 'captures');
    },
  });
  await assert.rejects(sessions.start({ port: 'COM3', device: null }), /Can’t record/);
  assert.equal(sessions.active, false);
  assert.deepEqual(hardware.calls, ['stop', 'start']);
});

test('when the file can no longer be written, the recording ends and timing comes back', async (t) => {
  const hardware = fakeHardware();
  const { dir, sessions, opened } = setup(t, { hardware });
  const started = await sessions.start({ port: 'COM3', device: null });
  // The disk goes away: the file becomes a folder.
  const { rmSync, mkdirSync } = await import('node:fs');
  rmSync(path.join(dir, started.file));
  mkdirSync(path.join(dir, started.file));
  assert.doesNotThrow(() => opened[0].emit('data', Buffer.from('A1\r\n', 'latin1')));
  await new Promise((resolve) => setImmediate(resolve));
  const status = sessions.status();
  assert.equal(status.active, false);
  assert.match(status.session?.error ?? '', /can’t be written/);
  assert.deepEqual(hardware.calls, ['stop', 'start']);
  // What came in before the end is still there for the page's last poll.
  assert.ok(status.entries.some((e) => e.kind === 'port' && e.state === 'closed'));
});

test('a scoreboard step sends its time as it begins and records the bytes in the file', async (t) => {
  const { dir, sessions, opened, tick } = setup(t);
  const started = await sessions.start({
    port: '/dev/ttyUSB0',
    device: 'tlink-direct',
    mode: 'guided',
    scoreboard: true,
  });
  tick(1_000);
  sessions.mark({ kind: 'step', phase: 'begin', script: 'scoreboard', step: 'short-time-zeros' });
  // 45.123 → 0x80, the digits last to first, the digit 0 in the empty place, CR LF.
  const sent = [0x80, ...Buffer.from('32154', 'latin1'), 48, 13, 10];
  assert.deepEqual(opened[0].written, [sent]);
  const write = sessions.status().entries.find((e) => e.kind === 'write');
  assert.equal(write?.t, 1_000);
  tick(1_000);
  sessions.mark({
    kind: 'step',
    phase: 'end',
    script: 'scoreboard',
    step: 'short-time-zeros',
    outcome: 'done',
  });
  const read = sessions.mark({
    kind: 'display',
    script: 'scoreboard',
    step: 'short-time-zeros',
    ms: 45_123,
  });
  assert.deepEqual(read.result?.scoreboard, {
    sentMs: 45_123,
    padByte: 48,
    shownMs: 45_123,
    agree: true,
  });
  // Other steps send nothing.
  sessions.mark({ kind: 'step', phase: 'begin', script: 'basics', step: 'one-car' });
  assert.equal(opened[0].written.length, 1);
  await sessions.stop();
  const capture = parseCapture(readFileSync(path.join(dir, started.file), 'utf8'));
  assert.equal(/** @type {any} */ (capture.header).scoreboard, true);
  assert.deepEqual(
    capture.writes.map((w) => ({ t: w.t, bytes: [...w.bytes] })),
    [{ t: 1_000, bytes: sent }],
  );
});

test('a scoreboard step can’t begin while the port is unplugged, and a failed send is noted', async (t) => {
  const { sessions, opened, tick } = setup(t);
  await sessions.start({
    port: '/dev/ttyUSB0',
    device: 'tlink-direct',
    mode: 'guided',
    scoreboard: true,
  });
  opened[0].write = async () => {
    throw new Error('write EIO');
  };
  sessions.mark({ kind: 'step', phase: 'begin', script: 'scoreboard', step: 'long-time' });
  await new Promise((resolve) => setImmediate(resolve));
  const note = sessions
    .status()
    .entries.find((e) => e.kind === 'marker' && e.marker.kind === 'note');
  assert.match(String(note?.kind === 'marker' && note.marker.text), /scoreboard: write EIO/);

  tick(1_000);
  opened[0].emit('close');
  assert.equal(sessions.status().session?.connected, false);
  assert.throws(
    () => sessions.mark({ kind: 'step', phase: 'begin', script: 'scoreboard', step: 'short-time' }),
    /port is not open/,
  );
});

test('without a scoreboard said to be wired, its steps can’t begin and nothing is sent', async (t) => {
  const { sessions, opened } = setup(t);
  await sessions.start({ port: '/dev/ttyUSB0', device: 'tlink-direct', mode: 'guided' });
  assert.throws(
    () => sessions.mark({ kind: 'step', phase: 'begin', script: 'scoreboard', step: 'long-time' }),
    /no such step/,
  );
  assert.deepEqual(opened[0].written, []);
});
