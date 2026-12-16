// SPDX-License-Identifier: AGPL-3.0-only

// The guided timer test's scripts (P5.9, the timer capture kit): short steps a volunteer does one
// at a time, each with what RM expects the timer to report. Each script settles assumptions in
// server/test/fixtures/hardware/README.md, which the derived fixtures could only guess at.
//
// Pure data and functions: the web page shows the steps, the capture session judges them.

/** @typedef {'jacircuits-chrono' | 'jacircuits-normal' | 'tlink-direct'} Device the timer types in hardware/framing.js */

/**
 * How a timer reports: `chrono` sends starts, splits and finishes as clock stamps (JaCircuits
 * Chrono), `tlink` the same without splits (TLink Direct), `normal` only finished times
 * (JaCircuits Normal).
 * @typedef {'chrono' | 'tlink' | 'normal'} Family
 */

/**
 * What a step expects, before it is fitted to a timer. `run` is one car through every eye: a
 * start, a split per split eye (JaCircuits Chrono only) and a finish; `around` is a split eye the car
 * goes around, so it sends no split.
 * @typedef {{ type: 'run', around?: number }
 *   | { type: 'start' | 'finish' | 'resetStart' | 'resetFinish' | 'disconnected' }
 *   | { type: 'split', index: 1 | 2 }
 *   | { type: 'warning', code: string }} StepPattern
 *
 * An expected event, fitted to the timer: compared by type, and by index or code when given.
 * @typedef {{ type: string, index?: number, code?: string }} Expected
 *
 * @typedef {object} Step
 * @property {string} id
 * @property {string} text what the volunteer does
 * @property {StepPattern[] | null} expect null: record what happens, expect nothing in particular
 * @property {Family[]} [families] only for these timers
 * @property {number} [minSplits] only when this many splits are set
 * @property {number} [waitMs] the page counts this long down before Done is offered
 * @property {boolean} [display] ask for the time the timer's own display shows
 * @property {boolean} [beforeWrap] start only when the clock is about to wrap (the page says when)
 * @property {{ rawMs: number, padByte: number }} [send] RM sends this time to an RA6X80 scoreboard
 *   on the timer's port when the step begins (`padByte` in the empty places on the left: 30 as
 *   RM 2 sent, or 48, the digit 0)
 *
 * @typedef {object} Script
 * @property {string} id
 * @property {string} title
 * @property {string} about one line on what it's for
 * @property {number} minutes about how long it takes
 * @property {boolean} [asked] one of the two we ask every club for
 * @property {Family[]} [families]
 * @property {number} [minSplits]
 * @property {boolean} [scoreboard] only when the volunteer said a scoreboard is wired to the timer
 *   (its steps write to the timer's port)
 * @property {Step[]} steps
 */

/** @param {Device | null} device @returns {Family | null} */
export function familyOf(device) {
  if (device === 'jacircuits-chrono') return 'chrono';
  if (device === 'tlink-direct') return 'tlink';
  if (device === 'jacircuits-normal') return 'normal';
  return null;
}

/** The clock a timer stamps with wraps back to 0 at this many ms (rm-findings §4). */
export const CLOCK_WRAP_MS = { chrono: 1_000_000, tlink: 1_000_000_000 };

const RUN = /** @type {const} */ ({ type: 'run' });
const START = /** @type {const} */ ({ type: 'start' });
const FINISH = /** @type {const} */ ({ type: 'finish' });

/** @type {Script[]} */
export const SCRIPTS = [
  {
    id: 'basics',
    title: 'Basics',
    about: 'How frames end, what an idle timer sends, and the reset buttons.',
    minutes: 5,
    asked: true,
    steps: [
      {
        id: 'idle',
        text: 'Leave the timer alone for 30 seconds. Nobody breaks an eye or presses a button.',
        expect: [],
        waitMs: 30_000,
      },
      {
        id: 'one-car',
        text: 'Run one car (or walk) through the start eye, then the finish eye.',
        expect: [RUN],
      },
      {
        id: 'three-cars',
        text: 'Run three cars one at a time: each one finishes before the next starts.',
        expect: [RUN, RUN, RUN],
      },
      {
        id: 'reset-start',
        text: "Break the start eye, then press the console's reset start (Clear) button.",
        expect: [START, { type: 'resetStart' }],
        families: ['chrono', 'tlink'],
      },
      {
        id: 'reset-finish',
        text: "Run one car through, then press the console's reset finish (Restart) button.",
        expect: [RUN, { type: 'resetFinish' }],
      },
    ],
  },
  {
    id: 'display',
    title: 'Display check',
    about: "Whether RM's times agree with the timer's own display, to the millisecond.",
    minutes: 2,
    asked: true,
    steps: [1, 2, 3].map((n) => ({
      id: `run-${n}`,
      text: `Run ${n === 1 ? 'a' : 'another'} car through, then type the time the timer's display shows.`,
      expect: [RUN],
      display: true,
    })),
  },
  {
    id: 'on-course',
    title: 'Cars on course',
    about: 'Several cars between the start and the finish at once.',
    minutes: 4,
    families: ['chrono', 'tlink'],
    steps: [
      {
        id: 'two',
        text: 'Start two cars, then finish them in the same order. Go around any split eyes.',
        expect: [START, START, FINISH, FINISH],
      },
      {
        id: 'three',
        text: 'Start three cars before any of them finishes, then finish all three in order.',
        expect: [START, START, START, FINISH, FINISH, FINISH],
      },
      {
        id: 'left-course',
        text: 'Start a car and have it leave the course without crossing the finish. Then run one more car start to finish. Go around any split eyes.',
        // The timer can't know the first car left, so it pairs the finish with its start. The
        // capture shows exactly that; RM's Left course fixes it on event day.
        expect: [START, START, FINISH],
      },
    ],
  },
  {
    id: 'splits',
    title: 'Splits',
    about: 'Split eyes on a real timer, including a missed split.',
    minutes: 3,
    families: ['chrono'],
    minSplits: 1,
    steps: [
      { id: 'every-split', text: 'Run one car through every split eye.', expect: [RUN] },
      {
        id: 'missed-split',
        text: 'Run one car, but go around split eye 1.',
        expect: [{ type: 'run', around: 1 }],
      },
      {
        id: 'split-no-car',
        text: 'With no car on course, break split eye 1.',
        expect: [{ type: 'warning', code: 'split_without_car' }],
      },
    ],
  },
  {
    id: 'faults',
    title: 'Faults',
    about: 'What the timer sends when something goes wrong. RM records it; nothing is expected.',
    minutes: 5,
    steps: [
      {
        id: 'unplug-usb',
        text: "Unplug the timer's USB cable from the computer, wait 5 seconds, then plug it back in.",
        expect: null,
      },
      {
        id: 'power-cycle',
        text: 'Turn the timer off, wait 5 seconds, then turn it back on.',
        expect: null,
      },
      {
        id: 'eye-cable',
        text: "Unplug the start eye's cable from the timer for 5 seconds, then plug it back in.",
        expect: null,
      },
      {
        id: 'block-eye',
        text: 'Stand in the start eye for 5 seconds, then step out.',
        expect: null,
      },
    ],
  },
  {
    id: 'clock-wrap',
    title: 'Clock wrap',
    about:
      "A run across the moment the timer's clock goes back to zero (every 16 minutes 40 seconds).",
    minutes: 17,
    families: ['chrono'],
    steps: [
      {
        id: 'across-wrap',
        text: 'When RM says the clock is about to wrap, start a car, then finish it after the wrap.',
        expect: [RUN],
        beforeWrap: true,
      },
    ],
  },
  {
    id: 'scoreboard',
    title: 'Scoreboard',
    about:
      'Only with a Race America RA6X80 scoreboard wired to the timer: whether it shows the times RM sends it.',
    minutes: 2,
    scoreboard: true,
    // RM 2 padded short times with byte 30, not the digit 0 (hardware/display/ra6x80.js
    // PAD_BYTE); the last two steps send a time under 100 s both ways to settle which a board
    // shows cleanly.
    steps: [
      {
        id: 'long-time',
        text: 'RM just sent 123.456 to the scoreboard. Press Done, then type what the board shows.',
        expect: null,
        send: { rawMs: 123_456, padByte: 30 },
        display: true,
      },
      {
        id: 'short-time',
        text: 'RM just sent 45.123, the way RM 2 did. If the board shows anything odd on the left, use Something else happened and say what; otherwise press Done and type what it shows.',
        expect: null,
        send: { rawMs: 45_123, padByte: 30 },
        display: true,
      },
      {
        id: 'short-time-zeros',
        text: 'RM just sent 45.123 again, with zeros on the left. If the board shows anything odd, use Something else happened; otherwise press Done and type what it shows.',
        expect: null,
        send: { rawMs: 45_123, padByte: 48 },
        display: true,
      },
    ],
  },
];

/**
 * @param {{ families?: Family[], minSplits?: number, scoreboard?: boolean }} item
 * @param {Family | null} family
 * @param {number} splits
 * @param {boolean} scoreboard
 */
function fits(item, family, splits, scoreboard) {
  if (item.families && (!family || !item.families.includes(family))) return false;
  if (item.scoreboard && !scoreboard) return false;
  return (item.minSplits ?? 0) <= splits;
}

/**
 * The scripts and steps for this timer. With no timer type RM can't decode anything, so there
 * are no scripts (the live view and Record a button still work).
 * @param {{ device: Device | null, splits: number, scoreboard?: boolean }} options `scoreboard`:
 *   the volunteer said one is wired to the timer, so the Scoreboard steps may write to its port
 * @returns {Script[]}
 */
export function scriptsFor({ device, splits, scoreboard = false }) {
  const family = familyOf(device);
  if (!family) return [];
  return SCRIPTS.filter((script) => fits(script, family, splits, scoreboard))
    .map((script) => ({
      ...script,
      steps: script.steps.filter((s) => fits(s, family, splits, scoreboard)),
    }))
    .filter((script) => script.steps.length > 0);
}

/**
 * @param {string} scriptId
 * @param {string} stepId
 * @returns {Step | undefined}
 */
export function findStep(scriptId, stepId) {
  return SCRIPTS.find((s) => s.id === scriptId)?.steps.find((s) => s.id === stepId);
}

/**
 * What a step's patterns mean on this timer: a `run` becomes a start, its splits and a finish,
 * and a Normal timer, which sends only finished times, keeps only its finishes and reset
 * finishes.
 * @param {StepPattern[] | null} patterns
 * @param {{ device: Device | null, splits: number }} options
 * @returns {Expected[] | null}
 */
export function expectedFor(patterns, { device, splits }) {
  if (patterns === null) return null;
  const family = familyOf(device);
  /** @type {Expected[]} */
  const out = [];
  for (const pattern of patterns) {
    if (pattern.type === 'run') {
      out.push({ type: 'start' });
      // Only JaCircuits Chrono sends splits (fixtures README, assumption 8).
      if (family === 'chrono') {
        for (let index = 1; index <= splits; index += 1) {
          if (index !== pattern.around) out.push({ type: 'split', index });
        }
      }
      out.push({ type: 'finish' });
    } else {
      out.push({ ...pattern });
    }
  }
  if (family === 'normal') {
    return out.filter((e) => e.type === 'finish' || e.type === 'resetFinish');
  }
  return out;
}
