// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { Router } from 'express';
import { authOf, requirePermission } from '../auth/middleware.js';
import { formatCsv } from '../domain/csv.js';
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
 * Middleware for the API router, after the session is known: one activity line per write, per
 * failed read by staff and per server error; other reads are only counted. Nothing from the body
 * is kept. Mount it before the rate limit, so a refused 429 is in the log too.
 *
 * @param {object} deps
 * @param {ReturnType<typeof import('../services/activity.js').createActivityLog>} deps.activity
 * @param {(eventId: number) => number | null} deps.clubOfEvent
 * @param {() => number} [deps.clock]
 * @returns {import('express').RequestHandler}
 */
export function captureActivity({ activity, clubOfEvent, clock = Date.now }) {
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
        const auth = authOf(req);
        const status = res.statusCode;
        const read = req.method === 'GET' || req.method === 'HEAD';
        const client = parseClient(req.get(CLIENT_HEADER));
        // A visitor's 4xx on a read is noise (a closed results page, an old link); staff's isn't.
        if (read && status < 500 && (status < 400 || !auth)) {
          activity.countRead({ staff: auth !== null, app: client.app, at: clock() });
          return;
        }
        const pattern = req.route?.path;
        const below = req.originalUrl.split('?')[0].replace(/^\/api\/v1/, '') || '/';
        // An unknown endpoint has no pattern; its path is cut short (it is what someone typed).
        const action = `${req.method} ${typeof pattern === 'string' ? pattern : below.slice(0, 120)}`;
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
          errorCode: status >= 400 ? (res.locals.activityError ?? null) : null,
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
    const { limit, ...filter } = parseBody(ActivityQuerySchema, req.query);
    // One more than asked tells the page whether there is an older page.
    const rows = activity.list({ ...filter, clubIds: scopeOf(req), limit: limit + 1 });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ items: rows.slice(0, limit), more: rows.length > limit });
  });

  router.get('/activity.csv', manage, (req, res) => {
    const { ip, ...filter } = parseBody(ActivityCsvQuerySchema, req.query);
    const rows = activity.list({ ...filter, clubIds: scopeOf(req), limit: 50_000 });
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
