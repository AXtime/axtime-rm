// SPDX-License-Identifier: AGPL-3.0-only

// The public demo keeper (`config.publicDemo`, docs/public-demo.md): on a demo server on the
// internet (demo.axti.me, for App Store reviewers and clubs trying RM), nobody is there to press
// Add, Refresh or Start. So this adds the demo club when there is none, keeps its event on today's
// date, keeps the demo timer running, and when the day's heats are all done it leaves the final
// results up for a while, then puts the demo back as new and starts again. A visitor opening the
// app at any hour sees cars running.

import { eventsRepo } from '../db/repos/events.js';
import { localDate } from './demo.js';
import { DEMO_TIMER_EVENT_OVER } from './demoTimer.js';

/** How often the keeper looks. */
export const PUBLIC_DEMO_CHECK_MS = 60_000;
/** How long the final results stay up after the last heat, before the demo starts again. */
export const PUBLIC_DEMO_OVER_PAUSE_MS = 10 * 60_000;

/**
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {ReturnType<typeof import('./demo.js').createDemoService>} deps.demo Made with
 *   `requireSetup: false`.
 * @param {ReturnType<typeof import('./demoTimer.js').createDemoTimer>} deps.demoTimer
 * @param {() => number} [deps.clock] Epoch ms.
 * @param {(date: Date) => string} [deps.dateOf] Today's YYYY-MM-DD for a moment (this computer's
 *   time zone).
 * @param {{ setInterval: (fn: () => void, ms: number) => unknown, clearInterval: (handle: any) => void }} [deps.timers]
 * @param {import('../log.js').Logger} [deps.log]
 */
export function createPublicDemo({
  db,
  demo,
  demoTimer,
  clock = Date.now,
  dateOf = localDate,
  timers = {
    setInterval: (fn, ms) => setInterval(fn, ms).unref(),
    clearInterval,
  },
  log,
}) {
  const events = eventsRepo(db);
  /** @type {unknown} */
  let interval = null;
  /** @type {Promise<void> | null} */
  let busy = null;
  /** When the timer last stopped, to leave the final results up for a while. */
  let stoppedAt = clock();
  demoTimer.onChange((status) => {
    if (!status.running) stoppedAt = clock();
  });

  /** Puts the demo back as new, with today's date. */
  async function refresh() {
    demoTimer.stop();
    const done = await demo.refresh({ today: dateOf(new Date(clock())) });
    if (done.ok) log?.info(`Public demo: ${done.message}`);
    else log?.warn(`Public demo: ${done.message}`);
  }

  /** One look: the demo is there, on today's date, and its timer runs. */
  async function check() {
    const today = dateOf(new Date(clock()));
    let status = demo.status();
    const event = status?.todayEventId ? events.getById(status.todayEventId) : null;
    const timer = demoTimer.status();
    const over =
      !timer.running &&
      timer.note === DEMO_TIMER_EVENT_OVER &&
      clock() - stoppedAt >= PUBLIC_DEMO_OVER_PAUSE_MS;
    if (!status || !event || event.date !== today || over) {
      if (demo.adding) return;
      await refresh();
      status = demo.status();
    } else if (timer.running || timer.note === DEMO_TIMER_EVENT_OVER) {
      return;
    }
    if (!status?.todayEventId) return;
    const started = demoTimer.start(status.todayEventId);
    if (started.ok === false) {
      log?.warn(`Public demo: the demo timer didn't start: ${started.message}`);
    }
  }

  /** Runs one check unless one is under way; errors are logged, and the next check tries again. */
  function tick() {
    busy ??= check()
      .catch((err) => {
        log?.error(`Public demo: ${err instanceof Error ? err.message : err}`);
      })
      .finally(() => {
        busy = null;
      });
    return busy;
  }

  return {
    /** Checks now and then every minute. Returns the first check, for tests and boot. */
    start() {
      if (interval === null) interval = timers.setInterval(tick, PUBLIC_DEMO_CHECK_MS);
      return tick();
    },

    /** Stops checking (the server is stopping); the demo timer is stopped separately. */
    stop() {
      if (interval !== null) timers.clearInterval(interval);
      interval = null;
    },

    /** One check now (tests). */
    check: tick,
  };
}
