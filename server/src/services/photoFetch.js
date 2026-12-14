// SPDX-License-Identifier: AGPL-3.0-only

// "Fetch photos from live" (phase-13 P13.7, live L21). `.axtbak` backups hold photo records but not
// their files, so after a restore on another computer the photos say "not on this computer". Live's
// private photo backups hold every file of each photo RM sent there (`backup_at`): this fetches the
// ones missing here, one at a time, in the background, and checks each against its fingerprint.
// Originals cleared here once they were on live stay on live; the photo shows its display copy.

import { createHash } from 'node:crypto';
import { photosRepo } from '../db/repos/photos.js';
import { LiveError } from './syncSender.js';

/**
 * @typedef {object} PhotoFetchStatus
 * @property {boolean} running
 * @property {number} missing Files of photos backed up on live that aren't on this computer.
 * @property {number} fetched Files fetched by the run under way or the last one.
 * @property {number} failed Files that couldn't be fetched by that run.
 * @property {string | null} message Why the last run stopped early, or null.
 */

/**
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {import('./photos.js').PhotoFiles} deps.files
 * @param {{ clubKey: (clubId: number) => string | null }} deps.sync
 * @param {{ getPhotoBackup: (key: string, sha256: string) => Promise<Uint8Array> }} deps.client
 * @param {import('../log.js').Logger} [deps.log]
 */
export function createPhotoFetch({ db, files, sync, client, log }) {
  const photos = photosRepo(db);
  /** @type {Map<number, { running: boolean, fetched: number, failed: number, message: string | null }>} */
  const runs = new Map();
  /** @type {Map<number, Promise<void>>} */
  const pending = new Map();

  /**
   * The files of the club's backed-up photos that aren't on this computer.
   * @param {number} clubId
   * @returns {{ sha256: string, file: string }[]}
   */
  function missingFiles(clubId) {
    /** @type {{ sha256: string, file: string }[]} */
    const out = [];
    for (const photo of photos.listBackedUp(clubId)) {
      for (const [sha, file] of /** @type {[string | null, string | null][]} */ ([
        [photo.sha256, photo.displayFile],
        [photo.thumbSha256, photo.thumbFile],
        [photo.originalSha256, photo.originalFile],
      ])) {
        if (!sha || !file) continue;
        let here = false;
        try {
          here = files.has(file);
        } catch {
          continue; // Not a name RM makes (a damaged row): nothing to put back.
        }
        if (!here) out.push({ sha256: sha, file });
      }
    }
    return out;
  }

  /**
   * @param {number} clubId
   * @param {string} key
   */
  async function run(clubId, key) {
    const state = {
      running: true,
      fetched: 0,
      failed: 0,
      message: /** @type {string | null} */ (null),
    };
    runs.set(clubId, state);
    try {
      for (const { sha256, file } of missingFiles(clubId)) {
        /** @type {Uint8Array} */
        let bytes;
        try {
          bytes = await client.getPhotoBackup(key, sha256);
        } catch (err) {
          if (err instanceof LiveError && err.status === 404) {
            state.failed += 1;
            continue;
          }
          // The live server can't be reached, or refused the key: the rest would fail the same.
          state.message =
            err instanceof LiveError ? err.message : 'Fetching photos from the live server failed.';
          if (!(err instanceof LiveError)) log?.warn('Fetching photos from live failed', { err });
          return;
        }
        if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
          state.failed += 1;
          continue;
        }
        try {
          // False when it appeared meanwhile (two photos share a file): not counted.
          if (files.restore(file, bytes)) state.fetched += 1;
        } catch (err) {
          // This computer's trouble (disk full, no permission): this file fails, the rest go on.
          log?.warn('A photo fetched from live could not be saved', { err, file });
          state.failed += 1;
        }
      }
    } finally {
      state.running = false;
    }
  }

  return {
    /**
     * @param {number} clubId
     * @returns {PhotoFetchStatus}
     */
    status(clubId) {
      const last = runs.get(clubId) ?? { running: false, fetched: 0, failed: 0, message: null };
      return { ...last, missing: missingFiles(clubId).length };
    },

    /**
     * Starts fetching the club's missing photo files, unless a run is under way.
     * @param {number} clubId
     * @returns {{ ok: true } | { ok: false, problem: string }}
     */
    start(clubId) {
      if (runs.get(clubId)?.running) return { ok: true };
      const key = sync.clubKey(clubId);
      if (!key) return { ok: false, problem: 'This club isn’t linked to live.axti.me.' };
      const done = run(clubId, key).catch((err) =>
        log?.error('Fetching photos from live failed', { err }),
      );
      pending.set(clubId, done);
      return { ok: true };
    },

    /** Waits for a club's run (tests). @param {number} clubId */
    async idle(clubId) {
      await pending.get(clubId);
    },
  };
}
