// SPDX-License-Identifier: AGPL-3.0-only
import express, { Router } from 'express';
import { authOf, requirePermission } from '../auth/middleware.js';
import { can } from '../auth/permissions.js';
import { auditRepo } from '../db/repos/audit.js';
import { clubsRepo } from '../db/repos/clubs.js';
import { eventsRepo } from '../db/repos/events.js';
import { participantsRepo } from '../db/repos/participants.js';
import { photosRepo } from '../db/repos/photos.js';
import { cleanJpeg, JPEG_PROBLEMS } from '../domain/photos/jpeg.js';
import { PHOTO_LIMITS, photoSettingsOf } from '../domain/photos/settings.js';
import { EVENTS, STREAMS } from '../realtime/events.js';
import { HttpError } from './errors.js';
import { CreatePhotoSchema } from './schemas/photos.js';
import { parseBody } from './validate.js';

/** Who may take, replace and remove a car photo: the registration, check-in and tech desks. */
export const CAR_PHOTO_PERMISSIONS = /** @type {const} */ ([
  'registration.manage',
  'checkin.drivers',
  'tech.inspect',
]);

/** Volunteers who see every car photo of their event, opted out or not (phase-13). */
export const VOLUNTEER_VIEW = /** @type {const} */ ([
  ...CAR_PHOTO_PERMISSIONS,
  'queue.manage',
  'timing.manage',
]);

/**
 * Which entries' car photos this request may see in entry lists: every one for the event's
 * volunteers; for anyone else, only when photos are on and the driver hasn't opted out.
 * @param {object} args
 * @param {import('../auth/middleware.js').Auth | null | undefined} args.auth
 * @param {{ clubId: number, eventId?: number }} args.scope
 * @param {import('../db/repos/clubs.js').Club | null | undefined} args.club
 * @returns {(entry: { photoOptOut: boolean }) => boolean}
 */
export function carPhotoShown({ auth, scope, club }) {
  if (VOLUNTEER_VIEW.some((perm) => can(auth, perm, scope))) return () => true;
  if (!club || !photoSettingsOf(club).enabled) return () => false;
  return (entry) => !entry.photoOptOut;
}

const COPIES = /** @type {const} */ (['display', 'thumb', 'original']);

/** @typedef {typeof COPIES[number]} Copy */

/** Column names of each copy in the photo record. */
const COPY_FIELDS = Object.freeze({
  display: { file: 'displayFile', bytes: 'displayBytes', sha: 'sha256' },
  thumb: { file: 'thumbFile', bytes: 'thumbBytes', sha: 'thumbSha256' },
  original: { file: 'originalFile', bytes: 'originalBytes', sha: 'originalSha256' },
});

/**
 * A photo as the API shows it: no session, address or user ids.
 * @param {import('../db/repos/photos.js').Photo} photo
 */
export const photoView = (photo) => ({
  id: photo.id,
  eventId: photo.eventId,
  kind: photo.kind,
  status: photo.status,
  width: photo.width,
  height: photo.height,
  hasOriginal: photo.originalFile !== null,
  caption: photo.caption,
  credit: photo.credit,
  takenAt: photo.takenAt,
  createdAt: photo.createdAt,
});

/**
 * Photos (phase-13). P13.2: car photos taken at registration, check-in and tech. A photo is
 * three files sent one at a time (conversion/phase-13-photos.md, "API"): the record first, then
 * the display copy and thumbnail, which finish it, and the original whenever it arrives.
 *
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {import('../realtime/hub.js').Hub} deps.hub
 * @param {import('../services/photos.js').PhotoFiles} deps.files
 * @returns {import('express').Router}
 */
export function photosRouter({ db, hub, files }) {
  const router = Router();
  const audit = auditRepo(db);
  const clubs = clubsRepo(db);
  const events = eventsRepo(db);
  const participants = participantsRepo(db);
  const photos = photosRepo(db);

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
  function photoOf(req) {
    const photo = photos.getById(Number(req.params.id));
    if (!photo || photo.eventId === null) throw new HttpError('not_found', 'Photo not found');
    return photo;
  }

  /** @param {import('../db/repos/photos.js').Photo} photo */
  const scopeOf = (photo) => ({ clubId: photo.clubId, eventId: photo.eventId ?? undefined });

  /** @param {number} clubId */
  function assertPhotosOn(clubId) {
    const club = clubs.getById(clubId);
    if (!club || !photoSettingsOf(club).enabled) {
      throw new HttpError('conflict', 'Photos are turned off for this club');
    }
  }

  /** @param {import('express').Request} req @param {import('../db/repos/photos.js').Photo} photo */
  function assertCanChange(req, photo) {
    const auth = authOf(req);
    const wanted = photo.kind === 'vehicle' ? CAR_PHOTO_PERMISSIONS : [];
    if (!wanted.some((perm) => can(auth, perm, scopeOf(photo)))) {
      throw new HttpError('forbidden', 'You do not have permission to do that');
    }
  }

  /**
   * After a car photo is finished or removed: the entry's new state to the registration desks.
   * @param {number} eventId
   * @param {number | null} participantId
   */
  function publishEntry(eventId, participantId) {
    if (participantId === null) return null;
    const participant = participants.getById(participantId);
    if (!participant) return null;
    return hub.publish(eventId, STREAMS.REG, EVENTS.REG_UPSERT, { participant });
  }

  router.post(
    '/events/:id/photos',
    requirePermission([...CAR_PHOTO_PERMISSIONS], {
      resolve: (req) => {
        const event = eventById(Number(req.params.id));
        return { clubId: event.clubId, eventId: event.id };
      },
    }),
    (req, res) => {
      const body = parseBody(CreatePhotoSchema, req.body);
      const auth = authOf(req);
      const photo = db.transaction(() => {
        const event = eventById(Number(req.params.id));
        assertPhotosOn(event.clubId);
        const entry = participants.getById(body.participantId);
        if (!entry || entry.eventId !== event.id) {
          throw new HttpError('validation', 'Please check the highlighted fields', {
            fields: { participantId: 'Choose an entry of this event' },
          });
        }
        return photos.create({
          clubId: event.clubId,
          eventId: event.id,
          kind: 'vehicle',
          uploadedByUserId: auth?.user?.id ?? null,
          participantId: entry.id,
          takenAt: body.takenAt ?? null,
        });
      });
      res.status(201).json({ photo: photoView(photo) });
    },
  );

  // Each copy is the raw JPEG. Browsers only send this cross-site after a CORS preflight we never
  // allow, because of the X-AXTime-Upload header (see requireJsonWrites).
  for (const copy of COPIES) {
    router.put(
      `/photos/:id/${copy}`,
      requirePermission([...CAR_PHOTO_PERMISSIONS], {
        resolve: (req) => scopeOf(photoOf(req)),
      }),
      express.raw({ type: () => true, limit: PHOTO_LIMITS[copy].maxBytes }),
      (req, res) => {
        // Checked again with the body in: the photo could have been removed while it uploaded.
        const before = photoOf(req);
        assertCanChange(req, before);
        if (before.status === 'rejected') throw new HttpError('conflict', 'This photo was removed');
        if (copy !== 'original' && before.status !== 'uploading') {
          throw new HttpError('conflict', 'This photo is already complete');
        }
        // Sent once: its URL is cached for good.
        if (copy === 'original' && before.originalFile !== null) {
          throw new HttpError('conflict', 'This photo already has its full-size copy');
        }
        const raw = req.body;
        const body =
          typeof raw === 'string' || Array.isArray(raw) || !Buffer.isBuffer(raw)
            ? Buffer.alloc(0)
            : raw;
        const checked = cleanJpeg(body, PHOTO_LIMITS[copy]);
        if (checked.ok === false) {
          const message =
            JPEG_PROBLEMS[/** @type {keyof typeof JPEG_PROBLEMS} */ (checked.problem)];
          throw new HttpError('validation', message, { fields: { file: message } });
        }
        const saved = files.write(/** @type {number} */ (before.eventId), copy, checked.bytes);
        const names = COPY_FIELDS[copy];
        /** @type {string[]} */
        let unused = [];
        /** @type {number | null} */
        let entryId = null;
        let photo;
        try {
          photo = db.transaction(() => {
            const current = photos.getById(before.id);
            if (!current || current.status === 'rejected') {
              throw new HttpError('conflict', 'This photo was removed');
            }
            /** @type {Partial<import('../db/repos/photos.js').Photo>} */
            const changes = {
              [names.file]: saved.file,
              [names.bytes]: saved.bytes,
              [names.sha]: saved.sha256,
            };
            if (copy === 'display')
              Object.assign(changes, { width: checked.width, height: checked.height });
            if (copy === 'original') {
              Object.assign(changes, {
                originalWidth: checked.width,
                originalHeight: checked.height,
              });
            }
            const replaced = /** @type {string | null} */ (
              /** @type {Record<string, unknown>} */ (current)[names.file]
            );
            if (replaced) unused.push(replaced);
            const next = /** @type {import('../db/repos/photos.js').Photo} */ (
              photos.update(current.id, changes)
            );
            if (next.status !== 'uploading' || !next.displayFile || !next.thumbFile) return next;
            // Both small copies are in: a car photo is finished and becomes the entry's.
            entryId = next.participantId;
            const entry = entryId === null ? null : participants.getById(entryId);
            if (!entry || entry.eventId !== next.eventId) {
              throw new HttpError('conflict', 'That entry was removed');
            }
            const old = entry.vehiclePhotoId === null ? null : photos.getById(entry.vehiclePhotoId);
            const done = /** @type {import('../db/repos/photos.js').Photo} */ (
              photos.update(next.id, { status: 'approved' })
            );
            participants.update(entry.id, { vehiclePhotoId: done.id });
            if (old && old.id !== done.id) {
              photos.remove(old.id);
              unused = [
                ...unused,
                ...[old.displayFile, old.thumbFile, old.originalFile].filter((f) => f !== null),
              ];
            }
            audit.record({
              actor: actorOf(req),
              clubId: done.clubId,
              eventId: done.eventId,
              action: 'photo.vehicle.set',
              detail: { photoId: done.id, participantId: entry.id, replaced: old?.id ?? null },
            });
            return done;
          });
        } catch (err) {
          files.remove([saved.file]);
          throw err;
        }
        files.remove(unused);
        const seq = publishEntry(/** @type {number} */ (photo.eventId), entryId);
        res.json({ photo: photoView(photo), seq });
      },
    );
  }

  /**
   * Whether anyone, signed in or not, may see a photo's small copies: a finished car photo of an
   * entry that hasn't opted out, while photos are on.
   * @param {import('../db/repos/photos.js').Photo} photo
   */
  function publicToAll(photo) {
    if (photo.status !== 'approved' || photo.kind !== 'vehicle') return false;
    const club = clubs.getById(photo.clubId);
    if (!club || !photoSettingsOf(club).enabled) return false;
    const entry = photo.participantId === null ? null : participants.getById(photo.participantId);
    return Boolean(entry && entry.vehiclePhotoId === photo.id && !entry.photoOptOut);
  }

  for (const copy of COPIES) {
    router.get(`/photos/:id/${copy}.jpg`, (req, res) => {
      const photo = photoOf(req);
      const file = /** @type {string | null} */ (
        /** @type {Record<string, unknown>} */ (photo)[COPY_FIELDS[copy].file]
      );
      const auth = authOf(req);
      const visibleToAll = copy !== 'original' && publicToAll(photo);
      const allowed =
        copy === 'original'
          ? can(auth, 'events.manage', scopeOf(photo))
          : visibleToAll || VOLUNTEER_VIEW.some((perm) => can(auth, perm, scopeOf(photo)));
      // Not found rather than forbidden, so a guessed id says nothing about a private photo.
      if (!allowed || !file) throw new HttpError('not_found', 'Photo not found');
      // A copy never changes under its id (a new photo gets a new id, and the original is sent
      // once), so it can be kept for good; private ones only in this browser.
      res.set(
        'Cache-Control',
        `${visibleToAll ? 'public' : 'private'}, max-age=31536000, immutable`,
      );
      res.type('image/jpeg');
      res.sendFile(files.resolve(file), (err) => {
        if (!err || res.headersSent) return;
        // Not kept: the file may come back (a restore, a USB copy).
        res.set('Cache-Control', 'no-store');
        res
          .status(404)
          .json({ error: { code: 'not_found', message: 'Photo not on this computer' } });
      });
    });
  }

  router.delete(
    '/photos/:id',
    requirePermission([...CAR_PHOTO_PERMISSIONS], { resolve: (req) => scopeOf(photoOf(req)) }),
    (req, res) => {
      const { gone, entryId } = db.transaction(() => {
        const photo = photoOf(req);
        assertCanChange(req, photo);
        const linked =
          photo.participantId === null ? null : participants.getById(photo.participantId);
        const entry = linked?.vehiclePhotoId === photo.id ? linked : null;
        if (entry) participants.update(entry.id, { vehiclePhotoId: null });
        photos.remove(photo.id);
        audit.record({
          actor: actorOf(req),
          clubId: photo.clubId,
          eventId: photo.eventId,
          action: 'photo.delete',
          detail: { photoId: photo.id, kind: photo.kind, participantId: entry?.id ?? null },
        });
        return { gone: photo, entryId: entry?.id ?? null };
      });
      files.remove([gone.displayFile, gone.thumbFile, gone.originalFile]);
      const seq = publishEntry(/** @type {number} */ (gone.eventId), entryId);
      res.json({ ok: true, seq });
    },
  );

  return router;
}
