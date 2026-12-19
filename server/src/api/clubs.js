// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { authOf, requirePermission } from '../auth/middleware.js';
import { auditRepo } from '../db/repos/audit.js';
import { clubsRepo } from '../db/repos/clubs.js';
import { syncRepo } from '../db/repos/sync.js';
import { carColorsOf, normalizeCarColors } from '../domain/clubs/carColors.js';
import { changePhotoSettings, photoSettingsOf } from '../domain/photos/settings.js';
import { clubQueueCheck } from '../domain/queue/eligibility.js';
import { sharesStats } from '../domain/sync/wire.js';
import { normalizeStations, stationsOf } from '../domain/workers/stations.js';
import { HttpError } from './errors.js';
import { CreateClubSchema, UpdateClubSchema } from './schemas/clubs.js';
import { parseBody } from './validate.js';

/**
 * A club for its settings page, with the worker stations in use (its own list or the standard one)
 * and its photo settings and who may be queued at new events, with defaults filled in.
 * @param {import('../db/repos/clubs.js').Club} club
 */
const withStations = (club) => ({
  ...club,
  workerStations: stationsOf(club),
  carColors: carColorsOf(club),
  photos: photoSettingsOf(club),
  queueCheck: clubQueueCheck(club),
  // Event-day recordings (phase 17), on unless the club turned them off.
  recordEventDays: club.settings.recordEventDays !== false,
  // Event stats on live.axti.me (phase-18 P18.7), off unless the club turned them on.
  shareStatsOnLive: sharesStats(club),
});

const SHORT_NAME_TAKEN = 'Another club already uses this short name';

/**
 * Clubs (phase-01 P1.4): a public list for the chooser, creating clubs (owner only) and club
 * settings (`club.manage`).
 *
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @returns {import('express').Router}
 */
export function clubsRouter({ db }) {
  const router = Router();
  const clubs = clubsRepo(db);
  const audit = auditRepo(db);
  const sync = syncRepo(db);

  /** @param {import('express').Request} req */
  const actorOf = (req) => {
    const auth = authOf(req);
    return auth?.user?.username ?? `worker:${auth?.role}`;
  };

  /** @param {string} shortName @param {number} [exceptId] */
  function assertShortNameFree(shortName, exceptId) {
    const existing = clubs.getByShortName(shortName);
    if (existing && existing.id !== exceptId) {
      throw new HttpError('conflict', SHORT_NAME_TAKEN, {
        fields: { shortName: SHORT_NAME_TAKEN },
      });
    }
  }

  // Public: the club chooser and `/c/:clubShort` URLs need it before anyone logs in. Whether
  // photos are on tells the volunteer screens to offer the car photo button (P13.2); who may be
  // queued is the New event page's starting choice (event admins can't read club settings). The
  // car colors are the pickers' choices and the swatches every screen shows beside a car.
  router.get('/clubs', (_req, res) => {
    res.json({
      items: clubs.list().map((club) => ({
        id: club.id,
        name: club.name,
        shortName: club.shortName,
        photosEnabled: photoSettingsOf(club).enabled,
        // Car photos on the event-day screens: a club setting, on by default (Chris, 2026-12-16).
        photosOnScreens: photoSettingsOf(club).enabled && photoSettingsOf(club).showOnScreens,
        queueCheck: clubQueueCheck(club),
        carColors: carColorsOf(club),
      })),
    });
  });

  router.post('/clubs', requirePermission('clubs.create'), (req, res) => {
    const body = parseBody(CreateClubSchema, req.body);
    const club = db.transaction(() => {
      assertShortNameFree(body.shortName);
      const created = clubs.create(body);
      audit.record({
        actor: actorOf(req),
        clubId: created.id,
        action: 'club.create',
        detail: { shortName: created.shortName },
      });
      return created;
    });
    res.status(201).json({ club });
  });

  router.get('/clubs/:clubId', requirePermission('club.manage'), (req, res) => {
    const club = clubs.getById(Number(req.params.clubId));
    if (!club) throw new HttpError('not_found', 'Club not found');
    res.json({ club: withStations(club) });
  });

  router.patch('/clubs/:clubId', requirePermission('club.manage'), (req, res) => {
    const changes = parseBody(UpdateClubSchema, req.body);
    const club = db.transaction(() => {
      const id = Number(req.params.clubId);
      const current = clubs.getById(id);
      if (!current) throw new HttpError('not_found', 'Club not found');
      if (changes.shortName !== undefined) assertShortNameFree(changes.shortName, id);
      const {
        workerStations,
        carColors,
        photos,
        queueCheck,
        recordEventDays,
        shareStatsOnLive,
        ...fields
      } = changes;
      const updated = clubs.update(id, {
        ...fields,
        settings: {
          workerStations:
            workerStations === undefined ? undefined : normalizeStations(workerStations),
          carColors: carColors === undefined ? undefined : normalizeCarColors(carColors),
          photos:
            photos === undefined ? undefined : changePhotoSettings(current.settings.photos, photos),
          queueCheck,
          recordEventDays,
          shareStatsOnLive,
        },
      });
      // Turned on or off: each published event's numbers go, or go away on live (P18.7).
      if (shareStatsOnLive !== undefined && shareStatsOnLive !== sharesStats(current)) {
        for (const s of sync.states()) if (s.clubId === id) sync.noteStats(s.eventId);
      }
      audit.record({ actor: actorOf(req), clubId: id, action: 'club.update', detail: changes });
      return /** @type {import('../db/repos/clubs.js').Club} */ (updated);
    });
    res.json({ club: withStations(club) });
  });

  return router;
}
