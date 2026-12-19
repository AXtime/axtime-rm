// SPDX-License-Identifier: AGPL-3.0-only

// Words and numbers for the club stats page (phase-18 P18.4). Kept out of the view so they can
// be tested without a browser.

/** @typedef {'12m' | 'season' | 'compare'} RangeMode */

/**
 * The page's range from its address: `?season=2026`, `?season=2026&compare=2025`, else 12 months.
 * @param {Record<string, unknown>} query
 * @returns {{ mode: RangeMode, season: number | null, compare: number | null }}
 */
export function rangeFromQuery(query) {
  const year = (/** @type {unknown} */ v) =>
    typeof v === 'string' && /^\d{4}$/.test(v) ? Number(v) : null;
  const season = year(query.season);
  const compare = season === null ? null : year(query.compare);
  if (season === null) return { mode: '12m', season: null, compare: null };
  if (compare === null || compare === season) return { mode: 'season', season, compare: null };
  return { mode: 'compare', season, compare };
}

/**
 * The address query for a range (the reverse of rangeFromQuery).
 * @param {{ mode: RangeMode, season: number | null, compare: number | null }} range
 * @returns {Record<string, string>}
 */
export function queryFromRange({ mode, season, compare }) {
  if (mode === '12m' || season === null) return {};
  if (mode === 'compare' && compare !== null) {
    return { season: String(season), compare: String(compare) };
  }
  return { season: String(season) };
}

/**
 * The change from one number to another as text: "▲ 12%", "▼ 3%", "No change"; "New" when there
 * was nothing before.
 * @param {number} now
 * @param {number} before
 */
export function changeText(now, before) {
  if (now === before) return 'No change';
  if (before === 0) return 'New';
  const pct = Math.round((Math.abs(now - before) * 100) / before);
  return `${now > before ? '▲' : '▼'} ${pct}%`;
}

/**
 * A class's change in entries: "+5", "−2", "0".
 * @param {number} change
 */
export const signedText = (change) =>
  change > 0 ? `+${change}` : change < 0 ? `−${Math.abs(change)}` : '0';

/**
 * A date as "Mar 1, 2026" (dates are YYYY-MM-DD, read as local days).
 * @param {string} date
 */
export function shortDate(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/**
 * What the page is about, in words: "Last 12 months (Dec 20, 2025 to Dec 19, 2026)", "2026
 * season", "2026 season against 2025".
 * @param {{ kind: '12m' | 'season', season: number | null, from: string, to: string }} range
 * @param {number | null} compare
 */
export function rangeTitle(range, compare) {
  if (range.kind === '12m') {
    return `Last 12 months (${shortDate(range.from)} to ${shortDate(range.to)})`;
  }
  return compare != null ? `${range.season} season against ${compare}` : `${range.season} season`;
}

/**
 * What the classes' "before" column holds.
 * @param {{ kind: '12m' | 'season', season: number | null }} range
 */
export const beforeLabel = (range) =>
  range.kind === '12m' ? '12 months before' : `${Number(range.season) - 1}`;
