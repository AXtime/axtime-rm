// SPDX-License-Identifier: AGPL-3.0-only

// Sends the sync outbox to the live server (phase-10 P10.3): every couple of seconds while there
// is something to send, gzip'd requests per club, and waits longer after each failure (2 s up
// to a minute) so a dead hotspot costs nothing. Nothing here can slow timing down: the requests
// run outside any transaction, and a failure only leaves the changes waiting for the next try.
// See conversion/sync-protocol.md.

import { gzipSync } from 'node:zlib';

/** @typedef {ReturnType<typeof import('./sync.js').createSync>} Sync */
/** @typedef {import('./sync.js').Batch} Batch */

/**
 * How the sender is doing, for the status line.
 * - `idle`: nothing has been tried yet, or there is nothing to send.
 * - `ok`: the last request went through.
 * - `offline`: the live server could not be reached (no internet, DNS, timeout).
 * - `error`: the server answered with an error (bad key, refused data, server trouble).
 * @typedef {{
 *   state: 'idle' | 'ok' | 'offline' | 'error',
 *   message: string | null,
 *   lastOkAt: number | null,
 *   nextTryAt: number | null,
 * }} SenderStatus
 */

/** Wait between sends while things go well. */
export const SEND_EVERY_MS = 2000;
/** First wait after a failure; it doubles up to `MAX_BACKOFF_MS`. */
export const FIRST_BACKOFF_MS = 2000;
export const MAX_BACKOFF_MS = 60_000;
/** The longest wait RM takes from a server's Retry-After. */
export const MAX_SERVER_WAIT_MS = 10 * 60_000;
/** A request that takes longer than this is given up (and tried again later). */
export const REQUEST_TIMEOUT_MS = 30_000;
/** Backups are bigger, and a club's hotspot can be slow. */
export const BACKUP_TIMEOUT_MS = 15 * 60_000;
/** How long one pass may spend sending photo files, so a send of results is never far off. */
export const PHOTO_PASS_MS = 5000;
/** How long a club's live server's capabilities are trusted before asking `hello` again. */
export const CAPABILITIES_TTL_MS = 10 * 60_000;
/** After live said the club's photo space is full (507): the wait before trying again. */
export const PHOTO_FULL_WAIT_MS = 60 * 60_000;
/** After live said the club's photo backup space is full (507): the wait before trying again. */
export const PHOTO_BACKUP_FULL_WAIT_MS = 60 * 60_000;
/** Photo backups are up to 30 MB, and a club's hotspot can be slow. */
export const PHOTO_BACKUP_TIMEOUT_MS = 5 * 60_000;
/** Fingerprints per "which files are missing" question (live's limit). */
export const MISSING_BATCH = 500;

/**
 * A backup kept on the live server (P10.6). `rm2` ones came from RM 2.3's old cloud.
 * @typedef {{ id: string, label: string, format: 'axtbak' | 'rm2', createdAt: string, size: number, sha256: string }} CloudBackup
 */

/**
 * @typedef {{ name: string, slug: string, url: string }} LiveClubInfo
 * @typedef {{ status: 'waiting' | 'review', interval?: number }
 *   | { status: 'linked', key: string, club: LiveClubInfo }
 *   | { status: 'expired' | 'cancelled' }} LinkPollReply
 * @typedef {{
 *   protocol: number,
 *   rmVersion: string,
 *   install: import('../install.js').Install,
 *   club?: { name: string, shortName: string },
 *   contact?: { name: string, email: string },
 *   rm2CloudKey?: string,
 * }} LinkStartBody
 */

/** @param {unknown} body @returns {RequestInit} */
const jsonPost = (body) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/** The fewest single changes per request after the server said a request was too large. */
export const MIN_CHANGES = 50;

/** An answer from the live server that isn't a success. */
export class LiveError extends Error {
  /** @param {string} message @param {{ status?: number, offline?: boolean, retryAfterMs?: number | null }} info */
  constructor(message, { status = 0, offline = false, retryAfterMs = null }) {
    super(message);
    this.status = status;
    this.offline = offline;
    this.retryAfterMs = retryAfterMs;
  }
}

/** @param {number} status */
function messageFor(status) {
  if (status === 401) {
    return 'The live server did not accept the club key. Check it in the club settings.';
  }
  // The key is right, but the club isn't active on the live server (not verified yet, or
  // suspended): nothing to fix in RM.
  if (status === 403) {
    return 'The club is not active on live.axti.me yet. Its admin can check the club there.';
  }
  if (status === 400) return 'The live server refused the data. Updating AXti.me RM may help.';
  if (status === 404) return 'The live server has no such backup for this club.';
  if (status === 413) return 'The live server said that was too large.';
  if (status === 429) return 'The live server asked to slow down.';
  if (status === 507) {
    return 'The club’s photo space on live.axti.me is full. A club admin can make room there.';
  }
  return `The live server had a problem (HTTP ${status}).`;
}

/** @param {string | null} header @param {number} now */
function retryAfterMs(header, now) {
  if (!header) return null;
  if (/^\d+$/.test(header.trim())) return Number(header) * 1000;
  const at = Date.parse(header);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/**
 * Talks to the live server.
 * @param {object} deps
 * @param {string} deps.baseUrl e.g. `https://live.axti.me`
 * @param {typeof globalThis.fetch} [deps.fetch]
 * @param {() => number} [deps.clock]
 * @param {string} [deps.installId] Sent as `X-RM-Install` with the key, so live knows which of
 *   the club's computers is talking.
 */
export function liveClient({
  baseUrl,
  fetch: doFetch = globalThis.fetch,
  clock = Date.now,
  installId,
}) {
  const base = baseUrl.replace(/\/+$/, '');

  /**
   * @param {string} path
   * @param {string | null} key The club key (or a pairing's poll secret); null sends none.
   * @param {RequestInit} [init]
   * @param {{ timeoutMs?: number, raw?: boolean }} [options] `raw` returns the body's bytes.
   * @returns {Promise<any>}
   */
  async function call(path, key, init = {}, { timeoutMs = REQUEST_TIMEOUT_MS, raw = false } = {}) {
    /** @type {Response} */
    let res;
    try {
      res = await doFetch(`${base}${path}`, {
        ...init,
        headers: {
          ...(key === null ? {} : { authorization: `Bearer ${key}` }),
          ...(key !== null && installId ? { 'x-rm-install': installId } : {}),
          ...init.headers,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new LiveError('The live server could not be reached.', { offline: true });
    }
    if (!res.ok) {
      // The error body is the server's to word; RM shows its own message.
      // Read the short error body to the end rather than cancelling it: cancelling tears down the
      // keep-alive connection while the pool may still hand it to the next request, which then
      // fails as "could not be reached" (seen on Windows CI, PR 113).
      await res.arrayBuffer().catch(() => {});
      throw new LiveError(messageFor(res.status), {
        status: res.status,
        retryAfterMs: retryAfterMs(res.headers.get('retry-after'), clock()),
      });
    }
    try {
      return raw ? new Uint8Array(await res.arrayBuffer()) : await res.json();
    } catch {
      // A body cut off halfway (the connection dropped) ends up here too.
      throw new LiveError('The answer from the live server was cut off or unreadable.', {
        status: res.status,
        offline: raw,
      });
    }
  }

  return {
    /** @param {Batch} batch */
    ingest: (batch) =>
      call('/api/v1/ingest', batch.key, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
        body: gzipSync(JSON.stringify(batch.body)),
      }),

    /**
     * A season's standings, whole (live L14).
     * @param {string} key
     * @param {import('../domain/sync/standings.js').StandingsBody & { seq: number }} body
     * @returns {Promise<{ ok: boolean, applied: boolean, url?: string }>}
     */
    postStandings: (key, body) =>
      call('/api/v1/standings', key, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
        body: gzipSync(JSON.stringify(body)),
      }),

    /**
     * Takes a season's standings off live.
     * @param {string} key
     * @param {number} year
     * @param {{ protocol: number, epoch: string, seq: number }} body
     * @returns {Promise<{ ok: boolean, applied: boolean }>}
     */
    deleteStandings: (key, year, body) =>
      call(`/api/v1/standings/${year}`, key, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),

    /**
     * Which club a key belongs to.
     * @param {string} key
     * @returns {Promise<{ protocol: number, club: { name: string, slug: string, url: string }, install?: { name: string } | null, capabilities?: string[] }>}
     *   `install` names this computer when it is on the club's list on live; `capabilities`
     *   lists what else it takes (`photos` and `photo-backups`, phase-13 P13.7).
     */
    hello: (key) => call('/api/v1/hello', key),

    /**
     * Which of these photo files (by SHA-256) live doesn't hold for the club (phase-13 P13.7).
     * @param {string} key
     * @param {readonly string[]} sha256 At most 500.
     * @returns {Promise<{ missing: string[] }>}
     */
    photosMissing: (key, sha256) => call('/api/v1/photos/missing', key, jsonPost({ sha256 })),

    /**
     * Sends one public photo file.
     * @param {string} key
     * @param {string} sha256
     * @param {'display' | 'thumb'} size
     * @param {Uint8Array} bytes
     */
    putPhoto: (key, sha256, size, bytes) =>
      call(`/api/v1/photos/${sha256}`, key, {
        method: 'PUT',
        headers: { 'content-type': 'image/jpeg', 'x-photo-size': size },
        body: bytes,
      }),

    /**
     * Keeps one file in the club's private photo backups on live (phase-13 P13.7, live L21).
     * @param {string} key
     * @param {string} sha256
     * @param {Uint8Array} bytes
     */
    putPhotoBackup: (key, sha256, bytes) =>
      call(
        `/api/v1/photo-backups/${sha256}`,
        key,
        { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: bytes },
        { timeoutMs: PHOTO_BACKUP_TIMEOUT_MS },
      ),

    /**
     * One file back from the club's photo backups on live ("Fetch photos from live").
     * @param {string} key
     * @param {string} sha256
     * @returns {Promise<Uint8Array>}
     */
    getPhotoBackup: (key, sha256) =>
      call(
        `/api/v1/photo-backups/${sha256}`,
        key,
        {},
        {
          timeoutMs: PHOTO_BACKUP_TIMEOUT_MS,
          raw: true,
        },
      ),

    /**
     * Takes one file off the club's photo backups on live.
     * @param {string} key
     * @param {string} sha256
     */
    deletePhotoBackup: (key, sha256) =>
      call(`/api/v1/photo-backups/${sha256}`, key, { method: 'DELETE' }),

    /**
     * The club's cloud backups (P10.6).
     * @param {string} key
     * @returns {Promise<{ items: CloudBackup[] }>}
     */
    listBackups: (key) => call('/api/v1/backups', key),

    /**
     * @param {string} key
     * @param {Uint8Array} bytes An `.axtbak` file.
     * @param {string} label
     * @returns {Promise<{ item: CloudBackup }>}
     */
    uploadBackup: (key, bytes, label) =>
      call(
        '/api/v1/backups',
        key,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/octet-stream',
            // Header values must be plain ASCII.
            'x-backup-label': encodeURIComponent(label),
            'x-backup-format': 'axtbak',
          },
          body: bytes,
        },
        { timeoutMs: BACKUP_TIMEOUT_MS },
      ),

    /** @param {string} key @param {string} id @returns {Promise<Uint8Array>} */
    downloadBackup: (key, id) =>
      call(
        `/api/v1/backups/${encodeURIComponent(id)}`,
        key,
        {},
        {
          timeoutMs: BACKUP_TIMEOUT_MS,
          raw: true,
        },
      ),

    /** @param {string} key @param {string} id */
    deleteBackup: (key, id) =>
      call(`/api/v1/backups/${encodeURIComponent(id)}`, key, { method: 'DELETE' }),

    /**
     * Starts a pairing (P10.7a).
     * @param {LinkStartBody} body
     * @returns {Promise<{ code: string, pollSecret: string, url: string, interval: number, expiresIn: number }>}
     */
    linkStart: (body) => call('/api/v1/link/start', null, jsonPost(body)),

    /**
     * Asks whether a pairing was approved.
     * @param {string} pollSecret
     * @returns {Promise<LinkPollReply>}
     */
    // An empty JSON body: live refuses any write that isn't JSON (415), poll included.
    linkPoll: (pollSecret) => call('/api/v1/link/poll', pollSecret, jsonPost({})),

    /**
     * Trades a connect code for the club's key.
     * @param {{ protocol: number, rmVersion: string, code: string, install: import('../install.js').Install }} body
     * @returns {Promise<{ key: string, club: LiveClubInfo }>}
     */
    linkRedeem: (body) => call('/api/v1/link/redeem', null, jsonPost(body)),

    /**
     * Takes this computer off the club's list on live.
     * @param {string} key
     * @param {string} id This install's id.
     */
    unlinkInstall: (key, id) =>
      call('/api/v1/link/install', key, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ installId: id }),
      }),
  };
}

/**
 * @param {object} deps
 * @param {Sync} deps.sync
 * @param {ReturnType<typeof liveClient>} deps.client
 * @param {() => number} [deps.clock]
 * @param {import('../log.js').Logger} [deps.log]
 * @param {{ setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout }} [deps.timers]
 * @param {(file: string) => Promise<Uint8Array>} [deps.readPhotoFile] Reads a stored photo
 *   file (services/photos.js names); without it no photo files are sent.
 * @param {(files: string[]) => void} [deps.removePhotoFiles] Deletes stored photo files (the
 *   originals live's photo backups now hold, with "Keep originals until they are on live").
 */
export function createSyncSender({
  sync,
  client,
  clock = Date.now,
  log,
  timers = { setTimeout, clearTimeout },
  readPhotoFile,
  removePhotoFiles = () => {},
}) {
  /** @type {SenderStatus} */
  let status = { state: 'idle', message: null, lastOkAt: null, nextTryAt: null };
  let backoffMs = 0;
  /** How long the server asked us to wait (429 Retry-After), for the next schedule only. */
  let serverWaitMs = 0;
  /** Single changes per request: halved each time the server says a request is too large. */
  let maxChanges = /** @type {number | undefined} */ (undefined);
  /** Paused for a restore while it was running: start again afterwards. */
  let resumeAfterPause = false;
  let running = false;
  /** @type {Promise<boolean> | null} */
  let busy = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  /** What each club's live server said about photos, and when. */
  /** @type {Map<number, { key: string, photos: boolean | null, backups: boolean, at: number }>} */
  const capabilities = new Map();
  /** Each club's photo backups (P13.7, live L21): as `photoState`, for the private channel. */
  /** @type {Map<number, { until: number, backoffMs: number, message: string | null }>} */
  const backupState = new Map();
  /**
   * Each club's photo files: no sends before `until` (after a failure, or an hour after live
   * said the photo space is full), the wait that doubles, and why (for the event's live card).
   * @type {Map<number, { until: number, backoffMs: number, message: string | null }>}
   */
  const photoState = new Map();
  /** Photos whose files can't be read here (gone from this computer): not asked about again. */
  /** @type {Set<number>} */
  const unreadable = new Set();
  /** Photos with a file that can't be read here: their backups aren't tried again until restart. */
  /** @type {Set<number>} */
  const unreadableBackups = new Set();
  /**
   * Photo backup files live took, of photos not marked yet (`club:key:sha256`), so a photo
   * finished over several passes doesn't send its files again.
   * @type {Set<string>}
   */
  const sentBackups = new Set();

  /** @type {import('./sync.js').PhotosFor} */
  const photosFor = (clubId) => capabilities.get(clubId)?.photos ?? null;

  /**
   * Asks `hello` again for the clubs that have something to send (photo files included) and
   * whose answer is old or not known. Returns the clubs still not known because `hello` failed:
   * their whole sends wait.
   * @returns {Promise<Map<number, LiveError>>}
   */
  async function refreshCapabilities() {
    /** @type {Map<number, LiveError>} */
    const failures = new Map();
    for (const { clubId, key } of sync.keyedClubs()) {
      // An answer for another key (a new key was saved) counts as not known: the new one may be
      // another club on live, which `hello` must name before photo backups go.
      const cached = capabilities.get(clubId);
      const known = cached?.key === key ? cached : undefined;
      // Not known yet: asked again on every pass (passes already wait longer after failures).
      if (known && known.photos !== null && clock() - known.at < CAPABILITIES_TTL_MS) continue;
      if (!sync.needsSend(clubId)) continue;
      try {
        const reply = await client.hello(key);
        if (typeof reply?.club?.url === 'string') {
          const noted = sync.notePhotoBackupClub(clubId, reply.club.url);
          if (noted.changed) {
            // Those originals stay in the old club's photo backups on live; this one can't get them.
            log?.warn('The club key is for another club on live: photo backups start again', {
              clubId,
              originalsOnlyOnOldClub: noted.originalsOnlyOnOldClub,
            });
          }
        }
        const list = Array.isArray(reply?.capabilities) ? reply.capabilities : [];
        const takes = list.includes('photos');
        capabilities.set(clubId, {
          key,
          photos: takes,
          backups: list.includes('photo-backups'),
          at: clock(),
        });
        sync.setPhotoCapability(clubId, takes);
      } catch (err) {
        // Kept as it was: a known answer stays good until `hello` answers again.
        capabilities.set(clubId, {
          key,
          photos: known?.photos ?? null,
          backups: known?.backups ?? false,
          at: clock(),
        });
        if (known?.photos != null) continue;
        if (!(err instanceof LiveError)) log?.warn('Live sync failed', { err });
        failures.set(
          clubId,
          err instanceof LiveError ? err : new LiveError('Sending to the live server failed.', {}),
        );
      }
    }
    return failures;
  }

  /**
   * Sends photo files live doesn't hold yet, club by club (not the clubs in `skip`, whose send
   * failed this pass), one at a time, only while that club has no changes waiting, for at most
   * PHOTO_PASS_MS in all (phase-13 P13.7).
   * @param {Set<number>} skip
   * @param {number} started When the pass's photo files began.
   * @returns {Promise<'done' | 'out-of-time' | 'offline'>}
   */
  async function sendPhotoFiles(skip, started) {
    if (!readPhotoFile) return 'done';
    for (const { clubId, key } of sync.keyedClubs()) {
      if (skip.has(clubId) || photosFor(clubId) !== true) continue;
      const club = photoState.get(clubId) ?? { until: 0, backoffMs: 0, message: null };
      if (clock() < club.until) continue;
      try {
        const done = await sendClubPhotoFiles(clubId, key, started);
        photoState.set(clubId, { until: 0, backoffMs: 0, message: null });
        if (done === 'out-of-time') return 'out-of-time';
      } catch (err) {
        const offline = noteFailure(photoState, clubId, club, err, {
          what: 'photo files',
          fullWaitMs: PHOTO_FULL_WAIT_MS,
        });
        // Offline: the other clubs can't get through either.
        if (offline) return 'offline';
      }
    }
    return 'done';
  }

  /**
   * Notes a club's failed photo send (files or backups) and when to try again: an hour after
   * live said the space is full (507), else a wait that doubles up to 10 minutes.
   * @param {Map<number, { until: number, backoffMs: number, message: string | null }>} states
   * @param {number} clubId
   * @param {{ until: number, backoffMs: number, message: string | null }} club
   * @param {unknown} err
   * @param {{ what: string, fullWaitMs: number, fullMessage?: string }} how
   * @returns {boolean} Whether the live server couldn't be reached.
   */
  function noteFailure(states, clubId, club, err, { what, fullWaitMs, fullMessage }) {
    const e = err instanceof LiveError ? err : null;
    if (!e) log?.warn(`Sending ${what} to live failed`, { err });
    const message = e?.message ?? `Sending ${what} to the live server failed.`;
    if (e?.status === 507) {
      states.set(clubId, {
        until: clock() + fullWaitMs,
        backoffMs: 0,
        message: fullMessage ?? message,
      });
      return false;
    }
    const backoffMs = Math.min(MAX_BACKOFF_MS * 10, Math.max(FIRST_BACKOFF_MS, club.backoffMs * 2));
    const wait = Math.max(backoffMs, Math.min(e?.retryAfterMs ?? 0, MAX_SERVER_WAIT_MS));
    states.set(clubId, { until: clock() + wait, backoffMs, message });
    return e?.offline ?? false;
  }

  /**
   * Sends the club's photo files to live's private photo backups (originals, display copies and
   * thumbnails; phase-13 P13.7, live L21), and takes off the files of photos removed here. Like
   * the public files: one at a time, only while the club has no changes waiting, within the
   * pass's photo time.
   * @param {Set<number>} skip
   * @param {number} started When the pass's photo files began.
   */
  async function sendPhotoBackups(skip, started) {
    if (!readPhotoFile) return;
    for (const { clubId, key } of sync.keyedClubs()) {
      if (skip.has(clubId) || capabilities.get(clubId)?.backups !== true) continue;
      const club = backupState.get(clubId) ?? { until: 0, backoffMs: 0, message: null };
      if (clock() < club.until) continue;
      try {
        const done = await sendClubPhotoBackups(clubId, key, started);
        backupState.set(clubId, { until: 0, backoffMs: 0, message: null });
        if (done === 'out-of-time') return;
      } catch (err) {
        const offline = noteFailure(backupState, clubId, club, err, {
          what: 'photo backups',
          fullWaitMs: PHOTO_BACKUP_FULL_WAIT_MS,
          fullMessage:
            'The club’s photo backup space on live.axti.me is full, so originals stay on this computer.',
        });
        if (offline) return;
      }
    }
  }

  /**
   * @param {number} clubId
   * @param {string} key
   * @param {number} started
   * @returns {Promise<'done' | 'results-waiting' | 'out-of-time'>}
   */
  async function sendClubPhotoBackups(clubId, key, started) {
    const stop = () =>
      sync.hasPending(clubId)
        ? 'results-waiting'
        : clock() - started >= PHOTO_PASS_MS
          ? 'out-of-time'
          : null;
    // Files of photos removed here come off first: they free space for the rest.
    for (const { sha256, stillUsed } of sync.photoBackupRemovals(clubId)) {
      const why = stop();
      if (why) return why;
      if (!stillUsed) {
        try {
          await client.deletePhotoBackup(key, sha256);
        } catch (err) {
          // Already gone from live is what we wanted.
          if (!(err instanceof LiveError && err.status === 404)) throw err;
        }
        // Gone from live now: a later photo with the same file must send it again.
        sentBackups.delete(`${clubId}:${key}:${sha256}`);
      }
      sync.photoBackupRemoved(clubId, sha256);
    }
    /** @type {number | null} */
    let afterId = 0;
    while (afterId !== null) {
      const page = sync.photoBackupsToSend(clubId, { afterId });
      afterId = page.nextAfterId;
      for (const item of page.items) {
        if (unreadableBackups.has(item.id)) continue;
        let complete = true;
        /** Files of this photo live took in this pass. */
        /** @type {string[]} */
        const sentNow = [];
        for (const f of item.files) {
          // Sent already (a pass that ran out of time halfway through this photo): a slow link
          // never sends the same original twice.
          const sentKey = `${clubId}:${key}:${f.sha256}`;
          if (sentBackups.has(sentKey)) continue;
          const why = stop();
          if (why) {
            // Stopped halfway: if the photo's record went meanwhile, what went comes off again.
            if (sentNow.length) sync.photoBackupsOnLive(clubId, [{ id: item.id, sent: sentNow }]);
            return why;
          }
          /** @type {Uint8Array} */
          let bytes;
          try {
            bytes = await readPhotoFile(f.file);
          } catch {
            unreadableBackups.add(item.id);
            complete = false;
            break;
          }
          await client.putPhotoBackup(key, f.sha256, bytes);
          sentBackups.add(sentKey);
          sentNow.push(f.sha256);
        }
        if (!complete) continue;
        const sent = item.files.map((f) => f.sha256);
        for (const sha of sent) sentBackups.delete(`${clubId}:${key}:${sha}`);
        const originals = sync.photoBackupsOnLive(clubId, [{ id: item.id, sent }]);
        if (originals.length) {
          try {
            removePhotoFiles(originals);
          } catch (err) {
            log?.warn('A photo original that is on live could not be deleted here', { err });
          }
        }
      }
    }
    return 'done';
  }

  /**
   * @param {number} clubId
   * @param {string} key
   * @param {number} started When the pass's photo files began.
   * @returns {Promise<'done' | 'results-waiting' | 'out-of-time'>}
   */
  async function sendClubPhotoFiles(clubId, key, started) {
    /** @type {number | null} */
    let afterId = 0;
    while (afterId !== null) {
      if (sync.hasPending(clubId)) return 'results-waiting';
      const page = sync.photoFilesToSend(clubId, { afterId });
      afterId = page.nextAfterId;
      const items = page.items.filter((item) => !unreadable.has(item.id));
      if (items.length === 0) continue;
      const wanted = [...new Set(items.flatMap((item) => item.files.map((f) => f.sha256)))];
      /** @type {Set<string>} */
      const missing = new Set();
      for (let i = 0; i < wanted.length; i += MISSING_BATCH) {
        const reply = await client.photosMissing(key, wanted.slice(i, i + MISSING_BATCH));
        for (const sha of reply?.missing ?? []) missing.add(String(sha));
      }
      /** @type {number[]} */
      const held = [];
      try {
        for (const item of items) {
          let complete = true;
          for (const f of item.files) {
            if (!missing.has(f.sha256)) continue;
            // Results first: stop as soon as a change waits, or the pass has had its time.
            if (sync.hasPending(clubId)) return 'results-waiting';
            if (clock() - started >= PHOTO_PASS_MS) return 'out-of-time';
            /** @type {Uint8Array} */
            let bytes;
            try {
              bytes = await readPhotoFile(f.file);
            } catch {
              unreadable.add(item.id);
              complete = false;
              break;
            }
            await client.putPhoto(key, f.sha256, f.size, bytes);
            missing.delete(f.sha256);
          }
          if (complete) held.push(item.id);
        }
      } finally {
        sync.photoFilesOnLive(held);
      }
    }
    return 'done';
  }

  /**
   * Sends everything waiting, club by club, then photo files. True when every request for
   * results went through.
   * @returns {Promise<boolean>}
   */
  async function sendPass() {
    const helloFailures = await refreshCapabilities();
    /** @type {Pick<SenderStatus, 'state' | 'message'> | null} */
    let failure = null;
    /** Clubs whose send failed this pass: their other requests (and photo files) wait. */
    const refused = new Set(helloFailures.keys());
    for (const [clubId, e] of helloFailures) {
      sync.failedClub(clubId, e.message, { offline: e.offline });
      failure = { state: e.offline ? 'offline' : 'error', message: e.message };
      if (e.retryAfterMs) serverWaitMs = Math.max(serverWaitMs, e.retryAfterMs);
    }
    // Offline means every request fails the same way: stop for now.
    if ([...helloFailures.values()].some((e) => e.offline)) {
      status = { ...status, ...failure };
      return false;
    }
    const batches = sync.takeBatches({ maxChanges, photosFor });
    for (const batch of batches) {
      if (refused.has(batch.clubId)) continue;
      try {
        const reply = await client.ingest(batch);
        sync.ack(batch, reply ?? {});
        status = { ...status, lastOkAt: clock() };
      } catch (err) {
        const e = err instanceof LiveError ? err : null;
        const message = e?.message ?? 'Sending to the live server failed.';
        const offline = e?.offline ?? false;
        sync.failed(batch, message, { offline });
        failure = { state: offline ? 'offline' : 'error', message };
        if (e?.retryAfterMs) serverWaitMs = Math.max(serverWaitMs, e.retryAfterMs);
        // Too large: send fewer single changes at a time from now on. (A whole event goes in a
        // request of its own and can't be split; that one keeps failing with this message.)
        if (e?.status === 413 && !batch.full.length) {
          maxChanges = Math.max(MIN_CHANGES, Math.floor(batch.outboxIds.length / 2));
        }
        if (!e) log?.warn('Live sync failed', { err });
        // Offline means every club fails the same way: stop for now.
        if (offline) {
          status = { ...status, ...failure };
          return false;
        }
        refused.add(batch.clubId);
      }
    }
    // One club's trouble shows even when another club's changes went through.
    if (batches.length > 0 || failure) {
      status = { ...status, ...(failure ?? { state: 'ok', message: null }) };
    }
    // Public files first (they show during the event), then backups, in the same photo time.
    const photoStarted = clock();
    const files = await sendPhotoFiles(refused, photoStarted);
    if (files === 'done') await sendPhotoBackups(refused, photoStarted);
    return failure === null;
  }

  /** One pass, never two at once. */
  function sendNow() {
    busy ??= sendPass().finally(() => {
      busy = null;
    });
    return busy;
  }

  /** @param {number} ms */
  function schedule(ms) {
    if (!running) return;
    if (timer) timers.clearTimeout(timer);
    status = { ...status, nextTryAt: clock() + ms };
    timer = timers.setTimeout(tick, ms);
    timer.unref?.();
  }

  async function tick() {
    timer = null;
    let ok = false;
    try {
      ok = await sendNow();
    } catch (err) {
      // A database problem, not the network; try again later like any failure.
      log?.error('Live sync failed', { err });
    }
    backoffMs = ok ? 0 : Math.min(MAX_BACKOFF_MS, Math.max(FIRST_BACKOFF_MS, backoffMs * 2));
    // A wait the server asked for counts even beyond our own longest wait.
    const wait = ok
      ? SEND_EVERY_MS
      : Math.max(backoffMs, Math.min(serverWaitMs, MAX_SERVER_WAIT_MS));
    serverWaitMs = 0;
    schedule(wait);
  }

  /** Starts sending in the background. */
  function start() {
    if (running) return;
    running = true;
    schedule(0);
  }

  /** Stops after the request under way, if any. */
  async function stop() {
    running = false;
    if (timer) timers.clearTimeout(timer);
    timer = null;
    await busy?.catch(() => {});
  }

  return {
    start,
    stop,

    /** Stops for a restore, finishing the request under way; `resume` starts it again. */
    async pause() {
      resumeAfterPause ||= running;
      await stop();
    },

    /** After a restore (done or rolled back): runs again if it ran before `pause`. */
    resume() {
      if (!resumeAfterPause) return;
      resumeAfterPause = false;
      start();
    },

    /** Try now, without waiting out a backoff (a person pressed Resync or saved a key). */
    kick() {
      backoffMs = 0;
      schedule(0);
    },

    sendNow,

    /** @returns {SenderStatus} */
    status: () => status,

    /**
     * Why a club's photo files aren't going to live now (its photo space is full, or a send
     * failed and waits to try again), or null (phase-13 P13.7).
     * @param {number} clubId
     */
    photoMessage: (clubId) =>
      photoState.get(clubId)?.message ?? backupState.get(clubId)?.message ?? null,
  };
}
