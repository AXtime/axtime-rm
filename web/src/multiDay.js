// SPDX-License-Identifier: AGPL-3.0-only

// Multi-day events on the screens (phase-14): defaults for Add next day, which earlier events a
// day can be linked after, and each entry's entry on the day before.

import { combinedTopTimes } from '../../server/src/domain/scoring/combined.js';
import { formatMs } from './timeKeeper.js';

/** The day after a YYYY-MM-DD date. @param {string} date */
export function nextDate(date) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * What the Add next day form starts with.
 * @param {{ name: string, date: string }} event
 * @param {{ name: string, days: readonly unknown[] } | null} multiDay
 */
export function nextDayDefaults(event, multiDay) {
  const groupName = multiDay?.name ?? event.name;
  const dayNumber = (multiDay?.days.length ?? 1) + 1;
  return {
    multiDayName: groupName,
    name: `${groupName} Day ${dayNumber}`,
    date: nextDate(event.date),
  };
}

/**
 * Events this one can follow as the next day: the same season, an earlier date, and either not a
 * day yet or the last day of their multi-day event. Newest first.
 * @template {{ id: number, seasonId: number, date: string, multiDayId: number | null, dayNumber: number }} E
 * @param {E} event
 * @param {readonly E[]} events The club's events.
 * @returns {E[]}
 */
export function linkCandidates(event, events) {
  /** @type {Map<number, number>} */
  const lastDay = new Map();
  for (const e of events) {
    if (e.multiDayId !== null) {
      lastDay.set(e.multiDayId, Math.max(lastDay.get(e.multiDayId) ?? 0, e.dayNumber));
    }
  }
  return events
    .filter(
      (e) =>
        e.id !== event.id &&
        e.seasonId === event.seasonId &&
        e.date < event.date &&
        (e.multiDayId === null || lastDay.get(e.multiDayId) === e.dayNumber),
    )
    .sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1));
}

/** The class group results place an entry in: its PAX class, else its class without `:`. */
const classGroup = (/** @type {{ className: string, paxClass: string }} */ e) =>
  e.paxClass || e.className.replaceAll(':', '');

/**
 * What registration shows of an entry's entry on the day before: "#17 SS · 46.123", and whether
 * the class group changed (then the combined class result can't place it).
 * @param {{ className: string, paxClass: string }} entry
 * @param {{ carNumber: string, className: string, paxClass: string, bestMs: number } | undefined} previous
 */
export function previousDayLine(entry, previous) {
  if (!previous) return { text: '', changedClass: false };
  const parts = [`#${previous.carNumber}`, previous.className];
  if (previous.bestMs > 0) parts.push(formatMs(previous.bestMs));
  return {
    text: parts.join(' · '),
    changedClass: classGroup(entry) !== classGroup(previous),
  };
}

/**
 * The entries of the day before an entry may be linked to: the ones no other entry of this day
 * is linked to, plus its own. By car number.
 * @template {{ id: number, carNumber: string }} P
 * @param {readonly P[]} previous
 * @param {readonly { id: number, previousDayParticipantId: number | null }[]} entries This day's.
 * @param {number | null} entryId The entry being edited.
 * @returns {P[]}
 */
export function linkOptions(previous, entries, entryId) {
  const taken = new Set(
    entries.flatMap((e) =>
      e.id !== entryId && e.previousDayParticipantId !== null ? [e.previousDayParticipantId] : [],
    ),
  );
  return previous
    .filter((p) => !taken.has(p.id))
    .sort((a, b) => a.carNumber.localeCompare(b.carNumber, undefined, { numeric: true }));
}

/** The combined boards' tabs on the results page of day 2 and later (phase-14 P14.5). */
export const COMBINED_TABS = Object.freeze([
  { key: 'combined', label: 'Combined' },
  { key: 'combined-pax', label: 'Combined PAX' },
  { key: 'combined-class', label: 'Combined class' },
]);

/** @typedef {import('./api/events.js').CombinedLine} CombinedLine */

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** `combinedFlags` bits, as the server sets them. */
export const CHANGED_CLASS = 1;

/**
 * Placed drivers first by place, then the rest: more days with a time first, then time, then car.
 * @param {readonly CombinedLine[]} lines
 * @param {(l: CombinedLine) => number} rankOf
 * @param {(l: CombinedLine) => number} [timeOf]
 */
function byPlace(lines, rankOf, timeOf = (l) => l.combinedMs) {
  return [...lines].sort(
    (a, b) =>
      (rankOf(a) || Number.POSITIVE_INFINITY) - (rankOf(b) || Number.POSITIVE_INFINITY) ||
      b.combinedDays - a.combinedDays ||
      (timeOf(a) || Number.POSITIVE_INFINITY) - (timeOf(b) || Number.POSITIVE_INFINITY) ||
      collator.compare(a.carNumber, b.carNumber),
  );
}

/**
 * The combined overall or PAX board in order.
 * @param {readonly CombinedLine[]} lines
 * @param {'combined' | 'combined-pax'} tab
 */
export const combinedOrder = (lines, tab) =>
  tab === 'combined-pax'
    ? byPlace(
        lines,
        (l) => l.rankCombinedPax,
        (l) => l.combinedPaxMs,
      )
    : byPlace(lines, (l) => l.rankCombinedOverall);

/**
 * The combined class board: a group per class key (PAX class, else class), each in place order. A
 * group of a PAX class is on PAX time, as on a single day.
 * @param {readonly CombinedLine[]} lines
 */
export function combinedClassGroups(lines) {
  /** @type {Map<string, CombinedLine[]>} */
  const groups = new Map();
  for (const l of lines) {
    const key = l.paxClass || l.className.replaceAll(':', '');
    const list = groups.get(key);
    if (list) list.push(l);
    else groups.set(key, [l]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => collator.compare(a, b))
    .map(([key, list]) => {
      const usesPax = list.some((l) => l.paxClass !== '');
      return {
        key,
        usesPax,
        lines: byPlace(
          list,
          (l) => l.rankCombinedClass,
          (l) => (usesPax ? l.combinedPaxMs : l.combinedMs),
        ),
      };
    });
}

/**
 * Whether a combined board has anything to show yet: a time on any day.
 * @param {{ lines: readonly CombinedLine[] } | null} board
 */
export const hasCombinedTimes = (board) => board?.lines.some((l) => l.combinedDays > 0) ?? false;

/**
 * A gap for the combined board: "+1.234", or "" for the leader and unplaced drivers.
 * @param {number} rank
 * @param {number} diffMs
 */
export const combinedGap = (rank, diffMs) => (rank > 1 && diffMs > 0 ? `+${formatMs(diffMs)}` : '');

// ── P14.5b: the rest of the screens ─────────────────────────────────────────────────────────

/**
 * Which day's combined board an event's pages show: its own from day 2 on, day 2's on day 1 (so
 * day 1's rows can say where each driver stands), none off a multi-day event or before day 2
 * exists.
 * @param {{ days: readonly { eventId: number, dayNumber: number }[] } | null} multiDay
 * @param {number | null | undefined} eventId
 * @returns {number | null}
 */
export function boardEventOf(multiDay, eventId) {
  const day = multiDay?.days.find((d) => d.eventId === eventId);
  if (!multiDay || !day) return null;
  if (day.dayNumber > 1) return day.eventId;
  return multiDay.days.find((d) => d.dayNumber === 2)?.eventId ?? null;
}

/**
 * One driver's combined places in words: "Combined: P3 overall · P2 in SS · P5 PAX". Empty when
 * they have no place yet (a day still to run, or missing a day).
 * @param {CombinedLine} l
 * @param {string} [after] The board's day name, when it isn't the page's own day.
 */
export function combinedPlaceText(l, after = '') {
  const parts = [];
  if (l.rankCombinedOverall > 0) parts.push(`P${l.rankCombinedOverall} overall`);
  if (l.rankCombinedClass > 0) {
    parts.push(`P${l.rankCombinedClass} in ${l.paxClass || l.className.replaceAll(':', '')}`);
  }
  if (l.rankCombinedPax > 0) parts.push(`P${l.rankCombinedPax} PAX`);
  if (parts.length === 0) return '';
  return `Combined${after ? ` after ${after}` : ''}: ${parts.join(' · ')}`;
}

/**
 * Each entry of one day with its combined places in words, by that day's entry id, for the
 * results rows ("Combined: P3 …" when a row is open).
 * @param {import('./api/events.js').CombinedBoard | null} board
 * @param {number} dayNumber The page's day (1-based).
 * @returns {Map<number, string>}
 */
export function combinedTexts(board, dayNumber) {
  /** @type {Map<number, string>} */
  const out = new Map();
  if (!board || dayNumber < 1) return out;
  // Until the board's own day has a time, its places are only the earlier days' (and, under
  // "placed after", would read as if that day had been run).
  if (!board.lines.some((l) => (l.dayBestsMs.at(-1) ?? 0) > 0)) return out;
  const boardDay = board.days.at(-1);
  const after = boardDay && boardDay.dayNumber !== dayNumber ? boardDay.name : '';
  for (const l of board.lines) {
    const id = l.dayIds?.[dayNumber - 1];
    if (id == null) continue;
    const text = combinedPlaceText(l, after);
    if (text) out.set(id, text);
  }
  return out;
}

/** The combined top time cards, in the order the screens show them. */
const COMBINED_CARDS = /** @type {const} */ ([
  ['overall', 'combined-ttod', 'Combined top time'],
  ['pax', 'combined-pax', 'Combined PAX top time'],
  ['womens', 'combined-womens', "Combined ladies' top time"],
  ['mens', 'combined-mens', "Combined men's top time"],
]);

/**
 * Combined top time cards (phase-14 P14.5b): fastest combined time and PAX, ladies' and men's,
 * from the placed drivers of the board (as the single-day cards, a driver missing a day can't
 * take one under "listed without a place"). Shaped like the day's TTOD cards.
 * @param {import('./api/events.js').CombinedBoard | null} board
 * @returns {import('./results.js').StatCard[]}
 */
export function combinedCards(board) {
  if (!board) return [];
  const top = combinedTopTimes(
    board.lines.map((l) => ({ ...l, combinedSegments: l.combinedDays })),
    board.lines,
  );
  const byId = new Map(board.lines.map((l) => [l.id, l]));
  return COMBINED_CARDS.flatMap(([field, key, label]) => {
    const t = top[field];
    const driver = t.participantId === null ? undefined : byId.get(Number(t.participantId));
    if (!driver || t.ms <= 0) return [];
    return [
      {
        key,
        label,
        driver: /** @type {import('./results.js').ResultItem} */ (/** @type {unknown} */ (driver)),
        text: formatMs(t.ms),
      },
    ];
  });
}

/**
 * @typedef {{ driver: CombinedLine, place: number, timeMs: number, pointsE3: number }} CombinedPointsRow
 */

/**
 * The Event points page's class boards for a weekend that scores season points once: each class
 * group by combined class place, with the points those places earn (the server adds them to the
 * board's lines). Drivers with no combined class place come last with none.
 * @param {readonly CombinedLine[]} lines
 * @returns {{ key: string, label: string, usesPax: boolean, rows: CombinedPointsRow[] }[]}
 */
export const combinedPointsClassBoards = (lines) =>
  combinedClassGroups(lines).map((g) => ({
    key: g.key,
    label: g.key,
    usesPax: g.usesPax,
    rows: g.lines.map((l) => ({
      driver: l,
      place: l.rankCombinedClass,
      timeMs: l.rankCombinedClass > 0 ? (g.usesPax ? l.combinedPaxMs : l.combinedMs) : 0,
      pointsE3: l.rankCombinedClass > 0 ? (l.classPointsE3 ?? 0) : 0,
    })),
  }));

/**
 * The same page's PAX board: drivers with a combined PAX place, by place.
 * @param {readonly CombinedLine[]} lines
 * @returns {CombinedPointsRow[]}
 */
export const combinedPointsPaxBoard = (lines) =>
  combinedOrder(lines, 'combined-pax')
    .filter((l) => l.rankCombinedPax > 0)
    .map((l) => ({
      driver: l,
      place: l.rankCombinedPax,
      timeMs: l.combinedPaxMs,
      pointsE3: l.paxPointsE3 ?? 0,
    }));

/**
 * @template {{ id: number, date: string, multiDayId: number | null, dayNumber: number, multiDayName?: string | null }} E
 * @typedef {{ kind: 'event', key: string, event: E } | { kind: 'days', key: string, name: string, days: E[] }} EventRow
 */

/**
 * An event list with the days of one multi-day event on one row ("Spring Doubleheader · Day 1,
 * Day 2"), where the list's first day of it was. Days keep day order in the row. A lone day of a
 * multi-day event in the list (its other days are in another list) still shows the shared name.
 * @template {{ id: number, date: string, multiDayId: number | null, dayNumber: number, multiDayName?: string | null }} E
 * @param {readonly E[]} events In the list's order.
 * @returns {EventRow<E>[]}
 */
export function groupDays(events) {
  /** @type {EventRow<E>[]} */
  const rows = [];
  /** @type {Map<number, { kind: 'days', key: string, name: string, days: E[] }>} */
  const groups = new Map();
  for (const e of events) {
    if (e.multiDayId === null || e.dayNumber < 1) {
      rows.push({ kind: 'event', key: `e${e.id}`, event: e });
      continue;
    }
    const found = groups.get(e.multiDayId);
    if (found) {
      found.days.push(e);
      found.days.sort((a, b) => a.dayNumber - b.dayNumber);
      continue;
    }
    /** @type {{ kind: 'days', key: string, name: string, days: E[] }} */
    const row = { kind: 'days', key: `m${e.multiDayId}`, name: e.multiDayName ?? '', days: [e] };
    groups.set(e.multiDayId, row);
    rows.push(row);
  }
  return rows;
}

/**
 * A club's events as list rows, split into coming up and past, with the days of one multi-day
 * event on one row in whichever list its last day is in (a weekend that started yesterday is
 * still coming up). Coming up: soonest first; past: latest first.
 * @template {{ id: number, date: string, multiDayId: number | null, dayNumber: number, multiDayName?: string | null }} E
 * @param {readonly E[]} events
 * @param {string} today YYYY-MM-DD, local
 */
export function splitRowsByDate(events, today) {
  const rows = groupDays([...events].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id));
  /** @param {EventRow<E>} r */
  const first = (r) => (r.kind === 'event' ? r.event.date : r.days[0].date);
  /** @param {EventRow<E>} r */
  const last = (r) =>
    r.kind === 'event'
      ? r.event.date
      : (r.days
          .map((d) => d.date)
          .sort()
          .at(-1) ?? '');
  return {
    upcoming: rows.filter((r) => last(r) >= today).sort((a, b) => first(a).localeCompare(first(b))),
    past: rows.filter((r) => last(r) < today).sort((a, b) => last(b).localeCompare(last(a))),
  };
}
