// SPDX-License-Identifier: AGPL-3.0-only
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { authOf, requirePermission } from '../auth/middleware.js';
import { can } from '../auth/permissions.js';
import { auditRepo } from '../db/repos/audit.js';
import { eventsRepo } from '../db/repos/events.js';
import { runsRepo } from '../db/repos/runs.js';
import { settingsRepo } from '../db/repos/settings.js';
import { syncRepo } from '../db/repos/sync.js';
import { timerEventsRepo } from '../db/repos/timerEvents.js';
import { usersRepo } from '../db/repos/users.js';
import { eventDayTruth, eventWindow, recordingsForDay } from '../domain/captureKit/eventDay.js';
import { RECORDING_PREFIX } from '../hardware/recorder.js';
import { SESSION_PREFIX, sideFiles } from '../hardware/session.js';
import {
  CONSENT_TEXT,
  EVENT_CONSENT_TEXT,
  MAX_SEND_BYTES,
  headerOf,
  recordingSpan,
  timerLabel,
} from '../services/captureSend.js';
import { DEMO_SETTINGS_KEY } from '../services/demo.js';
import { HttpError } from './errors.js';
import { CAPTURE_NAME } from './schemas/hardware.js';
import { MarkerSchema, SendSchema, StartSessionSchema } from './schemas/timerTest.js';
import { NoBodySchema } from './schemas/timing.js';
import { parseBody } from './validate.js';

/** The zip an event day downloads as. @param {{ id: number, date: string }} event */
const eventZipName = (event) => `event-${event.date}-${event.id}.zip`;

/** A draft truth or report beside a recording. */
const SIDE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(truth|report)\.json$/;

/**
 * Whether an address is this computer.
 * @param {string | undefined} address
 */
export function isLoopbackAddress(address) {
  if (!address) return false;
  return address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.');
}

/**
 * The timer test API (P5.9): a live view of a serial port that records what it sends, and the
 * guided test built on it. After setup it needs `timing.manage`, scoped like the hardware API
 * (the live event's club, or the owner when none is live). Before setup there are no accounts,
 * so it answers only requests from this computer: a club can test a timer without making a club
 * first, and nobody else on the Wi-Fi can open its port.
 *
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {ReturnType<typeof import('../hardware/session.js').createCaptureSessions>} deps.sessions
 * @param {() => Promise<{ ok: true, ports: import('../hardware/ports.js').PortInfo[] } | { ok: false, error: string }>} deps.listPorts
 * @param {string} deps.capturesDir
 * @param {ReturnType<typeof import('../services/captureSend.js').createCaptureSender>} [deps.sender]
 *   zips recordings and sends them to live.axti.me (P5.9, part 3)
 * @param {boolean} [deps.trustProxy] behind a proxy every request comes from this computer, so
 *   the before-setup rule can't tell who is asking and refuses everyone
 * @returns {import('express').Router}
 */
export function timerTestRouter({
  db,
  sessions,
  listPorts,
  capturesDir,
  sender,
  trustProxy = false,
}) {
  const router = Router();
  const users = usersRepo(db);
  const events = eventsRepo(db);
  const settings = settingsRepo(db);
  const audit = auditRepo(db);
  const sync = syncRepo(db);

  /** The demo club's id, if there is one. */
  const demoClubId = () =>
    /** @type {{ clubId?: number } | undefined} */ (settings.get(DEMO_SETTINGS_KEY))?.clubId;

  /**
   * The club a timer test recording is sent as (only an RM paired with the club on live may
   * send, Chris 2026-12-18): the only club on this computer with a key, never the demo club.
   * A recording doesn't say which club made it, so with two keyed clubs it is emailed instead
   * of filed under whichever is live.
   * @returns {{ clubId: number, key: string } | null}
   */
  function timerTestClub() {
    const keyed = sync.keyedClubs().filter((k) => k.clubId !== demoClubId());
    return keyed.length === 1 ? (keyed[0] ?? null) : null;
  }

  /**
   * Why this request can't send a timer test recording, or null when it can. Sending speaks for
   * the club (live counts it against the club, and can stop the club), so it takes the club's
   * admins (`events.manage`), as the event-day send does: not a Time Keeper's PIN sign-in.
   * @param {import('express').Request} req
   * @returns {{ why: 'off' | 'not-paired' | 'not-allowed' | null, key: string | null }}
   */
  function timerTestSend(req) {
    const club = timerTestClub();
    const why = sender ? sender.cannotSend(club?.key ?? null) : 'off';
    if (why || !club) return { why: why ?? 'not-paired', key: null };
    if (!can(authOf(req), 'events.manage', { clubId: club.clubId })) {
      return { why: 'not-allowed', key: null };
    }
    return { why: null, key: club.key };
  }

  /** @param {'off' | 'not-paired' | 'not-allowed'} why */
  const refusedSend = (why) =>
    new HttpError(
      why === 'not-allowed' ? 'forbidden' : 'conflict',
      why === 'not-allowed'
        ? 'Sending speaks for the club, so only its admins can send. Download the zip and email it instead.'
        : why === 'off'
          ? 'Sending to live.axti.me is turned off on this computer. Download the zip and email it instead.'
          : 'Only an RM connected to the club on live.axti.me can send it. Download the zip and email it to captures@axti.me instead.',
    );

  /**
   * Whether a send can go from here, and the mail to send with the zip instead (also when it's
   * too big to send).
   * @param {string | null} key
   * @param {() => Parameters<NonNullable<typeof sender>['emailDraft']>[0]} about
   */
  function sendState(key, about) {
    const why = sender ? sender.cannotSend(key) : 'off';
    return {
      canSend: why === null,
      cannotSend: why,
      email: sender ? sender.emailDraft(about()) : null,
    };
  }

  const manage = requirePermission('timing.manage', {
    resolve: () => {
      const live = events.getLive();
      // As on the hardware API: the demo club's logins are public, so the real port stays with
      // the owner while its event is live.
      const demo = /** @type {{ clubId?: number } | undefined} */ (settings.get(DEMO_SETTINGS_KEY));
      if (!live || live.clubId === demo?.clubId) return { clubId: null };
      return { clubId: live.clubId, eventId: live.id };
    },
  });

  /** @type {import('express').RequestHandler} */
  const access = (req, res, next) => {
    if (users.count() > 0) return manage(req, res, next);
    if (!trustProxy && isLoopbackAddress(req.socket.remoteAddress)) return next();
    next(
      new HttpError(
        'forbidden',
        'Until AXti.me RM is set up, the timer test opens only on the computer it runs on.',
      ),
    );
  };

  /** @param {import('express').Request} req @param {string} action @param {unknown} [detail] */
  function record(req, action, detail) {
    const auth = authOf(req);
    const live = events.getLive();
    audit.record({
      actor: auth?.user?.username ?? (auth ? `worker:${auth.role}` : 'this computer'),
      clubId: live?.clubId ?? null,
      eventId: live?.id ?? null,
      action: `timer_test.${action}`,
      detail,
    });
  }

  function recordings() {
    try {
      return readdirSync(capturesDir)
        .filter((name) => name.startsWith(SESSION_PREFIX) && CAPTURE_NAME.test(name))
        .map((name) => {
          const stat = statSync(path.join(capturesDir, name));
          const side = sideFiles(name);
          return {
            name,
            size: stat.size,
            modifiedAt: stat.mtimeMs,
            // The draft truth and report written when the recording stopped, if any.
            truth: existsSync(path.join(capturesDir, side.truth)) ? side.truth : null,
            report: existsSync(path.join(capturesDir, side.report)) ? side.report : null,
            sent: sender?.receipt(name) ?? null,
            // The mail to send with the zip when this RM can't upload it.
            email: sender
              ? sender.emailDraft({
                  what: 'timer test',
                  file: name.replace(/\.axtcap$/, '.zip'),
                  timer: timerLabel(capturesDir, name),
                  consent: CONSENT_TEXT,
                })
              : null,
          };
        })
        .sort((a, b) => b.modifiedAt - a.modifiedAt);
    } catch {
      return [];
    }
  }

  /** @param {unknown} err */
  function asHttp(err) {
    const code = /** @type {{ code?: string }} */ (err)?.code;
    const message = /** @type {Error} */ (err)?.message ?? String(err);
    if (code === 'conflict' || code === 'port') return new HttpError('conflict', message);
    if (code === 'validation') return new HttpError('validation', message);
    return err;
  }

  router.get('/timer-test', access, (req, res) => {
    const since = Number(req.query.since ?? 0);
    res.json(sessions.status(Number.isFinite(since) && since > 0 ? since : 0));
  });

  router.get('/timer-test/ports', access, async (_req, res) => {
    const result = await listPorts();
    res.json('error' in result ? { ports: [], error: result.error } : { ports: result.ports });
  });

  router.post('/timer-test/start', access, async (req, res) => {
    const body = parseBody(StartSessionSchema, req.body);
    const listed = await listPorts();
    const usb = 'ports' in listed ? listed.ports.find((p) => p.path === body.port) : undefined;
    try {
      await sessions.start({ ...body, usb });
    } catch (err) {
      throw asHttp(err);
    }
    record(req, 'start', { port: body.port, device: body.device, mode: body.mode });
    res.json(sessions.status());
  });

  router.post('/timer-test/mark', access, (req, res) => {
    const marker = parseBody(MarkerSchema, req.body);
    try {
      res.json(sessions.mark(marker));
    } catch (err) {
      throw asHttp(err);
    }
  });

  router.post('/timer-test/stop', access, async (req, res) => {
    parseBody(NoBodySchema, req.body ?? {});
    const summary = await sessions.stop();
    if (summary) record(req, 'stop', { file: summary.file, bytes: summary.counts.bytes });
    res.json(sessions.status());
  });

  router.get('/timer-test/recordings', access, (req, res) => {
    const { why } = timerTestSend(req);
    res.json({ items: recordings(), canSend: why === null, cannotSend: why });
  });

  // Event-day mode (P5.9, part 3b): an event's raw timer recordings and its runs. It speaks for
  // the club (the agreement box), so it takes `events.manage` for the event's club: club and
  // event admins, not volunteers signed in with a PIN. Never the demo club's events: its logins
  // are public, and the recordings are the real timer's.
  /** @param {import('express').Request} req */
  const eventOf = (req) => {
    const event = events.getById(Number(req.params.eventId));
    if (!event || event.clubId === demoClubId()) throw new HttpError('not_found', 'No such event');
    return event;
  };
  const manageEvent = requirePermission('events.manage', {
    resolve: (req) => {
      const event = eventOf(req);
      return { clubId: event.clubId, eventId: event.id };
    },
  });

  /** The day's recordings and draft truth. @param {import('express').Request} req */
  function eventDay(req) {
    const event = eventOf(req);
    const runs = runsRepo(db).listByEvent(event.id);
    const timerEvents = timerEventsRepo(db).listByEvent(event.id);
    /** @type {string[]} */
    let names = [];
    try {
      names = readdirSync(capturesDir).filter(
        (name) => name.startsWith(RECORDING_PREFIX) && CAPTURE_NAME.test(name),
      );
    } catch {
      // No captures folder yet: nothing was recorded.
    }
    const spans = names
      .map((name) => recordingSpan(capturesDir, name))
      .filter((span) => span !== null);
    const window = eventWindow({ timerEvents });
    const picked = recordingsForDay(spans, window);
    const files = picked.map((span) => span.name);
    return {
      event,
      picked,
      window: window ?? { from: 0, to: 0 },
      runs: runs.length,
      timerEvents: timerEvents.filter((e) => e.source === 'hardware').length,
      files,
      truth: eventDayTruth({ event, runs, timerEvents, recordings: files }),
    };
  }

  router.get('/events/:eventId/timer-recording', manageEvent, (req, res) => {
    const day = eventDay(req);
    // Packed now to know its size: a day of timer bytes is small, but live takes at most 5 MB.
    const zipBytes = sender && day.files.length > 0 ? sender.packEvent(day).length : 0;
    res.json({
      recordings: day.picked,
      runs: day.runs,
      timerEvents: day.timerEvents,
      tooBig: zipBytes > MAX_SEND_BYTES,
      ...sendState(sync.clubKey(day.event.clubId), () => ({
        what: 'event day timer recording',
        file: eventZipName(day.event),
        // The timer type, as the upload names it.
        timer: day.files.map((f) => headerOf(capturesDir, f).device).find(Boolean) ?? '',
        consent: EVENT_CONSENT_TEXT,
      })),
      sent: sender?.eventReceipt(day.event.id) ?? null,
    });
  });

  router.get('/events/:eventId/timer-recording/zip', manageEvent, (req, res) => {
    if (!sender) throw new HttpError('not_found', 'No such recording');
    const day = eventDay(req);
    if (day.files.length === 0) {
      throw new HttpError('not_found', 'There are no timer recordings from this event.');
    }
    const zip = sender.packEvent(day);
    audit.record({
      actor: authOf(req)?.user?.username ?? 'unknown',
      clubId: day.event.clubId,
      eventId: day.event.id,
      action: 'timer_test.download_event',
      detail: { files: day.files },
    });
    res.attachment(eventZipName(day.event));
    res.type('application/zip').send(Buffer.from(zip));
  });

  router.post('/events/:eventId/timer-recording/send', manageEvent, async (req, res) => {
    const body = parseBody(SendSchema, req.body);
    if (!sender) throw new HttpError('not_found', 'No such recording');
    const key = sync.clubKey(eventOf(req).clubId);
    const why = sender.cannotSend(key);
    // Refused before the day is gathered and packed.
    if (why) throw refusedSend(why);
    const day = eventDay(req);
    let receipt;
    try {
      receipt = await sender.sendEvent(
        day.event.id,
        day,
        { club: body.club, note: body.note },
        key,
      );
    } catch (err) {
      throw new HttpError('conflict', /** @type {Error} */ (err).message);
    }
    audit.record({
      actor: authOf(req)?.user?.username ?? 'unknown',
      clubId: day.event.clubId,
      eventId: day.event.id,
      action: 'timer_test.send_event',
      detail: { files: day.files, receipt: receipt.id },
    });
    res.json(receipt);
  });

  /** A recording the list has, by its `.axtcap` name. @param {unknown} raw */
  function recordingNamed(raw) {
    const name = String(raw);
    const found = recordings().find((r) => r.name === name);
    if (!CAPTURE_NAME.test(name) || !found) throw new HttpError('not_found', 'No such recording');
    return found;
  }

  router.get('/timer-test/recordings/:name/zip', access, (req, res) => {
    if (!sender) throw new HttpError('not_found', 'No such recording');
    const found = recordingNamed(req.params.name);
    if (sessions.status().active && sessions.status().session?.file === found.name) {
      throw new HttpError('conflict', 'Stop the recording first.');
    }
    const zip = sender.pack(found.name);
    res.attachment(found.name.replace(/\.axtcap$/, '.zip'));
    res.type('application/zip').send(Buffer.from(zip));
  });

  router.post('/timer-test/recordings/:name/send', access, async (req, res) => {
    const body = parseBody(SendSchema, req.body);
    if (!sender) throw new HttpError('not_found', 'No such recording');
    const found = recordingNamed(req.params.name);
    const status = sessions.status();
    if (status.active && status.session?.file === found.name) {
      throw new HttpError('conflict', 'Stop the recording first.');
    }
    const { why, key } = timerTestSend(req);
    if (why) throw refusedSend(why);
    let receipt;
    try {
      receipt = await sender.send(found.name, { club: body.club, note: body.note }, key);
    } catch (err) {
      throw new HttpError('conflict', /** @type {Error} */ (err).message);
    }
    record(req, 'send', { file: found.name, receipt: receipt.id });
    res.json(receipt);
  });

  router.get('/timer-test/recordings/:name', access, (req, res) => {
    const name = String(req.params.name);
    const known = recordings().some(
      (r) => r.name === name || r.truth === name || r.report === name,
    );
    if (!(CAPTURE_NAME.test(name) || SIDE_NAME.test(name)) || !known) {
      throw new HttpError('not_found', 'No such recording');
    }
    res.download(path.join(capturesDir, name), name);
  });

  return router;
}
