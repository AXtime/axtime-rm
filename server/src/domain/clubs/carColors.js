// SPDX-License-Identifier: AGPL-3.0-only

/**
 * @typedef {object} CarColor
 * @property {string} name What volunteers read, e.g. "Red".
 * @property {string} hex The swatch shown beside the name, '#rrggbb'.
 */

/**
 * The car colors a club starts with. Plain names a volunteer can call out across a paddock; a club
 * admin can rename, add or remove them on Club settings.
 * @type {readonly CarColor[]}
 */
export const DEFAULT_CAR_COLORS = Object.freeze([
  { name: 'White', hex: '#f5f5f5' },
  { name: 'Black', hex: '#111111' },
  { name: 'Silver', hex: '#c0c4c8' },
  { name: 'Gray', hex: '#7a7f87' },
  { name: 'Red', hex: '#c62828' },
  { name: 'Blue', hex: '#1e5bd6' },
  { name: 'Green', hex: '#2e7d32' },
  { name: 'Yellow', hex: '#f5c518' },
  { name: 'Orange', hex: '#ef6c00' },
  { name: 'Purple', hex: '#6a1b9a' },
  { name: 'Brown', hex: '#6d4c41' },
  { name: 'Tan', hex: '#d2b48c' },
  { name: 'Gold', hex: '#c9a227' },
]);

/** The most colors a club may list. */
export const MAX_CAR_COLORS = 40;

/** The longest color name. */
export const MAX_CAR_COLOR_NAME = 30;

const HEX = /^#[0-9a-f]{6}$/;

/** Spellings that mean the same color, so "grey" finds "Gray". */
const ALIASES = /** @type {Record<string, string>} */ ({ grey: 'gray', gray: 'grey' });

/** @param {string} text */
const keyOf = (text) => text.trim().replace(/\s+/g, ' ').toLowerCase();

/** @param {unknown} c @returns {c is CarColor} */
const isCarColor = (c) =>
  typeof c === 'object' &&
  c !== null &&
  typeof (/** @type {CarColor} */ (c).name) === 'string' &&
  typeof (/** @type {CarColor} */ (c).hex) === 'string' &&
  HEX.test(/** @type {CarColor} */ (c).hex);

/**
 * A club's car colors: its own list from club settings, or the standard list when it has none.
 * @param {{ settings: Record<string, unknown> }} club
 * @returns {CarColor[]}
 */
export function carColorsOf(club) {
  const own = club.settings.carColors;
  return Array.isArray(own) && own.length > 0 && own.every(isCarColor)
    ? own.map((c) => ({ name: c.name, hex: c.hex }))
    : DEFAULT_CAR_COLORS.map((c) => ({ ...c }));
}

/**
 * Tidy a color list from the settings page: trims names, lowercases hex, drops blank names and
 * repeats (ignoring case), keeps the order.
 * @param {readonly CarColor[]} list
 * @returns {CarColor[]}
 */
export function normalizeCarColors(list) {
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {CarColor[]} */
  const out = [];
  for (const c of list) {
    const name = c.name.trim().replace(/\s+/g, ' ');
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push({ name, hex: c.hex.toLowerCase() });
  }
  return out;
}

/**
 * The club's color a typed or imported car color means, matching case and spacing loosely
 * ("  red " and "RED" find "Red", "grey" finds "Gray"). Colors typed before the club had a list,
 * or brought in by an import, are kept as they are; this is how screens still show a swatch.
 * @param {string | null | undefined} text
 * @param {readonly CarColor[]} colors
 * @returns {CarColor | null}
 */
export function findCarColor(text, colors) {
  if (!text) return null;
  const key = keyOf(text);
  if (!key) return null;
  const alias = ALIASES[key];
  return (
    colors.find((c) => keyOf(c.name) === key) ??
    (alias ? colors.find((c) => keyOf(c.name) === alias) : undefined) ??
    null
  );
}
