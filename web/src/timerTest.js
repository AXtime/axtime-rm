// SPDX-License-Identifier: AGPL-3.0-only

// Pure helpers for the timer test page (P5.9): the live view of a serial port and its recording.

import { lastOf } from '../../server/src/domain/captureKit/judge.js';

export { CONSENT_TEXT, EVENT_CONSENT_TEXT } from '../../server/src/domain/captureKit/terms.js';

/**
 * @typedef {{ seq: number, t: number, kind: 'read', hex: string, text: string }
 *   | { seq: number, t: number, kind: 'message', message: { kind: string, [key: string]: any }, events: { type: string, [key: string]: any }[] }
 *   | { seq: number, t: number, kind: 'marker', marker: { kind: string, [key: string]: any } }
 *   | { seq: number, t: number, kind: 'write', hex: string }
 *   | { seq: number, t: number, kind: 'port', state: 'open' | 'closed', error?: string }} SessionEntry
 *
 * @typedef {object} SessionInfo
 * @property {string} file
 * @property {string | null} device
 * @property {string} port
 * @property {number} baud
 * @property {number} splits
 * @property {boolean} [scoreboard] the volunteer said an RA6X80 is wired to the timer
 * @property {'live' | 'guided'} mode
 * @property {number} startedAt
 * @property {number} elapsedMs
 * @property {boolean} connected
 * @property {boolean} pausedTiming
 * @property {{ reads: number, bytes: number, messages: number, unreadable: number, markers: number }} counts
 * @property {{ truth?: string, report?: string }} [files]
 * @property {{ id?: string, modeId?: string, brand?: string, model?: string, mode?: string, firmware?: string, adapter?: string }} [console]
 * @property {string} [error]
 *
 * @typedef {import('../../server/src/domain/captureKit/judge.js').StepResult} StepResult
 *
 * @typedef {object} TimerTestStatus
 * @property {boolean} active
 * @property {SessionInfo | null} session
 * @property {SessionEntry[]} entries
 * @property {number} lastSeq
 * @property {{ script: string, step: string, t: number } | null} step the guided step under way
 * @property {StepResult[]} steps the guided steps judged so far
 * @property {{ stamp: string, t: number } | null} clock the timer's last clock stamp
 */

/** How to decode what arrives. "Don't decode" still records every byte. */
export const DEVICE_OPTIONS = [
  { value: 'jacircuits-chrono', label: 'JaCircuits Chrono (start, splits, finish)' },
  { value: 'jacircuits-normal', label: 'JaCircuits Normal (finished times only)' },
  { value: 'tlink-direct', label: 'RA TLink, direct to Z' },
  { value: '', label: "I don't know: just show the bytes" },
];

export const BAUD_OPTIONS = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200].map((b) => ({
  value: String(b),
  label: b === 9600 ? '9600 (most timers)' : String(b),
}));

export const SPLIT_OPTIONS = [
  { value: '0', label: 'No splits' },
  { value: '1', label: '1 split' },
  { value: '2', label: '2 splits' },
];

/** Entries the page keeps; the file has them all. */
export const KEEP = 500;

/**
 * Adds new entries after the ones the page has, dropping repeats and the oldest past `keep`.
 * @param {SessionEntry[]} have
 * @param {SessionEntry[]} incoming
 * @param {number} [keep]
 */
export function mergeEntries(have, incoming, keep = KEEP) {
  const lastSeq = have.length ? have[have.length - 1].seq : 0;
  const merged = have.concat(incoming.filter((e) => e.seq > lastSeq));
  return merged.length > keep ? merged.slice(-keep) : merged;
}

/** Seconds with 3 decimals, for times measured in ms. @param {number} ms */
export const seconds = (ms) => `${(ms / 1000).toFixed(3)} s`;

/** Time since the recording began, as m:ss.mmm. @param {number} t */
export function clockText(t) {
  const minutes = Math.floor(t / 60000);
  const rest = t - minutes * 60000;
  return `${minutes}:${(rest / 1000).toFixed(3).padStart(6, '0')}`;
}

/**
 * What a decoded frame means, in words.
 * @param {{ kind: string, [key: string]: any }} m
 */
export function messageText(m) {
  switch (m.kind) {
    case 'start':
      return `Start (clock ${m.stamp})`;
    case 'finish':
      return `Finish (clock ${m.stamp})`;
    case 'split':
      return `Split ${m.index} (clock ${m.stamp})`;
    case 'time':
      return `Time ${seconds(m.ms)}`;
    case 'resetStart':
      return 'Reset start';
    case 'resetFinish':
      return 'Reset finish';
    case 'disconnected':
      return 'Disconnected (byte 248)';
    case 'error':
      return `Error from sensor ${m.sensor}, code ${m.code}`;
    case 'invalidStart':
      return 'Start with an all-zero clock';
    case 'battery':
      return `Battery levels ${Object.entries(m.levels ?? {})
        .map(([k, v]) => `${k}:${v}`)
        .join(' ')}`;
    case 'integrity':
      return 'Integrity check';
    case 'malformed':
      return "Can't read this frame (wrong length or characters)";
    case 'unknown':
      return 'A frame no timer format lists';
    default:
      return m.kind;
  }
}

/**
 * What the timer made of it: a finished time, a warning.
 * @param {{ type: string, [key: string]: any }} e
 */
export function eventText(e) {
  switch (e.type) {
    case 'finish':
      return `→ finished in ${seconds(e.rawMs)}`;
    case 'split':
      return `→ split ${e.index}: ${seconds(e.ms)}`;
    case 'start':
      return '→ car on course';
    case 'warning':
      return `→ ${e.message}`;
    default:
      return '';
  }
}

/**
 * One line of the live view.
 * @param {SessionEntry} entry
 * @returns {{ tone: 'raw' | 'ok' | 'warn' | 'note' | 'out' | 'port', text: string, detail: string }}
 */
export function entryLine(entry) {
  switch (entry.kind) {
    case 'read':
      return { tone: 'raw', text: entry.text, detail: entry.hex };
    case 'message': {
      const bad = ['malformed', 'unknown'].includes(entry.message.kind);
      const warn = bad || entry.events.some((e) => e.type === 'warning');
      return {
        tone: warn ? 'warn' : 'ok',
        text: messageText(entry.message),
        detail: entry.events.map(eventText).filter(Boolean).join(' '),
      };
    }
    case 'marker':
      return { tone: 'note', text: markerText(entry.marker), detail: '' };
    case 'write':
      return { tone: 'out', text: 'Sent to the port', detail: entry.hex };
    case 'port':
      return {
        tone: 'port',
        text: entry.state === 'open' ? 'Port open' : 'Port closed',
        detail: entry.error ?? '',
      };
    default:
      return { tone: 'raw', text: '', detail: '' };
  }
}

/** @param {{ kind: string, [key: string]: any }} m */
export function markerText(m) {
  if (m.kind === 'note') return `Note: ${m.text}`;
  if (m.kind === 'step' && m.phase === 'begin') {
    return m.button ? `Button: ${m.button.label}` : `Step: ${m.script} / ${m.step}`;
  }
  if (m.kind === 'step') {
    const how = { done: 'done', skipped: 'skipped', other: 'something else happened' };
    return `Step ${how[/** @type {'done' | 'skipped' | 'other'} */ (m.outcome)] ?? m.outcome}${m.note ? `: ${m.note}` : ''}`;
  }
  if (m.kind === 'display') {
    return typeof m.ms === 'number' ? `Display showed ${seconds(m.ms)}` : 'Display showed no time';
  }
  return m.kind;
}

/**
 * What a scoreboard step found, for a person.
 * @param {{ sentMs: number, shownMs: number | null, agree: boolean }} board
 */
export function scoreboardText(board) {
  if (board.shownMs === null)
    return `The scoreboard showed nothing (RM sent ${seconds(board.sentMs)}).`;
  if (board.agree) return `The scoreboard showed ${seconds(board.shownMs)}, as RM sent it.`;
  return `The scoreboard showed ${seconds(board.shownMs)}, but RM sent ${seconds(board.sentMs)}.`;
}

/** Names of the events a step expects or got, for a person. @type {Record<string, string>} */
const EVENT_NAMES = {
  start: 'start',
  finish: 'finish',
  split: 'split',
  resetStart: 'reset start',
  resetFinish: 'reset finish',
  disconnected: 'disconnected',
  cleared: 'cleared',
  battery: 'battery',
  warning: 'warning',
};

/**
 * A list of events in words: "start, split 1, finish".
 * @param {{ type: string, [key: string]: any }[]} events
 */
export function eventsText(events) {
  if (events.length === 0) return 'nothing';
  return events
    .map((e) => {
      const name = EVENT_NAMES[e.type] ?? e.type;
      if (e.type === 'split' && e.index) return `${name} ${e.index}`;
      if (e.type === 'warning' && e.code) return `warning (${String(e.code).replaceAll('_', ' ')})`;
      if (e.type === 'finish' && typeof e.rawMs === 'number') return `finish ${seconds(e.rawMs)}`;
      return name;
    })
    .join(', ');
}

/**
 * How a judged step went, in words, with a tone for its chip.
 * @param {StepResult} result
 * @returns {{ tone: 'ok' | 'warn' | 'muted', label: string, detail: string }}
 */
export function verdictText(result) {
  switch (result.verdict) {
    case 'matched':
      return { tone: 'ok', label: 'As expected', detail: eventsText(result.got) };
    case 'mismatch':
      return {
        tone: 'warn',
        label: 'Not what RM expected',
        detail: `Expected ${eventsText(result.expected ?? [])}; the timer sent ${eventsText(result.got)}.`,
      };
    case 'recorded': {
      const outcome = result.button?.outcome;
      if (outcome === 'none')
        return { tone: 'muted', label: 'Recorded', detail: 'Nothing reached the computer.' };
      if (outcome === 'unreadable') {
        return { tone: 'warn', label: 'Recorded', detail: 'Bytes arrived that RM can’t read.' };
      }
      return { tone: 'muted', label: 'Recorded', detail: eventsText(result.got) };
    }
    default:
      return { tone: 'muted', label: 'Skipped', detail: '' };
  }
}

/**
 * The last result for a step, if it has been done.
 * @param {StepResult[]} steps
 * @param {string} script
 * @param {string} step
 */
export function latestResult(steps, script, step) {
  return lastOf(steps, (r) => r.script === script && r.step === step) ?? null;
}

/**
 * A time typed off the timer's display, as whole ms: "45.223", "45,223" or "1:05.4". Null when
 * it isn't a time.
 * @param {string} text
 */
export function parseDisplayTime(text) {
  const match = /^\s*(?:(\d{1,3}):)?(\d{1,4})(?:[.,](\d{1,3}))?\s*$/.exec(text);
  if (!match) return null;
  const minutes = Number(match[1] ?? 0);
  const secs = Number(match[2]);
  if (match[1] !== undefined && secs >= 60) return null;
  const ms = Number((match[3] ?? '').padEnd(3, '0'));
  return minutes * 60_000 + secs * 1000 + ms;
}

/**
 * How long until the timer's clock wraps back to zero, from the last stamp it sent: that stamp
 * plus the time since, against the clock's width. Null before any stamp.
 * @param {{ stamp: string, t: number } | null} clock
 * @param {number} elapsedMs the recording's elapsed time now
 * @param {number} wrapMs
 */
export function msToWrap(clock, elapsedMs, wrapMs) {
  if (!clock) return null;
  const now = (Number(clock.stamp) + Math.max(0, elapsedMs - clock.t)) % wrapMs;
  return wrapMs - now;
}

/** @param {number} bytes */
export function sizeText(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const TIMER_NAMES = {
  'jacircuits-chrono': 'JaCircuits Chrono',
  'jacircuits-normal': 'JaCircuits Normal',
  'tlink-direct': 'RA TLink',
  raw: 'Raw bytes',
};

/**
 * What a recording's file name says, for the list: when it started and how it was read. The name
 * is `cap-YYYYMMDD-HHMMSS-<timer>[-n].axtcap`, the time in UTC (hardware/session.js).
 * @param {string} name
 * @returns {{ startedAt: number | null, timer: string }}
 */
export function recordingTitle(name) {
  const m = /^cap-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(.+?)(?:-\d+)?\.axtcap$/.exec(name);
  if (!m) return { startedAt: null, timer: name };
  const [, y, mo, d, h, mi, s, timer] = m;
  const startedAt = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s);
  return {
    startedAt: Number.isNaN(startedAt) ? null : startedAt,
    timer: TIMER_NAMES[/** @type {keyof typeof TIMER_NAMES} */ (timer)] ?? timer,
  };
}

/**
 * The report saved beside a recording, as a few lines a person can read.
 * @param {{ durationMs?: number, line?: { bytes: number, unreadable: number, portClosed: number, endings: { crlf: number, cr: number, lf: number } }, steps?: Record<string, number>, display?: { readings: number, noTime?: number, agree: number, maxDiffMs: number | null }, scoreboard?: { readings: number, noTime: number, agree: number }, timeFrames?: { count: number, agree: number }, clock?: { runs: number, driftPpm: number | null } }} report
 * @returns {{ label: string, text: string, tone: 'ok' | 'warn' | 'muted' }[]}
 */
export function reportLines(report) {
  /** @type {{ label: string, text: string, tone: 'ok' | 'warn' | 'muted' }[]} */
  const out = [];
  const line = report.line;
  if (line) {
    const endings = Object.entries(line.endings)
      .filter(([, n]) => n > 0)
      .map(([k, n]) => `${n} ${k.toUpperCase()}`)
      .join(', ');
    out.push({
      label: 'Line',
      text: `${sizeText(line.bytes)} in ${clockText(report.durationMs ?? 0)}${endings ? `, frames end ${endings}` : ''}${line.portClosed ? `, unplugged ${line.portClosed}×` : ''}`,
      tone: 'muted',
    });
    if (line.unreadable) {
      out.push({
        label: 'Unreadable',
        text: `${line.unreadable} frames RM couldn’t read`,
        tone: 'warn',
      });
    }
  }
  const steps = report.steps;
  if (steps && Object.values(steps).some((n) => n > 0)) {
    out.push({
      label: 'Steps',
      text: `${steps.matched ?? 0} as expected, ${steps.mismatch ?? 0} not, ${steps.recorded ?? 0} recorded, ${steps.skipped ?? 0} skipped`,
      tone: steps.mismatch ? 'warn' : 'ok',
    });
  }
  const display = report.display;
  if (display?.readings) {
    out.push({
      label: 'Display',
      text: `${display.agree} of ${display.readings} readings agree with RM${display.maxDiffMs ? ` (up to ${display.maxDiffMs} ms apart)` : ''}${display.noTime ? `; the display showed no time ${display.noTime === 1 ? 'once' : `${display.noTime} times`}` : ''}`,
      tone: display.agree === display.readings ? 'ok' : 'warn',
    });
  }
  const board = report.scoreboard;
  if (board?.readings) {
    out.push({
      label: 'Scoreboard',
      text: `showed ${board.agree} of ${board.readings} times as RM sent them${board.noTime ? `; nothing ${board.noTime === 1 ? 'once' : `${board.noTime} times`}` : ''}`,
      tone: board.agree === board.readings ? 'ok' : 'warn',
    });
  }
  if (report.timeFrames?.count) {
    const f = report.timeFrames;
    out.push({
      label: 'Timer’s own times',
      text: `${f.agree} of ${f.count} agree with RM`,
      tone: f.agree === f.count ? 'ok' : 'warn',
    });
  }
  if (report.clock?.runs && report.clock.driftPpm !== null) {
    out.push({
      label: 'Clock',
      text: `${report.clock.driftPpm} ppm against this computer, over ${report.clock.runs} runs`,
      tone: 'muted',
    });
  }
  return out;
}
