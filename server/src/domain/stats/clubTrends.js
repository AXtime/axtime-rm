// SPDX-License-Identifier: AGPL-3.0-only

// The club stats page (phase-18 P18.3): attendance, new and returning drivers, classes, sites and
// a season against another, over the last 12 months or a season. Pure: the range comes from a
// `today` argument, and the rows from the stats repo.

import { driverKeys, median, nameKey } from './eventReport.js';

/** First-timers from the last this many days have had no chance to come back yet. */
export const COME_BACK_DAYS = 60;
/** How many drivers the top attenders list shows. */
export const TOP_DRIVERS = 10;
/** Events-attended buckets: [label, fewest, most]. */
export const ATTENDANCE_BUCKETS = /** @type {const} */ ([
  ['1', 1, 1],
  ['2–3', 2, 3],
  ['4–6', 4, 6],
  ['7+', 7, Number.POSITIVE_INFINITY],
]);

/**
 * @typedef {ReturnType<typeof import('./eventReport.js').runTotals>} RunTotals
 *
 * @typedef {object} ClubEvent One of the club's events, with its run numbers when it is needed.
 * @property {number} id
 * @property {string} name
 * @property {string} date YYYY-MM-DD
 * @property {number} seasonYear
 * @property {string} location
 * @property {string} courseDesigner
 * @property {boolean} hasRuns At least one finished run; events without are left out.
 * @property {(RunTotals & { ttod: { participantId: number, ms: number } | null }) | null} summary
 *   Filled in for the events in the range (and the compare season); null for the rest.
 *
 * @typedef {object} ClubEntry An entry at one of the club's events (placeholders left out).
 * @property {number} id
 * @property {number} eventId
 * @property {number | null} memberId
 * @property {string} firstName
 * @property {string} lastName
 * @property {string} carNumber
 * @property {string} className
 * @property {boolean} ran Has a finished run.
 *
 * @typedef {{ kind: '12m' } | { kind: 'season', season: number, compare: number | null }} RangeQuery
 *
 * @typedef {object} Range
 * @property {'12m' | 'season'} kind
 * @property {number | null} season
 * @property {string} from First day, YYYY-MM-DD.
 * @property {string} to Last day.
 * @property {(e: Omit<ClubEvent, 'summary'>) => boolean} has The range's events.
 * @property {(e: Omit<ClubEvent, 'summary'>) => boolean} before The same length of time before
 *   (classes).
 */

/** @param {string} date @returns {[number, number, number]} */
const parts = (date) => {
  const [y, m, d] = date.split('-').map(Number);
  return [y, m, d];
};

/** @param {number} y @param {number} m @param {number} d Day may overflow; Date carries it. */
const iso = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);

/**
 * The date a number of days away.
 * @param {string} date
 * @param {number} days
 */
export function addDays(date, days) {
  const [y, m, d] = parts(date);
  return iso(y, m, d + days);
}

/**
 * The same day a number of years away; 29 February becomes 28 February in a short year.
 * @param {string} date
 * @param {number} years
 */
export function addYears(date, years) {
  const [y, m, d] = parts(date);
  const last = new Date(Date.UTC(y + years, m, 0)).getUTCDate();
  return iso(y + years, m, Math.min(d, last));
}

/**
 * Which events a query covers.
 * @param {string} today YYYY-MM-DD
 * @param {RangeQuery} query
 * @returns {Range}
 */
export function rangeOf(today, query) {
  if (query.kind === 'season') {
    const year = query.season;
    return {
      kind: 'season',
      season: year,
      from: `${year}-01-01`,
      to: `${year}-12-31`,
      has: (e) => e.hasRuns && e.seasonYear === year,
      before: (e) => e.hasRuns && e.seasonYear === year - 1,
    };
  }
  const from = addDays(addYears(today, -1), 1);
  const beforeFrom = addYears(from, -1);
  return {
    kind: '12m',
    season: null,
    from,
    to: today,
    has: (e) => e.hasRuns && e.date >= from && e.date <= today,
    before: (e) => e.hasRuns && e.date >= beforeFrom && e.date < from,
  };
}

/**
 * The events a query needs run numbers for: the range's and, to compare, the other season's.
 * @template {Omit<ClubEvent, 'summary'>} E
 * @param {readonly E[]} events
 * @param {string} today
 * @param {RangeQuery} query
 * @returns {E[]}
 */
export function eventsNeeded(events, today, query) {
  const range = rangeOf(today, query);
  const other = query.kind === 'season' ? query.compare : null;
  return events.filter((e) => range.has(e) || (e.hasRuns && e.seasonYear === other));
}

/**
 * @template {{ date: string, id: number }} T
 * @param {readonly T[]} list
 * @returns {T[]}
 */
const byDate = (list) => [...list].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);

/** @param {number} n @param {number} d One decimal, 0 when there is nothing to divide by. */
const ratio = (n, d) => (d > 0 ? Math.round((n * 10) / d) / 10 : 0);

/**
 * Drivers across the whole club, for counting them once over many events: a member link, or a
 * name for entries never linked. An unlinked entry whose name matches a linked one counts as that
 * member (decision 3); when two members share the name, the one who entered first.
 * @param {readonly ClubEntry[]} entries In date order.
 * @returns {(e: ClubEntry) => string}
 */
function clubDriverKeys(entries) {
  /** @type {Map<string, number>} */
  const memberByName = new Map();
  for (const e of entries) {
    const name = nameKey(e);
    if (e.memberId != null && !memberByName.has(name)) memberByName.set(name, e.memberId);
  }
  // Worked out once per entry: the page asks for each key many times.
  /** @type {Map<number, string>} */
  const keys = new Map();
  for (const e of entries) {
    const name = nameKey(e);
    const member = e.memberId ?? memberByName.get(name);
    keys.set(e.id, member != null ? `m${member}` : `n${name}`);
  }
  return (e) => /** @type {string} */ (keys.get(e.id));
}

/**
 * Each event's first-timers by the event page's own rule (eventReport `people`), so both pages
 * name the same drivers: a linked entry is new when its member and its name (unlinked) have no
 * earlier entry; an unlinked one when its name has none. Every entry counts as having been there,
 * no-shows too, as on the event page.
 * @param {readonly ClubEvent[]} dated
 * @param {Map<number, ClubEntry[]>} entriesOf
 * @returns {Map<number, ClubEntry[]>} One entry per new driver.
 */
function firstTimersByEvent(dated, entriesOf) {
  /** @type {Set<number>} */
  const members = new Set();
  /** @type {Set<string>} */
  const names = new Set();
  /** @type {Set<string>} */
  const unlinkedNames = new Set();
  /** @type {Map<number, ClubEntry[]>} */
  const out = new Map();
  for (const ev of dated) {
    const list = entriesOf.get(ev.id) ?? [];
    const keyOf = driverKeys(list);
    /** @type {Set<string>} */
    const seen = new Set();
    /** @param {ClubEntry} e */
    const isNew = (e) =>
      e.memberId != null
        ? !members.has(e.memberId) && !unlinkedNames.has(nameKey(e))
        : !names.has(nameKey(e));
    // As on the event page: a driver is new only if none of their entries here was seen before.
    /** @type {Map<string, boolean>} */
    const newDriver = new Map();
    for (const e of list) newDriver.set(keyOf(e), (newDriver.get(keyOf(e)) ?? true) && isNew(e));
    out.set(
      ev.id,
      list.filter((e) => {
        const key = keyOf(e);
        if (seen.has(key) || !newDriver.get(key)) return false;
        seen.add(key);
        return true;
      }),
    );
    for (const e of list) {
      names.add(nameKey(e));
      if (e.memberId != null) members.add(e.memberId);
      else unlinkedNames.add(nameKey(e));
    }
  }
  return out;
}

/**
 * The club stats page.
 * @param {{ today: string, query: RangeQuery, events: readonly ClubEvent[],
 *   entries: readonly ClubEntry[] }} input
 */
export function clubTrends({ today, query, events, entries }) {
  const range = rangeOf(today, query);
  const dated = byDate(events);
  /** @type {Map<number, ClubEvent>} */
  const eventById = new Map(dated.map((e) => [e.id, e]));
  /** @type {Map<number, number>} Position in date order. */
  const position = new Map(dated.map((e, i) => [e.id, i]));
  const inOrder = entries
    .filter((e) => eventById.has(e.eventId))
    .sort(
      (a, b) =>
        /** @type {number} */ (position.get(a.eventId)) -
          /** @type {number} */ (position.get(b.eventId)) || a.id - b.id,
    );
  const keyOf = clubDriverKeys(inOrder);
  /** @type {Map<number, ClubEntry[]>} */
  const entriesOf = new Map();
  for (const e of inOrder) {
    const list = entriesOf.get(e.eventId) ?? [];
    list.push(e);
    entriesOf.set(e.eventId, list);
  }
  const newAt = firstTimersByEvent(dated, entriesOf);

  /** @param {(e: ClubEvent) => boolean} has */
  const section = (has) => {
    const list = dated.filter(has);
    const rows = list.map((ev, i) =>
      eventRow(ev, i + 1, entriesOf.get(ev.id) ?? [], keyOf, newAt.get(ev.id)?.length ?? 0),
    );
    return { list, rows, totals: totalsOf(rows, list, entriesOf, keyOf) };
  };

  const main = section(range.has);
  const inRange = main.list;
  const rangeEntries = inRange.flatMap((ev) => entriesOf.get(ev.id) ?? []);

  // The events each driver drove at (a finished run), in date order.
  /** @type {Map<string, number[]>} */
  const droveAt = new Map();
  for (const e of inOrder) {
    if (!e.ran) continue;
    const list = droveAt.get(keyOf(e)) ?? [];
    if (list.at(-1) !== e.eventId) list.push(e.eventId);
    droveAt.set(keyOf(e), list);
  }

  // Came back: of the range's first-timers, those who drove at a later event (any later event,
  // even past the range). Those from the last COME_BACK_DAYS before today haven't had the chance
  // yet, so they are left out of the count.
  const cutoff = addDays(today, -COME_BACK_DAYS);
  const firstTimers = inRange.flatMap((ev) =>
    (newAt.get(ev.id) ?? []).map((e) => ({ key: keyOf(e), at: ev })),
  );
  const counted = firstTimers.filter((f) => f.at.date <= cutoff);
  const cameBack = counted.filter((f) => {
    const first = /** @type {number} */ (position.get(f.at.id));
    return (droveAt.get(f.key) ?? []).some((id) => {
      const ev = /** @type {ClubEvent} */ (eventById.get(id));
      return /** @type {number} */ (position.get(id)) > first && ev.date <= today;
    });
  });

  // Events driven at in the range, per driver (an event counts once however many cars); a
  // registration with no runs isn't attending.
  /** @type {Map<string, Set<number>>} */
  const attended = new Map();
  for (const e of rangeEntries) {
    if (!e.ran) continue;
    const set = attended.get(keyOf(e)) ?? new Set();
    set.add(e.eventId);
    attended.set(keyOf(e), set);
  }
  const buckets = ATTENDANCE_BUCKETS.map(([label, low, high]) => ({
    label,
    drivers: [...attended.values()].filter((s) => s.size >= low && s.size <= high).length,
  }));

  return {
    range: { kind: range.kind, season: range.season, from: range.from, to: range.to },
    oldestEventDate: dated.find((e) => e.hasRuns)?.date ?? null,
    seasons: [...new Set(dated.filter((e) => e.hasRuns).map((e) => e.seasonYear))].sort(
      (a, b) => b - a,
    ),
    totals: main.totals,
    events: main.rows,
    retention: {
      firstTimers: firstTimers.length,
      counted: counted.length,
      cameBack: cameBack.length,
      cutoff,
    },
    attendance: buckets,
    classes: classChange(rangeEntries, dated.filter(range.before), entriesOf),
    sites: sites(main.rows),
    topDrivers: topDrivers(attended, rangeEntries, keyOf, eventById),
    compare:
      query.kind === 'season' && query.compare != null
        ? compareSeason(query.compare, section)
        : null,
  };
}

/**
 * @param {number} year
 * @param {(has: (e: ClubEvent) => boolean) => { rows: ReturnType<typeof eventRow>[],
 *   totals: ReturnType<typeof totalsOf> }} section
 */
function compareSeason(year, section) {
  const other = section((e) => e.hasRuns && e.seasonYear === year);
  return { season: year, totals: other.totals, events: other.rows };
}

/**
 * One row of the event table.
 * @param {ClubEvent} ev
 * @param {number} number Its place in the range, from 1 (the compare chart lines events up).
 * @param {readonly ClubEntry[]} list
 * @param {(e: ClubEntry) => string} keyOf
 * @param {number} firstTimers
 */
function eventRow(ev, number, list, keyOf, firstTimers) {
  const drivers = new Set(list.map(keyOf));
  const s = ev.summary;
  const ttodEntry = s?.ttod ? list.find((e) => e.id === s.ttod?.participantId) : undefined;
  const showed = list.filter((e) => e.ran).length;
  return {
    id: ev.id,
    number,
    name: ev.name,
    date: ev.date,
    location: ev.location,
    courseDesigner: ev.courseDesigner,
    entries: list.length,
    drivers: drivers.size,
    showedUp: showed,
    noRuns: list.length - showed,
    firstTimers,
    runs: s?.runs ?? 0,
    driverRuns: s?.driverRuns ?? 0,
    cones: s?.cones ?? 0,
    dnfs: s?.dnfs ?? 0,
    runsPerHour: s?.runsPerHour ?? 0,
    courseTimeMs: s?.courseTimeMs ?? 0,
    ttod:
      s?.ttod && ttodEntry
        ? {
            name: `${ttodEntry.firstName} ${ttodEntry.lastName}`.trim(),
            carNumber: ttodEntry.carNumber,
            className: ttodEntry.className,
            ms: s.ttod.ms,
          }
        : null,
  };
}

/**
 * @param {ReturnType<typeof eventRow>[]} rows
 * @param {readonly ClubEvent[]} list
 * @param {Map<number, ClubEntry[]>} entriesOf
 * @param {(e: ClubEntry) => string} keyOf
 */
function totalsOf(rows, list, entriesOf, keyOf) {
  const sum = (/** @type {(r: ReturnType<typeof eventRow>) => number} */ f) =>
    rows.reduce((n, r) => n + f(r), 0);
  const entries = sum((r) => r.entries);
  const noRuns = sum((r) => r.noRuns);
  const driverRuns = sum((r) => r.driverRuns);
  const cones = sum((r) => r.cones);
  return {
    events: rows.length,
    entries,
    drivers: new Set(list.flatMap((ev) => (entriesOf.get(ev.id) ?? []).map(keyOf))).size,
    averageEntries: ratio(entries, rows.length),
    firstTimers: sum((r) => r.firstTimers),
    showedUp: entries - noRuns,
    noRuns,
    noRunsPercent: ratio(noRuns * 100, entries),
    runs: sum((r) => r.runs),
    cones,
    conesPerRun: driverRuns > 0 ? Math.round((cones * 100) / driverRuns) / 100 : 0,
  };
}

/**
 * Entries per class against the same length of time before, biggest growth first. Classes are
 * matched by name, so a renamed class shows as one gone and one new.
 * @param {readonly ClubEntry[]} rangeEntries
 * @param {readonly ClubEvent[]} beforeEvents
 * @param {Map<number, ClubEntry[]>} entriesOf
 */
function classChange(rangeEntries, beforeEvents, entriesOf) {
  /** @type {Map<string, { name: string, entries: number, before: number }>} */
  const rows = new Map();
  /** @param {string} name */
  const row = (name) => {
    const had = rows.get(name) ?? { name, entries: 0, before: 0 };
    rows.set(name, had);
    return had;
  };
  for (const e of rangeEntries) row(e.className).entries += 1;
  for (const ev of beforeEvents)
    for (const e of entriesOf.get(ev.id) ?? []) row(e.className).before += 1;
  return [...rows.values()]
    .map((r) => ({ ...r, change: r.entries - r.before }))
    .sort((a, b) => b.change - a.change || b.entries - a.entries || a.name.localeCompare(b.name));
}

/**
 * Per site: events, average runs per hour, median course time and cones per run.
 * @param {ReturnType<typeof eventRow>[]} rows
 */
function sites(rows) {
  /** @type {Map<string, ReturnType<typeof eventRow>[]>} */
  const bySite = new Map();
  for (const r of rows) {
    const key = r.location.trim();
    const list = bySite.get(key) ?? [];
    list.push(r);
    bySite.set(key, list);
  }
  return [...bySite]
    .map(([location, list]) => {
      const timed = list.filter((r) => r.runsPerHour > 0);
      const driverRuns = list.reduce((n, r) => n + r.driverRuns, 0);
      const cones = list.reduce((n, r) => n + r.cones, 0);
      return {
        location,
        events: list.length,
        runsPerHour: timed.length
          ? Math.round(timed.reduce((n, r) => n + r.runsPerHour, 0) / timed.length)
          : 0,
        courseTimeMs: median(list.filter((r) => r.courseTimeMs > 0).map((r) => r.courseTimeMs)),
        conesPerRun: driverRuns > 0 ? Math.round((cones * 100) / driverRuns) / 100 : 0,
        eventIds: list.map((r) => r.id),
      };
    })
    .sort((a, b) => b.events - a.events || a.location.localeCompare(b.location));
}

/**
 * The drivers who came to the most of the range's events, named as at their latest entry.
 * @param {Map<string, Set<number>>} attended
 * @param {readonly ClubEntry[]} rangeEntries
 * @param {(e: ClubEntry) => string} keyOf
 * @param {Map<number, ClubEvent>} eventById
 */
function topDrivers(attended, rangeEntries, keyOf, eventById) {
  /** @type {Map<string, ClubEntry>} */
  const latest = new Map();
  for (const e of rangeEntries) {
    const had = latest.get(keyOf(e));
    const date = (/** @type {ClubEntry} */ x) => eventById.get(x.eventId)?.date ?? '';
    if (!had || date(e) > date(had) || (date(e) === date(had) && e.id > had.id)) {
      latest.set(keyOf(e), e);
    }
  }
  return [...attended]
    .map(([key, set]) => {
      const e = /** @type {ClubEntry} */ (latest.get(key));
      return { name: `${e.firstName} ${e.lastName}`.trim(), events: set.size };
    })
    .sort((a, b) => b.events - a.events || a.name.localeCompare(b.name))
    .slice(0, TOP_DRIVERS);
}
