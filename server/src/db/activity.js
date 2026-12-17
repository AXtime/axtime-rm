// SPDX-License-Identifier: AGPL-3.0-only

// The activity log's own database file (phase-17 P17.1). Kept apart from axtime.db on purpose:
// a busy log stays out of backups, the change log, the USB copy and the backup computer, and a
// full or broken log file can never touch results.

import { fileURLToPath } from 'node:url';
import { migrate } from './migrate.js';
import { openDatabase } from './sqlite.js';

export const ACTIVITY_DB_FILE_NAME = 'activity.db';
export const ACTIVITY_MIGRATIONS_DIR = fileURLToPath(
  new URL('./activity-migrations', import.meta.url),
);

/**
 * Opens (or makes) the activity database and brings it up to date.
 * @param {string} file Path of activity.db, or ':memory:' in tests.
 * @param {{ clock?: () => number }} [options]
 * @returns {import('./sqlite.js').Db}
 */
export function openActivityDatabase(file, { clock = Date.now } = {}) {
  const db = openDatabase(file, { clock });
  try {
    // A power cut may lose the last second of activity, never results: those are in axtime.db,
    // which keeps synchronous = FULL. NORMAL spares the SD card a flush per batch.
    db.exec('PRAGMA synchronous = NORMAL');
    migrate(db, { dir: ACTIVITY_MIGRATIONS_DIR });
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}
