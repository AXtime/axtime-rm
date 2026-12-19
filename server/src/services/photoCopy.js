// SPDX-License-Identifier: AGPL-3.0-only

// Photo files on the backup computer (phase 12, P12.9c). They aren't in the change log (they are
// files beside the database, like on the USB stick since P13.6), so once the copy is in sync the
// backup computer asks the main computer which photo files it holds, fetches the ones it lacks
// (sealed with the pair's key, since originals and private photos must not cross the Wi-Fi in
// the clear) and removes the ones the main computer no longer has. A stored photo file is never
// changed after it is written (each copy has its own generated name), so names are enough.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { open } from '../standby/crypto.js';
import { isStoredPhotoName } from './photos.js';

/** How often the backup computer looks for new photo files while in sync. */
export const PHOTO_COPY_EVERY_MS = 30_000;
/** How often it checks whether the copy is in sync yet. */
const WAIT_FOR_SYNC_MS = 2_000;
/** One pass fetches files for at most this long, so a big catch-up doesn't hold the stream up. */
const PASS_MS = 20_000;

/**
 * Every stored photo file under the photos folder, as paths relative to it.
 * @param {string} root
 * @returns {string[]}
 */
export function listPhotoFiles(root) {
  if (!existsSync(root)) return [];
  /** @type {string[]} */
  const files = [];
  for (const folder of readdirSync(root, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    for (const file of readdirSync(path.join(root, folder.name), { withFileTypes: true })) {
      const relative = `${folder.name}/${file.name}`;
      if (file.isFile() && isStoredPhotoName(relative)) files.push(relative);
    }
  }
  return files.sort();
}

/**
 * What the backup computer should fetch and remove to match the main computer.
 * @param {readonly string[]} theirs
 * @param {readonly string[]} ours
 * @returns {{ fetch: string[], remove: string[] }}
 */
export function photoDifference(theirs, ours) {
  const have = new Set(ours);
  const want = new Set(theirs.filter(isStoredPhotoName));
  return {
    fetch: [...want].filter((f) => !have.has(f)),
    remove: ours.filter((f) => !want.has(f)),
  };
}

/**
 * The backup computer's photo copier.
 * @param {object} deps
 * @param {import('./photos.js').PhotoFiles} deps.photoFiles
 * @param {(route: string, body: object, options: { signal: AbortSignal }) => Promise<any>} deps.post
 *   Signed request to the main computer (`standby.signedPost`); `signal` ends it when the copier
 *   stops.
 * @param {() => string | null} deps.key The pair's encryption key, null when not a backup computer.
 * @param {() => boolean} deps.inSync Whether the copy is in sync (photos wait until then).
 * @param {() => number} [deps.clock]
 * @param {import('../log.js').Logger} [deps.log]
 */
export function createPhotoCopier({ photoFiles, post, key, inSync, clock = Date.now, log }) {
  let running = false;
  let stopping = false;
  /** @type {Promise<void> | null} */
  let loop = null;
  let copied = 0;
  /** Ends the wait between passes at once (stopping must not wait out 30 s: a takeover waits). */
  let wakeUp = () => {};
  /** Ends a request under way, a large photo on weak Wi-Fi included, when the copier stops. */
  let aborter = new AbortController();
  /** @param {number} ms */
  const sleep = (ms) =>
    new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      t.unref?.();
      wakeUp = () => {
        clearTimeout(t);
        resolve(undefined);
      };
    });

  /**
   * One pass: the main computer's list, then fetch and remove.
   * @returns {Promise<{ fetched: number, removed: number, left: number }>}
   */
  async function pass() {
    const sealKey = key();
    if (!sealKey) return { fetched: 0, removed: 0, left: 0 };
    const { signal } = aborter;
    const answer = await post('/replica/photos', {}, { signal });
    // Not a list (an older or odd answer): change nothing, rather than read it as "no photos".
    if (!Array.isArray(answer?.files)) return { fetched: 0, removed: 0, left: 0 };
    const theirs = answer.files.map(String);
    const { fetch, remove } = photoDifference(theirs, listPhotoFiles(photoFiles.root));
    for (const file of remove) rmSync(photoFiles.resolve(file), { force: true });
    const deadline = clock() + PASS_MS;
    let fetched = 0;
    let failed = 0;
    for (const file of fetch) {
      if (stopping || clock() > deadline) break;
      try {
        const got = await post('/replica/photo', { file }, { signal });
        // Gone on the main computer since the list: the next pass drops it.
        if (!got?.sealed) continue;
        const bytes = open(sealKey, Buffer.from(String(got.sealed), 'base64'));
        const target = photoFiles.resolve(file);
        mkdirSync(path.dirname(target), { recursive: true });
        const temp = `${target}.partial`;
        writeFileSync(temp, bytes);
        renameSync(temp, target);
        fetched += 1;
      } catch (err) {
        // One file that won't come (too big for the Wi-Fi now, gone mid-way) never holds up the
        // rest: it is tried again next pass.
        failed += 1;
        log?.debug(
          `Backup computer: photo ${file} not copied (${err instanceof Error ? err.message : err})`,
        );
      }
    }
    copied += fetched;
    return { fetched, removed: remove.length, left: fetch.length - fetched - failed };
  }

  async function run() {
    while (running) {
      // Not in sync yet: look again soon, so photos follow right after the first copy.
      let wait = WAIT_FOR_SYNC_MS;
      if (inSync()) {
        wait = PHOTO_COPY_EVERY_MS;
        try {
          const { fetched, removed, left } = await pass();
          if (fetched || removed) {
            log?.debug(`Backup computer: copied ${fetched} photo files, removed ${removed}`);
          }
          // More waiting: carry on soon, after the copy stream has had its turn.
          if (left > 0) wait = 1000;
        } catch (err) {
          log?.debug(
            `Backup computer: photo files not copied (${err instanceof Error ? err.message : err})`,
          );
        }
      }
      if (running) await sleep(wait);
    }
  }

  return {
    pass,
    start() {
      if (running) return;
      running = true;
      stopping = false;
      aborter = new AbortController();
      loop = run();
    },
    async stop() {
      running = false;
      stopping = true;
      wakeUp();
      aborter.abort();
      await loop;
      loop = null;
    },
    /** Photo files fetched since the start. */
    copied: () => copied,
  };
}
