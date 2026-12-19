// SPDX-License-Identifier: AGPL-3.0-only

// Results exports (phase 6, P6.6): the results CSV (with member numbers, so it needs
// `results.publish`) and the all-runs CSV. Columns are in docs/exports.md. The self-contained
// HTML results file is gone (Chris, 2026-12-19): clubs share or embed the event's live.axti.me
// page instead, so drivers' own choices there about how their names show always apply.

import { Router } from 'express';
import { requirePermission } from '../auth/middleware.js';
import { clubsRepo } from '../db/repos/clubs.js';
import { eventStatsRepo } from '../db/repos/eventStats.js';
import { eventsRepo } from '../db/repos/events.js';
import { participantsRepo } from '../db/repos/participants.js';
import { runsRepo } from '../db/repos/runs.js';
import { formatCsv } from '../domain/csv.js';
import { allRunsCsvRows, combinedCsvRows, resultsCsvRows } from '../domain/exports/results.js';
import { createCombiner } from '../services/combined.js';
import { HttpError } from './errors.js';
import { NoQuerySchema, ResultsCsvQuerySchema } from './schemas/exports.js';
import { parseBody } from './validate.js';

/** A file name part with only safe characters. @param {string} text */
const safe = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-|-$/g, '') || 'event';

/**
 * @param {{ db: import('../db/sqlite.js').Db }} deps
 */
export function exportsRouter({ db }) {
  const router = Router();
  const events = eventsRepo(db);
  const clubs = clubsRepo(db);
  const participants = participantsRepo(db);
  const runs = runsRepo(db);
  const stats = eventStatsRepo(db);

  /** @param {import('express').Request} req */
  function eventOf(req) {
    const id = Number(req.params.id);
    const event = Number.isInteger(id) ? events.getById(id) : null;
    if (!event) throw new HttpError('not_found', 'Event not found');
    return event;
  }

  const combiner = createCombiner({ db });
  const canPublish = requirePermission('results.publish', {
    resolve: (req) => {
      const event = eventOf(req);
      return { clubId: event.clubId, eventId: event.id };
    },
  });

  /**
   * The event's entries with their cached results, and its runs. `node:sqlite` is synchronous and
   * this reads without awaiting, so no finish can land between the reads.
   * @param {number} eventId
   */
  function readEvent(eventId) {
    const results = participants.resultsByEvent(eventId);
    const entries = participants
      .listByEvent(eventId)
      .map((p) => ({ ...p, .../** @type {any} */ (results.get(p.id)) }));
    return {
      entries,
      runs: runs.listByEvent(eventId),
      memberNumbers: participants.memberNumbersByEvent(eventId),
      stats: stats.get(eventId),
    };
  }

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
    res.send(`﻿${formatCsv(rows)}`);
  }

  /** @param {import('../db/repos/events.js').Event} event */
  const baseName = (event) =>
    `${safe(clubs.getById(event.clubId)?.shortName ?? 'club')}-${event.date}-${safe(event.name)}`;

  router.get('/events/:id/export.csv', canPublish, (req, res) => {
    const { board, penaltyColumn } = parseBody(ResultsCsvQuerySchema, req.query);
    const event = eventOf(req);
    if (board === 'overall' || board === 'pax' || board === 'class') {
      const data = readEvent(event.id);
      sendCsv(
        res,
        `${baseName(event)}-${board}.csv`,
        resultsCsvRows({ ...data, board, penaltyColumn }),
      );
      return;
    }
    // A combined board (phase-14 P14.5): only on day 2 or later of a multi-day event.
    const combined = combiner.board(event);
    if (!combined) {
      throw new HttpError(
        'validation',
        'Combined results are only on day 2 or later of a multi-day event',
        {
          fields: { board: 'This event has no combined results' },
        },
      );
    }
    sendCsv(res, `${baseName(event)}-${board}.csv`, combinedCsvRows({ ...combined, board }));
  });

  router.get('/events/:id/runs.csv', canPublish, (req, res) => {
    parseBody(NoQuerySchema, req.query);
    const event = eventOf(req);
    sendCsv(res, `${baseName(event)}-runs.csv`, allRunsCsvRows(readEvent(event.id)));
  });

  return router;
}
