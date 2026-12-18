// SPDX-License-Identifier: AGPL-3.0-only
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { HttpError } from '../api/errors.js';
import {
  DEFAULT_REQUESTS_PER_MINUTE,
  DEFAULT_SESSION_REQUESTS_PER_MINUTE,
  DEFAULT_SOCKETS_PER_ADDRESS,
} from '../config.js';
import { authOf } from './middleware.js';

/**
 * Every limit, as numbers. 0 turns one off.
 * @typedef {object} Limits
 * @property {number} anonymous API requests a minute per address from anyone not logged in.
 * @property {number} session API requests a minute per login session (staff and volunteers).
 * @property {number} logins Login and PIN tries a minute per address.
 * @property {number} socketsPerAddress Realtime connections open at once per address.
 * @property {number} socketConnectsPerMinute New realtime connections a minute per address.
 * @property {number} socketJoinsPerMinute Stream joins a minute one realtime connection may send.
 * @property {number} replicaFiles Photo files a minute the backup computer may fetch (P12.9c).
 * @property {boolean} [trustProxy] Realtime connections from this computer are counted by their
 *   X-Forwarded-For address (a reverse proxy in front of RM, `config.trustProxy`).
 */

/**
 * Login and PIN tries per minute from one address, counted whether they work or not. Each try
 * runs scrypt, the costliest thing a request can make RM do, so a flood of them with made-up
 * names would slow the whole server down. A person logging volunteers in at the registration
 * desk makes a few a minute. The login throttle (`throttle.js`) separately locks out guessing at
 * one name or role.
 */
export const LOGINS_PER_MINUTE = 10;

/**
 * Stream joins per minute one realtime connection may send. Clients only join and leave streams
 * and ask the time over it (state changes go through HTTP), and a screen joins a few streams when
 * it opens, so even someone flicking between screens stays well under this. Each join can cost a
 * full snapshot of the event's results, which is what a flood would aim at.
 */
export const SOCKET_JOINS_PER_MINUTE = 120;

/**
 * Photo files per minute one address may fetch over the copy stream (P12.9c). Only the paired
 * backup computer can (each request is signed), and it fetches one file at a time, so this is
 * far above what it asks for; it caps the disk reads a stolen pair key could ask for.
 */
export const REPLICA_FILES_PER_MINUTE = 600;

/**
 * The limits for a config. `rateLimit: 0` is the one switch that turns every limit off (the
 * load-test bench and the e2e server, whose traffic all comes from one address).
 * @param {{ rateLimit?: number, sessionRateLimit?: number, socketsPerAddress?: number, trustProxy?: boolean }} [config]
 * @returns {Limits}
 */
export function limitsOf({
  rateLimit = DEFAULT_REQUESTS_PER_MINUTE,
  sessionRateLimit = DEFAULT_SESSION_REQUESTS_PER_MINUTE,
  socketsPerAddress = DEFAULT_SOCKETS_PER_ADDRESS,
  trustProxy = false,
} = {}) {
  const on = rateLimit > 0;
  return {
    trustProxy,
    anonymous: rateLimit,
    session: on ? sessionRateLimit : 0,
    logins: on ? LOGINS_PER_MINUTE : 0,
    socketsPerAddress: on ? socketsPerAddress : 0,
    // New connections a minute: twice the number that may be open, so every device behind one
    // address can drop and reconnect twice a minute, and one setting covers a shared router.
    socketConnectsPerMinute: on ? socketsPerAddress * 2 : 0,
    socketJoinsPerMinute: on ? SOCKET_JOINS_PER_MINUTE : 0,
    replicaFiles: on ? REPLICA_FILES_PER_MINUTE : 0,
  };
}

const MINUTE = 60_000;

/**
 * An address as a key. Whole addresses, IPv6 included: on a club's network every phone has an
 * address in the same IPv6 /64, so grouping by subnet (the library's default) would make them
 * all one client.
 * @param {string | undefined} ip
 */
export function addressKey(ip) {
  return ipKeyGenerator(ip ?? '', false);
}

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/;

/**
 * The address a request comes from. Behind a reverse proxy on this computer (`trustProxy`, the
 * public demo behind Caddy), a request from this computer is the proxy's, and the visitor's address
 * is the last one in X-Forwarded-For (the one the proxy added), as Express's `trust proxy`
 * 'loopback' works out `req.ip`. Otherwise the header is ignored: anyone can send it.
 * @param {{ socket?: { remoteAddress?: string }, headers?: Record<string, string | string[] | undefined> }} req
 * @param {boolean} [trustProxy]
 * @returns {string | undefined}
 */
export function clientAddress(req, trustProxy = false) {
  const remote = req.socket?.remoteAddress;
  if (!trustProxy || !remote || !LOOPBACK.test(remote)) return remote;
  const header = req.headers?.['x-forwarded-for'];
  const list = (Array.isArray(header) ? header.join(',') : (header ?? ''))
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return list.at(-1) ?? remote;
}

/**
 * Settings both limiters share. RM is usually reached directly, so a client's
 * X-Forwarded-For header is ignored (`trust proxy` is off unless `config.trustProxy`) and not worth
 * a warning in the log.
 * @param {string} message
 * @param {import('../api/errors.js').ErrorCode} code
 */
function options(message, code) {
  return /** @type {const} */ ({
    windowMs: MINUTE,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    /** @type {import('express').RequestHandler} */
    handler: (_req, _res, next) => next(new HttpError(code, message, { status: 429 })),
  });
}

/**
 * Middleware: limits requests to the API, so one device can't flood the server on race day.
 * Anyone not logged in is counted per address; staff and event-day volunteers per login session,
 * with a much higher limit than any person or screen reaches (the Time Keeper sends a few
 * requests a minute, and timer hardware doesn't use HTTP at all). Mount it after `loadSession`.
 * @param {Pick<Limits, 'anonymous' | 'session'>} limits
 * @returns {import('express').RequestHandler}
 */
export function apiRateLimit({ anonymous, session }) {
  // A photo upload session (phase-13) is open to anyone at the event, so it counts as not
  // logged in: per address, with the anonymous limit.
  /** @param {import('express').Request} req */
  const counted = (req) => {
    const auth = authOf(req);
    return auth && auth.role !== 'photo_uploader' ? auth : null;
  };
  return rateLimit({
    ...options('Too many requests from this device. Wait a minute and try again.', 'conflict'),
    limit: (req) => (counted(req) ? session : anonymous),
    keyGenerator: (req) => {
      const auth = counted(req);
      return auth ? `session:${auth.session.id}` : `address:${ipKeyGenerator(req.ip ?? '', false)}`;
    },
    skip: (req) => (counted(req) ? session : anonymous) === 0,
  });
}

/**
 * Middleware for the login and worker PIN routes: limits tries per address, logged in or not.
 * @param {Pick<Limits, 'logins'>} limits
 * @returns {import('express').RequestHandler}
 */
export function loginRateLimit({ logins }) {
  return rateLimit({
    ...options(
      'Too many login attempts from this device. Wait a minute and try again.',
      'unauthorized',
    ),
    limit: logins,
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? '', false),
    skip: () => logins === 0,
  });
}

/**
 * Middleware for the copy stream's photo routes (P12.9c): limits files read per address. The copy
 * stream is mounted before the API limit (its long poll would use it up), so its file reads get
 * their own. A refused file is fetched on the copier's next pass.
 * @param {Pick<Limits, 'replicaFiles'>} limits
 * @returns {import('express').RequestHandler}
 */
export function replicaFileRateLimit({ replicaFiles }) {
  return rateLimit({
    ...options('Too many photo files asked for. Wait a minute and try again.', 'conflict'),
    limit: replicaFiles,
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? '', false),
    skip: () => replicaFiles === 0,
  });
}
