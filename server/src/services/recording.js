// SPDX-License-Identifier: AGPL-3.0-only

// Event-day recordings (phase-17 P17.3): one `.axtrec` file per event per day holding where the
// day started (`start.db`), every input in commit order (`inputs.jsonl`) and how it ended
// (`end.json`), so the day can be replayed (P17.4) for troubleshooting and as a test.
//
// Nothing here may slow or stop timing (Chris, 2026-12-10): inputs are buffered and written once
// a second, and a disk problem stops the recording with a warning, never the request.

import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { appendFile, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { strToU8, zip, zipSync } from 'fflate';
import { changeLogOf } from '../db/changeLog.js';
import { schemaVersion } from '../db/migrate.js';
import { clubsRepo } from '../db/repos/clubs.js';
import { eventStatsRepo } from '../db/repos/eventStats.js';
import { eventsRepo } from '../db/repos/events.js';
import { recordingsRepo, snapshotEvent } from '../db/repos/recordings.js';
import { replicaLogRepo } from '../db/repos/replicaLog.js';
import { readChangeset, writeChangeset } from '../domain/recording/changeset.js';
import { canonicalJson, checkpoint, eventDigest } from '../domain/recording/digest.js';

export const RECORDINGS_DIR = 'recordings';
export const RECORDING_EXT = '.axtrec';
/** A recording being written is a folder; it becomes one `.axtrec` file when it stops. */
const PART_EXT = '.part';
export const RECORDING_FORMAT = 1;

/** Decision 2 (Chris, 2026-12-17): the newest 20 recordings or 500 MB, whichever is smaller. */
export const RECORDING_LIMITS = Object.freeze({ keep: 20, maxBytes: 500 * 1024 * 1024 });

/** A request body bigger than this is noted without its bytes (the replay reports it). */
const MAX_BODY_BYTES = 5 * 1024 * 1024;

/**
 * @typedef {{ kind: 'user', id: number, role: string, clubId: number | null }
 *   | { kind: 'worker', role: string, eventId: number | null }} Actor
 * @typedef {{
 *   eventId: number, clubId: number, date: string, name: string, dir: string, startedAt: number,
 *   buffer: Pending[], lastCheck: string | null, inputs: number, writing: Promise<void>, stopping: boolean,
 * }} Recording
 * @typedef {{ key: [number, number, number], line: Record<string, unknown> }} Pending
 * `key` orders inputs: the first change log entry an input wrote, or (for one that wrote
 * nothing) the newest entry when it finished, then a tie-break; then the order they finished.
 * @typedef {{
 *   kind: 'request' | 'timer' | 'changes', recs: Recording[], firstSeq: number | null,
 *   wrote: boolean, checks: Map<Recording, string | null>,
 *   inserted?: Record<string, number[]>,
 * }} Context
 * `changes`: a write that isn't recorded as itself (an MSR import, a cloud restore); what it
 * writes becomes `change` inputs, row by row, of the recordings it touched. `checks`: each
 * recording's checkpoint right after this input's last commit. `inserted`: ids of rows a request
 * added to `INSERTED_TABLES`, so a replay can map ids that its answer doesn't return (an import).
 */

/**
 * The results digest of an event as it stands (P17.2), as the recorder and the replay take it.
 * @param {{ db: import('../db/sqlite.js').Db, timing: { snapshots: { chrono: (eventId: number) => { onCourse: unknown[] } } }, eventId: number }} deps
 */
export function eventDigestOf({ db, timing, eventId }) {
  if (!eventsRepo(db).getById(eventId)) return null;
  return eventDigest({
    ...recordingsRepo(db).digestRows(eventId),
    stats: eventStatsRepo(db).get(eventId),
    onCourse: timing.snapshots.chrono(eventId).onCourse.length,
  });
}

/** Tables whose new rows later inputs name by id; a request records the ids it added to them. */
export const INSERTED_TABLES = new Set([
  'events',
  'seasons',
  'participants',
  'members',
  'member_cars',
  'runs',
  'event_run_groups',
  'worker_checkins',
  'multi_day_events',
]);

/** @param {number} ms */
export function localDate(ms) {
  const d = new Date(ms);
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Zips without holding up the server: fflate compresses on a worker thread made from its own
 * code (no module to load, so it runs in the single executable too). Where no worker can start,
 * it zips here instead.
 * @param {Record<string, Uint8Array>} files
 * @returns {Promise<Uint8Array>}
 */
function zipAside(files) {
  return new Promise((resolve) => {
    try {
      zip(files, { level: 6 }, (err, out) => resolve(err ? zipSync(files, { level: 6 }) : out));
    } catch {
      resolve(zipSync(files, { level: 6 }));
    }
  });
}

/**
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {string} deps.dataDir
 * @param {string} deps.version
 * @param {{ snapshots: { chrono: (eventId: number) => { onCourse: unknown[] } } }} deps.timing
 * @param {() => number} [deps.clock]
 * @param {import('../log.js').Logger} [deps.log]
 * @param {Partial<{ keep: number, maxBytes: number }>} [deps.limits] Defaults: RECORDING_LIMITS.
 */
export function createRecordingService({
  db,
  dataDir,
  version,
  timing,
  clock = Date.now,
  log,
  limits,
}) {
  const dir = path.join(dataDir, RECORDINGS_DIR);
  let keepLimits = { ...RECORDING_LIMITS, ...limits };
  const events = eventsRepo(db);
  const clubs = clubsRepo(db);
  const stats = eventStatsRepo(db);
  const repo = recordingsRepo(db);
  const replicaLog = replicaLogRepo(db);
  /** @type {AsyncLocalStorage<Context>} */
  const als = new AsyncLocalStorage();
  /** @type {Map<number, Recording>} */
  const active = new Map();
  /** Inputs on their way (started, not finished), for the flush's ordering. */
  /** @type {Set<Context>} */
  const inflight = new Set();
  /** Recordings being stopped while their inputs on the way finish. @type {Set<Recording>} */
  const draining = new Set();
  /** `eventId@date` whose recording couldn't start: not tried again that day. */
  /** @type {Set<string>} */
  const refused = new Set();
  /** @type {string | null} */
  let problem = null;
  let finished = 0;
  /** @type {any} */
  let flushTimer = null;
  /** @type {any} */
  let tickTimer = null;
  /** @type {(() => void) | null} */
  let unlisten = null;

  /** @param {Recording} rec */
  function checkOf(rec) {
    try {
      const digest = digestOf(rec.eventId);
      return digest ? checkpoint(digest) : rec.lastCheck;
    } catch {
      return rec.lastCheck;
    }
  }

  /** @param {number} eventId */
  function digestOf(eventId) {
    if (!events.getById(eventId)) return null;
    return eventDigest({
      ...repo.digestRows(eventId),
      stats: stats.get(eventId),
      onCourse: timing.snapshots.chrono(eventId).onCourse.length,
    });
  }

  /** Whether `event` records today (decisions 1 and 5: on unless switched off, event day only). */
  /** @param {import('../db/repos/events.js').Event} event */
  function wanted(event) {
    if (event.resultsSettled || switchedOff(event)) return false;
    if (event.date !== localDate(clock())) return false;
    return Boolean(clubs.getById(event.clubId));
  }

  /** Whether the event's or its club's switch says not to record. */
  /** @param {import('../db/repos/events.js').Event} event */
  function switchedOff(event) {
    return (
      event.recording === 'off' || clubs.getById(event.clubId)?.settings.recordEventDays === false
    );
  }

  /** Days whose finished parts were already removed after a switch went off. */
  const cleared = new Set();

  /**
   * Removes the finished parts of an event's day (one packed before a restart): a switch turned
   * off throws away all that was recorded of the event that day, not just the part going on.
   * @param {number} eventId
   * @param {string} date
   */
  function removeDayParts(eventId, date) {
    cleared.add(`${eventId}@${date}`);
    for (const f of list()) {
      if (f.eventId === eventId && f.date === date) rmSync(path.join(dir, f.name), { force: true });
    }
  }

  /** @param {string} base */
  function freeName(base) {
    for (let part = 1; ; part++) {
      const name = part === 1 ? base : `${base}-${part}`;
      if (
        !existsSync(path.join(dir, name + RECORDING_EXT)) &&
        !existsSync(path.join(dir, name + PART_EXT))
      ) {
        return name;
      }
    }
  }

  /**
   * The event's recording, started now if it should be recording and isn't.
   * @param {number} eventId
   * @returns {Recording | null}
   */
  function ensure(eventId) {
    const current = active.get(eventId);
    const event = events.getById(eventId);
    // Checked on every input, so a switch turned off a moment ago is already obeyed.
    if (!event || !wanted(event)) {
      if (current) checkStillWanted(current);
      else if (event && switchedOff(event)) {
        const today = localDate(clock());
        if (event.date === today && !cleared.has(`${eventId}@${today}`)) {
          removeDayParts(eventId, today);
        }
      }
      return null;
    }
    const date = localDate(clock());
    if (current && current.date === date) return current;
    // Recording again: a switch turned off later must remove the new parts too.
    cleared.delete(`${eventId}@${date}`);
    if (current) void stopRecording(current, 'midnight');
    if (refused.has(`${eventId}@${date}`)) return null;
    try {
      mkdirSync(dir, { recursive: true });
      const name = freeName(`event-${eventId}-${date}`);
      const partDir = path.join(dir, name + PART_EXT);
      mkdirSync(partDir);
      // Taken before the input that started it is applied, so the replay starts where it did.
      snapshotEvent(db, eventId, path.join(partDir, 'start.db'));
      const startedAt = clock();
      /** @type {Recording} */
      const rec = {
        eventId,
        clubId: event.clubId,
        date,
        name,
        dir: partDir,
        startedAt,
        buffer: [],
        lastCheck: '',
        inputs: 0,
        writing: Promise.resolve(),
        stopping: false,
      };
      rec.lastCheck = checkOf(rec);
      writeFileSync(path.join(partDir, 'manifest.json'), JSON.stringify(manifestOf(rec), null, 2));
      active.set(eventId, rec);
      log?.info(`Recording event ${eventId} (${name})`);
      return rec;
    } catch (err) {
      refused.add(`${eventId}@${date}`);
      problem = `Could not start recording event ${eventId}: ${/** @type {Error} */ (err).message}`;
      log?.warn(problem, { err });
      return null;
    }
  }

  /**
   * @param {Recording} rec
   * @param {{ stoppedAt?: number, stoppedBy?: string }} [end]
   */
  function manifestOf(rec, end = {}) {
    return {
      format: RECORDING_FORMAT,
      rmVersion: version,
      schemaVersion: schemaVersion(db),
      eventId: rec.eventId,
      date: rec.date,
      startedAt: rec.startedAt,
      stoppedAt: end.stoppedAt ?? null,
      stoppedBy: end.stoppedBy ?? null,
      inputs: rec.inputs,
      anonymized: false,
    };
  }

  /** @param {number} clubId */
  const activeOfClub = (clubId) => [...active.values()].filter((r) => r.clubId === clubId);

  /**
   * @param {Recording} rec
   * @param {[number, number]} order
   * @param {Record<string, unknown>} line
   */
  function push(rec, [first, second], line) {
    if (rec.stopping) return;
    rec.buffer.push({ key: [first, second, ++finished], line });
  }

  /** The newest change log entry, for inputs that wrote nothing. */
  const lastSeq = () => changeLogOf(db)?.last()?.seq ?? 0;

  /**
   * The rows of a change log entry that belong to each of `recs`, as `change` inputs: rows of
   * the recorded event or club only, so no setting, session, PIN or other club's row ever
   * reaches a recording.
   * @param {number} seq
   * @param {Recording[]} recs
   * @param {boolean} stale Something else has committed since: no checkpoint.
   */
  function addChange(seq, recs, stale) {
    const entry = replicaLog.after(seq - 1, 1)[0];
    if (!entry || entry.seq !== seq) return;
    const changes = readChangeset(entry.changeset).map((change) => {
      const names = repo.columnsOf(change.table);
      /** @type {Record<string, unknown>} */
      const row = {};
      names.forEach((name, i) => {
        const v = change.new?.[i] !== undefined ? change.new[i] : change.old?.[i];
        if (v !== undefined) row[name] = v;
      });
      // A deleted row is gone from the database, so its own values place it.
      const scope = names.length ? repo.rowScope(change.table, row) : null;
      return { change, scope };
    });
    for (const rec of recs) {
      const mine = changes
        .filter(({ scope }) =>
          scope === null
            ? false
            : scope.eventId !== null
              ? scope.eventId === rec.eventId
              : scope.clubId === rec.clubId,
        )
        .map(({ change }) => change);
      if (mine.length === 0) continue;
      const check = stale ? null : checkOf(rec);
      rec.lastCheck = check;
      push(rec, [seq, 0], {
        at: entry.at,
        kind: 'change',
        changeset: Buffer.from(writeChangeset(mine)).toString('base64'),
        counters: entry.counters,
        check,
      });
    }
  }

  /**
   * After every commit: what an input being recorded wrote counts towards it (with the
   * checkpoint right after it, before anything else commits); everything else it touched in a
   * recorded event becomes a `change` input there.
   * @param {number} seq
   */
  function onAppend(seq) {
    // A recording being stopped still takes what its inputs on the way commit.
    if (active.size === 0 && draining.size === 0) return;
    // This notice comes on a microtask: if something else has committed since (two timer chunks
    // in one tick, two background writes in a row), the event now shows that too, so this input
    // gets no checkpoint (the replay doesn't compare it) rather than a wrong one.
    const stale = lastSeq() !== seq;
    const ctx = als.getStore();
    const own = ctx && ctx.kind !== 'changes' ? ctx.recs.filter((r) => !r.stopping) : [];
    if (ctx && own.length) {
      ctx.firstSeq ??= seq;
      ctx.wrote = true;
      if (ctx.kind === 'request') noteInserted(ctx, seq);
      for (const rec of own) {
        const check = stale ? null : checkOf(rec);
        ctx.checks.set(rec, check);
        rec.lastCheck = check;
      }
    }
    const others = [...active.values(), ...draining].filter((r) => !own.includes(r));
    if (others.length === 0) return;
    try {
      addChange(seq, others, stale);
    } catch (err) {
      log?.warn('Could not record a change', { err });
    }
  }

  /**
   * Notes the ids of the rows a request added, from its change log entry.
   * @param {Context} ctx
   * @param {number} seq
   */
  function noteInserted(ctx, seq) {
    try {
      const entry = replicaLog.after(seq - 1, 1)[0];
      if (!entry || entry.seq !== seq) return;
      for (const change of readChangeset(entry.changeset)) {
        const id = change.new?.[0];
        if (change.op !== 'insert' || !INSERTED_TABLES.has(change.table)) continue;
        if (!change.pk[0] || typeof id !== 'number' || !Number.isSafeInteger(id)) continue;
        ctx.inserted ??= {};
        const ids = ctx.inserted[change.table] ?? [];
        ids.push(id);
        ctx.inserted[change.table] = ids;
      }
    } catch (err) {
      log?.warn('Could not read what a recorded request added', { err });
    }
  }

  /**
   * Ends an input: one line in each recording it belongs to.
   * @param {Context} ctx
   * @param {Record<string, unknown>} line Without `check`.
   */
  function finishInput(ctx, line) {
    inflight.delete(ctx);
    const order = /** @type {[number, number]} */ (
      ctx.firstSeq !== null ? [ctx.firstSeq, 0] : [lastSeq(), 1]
    );
    for (const rec of ctx.recs) {
      // A recording that is stopping still takes the inputs it was waiting for.
      if (rec.stopping) continue;
      push(rec, order, {
        ...line,
        check: ctx.checks.has(rec) ? ctx.checks.get(rec) : rec.lastCheck,
      });
      if (active.get(rec.eventId) === rec) checkStillWanted(rec);
    }
  }

  /** Stops a recording whose event was settled, switched off or deleted. */
  /** @param {Recording} rec */
  function checkStillWanted(rec) {
    const event = events.getById(rec.eventId);
    if (!event) void stopRecording(rec, 'deleted');
    else if (event.date !== rec.date || rec.date !== localDate(clock())) {
      void stopRecording(rec, 'midnight');
    } else if (event.resultsSettled) void stopRecording(rec, 'settled');
    else if (event.recording === 'off') void stopRecording(rec, 'switched off');
    else if (clubs.getById(event.clubId)?.settings.recordEventDays === false) {
      void stopRecording(rec, 'switched off');
    }
  }

  /**
   * Writes the inputs that are ready: all of them when `all`, else those no input still on its
   * way could come before.
   * @param {Recording} rec
   * @param {boolean} [all]
   */
  function flushRecording(rec, all = false) {
    let limit = Number.POSITIVE_INFINITY;
    if (!all) {
      for (const ctx of inflight) {
        if (ctx.firstSeq !== null && ctx.recs.includes(rec)) limit = Math.min(limit, ctx.firstSeq);
      }
    }
    const ready = rec.buffer.filter((p) => p.key[0] < limit);
    if (ready.length === 0) return rec.writing;
    rec.buffer = rec.buffer.filter((p) => p.key[0] >= limit);
    ready.sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2]);
    const text = ready
      .map((p) => JSON.stringify({ seq: ++rec.inputs, ...p.line }))
      .join('\n')
      .concat('\n');
    rec.writing = rec.writing.then(() =>
      appendFile(path.join(rec.dir, 'inputs.jsonl'), text).catch((err) => {
        // A full disk (or a pulled drive) ends the recording, never the timing.
        problem = `Recording ${rec.name} stopped: ${err.message}`;
        log?.warn(problem, { err });
        rec.stopping = true;
        active.delete(rec.eventId);
        refused.add(`${rec.eventId}@${rec.date}`);
      }),
    );
    return rec.writing;
  }

  /**
   * Stops a recording: writes what's left, `end.json` and the manifest, and packs the folder into
   * one `.axtrec` file.
   * @param {Recording} rec
   * @param {string} reason
   */
  async function stopRecording(rec, reason) {
    if (active.get(rec.eventId) !== rec) return;
    if (reason === 'switched off') {
      // Someone said not to record this event: what was recorded of it today goes too.
      discard(rec);
      removeDayParts(rec.eventId, rec.date);
      return;
    }
    active.delete(rec.eventId);
    // Inputs still on their way (a request whose response hasn't closed) belong in it: their
    // writes are in end.json. Not waited for past a few seconds. Meanwhile it still takes what
    // they commit (with checkpoints) and what anything else changes in the event.
    draining.add(rec);
    try {
      for (let i = 0; i < 50 && [...inflight].some((c) => c.recs.includes(rec)); i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      await flushRecording(rec, true);
    } finally {
      draining.delete(rec);
    }
    rec.stopping = true;
    await rec.writing;
    try {
      const digest = digestOf(rec.eventId);
      if (digest) await writeFile(path.join(rec.dir, 'end.json'), canonicalJson(digest));
      await writeFile(
        path.join(rec.dir, 'manifest.json'),
        JSON.stringify(manifestOf(rec, { stoppedAt: clock(), stoppedBy: reason }), null, 2),
      );
      await pack(rec.dir, rec.name);
      log?.info(`Recording ${rec.name} stopped (${reason}), ${rec.inputs} inputs`);
    } catch (err) {
      problem = `Could not finish recording ${rec.name}: ${/** @type {Error} */ (err).message}`;
      log?.warn(problem, { err });
    }
    prune();
  }

  /**
   * @param {string} partDir
   * @param {string} name
   */
  async function pack(partDir, name) {
    /** @type {Record<string, Uint8Array>} */
    const files = {};
    for (const file of ['manifest.json', 'start.db', 'inputs.jsonl', 'end.json']) {
      const full = path.join(partDir, file);
      if (existsSync(full)) files[file] = new Uint8Array(await readFile(full));
    }
    files['inputs.jsonl'] ??= new Uint8Array();
    // Written under another name first: list() must never see a half-written file.
    const file = path.join(dir, name + RECORDING_EXT);
    await writeFile(`${file}.tmp`, await zipAside(files));
    await rename(`${file}.tmp`, file);
    await rm(partDir, { recursive: true, force: true });
  }

  /** Packs folders left by a stop that never finished (RM was killed or lost power). */
  async function recover() {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith(PART_EXT)) continue;
      const partDir = path.join(dir, entry);
      try {
        const manifestFile = path.join(partDir, 'manifest.json');
        // Read it and handle a missing file, rather than check first (CodeQL: race).
        const manifest = await readFile(manifestFile, 'utf8').then(
          (text) => JSON.parse(text),
          (err) => {
            if (err?.code === 'ENOENT') return { format: RECORDING_FORMAT };
            throw err;
          },
        );
        await writeFile(
          manifestFile,
          JSON.stringify({ ...manifest, stoppedBy: 'interrupted' }, null, 2),
        );
        await pack(partDir, entry.slice(0, -PART_EXT.length));
      } catch (err) {
        log?.warn(`Could not pack the unfinished recording ${entry}`, { err });
      }
    }
  }

  /** Keeps the newest `keep` recordings within `maxBytes` (decision 2). */
  function prune() {
    try {
      const files = list();
      let bytes = 0;
      files.forEach((f, i) => {
        bytes += f.bytes;
        if (i >= keepLimits.keep || bytes > keepLimits.maxBytes) {
          rmSync(path.join(dir, f.name), { force: true });
        }
      });
    } catch (err) {
      log?.warn('Could not remove old recordings', { err });
    }
  }

  /**
   * The finished recordings, newest first.
   * @returns {{ name: string, eventId: number, date: string, bytes: number, modifiedAt: number }[]}
   */
  function list() {
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((name) => name.endsWith(RECORDING_EXT))
      .map((name) => {
        const info = statSync(path.join(dir, name));
        const match = /^event-(\d+)-(\d{4}-\d{2}-\d{2})/.exec(name);
        return {
          name,
          eventId: match ? Number(match[1]) : 0,
          date: match ? match[2] : '',
          bytes: info.size,
          modifiedAt: info.mtimeMs,
        };
      })
      .sort((a, b) => b.modifiedAt - a.modifiedAt || b.name.localeCompare(a.name));
  }

  /** Stops a recording and throws away what it holds. */
  /** @param {Recording} rec */
  function discard(rec) {
    active.delete(rec.eventId);
    rec.stopping = true;
    rec.buffer = [];
    void rec.writing.then(() => rm(rec.dir, { recursive: true, force: true }));
  }

  /** Midnight, settled results and switches, checked every minute. */
  function tick() {
    const today = localDate(clock());
    for (const rec of active.values()) {
      if (rec.date !== today) void stopRecording(rec, 'midnight');
      else checkStillWanted(rec);
    }
  }

  return {
    /**
     * Runs a recorded API write: starts the event's recording if it should be recording (before
     * the write, so `start.db` is the state it was applied to), and attributes what it commits
     * to it.
     * @template T
     * @param {{ eventId?: number | null, clubId?: number | null }} scope
     * @param {(ctx: Context) => T} fn
     */
    runRequest(scope, fn) {
      /** @type {Recording[]} */
      let recs = [];
      if (scope.eventId) {
        const rec = ensure(scope.eventId);
        recs = rec ? [rec] : [];
      } else if (scope.clubId) {
        recs = activeOfClub(scope.clubId);
      }
      /** @type {Context} */
      const ctx = { kind: 'request', recs, firstSeq: null, wrote: false, checks: new Map() };
      if (recs.length) inflight.add(ctx);
      return als.run(ctx, () => fn(ctx));
    },

    /**
     * Runs an API write that isn't recorded as itself (a sign-in, an MSR import). The rows it
     * writes in a recorded event or club become `change` inputs there.
     * @template T
     * @param {() => T} fn
     */
    runOther(fn) {
      return als.run(
        { kind: 'changes', recs: [], firstSeq: null, wrote: false, checks: new Map() },
        fn,
      );
    },

    /**
     * Ends a recorded request.
     * @param {Context} ctx
     * @param {{ at: number, actor: Actor | null, method: string, route: string, params: Record<string, string>, query?: Record<string, unknown>, body: unknown, status: number, created: Record<string, number> }} request
     */
    finishRequest(ctx, { at, actor, method, route, params, query, body, status, created }) {
      if (ctx.recs.length === 0) return;
      /** @type {Record<string, unknown>} */
      const line = { at, kind: 'request', actor, method, route, params, status, created };
      // Some writes read the query (`?force=1`, `?mode=`), so the replay sends it again.
      if (query && Object.keys(query).length > 0) line.query = query;
      if (ctx.inserted) line.inserted = ctx.inserted;
      if (Buffer.isBuffer(body)) {
        if (body.length > MAX_BODY_BYTES) line.bodyTooBig = body.length;
        else line.bodyBase64 = body.toString('base64');
      } else {
        const text = body === undefined ? undefined : JSON.stringify(body);
        if (text && text.length > MAX_BODY_BYTES) line.bodyTooBig = text.length;
        else line.body = body ?? null;
      }
      finishInput(ctx, line);
    },

    /**
     * The hardware manager's tap: the bytes from the timer port become a `timer` input of the
     * live event's recording, and what they lead to is attributed to it.
     * @param {{ device: string, baud: number, eventId: number | null }} info
     * @param {Uint8Array} chunk
     * @param {() => void} handle Processes the bytes.
     */
    timerBytes({ device, baud, eventId }, chunk, handle) {
      const rec = eventId ? ensure(eventId) : null;
      if (!rec) {
        handle();
        return;
      }
      const at = clock();
      /** @type {Context} */
      const ctx = { kind: 'timer', recs: [rec], firstSeq: null, wrote: false, checks: new Map() };
      inflight.add(ctx);
      try {
        als.run(ctx, handle);
      } finally {
        // After the change log's own microtask, so the commits it made are counted.
        queueMicrotask(() =>
          finishInput(ctx, {
            at,
            kind: 'timer',
            device,
            baud,
            bytes: Buffer.from(chunk).toString('base64'),
          }),
        );
      }
    },

    /**
     * A note typed on the event page, so a person reading the replay finds the moment (P17.6).
     * @param {number} eventId
     * @param {string} text
     * @returns {boolean} Whether the event is recording.
     */
    mark(eventId, text) {
      const rec = active.get(eventId);
      if (!rec) return false;
      push(rec, [lastSeq(), 1], { at: clock(), kind: 'mark', text, check: rec.lastCheck });
      return true;
    },

    /** Removes an event's recordings with the event. */
    /** @param {number} eventId */
    forgetEvent(eventId) {
      const rec = active.get(eventId);
      if (rec) discard(rec);
      for (const f of list()) {
        if (f.eventId === eventId) rmSync(path.join(dir, f.name), { force: true });
      }
    },

    /** Writes what's ready; tests call it, the timer calls it every second. */
    flush() {
      return Promise.all([...active.values()].map((rec) => flushRecording(rec)));
    },

    status() {
      return {
        recording: [...active.values()].map((r) => ({
          eventId: r.eventId,
          name: r.name,
          startedAt: r.startedAt,
          inputs: r.inputs + r.buffer.length,
        })),
        problem,
      };
    },

    list,

    /** @param {number} eventId */
    isRecording: (eventId) => active.has(eventId),

    /**
     * A finished recording's bytes, by name, or null when there is none of that name.
     * @param {string} name
     * @returns {Promise<Uint8Array | null>}
     */
    async read(name) {
      if (!list().some((f) => f.name === name)) return null;
      return new Uint8Array(await readFile(path.join(dir, name)));
    },

    /**
     * Where a finished recording is on disk, by name, or null when there is none of that name
     * (a download sends the file from there rather than holding it in memory).
     * @param {string} name
     * @returns {string | null}
     */
    fileOf(name) {
      return list().some((f) => f.name === name) ? path.join(dir, name) : null;
    },

    /**
     * A copy of today's recording of an event while it goes on, as a `.axtrec`: the inputs
     * written so far, and the event as it is now as the end (an input still on its way may
     * already show in it). The recording carries on.
     * @param {number} eventId
     * @returns {Promise<{ name: string, bytes: Uint8Array } | null>}
     */
    async current(eventId) {
      const rec = active.get(eventId);
      if (!rec) return null;
      await flushRecording(rec);
      await rec.writing;
      // It may have stopped meanwhile (midnight, a switch): then it's a finished file, or gone.
      if (active.get(eventId) !== rec || rec.stopping) return null;
      /** @type {Record<string, Uint8Array>} */
      let files;
      try {
        const inputsFile = path.join(rec.dir, 'inputs.jsonl');
        files = {
          'manifest.json': strToU8(
            JSON.stringify(
              manifestOf(rec, { stoppedAt: clock(), stoppedBy: 'in progress' }),
              null,
              2,
            ),
          ),
          'start.db': new Uint8Array(await readFile(path.join(rec.dir, 'start.db'))),
          'inputs.jsonl': existsSync(inputsFile)
            ? new Uint8Array(await readFile(inputsFile))
            : new Uint8Array(),
        };
      } catch {
        // Packed or removed while it was read.
        return null;
      }
      const digest = digestOf(rec.eventId);
      if (digest) files['end.json'] = strToU8(canonicalJson(digest));
      return { name: rec.name + RECORDING_EXT, bytes: await zipAside(files) };
    },

    /**
     * How many recordings to keep, and how much room they may take (Server settings).
     * @param {Partial<{ keep: number, maxBytes: number }>} next
     */
    setLimits(next) {
      keepLimits = { ...keepLimits, ...next };
      prune();
    },

    /** The keep limits, and what the finished recordings take now. */
    usage() {
      const files = list();
      return {
        ...keepLimits,
        count: files.length,
        bytes: files.reduce((n, f) => n + f.bytes, 0),
      };
    },

    async start() {
      await recover();
      prune();
      unlisten = changeLogOf(db)?.onAppend(onAppend) ?? null;
      flushTimer = setInterval(() => void this.flush(), 1000);
      tickTimer = setInterval(tick, 60 * 1000);
      flushTimer.unref?.();
      tickTimer.unref?.();
    },

    /**
     * Before a restore swaps the database: every recording stops (its start no longer matches),
     * and the change log it listened to goes away.
     */
    async pause() {
      unlisten?.();
      unlisten = null;
      await Promise.all([...active.values()].map((rec) => stopRecording(rec, 'restore')));
    },

    /** After a restore: listens to the (new) change log again. */
    resume() {
      unlisten?.();
      unlisten = changeLogOf(db)?.onAppend(onAppend) ?? null;
    },

    /** Stops every recording (RM is stopping); a restart the same day starts part 2. */
    async stop() {
      clearInterval(flushTimer);
      clearInterval(tickTimer);
      unlisten?.();
      unlisten = null;
      await Promise.all([...active.values()].map((rec) => stopRecording(rec, 'stopped')));
    },
  };
}
