// SPDX-License-Identifier: AGPL-3.0-only

// Capture sessions (P5.9, the timer capture kit): open a serial port, write every byte it sends
// to a format 2 `.axtcap` file with the person's markers between them, and keep a short list of
// what arrived (bytes, and what RM decoded from them) for the live view and the guided test.
//
// One session at a time. If the timing hardware has the port, the session borrows it: timing
// stops for the session (refused while the timer has cars on course) and starts again after.
// An unplugged port is opened again every second until the session ends, so unplugging and
// replugging the timer is something a capture can record.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { findConsole } from '../domain/captureKit/consoles.js';
import {
  BUTTON_SCRIPT,
  buildReport,
  buildTruth,
  judgeCapture,
  RECORD_BUTTON,
} from '../domain/captureKit/judge.js';
import { findStep, scriptsFor } from '../domain/captureKit/scripts.js';
import { CAPTURE_FORMAT, captureLine, parseCapture } from './capture.js';
import { encodeTime } from './display/ra6x80.js';
import { emptyFramer } from './framing.js';
import { decodeChunk } from './parsers/index.js';
import { openErrorHelp, openPort as openSerialPort } from './ports.js';
import { decodeTimeline } from './timeline.js';
import { applyMessage, createTimer } from './timer.js';

/** @typedef {import('./framing.js').Device} Device */
/** @typedef {import('./ports.js').PortLike} PortLike */
/** @typedef {import('./capture.js').CaptureMarker} CaptureMarker */
/** @typedef {import('../domain/captureKit/judge.js').StepResult} StepResult */
/** @typedef {import('../domain/captureKit/judge.js').TimelineEntry} TimelineEntry */

export const SESSION_PREFIX = 'cap-';
/** Entries kept for the page; older ones are only in the file. */
export const ENTRY_LIMIT = 500;
export const REOPEN_MS = 1000;
const NO_BYTES = new Uint8Array(0);

/**
 * What the live view shows, newest last. `seq` counts up through the session, so a page asks
 * for what came after the last one it has.
 * @typedef {{ kind: 'read', hex: string, text: string }
 *   | { kind: 'message', message: import('./parsers/messages.js').DeviceMessage, events: import('./timer.js').TimingEvent[] }
 *   | { kind: 'marker', marker: CaptureMarker }
 *   | { kind: 'write', hex: string }
 *   | { kind: 'port', state: 'open' | 'closed', error?: string }} EntryBody
 * @typedef {{ seq: number, t: number } & EntryBody} SessionEntry
 *
 * @typedef {object} StartOptions
 * @property {string} port serial port path
 * @property {Device | null} device how to decode the bytes; null shows and records them only
 * @property {number} [baud]
 * @property {number} [splits]
 * @property {boolean} [scoreboard] an RA6X80 is wired to the timer: offers the Scoreboard steps
 * @property {string} [notes]
 * @property {'live' | 'guided'} [mode]
 * @property {import('./capture.js').CaptureHeader['console']} [console]
 * @property {import('./ports.js').PortInfo} [usb]
 *
 * @typedef {object} SessionInfo
 * @property {string} file capture file name in the captures folder
 * @property {Device | null} device
 * @property {string} port
 * @property {number} baud
 * @property {number} splits
 * @property {boolean} [scoreboard]
 * @property {'live' | 'guided'} mode
 * @property {number} startedAt
 * @property {number} elapsedMs
 * @property {boolean} connected the port is open right now
 * @property {boolean} pausedTiming timing stopped for this session and starts again after it
 * @property {{ reads: number, bytes: number, messages: number, unreadable: number, markers: number }} counts
 * @property {import('./capture.js').CaptureHeader['console']} [console] what the person said
 *   about their timer (the guided test's console buttons come from it)
 * @property {{ truth?: string, report?: string }} [files] the draft truth and report written
 *   beside the capture when it stopped
 * @property {string} [error] why the recording stopped by itself (the file couldn't be written)
 */

/** Two-digit hex of each byte, for the live view. @param {Uint8Array} bytes */
export function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');
}

/**
 * The bytes as text a person can read: printable ASCII as itself, CR and LF as ␍ ␊, anything
 * else as · (the hex column shows what it was).
 * @param {Uint8Array} bytes
 */
export function toText(bytes) {
  return Array.from(bytes, (b) => {
    if (b === 13) return '␍';
    if (b === 10) return '␊';
    return b >= 32 && b < 127 ? String.fromCharCode(b) : '·';
  }).join('');
}

/**
 * The draft truth and report files beside a capture: `cap-….axtcap` → `cap-….truth.json`.
 * @param {string} file
 */
export function sideFiles(file) {
  const stem = file.replace(/\.axtcap$/, '');
  return { truth: `${stem}.truth.json`, report: `${stem}.report.json` };
}

/**
 * A file name from the clock, safe on every OS, after the highest one taken that second.
 * @param {string} dir
 * @param {number} ms
 * @param {Device | null} device
 */
export function sessionFileName(dir, ms, device) {
  const stamp = new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const stem = `${SESSION_PREFIX}${stamp}-${device ?? 'raw'}`;
  if (!existsSync(path.join(dir, `${stem}.axtcap`))) return `${stem}.axtcap`;
  let n = 2;
  while (existsSync(path.join(dir, `${stem}-${n}.axtcap`))) n += 1;
  return `${stem}-${n}.axtcap`;
}

/**
 * @param {object} deps
 * @param {string} deps.dir the captures folder
 * @param {string} deps.version RM's version, written as the kit version
 * @param {(path: string, options?: { baudRate?: number }) => Promise<PortLike>} [deps.openPort]
 * @param {{ status: () => import('./manager.js').HardwareStatus, stop: () => Promise<void>, start: () => Promise<void> }} [deps.hardware]
 * @param {import('../log.js').Logger} [deps.log]
 * @param {() => number} [deps.clock]
 * @param {(fn: () => void, ms: number) => any} [deps.setTimer]
 * @param {(handle: any) => void} [deps.clearTimer]
 * @param {{ platform: string, arch: string }} [deps.host]
 */
export function createCaptureSessions({
  dir,
  version,
  openPort = openSerialPort,
  hardware,
  log,
  clock = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  host = { platform: process.platform, arch: process.arch },
}) {
  /**
   * @type {null | {
   *   info: Omit<SessionInfo, 'elapsedMs' | 'connected'>, filePath: string, port: PortLike | null,
   *   generation: number, framer: import('./framing.js').FramerState,
   *   timer: import('./timer.js').TimerState | null, retry: any, stopping: boolean,
   *   header: import('../domain/captureKit/judge.js').CaptureInput['header'],
   *   markers: { t: number, marker: CaptureMarker }[], readTimes: number[],
   *   timeline: TimelineEntry[], step: { script: string, step: string, t: number } | null,
   *   results: StepResult[], clock: { stamp: string, t: number } | null,
   *   failed?: string,
   * }}
   */
  let current = null;
  /** @type {SessionEntry[]} */
  let entries = [];
  let seq = 0;
  /** The last session's summary, so the page can offer its file after it ends. */
  /** @type {SessionInfo | null} */
  let last = null;
  /** @type {StepResult[] | null} */
  let lastResults = null;
  /** A start is under way (it awaits the hardware and the port): a second one must wait. */
  let starting = false;

  /** Ends the session, closes the port and gives timing its port back. */
  async function stopSession() {
    const s = current;
    if (!s || s.stopping) return last;
    s.stopping = true;
    clearTimer(s.retry);
    const summary = /** @type {SessionInfo} */ (info());
    summary.connected = false;
    if (s.failed) summary.error = s.failed;
    const port = s.port;
    s.port = null;
    try {
      if (port) await port.close();
    } catch (err) {
      log?.warn(`capture: closing ${s.info.port}: ${err}`);
    }
    summary.files = writeSideFiles(s);
    try {
      lastResults = judgeLive(s);
    } catch (err) {
      // Judging must never keep the session open or timing paused.
      log?.warn(`capture: could not judge the steps of ${s.info.file}: ${err}`);
      lastResults = [];
    }
    current = null;
    last = summary;
    log?.info(`capture: stopped, ${summary.counts.bytes} bytes in ${s.info.file}`);
    if (s.info.pausedTiming) await hardware?.start();
    return summary;
  }

  /** @param {EntryBody & { t?: number }} entry */
  function push(entry) {
    if (!current) return;
    seq += 1;
    const t = entry.t ?? clock() - current.info.startedAt;
    entries.push(/** @type {SessionEntry} */ ({ ...entry, seq, t }));
    if (entries.length > ENTRY_LIMIT) entries = entries.slice(-ENTRY_LIMIT);
  }

  /** @param {Parameters<typeof captureLine>[0]} line */
  function append(line) {
    const s = current;
    if (!s) return false;
    try {
      appendFileSync(s.filePath, captureLine(line));
      if (line.m) s.markers.push({ t: line.t, marker: line.m });
      return true;
    } catch (err) {
      // A full or unplugged disk: this runs from the port's listeners too, so it must not
      // throw. The recording ends, and timing gets its port back.
      fail(
        s,
        `Recording stopped: the file can’t be written (${/** @type {Error} */ (err).message}).`,
      );
      return false;
    }
  }

  /**
   * Sends bytes to the scoreboard on the session's port and records them as written when sent,
   * so the file has them in order with the step that sent them. A failed write is noted in the
   * file and the live view; the step goes on, and the volunteer says the board showed nothing.
   * @param {NonNullable<typeof current>} s
   * @param {Uint8Array} bytes
   */
  function sendToBoard(s, bytes) {
    const port = s.port;
    if (!port?.write) return;
    const t = clock() - s.info.startedAt;
    if (!append({ t, o: bytes })) return;
    push({ kind: 'write', t, hex: toHex(bytes) });
    Promise.resolve(port.write(bytes)).catch((/** @type {unknown} */ err) => {
      if (current !== s) return;
      const marker = {
        kind: 'note',
        text: `RM could not send to the scoreboard: ${/** @type {Error} */ (err)?.message ?? err}`,
      };
      const at = clock() - s.info.startedAt;
      if (append({ t: at, m: marker })) push({ kind: 'marker', t: at, marker });
    });
  }

  /**
   * Ends a session that can't go on, from wherever the problem was found.
   * @param {NonNullable<typeof current>} s
   * @param {string} why
   */
  function fail(s, why) {
    if (current !== s || s.stopping) return;
    log?.warn(`capture: ${why}`);
    push({ kind: 'port', state: 'closed', error: why });
    s.failed = why;
    stopSession().catch((err) => log?.warn(`capture: stopping after a failure: ${err}`));
  }

  /** @param {Uint8Array} bytes */
  function receive(bytes) {
    const s = current;
    if (!s) return;
    const t = clock() - s.info.startedAt;
    if (!append({ t, b: bytes })) return;
    s.info.counts.reads += 1;
    s.info.counts.bytes += bytes.length;
    push({ kind: 'read', t, hex: toHex(bytes), text: toText(bytes) });
    s.readTimes.push(t);
    if (!s.info.device || !s.timer) return;
    const decoded = decodeChunk(s.info.device, s.framer, bytes);
    s.framer = decoded.state;
    for (const message of decoded.messages) {
      const result = applyMessage(s.timer, message);
      s.timer = result.state;
      s.timeline.push({ t, message, events: result.events });
      if ('stamp' in message) s.clock = { stamp: message.stamp, t };
      s.info.counts.messages += 1;
      if (message.kind === 'malformed' || message.kind === 'unknown') s.info.counts.unreadable += 1;
      push({ kind: 'message', t, message, events: result.events });
    }
  }

  /**
   * @param {NonNullable<typeof current>} s
   * @param {number} generation
   */
  async function connect(s, generation) {
    try {
      const port = await openPort(s.info.port, { baudRate: s.info.baud });
      if (current !== s || s.generation !== generation || s.stopping) {
        await port.close();
        return;
      }
      s.port = port;
      port.on('data', (/** @type {Uint8Array} */ data) => {
        if (current === s && s.generation === generation) receive(new Uint8Array(data));
      });
      port.on('error', (/** @type {Error} */ err) => {
        log?.warn(`capture: port error: ${err?.message ?? err}`);
      });
      port.on('close', () => {
        if (current !== s || s.generation !== generation || s.stopping) return;
        lost(s, 'The port closed (unplugged?). Trying again every second.');
      });
      const t = clock() - s.info.startedAt;
      // The first open is written by start() with the header; a reopen after an unplug is noted here.
      if (generation > 0) append({ t, m: { kind: 'port', state: 'open' } });
      push({ kind: 'port', t, state: 'open' });
      return null;
    } catch (err) {
      return openErrorHelp(s.info.port, err);
    }
  }

  /**
   * @param {NonNullable<typeof current>} s
   * @param {string} why
   */
  function lost(s, why) {
    s.port = null;
    s.generation += 1;
    // A frame cut short by the unplug must not run into the first bytes after the replug, and
    // cars on course before it are forgotten, as the hardware manager does on reconnect.
    s.framer = emptyFramer();
    if (s.timer) s.timer = createTimer({ device: s.timer.device, splitCount: s.info.splits });
    const t = clock() - s.info.startedAt;
    append({ t, m: { kind: 'port', state: 'closed' } });
    push({ kind: 'port', t, state: 'closed', error: why });
    scheduleReopen(s);
  }

  /** @param {NonNullable<typeof current>} s */
  function scheduleReopen(s) {
    clearTimer(s.retry);
    s.retry = setTimer(async () => {
      if (current !== s || s.stopping) return;
      const error = await connect(s, s.generation);
      if (error && current === s && !s.stopping) scheduleReopen(s);
    }, REOPEN_MS);
  }

  /**
   * Refuses a step the test doesn't have, or an end that isn't the step that began.
   * @param {NonNullable<typeof current>} s
   * @param {CaptureMarker} marker
   */
  function checkStep(s, marker) {
    const script = String(marker.script);
    const step = String(marker.step);
    if (marker.phase === 'end') {
      if (!s.step || s.step.script !== script || s.step.step !== step) {
        throw codeError('conflict', 'That step has not begun.');
      }
      return;
    }
    const known =
      script === BUTTON_SCRIPT
        ? step === RECORD_BUTTON ||
          Boolean(findConsole(s.header.console?.id)?.buttons.some((b) => b.id === step))
        : // Only steps this timer can do, as the page lists them (no reset start on a Normal
          // timer, no split steps without split eyes).
          scriptsFor({
            device: s.info.device,
            splits: s.info.splits,
            scoreboard: s.info.scoreboard,
          }).some((sc) => sc.id === script && sc.steps.some((st) => st.id === step));
    if (!known) throw codeError('validation', 'The timer test has no such step.');
  }

  /**
   * The steps judged so far, from what this session has kept in memory (the file has the same).
   * @param {NonNullable<typeof current>} s
   */
  function judgeLive(s) {
    const chunks = s.readTimes.map((t) => ({ t, bytes: NO_BYTES }));
    const markers = s.markers.filter((m) => m.marker.kind !== 'port');
    return judgeCapture({ header: s.header, chunks, markers }, s.timeline).filter(
      (r) => r.outcome !== 'unfinished',
    );
  }

  /**
   * Writes the draft truth (with a timer type) and the report beside the capture, from the file
   * itself, so they say exactly what a developer will get. A failure leaves the capture as it is.
   * @param {NonNullable<typeof current>} s
   * @returns {{ truth?: string, report?: string }}
   */
  function writeSideFiles(s) {
    /** @type {{ truth?: string, report?: string }} */
    const written = {};
    try {
      const capture = parseCapture(readFileSync(s.filePath, 'utf8'), { allowRaw: true });
      const input = { header: s.header, chunks: capture.chunks, markers: capture.markers };
      const timeline = decodeTimeline(input);
      const steps = judgeCapture(input, timeline);
      const names = sideFiles(s.info.file);
      const write = (/** @type {string} */ name, /** @type {unknown} */ value) => {
        writeFileSync(path.join(dir, name), `${JSON.stringify(value, null, 2)}\n`, {
          flag: 'wx',
          mode: 0o600,
        });
      };
      if (s.info.device) {
        write(names.truth, buildTruth(input, timeline, steps));
        written.truth = names.truth;
      }
      write(names.report, buildReport(input, timeline, steps));
      written.report = names.report;
    } catch (err) {
      log?.warn(`capture: could not write the truth and report for ${s.info.file}: ${err}`);
    }
    return written;
  }

  /**
   * The start itself, once it holds the reservation.
   * @param {StartOptions} options
   * @returns {Promise<SessionInfo>}
   */
  async function begin(options) {
    const hw = hardware?.status();
    let pausedTiming = false;
    if (hw && hw.state !== 'disabled' && hw.state !== 'stopped') {
      if (hw.onCourse > 0) {
        throw codeError(
          'conflict',
          'The timer has cars on course. Finish them, or clear the course, before recording.',
        );
      }
      if (hw.state === 'replaying') {
        throw codeError('conflict', 'A replay is running. Wait for it to end first.');
      }
      await hardware?.stop();
      pausedTiming = hw.settings.enabled;
    }
    try {
      mkdirSync(dir, { recursive: true });
      const startedAt = clock();
      const file = sessionFileName(dir, startedAt, options.device);
      const filePath = path.join(dir, file);
      const baud = options.baud ?? 9600;
      const splits = options.splits ?? 0;
      const header = {
        format: CAPTURE_FORMAT,
        device: options.device,
        baud,
        splits,
        capturedAt: new Date(startedAt).toISOString(),
        notes: options.notes ?? '',
        kit: version,
        mode: options.mode ?? 'live',
        os: host.platform,
        arch: host.arch,
        usb: {
          path: options.port,
          ...(options.usb?.vendorId ? { vendorId: options.usb.vendorId } : {}),
          ...(options.usb?.productId ? { productId: options.usb.productId } : {}),
          ...(options.usb?.manufacturer ? { manufacturer: options.usb.manufacturer } : {}),
        },
        ...(options.console ? { console: options.console } : {}),
        ...(options.scoreboard ? { scoreboard: true } : {}),
      };
      /** @type {NonNullable<typeof current>} */
      const s = {
        info: {
          file,
          device: options.device,
          port: options.port,
          baud,
          splits,
          mode: options.mode ?? 'live',
          startedAt,
          pausedTiming,
          ...(options.console ? { console: options.console } : {}),
          ...(options.scoreboard ? { scoreboard: true } : {}),
          counts: { reads: 0, bytes: 0, messages: 0, unreadable: 0, markers: 0 },
        },
        filePath,
        port: null,
        generation: 0,
        framer: emptyFramer(),
        timer: options.device ? createTimer({ device: options.device, splitCount: splits }) : null,
        retry: null,
        stopping: false,
        header: {
          device: options.device,
          splits,
          capturedAt: header.capturedAt,
          notes: header.notes,
          kit: version,
          ...(options.console ? { console: options.console } : {}),
        },
        markers: [],
        readTimes: [],
        timeline: [],
        step: null,
        results: [],
        clock: null,
      };
      current = s;
      entries = [];
      seq = 0;
      const error = await connect(s, 0);
      if (error) throw codeError('port', error);
      // The header is written once the port is open, so a port that fails leaves no empty file.
      // 'wx' creates the file only if no file has that name, so nothing else's file is overwritten.
      writeFileSync(filePath, `${JSON.stringify(header)}\n`, { flag: 'wx', mode: 0o600 });
      append({ t: 0, m: { kind: 'port', state: 'open' } });
      log?.info(`capture: recording ${options.port} to ${file}`);
      return /** @type {SessionInfo} */ (info());
    } catch (err) {
      // Undo whatever was done: the port, the session and the paused timing.
      const s = current;
      if (s && !s.stopping) {
        s.stopping = true;
        clearTimer(s.retry);
        try {
          await s.port?.close();
        } catch {
          // The port may never have opened.
        }
        current = null;
      }
      if (pausedTiming) await hardware?.start();
      const code = /** @type {{ code?: string }} */ (err)?.code;
      if (code === 'conflict' || code === 'port') throw err;
      throw codeError('port', `Can’t record: ${/** @type {Error} */ (err).message}`);
    }
  }

  /** @returns {SessionInfo | null} */
  function info() {
    if (!current) return null;
    return {
      ...current.info,
      counts: { ...current.info.counts },
      elapsedMs: clock() - current.info.startedAt,
      connected: current.port !== null,
    };
  }

  return {
    /**
     * Starts a session. Throws an Error with `code` 'conflict' (one is running, or the timer has
     * cars on course) or 'port' (the port can't be opened; the message says why).
     * @param {StartOptions} options
     * @returns {Promise<SessionInfo>}
     */
    async start(options) {
      if (current || starting) {
        throw codeError('conflict', 'A recording is already running. Stop it first.');
      }
      starting = true;
      try {
        return await begin(options);
      } finally {
        starting = false;
      }
    },

    /**
     * Adds a marker to the file and the live view.
     * @param {CaptureMarker} marker
     */
    mark(marker) {
      const s = current;
      if (!s) throw codeError('conflict', 'No recording is running.');
      if (marker.kind === 'step') checkStep(s, marker);
      // A scoreboard step sends its time as it begins, so the port must be open to begin it.
      const send =
        marker.kind === 'step' && marker.phase === 'begin'
          ? findStep(String(marker.script), String(marker.step))?.send
          : undefined;
      if (send && !s.port?.write) throw codeError('conflict', 'The port is not open right now.');
      const t = clock() - s.info.startedAt;
      if (!append({ t, m: marker })) throw codeError('conflict', 'The recording stopped.');
      s.info.counts.markers += 1;
      push({ kind: 'marker', t, marker });
      if (marker.kind === 'step' && marker.phase === 'begin') {
        s.step = { script: String(marker.script), step: String(marker.step), t };
        if (send) sendToBoard(s, encodeTime(send.rawMs, { padByte: send.padByte }));
        return { t };
      }
      if (marker.kind === 'step' || marker.kind === 'display') {
        if (marker.kind === 'step') s.step = null;
        s.results = judgeLive(s);
        const result = s.results.findLast(
          (r) => r.script === marker.script && r.step === marker.step,
        );
        return { t, ...(result ? { result } : {}) };
      }
      return { t };
    },

    /**
     * Writes bytes to the port (the scoreboard test) and records them.
     * @param {Uint8Array} bytes
     */
    async write(bytes) {
      const s = current;
      if (!s) throw codeError('conflict', 'No recording is running.');
      if (!s.port?.write) throw codeError('conflict', 'The port is not open right now.');
      await s.port.write(bytes);
      const t = clock() - s.info.startedAt;
      append({ t, o: bytes });
      push({ kind: 'write', t, hex: toHex(bytes) });
    },

    /** Ends the session, closes the port and gives timing its port back. */
    async stop() {
      return stopSession();
    },

    /**
     * What the page shows: the session (or the last one) and the entries after `since`.
     * @param {number} [since]
     */
    status(since = 0) {
      const running = info();
      const s = current;
      return {
        active: running !== null,
        session: running ?? last,
        // Kept after a stop until the next start, so the page sees what came after its last poll.
        entries: entries.filter((e) => e.seq > since),
        lastSeq: seq,
        // The guided test: the step under way, the steps judged so far, and the last clock
        // stamp the timer sent (the clock wrap step counts down from it).
        step: s?.step ?? null,
        steps: s ? s.results : (lastResults ?? []),
        clock: s?.clock ?? null,
      };
    },

    /** Whether a session is running (the hardware routes refuse to start timing meanwhile). */
    get active() {
      return current !== null || starting;
    },
  };
}

/**
 * @param {'conflict' | 'port' | 'validation'} code
 * @param {string} message
 */
function codeError(code, message) {
  return Object.assign(new Error(message), { code });
}
