// SPDX-License-Identifier: AGPL-3.0-only

// The copy stream between the main computer and its backup computer (phase 12, P12.7).
//
// The backup computer pulls; the main computer never needs its address to be stable:
//   snapshot  backup → main  {}          signed → sealed copy of the database (VACUUM INTO)
//   changes   backup → main  { after }   signed → sealed { schemaVersion, entries, last } or
//                                         { snapshot: true }; waits up to 2 s for a new entry
// Each `changes` request is also the backup's acknowledgement (`after` is what it has applied),
// which the main computer turns into the health shown on its screens. Everything crossing the
// Wi-Fi is sealed with the pair's key (AES-256-GCM); requests are signed with the other one.
//
// The plan had one long streamed response; a request that waits for the next entry (a "long
// poll") gives the same fraction-of-a-second lag with plain request/response and nothing to
// resume mid-stream when the Wi-Fi blips.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { replaceDatabase, snapshotDatabase } from '../db/backup.js';
import { changeLogOf } from '../db/changeLog.js';
import { migrate } from '../db/migrate.js';
import { applyEntries, CopyNeedsSnapshot, makeCopy } from '../db/replicaCopy.js';
import { replicaCopyRepo } from '../db/repos/replicaCopy.js';
import { replicaLogRepo } from '../db/repos/replicaLog.js';
import { openDatabase } from '../db/sqlite.js';
import { open, seal } from '../standby/crypto.js';
import { StandbyError } from './standby.js';

/** How long a `changes` request waits for a new entry before answering with none. */
export const WAIT_MS = 2000;
/** Entries in one answer. */
const BATCH = 200;
/** No request from the backup (or no answer from the main computer) for this long: lost contact. */
export const LOST_CONTACT_MS = 15_000;
/** The backup is behind when its oldest missing change is older than this… */
export const BEHIND_LAG_MS = 5000;
/** …for at least this long (a burst that it catches up on at once isn't "behind"). */
export const BEHIND_FOR_MS = 10_000;

/**
 * @typedef {'not-connected' | 'catching-up' | 'in-sync' | 'behind' | 'lost-contact'} PrimaryHealth
 * @typedef {'waiting' | 'catching-up' | 'in-sync' | 'lost-contact' | 'problem'} StandbyHealth
 */

/**
 * @param {Uint8Array} bytes
 */
const b64 = (bytes) => Buffer.from(bytes).toString('base64');

/**
 * The main computer's side: answers the backup's requests and keeps track of how far behind it is.
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {string} deps.dataDir
 * @param {() => number} [deps.clock]
 * @param {number} [deps.waitMs]
 */
export function createReplicaSource({ db, dataDir, clock = Date.now, waitMs = WAIT_MS }) {
  const log = replicaLogRepo(db);
  const copies = replicaCopyRepo(db);
  /** @type {number | null} When the backup last asked, since this server started. */
  let heardAt = null;
  /** What the backup said it has applied. */
  let ackSeq = 0;
  /** @type {number | null} Since when its lag has been over BEHIND_LAG_MS. */
  let lagSince = null;
  /** Whether the backup has acknowledged anything since it last started a copy over. */
  let acked = false;
  /** It was told to start over, or asked for a whole copy, and hasn't acknowledged since. */
  let startingOver = false;

  /**
   * One `changes` request: entries after `after`, waiting for one when there is none yet.
   * @param {{ after: number }} body
   * @param {{ key: string, signal?: AbortSignal }} options The pair's encryption key.
   * @returns {Promise<{ sealed: string }>}
   */
  async function changes({ after }, { key, signal }) {
    heardAt = clock();
    const first = log.firstSeq();
    const last = log.last();
    const lastSeq = last?.seq ?? 0;
    // A copy ahead of the log (this computer was restored) or behind what is kept: start over.
    // That isn't an acknowledgement: the backup has nothing it can carry on from.
    const needsSnapshot = after > lastSeq || (first > 0 && after < first - 1);
    if (needsSnapshot) {
      startingOver = true;
      // What it acknowledged before no longer holds the log: a whole copy needs none of it.
      acked = false;
      return { sealed: sealJson(key, { snapshot: true, now: clock() }) };
    }
    ackSeq = after;
    acked = true;
    startingOver = false;
    let entries = log.after(after, BATCH);
    if (entries.length === 0) {
      await nextEntry(signal);
      heardAt = clock();
      entries = log.after(after, BATCH);
    }
    return {
      sealed: sealJson(key, {
        now: clock(),
        schemaVersion: copies.schemaVersion(),
        last: log.last()?.seq ?? 0,
        entries: entries.map((e) => ({
          seq: e.seq,
          term: e.term,
          at: e.at,
          hash: b64(e.hash),
          changeset: b64(e.changeset),
          counters: e.counters,
        })),
      }),
    };
  }

  /** Resolves on the next committed entry, after `waitMs`, or when the request goes away. */
  function nextEntry(/** @type {AbortSignal | undefined} */ signal) {
    return new Promise((resolve) => {
      const changeLog = changeLogOf(db);
      /** @type {() => void} */
      let stop = () => {};
      const done = () => {
        clearTimeout(timer);
        stop();
        signal?.removeEventListener('abort', done);
        resolve(undefined);
      };
      const timer = setTimeout(done, waitMs);
      timer.unref?.();
      if (changeLog) stop = changeLog.onAppend(() => done());
      signal?.addEventListener('abort', done, { once: true });
    });
  }

  /**
   * A sealed copy of the database, for a backup that has none (or must start over).
   * @param {{ key: string }} options
   * @returns {{ sealed: string }}
   */
  function snapshot({ key }) {
    heardAt = clock();
    startingOver = true;
    acked = false;
    const dir = path.join(dataDir, 'standby');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `snapshot-${process.pid}-${clock()}.db`);
    try {
      snapshotDatabase(db, file);
      return { sealed: seal(key, readFileSync(file)).toString('base64') };
    } finally {
      rmSync(file, { force: true });
    }
  }

  /**
   * How the backup computer is doing, for the main computer's screens.
   * @returns {{ state: PrimaryHealth, seq: number, behindBy: number, heardAt: number | null }}
   */
  function health() {
    const now = clock();
    const lastSeq = log.last()?.seq ?? 0;
    const behindBy = Math.max(0, lastSeq - ackSeq);
    const base = { seq: ackSeq, behindBy, heardAt };
    if (heardAt === null) return { ...base, state: 'not-connected' };
    if (now - heardAt > LOST_CONTACT_MS) return { ...base, state: 'lost-contact' };
    if (startingOver) return { ...base, state: 'catching-up' };
    if (behindBy === 0) {
      lagSince = null;
      return { ...base, state: 'in-sync' };
    }
    const oldestMissing = log.after(ackSeq, 1)[0];
    const lag = oldestMissing ? now - oldestMissing.at : 0;
    if (lag <= BEHIND_LAG_MS) {
      lagSince = null;
      return { ...base, state: 'catching-up' };
    }
    lagSince ??= now;
    return { ...base, state: now - lagSince >= BEHIND_FOR_MS ? 'behind' : 'catching-up' };
  }

  return {
    changes,
    snapshot,
    health,
    /** The database version the backup computer must run too. */
    schemaVersion: () => copies.schemaVersion(),
    /** The lowest seq the backup still needs, for pruning the log; Infinity before it acked. */
    keepFromSeq: () => (acked ? ackSeq + 1 : Number.POSITIVE_INFINITY),
    /** Forget the backup (unpaired). */
    reset() {
      heardAt = null;
      ackSeq = 0;
      lagSince = null;
      acked = false;
      startingOver = false;
    },
  };
}

/**
 * @param {string} key
 * @param {unknown} value
 */
function sealJson(key, value) {
  return seal(key, Buffer.from(JSON.stringify(value))).toString('base64');
}

/**
 * @param {string} key
 * @param {string} sealed
 */
function openJson(key, sealed) {
  return JSON.parse(open(key, Buffer.from(sealed, 'base64')).toString('utf8'));
}

/** The two computers run different versions of AXti.me: nothing to copy until they match. */
class VersionMismatch extends Error {
  name = 'VersionMismatch';
}

/** Messages for the two directions. @param {number} main @param {number} own */
function versionMessage(main, own) {
  return main > own
    ? 'The main computer runs a newer version of AXti.me. Update this computer to the same version.'
    : 'This computer runs a newer version of AXti.me than the main computer. Update the main computer to the same version.';
}

/** Failures in a row that mean the main computer no longer knows this pair's key. */
const NOT_SIGNED_LIMIT = 3;

/**
 * The backup computer's side: takes a snapshot when it has no copy, then applies the main
 * computer's changes to its own database as they come. Runs inside the server (a backup does
 * no timing, so applying on the main thread holds nothing up).
 *
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db This server's database: the copy.
 * @param {string} deps.dataDir
 * @param {number} deps.knownSchema The newest migration this version of AXti.me knows.
 * @param {(route: string, body: object) => Promise<any>} deps.post A signed request to the main
 *   computer (`standby.signedPost`).
 * @param {() => { key: string, installId: string } | null} deps.pair The pair's encryption key
 *   and the main computer's install id; null once unpaired.
 * @param {(file: string) => Promise<void>} deps.swapIn Puts a copy file in place of this
 *   server's database (and drops what the server keeps in memory about the old one).
 * @param {(entries: import('../db/repos/replicaLog.js').ReplicaLogEntry[]) => void} [deps.onApplied]
 * @param {(mainTime: number) => void} [deps.heardMainClock] The main computer's clock, from each
 *   answer (`standby.heardMainClock`), so requests stay signed with the right time.
 * @param {() => void} [deps.onUnreachable] The main computer didn't answer at all (P12.9c looks
 *   for it at a new address).
 * @param {() => number} [deps.clock]
 * @param {import('../log.js').Logger} [deps.log]
 * @param {(ms: number) => Promise<void>} [deps.sleep]
 */
export function createReplicaFollower({
  db,
  dataDir,
  knownSchema,
  post,
  pair,
  swapIn,
  onApplied = () => {},
  heardMainClock = () => {},
  onUnreachable = () => {},
  clock = Date.now,
  log,
  sleep = (ms) =>
    new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      t.unref?.();
    }),
}) {
  const copies = replicaCopyRepo(db);
  let running = false;
  /** @type {Promise<void> | null} */
  let loop = null;
  /** @type {import('../db/repos/replicaCopy.js').CopyMeta | null} */
  let meta = null;
  /** @type {number | null} */
  let heardAt = null;
  let last = 0;
  let snapshotting = false;
  /** The main computer said the copy can't carry on: the next step takes a new snapshot. */
  let startOver = false;
  /** @type {string | null} */
  let problem = null;
  /** The main computer says it isn't paired with this one: unpairing here is allowed. */
  let unpaired = false;
  let notSigned = 0;

  async function takeSnapshot() {
    const keys = pair();
    if (!keys) return;
    snapshotting = true;
    const dir = path.join(dataDir, 'standby');
    mkdirSync(dir, { recursive: true });
    const incoming = path.join(dir, 'incoming.db');
    const copy = path.join(dir, 'copy.db');
    try {
      const answer = await post('/replica/snapshot', { schema: knownSchema });
      heardAt = clock();
      writeFileSync(incoming, open(keys.key, Buffer.from(String(answer.sealed), 'base64')));
      const source = openDatabase(incoming, { readOnly: true });
      try {
        const version = replicaCopyRepo(source).schemaVersion();
        if (version !== knownSchema)
          throw new VersionMismatch(versionMessage(version, knownSchema));
        makeCopy({ source, target: copy, sourceInstall: keys.installId, now: clock() });
      } finally {
        source.close();
      }
      await swapIn(copy);
      meta = copies.getMeta();
      log?.info(`Backup computer: copied the main computer's data (change ${meta?.seq ?? 0})`);
    } finally {
      snapshotting = false;
      rmSync(incoming, { force: true });
      rmSync(copy, { force: true });
      rmSync(`${copy}-journal`, { force: true });
    }
  }

  async function step() {
    const keys = pair();
    if (!keys) return;
    if (!meta && !startOver) {
      meta = copies.isCopy() ? copies.getMeta() : null;
      if (meta && meta.sourceInstall !== keys.installId) meta = null;
    }
    if (!meta || startOver) {
      meta = null;
      await takeSnapshot();
      startOver = false;
      return;
    }
    const answer = await post('/replica/changes', { after: meta.seq });
    heardAt = clock();
    const data = openJson(keys.key, String(answer.sealed));
    heardMainClock(Number(data.now));
    if (data.snapshot) {
      startOver = true;
      return;
    }
    // Changes from another version of the database aren't applied (a backup computer upgraded
    // first migrated its copy at start): the screens say which computer to update.
    if (data.schemaVersion !== knownSchema) {
      throw new VersionMismatch(versionMessage(Number(data.schemaVersion), knownSchema));
    }
    last = Number(data.last) || 0;
    /** @type {import('../db/repos/replicaLog.js').ReplicaLogEntry[]} */
    const entries = data.entries.map((/** @type {any} */ e) => ({
      seq: e.seq,
      term: e.term,
      at: e.at,
      hash: new Uint8Array(Buffer.from(e.hash, 'base64')),
      changeset: new Uint8Array(Buffer.from(e.changeset, 'base64')),
      counters: e.counters,
    }));
    if (entries.length === 0) return;
    const current = /** @type {import('../db/repos/replicaCopy.js').CopyMeta} */ (meta);
    meta = db.replicaWrite(() =>
      applyEntries(db, current, entries, { schemaVersion: data.schemaVersion }),
    );
    onApplied(entries);
  }

  async function run() {
    let failures = 0;
    while (running) {
      // Unpaired, but not stopped yet: nothing to ask for.
      if (!pair()) {
        await sleep(1000);
        continue;
      }
      try {
        await step();
        problem = null;
        unpaired = false;
        notSigned = 0;
        failures = 0;
      } catch (err) {
        if (!running) break;
        if (err instanceof CopyNeedsSnapshot) {
          log?.info(`Backup computer: starting the copy again (${err.message})`);
          startOver = true;
          continue;
        }
        const message = err instanceof Error ? err.message : String(err);
        failures += 1;
        log?.debug(`Backup computer: ${message}`);
        let wait = Math.min(5000, 500 * failures);
        if (
          err instanceof VersionMismatch ||
          (err instanceof StandbyError && err.reason === 'version')
        ) {
          // Someone has to update a computer; asking every few seconds would only cost the
          // main computer a copy each time.
          problem = message;
          wait = 30_000;
        } else if (err instanceof StandbyError && err.reason === 'not_paired') {
          problem = 'The main computer is no longer paired with this one.';
          unpaired = true;
          wait = 10_000;
        } else if (err instanceof StandbyError && err.reason === 'not_signed') {
          // Most likely a clock that jumped: sign with the main computer's time and try again.
          // Still refused after that, the main computer has another key (paired again).
          if (err.peerTime !== null) heardMainClock(err.peerTime);
          notSigned += 1;
          if (notSigned >= NOT_SIGNED_LIMIT) {
            problem = 'The main computer no longer knows this pair. Pair the two computers again.';
            unpaired = true;
            wait = 10_000;
          }
        } else {
          // Not reaching the main computer, or it is busy (a restore): lost contact shows that.
          problem = null;
          if (err instanceof StandbyError && err.reason === 'unreachable') onUnreachable();
        }
        await sleep(wait);
      }
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      meta = null;
      startOver = false;
      problem = null;
      unpaired = false;
      notSigned = 0;
      loop = run();
    },
    async stop() {
      running = false;
      await loop;
      loop = null;
    },
    /**
     * How this backup computer is doing, for its own screen.
     * @returns {{ state: StandbyHealth, seq: number, behindBy: number, heardAt: number | null, problem: string | null, unpaired: boolean }}
     */
    health() {
      const seq = meta?.seq ?? 0;
      const behindBy = Math.max(0, last - seq);
      const base = { seq, behindBy, heardAt, problem, unpaired };
      if (problem) return { ...base, state: 'problem' };
      if (heardAt === null) return { ...base, state: 'waiting' };
      if (clock() - heardAt > LOST_CONTACT_MS) return { ...base, state: 'lost-contact' };
      if (snapshotting || !meta || behindBy > 0) return { ...base, state: 'catching-up' };
      return { ...base, state: 'in-sync' };
    },
  };
}

/**
 * Empties a backup computer that was unpaired: its database becomes a new, empty one, as on a
 * fresh install (its copy of the club's data is kept as a `before-unpair` backup first, by the
 * caller). Call with writes refused, so nothing writes in between.
 * @param {{ db: import('../db/sqlite.js').Db, dataDir: string }} deps
 */
export async function emptyDatabase({ db, dataDir }) {
  const dir = path.join(dataDir, 'standby');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'empty.db');
  for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });
  const fresh = openDatabase(file);
  try {
    migrate(fresh);
    changeLogOf(fresh)?.stop();
  } finally {
    fresh.close();
  }
  try {
    await replaceDatabase(db, file);
  } finally {
    for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });
  }
}
