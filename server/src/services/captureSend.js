// SPDX-License-Identifier: AGPL-3.0-only

// Sending a timer test recording to the AXti.me developers (P5.9, part 3): a zip of the capture
// with its draft truth and report, either downloaded (the club sends it however it likes) or
// uploaded to live.axti.me with no account. Uploads stay private on live: a developer reads
// them, and only one a developer picks becomes a test fixture, anonymized (Chris, 2026-12-16).
//
// Online only when someone presses Send (AGENTS.md §2.2), like Check for updates.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { CONSENT_TEXT } from '../domain/captureKit/terms.js';
import { sideFiles } from '../hardware/session.js';

export { CONSENT_TEXT };

/** live.axti.me's upload limit; a guided test is far smaller. */
export const MAX_SEND_BYTES = 5 * 1024 * 1024;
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

/** @param {number} status */
function messageFor(status) {
  if (status === 503)
    return 'live.axti.me isn’t taking recordings right now. Download the zip, or try again later.';
  if (status === 404)
    return 'live.axti.me isn’t taking recordings yet. Download the zip and send it instead.';
  if (status === 408)
    return 'The upload took too long. Try again on a better connection, or download the zip.';
  if (status === 413) return 'This recording is too big to send. Download the zip instead.';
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
  return {
    enabled,

    /**
     * The receipt for a recording already sent, if any.
     * @param {string} file
     * @returns {{ id: string, sentAt: string } | null}
     */
    receipt(file) {
      try {
        const value = JSON.parse(readFileSync(path.join(dir, sentFile(file)), 'utf8'));
        return typeof value?.id === 'string'
          ? { id: value.id, sentAt: String(value.sentAt) }
          : null;
      } catch {
        return null;
      }
    },

    /** @param {string} file */
    pack(file) {
      return packCapture(dir, file, { version, now: clock() });
    },

    /**
     * Uploads a recording (rm-live's contract: POST /api/v1/captures, the raw zip, `X-Capture-*`
     * headers URL-encoded, 201 with a receipt). Throws an Error whose message a person can act on.
     * @param {string} file
     * @param {{ mode?: 'guided' | 'live' | 'event-day', club?: string, note?: string }} about
     *   `mode` defaults to the capture header's
     * @returns {Promise<{ id: string, sentAt: string }>}
     */
    async send(file, about) {
      if (!enabled)
        throw new Error(
          'Sending to live.axti.me is turned off on this computer. Download the zip instead.',
        );
      const zip = packCapture(dir, file, { version, now: clock() });
      if (zip.length > MAX_SEND_BYTES) throw new Error(messageFor(413));
      const headers = {
        'content-type': 'application/zip',
        // The club ticked the box: live keeps what it agreed to with the upload.
        'x-capture-consent': 'test-data',
        'x-capture-mode': about.mode ?? headerOf(dir, file).mode ?? 'live',
        ...header('x-capture-timer', timerLabel(dir, file), 100),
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
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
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
        throw new Error(
          'live.axti.me answered, but without a receipt. Download the zip to be sure.',
        );
      }
      const receipt = { id, sentAt: new Date(clock()).toISOString() };
      writeFileSync(
        path.join(dir, sentFile(file)),
        `${JSON.stringify({ ...receipt, url: base }, null, 2)}\n`,
        {
          mode: 0o600,
        },
      );
      return receipt;
    },
  };
}
