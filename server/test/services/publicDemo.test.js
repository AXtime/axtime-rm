// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEMO_TIMER_EVENT_OVER } from '../../src/services/demoTimer.js';
import {
  createPublicDemo,
  PUBLIC_DEMO_CHECK_MS,
  PUBLIC_DEMO_OVER_PAUSE_MS,
} from '../../src/services/publicDemo.js';
import { aClub, anEvent, aSeason } from '../builders.js';
import { testDb } from '../helpers/db.js';
import { memoryLogger } from '../helpers/log.js';

/**
 * A stand-in demo club and demo timer (both have their own tests): the keeper only decides when
 * to add, refresh and start them.
 * @param {import('node:test').TestContext} t
 */
function setup(t) {
  let now = Date.parse('2026-06-01T15:00:00Z');
  const db = testDb(t, { clock: () => now });
  const club = aClub(db, { shortName: 'demo' });
  const season = aSeason(db, club.id);
  /** @type {{ clubId: number, todayEventId: number } | null} */
  let current = null;
  const calls = /** @type {string[]} */ ([]);
  const demo = {
    status: () =>
      current && {
        ...current,
        shortName: 'demo',
        name: 'Demo Autocross Club',
        seasonYear: 2026,
      },
    adding: false,
    /** @param {{ today: string }} options */
    async refresh({ today }) {
      calls.push(`refresh ${today}`);
      const event = anEvent(db, { clubId: club.id, seasonId: season.id }, { date: today });
      current = { clubId: club.id, todayEventId: event.id };
      return { ok: true, added: true, message: 'Refreshed', status: demo.status() };
    },
  };
  /** @type {Set<(s: any) => void>} */
  const listeners = new Set();
  let timer = { running: false, eventId: /** @type {number | null} */ (null), speed: 1, note: '' };
  const setTimer = (/** @type {typeof timer} */ next) => {
    timer = next;
    for (const fn of listeners) fn(timer);
  };
  const demoTimer = {
    status: () => ({ ...timer }),
    /** @param {number} eventId */
    start(eventId) {
      calls.push(`start ${eventId}`);
      setTimer({ running: true, eventId, speed: 1, note: '' });
      return /** @type {const} */ ({ ok: true, status: { ...timer } });
    },
    stop() {
      if (timer.running) setTimer({ ...timer, running: false, note: 'Stopped.' });
      return { ...timer };
    },
    /** @param {(s: any) => void} fn */
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  /** @type {(() => void) | null} */
  let every = null;
  const keeper = createPublicDemo({
    db,
    demo: /** @type {any} */ (demo),
    demoTimer: /** @type {any} */ (demoTimer),
    clock: () => now,
    dateOf: (date) => date.toISOString().slice(0, 10),
    timers: {
      setInterval: (fn, ms) => {
        assert.equal(ms, PUBLIC_DEMO_CHECK_MS);
        every = fn;
        return 1;
      },
      clearInterval: () => {
        every = null;
      },
    },
    log: memoryLogger(),
  });
  return {
    keeper,
    calls,
    demo,
    eventId: () => current?.todayEventId ?? null,
    /** @param {number} ms */
    later: (ms) => {
      now += ms;
    },
    overNow: () => setTimer({ ...timer, running: false, note: DEMO_TIMER_EVENT_OVER }),
    stopNow: () => setTimer({ ...timer, running: false, note: 'Stopped.' }),
    get every() {
      return every;
    },
  };
}

test('with no demo club it adds one and starts the demo timer', async (t) => {
  const s = setup(t);
  await s.keeper.start();
  assert.deepEqual(s.calls, ['refresh 2026-06-01', `start ${s.eventId()}`]);
  assert.ok(s.every, 'checks again every minute');
  s.keeper.stop();
  assert.equal(s.every, null);
});

test('a running demo on today’s date is left alone; a stopped timer is started again', async (t) => {
  const s = setup(t);
  await s.keeper.start();
  s.calls.length = 0;
  await s.keeper.check();
  assert.deepEqual(s.calls, []);
  s.stopNow();
  await s.keeper.check();
  assert.deepEqual(s.calls, [`start ${s.eventId()}`]);
});

test('after the last heat the results stay up for a while, then the demo starts again', async (t) => {
  const s = setup(t);
  await s.keeper.start();
  const first = s.eventId();
  s.calls.length = 0;
  s.overNow();
  s.later(PUBLIC_DEMO_OVER_PAUSE_MS - 1);
  await s.keeper.check();
  assert.deepEqual(s.calls, [], 'the final results are still up');
  s.later(1);
  await s.keeper.check();
  assert.deepEqual(s.calls, ['refresh 2026-06-01', `start ${s.eventId()}`]);
  assert.notEqual(s.eventId(), first);
});

test('a new day puts the demo back as new with the new date', async (t) => {
  const s = setup(t);
  await s.keeper.start();
  s.calls.length = 0;
  s.later(24 * 60 * 60 * 1000);
  await s.keeper.check();
  assert.deepEqual(s.calls, ['refresh 2026-06-02', `start ${s.eventId()}`]);
});

test('nothing is done while the demo is being added, and a failed check is tried again', async (t) => {
  const s = setup(t);
  s.demo.adding = true;
  await s.keeper.check();
  assert.deepEqual(s.calls, []);
  s.demo.adding = false;
  const refresh = s.demo.refresh;
  s.demo.refresh = async () => {
    throw new Error('disk full');
  };
  await s.keeper.check();
  assert.deepEqual(s.calls, []);
  s.demo.refresh = refresh;
  await s.keeper.check();
  assert.deepEqual(s.calls, ['refresh 2026-06-01', `start ${s.eventId()}`]);
});
