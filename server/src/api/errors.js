// SPDX-License-Identifier: AGPL-3.0-only

/** @typedef {'validation'|'unauthorized'|'forbidden'|'not_found'|'conflict'|'internal'} ErrorCode */

/** @type {Record<ErrorCode, number>} */
const STATUS = {
  validation: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  internal: 500,
};

/**
 * An error that the API turns into `{ error: { code, message, fields?, reason? } }` (conventions
 * §5). `reason` is a fixed word an app can act on where the code alone isn't enough, for example
 * `not_checked_in` when the queue check refuses a car.
 * Throw it from a route handler; Express 5 passes rejected promises to the error handler.
 */
export class HttpError extends Error {
  name = 'HttpError';

  /**
   * @param {ErrorCode} code
   * @param {string} message Safe to show to the user.
   * @param {{ status?: number, fields?: Record<string, string>, reason?: string }} [options]
   */
  constructor(code, message, { status, fields, reason } = {}) {
    super(message);
    this.code = code;
    this.status = status ?? STATUS[code];
    this.fields = fields;
    this.reason = reason;
  }
}

/**
 * Build the JSON error body.
 * @param {ErrorCode} code
 * @param {string} message
 * @param {Record<string, string>} [fields]
 * @param {string} [reason]
 */
export function errorBody(code, message, fields, reason) {
  return {
    error: { code, message, ...(fields ? { fields } : {}), ...(reason ? { reason } : {}) },
  };
}
