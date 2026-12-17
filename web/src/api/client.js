// SPDX-License-Identifier: AGPL-3.0-only

// Every network call from the web app goes through here (conventions §7).

import { CLIENT_HEADER, CLIENT_NAME } from './clientName.js';

/** An error response from the API: `{ error: { code, message, fields?, reason? } }`. */
export class ApiError extends Error {
  name = 'ApiError';

  /**
   * @param {number} status HTTP status, or 0 when the server couldn't be reached.
   * @param {string} code One of the API error codes, or 'network'.
   * @param {string} message
   * @param {Record<string, string>} [fields] Per-field validation messages.
   * @param {string} [reason] A fixed word for what went wrong, where the code isn't enough (for
   *   example `not_checked_in` when the queue check refuses a car).
   */
  constructor(status, code, message, fields, reason) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
    this.reason = reason;
  }
}

/** Called on a 401; main.js sets it to end the session and return to the login page. */
let onUnauthorized = () => {};

/** @param {() => void} handler */
export function setUnauthorizedHandler(handler) {
  onUnauthorized = handler;
}

/** The session is known to be over without a 401 (a role sign-in reached its end time). */
export function reportUnauthorized() {
  onUnauthorized();
}

/**
 * @param {string} method
 * @param {string} path Relative to /api/v1, for example '/health'.
 * @param {unknown} [body]
 * @param {{ signal?: AbortSignal, fetch?: typeof fetch, file?: Blob }} [options] `file` sends a
 *   file as the raw body instead of JSON.
 * @returns {Promise<any>}
 */
export async function request(method, path, body, { signal, fetch: doFetch = fetch, file } = {}) {
  /** @type {RequestInit} */
  const init = {
    method,
    signal,
    credentials: 'same-origin',
    headers: { accept: 'application/json', [CLIENT_HEADER]: CLIENT_NAME },
  };
  // Every write is JSON, even without a body: the server refuses other content types as a CSRF
  // guard (phase-01 "Sessions").
  if (file) {
    // Uploads send the file itself; the custom header is the server's CSRF check for them.
    init.headers = {
      ...init.headers,
      'content-type': file.type || 'application/octet-stream',
      'x-axtime-upload': '1',
    };
    init.body = file;
  } else {
    if (method !== 'GET') init.headers = { ...init.headers, 'content-type': 'application/json' };
    if (body !== undefined) init.body = JSON.stringify(body);
  }

  let res;
  /** @type {string} */
  let text;
  try {
    res = await doFetch(`/api/v1${path}`, init);
    // Read the body inside the try: the connection can drop after the headers arrive.
    text = await res.text();
  } catch (err) {
    if (isAbort(err)) throw err;
    throw networkError();
  }

  const isJson = res.headers.get('content-type')?.includes('application/json');
  let data = null;
  if (isJson && text !== '') {
    try {
      data = JSON.parse(text);
    } catch {
      // A successful reply we can't read must not look like success with no data.
      if (res.ok) {
        throw new ApiError(res.status, 'internal', 'The server sent a reply that cannot be read.');
      }
    }
  }
  if (res.ok) return res.status === 204 ? null : data;

  if (res.status === 401) onUnauthorized();
  const error = data?.error;
  throw new ApiError(
    res.status,
    error?.code ?? 'internal',
    error?.message ?? `Request failed (${res.status})`,
    error?.fields,
    error?.reason,
  );
}

/** @param {unknown} err */
function isAbort(err) {
  return err instanceof DOMException && err.name === 'AbortError';
}

function networkError() {
  return new ApiError(0, 'network', 'Cannot reach the AXti.me server. Check the Wi-Fi connection.');
}

/** @param {string} path @param {{ signal?: AbortSignal }} [options] */
export const get = (path, options) => request('GET', path, undefined, options);
/** @param {string} path @param {unknown} [body] @param {{ signal?: AbortSignal }} [options] */
export const post = (path, body, options) => request('POST', path, body, options);
/** @param {string} path @param {unknown} [body] @param {{ signal?: AbortSignal }} [options] */
export const patch = (path, body, options) => request('PATCH', path, body, options);
/** @param {string} path @param {unknown} [body] @param {{ signal?: AbortSignal }} [options] */
export const put = (path, body, options) => request('PUT', path, body, options);
/** @param {string} path @param {{ signal?: AbortSignal }} [options] */
export const del = (path, options) => request('DELETE', path, undefined, options);
/**
 * Send a file as the raw request body.
 * @param {string} path
 * @param {Blob} file
 * @param {{ signal?: AbortSignal }} [options]
 */
export const upload = (path, file, options) =>
  request('POST', path, undefined, { ...options, file });

/**
 * Fetches a file from the API for the page to save: the request carries `X-AXTime-Client` like
 * every other (the activity log names the app), and a refusal throws an ApiError the page can
 * show instead of a downloaded error page.
 * @param {string} path Relative to /api/v1.
 * @param {string} fileName The name to save as when the server gives none.
 * @param {{ fetch?: typeof fetch }} [options]
 * @returns {Promise<{ blob: Blob, fileName: string, headers: Headers }>}
 */
export async function download(path, fileName, { fetch: doFetch = fetch } = {}) {
  let res;
  try {
    res = await doFetch(`/api/v1${path}`, {
      credentials: 'same-origin',
      headers: { [CLIENT_HEADER]: CLIENT_NAME },
    });
  } catch (err) {
    if (isAbort(err)) throw err;
    throw networkError();
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiError(
      res.status,
      body?.error?.code ?? 'internal',
      body?.error?.message ?? `The download failed (${res.status}).`,
    );
  }
  const blob = await res.blob();
  const named = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '');
  return { blob, fileName: named?.[1] ?? fileName, headers: res.headers };
}
