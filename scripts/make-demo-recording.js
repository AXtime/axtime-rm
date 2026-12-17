// SPDX-License-Identifier: AGPL-3.0-only

// Records a demo club day for the event-day recording fixtures (phase-17 P17.7). Starts a real
// RM in a throwaway data folder, adds the demo club (made-up people only), and runs today's
// event: the timer's starts and finishes arrive as JaCircuits Chrono bytes on a fake serial
// port, and the Car Queuer, Cone Counter and Time Keeper use the API with their demo logins.
// Lap times, cones and penalties come from a fixed seed, so every run makes the same day
// (only the dates and clock times differ). Prints the anonymized recording's path.
//   node scripts/make-demo-recording.js [--out <file.axtrec>] [--cars 24]
// Then: node scripts/import-recording.js <file> --name demo-day
//
// The demo timer (services/demoTimer.js) isn't used: it writes through the timing service with
// no request or timer bytes behind it, so its runs would be recorded as outside changes and a
// replay would only copy their rows instead of timing and scoring them again.

import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { hashPassword } from '../server/src/auth/password.js';
import { usersRepo } from '../server/src/db/repos/users.js';
import { startServer } from '../server/src/index.js';
import { DEMO_PASSWORD } from '../server/src/services/demo.js';
import { anonymizeRecording } from '../server/src/services/recordingExport.js';

/** Quick hashes: the throwaway logins never leave this script. */
const HASH = { N: 1024, r: 8, p: 1 };

/** A small seeded random number generator (mulberry32), so the day is the same every time. */
function seeded(/** @type {number} */ seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A JaCircuits Chrono frame: `A` (start) or `B` (finish), a 6-digit ms stamp, CR LF. */
const frame = (/** @type {'A' | 'B'} */ eye, /** @type {number} */ stampMs) =>
  Buffer.from(`${eye}${String(stampMs % 1_000_000).padStart(6, '0')}\r\n`, 'latin1');

/**
 * @param {object} options
 * @param {number} [options.cars] How many timed runs.
 * @param {number} [options.seed]
 * @returns {Promise<Uint8Array>} The anonymized recording.
 */
export async function makeDemoRecording({ cars = 24, seed = 20261217 } = {}) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'axtime-demo-recording-'));
  const port = /** @type {any} */ (new EventEmitter());
  port.close = async () => port.emit('close');
  port.write = async () => {};
  try {
    const running = await startServer({
      env: {
        AXTIME_DATA_DIR: dataDir,
        AXTIME_PORT: '0',
        AXTIME_HOST: '127.0.0.1',
        AXTIME_RATE_LIMIT: '0',
      },
      stdout: null,
      openPort: async () => port,
    });
    try {
      usersRepo(running.db).create({
        clubId: null,
        username: 'recorder',
        passwordHash: await hashPassword('recorder-only', HASH),
        role: 'owner',
        displayName: 'Recording owner',
      });
      const url = `http://127.0.0.1:${running.port}/api/v1`;
      const login = async (/** @type {string} */ username, /** @type {string} */ password) => {
        const res = await fetch(`${url}/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username, password }),
        });
        if (res.status !== 200) throw new Error(`${username} could not sign in (${res.status}).`);
        const cookie = String(res.headers.get('set-cookie')).split(';')[0];
        /** @param {string} method @param {string} route @param {unknown} [body] */
        return async (method, route, body) => {
          const r = await fetch(`${url}${route}`, {
            method,
            headers: {
              cookie,
              'x-axtime-client': 'demo-recording/1',
              ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
          });
          const json = await r.json().catch(() => ({}));
          if (r.status >= 400) {
            throw new Error(`${method} ${route}: ${r.status} ${JSON.stringify(json)}`);
          }
          return json;
        };
      };
      const owner = await login('recorder', 'recorder-only');
      await owner('POST', '/demo', {});
      const keeper = await login('demo-timekeeper', DEMO_PASSWORD);
      const queuer = await login('demo-queuer', DEMO_PASSWORD);
      const cones = await login('demo-cones', DEMO_PASSWORD);

      const { demo } = await owner('GET', '/demo');
      const eventId = demo.todayEventId;
      if (!eventId) throw new Error('The demo club has no event today.');
      // The timer first (a per-computer setting, not recorded), then the event goes live.
      await owner('PUT', '/hardware', {
        enabled: true,
        port: 'DEMO',
        interface: 'jacircuits-chrono',
        recordRaw: false,
      });
      await owner('POST', `/events/${eventId}/live`, {});

      const rng = seeded(seed);
      const tick = () => new Promise((resolve) => setImmediate(resolve));
      const entries = (await owner('GET', `/events/${eventId}/participants`)).items;
      let stamp = 100_000;
      for (let i = 0; i < cars; i++) {
        // Keep a few cars waiting: the Car Queuer adds the next one when it runs short.
        const before = (await keeper('GET', `/events/${eventId}/runs`)).items;
        const queued = new Set(
          before
            .filter((/** @type {any} */ r) => r.status === 'Q')
            .map((/** @type {any} */ r) => r.participantId),
        );
        if (queued.size < 3) {
          const free = entries.filter((/** @type {any} */ p) => !queued.has(p.id));
          const next = free[Math.floor(rng() * free.length)];
          await queuer('POST', `/events/${eventId}/queue`, { carNumber: next.carNumber });
        }
        const rawMs = 42_000 + Math.floor(rng() * 9_000);
        port.emit('data', frame('A', stamp));
        await tick();
        port.emit('data', frame('B', stamp + rawMs));
        await tick();
        stamp += rawMs + 20_000 + Math.floor(rng() * 10_000);
        const runs = (await keeper('GET', `/events/${eventId}/runs`)).items;
        const run = runs
          .filter((/** @type {any} */ r) => r.status === 'F')
          .sort((/** @type {any} */ a, /** @type {any} */ b) => b.runNumber - a.runNumber)[0];
        if (!run) continue;
        const roll = rng();
        if (roll < 0.3) {
          await cones('PUT', `/runs/${run.id}/cones`, { station: 1 + (i % 3), cones: 1 });
        } else if (roll < 0.35) {
          await keeper('PATCH', `/runs/${run.id}`, { penalty: 'dnf' });
        } else if (roll < 0.38) {
          await keeper('PATCH', `/runs/${run.id}`, { penalty: 'rerun' });
        }
      }
      // A finish typed by hand and taken back, as Time Keepers do.
      const left = (await keeper('GET', `/events/${eventId}/runs`)).items;
      if (left.some((/** @type {any} */ r) => r.status === 'Q')) {
        await keeper('POST', `/events/${eventId}/start`, {});
        await keeper('POST', `/events/${eventId}/finish`, { rawMs: 47_123 });
        await keeper('POST', `/events/${eventId}/reset-finish`, {});
      }
      await tick();
      await running.recorder.stop();
      const [file] = running.recorder.list();
      if (!file) throw new Error('Nothing was recorded.');
      return anonymizeRecording(
        new Uint8Array(readFileSync(path.join(dataDir, 'recordings', file.name))),
      );
    } finally {
      await running.stop();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({
    options: {
      out: { type: 'string', default: path.join(tmpdir(), 'demo-day.axtrec') },
      cars: { type: 'string', default: '24' },
    },
  });
  const bytes = await makeDemoRecording({ cars: Number(values.cars) });
  writeFileSync(values.out, bytes);
  console.log(`${values.out} (${bytes.length} bytes, anonymized)`);
}
