// SPDX-License-Identifier: AGPL-3.0-only
import * as v from 'valibot';
import { BUTTON_FUNCTIONS, CONSOLES, findConsole } from '../../domain/captureKit/consoles.js';
import { DEVICES } from '../../hardware/framing.js';

// Bodies for the timer test API (P5.9, the timer capture kit).

/** Speeds a serial port can be opened at; most timers use 9600. */
export const BAUD_CHOICES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200];

const CONSOLE_IDS = CONSOLES.map((c) => c.id);
const Id = (/** @type {string} */ what) =>
  v.pipe(v.string(`Choose ${what}`), v.regex(/^[a-z0-9-]{1,40}$/, `Choose ${what} from the list`));

const Text = (/** @type {number} */ max, /** @type {string} */ what) =>
  v.pipe(v.string(`${what} must be text`), v.trim(), v.maxLength(max, `${what} is too long`));

export const StartSessionSchema = v.strictObject({
  port: v.pipe(
    v.string('Choose a port'),
    v.trim(),
    v.nonEmpty('Choose a port'),
    v.maxLength(200, 'That port name is too long'),
  ),
  // null: show and record the bytes without decoding them.
  device: v.nullable(
    v.picklist(DEVICES, 'Choose JaCircuits Chrono, JaCircuits Normal, TLink Direct or none'),
  ),
  baud: v.optional(v.picklist(BAUD_CHOICES, 'Choose a speed from the list'), 9600),
  splits: v.optional(v.picklist([0, 1, 2], 'Choose 0, 1 or 2 splits'), 0),
  notes: v.optional(Text(2000, 'Notes'), ''),
  mode: v.optional(v.picklist(['live', 'guided'], 'Choose live or guided'), 'live'),
  // An RA6X80 scoreboard is wired to the timer, so the guided test may send it times.
  scoreboard: v.optional(v.boolean('Say whether a scoreboard is wired to the timer'), false),
  console: v.optional(
    v.pipe(
      v.strictObject({
        // The console from the catalogue (domain/captureKit/consoles.js) and its interface mode.
        id: v.optional(v.picklist(CONSOLE_IDS, 'Choose a console from the list')),
        modeId: v.optional(Id('the interface mode')),
        brand: v.optional(Text(80, 'The brand')),
        model: v.optional(Text(80, 'The model')),
        mode: v.optional(Text(80, 'The interface mode')),
        firmware: v.optional(Text(80, 'The firmware version')),
        adapter: v.optional(Text(120, 'The USB adapter')),
      }),
      // A mode from another console would leave its buttons unjudged: the pair must agree.
      v.forward(
        v.check(
          (c) =>
            !c.id ||
            c.modeId === undefined ||
            Boolean(findConsole(c.id)?.modes.some((m) => m.id === c.modeId)),
          'Choose one of this console’s interface modes',
        ),
        ['modeId'],
      ),
    ),
  ),
});

/** Sending a recording to live.axti.me: only with the box ticked. */
export const SendSchema = v.strictObject({
  consent: v.literal(true, 'Tick the box to agree before sending'),
  club: v.optional(Text(100, 'The club name')),
  note: v.optional(Text(500, 'The note')),
});

/** What a person can add to a recording. */
export const MarkerSchema = v.variant('kind', [
  v.strictObject({
    kind: v.literal('note'),
    text: v.pipe(Text(1000, 'The note'), v.nonEmpty('Type a note')),
  }),
  // A guided step: begin before the volunteer acts, end with what they answered. The session
  // checks the script and step exist.
  v.variant('phase', [
    v.strictObject({
      kind: v.literal('step'),
      phase: v.literal('begin'),
      script: Id('a script'),
      step: Id('a step'),
      // Only for a button step: what the volunteer said about the button.
      button: v.optional(
        v.strictObject({
          id: v.optional(Id('a button')),
          label: v.pipe(Text(80, 'The label'), v.nonEmpty('Type the label on the key')),
          shift: v.optional(v.boolean('Shift must be yes or no')),
          does: v.optional(
            v.picklist(
              BUTTON_FUNCTIONS.map((f) => f.id),
              'Choose what the button does from the list',
            ),
          ),
          carOnCourse: v.optional(v.boolean('Car on course must be yes or no')),
          display: v.optional(Text(200, 'What the display showed')),
        }),
      ),
    }),
    v.strictObject({
      kind: v.literal('step'),
      phase: v.literal('end'),
      script: Id('a script'),
      step: Id('a step'),
      outcome: v.picklist(['done', 'skipped', 'other'], 'Choose done, skipped or other'),
      note: v.optional(Text(1000, 'The note')),
    }),
  ]),
  // A time read off the timer's own display, in ms; null when it showed no time.
  v.strictObject({
    kind: v.literal('display'),
    script: Id('a script'),
    step: Id('a step'),
    ms: v.nullable(
      v.pipe(
        v.number('Type the time on the display'),
        v.integer('Type the time on the display'),
        v.minValue(0, 'The time must be 0 or more'),
        v.maxValue(9_999_999, 'That time is too long'),
      ),
    ),
  }),
]);
