// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import * as v from 'valibot';
import { authOf, requireAuth } from '../auth/middleware.js';
import { sessionCookie } from '../auth/sessions.js';
import { auditRepo } from '../db/repos/audit.js';
import { usersRepo } from '../db/repos/users.js';
import { HttpError } from './errors.js';
import { parseBody } from './validate.js';

export const HandoffSchema = v.strictObject({
  pass: v.pipe(v.string('Send the sign-in pass'), v.minLength(1), v.maxLength(1000)),
});

/**
 * Handoff passes (phase 12, P12.9): a signed-in page on the main computer keeps one, fetched
 * every few minutes, and after a takeover opens the backup computer with it to stay signed in.
 *
 * - `GET /lan/handoff`, signed in: a pass for this session on a paired main computer (or
 *   `{ pass: null }`).
 * - `POST /lan/handoff`, public (the pass is the credential, like a password at sign-in): on the
 *   computer that took over, signs in as the pass's session and sets the cookie.
 *
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {ReturnType<typeof import('../services/handoff.js').createHandoff>} deps.handoff
 * @returns {import('express').Router}
 */
export function handoffRouter({ db, handoff }) {
  const router = Router();
  const audit = auditRepo(db);
  const users = usersRepo(db);

  router.get('/lan/handoff', requireAuth, (req, res) => {
    res.set('Cache-Control', 'no-store');
    const issued = handoff.issue(/** @type {any} */ (authOf(req)).session);
    res.json(issued ?? { pass: null, expiresAt: null });
  });

  router.post('/lan/handoff', (req, res) => {
    const { pass } = parseBody(HandoffSchema, req.body);
    const made = handoff.redeem(pass, { userAgent: req.get('user-agent') ?? null });
    if ('problem' in made) throw new HttpError('unauthorized', made.problem);
    const { session, token } = made;
    audit.record({
      actor:
        session.userId === null
          ? `worker:${session.role}`
          : (users.getById(session.userId)?.username ?? `user:${session.userId}`),
      clubId: session.clubId,
      eventId: session.eventId,
      action: 'standby.handoff',
    });
    res.setHeader('Set-Cookie', sessionCookie(token, session.expiresAt - db.clock()));
    res.json({ ok: true });
  });

  return router;
}
