// SPDX-License-Identifier: AGPL-3.0-only
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { authOf, requirePermission } from '../auth/middleware.js';
import { auditRepo } from '../db/repos/audit.js';
import { clubsRepo } from '../db/repos/clubs.js';
import { eventsRepo } from '../db/repos/events.js';
import { syncRepo } from '../db/repos/sync.js';
import { AnonymizeError, anonymizeInHelper } from '../services/anonymizeProcess.js';
import { RECORDING_CONSENT_TEXT } from '../services/captureSend.js';
import { HttpError } from './errors.js';
import { MarkSchema, RecordingLimitsSchema, SendRecordingSchema } from './schemas/recordings.js';
import { parseBody } from './validate.js';

/** A recording's file name, as the recorder makes them. */
const NAME = /^event-\d+-\d{4}-\d{2}-\d{2}(-\d+)?\.axtrec$/;

/**
 * Sends a file from disk as it is read. Gone meanwhile (the keep limits) is a 404.
 * @param {import('express').Response} res
 * @param {string} file
 * @returns {Promise<void>}
 */
function sendFile(res, file) {
  return new Promise((resolve, reject) => {
    res.sendFile(path.resolve(file), { dotfiles: 'allow' }, (err) => {
      if (!err) resolve();
      else if (res.headersSent) resolve();
      else if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') {
        reject(new HttpError('not_found', 'No such recording'));
      } else reject(err);
    });
  });
}

/**
 * Event-day recordings on the event page and Server settings (phase-17 P17.6): the list,
 * downloads (full and anonymized), notes, Send to AXti.me (the anonymized copy only) and how many
 * this computer keeps. The full recording holds the club's people, so everything here needs
 * `events.manage` for the event's club (decision 3), and the keep limits `server.manage`.
 *
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {ReturnType<typeof import('../services/recording.js').createRecordingService>} deps.recorder
 * @param {ReturnType<typeof import('../services/captureSend.js').createCaptureSender>} [deps.sender]
 * @param {ReturnType<typeof import('../db/repos/settings.js').machineSettingsRepo>} [deps.machineSettings]
 * @returns {import('express').Router}
 */
export function recordingsRouter({ db, recorder, sender, machineSettings }) {
  const router = Router();
  const audit = auditRepo(db);
  const events = eventsRepo(db);
  const clubs = clubsRepo(db);
  const sync = syncRepo(db);

  /**
   * Whether this club's recordings can be sent from here (only an RM paired with the club on
   * live.axti.me may, Chris 2026-12-18), and why not.
   * @param {number} clubId
   */
  const sendState = (clubId) => {
    const why = sender ? sender.cannotSend(sync.clubKey(clubId)) : 'off';
    return { canSend: why === null, cannotSend: why };
  };

  /** @param {import('express').Request} req */
  const eventOf = (req) => {
    const id = Number(req.params.eventId);
    const event = Number.isSafeInteger(id) ? events.getById(id) : null;
    if (!event) throw new HttpError('not_found', 'No such event');
    return event;
  };
  const manageEvent = requirePermission('events.manage', {
    resolve: (req) => {
      const event = eventOf(req);
      return { clubId: event.clubId, eventId: event.id };
    },
  });
  const manageServer = requirePermission('server.manage');

  /** @param {import('express').Request} req @param {string} action @param {Record<string, unknown>} detail */
  const record = (req, action, detail) => {
    const event = eventOf(req);
    audit.record({
      actor: authOf(req)?.user?.username ?? 'unknown',
      clubId: event.clubId,
      eventId: event.id,
      action: `recording.${action}`,
      detail,
    });
  };

  /**
   * A recording of this event by name: today's while it goes on (zipped now), or a finished one
   * (read only when its bytes are needed: a download sends the file).
   * @param {import('express').Request} req
   * @returns {Promise<{ name: string, bytes?: Uint8Array, file?: string, inProgress?: boolean }>}
   */
  async function recordingOf(req) {
    const event = eventOf(req);
    const name = String(req.params.name);
    const mine = NAME.test(name) && name.startsWith(`event-${event.id}-`);
    if (mine) {
      const live = recorder.status().recording.find((r) => r.eventId === event.id);
      if (live && `${live.name}.axtrec` === name) {
        const current = await recorder.current(event.id);
        if (current && current.name === name) return { ...current, inProgress: true };
      }
      const file = recorder.fileOf(name);
      if (file) return { name, file };
    }
    throw new HttpError('not_found', 'No such recording');
  }

  /**
   * A recording's bytes.
   * @param {{ bytes?: Uint8Array, file?: string }} rec
   * @returns {Promise<Uint8Array>}
   */
  async function bytesOf(rec) {
    if (rec.bytes) return rec.bytes;
    try {
      return new Uint8Array(await readFile(/** @type {string} */ (rec.file)));
    } catch {
      // Removed meanwhile (the keep limits, a switch).
      throw new HttpError('not_found', 'No such recording');
    }
  }

  /** @param {Uint8Array} bytes */
  const asBuffer = (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  /**
   * The anonymized copy, made off the server's thread. A refusal (the leak check, a column with
   * no rule, a broken file) is a 409 with a message a person can act on.
   * @param {{ name: string, bytes?: Uint8Array, file?: string }} rec
   */
  async function anonymized(rec) {
    const bytes = await bytesOf(rec);
    try {
      return await anonymizeInHelper(bytes);
    } catch (err) {
      if (err instanceof AnonymizeError) throw new HttpError('conflict', err.message);
      throw err;
    }
  }

  router.get('/events/:eventId/recordings', manageEvent, (req, res) => {
    const event = eventOf(req);
    const club = clubs.getById(event.clubId);
    const now = recorder.status().recording.find((r) => r.eventId === event.id) ?? null;
    res.json({
      recording: now
        ? { name: `${now.name}.axtrec`, startedAt: now.startedAt, inputs: now.inputs }
        : null,
      files: recorder
        .list()
        .filter((f) => f.eventId === event.id)
        .map((f) => ({
          name: f.name,
          date: f.date,
          bytes: f.bytes,
          sent: sender?.recordingReceipt(f.name) ?? null,
          // The mail to send with the anonymized copy when this RM can't upload it.
          email: sender
            ? sender.emailDraft({
                what: 'event-day recording',
                file: f.name.replace(/\.axtrec$/, '-anonymized.axtrec'),
                consent: RECORDING_CONSENT_TEXT,
              })
            : null,
        })),
      clubRecords: club?.settings.recordEventDays !== false,
      eventRecords: event.recording !== 'off',
      ...sendState(event.clubId),
      consentText: RECORDING_CONSENT_TEXT,
    });
  });

  router.post('/events/:eventId/recordings/marks', manageEvent, (req, res) => {
    const body = parseBody(MarkSchema, req.body);
    const event = eventOf(req);
    if (!recorder.mark(event.id, body.text)) {
      throw new HttpError('conflict', 'This event isn’t being recorded right now.');
    }
    res.json({ ok: true });
  });

  router.get('/events/:eventId/recordings/:name', manageEvent, async (req, res) => {
    const rec = await recordingOf(req);
    record(req, 'download', { name: rec.name });
    res.attachment(rec.name);
    res.type('application/zip');
    if (rec.bytes) res.send(asBuffer(rec.bytes));
    else await sendFile(res, /** @type {string} */ (rec.file));
  });

  router.get('/events/:eventId/recordings/:name/anonymized', manageEvent, async (req, res) => {
    const rec = await recordingOf(req);
    const bytes = await anonymized(rec);
    record(req, 'download_anonymized', { name: rec.name });
    res.attachment(rec.name.replace(/\.axtrec$/, '-anonymized.axtrec'));
    res.type('application/zip').send(asBuffer(bytes));
  });

  router.post('/events/:eventId/recordings/:name/send', manageEvent, async (req, res) => {
    const body = parseBody(SendRecordingSchema, req.body);
    if (!sender) throw new HttpError('not_found', 'No such recording');
    const event = eventOf(req);
    const key = sync.clubKey(event.clubId);
    // Refused before the recording is anonymized, which takes a while.
    if (sender.cannotSend(key)) {
      throw new HttpError(
        'conflict',
        'Only an RM connected to the club on live.axti.me can send it. Download the anonymized copy and email it to captures@axti.me instead.',
      );
    }
    const rec = await recordingOf(req);
    if (rec.inProgress) {
      // A copy of a day still going on would leave the developers without the rest of it, and
      // its receipt would show on the finished day.
      throw new HttpError(
        'conflict',
        'Today’s recording is still going. Send it once the day has ended, or download the anonymized copy now.',
      );
    }
    const bytes = await anonymized(rec);
    let receipt;
    try {
      receipt = await sender.sendRecording(
        rec.name,
        bytes,
        { club: body.club, note: body.note },
        key,
      );
    } catch (err) {
      throw new HttpError('conflict', /** @type {Error} */ (err).message);
    }
    record(req, 'send', { name: rec.name, receipt: receipt.id });
    res.json(receipt);
  });

  router.get('/server/recordings', manageServer, (_req, res) => {
    const usage = recorder.usage();
    res.json({
      keep: usage.keep,
      maxMb: Math.round(usage.maxBytes / 1024 / 1024),
      count: usage.count,
      bytes: usage.bytes,
    });
  });

  router.put('/server/recordings', manageServer, (req, res) => {
    const body = parseBody(RecordingLimitsSchema, req.body);
    const limits = { keep: body.keep, maxBytes: body.maxMb * 1024 * 1024 };
    machineSettings?.set('recordings', limits);
    recorder.setLimits(limits);
    audit.record({
      actor: authOf(req)?.user?.username ?? 'unknown',
      clubId: null,
      eventId: null,
      action: 'recording.limits',
      detail: limits,
    });
    const usage = recorder.usage();
    res.json({ keep: usage.keep, maxMb: body.maxMb, count: usage.count, bytes: usage.bytes });
  });

  return router;
}
