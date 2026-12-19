// SPDX-License-Identifier: AGPL-3.0-only

// Stats pages (phase-18). Read-only. They name no-shows and first-timers, so they need
// `stats.view` (club and event admins) for the event's club; nothing here is public.

import { Router } from 'express';
import { requirePermission } from '../auth/middleware.js';
import { clubsRepo } from '../db/repos/clubs.js';
import { eventsRepo } from '../db/repos/events.js';
import { seasonsRepo } from '../db/repos/seasons.js';
import { formatCsv } from '../domain/csv.js';
import { clubStatsCsvRows, eventStatsCsvRows } from '../domain/exports/stats.js';
import { createStatsService } from '../services/stats.js';
import { HttpError } from './errors.js';
import { NoQuerySchema } from './schemas/exports.js';
import { ClubStatsQuerySchema } from './schemas/stats.js';
import { parseBody } from './validate.js';

/** A file name part with only safe characters. @param {string} text */
const safe = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-|-$/g, '') || 'stats';

/**
 * @param {import('express').Response} res
 * @param {string} name
 * @param {string[][]} rows
 */
function sendCsv(res, name, rows) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Cache-Control', 'no-store');
  // The BOM makes Excel read the file as UTF-8.
  res.send(`\uFEFF${formatCsv(rows)}`);
}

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
  /**
   * The club and its trends for the query, or an error (unknown club or season, bad query).
   * @param {import('express').Request} req
   */
  const clubTrendsOf = (req) => {
    const clubId = Number(req.params.clubId);
    const club = Number.isSafeInteger(clubId) && clubId > 0 ? clubs.getById(clubId) : null;
    if (!club) throw new HttpError('not_found', 'No such club');
    const q = parseBody(ClubStatsQuerySchema, req.query);
    if (q.season === undefined) return { club, trends: stats.clubTrends(club.id, { kind: '12m' }) };
    const years = new Set(seasons.listByClub(club.id).map((s) => s.year));
    for (const year of [q.season, q.compare]) {
      if (year !== undefined && !years.has(year)) {
        throw new HttpError('not_found', `No ${year} season`);
      }
    }
    return {
      club,
      trends: stats.clubTrends(club.id, {
        kind: 'season',
        season: q.season,
        compare: q.compare ?? null,
      }),
    };
  };

  // The club's own scope comes from :clubId, so another club's admin gets 403 before anything
  // is read.
  router.get('/clubs/:clubId/stats', requirePermission('stats.view'), (req, res) => {
    res.json(clubTrendsOf(req).trends);
  });

  router.get('/events/:eventId/stats.csv', viewEvent, (req, res) => {
    parseBody(NoQuerySchema, req.query);
    const event = eventOf(req);
    const club = clubs.getById(event.clubId);
    sendCsv(
      res,
      `${safe(club?.shortName ?? 'club')}-${event.date}-${safe(event.name)}-stats.csv`,
      eventStatsCsvRows(stats.eventReport(event)),
    );
  });

  router.get('/clubs/:clubId/stats.csv', requirePermission('stats.view'), (req, res) => {
    const { club, trends } = clubTrendsOf(req);
    const range =
      trends.range.kind === '12m'
        ? `${trends.range.from}-to-${trends.range.to}`
        : String(trends.range.season);
    sendCsv(res, `${safe(club.shortName)}-stats-${range}.csv`, clubStatsCsvRows(trends));
  });

  return router;
}
