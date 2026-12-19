// SPDX-License-Identifier: AGPL-3.0-only

// One event's stats page (phase-18 P18.1): people, runs, times, the flow of the day, workers,
// timer and photos, worked out from rows RM already keeps. The definitions are written down in
// conversion/phase-18-event-season-stats.md ("Definitions"); the tests follow them line by line.
// Pure: the caller reads the rows and passes `today`.

import { classGroupOf } from '../scoring/rankings.js';

/** Gaps shorter than this are normal staging, not worth listing (plan, "On course"). */
export const MIN_GAP_MS = 30_000;
/** How many of the longest gaps a heat lists. */
export const GAPS_PER_HEAT = 3;
/** How many biggest improvements the Times section lists. */
export const TOP_IMPROVEMENTS = 5;

/**
 * @typedef {object} StatsEntry An entry (participant) with what the page needs.
 * @property {number} id
 * @property {number | null} memberId
 * @property {boolean} isMember The linked member is a club member on the event's date.
 * @property {string} firstName
 * @property {string} lastName
 * @property {string} carNumber
 * @property {string} className
 * @property {string} paxClass
 * @property {number | null} runGroupId
 * @property {boolean} checkedIn
 * @property {boolean} teched
 * @property {boolean} paid
 * @property {boolean} isRookie
 * @property {boolean} isLadies
 * @property {boolean} isFun
 * @property {number} bestMs
 * @property {number} rankClass
 * @property {number} diffPrevClassMs
 */

/**
 * @typedef {object} StatsRun A run with what the page needs.
 * @property {number} id
 * @property {number} participantId
 * @property {'Q' | 'F'} status
 * @property {number} session
 * @property {number} driverRunNumber
 * @property {number} rawMs
 * @property {number} totalMs
 * @property {number} cones
 * @property {'' | 'dnf' | 'off' | 'rerun'} penalty
 * @property {number | null} finishedAt Epoch ms.
 */

/**
 * @typedef {object} StatsTimerEvent
 * @property {string} source 'hardware' | 'manual' | 'replay' | 'keeper' | 'import'
 * @property {string} kind 'start' | 'finish' | 'split' | 'reset_start' | 'reset_finish' | …
 * @property {number | null} runId
 * @property {number} at Epoch ms.
 */

/**
 * @typedef {object} StatsWorker A worker_checkins row.
 * @property {string} station
 * @property {number} session
 * @property {'assigned' | 'checked_in'} kind
 */

/**
 * @typedef {{ participantId: number | string | null, ms?: number, count?: number }} TtodItem
 * @typedef {Record<string, TtodItem>} Ttod The stored TTOD block (domain/scoring/stats.js).
 */

/**
 * @typedef {object} Earlier Which of this event's drivers the club had seen at an earlier event.
 * @property {readonly number[]} memberIds Members with an earlier entry.
 * @property {readonly string[]} names Name keys (`nameKey`) with an earlier entry of any kind.
 * @property {readonly string[]} unlinkedNames Name keys with an earlier entry with no member.
 */

/**
 * @typedef {object} WeekendDay One day of a multi-day event, up to this one.
 * @property {number} dayNumber
 * @property {StatsEntry[]} entries Only `memberId`, `firstName`, `lastName` are read.
 * @property {number} runs Finished runs.
 * @property {number} cones
 */

/**
 * @typedef {object} EventReportInput
 * @property {{ id: number, name: string, date: string, sessions: number, resultsSettled: boolean,
 *   coneCounterMode: string, maxRunsPerDriver: number, dayNumber: number }} event
 * @property {string} today Local date, YYYY-MM-DD.
 * @property {readonly StatsEntry[]} entries Placeholders already left out.
 * @property {readonly StatsRun[]} runs
 * @property {readonly { station: number, cones: number }[]} coneHits
 * @property {readonly StatsTimerEvent[]} timerEvents
 * @property {readonly StatsWorker[]} workers
 * @property {readonly string[]} stations The club's worker stations, in its order.
 * @property {readonly { id: number, name: string, color: string }[]} runGroups
 * @property {{ eventApproved: number, carPhotos: number, waiting: number }} photos
 * @property {Ttod | null} ttod
 * @property {Earlier} earlier
 * @property {readonly WeekendDay[] | null} weekend Days 1..this of a multi-day event (day 2 on).
 */

/**
 * @typedef {{ id: number, name: string, carNumber: string, className: string }} EntryRef
 * @typedef {{ entry: EntryRef | null, ms: number }} TimeStat
 * @typedef {{ entry: EntryRef | null, count: number }} CountStat
 * @typedef {{ fromAt: number, toAt: number, ms: number, before: EntryRef | null,
 *   after: EntryRef | null }} Gap
 * @typedef {{ session: number, firstStart: number, lastFinish: number, lengthMs: number,
 *   runs: number, runsPerHour: number, gaps: Gap[], finishes: number[] }} Heat
 *   `finishes`: every run's finish time in order, for the page's timeline.
 */

/**
 * Trims spaces and lowercases A to Z only, exactly as SQLite's `trim()` and `lower()` do, so the
 * repo's name lookups (and the migration 029 index) find what this key names.
 * @param {string} text
 */
const norm = (text) => text.replace(/^ +| +$/g, '').replace(/[A-Z]/g, (c) => c.toLowerCase());

/** Name key for matching drivers without a member link (plan decision 3). */
/** @param {{ firstName: string, lastName: string }} p */
export const nameKey = (p) => `${norm(p.firstName)}|${norm(p.lastName)}`;

/** One driver per member, or per name for entries with no member. */
/** @param {{ memberId: number | null, firstName: string, lastName: string }} p */
export const driverKey = (p) => (p.memberId != null ? `m${p.memberId}` : `n${nameKey(p)}`);

/**
 * Driver keys for a set of entries that belong together (one event, or the days of one): an
 * entry with no member whose name matches a linked entry among them is that member, so a driver
 * entered once linked and once typed in by hand counts once.
 * @param {readonly { memberId: number | null, firstName: string, lastName: string }[]} entries
 * @returns {(p: { memberId: number | null, firstName: string, lastName: string }) => string}
 */
export function driverKeys(entries) {
  /** @type {Map<string, number>} */
  const memberByName = new Map();
  for (const e of entries) {
    if (e.memberId != null && !memberByName.has(nameKey(e)))
      memberByName.set(nameKey(e), e.memberId);
  }
  return (p) => {
    const member = p.memberId ?? memberByName.get(nameKey(p));
    return member != null ? `m${member}` : `n${nameKey(p)}`;
  };
}

/** @param {number} n @param {number} d One decimal, 0 when there is nothing to divide by. */
const ratio = (n, d) => (d > 0 ? Math.round((n * 10) / d) / 10 : 0);

/** @param {number} runs @param {number} ms Runs per hour, rounded. */
const perHour = (runs, ms) => (ms > 0 ? Math.round((runs * 3_600_000) / ms) : 0);

/**
 * The middle value, or the floor of the two middle ones; 0 for none.
 * @param {readonly number[]} values
 */
export function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.floor((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * @template T
 * @param {readonly T[]} list
 * @param {(item: T) => string} keyOf
 * @returns {{ name: string, count: number }[]} Largest first, then by name.
 */
function countBy(list, keyOf) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const item of list) counts.set(keyOf(item), (counts.get(keyOf(item)) ?? 0) + 1);
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/**
 * The event's stats page.
 * @param {EventReportInput} input
 */
export function eventReport(input) {
  const { event, entries } = input;
  /** @type {Map<number, StatsEntry>} */
  const byId = new Map(entries.map((e) => [e.id, e]));
  /** @param {number | string | null | undefined} id @returns {EntryRef | null} */
  const ref = (id) => {
    const e = id == null ? undefined : byId.get(Number(id));
    return e
      ? {
          id: e.id,
          name: `${e.firstName} ${e.lastName}`.trim(),
          carNumber: e.carNumber,
          className: e.className,
        }
      : null;
  };
  // Every finished run, placeholders' ("UNKNOWN DRIVER") included: they took time on course and
  // count in the runs, cones and flow; only the people lists leave placeholders out.
  const finished = input.runs.filter((r) => r.status === 'F');
  const final = event.resultsSettled || event.date < input.today;

  return {
    event: {
      id: event.id,
      name: event.name,
      date: event.date,
      sessions: event.sessions,
      settled: event.resultsSettled,
      final,
      dayNumber: event.dayNumber,
    },
    people: people(input, finished, ref),
    runs: runsSection(input, finished, ref),
    times: times(input, finished, ref),
    flow: flow(finished, ref),
    workers: workers(input),
    timer: timer(input, finished),
    photos: { ...input.photos },
    weekend: weekend(input.weekend),
  };
}

/**
 * @param {EventReportInput} input
 * @param {StatsRun[]} finished
 * @param {(id: number | null) => EntryRef | null} ref
 */
function people(input, finished, ref) {
  const { entries } = input;
  const ran = new Set(finished.map((r) => r.participantId));
  const noRuns = entries.filter((e) => !ran.has(e.id));

  // A first-timer's driver has no earlier entry at the club: by member link, and by name for
  // walk-ups who were never linked (or linked only later).
  const earlierMembers = new Set(input.earlier.memberIds);
  const earlierUnlinkedNames = new Set(input.earlier.unlinkedNames);
  const earlierNames = new Set(input.earlier.names);
  /** @param {StatsEntry} e */
  const isNew = (e) =>
    e.memberId != null
      ? !earlierMembers.has(e.memberId) && !earlierUnlinkedNames.has(nameKey(e))
      : !earlierNames.has(nameKey(e));
  const keyOf = driverKeys(entries);
  // A driver is new only if none of their entries here was seen before (a linked entry and a
  // typed-in one under another name are one driver).
  /** @type {Map<string, boolean>} */
  const newDriver = new Map();
  for (const e of entries) newDriver.set(keyOf(e), (newDriver.get(keyOf(e)) ?? true) && isNew(e));
  /** @type {Set<string>} */
  const seen = new Set();
  const firstTimers = entries.filter((e) => {
    const key = keyOf(e);
    if (seen.has(key) || !newDriver.get(key)) return false;
    seen.add(key);
    return true;
  });
  const drivers = new Set(entries.map(keyOf));
  const groupName = new Map(input.runGroups.map((g) => [g.id, g]));
  const runGroups = countBy(
    entries.filter((e) => e.runGroupId != null && groupName.has(e.runGroupId)),
    (e) => String(e.runGroupId),
  ).map(({ name, count }) => {
    const g = /** @type {{ id: number, name: string, color: string }} */ (
      groupName.get(Number(name))
    );
    return { id: g.id, name: g.name, color: g.color, count };
  });
  const byName = (/** @type {EntryRef | null} */ a, /** @type {EntryRef | null} */ b) =>
    (a?.name ?? '').localeCompare(b?.name ?? '');

  return {
    entries: entries.length,
    drivers: drivers.size,
    checkedIn: entries.filter((e) => e.checkedIn).length,
    teched: entries.filter((e) => e.teched).length,
    paid: entries.filter((e) => e.paid).length,
    showedUp: entries.length - noRuns.length,
    noRuns: noRuns.length,
    noRunsCheckedIn: noRuns.filter((e) => e.checkedIn).length,
    noRunsNotCheckedIn: noRuns.filter((e) => !e.checkedIn).length,
    firstTimers: firstTimers.length,
    rookies: entries.filter((e) => e.isRookie).length,
    ladies: entries.filter((e) => e.isLadies).length,
    fun: entries.filter((e) => e.isFun).length,
    members: entries.filter((e) => e.isMember).length,
    nonMembers: entries.filter((e) => !e.isMember).length,
    classes: countBy(entries, (e) => e.className),
    runGroups,
    noRunsList: noRuns
      .map((e) => ({ .../** @type {EntryRef} */ (ref(e.id)), checkedIn: e.checkedIn }))
      .sort(byName),
    firstTimerList: firstTimers.map((e) => ref(e.id)).sort(byName),
  };
}

/**
 * @param {EventReportInput} input
 * @param {StatsRun[]} finished
 * @param {(id: number | string | null | undefined) => EntryRef | null} ref
 */
function runsSection(input, finished, ref) {
  const reruns = finished.filter((r) => r.penalty === 'rerun').length;
  const driverRuns = finished.length - reruns;
  const cones = finished.reduce((sum, r) => sum + (r.penalty === 'rerun' ? 0 : r.cones), 0);
  // Drivers as on People: one per person, a placeholder's runs as one more.
  const keyOf = driverKeys(input.entries);
  const entryById = new Map(input.entries.map((e) => [e.id, e]));
  const drivers = new Set(
    finished
      .filter((r) => r.penalty !== 'rerun')
      .map((r) => {
        const e = entryById.get(r.participantId);
        return e ? keyOf(e) : `p${r.participantId}`;
      }),
  ).size;
  /** @type {Map<number, number>} */
  const byStation = new Map();
  for (const h of input.coneHits) {
    if (h.station > 0) byStation.set(h.station, (byStation.get(h.station) ?? 0) + h.cones);
  }
  const stations = [...byStation]
    .map(([station, count]) => ({ station, cones: count }))
    .sort((a, b) => a.station - b.station);
  const top = stations.reduce(
    (best, s) => (s.cones > (best?.cones ?? 0) ? s : best),
    /** @type {{ station: number, cones: number } | null} */ (null),
  );
  /** @param {string} key @returns {CountStat} */
  const count = (key) => {
    const item = input.ttod?.[key];
    return { entry: ref(item?.participantId), count: item?.count ?? 0 };
  };
  return {
    runs: finished.length,
    driverRuns,
    runsPerDriver: ratio(driverRuns, drivers),
    cones,
    conesPerRun: driverRuns > 0 ? Math.round((cones * 100) / driverRuns) / 100 : 0,
    runsPerCone: cones > 0 ? ratio(driverRuns, cones) : 0,
    dnfs: finished.filter((r) => r.penalty === 'dnf').length,
    offCourse: finished.filter((r) => r.penalty === 'off').length,
    reruns,
    coneStations: stations,
    topStation: top,
    coneKiller: count('coneKiller'),
    mostDnfs: count('mostDnfs'),
    mostReruns: count('mostReruns'),
  };
}

/**
 * @param {EventReportInput} input
 * @param {StatsRun[]} finished
 * @param {(id: number | string | null | undefined) => EntryRef | null} ref
 */
function times(input, finished, ref) {
  /** @param {string} key @returns {TimeStat} */
  const time = (key) => {
    const item = input.ttod?.[key];
    return { entry: ref(item?.participantId), ms: item?.ms ?? 0 };
  };
  // Class gaps: 2nd place's gap to 1st in each class group with two timed drivers.
  const classGaps = [];
  /** @type {Map<string, StatsEntry[]>} */
  const groups = new Map();
  for (const e of input.entries) {
    if (e.rankClass <= 0 || e.bestMs <= 0) continue;
    const key = classGroupOf(e);
    const list = groups.get(key) ?? [];
    list.push(e);
    groups.set(key, list);
  }
  for (const [group, list] of groups) {
    // By place, so a tie for 1st (two at place 1) shows as a 0 ms gap.
    const [first, second] = [...list].sort((a, b) => a.rankClass - b.rankClass);
    if (!first || !second) continue;
    classGaps.push({
      group,
      gapMs: second.diffPrevClassMs,
      first: ref(first.id),
      second: ref(second.id),
    });
  }
  classGaps.sort((a, b) => a.gapMs - b.gapMs || a.group.localeCompare(b.group));

  const counted = countedRuns(finished, input.event.maxRunsPerDriver);
  /** @type {Map<number, StatsRun>} */
  const firstCounted = new Map();
  for (const r of counted) {
    const had = firstCounted.get(r.participantId);
    if (!had || r.driverRunNumber < had.driverRunNumber) firstCounted.set(r.participantId, r);
  }
  /** @type {Map<number, { runs: number, bestMs: number }>} */
  const perDriver = new Map();
  for (const r of counted) {
    const had = perDriver.get(r.participantId);
    perDriver.set(r.participantId, {
      runs: (had?.runs ?? 0) + 1,
      bestMs: Math.min(had?.bestMs ?? r.totalMs, r.totalMs),
    });
  }
  const improvements = [...firstCounted]
    .map(([id, run]) => {
      const { runs, bestMs } = /** @type {{ runs: number, bestMs: number }} */ (perDriver.get(id));
      return { id, runs, firstMs: run.totalMs, bestMs, gainMs: run.totalMs - bestMs };
    })
    .filter((i) => i.runs >= 2 && i.gainMs > 0 && ref(i.id) !== null)
    .sort((a, b) => b.gainMs - a.gainMs || a.id - b.id)
    .slice(0, TOP_IMPROVEMENTS)
    .map(({ id, firstMs, bestMs, gainMs }) => ({ entry: ref(id), firstMs, bestMs, gainMs }));

  return {
    ttod: time('ttod'),
    pax: time('pax'),
    mens: time('mens'),
    womens: time('womens'),
    fun: time('fun'),
    closestClass: classGaps[0] ?? null,
    classGaps,
    improvements,
    courseTimeMs: median(counted.map((r) => r.rawMs)),
  };
}

/**
 * A counted run: no penalty, a time, within the most runs that count (0 = all).
 * @template {Pick<StatsRun, 'penalty' | 'rawMs' | 'driverRunNumber'>} R
 * @param {readonly R[]} finished
 * @param {number} maxRunsPerDriver
 * @returns {R[]}
 */
export function countedRuns(finished, maxRunsPerDriver) {
  return finished.filter(
    (r) =>
      r.penalty === '' &&
      r.rawMs > 0 &&
      (maxRunsPerDriver === 0 || r.driverRunNumber <= maxRunsPerDriver),
  );
}

/**
 * The run numbers the club stats page keeps per event (P18.3): the same counts, runs per hour
 * and course time as the event page, from its finished runs only.
 * @param {readonly StatsRun[]} finished Runs with status F.
 * @param {number} maxRunsPerDriver
 */
export function runTotals(finished, maxRunsPerDriver) {
  const reruns = finished.filter((r) => r.penalty === 'rerun').length;
  return {
    runs: finished.length,
    driverRuns: finished.length - reruns,
    cones: finished.reduce((sum, r) => sum + (r.penalty === 'rerun' ? 0 : r.cones), 0),
    dnfs: finished.filter((r) => r.penalty === 'dnf').length,
    offCourse: finished.filter((r) => r.penalty === 'off').length,
    reruns,
    runsPerHour: flow([...finished], () => null).runsPerHour,
    courseTimeMs: median(countedRuns(finished, maxRunsPerDriver).map((r) => r.rawMs)),
  };
}

/**
 * A run's time on course. The timer sends only a finish in normal mode, so the start is the
 * finish less the raw time, which is exact for a timed run.
 * @param {StatsRun} r
 */
const span = (r) => {
  const finish = /** @type {number} */ (r.finishedAt);
  return { start: finish - Math.max(0, r.rawMs), finish, run: r };
};

/**
 * @param {StatsRun[]} finished
 * @param {(id: number | string | null | undefined) => EntryRef | null} ref
 */
function flow(finished, ref) {
  /** @type {Map<number, ReturnType<typeof span>[]>} */
  const bySession = new Map();
  for (const r of finished) {
    if (r.finishedAt == null) continue;
    const list = bySession.get(r.session) ?? [];
    list.push(span(r));
    bySession.set(r.session, list);
  }
  /** @type {Heat[]} */
  const heats = [];
  for (const [session, spans] of [...bySession].sort((a, b) => a[0] - b[0])) {
    spans.sort((a, b) => a.start - b.start || a.finish - b.finish);
    /** @type {Gap[]} */
    const gaps = [];
    let reach = spans[0].finish;
    let last = spans[0];
    for (const s of spans.slice(1)) {
      if (s.start - reach >= MIN_GAP_MS) {
        gaps.push({
          fromAt: reach,
          toAt: s.start,
          ms: s.start - reach,
          before: ref(last.run.participantId),
          after: ref(s.run.participantId),
        });
      }
      if (s.finish > reach) {
        reach = s.finish;
        last = s;
      }
    }
    const firstStart = spans[0].start;
    const lengthMs = reach - firstStart;
    heats.push({
      session,
      firstStart,
      lastFinish: reach,
      lengthMs,
      runs: spans.length,
      finishes: spans.map((x) => x.finish).sort((a, b) => a - b),
      runsPerHour: perHour(spans.length, lengthMs),
      gaps: gaps.sort((a, b) => b.ms - a.ms || a.fromAt - b.fromAt).slice(0, GAPS_PER_HEAT),
    });
  }
  const allGaps = heats.flatMap((h) => h.gaps.map((g) => ({ ...g, session: h.session })));
  const longestGap = allGaps.reduce(
    (best, g) => (g.ms > (best?.ms ?? 0) ? g : best),
    /** @type {(Gap & { session: number }) | null} */ (null),
  );
  const runs = heats.reduce((sum, h) => sum + h.runs, 0);
  const timeOn = heats.reduce((sum, h) => sum + h.lengthMs, 0);
  return {
    firstStart: heats.length ? Math.min(...heats.map((h) => h.firstStart)) : null,
    lastFinish: heats.length ? Math.max(...heats.map((h) => h.lastFinish)) : null,
    // Over the heats' own lengths, so lunch between heats doesn't count against the course.
    runsPerHour: perHour(runs, timeOn),
    longestGap,
    heats,
  };
}

/** @param {EventReportInput} input */
function workers(input) {
  // Every heat the event has, so one nobody was assigned to shows its empty stations too.
  const sessions = [
    ...new Set([
      ...Array.from({ length: input.event.sessions }, (_, i) => i + 1),
      ...input.workers.map((w) => w.session),
    ]),
  ].sort((a, b) => a - b);
  const known = new Set(input.stations);
  const extra = [...new Set(input.workers.map((w) => w.station))].filter((s) => !known.has(s));
  const order = [...input.stations, ...extra.sort()];
  return {
    assigned: input.workers.length,
    checkedIn: input.workers.filter((w) => w.kind === 'checked_in').length,
    heats: sessions.map((session) => {
      const here = input.workers.filter((w) => w.session === session);
      return {
        session,
        stations: order.map((station) => {
          const at = here.filter((w) => w.station === station);
          return {
            station,
            assigned: at.length,
            checkedIn: at.filter((w) => w.kind === 'checked_in').length,
          };
        }),
      };
    }),
  };
}

/**
 * Timer trouble, in total and by heat. A timer event goes to the heat whose time on course holds
 * it (or that its run belongs to); one between heats goes to none.
 * @param {EventReportInput} input
 * @param {StatsRun[]} finished
 */
function timer(input, finished) {
  const runSession = new Map(finished.map((r) => [r.id, r.session]));
  /** @type {Map<number, { start: number, finish: number }>} */
  const windows = new Map();
  for (const r of finished) {
    if (r.finishedAt == null) continue;
    const s = span(r);
    const w = windows.get(r.session);
    windows.set(r.session, {
      start: Math.min(w?.start ?? s.start, s.start),
      finish: Math.max(w?.finish ?? s.finish, s.finish),
    });
  }
  /** @param {StatsTimerEvent} t @returns {number | null} */
  const heatOf = (t) => {
    if (t.runId != null && runSession.has(t.runId)) return runSession.get(t.runId) ?? null;
    for (const [session, w] of windows) if (t.at >= w.start && t.at <= w.finish) return session;
    return null;
  };
  const empty = () => ({
    unmatchedFinishes: 0,
    resetStarts: 0,
    resetFinishes: 0,
    removedStarts: 0,
    handTimed: 0,
  });
  const total = empty();
  /** @type {Map<number, ReturnType<typeof empty>>} */
  const heats = new Map();
  for (const t of input.timerEvents) {
    /** @type {keyof ReturnType<typeof empty> | null} */
    let key = null;
    if (t.kind === 'finish' && t.runId == null) key = 'unmatchedFinishes';
    else if (t.kind === 'finish' && (t.source === 'manual' || t.source === 'keeper'))
      key = 'handTimed';
    else if (t.kind === 'reset_start') key = 'resetStarts';
    else if (t.kind === 'reset_finish') key = 'resetFinishes';
    else if (t.kind === 'remove_start') key = 'removedStarts';
    if (!key) continue;
    total[key] += 1;
    const session = heatOf(t);
    if (session == null) continue;
    const h = heats.get(session) ?? empty();
    h[key] += 1;
    heats.set(session, h);
  }
  return {
    ...total,
    heats: [...heats]
      .sort((a, b) => a[0] - b[0])
      .map(([session, counts]) => ({ session, ...counts })),
  };
}

/** @param {readonly WeekendDay[] | null} days */
function weekend(days) {
  if (!days || days.length < 2) return null;
  return {
    days: days.length,
    drivers: (() => {
      const all = days.flatMap((d) => d.entries);
      return new Set(all.map(driverKeys(all))).size;
    })(),
    entries: days.reduce((sum, d) => sum + d.entries.length, 0),
    runs: days.reduce((sum, d) => sum + d.runs, 0),
    cones: days.reduce((sum, d) => sum + d.cones, 0),
  };
}
