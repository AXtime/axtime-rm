// SPDX-License-Identifier: AGPL-3.0-only

// A club's photo settings (phase-13 P13.1; Chris, 2026-12-12). Stored in the club's settings as
// `photos`; anything missing or unreadable takes its default, so an older club or a hand-edited
// value never breaks a screen.

/**
 * @typedef {object} PhotoSettings
 * @property {boolean} enabled Every photo feature on or off.
 * @property {boolean} showOnScreens Car photos show on the event-day screens (Car Queuer, Time
 *   Keeper, Cone Counter, check-in list), to help volunteers spot a car. The desks that take car
 *   photos still show them.
 * @property {'anyone' | 'pin'} uploads Who may upload event photos without a role.
 * @property {boolean} requireApproval Uploads from people without a role wait for approval.
 * @property {boolean} autoApproveVolunteers Signed-in volunteers' event photos skip approval.
 * @property {boolean} liveEvent Approved event photos go to live.axti.me.
 * @property {boolean} liveVehicle Car photos go to live.axti.me.
 * @property {'idle' | 'after-event' | 'never'} sendToLive When photo files are sent.
 * @property {'until-live' | 'always'} keepOriginals Whether local originals go once on live.
 */

/** @type {Readonly<PhotoSettings>} */
export const DEFAULT_PHOTO_SETTINGS = Object.freeze({
  enabled: false,
  showOnScreens: true,
  uploads: 'anyone',
  requireApproval: true,
  autoApproveVolunteers: true,
  liveEvent: true,
  liveVehicle: false,
  sendToLive: 'idle',
  keepOriginals: 'until-live',
});

/** Allowed values of the settings that are a choice. */
export const PHOTO_SETTING_CHOICES = Object.freeze({
  uploads: /** @type {readonly ['anyone', 'pin']} */ (Object.freeze(['anyone', 'pin'])),
  sendToLive: /** @type {readonly ['idle', 'after-event', 'never']} */ (
    Object.freeze(['idle', 'after-event', 'never'])
  ),
  keepOriginals: /** @type {readonly ['until-live', 'always']} */ (
    Object.freeze(['until-live', 'always'])
  ),
});

/**
 * @template {string} T
 * @param {readonly T[]} choices
 * @param {unknown} value
 * @returns {value is T}
 */
const isOneOf = (choices, value) => /** @type {readonly unknown[]} */ (choices).includes(value);

const FLAGS = /** @type {const} */ ([
  'enabled',
  'showOnScreens',
  'requireApproval',
  'autoApproveVolunteers',
  'liveEvent',
  'liveVehicle',
]);

/**
 * Reads photo settings from a stored value, filling in defaults.
 * @param {unknown} stored The club's `settings.photos`, whatever it holds.
 * @returns {PhotoSettings}
 */
export function readPhotoSettings(stored) {
  /** @type {PhotoSettings} */
  const out = { ...DEFAULT_PHOTO_SETTINGS };
  if (!stored || typeof stored !== 'object') return out;
  const value = /** @type {Record<string, unknown>} */ (stored);
  for (const key of FLAGS) {
    if (typeof value[key] === 'boolean') out[key] = value[key];
  }
  if (isOneOf(PHOTO_SETTING_CHOICES.uploads, value.uploads)) out.uploads = value.uploads;
  if (isOneOf(PHOTO_SETTING_CHOICES.sendToLive, value.sendToLive)) {
    out.sendToLive = value.sendToLive;
  }
  if (isOneOf(PHOTO_SETTING_CHOICES.keepOriginals, value.keepOriginals)) {
    out.keepOriginals = value.keepOriginals;
  }
  return out;
}

/**
 * A club's photo settings.
 * @param {{ settings: Record<string, unknown> }} club
 * @returns {PhotoSettings}
 */
export const photoSettingsOf = (club) => readPhotoSettings(club.settings.photos);

/**
 * Applies a partial change to stored settings; keys left undefined keep their value.
 * @param {unknown} stored
 * @param {Partial<PhotoSettings>} changes
 * @returns {PhotoSettings}
 */
export function changePhotoSettings(stored, changes) {
  const current = readPhotoSettings(stored);
  /** @type {Record<string, unknown>} */
  const merged = { ...current };
  for (const [key, value] of Object.entries(changes)) {
    if (value !== undefined) merged[key] = value;
  }
  return readPhotoSettings(merged);
}

/** Sizes the server accepts for each copy (conversion/phase-13-photos.md, "What RM checks"). */
export const PHOTO_LIMITS = Object.freeze({
  display: Object.freeze({ maxDimension: 2048, maxBytes: 2 * 1024 * 1024 }),
  thumb: Object.freeze({ maxDimension: 480, maxBytes: 200 * 1024 }),
  original: Object.freeze({ maxDimension: 12000, maxBytes: 30 * 1024 * 1024 }),
});

/** Free disk space below which RM takes no more event photos (car photos still work). */
export const MIN_FREE_BYTES_FOR_EVENT_PHOTOS = 2 * 1024 * 1024 * 1024;
