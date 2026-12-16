// SPDX-License-Identifier: AGPL-3.0-only

/** Speeds the demo timer offers (the server's DEMO_TIMER_SPEEDS). */
export const DEMO_SPEEDS = Object.freeze([1, 2, 5]);

/**
 * Today on this device as YYYY-MM-DD, so the demo's "today" is the person's today.
 * @param {Date} [now]
 */
export function deviceToday(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/**
 * The demo timer's state in words.
 * @param {{ running: boolean, speed: number, note: string }} timer
 */
export function timerText(timer) {
  if (timer.running) {
    return timer.speed === 1
      ? 'Running: a car starts every 12 seconds.'
      : `Running at ${timer.speed}× speed.`;
  }
  return timer.note || 'Stopped.';
}

/**
 * The event-day roles the Demo guide offers on a public demo (docs/public-demo.md), in the order a
 * visitor might try them, each with one line on what to do there.
 */
export const DEMO_GUIDE_ROLES = Object.freeze([
  {
    role: 'car_queuer',
    what: 'Type a car number, then tap the driver to send the car to the line.',
  },
  { role: 'time_keeper', what: 'Watch cars start and finish, and fix a time or mark a DNF.' },
  { role: 'cone_counter', what: 'Tap a car that just ran and add the cones it hit.' },
  { role: 'registrar', what: 'Register a new driver, or change a class, number or run group.' },
  { role: 'tech_inspector', what: 'Find a car by number and tick it when it passes tech.' },
  { role: 'worker_checkin', what: 'Put drivers on worker stations and mark who showed up.' },
]);

/**
 * The guide's roles that have a PIN today, in the guide's order, each with its PIN.
 * @param {readonly { role: string, pin: string }[] | undefined} pins From GET /demo.
 * @returns {{ role: string, pin: string, what: string }[]}
 */
export function demoGuideRoles(pins) {
  const byRole = new Map((pins ?? []).map((p) => [p.role, p.pin]));
  return DEMO_GUIDE_ROLES.flatMap(({ role, what }) => {
    const pin = byRole.get(role);
    return pin ? [{ role, pin, what }] : [];
  });
}

/** Where the Demo guide keeps whether it was closed on this device. */
export const DEMO_GUIDE_KEY = 'axtime.demoGuide';

/**
 * Whether the guide shows: open until the visitor closes it.
 * @param {Pick<Storage, 'getItem'> | null} storage
 */
export function demoGuideOpen(storage) {
  try {
    return storage?.getItem(DEMO_GUIDE_KEY) !== 'closed';
  } catch {
    return true;
  }
}

/**
 * Remembers the guide open or closed on this device (only while the page is open where a browser
 * blocks site storage).
 * @param {Pick<Storage, 'setItem' | 'removeItem'> | null} storage
 * @param {boolean} open
 */
export function rememberDemoGuide(storage, open) {
  try {
    if (open) storage?.removeItem(DEMO_GUIDE_KEY);
    else storage?.setItem(DEMO_GUIDE_KEY, 'closed');
  } catch {
    // Site storage is blocked: the choice lasts until the page is closed.
  }
}
