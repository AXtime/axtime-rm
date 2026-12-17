// SPDX-License-Identifier: AGPL-3.0-only
import * as v from 'valibot';

// Query strings of the Activity page (phase-17 P17.1). Query values arrive as text.

/** @param {string} message */
const id = (message) =>
  v.optional(v.pipe(v.string(), v.toNumber(message), v.integer(message), v.minValue(1, message)));

/** @param {string} message */
const ms = (message) =>
  v.optional(v.pipe(v.string(), v.toNumber(message), v.integer(message), v.minValue(0, message)));

const flag = v.optional(
  v.pipe(
    v.picklist(['1', '0', 'true', 'false'], 'Use 1 or 0'),
    v.transform((value) => value === '1' || value === 'true'),
  ),
  '0',
);

const filterFields = {
  eventId: id('Choose an event'),
  who: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(60, 'Use at most 60 characters'))),
  app: v.optional(
    v.pipe(v.string(), v.regex(/^[a-z][a-z0-9-]{0,19}$/, 'Choose an app from the list')),
  ),
  errorsOnly: flag,
  from: ms('Choose a start time'),
  to: ms('Choose an end time'),
};

export const ActivityQuerySchema = v.strictObject(
  {
    ...filterFields,
    beforeAt: ms('Not a page of the log'),
    beforeId: id('Not a page of the log'),
    limit: v.optional(
      v.pipe(
        v.string(),
        v.toNumber('Choose how many lines'),
        v.integer('Choose how many lines'),
        v.minValue(1, 'Choose how many lines'),
        v.maxValue(500, 'At most 500 lines at once'),
      ),
      '100',
    ),
  },
  'Unknown filter',
);

export const ActivityCsvQuerySchema = v.strictObject(
  { ...filterFields, ip: flag },
  'Unknown filter',
);
