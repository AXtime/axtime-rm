// SPDX-License-Identifier: AGPL-3.0-only
import * as v from 'valibot';

// Bodies for pairing a backup computer (phase 12, P12.6).

const token = (what) => v.pipe(v.string(what), v.regex(/^[\w-]{8,128}$/, what));

export const ConfirmSchema = v.strictObject({
  match: v.boolean('Say whether the numbers match'),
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
});

export const RevealSchema = v.strictObject({
  id: token('Pairing id'),
  spareKey: token('Key'),
  spareNonce: token('Nonce'),
});

export const PeerConfirmSchema = v.strictObject({
  id: token('Pairing id'),
  match: v.boolean(),
});

export const PairStatusSchema = v.strictObject({ id: token('Pairing id') });

export const UnpairSchema = v.strictObject({
  installId: v.pipe(v.string(), v.regex(/^[0-9a-f-]{36}$/)),
});
