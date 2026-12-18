// SPDX-License-Identifier: AGPL-3.0-only
import * as v from 'valibot';

// Bodies for the USB live backup API (phase 12, P12.3).

// A drive from the list with a folder name on it, or (no drive) a folder typed in full.
export const ChooseDriveSchema = v.strictObject({
  drive: v.optional(
    v.pipe(v.string('Choose a drive'), v.minLength(1, 'Choose a drive'), v.maxLength(400)),
  ),
  folder: v.optional(
    v.pipe(v.string('Type a folder'), v.minLength(1, 'Type a folder'), v.maxLength(400)),
  ),
  replace: v.optional(v.boolean('Choose yes or no'), false),
});

export const RestoreDriveSchema = v.strictObject({
  drive: v.pipe(v.string('Choose a drive'), v.minLength(1, 'Choose a drive'), v.maxLength(400)),
});
