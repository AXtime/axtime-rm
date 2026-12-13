// SPDX-License-Identifier: AGPL-3.0-only
import * as v from 'valibot';
import { UPLOAD_LIMITS } from '../../domain/photos/uploads.js';

const TakenAtSchema = v.optional(
  v.pipe(
    v.number('Use whole milliseconds'),
    v.integer('Use whole milliseconds'),
    v.minValue(0, 'Use a time after 1970'),
  ),
);

const EntryIdSchema = v.pipe(v.number('Choose an entry'), v.integer('Choose an entry'));

/**
 * Start a photo. The files follow with `PUT /photos/:id/display`, `/thumb` and `/original`.
 * A car photo (P13.2) is the record for the entry it shows; an event photo (P13.4) may be tagged
 * with cars, and carries a caption and a credit.
 */
export const CreatePhotoSchema = v.variant(
  'kind',
  [
    v.strictObject({
      kind: v.literal('vehicle'),
      participantId: EntryIdSchema,
      takenAt: TakenAtSchema,
    }),
    v.strictObject({
      kind: v.literal('event'),
      participantIds: v.optional(
        v.pipe(
          v.array(EntryIdSchema, 'Choose entries'),
          v.maxLength(UPLOAD_LIMITS.cars, `Tag at most ${UPLOAD_LIMITS.cars} cars`),
        ),
      ),
      caption: v.optional(
        v.pipe(
          v.string('Enter text'),
          v.trim(),
          v.maxLength(UPLOAD_LIMITS.caption, `Use at most ${UPLOAD_LIMITS.caption} characters`),
        ),
      ),
      credit: v.optional(
        v.pipe(
          v.string('Enter text'),
          v.trim(),
          v.maxLength(UPLOAD_LIMITS.credit, `Use at most ${UPLOAD_LIMITS.credit} characters`),
        ),
      ),
      takenAt: TakenAtSchema,
    }),
  ],
  'Choose a car photo or an event photo',
);

/** Start an upload session from the upload page (P13.4). Nothing to send. */
export const PhotoSessionSchema = v.strictObject({});
