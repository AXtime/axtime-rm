// SPDX-License-Identifier: AGPL-3.0-only

// Sample photos for the demo club (services/demo.js): a car photo for each body style and colour
// the demo drivers have, and event photos (cars on course, the grid, timing). They are made-up
// pictures drawn by tools/demo-photos, with no people and no number plates, released as CC0
// (server/src/assets/demo-photos/CREDITS.md). Each comes as the two copies RM serves, a display
// copy and a thumbnail, already made, because RM never decodes pixels.

/** The credit every demo photo shows. */
export const DEMO_PHOTO_CREDIT = 'AXti.me demo (made-up picture)';

/** The body style drawn for each demo car model; a model not here has no car photo. */
export const DEMO_CAR_STYLES = Object.freeze(
  /** @type {Record<string, 'roadster' | 'coupe' | 'hatch' | 'sedan'>} */ ({
    'MX-5': 'roadster',
    Miata: 'roadster',
    'MX-5 Turbo': 'roadster',
    S2000: 'roadster',
    Corvette: 'coupe',
    '911 Carrera S': 'coupe',
    Cayman: 'coupe',
    M2: 'coupe',
    'Mustang GT': 'coupe',
    Mustang: 'coupe',
    Z: 'coupe',
    GR86: 'coupe',
    BRZ: 'coupe',
    'Camaro SS': 'coupe',
    Camaro: 'coupe',
    CRX: 'coupe',
    GTI: 'hatch',
    'Cooper S': 'hatch',
    Fit: 'hatch',
    Yaris: 'hatch',
    'Focus ST': 'hatch',
    'Golf R': 'hatch',
    'Civic Type R': 'hatch',
    'Ioniq 5 N': 'hatch',
    'Civic Si': 'sedan',
    'Elantra N': 'sedan',
    WRX: 'sedan',
    STI: 'sedan',
    M3: 'sedan',
    'Model 3 Performance': 'sedan',
    Camry: 'sedan',
  }),
);

/** The colours drawn (every colour a demo car can have). */
const DRAWN_COLORS = new Set([
  'Red',
  'Blue',
  'White',
  'Black',
  'Silver',
  'Gray',
  'Yellow',
  'Green',
  'Orange',
]);

/**
 * The car photo for a demo car: the asset's name without the copy suffix, or null when there is
 * none (a pickup or a van, or a colour that isn't drawn).
 * @param {{ model: string, color: string }} car
 * @returns {string | null}
 */
export function demoCarPhotoName({ model, color }) {
  const style = Object.hasOwn(DEMO_CAR_STYLES, model) ? DEMO_CAR_STYLES[model] : undefined;
  if (!style || !DRAWN_COLORS.has(color)) return null;
  return `car-${style}-${color.toLowerCase()}`;
}

/**
 * @typedef {object} DemoEventPhoto
 * @property {string} name The asset's name without the copy suffix.
 * @property {string} caption
 * @property {{ model: string, color: string } | null} car The car in the photo, as a demo car
 *   that looks like it (its style and colour), so the photo can be tagged with a driver of such
 *   a car; null for a photo of no one car.
 */

/**
 * A car of each drawn style, to describe which car a photo shows.
 * @param {'roadster' | 'coupe' | 'hatch' | 'sedan'} style
 * @param {string} color
 */
const shows = (style, color) => ({
  model: { roadster: 'MX-5', coupe: 'GR86', hatch: 'GTI', sedan: 'WRX' }[style],
  color,
});

/** @type {readonly DemoEventPhoto[]} */
export const DEMO_EVENT_PHOTOS = Object.freeze([
  { name: 'event-action-01', caption: 'Through the slalom', car: shows('coupe', 'Red') },
  {
    name: 'event-action-02',
    caption: 'Turning in at the third cone',
    car: shows('roadster', 'Blue'),
  },
  { name: 'event-action-03', caption: 'Through the slalom', car: shows('hatch', 'White') },
  { name: 'event-action-04', caption: 'Setting up for the gate', car: shows('sedan', 'Black') },
  {
    name: 'event-action-05',
    caption: 'A clean pass through the slalom',
    car: shows('roadster', 'Yellow'),
  },
  { name: 'event-action-06', caption: 'Through the slalom', car: shows('hatch', 'Green') },
  {
    name: 'event-action-07',
    caption: 'Turning in at the third cone',
    car: shows('coupe', 'Silver'),
  },
  { name: 'event-action-08', caption: 'Setting up for the gate', car: shows('sedan', 'Orange') },
  { name: 'event-action-09', caption: 'Through the slalom', car: shows('hatch', 'Red') },
  {
    name: 'event-action-10',
    caption: 'A clean pass through the slalom',
    car: shows('coupe', 'Gray'),
  },
  {
    name: 'event-action-11',
    caption: 'Turning in at the third cone',
    car: shows('roadster', 'White'),
  },
  { name: 'event-action-12', caption: 'Through the slalom', car: shows('sedan', 'Blue') },
  { name: 'event-start', caption: 'Staged at the start', car: shows('roadster', 'Red') },
  { name: 'event-course', caption: 'Round the sweeper', car: shows('coupe', 'Blue') },
  { name: 'event-finish', caption: 'Across the finish', car: shows('sedan', 'Green') },
  { name: 'event-grid', caption: 'The grid between heats', car: null },
  { name: 'event-timing', caption: 'Timing and scoring', car: null },
  { name: 'event-cones', caption: 'Spare cones by the course', car: null },
]);

/**
 * Picks an event's photos: photos of a car go to the event only when one of its entries drives
 * a car like it, and are tagged with that entry; then photos of no one car fill up to `count`
 * (at most two of them, so most photos are of cars).
 * @param {() => number} rng
 * @param {readonly { id: number, model: string, color: string }[]} entries
 * @param {number} count
 * @returns {{ photo: DemoEventPhoto, participantIds: number[] }[]}
 */
export function planDemoEventPhotos(rng, entries, count) {
  /** @type {Map<string, number[]>} */
  const byLook = new Map();
  for (const e of entries) {
    const look = demoCarPhotoName(e);
    if (look) byLook.set(look, [...(byLook.get(look) ?? []), e.id]);
  }
  const order = [...DEMO_EVENT_PHOTOS]
    .map((photo) => ({ photo, key: rng() }))
    .sort((a, b) => a.key - b.key)
    .map((p) => p.photo);
  /** @type {{ photo: DemoEventPhoto, participantIds: number[] }[]} */
  const picked = [];
  const scenes = order.filter((p) => p.car === null).slice(0, 2);
  for (const photo of order) {
    if (picked.length >= count - Math.min(scenes.length, count)) break;
    if (photo.car === null) continue;
    const drivers = byLook.get(/** @type {string} */ (demoCarPhotoName(photo.car)));
    if (!drivers) continue;
    picked.push({ photo, participantIds: [drivers[Math.floor(rng() * drivers.length)]] });
  }
  for (const photo of scenes) {
    if (picked.length >= count) break;
    picked.push({ photo, participantIds: [] });
  }
  return picked;
}
