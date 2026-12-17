// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openActivityDatabase } from '../../src/db/activity.js';
import { createActivityLog } from '../../src/services/activity.js';

const MINUTE = 60_000;

test('lines wait in memory and are saved together', () => {
  const db = openActivityDatabase(':memory:');
  let now = 5 * MINUTE;
  const log = createActivityLog({ db, clock: () => now });
  log.record({ action: 'POST /x', actor: 'chris', status: 200 });
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM activity').get()?.n), 0);
  const rows = log.list();
  assert.equal(rows.length, 1, 'listing saves what waits first');
  assert.equal(rows[0].app, 'unknown');
  assert.equal(rows[0].at, now);
  now += 1;
  log.stop();
  db.close();
});

test('reads are counted per minute, visitors and staff apart, by result', () => {
  const db = openActivityDatabase(':memory:');
  let now = 10 * MINUTE + 5;
  const log = createActivityLog({ db, clock: () => now });
  for (let i = 0; i < 3; i++) log.countRead({ staff: false, app: 'web' });
  log.countRead({ staff: false, status: 404 });
  log.countRead({ staff: true, app: 'ios' });
  log.countRead({ staff: true, app: 'android' });
  log.count({ actor: 'visitor', action: 'POST /auth/login', status: 401, ip: '10.0.0.9' });
  log.count({ actor: 'visitor', action: 'POST /auth/login', status: 401, ip: '10.0.0.9' });
  log.flush();
  assert.equal(
    Number(db.prepare('SELECT COUNT(*) AS n FROM activity').get()?.n),
    0,
    'the minute being counted waits for the timer',
  );
  const rows = log.list();
  assert.deepEqual(rows.map((r) => [r.actor, r.action, r.status, r.count, r.at]).sort(), [
    ['staff', 'reads', 200, 1, 10 * MINUTE],
    ['staff', 'reads', 200, 1, 10 * MINUTE],
    ['visitor', 'POST /auth/login', 401, 2, 10 * MINUTE],
    ['visitor', 'reads', 200, 3, 10 * MINUTE],
    ['visitor', 'reads', 404, 1, 10 * MINUTE],
  ]);
  assert.equal(rows.find((r) => r.status === 401)?.ip, '10.0.0.9');
  // Listing saved the minute so far; later reads in it make a second line.
  log.countRead({ staff: false });
  now += MINUTE;
  log.flush();
  assert.equal(log.list().length, 6, 'apps are counted apart');
  log.stop();
  db.close();
});

test('a log that cannot be saved never throws, and warns once', () => {
  const db = openActivityDatabase(':memory:');
  /** @type {string[]} */
  const warnings = [];
  const fakeLog = /** @type {any} */ ({ warn: (/** @type {string} */ m) => warnings.push(m) });
  const log = createActivityLog({ db, log: fakeLog });
  db.close();
  log.record({ action: 'POST /x' });
  assert.doesNotThrow(() => log.flush());
  log.record({ action: 'POST /y' });
  assert.doesNotThrow(() => log.flush());
  assert.equal(warnings.length, 1);
  assert.equal(log.prune(), 0);
});
