// SPDX-License-Identifier: AGPL-3.0-only

// Timer consoles and their buttons, for the guided timer test (P5.9). A button may send bytes,
// change what the next eye sends, or send nothing at all; the test asks the volunteer to press
// each known one and records which. What's here comes from the makers' manuals and is to be
// confirmed by captures: a developer adds or corrects a button once two captures agree.
//
// Sources: FarmTek Polaris operating manual and interface types; Race America AC4 manual
// (links in the capture kit plan, conversion/phase-05-hardware.md P5.9).

/** @typedef {'jacircuits-chrono' | 'jacircuits-normal' | 'tlink-direct'} Device the timer types in hardware/framing.js */
/** @typedef {import('./scripts.js').StepPattern} StepPattern */

/**
 * @typedef {object} ConsoleMode
 * @property {string} id
 * @property {string} label the setting's name on the console
 * @property {Device | null} device how RM reads it; null when RM can't yet
 *
 * @typedef {object} ConsoleButton
 * @property {string} id
 * @property {string} label as printed on the key
 * @property {string} does what the manual says it does
 * @property {Record<string, StepPattern[]>} [expect] per mode id, what RM should then report
 *
 * @typedef {object} TimerConsole
 * @property {string} id
 * @property {string} brand
 * @property {string} model
 * @property {ConsoleMode[]} modes
 * @property {ConsoleButton[]} buttons
 * @property {string} [note]
 */

/** The functions a volunteer can pick for a button that isn't in the catalogue. */
export const BUTTON_FUNCTIONS = [
  { id: 'start', label: 'Start' },
  { id: 'stop', label: 'Stop or finish' },
  { id: 'reset-start', label: 'Reset start' },
  { id: 'reset-finish', label: 'Reset finish' },
  { id: 'clear', label: 'Clear' },
  { id: 'recall', label: 'Recall an earlier time' },
  { id: 'eyes', label: 'Eyes on or off' },
  { id: 'menu', label: 'Menu or settings' },
  { id: 'other', label: 'Something else' },
];

const UNKNOWN_BUTTONS =
  "We don't know this console's buttons yet. Use Record a button for each one you use on event day.";

/** @type {TimerConsole[]} */
export const CONSOLES = [
  {
    id: 'farmtek-polaris',
    brand: 'FarmTek',
    model: 'Polaris',
    modes: [
      { id: 'jac-chrono', label: 'JAC Chrono', device: 'jacircuits-chrono' },
      { id: 'jac-normal', label: 'JAC Normal', device: 'jacircuits-normal' },
      // A format RM 3 doesn't read yet: record it anyway, so a parser can be written from it.
      { id: 'tag-heuer', label: 'TAG Heuer', device: null },
    ],
    buttons: [
      {
        id: 'start-stop',
        label: 'Start/Stop',
        does: 'Acts as if an eye broke',
      },
      {
        id: 'clear-time',
        label: 'Clear Time',
        does: 'Clears the car that started last',
        expect: { 'jac-chrono': [{ type: 'resetStart' }] },
      },
      {
        id: 'restart',
        label: 'Restart',
        does: 'Takes back the last finish',
        expect: {
          'jac-chrono': [{ type: 'resetFinish' }],
          'jac-normal': [{ type: 'resetFinish' }],
        },
      },
      { id: 'eyes', label: 'Eyes On/Off', does: 'Turns the eyes on or off' },
      { id: 'recall', label: 'Prev/Next', does: 'Shows earlier times on the display' },
      { id: 'no-time', label: 'No Time', does: 'Marks a run with no time' },
      { id: 'penalty', label: 'Score/Penalty', does: 'Adds a penalty' },
      { id: 'horn', label: 'Horn', does: 'Sounds the horn' },
      { id: 'count-down', label: 'Count Down', does: 'Starts a countdown' },
    ],
  },
  {
    id: 'race-america-ac4',
    brand: 'Race America',
    model: 'AC4',
    modes: [
      // FarmTek's AC4 emulation is JAC Normal with no start trigger, which suggests the AC4
      // sends finished times only.
      { id: 'wired', label: 'Wired', device: 'jacircuits-normal' },
      { id: 'wireless', label: 'Wireless', device: 'jacircuits-normal' },
      { id: 'manual', label: 'Manual', device: 'jacircuits-normal' },
    ],
    buttons: [],
    note: `Its keypad has white keys and yellow keys (hold Shift). ${UNKNOWN_BUTTONS}`,
  },
  {
    id: 'jacircuits',
    brand: 'JA Circuits',
    model: '',
    modes: [
      { id: 'chrono', label: 'Chrono', device: 'jacircuits-chrono' },
      { id: 'normal', label: 'Normal', device: 'jacircuits-normal' },
    ],
    buttons: [],
    note: UNKNOWN_BUTTONS,
  },
  {
    id: 'tlink',
    brand: 'TLink',
    model: '',
    modes: [{ id: 'direct', label: 'Direct', device: 'tlink-direct' }],
    buttons: [],
    note: UNKNOWN_BUTTONS,
  },
];

/** @param {string | undefined} id */
export function findConsole(id) {
  return CONSOLES.find((c) => c.id === id);
}
