// SPDX-License-Identifier: AGPL-3.0-only
import * as v from 'valibot';

/**
 * Start a car photo (P13.2): the record for the entry it shows. The files follow with
 * `PUT /photos/:id/display`, `/thumb` and `/original`.
 */
export const CreatePhotoSchema = v.strictObject({
  kind: v.literal('vehicle', 'Only car photos can be taken here'),
  participantId: v.pipe(v.number('Choose an entry'), v.integer('Choose an entry')),
  takenAt: v.optional(
    v.pipe(
      v.number('Use whole milliseconds'),
      v.integer('Use whole milliseconds'),
      v.minValue(0, 'Use a time after 1970'),
    ),
  ),
});
