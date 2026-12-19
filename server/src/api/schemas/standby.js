// SPDX-License-Identifier: AGPL-3.0-only

import * as v from 'valibot';
import { DEVICES } from '../../hardware/framing.js';
import { BAUD_RATES } from '../../hardware/ports.js';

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

/** Take over on the backup computer (P12.8): today's Time Keeper PIN, or a sign-in. */
export const TakeOverSchema = v.pipe(
  v.strictObject({
    pin: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(20))),
    username: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100))),
    password: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(200))),
    // The main computer still answers but can't time (typed TAKE OVER on the screen).
    anyway: v.optional(v.boolean()),
    // The timer cable, moved to this computer (P12.8b); null for no timer cable (manual timing),
    // which turns this computer's timer off; left out to keep its timer settings.
    timer: v.optional(
      v.nullable(
        v.strictObject({
          port: v.pipe(
            v.string('Choose a port'),
            v.trim(),
            v.minLength(1, 'Choose a port'),
            v.maxLength(200, 'That port name is too long'),
          ),
          interface: v.picklist(
            DEVICES,
            'Choose JaCircuits Chrono, JaCircuits Normal or TLink Direct',
          ),
          baud: v.picklist(BAUD_RATES, 'Choose a speed from the list'),
        }),
      ),
    ),
  }),
  v.check(
    (body) =>
      body.pin !== undefined || (body.username !== undefined && body.password !== undefined),
    'Enter the Time Keeper PIN, or a username and password',
  ),
);

/** Between the two computers (P12.8): who is in charge. */
export const TermSchema = v.strictObject({
  role: v.picklist(['single', 'primary', 'standby']),
  term: v.pipe(v.number(), v.integer(), v.minValue(0)),
  atSeq: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0)))),
});

/** The main computer hands over (P12.8): its term and its last change. */
export const HandOverSchema = v.strictObject({
  term: v.pipe(v.number(), v.integer(), v.minValue(0)),
  seq: v.pipe(v.number(), v.integer(), v.minValue(0)),
});

/** One photo file from the main computer (P12.9c): a stored name, checked again by the route. */
export const PhotoFileSchema = v.strictObject({
  file: v.pipe(v.string(), v.maxLength(80)),
});

/** "Make this the backup computer" on a computer with data of its own (P12.9c): typed REPLACE. */
export const ReplaceJoinSchema = v.strictObject({
  address: JoinSchema.entries.address,
  confirm: v.literal('REPLACE', 'Type REPLACE to replace this computer’s data'),
});

/** A partner found at a new address proves it holds the pair's key (P12.9c). */
export const ProveSchema = v.strictObject({
  challenge: v.pipe(v.string(), v.regex(/^[\w-]{16,64}$/)),
});
