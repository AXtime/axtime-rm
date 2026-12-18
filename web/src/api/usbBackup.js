// SPDX-License-Identifier: AGPL-3.0-only
import { del, get, post, put } from './client.js';

/**
 * The USB live backup on the computer running AXti.me (phase 12, P12.3).
 * @typedef {object} UsbBackupStatus
 * @property {boolean} enabled
 * @property {string | null} folder The backup folder on the drive in use.
 * @property {string | null} drive The drive's name, or the folder when it was typed in full.
 * @property {string | null} drivePath Where the drive in use is mounted (null for a folder typed
 *   in full).
 * @property {boolean} sameDisk The folder is on the same disk as this computer's data.
 * @property {'off' | 'waiting' | 'copying' | 'ok' | 'problem' | 'removed-safely'} state
 * @property {number | null} copiedAt Epoch ms of the last time the drive was up to date.
 * @property {{ code: string, message: string, at: number } | null} problem
 * @property {boolean} warning Show the red bar.
 * @property {string} message
 * @property {number | null} bytes
 */

/**
 * @typedef {object} UsbDrive
 * @property {string} path
 * @property {string} label
 * @property {number | null} freeBytes
 * @property {number | null} totalBytes
 * @property {boolean} hasBackup
 * @property {UsbBackupInfo | null} backup The AXti.me USB backup on it (P12.5).
 */

/**
 * @typedef {object} UsbBackupInfo
 * @property {string} folder Where on the drive it is.
 * @property {string | null} installId The computer that wrote it.
 * @property {string | null} computer Its name.
 * @property {string[]} clubs Short names of its clubs.
 * @property {number} lastWrittenAt Epoch ms.
 */

/**
 * @typedef {import('./backups.js').Restored & { status: UsbBackupStatus, usbProblem?: string }} UsbRestored
 *   `usbProblem`: why the drive didn't carry on as the live backup after the restore.
 */

/** @returns {Promise<{ status: UsbBackupStatus }>} */
export const getUsbBackup = () => get('/usb-backup');

/** @returns {Promise<{ drives: UsbDrive[] }>} */
export const listUsbDrives = () => get('/usb-backup/drives');

/**
 * Uses a folder for the live backup: on a drive from listUsbDrives (`folder` is a name on it,
 * `AXtime Backup` when left out), or, with no drive, a folder typed in full.
 * @param {{ drive?: string, folder?: string }} where
 * @param {boolean} [replace] Overwrite a backup another computer left there.
 * @returns {Promise<{ status: UsbBackupStatus }>}
 */
export const chooseUsbFolder = (where, replace = false) =>
  put('/usb-backup', { ...where, replace });

/** @returns {Promise<{ status: UsbBackupStatus, safe: boolean }>} */
export const removeUsbSafely = () => post('/usb-backup/remove', {});

/** @returns {Promise<{ status: UsbBackupStatus }>} */
export const turnOffUsbBackup = () => del('/usb-backup');

/**
 * Restores the USB backup on a drive (P12.5); the drive then carries on as the live backup.
 * @param {string} drive A path from listUsbDrives.
 * @returns {Promise<UsbRestored>}
 */
export const restoreFromUsb = (drive) => post('/usb-backup/restore', { drive });

/**
 * USB backups on the drives plugged in, offered by the setup wizard of a fresh install.
 * @returns {Promise<{ backups: { drive: string, label: string, backup: UsbBackupInfo }[] }>}
 */
export const listSetupUsbBackups = () => get('/setup/usb-backups');

/** @param {string} drive @returns {Promise<UsbRestored>} */
export const restoreSetupUsb = (drive) => post('/setup/usb-restore', { drive });
