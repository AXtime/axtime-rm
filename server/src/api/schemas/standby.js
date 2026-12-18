// SPDX-License-Identifier: AGPL-3.0-only
import * as v from 'valibot';

// Bodies for pairing a backup computer (phase 12, P12.6).

const token = (what) => v.pipe(v.string(what), v.regex(/^[\w-]{8,128}$/, what));

export const ConfirmSchema = v.strictObject({
  match: v.boolean('Say whether the numbers match'),
});

/** On the main computer: the number the person compared, so a request swapped in meanwhile
 * (another number) isn't the one confirmed. */
export const MainConfirmSchema = v.strictObject({
  match: v.boolean('Say whether the numbers match'),
  check: v.pipe(v.string('The check number on screen'), v.regex(/^\d{6}$/, 'Six digits')),
});

export const JoinSchema = v.strictObject({
  address: v.pipe(
    v.string('Type the main computer’s address'),
    v.trim(),
    v.minLength(1, 'Type the main computer’s address'),
    v.maxLength(200, 'That address is too long'),
  ),
});

export const HelloSchema = v.strictObject({
  commit: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60)),
  installId: v.pipe(v.string(), v.regex(/^[0-9a-f-]{36}$/)),
  version: v.pipe(v.string(), v.minLength(1), v.maxLength(40)),
  port: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65535)),
  // The spare's clock, so the main computer can say how far apart they are (signed times are
  // in the main computer's clock: an offline Pi's clock can be minutes out).
  time: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
});

export const RevealSchema = v.strictObject({
  id: token('Pairing id'),
  spareKey: token('Key'),
  spareNonce: token('Nonce'),
});

export const PeerConfirmSchema = v.strictObject({
  id: token('Pairing id'),
  match: v.boolean(),
  // The spare gave up (Back, or it stopped waiting): ends this request, keeps the window open.
  cancel: v.optional(v.boolean()),
});

export const PairStatusSchema = v.strictObject({ id: token('Pairing id') });

export const UnpairSchema = v.strictObject({
  installId: v.pipe(v.string(), v.regex(/^[0-9a-f-]{36}$/)),
});

/** The copy stream (P12.7): a backup computer asks for a whole copy, saying which database
 * version it can follow. */
export const SnapshotSchema = v.strictObject({
  schema: v.pipe(v.number(), v.integer(), v.minValue(0)),
});

/** The copy stream (P12.7): what the backup computer has applied. */
export const ChangesSchema = v.strictObject({
  after: v.pipe(v.number(), v.integer(), v.minValue(0)),
});
