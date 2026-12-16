// SPDX-License-Identifier: AGPL-3.0-only

// Pure helpers for the timer test page (P5.9): the live view of a serial port and its recording.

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
 * @property {'live' | 'guided'} mode
 * @property {number} startedAt
 * @property {number} elapsedMs
 * @property {boolean} connected
 * @property {boolean} pausedTiming
 * @property {{ reads: number, bytes: number, messages: number, unreadable: number, markers: number }} counts
 * @property {string} [error]
 *
 * @typedef {{ active: boolean, session: SessionInfo | null, entries: SessionEntry[], lastSeq: number }} TimerTestStatus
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
  return m.kind;
}

/** @param {number} bytes */
export function sizeText(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
