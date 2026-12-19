// SPDX-License-Identifier: AGPL-3.0-only

// The stats pages (phase-18): reads the rows with the stats repo and hands them to the pure
// report functions.

import { clubsRepo } from '../db/repos/clubs.js';
import { eventStatsRepo } from '../db/repos/eventStats.js';
import { runGroupsRepo } from '../db/repos/runGroups.js';
import { statsRepo } from '../db/repos/stats.js';
import { clubTrends, eventsNeeded } from '../domain/stats/clubTrends.js';
import { eventReport, nameKey, runTotals } from '../domain/stats/eventReport.js';
import { stationsOf } from '../domain/workers/stations.js';

/** The local date (YYYY-MM-DD) of an epoch ms, as event dates are stored. */
/** @param {number} ms */
function localDate(ms) {
  const d = new Date(ms);
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * @param {{ db: import('../db/sqlite.js').Db }} deps
 */
export function createStatsService({ db }) {
  const stats = statsRepo(db);
  const clubs = clubsRepo(db);
  const groups = runGroupsRepo(db);
  const ttod = eventStatsRepo(db);
  /**
   * Each event's run numbers for the club page, kept while the event's data_rev stays the same
   * (it moves with every run and entry change), so a correction to an old event shows at once
   * and a 12-month page doesn't read every run on every load.
   * @type {Map<number, { rev: string, summary: NonNullable<import('../domain/stats/clubTrends.js').ClubEvent['summary']> }>}
   */
  const summaries = new Map();

  /**
   * Whole club pages, kept while nothing they read has changed: every event's data_rev (which
   * moves with member links too, migration 030), names and sites, today and the query. A few kept at a time, the newest last.
   * @type {Map<string, ReturnType<typeof clubTrends>>}
   */
  const pages = new Map();
  const PAGES_KEPT = 16;

  /** @param {{ id: number, dataRev: number, maxRunsPerDriver: number }} event */
  const summaryOf = (event) => {
    // Max runs too: it changes which runs count for the course time.
    const rev = `${event.dataRev}:${event.maxRunsPerDriver}`;
    const had = summaries.get(event.id);
    if (had && had.rev === rev) return had.summary;
    const block = ttod.get(event.id);
    const best = block?.ttod;
    const summary = {
      ...runTotals(stats.finishedRuns(event.id), event.maxRunsPerDriver),
      ttod:
        best?.participantId != null && best.ms
          ? { participantId: Number(best.participantId), ms: best.ms }
          : null,
    };
    summaries.set(event.id, { rev, summary });
    return summary;
  };

  return {
    /**
     * One event's stats page.
     * @param {import('../db/repos/events.js').Event} event
     */
    eventReport(event) {
      const entries = stats.entries(event.id);
      const club = clubs.getById(event.clubId);
      const memberIds = [
        ...new Set(entries.flatMap((e) => (e.memberId == null ? [] : [e.memberId]))),
      ];
      const names = [...new Set(entries.map(nameKey))];
      return eventReport({
        event: {
          id: event.id,
          name: event.name,
          date: event.date,
          sessions: event.sessions,
          resultsSettled: event.resultsSettled,
          coneCounterMode: event.coneCounterMode,
          maxRunsPerDriver: event.maxRunsPerDriver,
          dayNumber: event.dayNumber,
        },
        today: localDate(db.clock()),
        entries,
        runs: stats.runs(event.id),
        coneHits: stats.coneHits(event.id),
        timerEvents: stats.timerEvents(event.id),
        workers: stats.workers(event.id),
        stations: club ? stationsOf(club) : [],
        runGroups: groups.list(event.id).map((g) => ({ id: g.id, name: g.name, color: g.color })),
        photos: stats.photoCounts(event.id),
        ttod: ttod.get(event.id),
        earlier: stats.earlier(
          { clubId: event.clubId, eventId: event.id, date: event.date },
          { memberIds, names },
        ),
        weekend:
          event.multiDayId != null && event.dayNumber >= 2
            ? stats.weekendDays(event.multiDayId, event.dayNumber)
            : null,
      });
    },

    /**
     * The club stats page for the last 12 months or a season (and another to compare).
     * @param {number} clubId
     * @param {import('../domain/stats/clubTrends.js').RangeQuery} query
     */
    clubTrends(clubId, query) {
      const today = localDate(db.clock());
      const events = stats.clubEvents(clubId);
      const key = JSON.stringify([
        clubId,
        today,
        query,
        events.map((e) => [e.id, e.dataRev, e.maxRunsPerDriver, e.hasRuns, e.date, e.seasonYear]),
        // Names and sites show on the page but don't move data_rev.
        events.map((e) => [e.name, e.location, e.courseDesigner]),
      ]);
      const had = pages.get(key);
      if (had) {
        pages.delete(key);
        pages.set(key, had);
        return had;
      }
      const needed = new Set(eventsNeeded(events, today, query).map((e) => e.id));
      const page = clubTrends({
        today,
        query,
        events: events.map((e) => ({ ...e, summary: needed.has(e.id) ? summaryOf(e) : null })),
        entries: stats.clubEntries(clubId),
      });
      pages.set(key, page);
      if (pages.size > PAGES_KEPT) pages.delete(/** @type {string} */ (pages.keys().next().value));
      return page;
    },
  };
}
