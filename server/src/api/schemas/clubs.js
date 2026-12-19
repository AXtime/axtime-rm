// SPDX-License-Identifier: AGPL-3.0-only
import * as v from 'valibot';
import { MAX_CAR_COLOR_NAME, MAX_CAR_COLORS } from '../../domain/clubs/carColors.js';
import { PHOTO_SETTING_CHOICES } from '../../domain/photos/settings.js';
import { MAX_STATIONS } from '../../domain/workers/stations.js';
import { ClubShortNameSchema } from './auth.js';
import { QueueCheckSchema } from './events.js';

const ClubNameSchema = v.pipe(
  v.string('Enter the club name'),
  v.trim(),
  v.minLength(2, 'Enter the club name'),
  v.maxLength(100, 'Use at most 100 characters'),
);

// Integer milliseconds (AGENTS.md rule 3). Up to 10 s covers every penalty clubs use.
const ConePenaltySchema = v.pipe(
  v.number('Enter the penalty in milliseconds'),
  v.integer('Use whole milliseconds'),
  v.minValue(0, 'Can’t be negative'),
  v.maxValue(10_000, 'Use at most 10 seconds'),
);

const Flag = v.boolean('Must be true or false');

// Worker stations (phase-03 P3.7). Tidied by normalizeStations after parsing; an empty list means
// "use the standard list".
const StationsSchema = v.pipe(
  v.array(
    v.pipe(v.string('Must be text'), v.maxLength(40, 'Use at most 40 characters per station')),
    'Must be a list of stations',
  ),
  v.maxLength(MAX_STATIONS, `Use at most ${MAX_STATIONS} stations`),
);

// Car colors (the list car color pickers offer). Tidied by normalizeCarColors after parsing; an
// empty list means "use the standard list".
const CarColorsSchema = v.pipe(
  v.array(
    v.strictObject(
      {
        name: v.pipe(
          v.string('Must be text'),
          v.maxLength(MAX_CAR_COLOR_NAME, `Use at most ${MAX_CAR_COLOR_NAME} characters per color`),
        ),
        hex: v.pipe(
          v.string('Must be text'),
          v.regex(/^#[0-9a-fA-F]{6}$/, 'Use a color like #c62828'),
        ),
      },
      'Unknown color field',
    ),
    'Must be a list of colors',
  ),
  v.maxLength(MAX_CAR_COLORS, `Use at most ${MAX_CAR_COLORS} colors`),
);

// Photo settings (phase-13 P13.1): any of them, the rest keep their value.
const PhotoSettingsSchema = v.strictObject(
  {
    enabled: v.optional(Flag),
    showOnScreens: v.optional(Flag),
    uploads: v.optional(v.picklist(PHOTO_SETTING_CHOICES.uploads, 'Choose who can upload')),
    requireApproval: v.optional(Flag),
    autoApproveVolunteers: v.optional(Flag),
    liveEvent: v.optional(Flag),
    liveVehicle: v.optional(Flag),
    sendToLive: v.optional(
      v.picklist(PHOTO_SETTING_CHOICES.sendToLive, 'Choose when photos go to live'),
    ),
    keepOriginals: v.optional(
      v.picklist(PHOTO_SETTING_CHOICES.keepOriginals, 'Choose how long originals stay'),
    ),
  },
  'Unknown photo setting',
);

export const CreateClubSchema = v.object({
  name: ClubNameSchema,
  shortName: ClubShortNameSchema,
  defaultConePenaltyMs: v.optional(ConePenaltySchema, 2000),
  uniqueNumberPerClass: v.optional(Flag, false),
});

export const UpdateClubSchema = v.pipe(
  v.object({
    name: v.optional(ClubNameSchema),
    shortName: v.optional(ClubShortNameSchema),
    defaultConePenaltyMs: v.optional(ConePenaltySchema),
    uniqueNumberPerClass: v.optional(Flag),
    workerStations: v.optional(StationsSchema),
    carColors: v.optional(CarColorsSchema),
    photos: v.optional(PhotoSettingsSchema),
    queueCheck: v.optional(QueueCheckSchema),
    recordEventDays: v.optional(Flag),
    shareStatsOnLive: v.optional(Flag),
  }),
  v.check((body) => Object.values(body).some((value) => value !== undefined), 'Nothing to change'),
);
