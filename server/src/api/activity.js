// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { Router } from 'express';
import { authOf, requirePermission } from '../auth/middleware.js';
import { SESSION_COOKIE } from '../auth/sessions.js';
import { formatCsv } from '../domain/csv.js';
import { HttpError } from './errors.js';
import { ActivityCsvQuerySchema, ActivityQuerySchema } from './schemas/activity.js';
import { parseBody } from './validate.js';

/** The header every AXti.me app sends with its name and version: `web/3.0.0`, `ios/1.0.3`. */
export const CLIENT_HEADER = 'x-axtime-client';

const CLIENT_PATTERN = /^([a-z][a-z0-9-]{0,19})\/([0-9A-Za-z.+-]{1,40})$/;

/**
 * The app and version from an `X-AXTime-Client` value; 'unknown' for anything else (an old app, a
 * script, a browser opening an API link), so a made-up value can't fill the log with junk.
 * @param {unknown} value
 * @returns {{ app: string, appVersion: string | null }}
 */
export function parseClient(value) {
  const match = typeof value === 'string' ? CLIENT_PATTERN.exec(value.trim()) : null;
  return match ? { app: match[1], appVersion: match[2] } : { app: 'unknown', appVersion: null };
}

/**
 * An address as people read it: IPv4 addresses arrive as `::ffff:192.168.1.20` on a dual-stack
 * server.
 * @param {string | undefined | null} address
 */
export function plainIp(address) {
  if (!address) return null;
  return address.startsWith('::ffff:') ? address.slice(7) : address;
}

/** A short, stable tag for a session, so rows of one device line up without the token. */
export function sessionTag(/** @type {string} */ sessionId) {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 8);
}

/**
 * Who a request or socket came from, as the log names them.
 * @param {import('../auth/middleware.js').Auth | null} auth
 */
export function actorOf(auth) {
  if (!auth) return { actor: 'visitor', role: null, session: null };
  return {
    actor: auth.user ? auth.user.username : `worker:${auth.role}`,
    role: auth.role,
    session: sessionTag(auth.session.id),
  };
}

/**
 * The route's parameters, read from the path. Express empties `req.params` when a route passes an
 * error on (a 403 from `requirePermission`), so they are matched again here from the route's own
 * pattern, which Express keeps.
 * @param {string} pattern For example '/events/:eventId/timing/finish'.
 * @param {string} path The request path below /api/v1.
 * @returns {Record<string, string>}
 */
export function paramsFromPath(pattern, path) {
  const want = pattern.split('/');
  const got = path.split('/');
  /** @type {Record<string, string>} */
  const params = {};
  if (want.length !== got.length) return params;
  want.forEach((part, i) => {
    if (part.startsWith(':')) params[part.slice(1)] = got[i];
  });
  return params;
}

/** @param {string | undefined} value */
function idOf(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * The session a response just started (a sign-in), from its Set-Cookie header, or null.
 * @param {import('express').Response} res
 */
function newSessionCookie(res) {
  const header = res.getHeader('set-cookie');
  const values = Array.isArray(header) ? header : header === undefined ? [] : [String(header)];
  const prefix = `${SESSION_COOKIE}=`;
  const value = values.find((v) => v.startsWith(prefix))?.split(';')[0];
  return value && value.length > prefix.length ? value : null;
}

/** Lines in one CSV download at most; a narrower time range gets the rest. */
export const CSV_MAX_ROWS = 50_000;

/**
 * Middleware for the API router, after the session is known: one activity line per write by
 * someone signed in, per failed read by staff and per server error. Visitors' reads and refusals
 * are counted per minute instead (by address for refusals), so a crowd of phones or someone
 * sending junk can't bury the rest. Nothing from the body is kept. Mount it before the rate
 * limit, so a refused 429 is in the log too.
 *
 * @param {object} deps
 * @param {ReturnType<typeof import('../services/activity.js').createActivityLog>} deps.activity
 * @param {(eventId: number) => number | null} deps.clubOfEvent
 * @param {(cookieHeader: string) => import('../auth/middleware.js').Auth | null} deps.resolveAuth
 *   Names who just signed in, from the session cookie the sign-in set.
 * @param {() => number} [deps.clock]
 * @returns {import('express').RequestHandler}
 */
export function captureActivity({ activity, clubOfEvent, resolveAuth, clock = Date.now }) {
  return (req, res, next) => {
    const started = performance.now();
    // Remember the error code of a refusal: every error response goes through res.json.
    const json = res.json.bind(res);
    res.json = (/** @type {any} */ body) => {
      const code = body?.error?.code;
      if (typeof code === 'string') res.locals.activityError = code.slice(0, 40);
      return json(body);
    };
    res.on('finish', () => {
      try {
        const status = res.statusCode;
        // A sign-in starts its session in this very request: name who signed in, not a visitor.
        const signIn = authOf(req) ? null : newSessionCookie(res);
        const auth = authOf(req) ?? (signIn ? resolveAuth(signIn) : null);
        const read = req.method === 'GET' || req.method === 'HEAD';
        const client = parseClient(req.get(CLIENT_HEADER));
        const errorCode = status >= 400 ? (res.locals.activityError ?? null) : null;
        // Reads that work are counted per minute, by result. A staff member's failed read gets a
        // line of its own; a visitor's is counted per address below, like other refusals.
        if (read && status < 400) {
          activity.countRead({ staff: auth !== null, app: client.app, at: clock(), status });
          return;
        }
        const pattern = req.route?.path;
        const below = req.originalUrl.split('?')[0].replace(/^\/api\/v1/, '') || '/';
        // An unknown endpoint has no pattern. Staff see the path (cut short: it's what someone
        // typed); a visitor's is left out, so made-up paths can't make lines of their own.
        const route =
          typeof pattern === 'string' ? pattern : auth ? below.slice(0, 120) : '(no such endpoint)';
        const action = `${req.method} ${route}`;
        // A visitor's refusals (a wrong password, a 429, junk) are counted per address and minute.
        if (!auth && status >= 400 && status < 500) {
          activity.count({
            actor: 'visitor',
            action,
            status,
            ip: plainIp(req.ip),
            app: client.app,
            errorCode,
            at: clock(),
          });
          return;
        }
        const params = typeof pattern === 'string' ? paramsFromPath(pattern, below) : {};
        const eventId =
          idOf(params.eventId) ??
          (typeof pattern === 'string' && pattern.startsWith('/events/:id')
            ? idOf(params.id)
            : null) ??
          auth?.eventId ??
          null;
        const clubId =
          idOf(params.clubId) ?? (eventId === null ? null : clubOfEvent(eventId)) ?? auth?.clubId;
        activity.record({
          at: clock(),
          ...actorOf(auth),
          clubId: clubId ?? null,
          eventId,
          ip: plainIp(req.ip),
          ...client,
          action,
          status,
          errorCode,
          ms: Math.round(performance.now() - started),
        });
      } catch {
        // The log must never break a request; a bad line is simply not written.
      }
    });
    next();
  };
}

const CSV_HEADER = [
  'Time',
  'Who',
  'Role',
  'Club',
  'Event',
  'Session',
  'App',
  'Version',
  'Action',
  'Result',
  'Error',
  'ms',
  'Count',
];

/**
 * The Activity page (Server settings): the owner sees every line; a club admin only their club's.
 *
 * @param {object} deps
 * @param {ReturnType<typeof import('../services/activity.js').createActivityLog>} deps.activity
 * @returns {import('express').Router}
 */
export function activityRouter({ activity }) {
  const router = Router();
  const manage = requirePermission('server.manage');

  /** @param {import('express').Request} req */
  function scopeOf(req) {
    const auth = authOf(req);
    if (auth?.role === 'owner') return undefined;
    return auth?.clubId == null ? [] : [auth.clubId];
  }

  router.get('/activity', manage, (req, res) => {
    const { limit, beforeAt, beforeId, ...filter } = parseBody(ActivityQuerySchema, req.query);
    const before =
      beforeAt !== undefined && beforeId !== undefined ? { at: beforeAt, id: beforeId } : undefined;
    // One more than asked tells the page whether there is an older page.
    const rows = activity.list({ ...filter, before, clubIds: scopeOf(req), limit: limit + 1 });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ items: rows.slice(0, limit), more: rows.length > limit });
  });

  router.get('/activity.csv', manage, (req, res) => {
    const { ip, ...filter } = parseBody(ActivityCsvQuerySchema, req.query);
    const found = activity.list({ ...filter, clubIds: scopeOf(req), limit: CSV_MAX_ROWS + 1 });
    // A busy install can have more: the newest go, and the page says the rest were left out.
    const rows = found.slice(0, CSV_MAX_ROWS);
    if (found.length > CSV_MAX_ROWS) res.setHeader('X-AXTime-Truncated', String(CSV_MAX_ROWS));
    const header = ip ? [...CSV_HEADER.slice(0, 6), 'IP', ...CSV_HEADER.slice(6)] : CSV_HEADER;
    const lines = rows.map((r) => {
      const line = [
        new Date(r.at).toISOString(),
        r.actor,
        r.role ?? '',
        r.clubId === null ? '' : String(r.clubId),
        r.eventId === null ? '' : String(r.eventId),
        r.session ?? '',
        r.app,
        r.appVersion ?? '',
        r.action,
        r.status === null ? '' : String(r.status),
        r.errorCode ?? '',
        r.ms === null ? '' : String(r.ms),
        String(r.count),
      ];
      if (ip) line.splice(6, 0, r.ip ?? '');
      return line;
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="axtime-activity.csv"');
    res.setHeader('Cache-Control', 'no-store');
    // The BOM makes Excel read the file as UTF-8.
    res.send(`\uFEFF${formatCsv([header, ...lines])}`);
  });

  return router;
}

/**
 * When activity.db couldn't be opened (the server started without the log): the Activity page
 * gets a reason it can show instead of a 404.
 * @returns {import('express').Router}
 */
export function activityUnavailable() {
  const router = Router();
  router.get(['/activity', '/activity.csv'], requirePermission('server.manage'), () => {
    throw new HttpError(
      'conflict',
      'The activity log isn’t available: its file couldn’t be opened when RM started. See the server log.',
    );
  });
  return router;
}
