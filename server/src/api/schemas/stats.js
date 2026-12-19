// SPDX-License-Identifier: AGPL-3.0-only
import * as v from 'valibot';

// Query string of the club stats page (phase-18 P18.3): the last 12 months (the default), a
// season, or a season and another to compare.

const Year = (/** @type {string} */ message) =>
  v.pipe(v.string(message), v.regex(/^\d{4}$/, message), v.toNumber());

export const ClubStatsQuerySchema = v.pipe(
  v.strictObject(
    {
      range: v.optional(v.picklist(['12m'], 'Use range=12m, or choose a season')),
      season: v.optional(Year('Choose a season (a year)')),
      compare: v.optional(Year('Choose a season to compare (a year)')),
    },
    'Use range, or season and compare, only',
  ),
  v.check((q) => !(q.range && q.season !== undefined), 'Use range or season, not both'),
  v.check((q) => q.compare === undefined || q.season !== undefined, 'Choose a season to compare'),
  v.check(
    (q) => q.compare === undefined || q.compare !== q.season,
    'Compare two different seasons',
  ),
);
