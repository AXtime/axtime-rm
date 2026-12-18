// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { authOf, requirePermission } from '../auth/middleware.js';
import { announcementsRepo } from '../db/repos/announcements.js';
import { auditRepo } from '../db/repos/audit.js';
import { eventsRepo } from '../db/repos/events.js';
import { runGroupsRepo } from '../db/repos/runGroups.js';
import { announcementsPublisher } from '../services/announcements.js';
import { HttpError } from './errors.js';
import { AnnouncementSchema, RemoveAnnouncementSchema } from './schemas/announcements.js';
import { parseBody } from './validate.js';

/**
 * Announcements (iOS plan A6): the Time Keeper or an event admin tells everyone at the event, or
 * one run group, something. Anyone may read them; they show on every screen of the event.
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {import('../realtime/hub.js').Hub} deps.hub
 * @returns {import('express').Router}
 */
export function announcementsRouter({ db, hub }) {
  const router = Router();
  const events = eventsRepo(db);
  const runGroups = runGroupsRepo(db);
  const announcements = announcementsRepo(db);
  const audit = auditRepo(db);
  const publish = announcementsPublisher({ db, hub });

  /** @param {import('express').Request} req */
  const actorOf = (req) => {
    const auth = authOf(req);
    return auth?.user?.username ?? `worker:${auth?.role}`;
  };

  /** @param {number} id */
  function eventById(id) {
    const event = events.getById(id);
    if (!event) throw new HttpError('not_found', 'Event not found');
    return event;
  }

  /** @param {import('express').Request} req */
  function announcementOf(req) {
    const found = announcements.getById(Number(req.params.id));
    if (!found) throw new HttpError('not_found', 'Announcement not found');
    return found;
  }

  /** @param {(req: import('express').Request) => number} eventIdOf */
  const mayAnnounce = (eventIdOf) =>
    requirePermission('timing.manage', {
      resolve: (req) => {
        const event = eventById(eventIdOf(req));
        return { clubId: event.clubId, eventId: event.id };
      },
    });

  router.get('/events/:id/announcements', (req, res) => {
    const event = eventById(Number(req.params.id));
    res.json({ items: announcements.listByEvent(event.id), serverTime: db.clock() });
  });

  router.post(
    '/events/:id/announcements',
    mayAnnounce((req) => Number(req.params.id)),
    (req, res) => {
      const { text, runGroupId, showMinutes } = parseBody(AnnouncementSchema, req.body);
      const announcement = db.transaction(() => {
        const event = eventById(Number(req.params.id));
        if (runGroupId !== null && !runGroups.list(event.id).some((g) => g.id === runGroupId)) {
          throw new HttpError('validation', 'Please check the highlighted fields', {
            fields: { runGroupId: 'Choose one of this event’s run groups' },
          });
        }
        const made = announcements.insert({
          eventId: event.id,
          text,
          runGroupId,
          showMs: showMinutes * 60_000,
        });
        audit.record({
          actor: actorOf(req),
          clubId: event.clubId,
          eventId: event.id,
          action: 'announcement.create',
          detail: { id: made.id, text, runGroupId },
        });
        return made;
      });
      publish(announcement.eventId);
      res.status(201).json({ announcement });
    },
  );

  router.delete(
    '/announcements/:id',
    mayAnnounce((req) => announcementOf(req).eventId),
    (req, res) => {
      const { at } = parseBody(RemoveAnnouncementSchema, req.query);
      const { eventId } = db.transaction(() => {
        const found = announcementOf(req);
        if (found.at !== at) throw new HttpError('not_found', 'Announcement not found');
        announcements.remove(found.id);
        audit.record({
          actor: actorOf(req),
          clubId: eventById(found.eventId).clubId,
          eventId: found.eventId,
          action: 'announcement.delete',
          detail: { id: found.id, text: found.text },
        });
        return found;
      });
      publish(eventId);
      res.status(204).end();
    },
  );

  return router;
}
