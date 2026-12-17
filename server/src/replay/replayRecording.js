// SPDX-License-Identifier: AGPL-3.0-only

// Replaying an event-day recording (phase-17 P17.4, "Replay"): the day's start goes into a
// throwaway data folder, the real app runs there on a clock that the replay moves, and every
// recorded input goes in again in order. After each one the replay compares the response status
// and the results checkpoint with the recording, so it can name the first input after which the
// event differs. Nothing here touches the data folder of the RM that runs it.

import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { createApp } from '../app.js';
import { hashPassword } from '../auth/password.js';
import { limitsOf } from '../auth/rateLimit.js';
import { SESSION_COOKIE, sessionStore } from '../auth/sessions.js';
import { migrate } from '../db/migrate.js';
import { eventsRepo } from '../db/repos/events.js';
import { recordingsRepo } from '../db/repos/recordings.js';
import { usersRepo } from '../db/repos/users.js';
import { openDatabase } from '../db/sqlite.js';
import { checkpoint, diffDigests } from '../domain/recording/digest.js';
import { createHardwareManager } from '../hardware/manager.js';
import { createHub } from '../realtime/hub.js';
import { attachRealtime } from '../realtime/index.js';
import { eventDigestOf, INSERTED_TABLES, RECORDING_FORMAT } from '../services/recording.js';
import { createTimingService } from '../services/timing.js';

/**
 * @typedef {{ seq: number, at: number, kind: string, check: string } & Record<string, any>} Input
 * @typedef {{
 *   result: 'same' | 'differs' | 'cant-replay',
 *   inputs: number,
 *   replayed: number,
 *   firstDifference: {
 *     seq: number, at: number, kind: string, label: string, what: string, expected: unknown,
 *     actual: unknown, changed: { path: string, expected: unknown, actual: unknown }[],
 *   } | null,
 *   cantReplay: { seq: number, reason: string } | null,
 *   endDiff: { path: string, expected: unknown, actual: unknown }[],
 *   manifest: Record<string, unknown>,
 *   signIn: { username: string, password: string } | null,
 * }} ReplayReport
 */

/**
 * Reads a recording: a `.axtrec` file, or its bytes.
 * @param {string | Uint8Array} file
 */
export function readRecording(file) {
  const zip = unzipSync(typeof file === 'string' ? new Uint8Array(readFileSync(file)) : file);
  const text = (/** @type {string} */ name) =>
    new TextDecoder().decode(zip[name] ?? new Uint8Array());
  if (!zip['manifest.json'] || !zip['start.db']) {
    throw new Error('Not an event-day recording (no manifest.json or start.db).');
  }
  const manifest = JSON.parse(text('manifest.json'));
  if (manifest.format !== RECORDING_FORMAT) {
    throw new Error(
      `This recording is format ${manifest.format}; this RM reads format ${RECORDING_FORMAT}.`,
    );
  }
  /** @type {Input[]} */
  const inputs = text('inputs.jsonl')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
  const end = zip['end.json'] ? JSON.parse(text('end.json')) : null;
  return { manifest, inputs, end, startDb: zip['start.db'] };
}

/**
 * An input in a few words, for the report: `PUT /events/:id/runs/:runId (cone_counter)`.
 * @param {Input} input
 */
export function labelOf(input) {
  if (input.kind === 'request') {
    const who = input.actor ? ` (${input.actor.role})` : '';
    return `${input.method} ${input.route}${who}`;
  }
  if (input.kind === 'timer') return `timer bytes from ${input.device}`;
  if (input.kind === 'change') return 'a change made outside a request';
  return `note: ${input.text ?? ''}`;
}

/**
 * A port the replay writes timer bytes into, standing in for the serial port.
 * @returns {EventEmitter & { close: () => Promise<void>, write: () => void }}
 */
function replayPort() {
  const port = /** @type {any} */ (new EventEmitter());
  port.close = async () => {
    port.emit('close');
  };
  port.write = () => {};
  return port;
}

/**
 * Replays a recording.
 * @param {string | Uint8Array} file A `.axtrec` file or its bytes.
 * @param {object} [options]
 * @param {number} [options.until] Stop after this input (its `seq`).
 * @param {number} [options.untilAt] Stop before the first input later than this time (ms).
 * @param {number} [options.speed] 0 (the default) goes as fast as it can; 1 is the day's own
 *   pace, 10 ten times faster.
 * @param {boolean} [options.serve] Leave the app running at the state reached (see `close`).
 * @param {import('../log.js').Logger} [options.log]
 * @returns {Promise<ReplayReport & { url: string | null, close: () => Promise<void> }>}
 */
export async function replayRecording(
  file,
  { until, untilAt, speed = 0, serve = false, log } = {},
) {
  const { manifest, inputs, end, startDb } = readRecording(file);
  const eventId = Number(manifest.eventId);
  const dir = mkdtempSync(path.join(tmpdir(), 'axtime-replay-'));
  const dbFile = path.join(dir, 'axtime.db');
  writeFileSync(dbFile, startDb);

  let now = Number(manifest.startedAt ?? inputs[0]?.at ?? 0);
  /** @type {(() => number) | null} */
  let runOn = null;
  const clock = () => (runOn ? runOn() : now);
  const db = openDatabase(dbFile, { clock });
  migrate(db);
  const repo = recordingsRepo(db);
  const hub = createHub({ clock });
  const timing = createTimingService({ db, hub, clock });
  for (const sub of ['uploads', 'captures', 'imports']) mkdirSync(path.join(dir, sub));
  const quiet = () => {};
  const appLog =
    log ?? /** @type {any} */ ({ debug: quiet, info: quiet, warn: quiet, error: quiet });
  const app = createApp({
    log: appLog,
    db,
    clock,
    hub,
    timing,
    limits: limitsOf({ rateLimit: 0 }),
    uploadsDir: path.join(dir, 'uploads'),
    capturesDir: path.join(dir, 'captures'),
    importsDir: path.join(dir, 'imports'),
    version: 'replay',
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  // Screens get their live data over socket.io: only needed when someone looks (`serve`).
  const io = serve
    ? attachRealtime(server, {
        log: appLog,
        version: 'replay',
        clock,
        db,
        hub,
        timing,
        limits: limitsOf({ rateLimit: 0 }),
      })
    : null;
  const base = `http://127.0.0.1:${address.port}/api/v1`;

  // Routes the app has, to tell "can't replay" (the route is gone) from a different answer.
  const routes = appRoutes(app);

  // Timer bytes go in through a replay port, so they take the same path as on the day.
  /** @type {ReturnType<typeof replayPort> | null} */
  let port = null;
  /** @type {ReturnType<typeof createHardwareManager> | null} */
  let hardware = null;
  /** @type {string | null} */
  let hardwareKey = null;
  const events = eventsRepo(db);
  /** @param {string} device @param {number} baud */
  async function timerPort(device, baud) {
    const key = `${device}@${baud}`;
    if (hardware && hardwareKey === key) return port;
    await hardware?.stop();
    const fresh = replayPort();
    hardware = createHardwareManager({
      timing,
      getLiveEvent: () => events.getLive(),
      settings: { get: () => ({ enabled: true, port: 'replay', interface: device, baud }) },
      openPort: async () => fresh,
      clock,
    });
    await hardware.start();
    port = fresh;
    hardwareKey = key;
    return port;
  }

  // One session per recorded actor, made straight in the throwaway database.
  const sessions = sessionStore(db);
  /** @type {Map<string, string>} */
  const cookies = new Map();
  /** @param {any} actor */
  function cookieFor(actor) {
    if (!actor) return null;
    const key = JSON.stringify(actor);
    let cookie = cookies.get(key);
    if (!cookie) {
      let token;
      if (actor.kind === 'user') {
        repo.addReplayUser({ id: actor.id, role: actor.role, clubId: actor.clubId ?? null });
        ({ token } = sessions.create({
          userId: actor.id,
          role: actor.role,
          clubId: actor.clubId ?? null,
        }));
      } else {
        const workerEvent = actor.eventId ?? eventId;
        const pinId = repo.addReplayPin({ eventId: workerEvent, role: actor.role });
        const club = events.getById(workerEvent)?.clubId ?? null;
        ({ token } = sessions.create({
          userId: null,
          role: actor.role,
          clubId: club,
          eventId: workerEvent,
          workerPinId: pinId,
          expiresAt: now + 7 * 24 * 60 * 60 * 1000,
        }));
      }
      cookie = `${SESSION_COOKIE}=${token}`;
      cookies.set(key, cookie);
    }
    return cookie;
  }

  // Recorded ids → the ids the replay got, per kind (`participant`, `run`…), for when they differ.
  /** @type {Map<string, Map<number, number>>} */
  const idMap = new Map();
  /** @param {string} kind @param {unknown} value */
  const mapId = (kind, value) => {
    const n = Number(value);
    return idMap.get(kind)?.get(n) ?? value;
  };

  /** @type {ReplayReport['firstDifference']} */
  let firstDifference = null;
  /** @type {ReplayReport['cantReplay']} */
  let cantReplay = null;
  let replayed = 0;
  /** @param {Input} input @param {string} what @param {unknown} expected @param {unknown} actual */
  const differs = (input, what, expected, actual) => {
    firstDifference ??= {
      seq: input.seq,
      at: input.at,
      kind: input.kind,
      label: labelOf(input),
      what,
      expected,
      actual,
      changed: [],
    };
  };

  let previousAt = now;
  try {
    for (const input of inputs) {
      if (until !== undefined && input.seq > until) break;
      if (untilAt !== undefined && input.at > untilAt) break;
      // What this input did to the replayed event, shown if it is the first to differ.
      const before = firstDifference ? null : eventDigestOf({ db, timing, eventId });
      if (speed > 0 && input.at > previousAt) {
        await new Promise((resolve) => setTimeout(resolve, (input.at - previousAt) / speed));
      }
      previousAt = input.at;
      now = input.at;

      if (input.kind === 'request') {
        const methodRoute = `${input.method} ${input.route}`;
        if (!routes.has(methodRoute)) {
          cantReplay = { seq: input.seq, reason: `${methodRoute} no longer exists` };
          break;
        }
        if (input.bodyRemoved) {
          cantReplay = {
            seq: input.seq,
            reason: `the body of ${methodRoute} (a file) was left out when the recording was anonymized`,
          };
          break;
        }
        if (input.bodyTooBig) {
          cantReplay = {
            seq: input.seq,
            reason: `the body of ${methodRoute} was too big to record`,
          };
          break;
        }
        const routeKind = kindOfRoute(input.route);
        let url = input.route;
        for (const [name, value] of Object.entries(input.params ?? {})) {
          const kind = name === 'id' ? routeKind : name.endsWith('Id') ? kindOf(name) : null;
          url = url.replace(`:${name}`, String(kind ? mapId(kind, value) : value));
        }
        if (input.query && typeof input.query === 'object') {
          url += `?${new URLSearchParams(/** @type {Record<string, string>} */ (input.query))}`;
        }
        /** @type {Record<string, string>} */
        const headers = {};
        const cookie = cookieFor(input.actor);
        if (cookie) headers.cookie = cookie;
        /** @type {Uint8Array | string | undefined} */
        let body;
        if (input.bodyBase64 !== undefined) {
          headers['content-type'] = 'application/octet-stream';
          headers['x-axtime-upload'] = '1';
          body = Buffer.from(input.bodyBase64, 'base64');
        } else if (input.body !== undefined && input.body !== null) {
          headers['content-type'] = 'application/json';
          body = JSON.stringify(mapBodyIds(input.body, idMap));
        }
        // Rows the request added that its answer doesn't name (an import): see what this run adds.
        const recordedInserts =
          input.inserted && typeof input.inserted === 'object' ? input.inserted : null;
        const marks = recordedInserts
          ? repo.idMarks(Object.keys(recordedInserts).filter((t) => INSERTED_TABLES.has(t)))
          : null;
        const res = await fetch(base + url, { method: input.method, headers, body });
        const text = await res.text();
        if (res.status !== input.status) differs(input, 'status', input.status, res.status);
        let answer = null;
        try {
          answer = text ? JSON.parse(text) : null;
        } catch {
          answer = null;
        }
        // Only a create makes new ids; other answers name rows that are already mapped.
        const got = input.method === 'POST' ? createdOf(answer) : {};
        for (const [key, recordedId] of Object.entries(input.created ?? {})) {
          if (got[key] !== undefined && got[key] !== recordedId) {
            const kind = key === 'id' ? routeKind : kindOf(key);
            if (!idMap.has(kind)) idMap.set(kind, new Map());
            idMap.get(kind)?.set(Number(recordedId), got[key]);
          }
        }
        if (recordedInserts && marks) {
          // Paired in the order they were added, table by table.
          for (const [table, mine] of Object.entries(repo.idsAfter(marks))) {
            const recorded = /** @type {unknown[]} */ (recordedInserts[table] ?? []);
            const kind = kindOf(table);
            recorded.forEach((recordedId, i) => {
              if (mine[i] === undefined || mine[i] === Number(recordedId)) return;
              if (!idMap.has(kind)) idMap.set(kind, new Map());
              idMap.get(kind)?.set(Number(recordedId), mine[i]);
            });
          }
        }
      } else if (input.kind === 'timer') {
        const p = await timerPort(String(input.device), Number(input.baud));
        p?.emit('data', new Uint8Array(Buffer.from(String(input.bytes), 'base64')));
      } else if (input.kind === 'change') {
        repo.applyChange(new Uint8Array(Buffer.from(String(input.changeset), 'base64')));
        // The timing service keeps events in memory; a change made under it means reading again.
        // Cars on course aren't lost: chrono rebuilds them from the stored timer events.
        timing.forgetAll();
      }
      // `mark` inputs are notes for people: nothing to do.

      replayed++;
      const digest = eventDigestOf({ db, timing, eventId });
      const check = digest ? checkpoint(digest) : '';
      if (input.check && check !== input.check) differs(input, 'results', input.check, check);
      if (before && digest && firstDifference?.seq === input.seq) {
        firstDifference.changed = diffDigests(before, digest);
      }
    }
  } catch (err) {
    log?.warn('Replay stopped', { err });
    cantReplay ??= {
      seq: inputs[replayed]?.seq ?? replayed + 1,
      reason: /** @type {Error} */ (err).message,
    };
  }

  const finalDigest = eventDigestOf({ db, timing, eventId });
  const reachedEnd = until === undefined && untilAt === undefined && !cantReplay;
  const endDiff = reachedEnd && end && finalDigest ? diffDigests(end, finalDigest) : [];
  /** @type {ReplayReport['result']} */
  const result = cantReplay
    ? 'cant-replay'
    : firstDifference || endDiff.length > 0
      ? 'differs'
      : 'same';

  const close = async () => {
    await hardware?.stop();
    if (io) await io.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(() => resolve(undefined)));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  };
  /** @type {ReplayReport['signIn']} */
  let signIn = null;
  if (serve) {
    // The clock runs on from where the replay stopped, and a throwaway owner signs in (start.db
    // holds no accounts, and without one every page goes to the setup wizard).
    const stoppedAt = now;
    const startedAt = Date.now();
    runOn = () => stoppedAt + (Date.now() - startedAt);
    signIn = { username: 'replay', password: randomBytes(9).toString('base64url') };
    usersRepo(db).create({
      clubId: null,
      username: signIn.username,
      passwordHash: await hashPassword(signIn.password),
      role: 'owner',
      displayName: 'Replay',
      email: null,
    });
  } else {
    await close();
  }
  return {
    result,
    inputs: inputs.length,
    replayed,
    firstDifference,
    cantReplay,
    endDiff,
    manifest,
    url: serve ? `http://127.0.0.1:${address.port}` : null,
    signIn,
    close: serve ? close : async () => {},
  };
}

/**
 * `METHOD /pattern` for every route the app has.
 * @param {any} app
 */
function appRoutes(app) {
  /** @type {Set<string>} */
  const out = new Set();
  /** @param {any[]} stack */
  const walk = (stack) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const m of Object.keys(layer.route.methods))
          out.add(`${m.toUpperCase()} ${layer.route.path}`);
      } else if (layer.handle?.stack) walk(layer.handle.stack);
    }
  };
  walk(app.router.stack);
  return out;
}

/**
 * The ids an answer returned, as the recorder reads them (api/recordInputs.js createdIds).
 * @param {unknown} body
 * @returns {Record<string, number>}
 */
function createdOf(body) {
  /** @type {Record<string, number>} */
  const out = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) return out;
  for (const [key, value] of Object.entries(body)) {
    if (key === 'id' && Number.isSafeInteger(value)) out.id = /** @type {number} */ (value);
    else if (value && typeof value === 'object' && Number.isSafeInteger(value.id))
      out[key] = value.id;
  }
  return out;
}

/** Names that don't spell their kind the way the created answer does. */
const KIND_ALIASES = /** @type {Record<string, string>} */ ({
  workercheckin: 'checkin',
  eventrungroup: 'rungroup',
  multidayevent: 'multiday',
});

/**
 * One spelling for a kind of row, from a route part, a parameter, a body key or a created key:
 * `worker-checkins`, `checkinId` and `checkin` are all `checkin`; `runIds` is `run`.
 * @param {string} name
 */
export function kindOf(name) {
  const key = name.replace(/Ids?$/, '').replace(/[-_]/g, '').toLowerCase().replace(/s$/, '');
  return KIND_ALIASES[key] ?? key;
}

/** The kind a route's `:id` names: `/participants/:id/…` → `participant`. */
/** @param {string} route */
const kindOfRoute = (route) => kindOf(route.split('/')[1] ?? '');

/**
 * A request body with its ids moved to the replay's, where they differ: `<kind>Id` numbers and
 * `<kind>Ids` lists, at any depth.
 * @param {unknown} body
 * @param {Map<string, Map<number, number>>} idMap
 * @returns {unknown}
 */
export function mapBodyIds(body, idMap) {
  if (idMap.size === 0 || !body || typeof body !== 'object') return body;
  if (Array.isArray(body)) return body.map((item) => mapBodyIds(item, idMap));
  /** @param {string} kind @param {unknown} value */
  const mapOne = (kind, value) =>
    Number.isSafeInteger(value) ? (idMap.get(kind)?.get(Number(value)) ?? value) : value;
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [key, value] of Object.entries(body)) {
    if (/[a-z]Id$/.test(key)) out[key] = mapOne(kindOf(key), value);
    else if (/[a-z]Ids$/.test(key) && Array.isArray(value)) {
      out[key] = value.map((v) => mapOne(kindOf(key), v));
    } else out[key] = mapBodyIds(value, idMap);
  }
  return out;
}

/** @param {number} ms */
const timeOfDay = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour12: false });

/**
 * The report in a few lines, for a person.
 * @param {ReplayReport} report
 */
export function formatReport(report) {
  const lines = [];
  if (report.result === 'same') {
    lines.push(`Same: all ${report.replayed} inputs replayed and the results match.`);
  } else if (report.result === 'cant-replay') {
    lines.push(
      `Can't replay: input ${report.cantReplay?.seq} of ${report.inputs}: ${report.cantReplay?.reason}.`,
    );
  } else {
    lines.push(
      `Differs, first at input ${report.firstDifference?.seq ?? '(end)'} of ${report.inputs}.`,
    );
  }
  if (report.firstDifference) {
    const d = report.firstDifference;
    lines.push(`  Input ${d.seq} at ${timeOfDay(d.at)}: ${d.label}`);
    lines.push(
      `  ${d.what}: recorded ${JSON.stringify(d.expected)}, replayed ${JSON.stringify(d.actual)}`,
    );
    if (d.changed.length > 0) lines.push('  In the replay, that input changed:');
    for (const c of d.changed.slice(0, 20)) {
      lines.push(`    ${c.path}: ${JSON.stringify(c.expected)} → ${JSON.stringify(c.actual)}`);
    }
    if (d.changed.length > 20) lines.push(`    …and ${d.changed.length - 20} more`);
  }
  if (report.endDiff.length > 0) lines.push('  At the end of the day:');
  for (const d of report.endDiff.slice(0, 20)) {
    lines.push(
      `  ${d.path}: recorded ${JSON.stringify(d.expected)}, replayed ${JSON.stringify(d.actual)}`,
    );
  }
  if (report.endDiff.length > 20) lines.push(`  …and ${report.endDiff.length - 20} more`);
  return lines.join('\n');
}
