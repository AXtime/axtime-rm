// SPDX-License-Identifier: AGPL-3.0-only

// Reads for the stats pages (phase-18). Only the columns each page needs; plain reads, so they
// never wait on the timing transaction (WAL) and never write.

/** @typedef {import('../../domain/stats/eventReport.js').StatsEntry} StatsEntry */

/** @param {Record<string, unknown>} row @returns {StatsEntry} */
const toEntry = (row) => ({
  id: Number(row.id),
  memberId: row.member_id == null ? null : Number(row.member_id),
  isMember: Boolean(row.is_member_on_date),
  firstName: String(row.first_name),
  lastName: String(row.last_name),
  carNumber: String(row.car_number),
  className: String(row.class_name),
  paxClass: String(row.pax_class),
  runGroupId: row.run_group_id == null ? null : Number(row.run_group_id),
  checkedIn: Boolean(row.checked_in),
  teched: Boolean(row.teched),
  paid: Boolean(row.paid),
  isRookie: Boolean(row.is_rookie),
  isLadies: Boolean(row.is_ladies),
  isFun: Boolean(row.is_fun),
  bestMs: Number(row.best_ms),
  rankClass: Number(row.rank_class),
  diffPrevClassMs: Number(row.diff_prev_class_ms),
});

/** @param {import('../sqlite.js').Db} db */
export function statsRepo(db) {
  return {
    /**
     * An event's entries without placeholders. A linked member counts as a club member when
     * marked one and their membership hadn't run out by the event's date.
     * @param {number} eventId
     * @returns {StatsEntry[]}
     */
    entries(eventId) {
      return db
        .prepare(
          `SELECT p.id, p.member_id, p.first_name, p.last_name, p.car_number, p.class_name,
             p.pax_class, p.run_group_id, p.checked_in, p.teched, p.paid, p.is_rookie,
             p.is_ladies, p.is_fun, p.best_ms, p.rank_class, p.diff_prev_class_ms,
             (m.is_member = 1 AND (m.membership_expires_on IS NULL
               OR m.membership_expires_on = '' OR m.membership_expires_on >= e.date))
               AS is_member_on_date
           FROM participants p
           JOIN events e ON e.id = p.event_id
           LEFT JOIN members m ON m.id = p.member_id
           WHERE p.event_id = ? AND p.is_placeholder = 0
           ORDER BY p.id`,
        )
        .all(eventId)
        .map(toEntry);
    },

    /**
     * @param {number} eventId
     * @returns {import('../../domain/stats/eventReport.js').StatsRun[]}
     */
    runs(eventId) {
      return db
        .prepare(
          `SELECT id, participant_id, status, session, driver_run_number, raw_ms, total_ms, cones,
             penalty, finished_at
           FROM runs WHERE event_id = ? ORDER BY run_number`,
        )
        .all(eventId)
        .map((row) => ({
          id: Number(row.id),
          participantId: Number(row.participant_id),
          status: /** @type {'Q' | 'F'} */ (row.status),
          session: Number(row.session),
          driverRunNumber: Number(row.driver_run_number),
          rawMs: Number(row.raw_ms),
          totalMs: Number(row.total_ms),
          cones: Number(row.cones),
          penalty: /** @type {'' | 'dnf' | 'off' | 'rerun'} */ (row.penalty),
          finishedAt: row.finished_at == null ? null : Number(row.finished_at),
        }));
    },

    /**
     * Cones by Cone Counter station on finished runs that aren't reruns (station 0 = not given).
     * @param {number} eventId
     * @returns {{ station: number, cones: number }[]}
     */
    coneHits(eventId) {
      return db
        .prepare(
          `SELECT h.station, SUM(h.cones) AS cones FROM run_cone_hits h
           JOIN runs r ON r.id = h.run_id
           WHERE r.event_id = ? AND r.status = 'F' AND r.penalty <> 'rerun'
           GROUP BY h.station ORDER BY h.station`,
        )
        .all(eventId)
        .map((row) => ({ station: Number(row.station), cones: Number(row.cones) }));
    },

    /**
     * @param {number} eventId
     * @returns {import('../../domain/stats/eventReport.js').StatsTimerEvent[]}
     */
    timerEvents(eventId) {
      return db
        .prepare(
          `SELECT source, kind, run_id, at FROM timer_events
           WHERE event_id = ? AND kind IN ('finish', 'reset_start', 'reset_finish', 'remove_start')
           ORDER BY id`,
        )
        .all(eventId)
        .map((row) => ({
          source: String(row.source),
          kind: String(row.kind),
          runId: row.run_id == null ? null : Number(row.run_id),
          at: Number(row.at),
        }));
    },

    /**
     * @param {number} eventId
     * @returns {import('../../domain/stats/eventReport.js').StatsWorker[]}
     */
    workers(eventId) {
      return db
        .prepare(
          'SELECT station, session, kind FROM worker_checkins WHERE event_id = ? ORDER BY id',
        )
        .all(eventId)
        .map((row) => ({
          station: String(row.station),
          session: Number(row.session),
          kind: /** @type {'assigned' | 'checked_in'} */ (row.kind),
        }));
    },

    /**
     * Approved event photos, approved car photos and photos waiting for review.
     * @param {number} eventId
     */
    photoCounts(eventId) {
      const row = db
        .prepare(
          `SELECT
             SUM(kind = 'event' AND status = 'approved') AS event_approved,
             SUM(kind = 'vehicle' AND status = 'approved') AS car_photos,
             SUM(status = 'waiting') AS waiting
           FROM photos WHERE event_id = ?`,
        )
        .get(eventId);
      return {
        eventApproved: Number(row?.event_approved ?? 0),
        carPhotos: Number(row?.car_photos ?? 0),
        waiting: Number(row?.waiting ?? 0),
      };
    },

    /**
     * Which of the given members and names (`first|last`, lower case, trimmed) the club had an
     * entry for before this event (an earlier date, or the same date and a lower id). One
     * EXISTS per driver, which stops at the first earlier entry, so a long club history stays
     * cheap; names go through the index from migration 029.
     * @param {{ clubId: number, eventId: number, date: string }} event
     * @param {{ memberIds: readonly number[], names: readonly string[] }} who
     * @returns {import('../../domain/stats/eventReport.js').Earlier}
     */
    earlier({ clubId, eventId, date }, { memberIds, names }) {
      const earlierEvent = `e.club_id = ? AND (e.date < ? OR (e.date = ? AND e.id < ?))`;
      const at = [clubId, date, date, eventId];
      const members = db
        .prepare(
          `SELECT value AS id FROM json_each(?) j WHERE EXISTS (
             SELECT 1 FROM participants p JOIN events e ON e.id = p.event_id
             WHERE p.member_id = j.value AND p.is_placeholder = 0 AND ${earlierEvent})`,
        )
        .all(JSON.stringify(memberIds), ...at)
        .map((row) => Number(row.id));
      const byName = db
        .prepare(
          `SELECT value AS name,
             EXISTS (SELECT 1 FROM participants p JOIN events e ON e.id = p.event_id
               WHERE lower(trim(p.first_name)) || '|' || lower(trim(p.last_name)) = j.value
                 AND p.is_placeholder = 0 AND ${earlierEvent}) AS any_entry,
             EXISTS (SELECT 1 FROM participants p JOIN events e ON e.id = p.event_id
               WHERE lower(trim(p.first_name)) || '|' || lower(trim(p.last_name)) = j.value
                 AND p.member_id IS NULL AND p.is_placeholder = 0 AND ${earlierEvent})
               AS unlinked
           FROM json_each(?) j`,
        )
        .all(...at, ...at, JSON.stringify(names));
      return {
        memberIds: members,
        names: byName.filter((r) => Number(r.any_entry)).map((r) => String(r.name)),
        unlinkedNames: byName.filter((r) => Number(r.unlinked)).map((r) => String(r.name)),
      };
    },

    /**
     * The club's events, oldest first, with what the club stats page shows of each (P18.3).
     * `has_runs` stops at the first finished run (index runs_event_status).
     * @param {number} clubId
     */
    clubEvents(clubId) {
      return db
        .prepare(
          `SELECT e.id, e.name, e.date, e.location_name, e.course_designer, e.max_runs_per_driver,
             e.data_rev, s.year,
             EXISTS (SELECT 1 FROM runs r WHERE r.event_id = e.id AND r.status = 'F') AS has_runs
           FROM events e JOIN seasons s ON s.id = e.season_id
           WHERE e.club_id = ?
           ORDER BY e.date, e.id`,
        )
        .all(clubId)
        .map((row) => ({
          id: Number(row.id),
          name: String(row.name),
          date: String(row.date),
          seasonYear: Number(row.year),
          location: String(row.location_name),
          courseDesigner: String(row.course_designer),
          maxRunsPerDriver: Number(row.max_runs_per_driver),
          dataRev: Number(row.data_rev),
          hasRuns: Boolean(row.has_runs),
        }));
    },

    /**
     * Every entry at the club's events (placeholders left out), for counting drivers across the
     * club: first-timers, coming back, events attended and classes (P18.3).
     * @param {number} clubId
     * @returns {import('../../domain/stats/clubTrends.js').ClubEntry[]}
     */
    clubEntries(clubId) {
      return db
        .prepare(
          `SELECT p.id, p.event_id, p.member_id, p.first_name, p.last_name, p.car_number,
             p.class_name,
             p.total_runs > 0 AS ran
           FROM participants p JOIN events e ON e.id = p.event_id
           WHERE e.club_id = ? AND p.is_placeholder = 0
           ORDER BY p.id`,
        )
        .all(clubId)
        .map((row) => ({
          id: Number(row.id),
          eventId: Number(row.event_id),
          memberId: row.member_id == null ? null : Number(row.member_id),
          firstName: String(row.first_name),
          lastName: String(row.last_name),
          carNumber: String(row.car_number),
          className: String(row.class_name),
          ran: Boolean(row.ran),
        }));
    },

    /**
     * A cheap fingerprint of which entries are linked to which members at the club's events.
     * data_rev doesn't move when an entry is linked to a member, and the club page counts
     * drivers by those links, so its cache checks this too.
     * @param {number} clubId
     * @returns {string}
     */
    clubLinks(clubId) {
      const row = db
        .prepare(
          `SELECT COUNT(p.member_id) AS linked, TOTAL(p.member_id * p.id) AS weight
           FROM participants p JOIN events e ON e.id = p.event_id WHERE e.club_id = ?`,
        )
        .get(clubId);
      return `${Number(row?.linked ?? 0)}:${Number(row?.weight ?? 0)}`;
    },

    /**
     * An event's finished runs, for the club page's run numbers (P18.3).
     * @param {number} eventId
     * @returns {import('../../domain/stats/eventReport.js').StatsRun[]}
     */
    finishedRuns(eventId) {
      return this.runs(eventId).filter((r) => r.status === 'F');
    },

    /**
     * The days of a multi-day event up to and including the given day: each day's entries (for
     * counting drivers once), finished runs and cones (reruns' cones left out).
     * @param {number} multiDayId
     * @param {number} upToDay
     * @returns {import('../../domain/stats/eventReport.js').WeekendDay[]}
     */
    weekendDays(multiDayId, upToDay) {
      const days = db
        .prepare(
          `SELECT id, day_number FROM events WHERE multi_day_id = ? AND day_number BETWEEN 1 AND ?
           ORDER BY day_number`,
        )
        .all(multiDayId, upToDay);
      const totals = db.prepare(
        `SELECT COUNT(*) AS runs, COALESCE(SUM(CASE WHEN penalty = 'rerun' THEN 0 ELSE cones END), 0)
           AS cones
         FROM runs WHERE event_id = ? AND status = 'F'`,
      );
      return days.map((d) => {
        const t = totals.get(Number(d.id));
        return {
          dayNumber: Number(d.day_number),
          entries: this.entries(Number(d.id)),
          runs: Number(t?.runs ?? 0),
          cones: Number(t?.cones ?? 0),
        };
      });
    },
  };
}
