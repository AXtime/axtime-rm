// SPDX-License-Identifier: AGPL-3.0-only

// Handoff passes (phase 12, P12.9): a signed-in phone or tablet on the main computer's numbered
// address can move to the backup computer after a takeover and stay signed in. The pass is handed
// out in advance (the main computer is dead when it is needed) with every `GET /lan` a signed-in
// page makes, and only the computer that took over (a higher term) accepts it, once.

import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { sessionStore, workerSessionTtlMs } from '../auth/sessions.js';
import { sessionsRepo } from '../db/repos/sessions.js';

/** How long a pass works: long enough for a takeover, short enough to be worthless after. */
export const PASS_TTL_MS = 10 * 60 * 1000;

/**
 * What a pass says, signed.
 * @typedef {object} PassBody
 * @property {string} s Session id (the token's hash, never the token).
 * @property {number} t The term of the computer that issued it.
 * @property {string} n A one-time nonce.
 * @property {number} e When it stops working, epoch ms.
 */

/**
 * The key both computers of a pair derive from their shared signing key: a pass can't be made
 * from anything else either one sends.
 * @param {string} macKey base64url, from pairing.
 * @returns {Buffer}
 */
export function passKey(macKey) {
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(macKey, 'base64url'), Buffer.alloc(0), 'axtime-handoff', 32),
  );
}

/**
 * @param {Buffer} key
 * @param {PassBody} body
 * @returns {string} `<body>.<signature>`, both base64url.
 */
export function signPass(key, body) {
  const payload = Buffer.from(JSON.stringify(body)).toString('base64url');
  const mac = createHmac('sha256', key).update(payload).digest('base64url');
  return `${payload}.${mac}`;
}

/**
 * Checks a pass's signature and shape (not its expiry, term or nonce).
 * @param {Buffer} key
 * @param {string} pass
 * @returns {PassBody | null}
 */
export function readPass(key, pass) {
  const [payload, mac, extra] = String(pass).split('.');
  if (!payload || !mac || extra !== undefined) return null;
  const want = createHmac('sha256', key).update(payload).digest();
  const got = Buffer.from(mac, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const body = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (
      typeof body?.s !== 'string' ||
      !Number.isInteger(body.t) ||
      typeof body.n !== 'string' ||
      !Number.isFinite(body.e)
    ) {
      return null;
    }
    return /** @type {PassBody} */ (body);
  } catch {
    return null;
  }
}

/**
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {ReturnType<typeof import('./standby.js').createStandbyService>} deps.standby
 * @param {() => number} [deps.clock]
 */
export function createHandoff({ db, standby, clock = Date.now }) {
  /** Nonces already used, until their pass would have run out anyway. */
  const used = new Map();

  /**
   * The pair's clock: the one both computers sign in (P12.7), the original main computer's.
   * A pass is timed by it, so one computer running ahead of the other neither refuses a fresh
   * pass nor stretches an old one.
   */
  const offset = () => standby.node().clockOffset ?? 0;
  const pairNow = () => clock() + offset();

  const keyOf = () => {
    const keys = standby.node().keys;
    return keys ? passKey(keys.mac) : null;
  };

  /** @param {{ userId: number | null, role: string, expiresAt: number, createdAt: number }} row */
  const endOf = (row) =>
    row.userId == null
      ? Math.min(row.expiresAt, row.createdAt + workerSessionTtlMs(row.role))
      : row.expiresAt;

  return {
    /**
     * A pass for this signed-in session, on a paired main computer; null otherwise.
     * @param {{ id: string, expiresAt: number }} session
     * @returns {{ pass: string, expiresAt: number } | null}
     */
    issue(session) {
      const node = standby.node();
      const key = keyOf();
      if (node.role !== 'primary' || !key) return null;
      const e = Math.min(pairNow() + PASS_TTL_MS, session.expiresAt + offset());
      const pass = signPass(key, {
        s: session.id,
        t: node.term,
        n: randomBytes(12).toString('base64url'),
        e,
      });
      // By this computer's clock, for the page (which sends the pass whatever it thinks).
      return { pass, expiresAt: e - offset() };
    },

    /**
     * On the computer that took over: a new session like the one the pass was made for, with the
     * same person, role and end. Refused unless this computer's term is higher than the pass's,
     * the pass is unused and in time, and the session is still there.
     * @param {string} pass
     * @param {{ userAgent?: string | null }} [options]
     * @returns {{ token: string, session: import('../auth/sessions.js').Session } | { problem: string }}
     */
    redeem(pass, { userAgent = null } = {}) {
      const node = standby.node();
      const key = keyOf();
      const now = clock();
      const pairTime = pairNow();
      for (const [nonce, until] of used) if (until <= pairTime) used.delete(nonce);
      const body = key ? readPass(key, pass) : null;
      if (!body) return { problem: 'That sign-in pass isn’t valid here.' };
      if (body.e <= pairTime) return { problem: 'That sign-in pass has run out. Please sign in.' };
      if (node.role !== 'primary' || !(node.term > body.t)) {
        return { problem: 'This computer hasn’t taken over: sign in on the main computer.' };
      }
      if (used.has(body.n)) return { problem: 'That sign-in pass was already used.' };
      const row = sessionsRepo(db).get(body.s);
      if (!row || endOf(row) <= now) return { problem: 'That sign-in has ended. Please sign in.' };
      const made = sessionStore(db).create({
        userId: row.userId,
        role: row.role,
        clubId: row.clubId,
        eventId: row.eventId,
        workerPinId: row.workerPinId,
        expiresAt: endOf(row),
        userAgent,
      });
      // Only once signing in worked, so a failed try (a database still switching) can be retried.
      used.set(body.n, body.e);
      return made;
    },
  };
}
