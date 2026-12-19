// SPDX-License-Identifier: AGPL-3.0-only

// Stats pages (phase-18). Read-only. They name no-shows and first-timers, so they need
// `stats.view` (club and event admins) for the event's club; nothing here is public.

import { Router } from 'express';
import { requirePermission } from '../auth/middleware.js';
import { clubsRepo } from '../db/repos/clubs.js';
import { eventsRepo } from '../db/repos/events.js';
import { seasonsRepo } from '../db/repos/seasons.js';
import { createStatsService } from '../services/stats.js';
import { HttpError } from './errors.js';
import { NoQuerySchema } from './schemas/exports.js';
import { ClubStatsQuerySchema } from './schemas/stats.js';
import { parseBody } from './validate.js';

/**
 * @param {{ db: import('../db/sqlite.js').Db }} deps
 * @returns {import('express').Router}
 */
export function statsRouter({ db }) {
  const router = Router();
  const events = eventsRepo(db);
  const clubs = clubsRepo(db);
  const seasons = seasonsRepo(db);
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

  // The club's own scope comes from :clubId, so another club's admin gets 403 before anything
  // is read.
  router.get('/clubs/:clubId/stats', requirePermission('stats.view'), (req, res) => {
    const clubId = Number(req.params.clubId);
    const club = Number.isSafeInteger(clubId) && clubId > 0 ? clubs.getById(clubId) : null;
    if (!club) throw new HttpError('not_found', 'No such club');
    const q = parseBody(ClubStatsQuerySchema, req.query);
    if (q.season === undefined) return res.json(stats.clubTrends(club.id, { kind: '12m' }));
    const years = new Set(seasons.listByClub(club.id).map((s) => s.year));
    for (const year of [q.season, q.compare]) {
      if (year !== undefined && !years.has(year)) {
        throw new HttpError('not_found', `No ${year} season`);
      }
    }
    res.json(
      stats.clubTrends(club.id, { kind: 'season', season: q.season, compare: q.compare ?? null }),
    );
  });

  return router;
}
