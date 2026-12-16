// SPDX-License-Identifier: AGPL-3.0-only
import * as v from 'valibot';
import { DEVICES } from '../../hardware/framing.js';

// Bodies for the timer test API (P5.9, the timer capture kit).

/** Speeds a serial port can be opened at; most timers use 9600. */
export const BAUD_CHOICES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200];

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
  console: v.optional(
    v.strictObject({
      brand: v.optional(Text(80, 'The brand')),
      model: v.optional(Text(80, 'The model')),
      mode: v.optional(Text(80, 'The interface mode')),
      firmware: v.optional(Text(80, 'The firmware version')),
      adapter: v.optional(Text(120, 'The USB adapter')),
    }),
  ),
});

/** What a person can add to a recording. */
export const MarkerSchema = v.variant('kind', [
  v.strictObject({
    kind: v.literal('note'),
    text: v.pipe(Text(1000, 'The note'), v.nonEmpty('Type a note')),
  }),
]);
