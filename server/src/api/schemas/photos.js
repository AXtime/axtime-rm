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

const PhotoIdSchema = v.pipe(v.number('Choose a photo'), v.integer('Choose a photo'));

/**
 * An approver changes an event photo (P13.5): its state, caption, credit or car tags. At least
 * one field.
 */
export const UpdatePhotoSchema = v.pipe(
  v.strictObject({
    status: v.optional(
      v.picklist(['approved', 'hidden', 'rejected'], 'Choose approved, hidden or rejected'),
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
    participantIds: v.optional(
      v.pipe(
        v.array(EntryIdSchema, 'Choose entries'),
        v.maxLength(UPLOAD_LIMITS.cars, `Tag at most ${UPLOAD_LIMITS.cars} cars`),
      ),
    ),
  }),
  v.check((body) => Object.keys(body).length > 0, 'Change at least one thing'),
);

/** Approve several waiting photos at once (P13.5). */
export const ApprovePhotosSchema = v.strictObject({
  photoIds: v.pipe(
    v.array(PhotoIdSchema, 'Choose photos'),
    v.minLength(1, 'Choose at least one photo'),
    v.maxLength(500, 'Choose at most 500 photos'),
  ),
});

/** "Block this uploader" (P13.5): the photo whose session and device are blocked. */
export const BlockUploaderSchema = v.strictObject({ photoId: PhotoIdSchema });

/**
 * Start a car photo from a member's page (Chris, 2026-12-16): the record only. The display copy
 * and thumbnail follow with `PUT /photos/:id/display` and `/thumb`, then
 * `PUT /members/:id/car-photo` puts it on the car. A saved car photo has no original.
 */
export const StartMemberCarPhotoSchema = v.strictObject({ takenAt: TakenAtSchema });

const CarText = (/** @type {number} */ max) =>
  v.optional(
    v.pipe(v.string('Enter text'), v.trim(), v.maxLength(max, `Use at most ${max} characters`)),
    '',
  );

/**
 * Put a finished photo on one of the member's cars, named by what the page showed (year, make,
 * model and color, ignoring case), so a car changed meanwhile on another screen isn't given it.
 */
export const SetMemberCarPhotoSchema = v.strictObject({
  photoId: PhotoIdSchema,
  car: v.strictObject({
    year: v.optional(
      v.nullable(v.pipe(v.number('Enter the year'), v.integer('Enter the year'))),
      null,
    ),
    make: CarText(60),
    model: CarText(60),
    color: CarText(60),
  }),
});
