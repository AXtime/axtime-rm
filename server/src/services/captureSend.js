// SPDX-License-Identifier: AGPL-3.0-only

// Sending a timer test recording to the AXti.me developers (P5.9, part 3): a zip of the capture
// with its draft truth and report, either uploaded to live.axti.me or downloaded and emailed.
// Uploads stay private on live: a developer reads them, and only one a developer picks becomes a
// test fixture, anonymized (Chris, 2026-12-16). Only an RM paired with the club on live may
// upload, with the club's key as sync sends it, so live knows who sent each and can stop a club
// (Chris, 2026-12-18: "only allow the live transfer for a registered device. otherwise they send
// it via email"). Without a key, the screens offer Download and email to CAPTURES_EMAIL.
//
// Online only when someone presses Send (AGENTS.md §2.2), like Check for updates.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import {
  CONSENT_TEXT,
  EVENT_CONSENT_TEXT,
  RECORDING_CONSENT_TEXT,
} from '../domain/captureKit/terms.js';
import { sliceCapture } from '../hardware/capture.js';
import { sideFiles } from '../hardware/session.js';

export { CONSENT_TEXT, EVENT_CONSENT_TEXT, RECORDING_CONSENT_TEXT };

/** Where a club emails a recording when this RM can't send it to live.axti.me. */
export const CAPTURES_EMAIL = 'captures@axti.me';

/**
 * Why a recording can't be sent from here, or null when it can.
 * @param {boolean} enabled live.axti.me is on for this computer
 * @param {string | null} key the club's key on live, if it has one
 * @returns {'off' | 'not-paired' | null}
 */
export function cannotSend(enabled, key) {
  if (!enabled) return 'off';
  return key ? null : 'not-paired';
}

/**
 * A mail for the club to send with the zip attached, when this RM can't send it: who to, a
 * subject and a body with the details live would have had, for the screens to open as a mailto.
 * @param {{ what: string, file: string, timer?: string, version: string, consent: string }} about
 * @returns {{ to: string, subject: string, body: string }}
 */
export function emailDraft({ what, file, timer, version, consent }) {
  return {
    to: CAPTURES_EMAIL,
    subject: `AXti.me RM ${what}: ${file}`,
    body: [
      'Hello AXti.me developers,',
      '',
      `Here is a ${what} from AXti.me RM. The zip is attached: ${file}`,
      '',
      ...(timer ? [`Timer: ${timer}`] : []),
      `RM version: ${version}`,
      '',
      'Club:',
      'Anything else you should know:',
      '',
      consent,
      '',
    ].join('\n'),
  };
}

/** live.axti.me's upload limit; a guided test is far smaller. */
export const MAX_SEND_BYTES = 5 * 1024 * 1024;
/** live.axti.me's limit for an event-day recording (sync-protocol "Timer captures"). */
export const MAX_RECORDING_SEND_BYTES = 10 * 1024 * 1024;
/** Up to 10 MB on a slow event-site link: live waits 4 minutes for the body, so RM does too. */
export const RECORDING_SEND_TIMEOUT_MS = 4 * 60 * 1000;
export const SEND_TIMEOUT_MS = 30_000;

/**
 * The receipt beside a recording once live.axti.me has it: `cap-….axtcap` → `cap-….sent.json`.
 * @param {string} file
 */
export function sentFile(file) {
  return file.replace(/\.axtcap$/, '.sent.json');
}

/**
 * A capture's header line, or an empty object.
 * @param {string} dir
 * @param {string} file
 * @returns {{ mode?: 'guided' | 'live', device?: string, console?: Record<string, unknown> }}
 */
export function headerOf(dir, file) {
  try {
    const header = JSON.parse(readFileSync(path.join(dir, file), 'utf8').split('\n', 1)[0]);
    if (!header || typeof header !== 'object') return {};
    const mode = header.mode === 'guided' || header.mode === 'live' ? header.mode : undefined;
    return { ...header, mode };
  } catch {
    return {};
  }
}

/**
 * A short label for the timer, from the capture's header: "FarmTek Polaris / JAC Chrono", or
 * the timer type, or nothing.
 * @param {string} dir
 * @param {string} file
 */
export function timerLabel(dir, file) {
  try {
    const header = headerOf(dir, file);
    const c = header?.console ?? {};
    const name = [c.brand, c.model].filter((x) => typeof x === 'string' && x).join(' ');
    const label = [name, typeof c.mode === 'string' ? c.mode : ''].filter(Boolean).join(' / ');
    return label || (typeof header?.device === 'string' ? header.device : '');
  } catch {
    return '';
  }
}

/**
 * The zip for one recording: the capture, its draft truth and report when they exist, and a
 * README that says what they are.
 * @param {string} dir the captures folder
 * @param {string} file a `cap-….axtcap` name (checked by the caller)
 * @param {{ version: string, now: number }} options
 */
export function packCapture(dir, file, { version, now }) {
  const side = sideFiles(file);
  /** @type {Record<string, Uint8Array>} */
  const files = { [file]: readFileSync(path.join(dir, file)) };
  for (const name of [side.truth, side.report]) {
    if (existsSync(path.join(dir, name))) files[name] = readFileSync(path.join(dir, name));
  }
  const readme = [
    'A timer test recorded with AXti.me RM.',
    '',
    `- ${file}: everything the timer sent, with the steps and notes (.axtcap format 2).`,
    ...(files[side.truth]
      ? [`- ${side.truth}: what RM decoded, and each step's verdict (a draft).`]
      : []),
    ...(files[side.report] ? [`- ${side.report}: a short report on the recording.`] : []),
    '',
    `RM ${version}, packed ${new Date(now).toISOString()}.`,
    '',
    CONSENT_TEXT,
    '',
  ].join('\n');
  return zipSync({ 'README.txt': strToU8(readme), ...files }, { level: 6 });
}

/**
 * When a raw recording starts and ends, from its header's `capturedAt` and its last read. Null
 * when the file has no readable header. A last line cut off mid-write is skipped.
 * @param {string} dir
 * @param {string} file
 * @returns {{ name: string, startMs: number, endMs: number, size: number } | null}
 */
export function recordingSpan(dir, file) {
  try {
    const text = readFileSync(path.join(dir, file), 'utf8');
    const lines = text.split('\n');
    const startMs = Date.parse(JSON.parse(lines[0])?.capturedAt);
    if (!Number.isFinite(startMs)) return null;
    let last = 0;
    for (let i = lines.length - 1; i > 0; i--) {
      try {
        const t = JSON.parse(lines[i])?.t;
        if (Number.isFinite(t)) {
          last = t;
          break;
        }
      } catch {
        // A line still being written.
      }
    }
    return { name: file, startMs, endMs: startMs + last, size: Buffer.byteLength(text) };
  } catch {
    return null;
  }
}

/**
 * The receipt file for an event day once live.axti.me has it.
 * @param {number} eventId
 */
export function eventSentFile(eventId) {
  return `event-${eventId}.sent.json`;
}

/**
 * A raw recording cut to a window (see `sliceCapture`), with only what the timer sent. A recording runs until it reaches its
 * size limit, so one file can hold several days, and other clubs' events on this computer; only
 * this event's part leaves it.
 * @param {string} text the whole `.axtcap`
 * @param {string} name its file name
 * @param {{ from: number, to: number }} window epoch ms
 */
export function sliceRecording(text, name, window) {
  return sliceCapture(text, name, window, { readsOnly: true });
}

/**
 * The zip for an event day: its raw recordings cut to the event's window, the runs as a draft
 * truth, and a README.
 * @param {string} dir the captures folder
 * @param {{ files: string[], window: { from: number, to: number }, truth: unknown, version: string, now: number }} options
 */
export function packEventDay(dir, { files, window, truth, version, now }) {
  /** @type {Record<string, Uint8Array>} */
  const entries = {};
  for (const file of files) {
    entries[file] = strToU8(
      sliceRecording(readFileSync(path.join(dir, file), 'utf8'), file, window),
    );
  }
  const readme = [
    'An event day recorded with AXti.me RM.',
    '',
    ...files.map((f) => `- ${f}: what the timer sent during the event (.axtcap, cut to it).`),
    '- event-day.truth.json: the runs RM accepted that day and every time it received (a draft).',
    '',
    `RM ${version}, packed ${new Date(now).toISOString()}.`,
    '',
    EVENT_CONSENT_TEXT,
    '',
  ].join('\n');
  return zipSync(
    {
      'README.txt': strToU8(readme),
      ...entries,
      'event-day.truth.json': strToU8(`${JSON.stringify(truth, null, 2)}\n`),
    },
    { level: 6 },
  );
}

/** @param {string} dir @param {string} name */
function readReceipt(dir, name) {
  try {
    const value = JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
    return typeof value?.id === 'string' ? { id: value.id, sentAt: String(value.sentAt) } : null;
  } catch {
    return null;
  }
}

/** @param {number} status */
function messageFor(status) {
  if (status === 503)
    return 'live.axti.me isn’t taking recordings right now. Download the zip, or try again later.';
  if (status === 404)
    return 'live.axti.me isn’t taking recordings yet. Download the zip and send it instead.';
  if (status === 408)
    return 'The upload took too long. Try again on a better connection, or download the zip.';
  if (status === 413) return 'This recording is too big to send. Download the zip instead.';
  if (status === 401)
    return 'live.axti.me didn’t accept this club’s key. Check the club’s live.axti.me settings, or download the zip and email it.';
  if (status === 403)
    return 'live.axti.me isn’t taking recordings from this club right now. Download the zip and email it instead.';
  if (status === 429)
    return 'live.axti.me has had a lot of recordings from here. Try again later, or download the zip.';
  return `live.axti.me couldn’t take the recording (error ${status}). Download the zip instead.`;
}

/**
 * One optional header, cut to live's limit and URL-encoded (as live reads it).
 * @param {string} name
 * @param {string | undefined} value
 * @param {number} max
 * @returns {Record<string, string>}
 */
function header(name, value, max) {
  const text = value?.trim();
  // Cut by characters, not UTF-16 units: half an emoji can't be URL-encoded.
  return text ? { [name]: encodeURIComponent(Array.from(text).slice(0, max).join('')) } : {};
}

/**
 * @param {object} deps
 * @param {string} deps.dir the captures folder
 * @param {string} deps.liveUrl
 * @param {boolean} deps.enabled live.axti.me is on for this computer
 * @param {string} deps.version
 * @param {typeof fetch} [deps.fetch]
 * @param {() => number} [deps.clock]
 */
export function createCaptureSender({
  dir,
  liveUrl,
  enabled,
  version,
  fetch: doFetch = fetch,
  clock = Date.now,
}) {
  // Trailing slashes off by hand: a regex here is slow on a long run of slashes (CodeQL).
  let end = liveUrl.length;
  while (end > 0 && liveUrl[end - 1] === '/') end -= 1;
  const base = liveUrl.slice(0, end);

  /**
   * Uploads a zip (rm-live's contract: POST /api/v1/captures with the club's key, the raw zip,
   * `X-Capture-*` headers URL-encoded, 201 with a receipt) and keeps the receipt in
   * `receiptName`. Throws an Error whose message a person can act on.
   * @param {Uint8Array} zip
   * @param {{ mode: 'guided' | 'live' | 'event-day' | 'recording', timer: string, club?: string, note?: string }} about
   * @param {string} receiptName
   * @param {string | null} key the club's key on live
   * @param {number} [maxBytes]
   * @param {number} [timeoutMs]
   * @returns {Promise<{ id: string, sentAt: string }>}
   */
  async function upload(
    zip,
    about,
    receiptName,
    key,
    maxBytes = MAX_SEND_BYTES,
    timeoutMs = SEND_TIMEOUT_MS,
  ) {
    if (!enabled)
      throw new Error(
        'Sending to live.axti.me is turned off on this computer. Download the zip and email it instead.',
      );
    if (!key) {
      throw new Error(
        `Only an RM connected to the club on live.axti.me can send it. Download the zip and email it to ${CAPTURES_EMAIL} instead.`,
      );
    }
    if (zip.length > maxBytes) throw new Error(messageFor(413));
    const headers = {
      authorization: `Bearer ${key}`,
      'content-type': 'application/zip',
      // The club ticked the box: live keeps what it agreed to with the upload.
      'x-capture-consent': 'test-data',
      'x-capture-mode': about.mode,
      ...header('x-capture-timer', about.timer, 100),
      ...header('x-capture-club', about.club, 100),
      ...header('x-capture-note', about.note, 500),
      ...header('x-rm-version', version, 40),
    };
    /** @type {Response} */
    let res;
    try {
      res = await doFetch(`${base}/api/v1/captures`, {
        method: 'POST',
        headers,
        body: zip,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new Error(
        'live.axti.me can’t be reached from here. Download the zip and send it later.',
      );
    }
    if (!res.ok) {
      await res.arrayBuffer().catch(() => {});
      throw new Error(messageFor(res.status));
    }
    /** @type {unknown} */
    let body;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    const id = /** @type {{ receipt?: unknown }} */ (body)?.receipt;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw new Error('live.axti.me answered, but without a receipt. Download the zip to be sure.');
    }
    const receipt = { id, sentAt: new Date(clock()).toISOString() };
    // An event-day recording can be sent before any timer test made the captures folder.
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, receiptName),
      `${JSON.stringify({ ...receipt, url: base }, null, 2)}\n`,
      { mode: 0o600 },
    );
    return receipt;
  }

  return {
    enabled,

    /**
     * Why this club's recordings can't be sent from here, or null when they can.
     * @param {string | null} key
     */
    cannotSend(key) {
      return cannotSend(enabled, key);
    },

    /**
     * The mail to send with a downloaded zip (see `emailDraft`).
     * @param {Omit<Parameters<typeof emailDraft>[0], 'version'>} about
     */
    emailDraft(about) {
      return emailDraft({ ...about, version });
    },

    /**
     * The receipt for a recording already sent, if any.
     * @param {string} file
     * @returns {{ id: string, sentAt: string } | null}
     */
    receipt(file) {
      return readReceipt(dir, sentFile(file));
    },

    /** @param {string} file */
    pack(file) {
      return packCapture(dir, file, { version, now: clock() });
    },

    /**
     * Uploads a timer test recording.
     * @param {string} file
     * @param {{ mode?: 'guided' | 'live' | 'event-day', club?: string, note?: string }} about
     *   `mode` defaults to the capture header's
     * @param {string | null} key the club's key on live
     * @returns {Promise<{ id: string, sentAt: string }>}
     */
    send(file, about, key) {
      const zip = packCapture(dir, file, { version, now: clock() });
      return upload(
        zip,
        {
          mode: about.mode ?? headerOf(dir, file).mode ?? 'live',
          timer: timerLabel(dir, file),
          club: about.club,
          note: about.note,
        },
        sentFile(file),
        key,
      );
    },

    /**
     * The receipt for an event day already sent, if any.
     * @param {number} eventId
     */
    eventReceipt(eventId) {
      return readReceipt(dir, eventSentFile(eventId));
    },

    /** @param {{ files: string[], window: { from: number, to: number }, truth: unknown }} day */
    packEvent(day) {
      return packEventDay(dir, { ...day, version, now: clock() });
    },

    /**
     * Uploads an event day's recordings and runs.
     * @param {number} eventId
     * @param {{ files: string[], window: { from: number, to: number }, truth: unknown }} day
     * @param {{ club?: string, note?: string }} about
     * @param {string | null} key the club's key on live
     */
    sendEvent(eventId, day, about, key) {
      if (day.files.length === 0) {
        return Promise.reject(new Error('There are no timer recordings from this event to send.'));
      }
      const zip = packEventDay(dir, { ...day, version, now: clock() });
      return upload(
        zip,
        {
          mode: 'event-day',
          timer: day.files.map((f) => headerOf(dir, f).device).find(Boolean) ?? '',
          club: about.club,
          note: about.note,
        },
        eventSentFile(eventId),
        key,
      );
    },

    /**
     * The receipt for an event-day recording already sent, if any.
     * @param {string} name The `.axtrec` file's name.
     */
    recordingReceipt(name) {
      return readReceipt(dir, recordingSentFile(name));
    },

    /**
     * Uploads an anonymized event-day recording (phase-17 P17.6): a zip holding the one
     * `.axtrec`, mode `recording`, at most 10 MB.
     * @param {string} name The `.axtrec` file's name.
     * @param {Uint8Array} axtrec The anonymized recording.
     * @param {{ club?: string, note?: string }} about
     * @param {string | null} key the club's key on live
     */
    sendRecording(name, axtrec, about, key) {
      // Already compressed: stored as it is.
      const zip = zipSync({ [name]: [axtrec, { level: 0 }] });
      return upload(
        zip,
        { mode: 'recording', timer: '', club: about.club, note: about.note },
        recordingSentFile(name),
        key,
        MAX_RECORDING_SEND_BYTES,
        RECORDING_SEND_TIMEOUT_MS,
      );
    },
  };
}

/**
 * The receipt of a sent event-day recording, in the captures folder beside the others.
 * @param {string} name
 */
export function recordingSentFile(name) {
  return `recording-${name.replace(/\.axtrec$/, '')}.sent.json`;
}
