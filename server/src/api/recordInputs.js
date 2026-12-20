// SPDX-License-Identifier: AGPL-3.0-only

// Captures API writes for event-day recordings (phase-17 P17.3, "Where inputs are captured"):
// one middleware for every route, so a route added later is covered once it is listed below.
// Every write route is in exactly one of the two lists; a test fails on one that is in neither.

import { authOf } from '../auth/middleware.js';
import { paramsFromPath } from './activity.js';

/**
 * Writes replayed as themselves: they name an event, its entries and runs, or the club, its
 * members and seasons, and need nothing from outside RM.
 */
export const RECORDED_ROUTES = Object.freeze([
  'PATCH /events/:id',
  'POST /events/:id/carry-over',
  'PUT /events/:id/class-run-groups',
  'POST /events/:id/class-run-groups/apply',
  'POST /events/:id/clear-course',
  'POST /events/:id/finish',
  'POST /events/:id/live',
  'DELETE /events/:id/live',
  'POST /events/:id/multi-day',
  'PATCH /events/:id/multi-day',
  'DELETE /events/:id/multi-day',
  'POST /events/:id/next-day',
  'POST /events/:id/participants',
  'POST /events/:id/participants/import',
  'POST /events/:id/queue',
  'PUT /events/:id/queue/order',
  'POST /events/:id/recalc',
  'POST /events/:id/reset-finish',
  'POST /events/:id/reset-start',
  'PUT /events/:id/run-groups',
  'POST /events/:id/session',
  'POST /events/:id/start',
  'POST /events/:id/worker-checkins',
  'PATCH /participants/:id',
  'DELETE /participants/:id',
  'POST /participants/:id/check-in',
  'POST /participants/:id/paid',
  'POST /participants/:id/tech',
  'PATCH /runs/:id',
  'DELETE /runs/:id',
  'POST /runs/:id/change-time-move-up',
  'PUT /runs/:id/cones',
  'POST /runs/:id/left-course',
  'POST /runs/:id/timer-gap',
  'DELETE /runs/:id/queue',
  'POST /runs/:id/swap-driver',
  'PATCH /worker-checkins/:id',
  'DELETE /worker-checkins/:id',
  'PATCH /clubs/:clubId',
  'POST /clubs/:clubId/events',
  'POST /clubs/:clubId/members',
  'POST /clubs/:clubId/members/import',
  'POST /clubs/:clubId/members/merge',
  'POST /clubs/:clubId/seasons',
  'PATCH /members/:id',
  'DELETE /members/:id',
  'PATCH /seasons/:id',
  'DELETE /seasons/:id',
  'PUT /seasons/:id/classes',
  'PUT /seasons/:id/points-tables',
  'POST /seasons/:id/recalc',
]);

/**
 * Writes never recorded as themselves (phase-17 "Never recorded"): sign-in, passwords and PINs,
 * users, backups and restores, server and hardware settings, photo bytes, and writes that reach
 * outside RM (MSR, live.axti.me). What one of these changes in a recorded event (an MSR import,
 * a photo on an entry) still reaches the recording as a `change` input, without the tables a
 * recording never holds.
 */
export const NOT_RECORDED_ROUTES = Object.freeze([
  // Event-day recordings themselves (P17.6): a note is a `mark` input of its own; sending and
  // the keep limits change nothing an event replay needs.
  'POST /events/:eventId/recordings/marks',
  'POST /events/:eventId/recordings/:name/send',
  'PUT /server/recordings',
  'POST /auth/login',
  // A handoff pass signs in on the computer that took over (P12.9): a credential, never replayed.
  'POST /lan/handoff',
  'POST /auth/logout',
  'POST /auth/password',
  'POST /setup',
  'POST /setup/usb-restore',
  'POST /clubs',
  'POST /clubs/:clubId/users',
  'PATCH /users/:id',
  'DELETE /users/:id',
  'POST /users/:id/reset-password',
  'POST /events/:id/worker-login',
  'POST /events/:id/worker-pins',
  'DELETE /events/:id/worker-pins/:role',
  'POST /backups',
  'PUT /backups/daily',
  'POST /backups/:name/restore',
  'POST /backups/restore',
  'PUT /usb-backup',
  'DELETE /usb-backup',
  'POST /usb-backup/remove',
  'POST /usb-backup/restore',
  // Pairing a backup computer (P12.6): about this computer, not the event.
  'POST /backup-computer/window',
  'DELETE /backup-computer/window',
  'POST /backup-computer/confirm',
  'POST /backup-computer/take-over',
  'POST /backup-computer/hand-over',
  'DELETE /backup-computer',
  'POST /backup-computer/replace',
  'POST /backup-computer/replace/confirm',
  'DELETE /backup-computer/replace',
  'POST /setup/backup-computer',
  'POST /setup/backup-computer/confirm',
  'DELETE /setup/backup-computer',
  'DELETE /setup/backup-computer/pair',
  'POST /replica/pair/hello',
  'POST /replica/pair/reveal',
  'POST /replica/pair/confirm',
  'POST /replica/pair/status',
  'POST /replica/unpair',
  'POST /replica/changes',
  'POST /replica/snapshot',
  'POST /replica/photos',
  'POST /replica/photo',
  'POST /replica/term',
  'POST /replica/prove',
  'POST /replica/take-over',
  'POST /clubs/:clubId/cloud-backups',
  'DELETE /clubs/:clubId/cloud-backups/:id',
  'POST /clubs/:clubId/cloud-backups/:id/restore',
  'POST /rm-import/preview',
  'POST /rm-import/apply',
  'POST /server/updates/check',
  'POST /server/updates/download',
  'DELETE /server/updates/download',
  'PUT /hardware',
  'POST /hardware/start',
  'POST /hardware/stop',
  'POST /hardware/restart',
  'POST /hardware/reset-start',
  'POST /hardware/reset-finish',
  'POST /hardware/reset-all',
  'POST /hardware/replay',
  'POST /timer-test/start',
  'POST /timer-test/stop',
  'POST /timer-test/mark',
  'POST /timer-test/recordings/:name/send',
  'POST /events/:eventId/timer-recording/send',
  'POST /demo',
  'DELETE /demo',
  'POST /demo/refresh',
  'PUT /demo/timer',
  'PUT /clubs/:clubId/msr',
  'DELETE /clubs/:clubId/msr',
  'POST /clubs/:clubId/msr/test',
  'POST /clubs/:clubId/msr/members',
  'POST /events/:id/msr/entries',
  'PUT /clubs/:clubId/sync',
  'PUT /clubs/:clubId/sync/prompt',
  'POST /clubs/:clubId/sync/test',
  'POST /clubs/:clubId/sync/link',
  'DELETE /clubs/:clubId/sync/link',
  'POST /clubs/:clubId/sync/link/code',
  'POST /clubs/:clubId/sync/disconnect',
  'POST /events/:id/sync',
  // Deleting the recorded event removes its recordings (the plan's "Size and keeping").
  'DELETE /events/:id',
  'POST /events/:id/course-map',
  'DELETE /events/:id/course-map',
  // Free text that may name people, and no result depends on it.
  'POST /events/:id/announcements',
  'DELETE /announcements/:id',
  'POST /events/:id/photos',
  'POST /events/:id/photos/approve',
  'POST /events/:id/photo-blocks',
  'POST /events/:id/photo-sessions',
  'POST /clubs/:clubId/photo-fetch',
  'PATCH /photos/:id',
  'DELETE /photos/:id',
  'PUT /photos/:id/display',
  'PUT /photos/:id/original',
  'PUT /photos/:id/thumb',
  'POST /photos/:id/save-for-car',
  'POST /members/:id/car-photos',
  'PUT /members/:id/car-photo',
]);

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** The first part of a path names the row a write is about. */
const SCOPE = /^\/(events|participants|runs|worker-checkins|members|seasons|clubs)\/(\d+)(?:\/|$)/i;

/**
 * @param {readonly string[]} routes
 * @returns {{ method: string, pattern: string, test: RegExp }[]}
 */
const compile = (routes) =>
  routes.map((r) => {
    const [method, pattern] = r.split(' ');
    const source = pattern
      .split('/')
      .map((part) => (part.startsWith(':') ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      .join('/');
    // Express matches paths case-insensitively and with or without a trailing slash.
    return { method, pattern, test: new RegExp(`^${source}/?$`, 'i') };
  });

const RECORDED = compile(RECORDED_ROUTES);

/**
 * The recorded route a write matches, if any.
 * @param {string} method
 * @param {string} path Below /api/v1, without the query.
 */
export function recordedRoute(method, path) {
  return RECORDED.find((r) => r.method === method && r.test.test(path))?.pattern ?? null;
}

/**
 * Ids a response returned, so a replay can map the ids it gets to the recorded ones: top-level
 * `id`, and the `id` of each top-level object (`{ participant: { id } }` → `participant`).
 * @param {unknown} body
 * @returns {Record<string, number>}
 */
export function createdIds(body) {
  /** @type {Record<string, number>} */
  const out = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) return out;
  for (const [key, value] of Object.entries(body)) {
    if (key === 'id' && Number.isSafeInteger(value)) out.id = /** @type {number} */ (value);
    else if (value && typeof value === 'object' && Number.isSafeInteger(value.id)) {
      out[key] = value.id;
    }
  }
  return out;
}

/**
 * @param {import('../auth/middleware.js').Auth | null} auth
 * @returns {import('../services/recording.js').Actor | null}
 */
function actorOf(auth) {
  if (!auth) return null;
  if (auth.user) return { kind: 'user', id: auth.user.id, role: auth.role, clubId: auth.clubId };
  return { kind: 'worker', role: auth.role, eventId: auth.eventId };
}

/**
 * The middleware. Placed after the session is loaded and bodies are parsed.
 * @param {object} deps
 * @param {ReturnType<typeof import('../services/recording.js').createRecordingService>} deps.recorder
 * @param {(kind: any, id: number) => { eventId: number | null, clubId: number } | null} deps.scopeOf
 * @param {() => number} deps.clock
 * @returns {import('express').RequestHandler}
 */
export function recordInputs({ recorder, scopeOf, clock }) {
  return (req, res, next) => {
    if (!WRITES.has(req.method)) return next();
    const path = req.path.length > 1 ? req.path.replace(/\/$/, '') : req.path;
    const route = recordedRoute(req.method, path);
    const auth = authOf(req);
    if (!route || !auth) {
      // Not recorded as itself (or from nobody signed in, which is refused anyway and must not
      // start a recording). What it writes still reaches a recording row by row.
      if (req.method === 'DELETE' && /^\/events\/\d+$/i.test(path)) {
        const eventId = Number(path.split('/')[2]);
        res.once('finish', () => {
          if (res.statusCode < 300) recorder.forgetEvent(eventId);
        });
      }
      return recorder.runOther(next);
    }
    let scope = null;
    try {
      const match = SCOPE.exec(path);
      scope = match ? scopeOf(match[1].toLowerCase(), Number(match[2])) : null;
    } catch {
      scope = null;
    }
    const at = clock();
    /** @type {Record<string, number>} */
    let created = {};
    const json = res.json.bind(res);
    res.json = (body) => {
      created = createdIds(body);
      return json(body);
    };
    recorder.runRequest(scope ?? {}, (ctx) => {
      if (ctx.recs.length) {
        // 'close' comes for every request, also one the client gave up on, so no input is left
        // on its way (holding back the inputs after it).
        res.once('close', () =>
          // On the next turn, after the change log has said what the request committed.
          setImmediate(() => {
            try {
              recorder.finishRequest(ctx, {
                at,
                actor: actorOf(auth),
                method: req.method,
                route,
                params: paramsFromPath(route, path),
                query: req.query,
                body: req.body,
                status: res.statusCode,
                created,
              });
            } catch {
              // Recording never fails a request.
            }
          }),
        );
      }
      next();
    });
  };
}
