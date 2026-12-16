// SPDX-License-Identifier: AGPL-3.0-only
import express, { Router } from 'express';
import { authOf, requirePermission } from '../auth/middleware.js';
import { can } from '../auth/permissions.js';
import { limitsOf, loginRateLimit } from '../auth/rateLimit.js';
import { sessionCookie, sessionStore } from '../auth/sessions.js';
import { auditRepo } from '../db/repos/audit.js';
import { clubsRepo } from '../db/repos/clubs.js';
import { eventsRepo } from '../db/repos/events.js';
import { memberCarsRepo } from '../db/repos/memberCars.js';
import { membersRepo } from '../db/repos/members.js';
import { participantsRepo } from '../db/repos/participants.js';
import { photosRepo } from '../db/repos/photos.js';
import { sessionsRepo } from '../db/repos/sessions.js';
import { carKey, MEMBER_LIMITS } from '../domain/members/merge.js';
import {
  DOWNLOAD_COPIES,
  photoDownloadEntries,
  photoDownloadName,
} from '../domain/photos/download.js';
import { cleanJpeg, JPEG_PROBLEMS } from '../domain/photos/jpeg.js';
import { PHOTO_LIMITS, photoSettingsOf } from '../domain/photos/settings.js';
import {
  canReview,
  HOUR_MS,
  statusWhenDone,
  UPLOAD_LIMITS,
  uploadWindow,
} from '../domain/photos/uploads.js';
import { EVENTS, STREAMS } from '../realtime/events.js';
import { copyCarPhotoFiles } from '../services/photos.js';
import { eventPhotoViews, photoView, REVIEW_STATUSES } from '../services/photoViews.js';
import { writePhotoZip } from '../services/photoZip.js';
import { HttpError } from './errors.js';
import {
  ApprovePhotosSchema,
  BlockUploaderSchema,
  CreatePhotoSchema,
  PhotoSessionSchema,
  SetMemberCarPhotoSchema,
  StartMemberCarPhotoSchema,
  UpdatePhotoSchema,
} from './schemas/photos.js';
import { parseBody } from './validate.js';

/** Who may take, replace and remove a car photo: the registration, check-in and tech desks. */
export const CAR_PHOTO_PERMISSIONS = /** @type {const} */ ([
  'registration.manage',
  'checkin.drivers',
  'tech.inspect',
]);

/**
 * Who sees and removes a member's saved car photo (P13.3): staff at the club. Event PIN sessions
 * (check-in, tech) may save a photo for a member's car, which is what those desks see, but can't
 * browse members' saved photos; the member desk can undo a wrong one on the member page.
 */
const SAVED_PHOTO_PERMISSIONS = /** @type {const} */ (['members.manage', ...CAR_PHOTO_PERMISSIONS]);

/** Volunteers who see every car photo of their event, opted out or not (phase-13). */
export const VOLUNTEER_VIEW = /** @type {const} */ ([
  ...CAR_PHOTO_PERMISSIONS,
  'queue.manage',
  'timing.manage',
  // Cone counters spot cars on course by their photo too (Chris, 2026-12-16).
  'cones.enter',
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
 * A whole number from the query string, or undefined when absent.
 * @param {unknown} value
 * @param {string} name
 */
function positiveInt(value, name) {
  if (value === undefined) return undefined;
  const n = typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new HttpError('validation', 'Use a whole number', {
      fields: { [name]: 'Use a whole number' },
    });
  }
  return n;
}

/** Local midnight of a calendar day, for the event day's upload window. */
const localMidnight = (/** @type {number} */ y, /** @type {number} */ m, /** @type {number} */ d) =>
  new Date(y, m, d).getTime();

/**
 * Photos (phase-13). P13.2: car photos taken at registration, check-in and tech. P13.4: event
 * photos sent from the upload page by volunteers, the Photographer and anyone at the event. A
 * photo is three files sent one at a time (conversion/phase-13-photos.md, "API"): the record
 * first, then the display copy and thumbnail, which finish it, and the original whenever it
 * arrives.
 *
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {import('../realtime/hub.js').Hub} deps.hub
 * @param {import('../services/photos.js').PhotoFiles} deps.files
 * @param {import('express').RequestHandler} [deps.loginLimit] Tries per address
 *   (`auth/rateLimit.js`), shared by every login route; also counts new upload sessions.
 * @returns {import('express').Router}
 */
export function photosRouter({ db, hub, files, loginLimit = loginRateLimit(limitsOf()) }) {
  const router = Router();
  const sessions = sessionStore(db);
  const sessionRows = sessionsRepo(db);
  const views = eventPhotoViews(db);
  const audit = auditRepo(db);
  const clubs = clubsRepo(db);
  const events = eventsRepo(db);
  const participants = participantsRepo(db);
  const photos = photosRepo(db);
  const members = membersRepo(db);
  const memberCars = memberCarsRepo(db);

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
    if (!photo) throw new HttpError('not_found', 'Photo not found');
    return photo;
  }

  /** An event's photo, not a member's saved car photo. @param {import('express').Request} req */
  function eventPhotoOf(req) {
    const photo = photoOf(req);
    if (photo.eventId === null) throw new HttpError('not_found', 'Photo not found');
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

  /**
   * Whether this request is the upload session that started an event photo.
   * @param {import('express').Request} req
   * @param {import('../db/repos/photos.js').Photo} photo
   */
  function isUploader(req, photo) {
    const auth = authOf(req);
    return Boolean(auth && photo.uploadSession !== null && photo.uploadSession === auth.session.id);
  }

  /**
   * Who may remove a photo: car photos the desks (and a member's saved one the member desk too);
   * event photos the approvers, and their uploader while nobody has approved them yet.
   * @param {import('express').Request} req
   * @param {import('../db/repos/photos.js').Photo} photo
   */
  function assertCanChange(req, photo) {
    const auth = authOf(req);
    if (photo.kind === 'event') {
      const own = isUploader(req, photo) && ['uploading', 'waiting'].includes(photo.status);
      if (own || can(auth, 'photos.moderate', scopeOf(photo))) return;
      throw new HttpError('forbidden', 'You do not have permission to do that');
    }
    const wanted = photo.eventId === null ? [...SAVED_PHOTO_PERMISSIONS] : CAR_PHOTO_PERMISSIONS;
    if (!wanted.some((perm) => can(auth, perm, scopeOf(photo)))) {
      throw new HttpError('forbidden', 'You do not have permission to do that');
    }
  }

  /**
   * Who sends a photo's files: the desks for car photos, the session that started an event photo.
   * @param {import('express').Request} req
   * @param {import('../db/repos/photos.js').Photo} photo
   */
  function assertCanSend(req, photo) {
    if (photo.kind !== 'event') {
      assertCanChange(req, photo);
      return;
    }
    if (!isUploader(req, photo)) {
      throw new HttpError('forbidden', 'You do not have permission to do that');
    }
    // The club may have asked for the Photo PIN after this upload started.
    if (uploadInfo(req, eventById(/** @type {number} */ (photo.eventId))).pinMissing) {
      throw new HttpError('forbidden', 'Enter the event’s Photo PIN first');
    }
  }

  /**
   * After an event photo changes: the approvers' list, and the gallery when the public sees it
   * (or saw it before).
   * @param {import('../db/repos/photos.js').Photo} photo
   * @param {{ wasPublic?: boolean, removed?: boolean }} [options]
   */
  function publishEventPhoto(photo, { wasPublic = false, removed = false } = {}) {
    const eventId = /** @type {number} */ (photo.eventId);
    if (removed) {
      hub.publish(eventId, STREAMS.PHOTO_REVIEW, EVENTS.PHOTO_REVIEW_REMOVE, { id: photo.id });
      if (wasPublic) hub.publish(eventId, STREAMS.PHOTOS, EVENTS.PHOTOS_REMOVE, { id: photo.id });
      return;
    }
    if (photo.status !== 'uploading') {
      const [item] = views.withCars([photo], { forPublic: false });
      hub.publish(eventId, STREAMS.PHOTO_REVIEW, EVENTS.PHOTO_REVIEW_UPSERT, { photo: item });
    }
    const shown = views.publicOne(photo);
    if (shown) hub.publish(eventId, STREAMS.PHOTOS, EVENTS.PHOTOS_UPSERT, { photo: shown });
    else if (wasPublic)
      hub.publish(eventId, STREAMS.PHOTOS, EVENTS.PHOTOS_REMOVE, { id: photo.id });
  }

  /**
   * What the upload page needs to know about this visitor and event.
   * @param {import('express').Request} req
   * @param {{ id: number, clubId: number, date: string }} event
   */
  function uploadInfo(req, event) {
    const club = clubs.getById(event.clubId);
    const settings = club ? photoSettingsOf(club) : null;
    const auth = authOf(req);
    const scope = { clubId: event.clubId, eventId: event.id };
    const signedIn = can(auth, 'photos.upload', scope);
    const guest = !signedIn || auth?.role === 'photo_uploader';
    const moderator = can(auth, 'photos.moderate', scope);
    const { opensAt, closesAt } = uploadWindow(event.date, localMidnight);
    // Signed in for something else (another event's role, another club): an upload session
    // would replace that sign-in, so the page asks them to log out first.
    const otherSignIn = Boolean(auth) && !signedIn && auth?.role !== 'photo_uploader';
    const now = db.clock();
    return {
      settings,
      signedIn,
      guest,
      moderator,
      otherSignIn,
      // A session from before the club asked for the Photo PIN no longer counts.
      pinMissing:
        settings?.uploads === 'pin' &&
        auth?.role === 'photo_uploader' &&
        auth.session.workerPinId == null,
      open: now >= opensAt && now < closesAt,
      opensAt,
      closesAt,
      needsApproval: !settings || statusWhenDone({ settings, moderator, guest }) === 'waiting',
    };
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

  // ---- Event photo uploads (P13.4) ----------------------------------------------------------

  // Public: what the upload page shows before anyone picks a photo.
  router.get('/events/:id/photo-upload', (req, res) => {
    const event = eventById(Number(req.params.id));
    const info = uploadInfo(req, event);
    res.set('Cache-Control', 'no-store');
    res.json({
      enabled: Boolean(info.settings?.enabled),
      needsPin: info.settings?.uploads === 'pin',
      // Whether this visitor can send photos now: a volunteer's role, or an upload session.
      signedIn: info.signedIn && !info.pinMissing,
      otherSignIn: info.otherSignIn,
      needsApproval: info.needsApproval,
      open: info.open,
      opensAt: info.opensAt,
      closesAt: info.closesAt,
      limits: {
        perHour: UPLOAD_LIMITS.perHour,
        cars: UPLOAD_LIMITS.cars,
        caption: UPLOAD_LIMITS.caption,
        credit: UPLOAD_LIMITS.credit,
      },
    });
  });

  // Anyone at the event (when the club's setting allows it) gets an upload session: a cookie that
  // can only send photos to this event and list its own, ending with the event's day. With the
  // Photo PIN setting, the page signs in with the PIN instead (`worker-login`, role
  // `photo_uploader`). Someone already signed in with photos.upload keeps their sign-in.
  router.post('/events/:id/photo-sessions', loginLimit, (req, res) => {
    parseBody(PhotoSessionSchema, req.body);
    const event = eventById(Number(req.params.id));
    const info = uploadInfo(req, event);
    if (!info.settings?.enabled) {
      throw new HttpError('conflict', 'Photos are turned off for this club');
    }
    if (info.signedIn && !info.pinMissing) {
      res.json({ ok: true, created: false });
      return;
    }
    if (info.otherSignIn) {
      throw new HttpError(
        'conflict',
        'You’re signed in for something else. Log out to send photos here.',
      );
    }
    if (info.settings.uploads === 'pin') {
      throw new HttpError('conflict', 'Enter the event’s Photo PIN to send photos');
    }
    if (!info.open) {
      throw new HttpError('conflict', 'Photos can be sent on the event’s day only');
    }
    if (photos.isBlocked(event.id, { uploadSession: null, uploadAddress: req.ip ?? null })) {
      throw new HttpError('forbidden', 'Photos from this device aren’t accepted at this event');
    }
    const { token, session } = sessions.create({
      userId: null,
      role: 'photo_uploader',
      clubId: event.clubId,
      eventId: event.id,
      expiresAt: info.closesAt,
      userAgent: req.get('user-agent') ?? null,
    });
    res.setHeader('Set-Cookie', sessionCookie(token, session.expiresAt - db.clock()));
    res.status(201).json({ ok: true, created: true });
  });

  /**
   * Checks an event photo may start now, inside the create transaction: photos on, the Photo PIN
   * when asked for, not blocked, the hourly limit, the waiting cap.
   * @param {import('express').Request} req
   * @param {import('../db/repos/events.js').Event} event
   */
  function assertEventPhotoAllowed(req, event) {
    const info = uploadInfo(req, event);
    if (!info.settings?.enabled) {
      throw new HttpError('conflict', 'Photos are turned off for this club');
    }
    if (info.pinMissing) throw new HttpError('forbidden', 'Enter the event’s Photo PIN first');
    if (info.moderator) return;
    const auth = /** @type {import('../auth/middleware.js').Auth} */ (authOf(req));
    const who = { uploadSession: auth.session.id, uploadAddress: req.ip ?? null };
    // A block is for visitors; a volunteer sharing a blocked address still sends photos.
    if (info.guest && photos.isBlocked(event.id, who)) {
      throw new HttpError('forbidden', 'Photos from this device aren’t accepted at this event');
    }
    const since = db.clock() - HOUR_MS;
    const bySession = photos.countStartedSince({
      eventId: event.id,
      since,
      uploadSession: who.uploadSession,
    });
    const byAddress =
      who.uploadAddress === null
        ? 0
        : photos.countStartedSince({ eventId: event.id, since, uploadAddress: who.uploadAddress });
    if (Math.max(bySession, byAddress) >= UPLOAD_LIMITS.perHour) {
      throw new HttpError(
        'conflict',
        `That’s ${UPLOAD_LIMITS.perHour} photos in an hour. Try again a little later.`,
        { status: 429 },
      );
    }
    if (info.needsApproval && photos.waitingBytes(event.id) >= UPLOAD_LIMITS.waitingBytesPerEvent) {
      throw new HttpError(
        'conflict',
        'Too many photos are waiting for approval. Try again once they are checked.',
      );
    }
  }

  router.post(
    '/events/:id/photos',
    requirePermission([...CAR_PHOTO_PERMISSIONS, 'photos.upload'], {
      resolve: (req) => {
        const event = eventById(Number(req.params.id));
        return { clubId: event.clubId, eventId: event.id };
      },
    }),
    (req, res) => {
      const body = parseBody(CreatePhotoSchema, req.body);
      const auth = authOf(req);
      if (body.kind === 'vehicle') {
        const event = eventById(Number(req.params.id));
        const scope = { clubId: event.clubId, eventId: event.id };
        if (!CAR_PHOTO_PERMISSIONS.some((perm) => can(auth, perm, scope))) {
          throw new HttpError('forbidden', 'You do not have permission to do that');
        }
      } else if (!files.roomForEventPhotos()) {
        // Car photos still work: they are small and few, and the desks need them.
        throw new HttpError(
          'conflict',
          'This computer is low on disk space, so it isn’t taking event photos now',
          { status: 507 },
        );
      }
      const photo = db.transaction(() => {
        const event = eventById(Number(req.params.id));
        if (body.kind === 'event') {
          assertEventPhotoAllowed(req, event);
          const ids = [...new Set(body.participantIds ?? [])];
          for (const id of ids) {
            const entry = participants.getById(id);
            if (!entry || entry.eventId !== event.id) {
              throw new HttpError('validation', 'Please check the highlighted fields', {
                fields: { participantIds: 'Choose cars of this event' },
              });
            }
          }
          const made = photos.create({
            clubId: event.clubId,
            eventId: event.id,
            kind: 'event',
            caption: body.caption ?? '',
            credit: body.credit ?? '',
            uploadedByUserId: auth?.user?.id ?? null,
            uploadedByRole: auth?.role ?? null,
            uploadSession: auth?.session.id ?? null,
            uploadAddress: req.ip ?? null,
            takenAt: body.takenAt ?? null,
          });
          photos.setCars(made.id, ids);
          return made;
        }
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
      // A member's saved car photo taken on their page is sent here too, by the member desk.
      requirePermission([...SAVED_PHOTO_PERMISSIONS, 'photos.upload'], {
        resolve: (req) => scopeOf(photoOf(req)),
      }),
      // Before the body is read: a stranger's upload shouldn't be stored even for a moment.
      (req, _res, next) => {
        const photo = photoOf(req);
        assertCanSend(req, photo);
        // A saved car photo is for recognising the car: no original (P13.3).
        if (photo.eventId === null && copy === 'original') {
          throw new HttpError('conflict', 'A saved car photo has no full-size copy');
        }
        next();
      },
      express.raw({ type: () => true, limit: PHOTO_LIMITS[copy].maxBytes }),
      (req, res) => {
        // Checked again with the body in: the photo could have been removed while it uploaded.
        const before = photoOf(req);
        assertCanSend(req, before);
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
        // Event photos stop when the disk runs low, like new uploads (car photos still work).
        if (before.kind === 'event' && !files.roomForEventPhotos()) {
          throw new HttpError(
            'conflict',
            'This computer is low on disk space, so it isn’t taking event photos now',
            { status: 507 },
          );
        }
        const checked = cleanJpeg(body, PHOTO_LIMITS[copy]);
        if (checked.ok === false) {
          const message =
            JPEG_PROBLEMS[/** @type {keyof typeof JPEG_PROBLEMS} */ (checked.problem)];
          throw new HttpError('validation', message, { fields: { file: message } });
        }
        const saved = files.write(before.eventId ?? 'members', copy, checked.bytes);
        const names = COPY_FIELDS[copy];
        /** @type {string[]} */
        let unused = [];
        /** @type {number | null} */
        let entryId = null;
        let finishedEvent = false;
        let photo;
        try {
          photo = db.transaction(() => {
            const current = photos.getById(before.id);
            if (!current || current.status === 'rejected') {
              throw new HttpError('conflict', 'This photo was removed');
            }
            // The waiting cap counts what arrives too: records started just under the cap, or an
            // original sent after its photo is waiting, can't take it past the limit.
            if (
              current.kind === 'event' &&
              ['uploading', 'waiting'].includes(current.status) &&
              uploadInfo(req, eventById(/** @type {number} */ (current.eventId))).needsApproval &&
              photos.waitingBytes(/** @type {number} */ (current.eventId)) + saved.bytes >
                UPLOAD_LIMITS.waitingBytesPerEvent
            ) {
              throw new HttpError(
                'conflict',
                'Too many photos are waiting for approval. Try again once they are checked.',
              );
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
                // Its backup on live (P13.7) didn't have the original yet: send it again.
                backupAt: null,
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
            // A member's car photo stays unfinished until `PUT /members/:id/car-photo` puts it on
            // the car; one never put there is cleared with other unfinished uploads.
            if (next.eventId === null) return next;
            if (next.kind === 'event') {
              // Both small copies are in: the photo waits for approval or is shown at once.
              const event = eventById(/** @type {number} */ (next.eventId));
              const info = uploadInfo(req, event);
              const status = info.needsApproval ? 'waiting' : 'approved';
              const auth = authOf(req);
              const done = /** @type {import('../db/repos/photos.js').Photo} */ (
                photos.update(next.id, {
                  status,
                  ...(status === 'approved' && {
                    reviewedByUserId: auth?.user?.id ?? null,
                    reviewedAt: db.clock(),
                  }),
                })
              );
              audit.record({
                actor: actorOf(req),
                clubId: done.clubId,
                eventId: done.eventId,
                action: 'photo.event.upload',
                detail: { photoId: done.id, status },
              });
              finishedEvent = true;
              return done;
            }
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
        if (finishedEvent) publishEventPhoto(photo);
        const seq = photo.eventId === null ? null : publishEntry(photo.eventId, entryId);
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
    if (photo.kind === 'event') return views.publicOne(photo) !== null;
    if (photo.status !== 'approved') return false;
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
      /** @type {readonly import('../auth/permissions.js').Permission[]} */
      const viewers =
        copy === 'original'
          ? photo.kind === 'event'
            ? ['events.manage', 'photos.moderate']
            : ['events.manage']
          : photo.kind === 'event'
            ? ['photos.moderate']
            : photo.eventId === null
              ? SAVED_PHOTO_PERMISSIONS
              : VOLUNTEER_VIEW;
      const allowed =
        (copy !== 'original' && (visibleToAll || isUploader(req, photo))) ||
        viewers.some((perm) => can(auth, perm, scopeOf(photo)));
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

  // Event photos: the gallery (approved, for anyone), the approvers' list (`photos.moderate`,
  // every state, `?status=` narrows it) and the upload page's own uploads (`?mine=1`).
  router.get('/events/:id/photos', (req, res) => {
    const event = eventById(Number(req.params.id));
    const auth = authOf(req);
    const scope = { clubId: event.clubId, eventId: event.id };
    res.set('Cache-Control', 'no-store');
    if (req.query.mine === '1') {
      res.json({ items: auth ? views.mine(event.id, auth.session.id) : [] });
      return;
    }
    if (!can(auth, 'photos.moderate', scope) || req.query.public === '1') {
      res.json(
        views.publicList(event.id, {
          beforeId: positiveInt(req.query.before, 'before'),
          participantId: positiveInt(req.query.car, 'car'),
        }),
      );
      return;
    }
    const wanted = req.query.status;
    /** @type {readonly import('../db/repos/photos.js').PhotoStatus[]} */
    let statuses = REVIEW_STATUSES;
    if (wanted !== undefined) {
      const list = typeof wanted === 'string' ? wanted.split(',') : [];
      statuses = REVIEW_STATUSES.filter((st) => list.includes(st));
      if (statuses.length === 0) {
        throw new HttpError('validation', 'Choose waiting, approved, hidden or rejected', {
          fields: { status: 'Choose waiting, approved, hidden or rejected' },
        });
      }
    }
    res.json({ items: views.reviewList(event.id, statuses) });
  });

  // ---- Download (P13.6) -------------------------------------------------------------------

  // The event's photos as one zip: approved event photos for approvers, and the car photos too
  // for event staff (`events.manage`, who also see car originals). Originals by default.
  router.get(
    '/events/:id/photos.zip',
    requirePermission(['events.manage', 'photos.moderate'], {
      resolve: (req) => {
        const event = eventById(Number(req.params.id));
        return { clubId: event.clubId, eventId: event.id };
      },
    }),
    async (req, res) => {
      const event = eventById(Number(req.params.id));
      const wanted = req.query.copy ?? 'original';
      const copy = DOWNLOAD_COPIES.find((c) => c === wanted);
      if (!copy) {
        throw new HttpError('validation', 'Choose original or display', {
          fields: { copy: 'Choose original or display' },
        });
      }
      const withCars = can(authOf(req), 'events.manage', {
        clubId: event.clubId,
        eventId: event.id,
      });
      const entries = withCars ? participants.listByEvent(event.id) : [];
      const carPhotos = new Map(
        photos.listByEvent(event.id, { kind: 'vehicle' }).map((photo) => [photo.id, photo]),
      );
      const list = photoDownloadEntries({
        eventPhotos: photos.listByEvent(event.id, { kind: 'event', statuses: ['approved'] }),
        entries,
        carPhotos,
        copy,
        withCars,
      });
      // Resolved first, so a bad stored name is an ordinary error answer, not a cut download.
      const onDisk = list.map((item) => ({ ...item, file: files.resolve(item.file) }));
      res.set('Cache-Control', 'no-store');
      res.attachment(photoDownloadName(event));
      res.type('application/zip');
      try {
        await writePhotoZip(onDisk, res);
      } catch (err) {
        if (/cancelled/.test(String(err))) return;
        // Once bytes are sent, all that's left is to cut the download short.
        if (res.headersSent) {
          res.destroy();
          return;
        }
        res.removeHeader('Content-Disposition');
        throw err;
      }
    },
  );

  // ---- Approval (P13.5) -------------------------------------------------------------------

  /**
   * Checks car tags are entries of the photo's event.
   * @param {readonly number[]} ids
   * @param {number} eventId
   */
  function assertEventEntries(ids, eventId) {
    for (const id of ids) {
      const entry = participants.getById(id);
      if (!entry || entry.eventId !== eventId) {
        throw new HttpError('validation', 'Please check the highlighted fields', {
          fields: { participantIds: 'Choose cars of this event' },
        });
      }
    }
  }

  const onEventPhoto = requirePermission('photos.moderate', {
    resolve: (req) => scopeOf(eventPhotoOf(req)),
  });

  // An approver approves, hides or rejects a photo, or edits its caption, credit or car tags.
  router.patch('/photos/:id', onEventPhoto, (req, res) => {
    const body = parseBody(UpdatePhotoSchema, req.body);
    const auth = authOf(req);
    let wasPublic = false;
    const photo = db.transaction(() => {
      const current = eventPhotoOf(req);
      if (current.kind !== 'event') throw new HttpError('not_found', 'Photo not found');
      if (current.status === 'uploading' || current.status === 'rejected') {
        throw new HttpError(
          'conflict',
          current.status === 'rejected' ? 'This photo was rejected' : 'This photo isn’t finished',
        );
      }
      wasPublic = views.publicOne(current) !== null;
      /** @type {Partial<import('../db/repos/photos.js').Photo>} */
      const changes = {};
      if (body.status !== undefined && body.status !== current.status) {
        if (!canReview(current.status, body.status)) {
          throw new HttpError('conflict', 'This photo can’t change that way');
        }
        Object.assign(changes, {
          status: body.status,
          reviewedByUserId: auth?.user?.id ?? null,
          reviewedAt: db.clock(),
        });
      }
      if (body.caption !== undefined) changes.caption = body.caption;
      if (body.credit !== undefined) changes.credit = body.credit;
      if (body.participantIds !== undefined) {
        const ids = [...new Set(body.participantIds)];
        assertEventEntries(ids, /** @type {number} */ (current.eventId));
        photos.setCars(current.id, ids);
      }
      const next = /** @type {import('../db/repos/photos.js').Photo} */ (
        photos.update(current.id, changes)
      );
      audit.record({
        actor: actorOf(req),
        clubId: next.clubId,
        eventId: next.eventId,
        action: 'photo.event.update',
        detail: {
          photoId: next.id,
          ...(changes.status && { from: current.status, to: changes.status }),
          fields: Object.keys(body),
        },
      });
      return next;
    });
    publishEventPhoto(photo, { wasPublic });
    const [item] = views.withCars([photo], { forPublic: false });
    res.json({ photo: item });
  });

  // Approve many waiting photos at once. Photos that aren't waiting any more are skipped.
  router.post(
    '/events/:id/photos/approve',
    requirePermission('photos.moderate', {
      resolve: (req) => {
        const event = eventById(Number(req.params.id));
        return { clubId: event.clubId, eventId: event.id };
      },
    }),
    (req, res) => {
      const body = parseBody(ApprovePhotosSchema, req.body);
      const auth = authOf(req);
      const event = eventById(Number(req.params.id));
      const approved = db.transaction(() => {
        /** @type {import('../db/repos/photos.js').Photo[]} */
        const done = [];
        for (const id of new Set(body.photoIds)) {
          const current = photos.getById(id);
          if (!current || current.eventId !== event.id || current.kind !== 'event') continue;
          if (current.status !== 'waiting') continue;
          done.push(
            /** @type {import('../db/repos/photos.js').Photo} */ (
              photos.update(id, {
                status: 'approved',
                reviewedByUserId: auth?.user?.id ?? null,
                reviewedAt: db.clock(),
              })
            ),
          );
        }
        if (done.length > 0) {
          audit.record({
            actor: actorOf(req),
            clubId: event.clubId,
            eventId: event.id,
            action: 'photo.event.approve',
            detail: { photoIds: done.map((p) => p.id) },
          });
        }
        return done;
      });
      for (const photo of approved) publishEventPhoto(photo);
      res.json({ approved: approved.map((p) => p.id) });
    },
  );

  // "Block this uploader": the photo's upload session and device can't send photos to this event
  // any more, and their waiting photos are rejected. A visitor's upload session is ended too.
  router.post(
    '/events/:id/photo-blocks',
    requirePermission('photos.moderate', {
      resolve: (req) => {
        const event = eventById(Number(req.params.id));
        return { clubId: event.clubId, eventId: event.id };
      },
    }),
    (req, res) => {
      const body = parseBody(BlockUploaderSchema, req.body);
      const auth = authOf(req);
      const event = eventById(Number(req.params.id));
      const rejected = db.transaction(() => {
        const photo = photos.getById(body.photoId);
        if (!photo || photo.eventId !== event.id || photo.kind !== 'event') {
          throw new HttpError('validation', 'Please check the highlighted fields', {
            fields: { photoId: 'Choose a photo of this event' },
          });
        }
        // Only a visitor: the event's own team (signed in, or with a role's PIN, even one that
        // has since ended) have their photos removed instead.
        if (photo.uploadedByRole !== 'photo_uploader' || photo.uploadSession === null) {
          throw new HttpError('conflict', 'This photo is from the event’s team, not a visitor');
        }
        const who = { uploadSession: photo.uploadSession, uploadAddress: photo.uploadAddress };
        const session = sessionRows.get(photo.uploadSession);
        photos.addBlock({ eventId: event.id, ...who, createdByUserId: auth?.user?.id ?? null });
        const waiting = photos.listWaitingFromVisitor(event.id, photo.uploadSession);
        const done = waiting.map(
          (p) =>
            /** @type {import('../db/repos/photos.js').Photo} */ (
              photos.update(p.id, {
                status: 'rejected',
                reviewedByUserId: auth?.user?.id ?? null,
                reviewedAt: db.clock(),
              })
            ),
        );
        if (session?.role === 'photo_uploader') sessionRows.remove(session.id);
        audit.record({
          actor: actorOf(req),
          clubId: event.clubId,
          eventId: event.id,
          action: 'photo.uploader.block',
          detail: { photoId: photo.id, rejected: done.map((p) => p.id) },
        });
        return done;
      });
      for (const photo of rejected) publishEventPhoto(photo);
      res.status(201).json({ rejected: rejected.map((p) => p.id) });
    },
  );

  // "Use for this car next time" (P13.3): the photo is copied onto the member's car (added to
  // their cars when it isn't there yet), and their next entry with that car starts with it.
  router.post(
    '/photos/:id/save-for-car',
    requirePermission([...CAR_PHOTO_PERMISSIONS], { resolve: (req) => scopeOf(eventPhotoOf(req)) }),
    (req, res) => {
      const photo = eventPhotoOf(req);
      assertCanChange(req, photo);
      const entry = photo.participantId === null ? null : participants.getById(photo.participantId);
      if (photo.status !== 'approved' || !entry || entry.vehiclePhotoId !== photo.id) {
        throw new HttpError('conflict', 'This isn’t the car’s current photo');
      }
      if (entry.memberId === null) {
        throw new HttpError(
          'conflict',
          'This driver isn’t a member, so there is no car to save it on',
        );
      }
      if (!entry.carMake && !entry.carModel) {
        throw new HttpError('conflict', 'Enter the car’s make or model first');
      }
      assertPhotosOn(photo.clubId);
      const memberId = entry.memberId;
      let copied;
      try {
        copied = copyCarPhotoFiles({ files, photo, owner: 'members' });
      } catch {
        // After a restore without the photos folder, the record can be here without its files.
        throw new HttpError('conflict', 'This photo isn’t on this computer');
      }
      /** @type {string[]} */
      let unused = [];
      let saved;
      try {
        saved = db.transaction(() => {
          const member = members.getById(memberId);
          if (!member) throw new HttpError('conflict', 'That member was removed');
          const car = {
            year: entry.carYear,
            make: entry.carMake,
            model: entry.carModel,
            color: entry.carColor,
          };
          let found = memberCars.find(member.id, car);
          if (!found && member.cars.length >= MEMBER_LIMITS.cars) {
            throw new HttpError(
              'conflict',
              `This member already has ${MEMBER_LIMITS.cars} cars. Remove one on their page first.`,
            );
          }
          if (!found) {
            members.update(member.id, { cars: [...member.cars, { ...car, description: '' }] });
            found = /** @type {{ id: number, photoId: number | null }} */ (
              memberCars.find(member.id, car)
            );
          }
          const made = photos.create({ clubId: photo.clubId, eventId: null, kind: 'vehicle' });
          const done = /** @type {import('../db/repos/photos.js').Photo} */ (
            photos.update(made.id, copied.fields)
          );
          memberCars.setPhoto(found.id, done.id);
          const old = found.photoId === null ? null : photos.getById(found.photoId);
          if (old) {
            photos.remove(old.id);
            unused = [old.displayFile, old.thumbFile, old.originalFile].filter((f) => f !== null);
          }
          audit.record({
            actor: actorOf(req),
            clubId: photo.clubId,
            eventId: photo.eventId,
            action: 'photo.member_car.set',
            detail: { photoId: done.id, fromPhotoId: photo.id, memberId: member.id },
          });
          return done;
        });
      } catch (err) {
        files.remove(copied.files);
        throw err;
      }
      files.remove(unused);
      res.status(201).json({ photo: photoView(saved) });
    },
  );

  // ---- A car photo taken on a member's page (Chris, 2026-12-16) ---------------------------------
  // The member desk adds a photo straight onto a member's car, so their next entry with that car
  // starts with it (as "Use for this car next time" does from an event). Three steps, like other
  // photos: the record, the display copy and thumbnail (`PUT /photos/:id/...`), then this car.

  /** @param {import('express').Request} req */
  function memberOf(req) {
    const member = members.getById(Number(req.params.id));
    if (!member) throw new HttpError('not_found', 'Member not found');
    return member;
  }
  const onMember = requirePermission('members.manage', {
    resolve: (req) => ({ clubId: memberOf(req).clubId }),
  });

  router.post('/members/:id/car-photos', onMember, (req, res) => {
    const body = parseBody(StartMemberCarPhotoSchema, req.body);
    const member = memberOf(req);
    assertPhotosOn(member.clubId);
    const photo = photos.create({
      clubId: member.clubId,
      eventId: null,
      kind: 'vehicle',
      uploadedByUserId: authOf(req)?.user?.id ?? null,
      takenAt: body.takenAt ?? null,
    });
    res.status(201).json({ photo: photoView(photo) });
  });

  router.put('/members/:id/car-photo', onMember, (req, res) => {
    const body = parseBody(SetMemberCarPhotoSchema, req.body);
    const car = {
      year: body.car.year ?? null,
      make: body.car.make ?? '',
      model: body.car.model ?? '',
      color: body.car.color ?? '',
    };
    /** @type {string[]} */
    let unused = [];
    const done = db.transaction(() => {
      const member = memberOf(req);
      assertPhotosOn(member.clubId);
      const photo = photos.getById(body.photoId);
      if (!photo || photo.clubId !== member.clubId || photo.eventId !== null) {
        throw new HttpError('not_found', 'Photo not found');
      }
      if (photo.status !== 'uploading' || !photo.displayFile || !photo.thumbFile) {
        throw new HttpError('conflict', 'This photo isn’t ready yet, or is on a car already');
      }
      const found = memberCars.find(member.id, car);
      if (!found) {
        throw new HttpError(
          'conflict',
          'This car changed or was removed meanwhile. Reload the page and try again.',
        );
      }
      const finished = /** @type {import('../db/repos/photos.js').Photo} */ (
        photos.update(photo.id, { status: 'approved' })
      );
      memberCars.setPhoto(found.id, finished.id);
      const old = found.photoId === null ? null : photos.getById(found.photoId);
      if (old) {
        photos.remove(old.id);
        unused = [old.displayFile, old.thumbFile, old.originalFile].filter((f) => f !== null);
      }
      audit.record({
        actor: actorOf(req),
        clubId: member.clubId,
        action: 'photo.member_car.set',
        detail: {
          photoId: finished.id,
          memberId: member.id,
          car: carKey(car),
          replaced: old?.id ?? null,
        },
      });
      return finished;
    });
    files.remove(unused);
    res.json({ photo: photoView(done) });
  });

  router.delete(
    '/photos/:id',
    requirePermission([...SAVED_PHOTO_PERMISSIONS, 'photos.upload', 'photos.moderate'], {
      resolve: (req) => scopeOf(photoOf(req)),
    }),
    (req, res) => {
      let wasPublic = false;
      const { gone, entryId } = db.transaction(() => {
        const photo = photoOf(req);
        assertCanChange(req, photo);
        wasPublic = photo.kind === 'event' && views.publicOne(photo) !== null;
        // A saved car photo: its car forgets it. Past entries keep their own copies.
        if (photo.eventId === null) memberCars.clearPhoto(photo.id);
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
      if (gone.kind === 'event') publishEventPhoto(gone, { wasPublic, removed: true });
      const seq = gone.eventId === null ? null : publishEntry(gone.eventId, entryId);
      res.json({ ok: true, seq });
    },
  );

  return router;
}
