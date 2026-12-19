// SPDX-License-Identifier: AGPL-3.0-only

// The stats pages (phase-18): reads the rows with the stats repo and hands them to the pure
// report functions.

import { clubsRepo } from '../db/repos/clubs.js';
import { eventStatsRepo } from '../db/repos/eventStats.js';
import { runGroupsRepo } from '../db/repos/runGroups.js';
import { statsRepo } from '../db/repos/stats.js';
import { eventReport, nameKey } from '../domain/stats/eventReport.js';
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
  };
}
