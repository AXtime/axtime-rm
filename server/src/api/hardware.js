// SPDX-License-Identifier: AGPL-3.0-only
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { authOf, requirePermission } from '../auth/middleware.js';
import { can } from '../auth/permissions.js';
import { auditRepo } from '../db/repos/audit.js';
import { clubsRepo } from '../db/repos/clubs.js';
import { eventsRepo } from '../db/repos/events.js';
import { machineSettingsRepo, settingsRepo } from '../db/repos/settings.js';
import { parseCapture } from '../hardware/capture.js';
import { SETTINGS_KEY } from '../hardware/manager.js';
import { DEMO_SETTINGS_KEY } from '../services/demo.js';
import { HttpError } from './errors.js';
import { CAPTURE_NAME, HardwareSettingsSchema, ReplaySchema } from './schemas/hardware.js';
import { NoBodySchema } from './schemas/timing.js';
import { parseBody } from './validate.js';

/**
 * The hardware API (phase 5, P5.5). The timer is one per install and feeds the live event, so
 * permission is checked against the live event's club. Its connection settings (port, speed,
 * interface) belong to this computer and are also on Server settings: with no live event, anyone
 * with `server.manage` may see and change those, except the demo club's public logins.
 *
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {ReturnType<typeof import('../hardware/manager.js').createHardwareManager>} deps.hardware
 * @param {string} deps.capturesDir recordings and files to replay
 * @param {string} deps.installId This computer: the timer settings are its own (phase 12).
 * @param {() => boolean} [deps.portBusy] a timer test (P5.9) has the port: timing can't take it
 * @returns {import('express').Router}
 */
export function hardwareRouter({ db, hardware, capturesDir, installId, portBusy = () => false }) {
  const router = Router();
  const events = eventsRepo(db);
  const settings = settingsRepo(db);
  const machineSettings = machineSettingsRepo(db, installId);
  const audit = auditRepo(db);
  const clubs = clubsRepo(db);

  const demoClubId = () =>
    /** @type {{ clubId?: number } | undefined} */ (settings.get(DEMO_SETTINGS_KEY))?.clubId;

  /** Whose timer it is now: the live event's club, or nobody's (the owner's) with none. */
  function timerScope() {
    const live = events.getLive();
    // The demo club's logins are public (docs/demo.md), so while its event is live the
    // install's real timer stays with the owner.
    if (!live || live.clubId === demoClubId()) return { clubId: null };
    return { clubId: live.clubId, eventId: live.id };
  }

  const manage = requirePermission('timing.manage', { resolve: timerScope });

  /**
   * The connection settings, from the event's Hardware page or from Server settings. While an
   * event is live they are that club's (a change reconnects the timer mid-event); with none,
   * they are this computer's, so Server settings' admins may set the timer up before race day.
   * The demo club's admin login is public, so it never gets them.
   * @type {import('express').RequestHandler}
   */
  const configure = (req, res, next) => {
    const auth = authOf(req);
    if (auth && !events.getLive() && auth.clubId !== demoClubId() && can(auth, 'server.manage')) {
      next();
      return;
    }
    manage(req, res, next);
  };

  /** @param {import('express').Request} req @param {string} action @param {unknown} [detail] */
  function record(req, action, detail) {
    const auth = authOf(req);
    const live = events.getLive();
    audit.record({
      actor: auth?.user?.username ?? `worker:${auth?.role}`,
      clubId: live?.clubId ?? null,
      eventId: live?.id ?? null,
      action: `hardware.${action}`,
      detail,
    });
  }

  /** @param {import('express').Response} res */
  const sendStatus = (res) => res.json({ status: hardware.status(), live: liveOf() });
  const liveOf = () => {
    const live = events.getLive();
    if (!live) return null;
    const club = clubs.getById(live.clubId);
    return {
      id: live.id,
      name: live.name,
      numberOfSplits: live.numberOfSplits,
      clubShort: club?.shortName ?? null,
    };
  };

  function captures() {
    try {
      return readdirSync(capturesDir)
        .filter((name) => CAPTURE_NAME.test(name))
        .map((name) => {
          const stat = statSync(path.join(capturesDir, name));
          return { name, size: stat.size, modifiedAt: stat.mtimeMs };
        })
        .sort((a, b) => b.modifiedAt - a.modifiedAt);
    } catch {
      return [];
    }
  }

  /** @param {string} name */
  function captureFile(name) {
    if (!CAPTURE_NAME.test(name) || !captures().some((c) => c.name === name)) {
      throw new HttpError('not_found', 'No such capture');
    }
    return path.join(capturesDir, name);
  }

  router.get('/hardware', configure, (_req, res) => sendStatus(res));

  router.get('/hardware/battery', manage, (_req, res) => {
    res.json({ battery: hardware.status().battery });
  });

  router.get('/hardware/ports', configure, async (_req, res) => {
    const result = await hardware.listPorts();
    res.json('error' in result ? { ports: [], error: result.error } : { ports: result.ports });
  });

  // While a timer test records, timing stays off the port: anything that would open it waits.
  function refuseWhileTesting() {
    if (portBusy()) {
      throw new HttpError(
        'conflict',
        'A timer test is recording. Stop it on the Timer test page first.',
      );
    }
  }

  router.put('/hardware', configure, async (req, res) => {
    const body = parseBody(HardwareSettingsSchema, req.body);
    refuseWhileTesting();
    machineSettings.set(SETTINGS_KEY, body);
    record(req, 'settings', body);
    // Apply right away: a new port or interface means a new connection.
    await hardware.restart();
    sendStatus(res);
  });

  /** Simple actions with no body. */
  for (const [route, action] of /** @type {const} */ ([
    ['start', () => hardware.start()],
    ['stop', () => hardware.stop()],
    ['restart', () => hardware.restart()],
    ['reset-start', () => hardware.resetStart()],
    ['reset-finish', () => hardware.resetFinish()],
    ['reset-all', () => hardware.resetAll()],
  ])) {
    router.post(`/hardware/${route}`, manage, async (req, res) => {
      parseBody(NoBodySchema, req.body ?? {});
      if (route === 'start' || route === 'restart') refuseWhileTesting();
      record(req, route);
      await action();
      sendStatus(res);
    });
  }

  router.get('/hardware/captures', manage, (_req, res) => {
    res.json({ items: captures() });
  });

  router.get('/hardware/captures/:name', manage, (req, res) => {
    const file = captureFile(String(req.params.name));
    res.download(file, path.basename(file));
  });

  router.post('/hardware/replay', manage, (req, res) => {
    const body = parseBody(ReplaySchema, req.body);
    const file = captureFile(body.file);
    let capture;
    try {
      capture = parseCapture(readFileSync(file, 'utf8'));
    } catch (err) {
      throw new HttpError(
        'validation',
        `That file can’t be replayed: ${/** @type {Error} */ (err).message}`,
      );
    }
    if (!events.getLive())
      throw new HttpError('conflict', 'Make an event live before replaying into it.');
    refuseWhileTesting();
    record(req, 'replay', body);
    // Plays in the background; the status says when it ends.
    hardware.replay(capture, { name: body.file, speed: body.speed });
    sendStatus(res);
  });

  return router;
}
