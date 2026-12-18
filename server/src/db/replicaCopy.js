// SPDX-License-Identifier: AGPL-3.0-only

// Copies of the database kept up to date from the change log (phase 12, P12.2): a USB stick's
// live backup (P12.3) and, later, a standby's database (P12.7).
//
// A copy is made in three steps: a snapshot (VACUUM INTO, from any connection to the original,
// so it can run off the main thread), catching up on the log entries after the snapshot, and
// following new ones as they commit. Applying a changeset would fire the copy's triggers again,
// though the changeset already holds what they did on the original, so a copy keeps its
// triggers disarmed (saved in replica_triggers) and is opened with foreign keys off (a cascade
// would remove rows before the changeset's own removals of them). Promoting a copy (a restore
// from the stick, a takeover) arms them again.

import { existsSync, renameSync, rmSync } from 'node:fs';
import { snapshotDatabase } from './backup.js';
import { chainHash, changeLogOf, startChangeLog } from './changeLog.js';
import {
  schemaVersion as currentSchema,
  listMigrations,
  migrate,
  resumeChangeLog,
} from './migrate.js';
import { replicaCopyRepo } from './repos/replicaCopy.js';
import { replicaLogRepo } from './repos/replicaLog.js';
import { openDatabase } from './sqlite.js';

/** @typedef {import('./repos/replicaCopy.js').CopyMeta} CopyMeta */

/** Why a copy can't simply carry on, and must be made again from a fresh snapshot. */
export class CopyNeedsSnapshot extends Error {
  /**
   * @param {'schema' | 'gap' | 'diverged' | 'conflict' | 'missing'} reason
   * @param {string} message
   */
  constructor(reason, message) {
    super(message);
    this.name = 'CopyNeedsSnapshot';
    this.reason = reason;
  }
}

const EMPTY_HASH = new Uint8Array(32);

/**
 * @param {Uint8Array} a
 * @param {Uint8Array} b
 */
function sameBytes(a, b) {
  return Buffer.from(a).equals(Buffer.from(b));
}

/**
 * Makes a copy of `source` at `target`, replacing any copy there. Written to `target.tmp` and
 * renamed into place only once complete, so a failure (a pulled stick) never leaves a half-made
 * copy under the real name.
 *
 * @param {object} options
 * @param {import('./sqlite.js').Db} options.source Any connection to the original (read-only is
 *   fine: VACUUM INTO reads one consistent snapshot while writes carry on).
 * @param {string} options.target
 * @param {string} options.sourceInstall
 * @param {number} options.now
 * @returns {CopyMeta}
 */
export function makeCopy({ source, target, sourceInstall, now }) {
  const temp = `${target}.tmp`;
  rmSync(temp, { force: true });
  rmSync(`${temp}-journal`, { force: true });
  snapshotDatabase(source, temp);

  const copy = openDatabase(temp, { copy: true, clock: () => now });
  /** @type {CopyMeta} */
  let meta;
  try {
    const repo = replicaCopyRepo(copy);
    meta = copy.transaction(() => {
      repo.createTables();
      repo.disarmTriggers();
      // The snapshot holds the original's log; the copy needs only where it ends.
      const last = repo.lastLogEntry();
      repo.clearLog();
      /** @type {CopyMeta} */
      const made = {
        sourceInstall,
        schemaVersion: repo.schemaVersion(),
        seq: last?.seq ?? 0,
        term: last?.term ?? 0,
        hash: last?.hash ?? EMPTY_HASH,
        createdAt: now,
        updatedAt: now,
      };
      repo.insertMeta(made);
      return made;
    });
  } finally {
    copy.close();
  }
  replaceFile(temp, target);
  return meta;
}

/**
 * Puts the new copy in place of an old one. The old copy and its rollback journal are moved
 * aside together, journal first, before the new one takes the name: a journal left beside the
 * target would be played into the new copy, and one deleted early could be the only way to
 * recover the old copy if this is interrupted.
 * @param {string} temp
 * @param {string} target
 */
function replaceFile(temp, target) {
  const aside = `${target}.old`;
  rmSync(aside, { force: true });
  rmSync(`${aside}-journal`, { force: true });
  if (existsSync(`${target}-journal`)) renameSync(`${target}-journal`, `${aside}-journal`);
  if (existsSync(target)) renameSync(target, aside);
  renameSync(temp, target);
  rmSync(aside, { force: true });
  rmSync(`${aside}-journal`, { force: true });
}

/**
 * Rolls back a transaction a crash or a pulled stick left half written (a "hot" journal), so the
 * copy reads as it was before it. Only a file with a rollback journal and no WAL is opened for
 * this: the live database is in WAL mode and never has one, so it is never touched.
 * @param {string} file
 */
export function recoverHotJournal(file) {
  if (!existsSync(file) || !existsSync(`${file}-journal`) || existsSync(`${file}-wal`)) return;
  /** @type {import('./sqlite.js').Db | undefined} */
  let copy;
  try {
    copy = openDatabase(file, { copy: true });
    // The first read takes the lock that plays the journal back.
    replicaCopyRepo(copy).isCopy();
  } catch {
    // Not a database we can open; readCopyMeta says so next.
  } finally {
    copy?.close();
  }
}

/**
 * @typedef {object} OpenCopy
 * @property {() => CopyMeta} meta
 * @property {(entries: import('./repos/replicaLog.js').ReplicaLogEntry[], source: { schemaVersion: number }) => number} apply
 *   Applies log entries (oldest first) in one transaction: all or none. Entries the copy already
 *   has are skipped, so a batch that overlaps is harmless. Throws CopyNeedsSnapshot when the
 *   copy can't carry on. Returns the copy's seq afterwards.
 * @property {() => void} close
 */

/**
 * Opens an existing copy to bring it up to date.
 *
 * @param {string} file
 * @param {object} [options]
 * @param {() => number} [options.clock]
 * @returns {OpenCopy}
 */
export function openCopy(file, { clock = Date.now } = {}) {
  if (!existsSync(file)) throw new CopyNeedsSnapshot('missing', 'There is no copy yet.');
  recoverHotJournal(file);
  // Checked read-only first: opening an ordinary database the copy's way would switch it out of
  // WAL, which the live database must never be.
  if (!readCopyMeta(file)) {
    throw new CopyNeedsSnapshot('missing', 'This file is not a copy made by AXti.me.');
  }
  const copy = openDatabase(file, { copy: true, clock });
  const repo = replicaCopyRepo(copy);
  const found = repo.isCopy() ? repo.getMeta() : null;
  if (!found) {
    copy.close();
    throw new CopyNeedsSnapshot('missing', 'This file is not a copy made by AXti.me.');
  }
  let meta = found;

  return {
    meta() {
      return { ...meta };
    },

    apply(entries, source) {
      meta = applyEntries(copy, meta, entries, source);
      return meta.seq;
    },

    close() {
      copy.close();
    },
  };
}

/**
 * Applies change log entries (oldest first) to a copy in one transaction: all or none. Entries
 * the copy already has are skipped, so a batch that overlaps is harmless. Works on any
 * connection to a copy: a USB stick's (`openCopy`) or a backup computer's own database (P12.7),
 * which must have foreign keys off and its triggers disarmed, as every copy does.
 * @param {import('./sqlite.js').Db} copy
 * @param {CopyMeta} meta Where the copy is now.
 * @param {import('./repos/replicaLog.js').ReplicaLogEntry[]} entries
 * @param {{ schemaVersion: number }} source
 * @returns {CopyMeta} Where it is afterwards. Throws CopyNeedsSnapshot when it can't carry on.
 */
export function applyEntries(copy, meta, entries, { schemaVersion }) {
  const repo = replicaCopyRepo(copy);
  if (schemaVersion !== meta.schemaVersion) {
    throw new CopyNeedsSnapshot(
      'schema',
      `The original is now at schema version ${schemaVersion}, the copy at ${meta.schemaVersion}.`,
    );
  }
  // The entry the copy ends on must be the same one, or the original went another way (a
  // restore that wrote new changes up to the same number).
  const current = entries.find((entry) => entry.seq === meta.seq);
  if (current && !sameBytes(current.hash, meta.hash)) {
    throw new CopyNeedsSnapshot(
      'diverged',
      `Change ${meta.seq} isn't the one the copy has: the original went a different way (a restore?).`,
    );
  }
  const fresh = entries.filter((entry) => entry.seq > meta.seq);
  if (fresh.length === 0) return meta;
  return copy.transaction(() => {
    let { seq, hash, term } = meta;
    for (const entry of fresh) {
      if (entry.seq !== seq + 1) {
        throw new CopyNeedsSnapshot(
          'gap',
          `The copy is at change ${seq}, and the log no longer has change ${seq + 1}.`,
        );
      }
      const counters = JSON.stringify(entry.counters);
      if (!sameBytes(chainHash(hash, entry.changeset, counters), entry.hash)) {
        throw new CopyNeedsSnapshot(
          'diverged',
          `Change ${entry.seq} doesn't follow the copy's change ${seq}: the original went a different way (a restore?).`,
        );
      }
      const applied = copy.raw.applyChangeset(entry.changeset, {
        onConflict: () => {
          throw new CopyNeedsSnapshot(
            'conflict',
            `Change ${entry.seq} doesn't fit the copy: it is damaged or was changed by hand.`,
          );
        },
      });
      if (!applied) {
        throw new CopyNeedsSnapshot('conflict', `Change ${entry.seq} was not applied.`);
      }
      repo.setCounters(entry.counters);
      seq = entry.seq;
      hash = new Uint8Array(entry.hash);
      term = entry.term;
    }
    const updatedAt = copy.clock();
    repo.updatePosition({ seq, term, hash, updatedAt });
    return { ...meta, seq, hash, term, updatedAt };
  });
}

/**
 * What a copy file is, read-only, or null when it isn't one.
 * @param {string} file
 * @returns {CopyMeta | null}
 */
export function readCopyMeta(file) {
  if (!existsSync(file)) return null;
  /** @type {import('./sqlite.js').Db | undefined} */
  let copy;
  try {
    copy = openDatabase(file, { readOnly: true });
    const repo = replicaCopyRepo(copy);
    return repo.isCopy() ? repo.getMeta() : null;
  } catch {
    return null;
  } finally {
    copy?.close();
  }
}

/**
 * Turns a copy back into an ordinary AXti.me database, in place: its triggers armed again and
 * the copy's own tables gone. Used on a file already copied off the stick (P12.5) or on the
 * standby taking over (P12.8), never on the stick itself.
 * @param {string} file
 */
export function promoteCopy(file) {
  recoverHotJournal(file);
  if (!readCopyMeta(file)) throw new Error('This file is not a copy made by AXti.me.');
  const copy = openDatabase(file, { copy: true });
  try {
    const repo = replicaCopyRepo(copy);
    if (!repo.isCopy()) throw new Error('This file is not a copy made by AXti.me.');
    // Checked before COMMIT, so a copy that fails stays a copy and can be tried again.
    copy.transaction(() => {
      repo.armTriggersAndForget();
      const broken = repo.foreignKeyProblems();
      if (broken > 0) {
        throw new Error(`The copy has ${broken} rows that point at rows that don't exist.`);
      }
    });
  } finally {
    copy.close();
  }
}

/**
 * Turns this server's own database into a followed copy (a backup computer, P12.7): it stops
 * logging its own changes, applies the main computer's with foreign keys off, and refuses every
 * other write.
 * @param {import('./sqlite.js').Db} db
 */
export function followAsCopy(db) {
  changeLogOf(db)?.stop();
  db.exec('PRAGMA foreign_keys = OFF');
  db.setReadOnly('standby');
}

/**
 * Undoes `followAsCopy`: writes allowed, foreign keys on, the change log running again.
 * @param {import('./sqlite.js').Db} db
 */
export function stopFollowing(db) {
  db.exec('PRAGMA foreign_keys = ON');
  db.setReadOnly(null);
  resumeChangeLog(db);
}

/**
 * `migrate`, also for a backup computer's own database, which is a copy with its triggers taken
 * out (P12.7). Migrations drop and make triggers again, so they run with the saved triggers back
 * in; the copy takes them out again after, now at the new schema, and carries on once the main
 * computer is upgraded too (until then the copy stream refuses the other version).
 * @param {import('./sqlite.js').Db} db
 * @param {Parameters<typeof migrate>[1]} [options]
 * @returns {ReturnType<typeof migrate>}
 */
export function migrateCopyAware(db, options = {}) {
  const repo = replicaCopyRepo(db);
  const before = currentSchema(db);
  const latest = listMigrations(options.dir).at(-1)?.version ?? 0;
  const upgradingCopy = before > 0 && before < latest && repo.isCopy();
  if (upgradingCopy) db.transaction(() => repo.armTriggersForUpgrade());
  const result = migrate(db, options);
  if (upgradingCopy) {
    // Nothing of the copy's own goes in its change log.
    changeLogOf(db)?.stop();
    db.transaction(() => {
      repo.disarmTriggers();
      repo.setSchemaVersion(result.version);
    });
    resumeChangeLog(db);
  }
  return result;
}

/**
 * A backup computer takes over (P12.8): its own database, a followed copy, becomes an ordinary
 * one in place (triggers armed, the copy's tables gone, writes allowed), and its change log
 * carries on the main computer's numbering and hash chain from the copy's last change, under the
 * new term. Call with the copy stream stopped.
 * @param {import('./sqlite.js').Db} db
 * @param {{ term: number, also?: () => void }} options `also` runs in the same transaction, so if
 *   it fails the database stays a copy (the takeover's timer settings, P12.8b).
 * @returns {CopyMeta} Where the copy was.
 */
export function promoteInPlace(db, { term, also }) {
  const repo = replicaCopyRepo(db);
  const meta = repo.getMeta();
  if (!meta) throw new Error('This computer has no copy of the main computer to take over with.');
  changeLogOf(db)?.stop();
  const log = replicaLogRepo(db);
  db.replicaWrite(() =>
    db.transaction(() => {
      repo.armTriggersAndForget();
      // As in promoteCopy: checked before COMMIT, so a damaged copy stays a copy.
      const broken = repo.foreignKeyProblems();
      if (broken > 0) {
        throw new Error(`The copy has ${broken} rows that point at rows that don't exist.`);
      }
      if (meta.seq > 0) {
        log.appendAt({
          seq: meta.seq,
          term,
          at: db.clock(),
          hash: meta.hash,
          changeset: new Uint8Array(),
          counters: log.counters(),
        });
      }
      also?.();
    }),
  );
  db.exec('PRAGMA foreign_keys = ON');
  db.setReadOnly(null);
  startChangeLog(db, { term });
  return meta;
}
