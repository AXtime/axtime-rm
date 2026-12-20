// SPDX-License-Identifier: AGPL-3.0-only
import { get, post, put, upload } from './client.js';

/**
 * @typedef {object} Backup
 * @property {string} name
 * @property {'manual' | 'daily' | 'before-upgrade' | 'before-restore' | 'before-import' | 'before-unpair' | 'before-rejoin' | 'before-replace'} kind
 * @property {number} bytes
 * @property {number} createdAt Epoch ms.
 */

/**
 * @typedef {object} Restored
 * @property {{ app: string, createdAt: string, clubs: { shortName: string, name: string }[] }} restored
 * @property {string} before The backup of what was there before.
 */

/**
 * @typedef {object} DailySetting
 * @property {boolean} enabled Whether AXti.me makes a backup each day.
 * @property {boolean} locked Set by the computer's settings (AXTIME_DAILY_BACKUPS), not here.
 */

/** @returns {Promise<{ items: Backup[], dir: string, daily: DailySetting }>} */
export const listBackups = () => get('/backups');

/** @param {boolean} enabled @returns {Promise<{ daily: DailySetting }>} */
export const setDaily = (enabled) => put('/backups/daily', { enabled });

/** @returns {Promise<{ item: Backup }>} */
export const createBackup = () => post('/backups', {});

/** @param {string} name @returns {Promise<Restored>} */
export const restoreBackup = (name) => post(`/backups/${encodeURIComponent(name)}/restore`, {});

/** @param {File} file @returns {Promise<Restored>} */
export const restoreUpload = (file) => upload('/backups/restore', file);

/** @param {string} name */
export const backupUrl = (name) => `/api/v1/backups/${encodeURIComponent(name)}`;
