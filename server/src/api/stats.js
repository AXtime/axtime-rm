// SPDX-License-Identifier: AGPL-3.0-only

// Stats pages (phase-18). Read-only. They name no-shows and first-timers, so they need
// `stats.view` (club and event admins) for the event's club; nothing here is public.

import { Router } from 'express';
import { requirePermission } from '../auth/middleware.js';
import { eventsRepo } from '../db/repos/events.js';
import { createStatsService } from '../services/stats.js';
import { HttpError } from './errors.js';
import { NoQuerySchema } from './schemas/exports.js';
import { parseBody } from './validate.js';

/**
 * @param {{ db: import('../db/sqlite.js').Db }} deps
 * @returns {import('express').Router}
 */
export function statsRouter({ db }) {
  const router = Router();
  const events = eventsRepo(db);
  const stats = createStatsService({ db });

  /** @param {import('express').Request} req */
  const eventOf = (req) => {
    const id = Number(req.params.eventId);
    const event = Number.isSafeInteger(id) && id > 0 ? events.getById(id) : null;
    if (!event) throw new HttpError('not_found', 'No such event');
    return event;
  };
  const viewEvent = requirePermission('stats.view', {
    resolve: (req) => {
      const event = eventOf(req);
      return { clubId: event.clubId, eventId: event.id };
    },
  });

  router.get('/events/:eventId/stats', viewEvent, (req, res) => {
    parseBody(NoQuerySchema, req.query);
    res.json(stats.eventReport(eventOf(req)));
  });

  return router;
}
