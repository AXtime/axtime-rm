// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { authOf, requireAuth, requirePermission } from '../auth/middleware.js';
import { auditRepo } from '../db/repos/audit.js';
import { HttpError } from './errors.js';
import { NoBodySchema } from './schemas/timing.js';
import { ChooseDriveSchema, RestoreDriveSchema } from './schemas/usbBackup.js';
import { parseBody } from './validate.js';

/**
 * The USB live backup (phase 12, P12.3). Anyone signed in may see its status, because the red
 * "USB backup stopped" bar is for every operator. Choosing, removing or turning off a drive is
 * the install owner's (`backups.manage`, like backups): the drive holds every club's data.
 *
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {ReturnType<typeof import('../services/usbBackup.js').createUsbBackupService>} deps.usb
 * @param {ReturnType<typeof import('../services/backup.js').createBackupService>} [deps.backups]
 * @returns {import('express').Router}
 */
export function usbBackupRouter({ db, usb, backups }) {
  const router = Router();
  const audit = auditRepo(db);
  const manage = requirePermission('backups.manage');

  /** @param {import('express').Request} req */
  const actorOf = (req) => authOf(req)?.user?.username ?? null;

  router.get('/usb-backup', requireAuth, (_req, res) => {
    res.json({ status: usb.status() });
  });

  router.get('/usb-backup/drives', manage, async (_req, res) => {
    res.json({ drives: await usb.drives() });
  });

  router.put('/usb-backup', manage, async (req, res) => {
    const body = parseBody(ChooseDriveSchema, req.body);
    if (body.drive === undefined && body.folder === undefined) {
      throw new HttpError('validation', 'Choose a drive or type a folder', {
        fields: { drive: 'Choose a drive or type a folder' },
      });
    }
    // A drive must be one the server lists itself, and a folder typed in full must be new,
    // empty or a USB backup already, outside the data folder (the service checks both).
    const done = await usb.choose(
      { drive: body.drive, folder: body.folder },
      { replace: body.replace },
    );
    if ('problem' in done) {
      throw new HttpError('validation', done.problem, { fields: { [done.field]: done.problem } });
    }
    audit.record({
      actor: actorOf(req),
      action: 'usb_backup.choose',
      detail: { drive: body.drive ?? null, folder: usb.status().folder, replace: body.replace },
    });
    res.json({ status: usb.status() });
  });

  router.post('/usb-backup/remove', manage, async (req, res) => {
    parseBody(NoBodySchema, req.body);
    const safe = await usb.removeSafely();
    audit.record({ actor: actorOf(req), action: 'usb_backup.remove', detail: { safe } });
    // Not safe: the status says why (and keeps the warning), so the screen can say so.
    res.json({ status: usb.status(), safe });
  });

  // Restore from a stick (P12.5), with the same typed RESTORE on the page as a backup file.
  if (backups) {
    router.post('/usb-backup/restore', manage, async (req, res) => {
      const { drive } = parseBody(RestoreDriveSchema, req.body);
      res.json(await restoreFromDrive({ usb, backups, drive, actor: actorOf(req) }));
    });
  }

  router.delete('/usb-backup', manage, async (req, res) => {
    await usb.turnOff();
    audit.record({ actor: actorOf(req), action: 'usb_backup.off' });
    res.json({ status: usb.status() });
  });

  return router;
}

/**
 * Restores the USB backup on a listed drive, then keeps that drive as this computer's live
 * backup (its copy is made again from the restored data), so the event carries on protected.
 * Shared by the Backups page and the setup wizard.
 * @param {object} input
 * @param {ReturnType<typeof import('../services/usbBackup.js').createUsbBackupService>} input.usb
 * @param {ReturnType<typeof import('../services/backup.js').createBackupService>} input.backups
 * @param {string} input.drive
 * @param {string | null} input.actor
 * @param {() => string | null} [input.stillAllowed] Asked again just before the swap.
 */
export async function restoreFromDrive({ usb, backups, drive, actor, stillAllowed }) {
  // Only a drive the server lists itself: a path from the browser is never trusted.
  const listed = (await usb.drives()).find((d) => d.path === drive);
  if (!listed) {
    throw new HttpError('validation', 'That drive is not plugged in any more', {
      fields: { drive: 'Choose one of the drives listed' },
    });
  }
  if (!listed.backup) {
    throw new HttpError('validation', 'There is no AXti.me USB backup on that drive', {
      fields: { drive: 'Choose a drive with a USB backup' },
    });
  }
  // The stick in use holds what is here already; restoring it would only go back a moment.
  // Any other backup on it is older than what this computer writes there now.
  const inUse = usb.status();
  if (
    inUse.folder === listed.backup.folder ||
    (inUse.drivePath && inUse.drivePath === listed.path)
  ) {
    throw new HttpError(
      'conflict',
      'That is the USB backup this computer is writing to now: it already holds this data',
    );
  }
  const done = await backups.restoreUsb(listed.backup.folder, {
    actor,
    source: `USB ${listed.label}`,
    stillAllowed,
  });
  if ('problem' in done) {
    const fields = done.code === 'validation' ? { drive: done.problem } : undefined;
    throw new HttpError(done.code, done.problem, { fields });
  }
  // The copy on the stick is the restored data's older self: replaced by a fresh one, in the
  // same folder.
  const carryOn = await usb.choose(
    { drive: listed.path, found: listed.backup.folder },
    { replace: true },
  );
  return {
    // The restore stands either way; the page says the live backup didn't start again.
    ...('problem' in carryOn ? { usbProblem: carryOn.problem } : {}),
    restored: {
      app: done.manifest.app,
      createdAt: done.manifest.createdAt,
      clubs: done.manifest.clubs,
    },
    before: done.before,
    status: usb.status(),
  };
}
