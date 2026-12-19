// SPDX-License-Identifier: AGPL-3.0-only

// What RM sends the live server for each kind of change (phase-10, conversion/sync-protocol.md).
// Only what a public results sheet shows: never the member link, notes, payment, tech or any
// contact detail. Each function picks fields one by one, so a column added to the database later
// never leaks out by accident.

export const PROTOCOL = 1;

/**
 * @typedef {object} WireEventInput
 * @property {string} name
 * @property {string} date YYYY-MM-DD
 * @property {number} eventNumber
 * @property {string} locationName
 * @property {number} sessions
 * @property {number} currentSession
 * @property {number | null} currentRunGroupId
 * @property {number} conePenaltyMs
 * @property {number} maxRunsPerDriver
 */

/**
 * A day's multi-day event on the wire (phase-14 P14.7): the whole event's name and rules, this
 * day's number and every day in order with its live id (null for a day not published).
 * @typedef {{
 *   name: string, dayNumber: number, pointsFrom: 'combined' | 'each_day',
 *   missingDay: 'unranked' | 'after',
 *   days: readonly { liveId: string | null, date: string, name: string }[],
 * }} WireMultiDay
 */

/**
 * A message to everyone at the event or to one run group (iOS plan A6).
 * @typedef {{ id: number, text: string, runGroupId: number | null, at: number, showUntil: number }} WireAnnouncement
 */

/**
 * @param {WireEventInput} event
 * @param {{ seasonName: string, runGroups: readonly { id: number, name: string, color: string, label: string }[], announcements?: readonly WireAnnouncement[], multiDay?: WireMultiDay | null }} extra
 */
export function eventData(event, { seasonName, runGroups, announcements = [], multiDay = null }) {
  return {
    name: event.name,
    date: event.date,
    seasonName,
    eventNumber: event.eventNumber,
    locationName: event.locationName,
    conePenaltyMs: event.conePenaltyMs,
    maxRunsPerDriver: event.maxRunsPerDriver,
    sessions: event.sessions,
    currentSession: event.currentSession,
    currentRunGroupId: event.currentRunGroupId,
    runGroups: runGroups.map((g) => ({ id: g.id, name: g.name, color: g.color, label: g.label })),
    announcements: announcements.map((a) => ({
      id: a.id,
      text: a.text,
      runGroupId: a.runGroupId,
      at: a.at,
      showUntil: a.showUntil,
    })),
    multiDay: multiDay && {
      name: multiDay.name,
      dayNumber: multiDay.dayNumber,
      pointsFrom: multiDay.pointsFrom,
      missingDay: multiDay.missingDay,
      days: multiDay.days.map((d) => ({ liveId: d.liveId, date: d.date, name: d.name })),
    },
  };
}

/**
 * The combined result fields an entry of day 2 or later carries (participants repo
 * COMBINED_COLUMNS, phase-14).
 */
export const COMBINED_FIELDS = /** @type {const} */ ([
  'combinedMs',
  'combinedPaxMs',
  'combinedDays',
  'rankCombinedOverall',
  'diffCombinedOverallMs',
  'diffPrevCombinedOverallMs',
  'rankCombinedPax',
  'diffCombinedPaxMs',
  'diffPrevCombinedPaxMs',
  'rankCombinedClass',
  'diffCombinedClassMs',
  'diffPrevCombinedClassMs',
  'combinedFlags',
]);

/**
 * @typedef {Partial<Record<(typeof COMBINED_FIELDS)[number], number>> & {
 *   dayBestsMs?: readonly number[], dayBestsPaxMs?: readonly number[],
 * }} WireCombinedInput
 */

/** The cached result fields an entry carries (participants repo RESULT_COLUMNS). */
export const RESULT_FIELDS = /** @type {const} */ ([
  'bestMs',
  'bestPaxMs',
  'totalRuns',
  'countedRuns',
  'totalCones',
  'totalDnfs',
  'totalReruns',
  'rankOverall',
  'diffOverallMs',
  'diffPrevOverallMs',
  'rankPax',
  'diffPaxMs',
  'diffPrevPaxMs',
  'paxPointsE3',
  'rankClass',
  'diffClassMs',
  'diffPrevClassMs',
  'classPointsE3',
]);

/**
 * @typedef {object} WireParticipantInput
 * @property {string} firstName
 * @property {string} lastName
 * @property {string} carNumber
 * @property {number | null} carYear
 * @property {string} carMake
 * @property {string} carModel
 * @property {string} carColor
 * @property {string} className
 * @property {string} paxClass
 * @property {number} paxIndexE4
 * @property {boolean} isLadies
 * @property {boolean} isFun
 * @property {boolean} isRookie
 * @property {number | null} runGroupId
 * @property {number | null} [previousDayParticipantId] The same driver's entry on the day before
 *   (multi-day events); sent on day 2 and later only, as `previousDayId`.
 */

/**
 * @param {WireParticipantInput} p
 * @param {Partial<Record<(typeof RESULT_FIELDS)[number], number>> | undefined} results
 * @param {WireCombinedInput | null} [combined] On day 2 or later of a multi-day event only:
 *   other entries carry no combined fields at all.
 */
export function participantData(p, results, combined = null) {
  /** @type {Record<string, unknown>} */
  const data = {
    firstName: p.firstName,
    lastName: p.lastName,
    carNumber: p.carNumber,
    carYear: p.carYear,
    carMake: p.carMake,
    carModel: p.carModel,
    carColor: p.carColor,
    className: p.className,
    paxClass: p.paxClass,
    paxIndexE4: p.paxIndexE4,
    isLadies: p.isLadies,
    isFun: p.isFun,
    isRookie: p.isRookie,
    runGroupId: p.runGroupId,
  };
  for (const f of RESULT_FIELDS) data[f] = results?.[f] ?? 0;
  if (combined) {
    for (const f of COMBINED_FIELDS) data[f] = combined[f] ?? 0;
    data.dayBestMs = [...(combined.dayBestsMs ?? [])];
    data.dayBestPaxMs = [...(combined.dayBestsPaxMs ?? [])];
    // Live follows these links to find an earlier day's drivers who didn't come back, which the
    // combined board lists too (sync-protocol "Multi-day events").
    data.previousDayId = p.previousDayParticipantId ?? null;
  }
  return data;
}

/**
 * @typedef {object} WireRunInput
 * @property {number} participantId
 * @property {number} runNumber
 * @property {number} driverRunNumber
 * @property {number} session
 * @property {number | null} runGroupId
 * @property {'Q' | 'F'} status
 * @property {number} rawMs
 * @property {number} cones
 * @property {string} penalty
 * @property {number} totalMs
 * @property {number} paxMs
 * @property {readonly number[]} splits
 * @property {readonly { station: number, cones: number }[]} coneHits
 * @property {number | null} finishedAt
 * @property {number} rankOverall
 * @property {number} rankClass
 * @property {number} rankPax
 * @property {number} rankOverallChange
 * @property {number} rankClassChange
 * @property {number} rankPaxChange
 * @property {number} timeOffBestMs
 * @property {number} timeOffPaxMs
 */

/** @param {WireRunInput} r */
export function runData(r) {
  return {
    participantId: r.participantId,
    runNumber: r.runNumber,
    driverRunNumber: r.driverRunNumber,
    session: r.session,
    runGroupId: r.runGroupId,
    status: r.status,
    rawMs: r.rawMs,
    cones: r.cones,
    penalty: r.penalty,
    totalMs: r.totalMs,
    paxMs: r.paxMs,
    splits: [...r.splits],
    coneHits: r.coneHits.map((h) => ({ station: h.station, cones: h.cones })),
    finishedAt: r.finishedAt,
    rankOverall: r.rankOverall,
    rankClass: r.rankClass,
    rankPax: r.rankPax,
    rankOverallChange: r.rankOverallChange,
    rankClassChange: r.rankClassChange,
    rankPaxChange: r.rankPaxChange,
    timeOffBestMs: r.timeOffBestMs,
    timeOffPaxMs: r.timeOffPaxMs,
  };
}

/**
 * @typedef {object} WirePhotoInput
 * @property {number} id
 * @property {'event' | 'vehicle'} kind
 * @property {string} status
 * @property {number | null} participantId A car photo's entry.
 * @property {string | null} sha256 Of the display copy.
 * @property {string | null} thumbSha256
 * @property {number | null} width
 * @property {number | null} height
 * @property {string} caption
 * @property {string} credit
 * @property {number | null} takenAt
 */

/**
 * @typedef {object} WirePhotoContext
 * @property {{ enabled: boolean, liveEvent: boolean, liveVehicle: boolean, sendToLive: string }} settings
 *   The club's photo settings (domain/photos/settings.js).
 * @property {readonly { id: number, photoOptOut: boolean }[]} tags The entries an event photo
 *   is tagged with.
 * @property {{ id: number, photoOptOut: boolean, vehiclePhotoId: number | null } | null} entry
 *   A car photo's entry.
 */

/** Live's limits on a photo record (sync-protocol.md "Photos"). */
const PHOTO_CAPTION_MAX = 200;
const PHOTO_CREDIT_MAX = 80;
const PHOTO_TAGS_MAX = 20;

/**
 * What live shows of a photo (phase-13 P13.7), or null when live shouldn't show it, which goes as
 * removed: photos off or never sent to live, a photo that isn't approved, an event photo with event
 * photos kept off live, a car photo with car photos kept off live, no longer its entry's photo, or
 * of an entry with "No photo tags". Tags of entries with "No photo tags" are left out.
 * @param {WirePhotoInput} photo
 * @param {WirePhotoContext} context
 */
export function photoData(photo, { settings, tags, entry }) {
  if (!settings.enabled || settings.sendToLive === 'never') return null;
  if (!photo.sha256 || !photo.thumbSha256 || !photo.width || !photo.height) return null;
  // A car photo is approved once its files are in; an event photo once someone approves it.
  if (photo.status !== 'approved') return null;
  /** @type {number[]} */
  let participantIds;
  if (photo.kind === 'event') {
    if (!settings.liveEvent) return null;
    participantIds = tags
      .filter((t) => !t.photoOptOut)
      .map((t) => t.id)
      .slice(0, PHOTO_TAGS_MAX);
  } else {
    if (!settings.liveVehicle || !entry || entry.photoOptOut) return null;
    if (entry.vehiclePhotoId !== photo.id) return null;
    participantIds = [entry.id];
  }
  return {
    photoKind: photo.kind,
    sha256: photo.sha256,
    thumbSha256: photo.thumbSha256,
    width: photo.width,
    height: photo.height,
    caption: photo.kind === 'event' ? photo.caption.slice(0, PHOTO_CAPTION_MAX) : '',
    credit: photo.kind === 'event' ? photo.credit.slice(0, PHOTO_CREDIT_MAX) : '',
    takenAt: photo.takenAt,
    participantIds,
  };
}

/**
 * Whether a club shares its events' numbers on live.axti.me (phase-18 P18.7). Off unless turned on.
 * @param {{ settings: Record<string, unknown> }} club
 */
export const sharesStats = (club) => club.settings.shareStatsOnLive === true;

/** The most classes and heats an event's numbers carry (live's limits, sync-protocol.md). */
export const NUMBERS_MAX_CLASSES = 100;
export const NUMBERS_MAX_HEATS = 20;

/**
 * What the event stats page counts, as far as it goes on a public page (phase-18 P18.7). Only
 * counts: never a name, paid, checked in, tech or a member id (rm-live non-negotiable 4). Sent in
 * the `stats` change as `numbers` when the club shares its event stats on live.axti.me.
 * @typedef {object} WireNumbersInput The parts of `eventReport` (domain/stats/eventReport.js) read.
 * @property {{ entries: number, drivers: number, firstTimers: number,
 *   classes: readonly { name: string, count: number }[] }} people
 * @property {{ runs: number, cones: number, dnfs: number, reruns: number }} runs
 * @property {{ runsPerHour: number,
 *   heats: readonly { session: number, runs: number, runsPerHour: number }[] }} flow
 */

/**
 * @param {WireNumbersInput} report
 */
export function numbersData({ people, runs, flow }) {
  return {
    entries: people.entries,
    drivers: people.drivers,
    firstTimers: people.firstTimers,
    runs: runs.runs,
    cones: runs.cones,
    dnfs: runs.dnfs,
    reruns: runs.reruns,
    runsPerHour: flow.runsPerHour,
    heats: flow.heats
      .slice(0, NUMBERS_MAX_HEATS)
      .map((h) => ({ session: h.session, runs: h.runs, runsPerHour: h.runsPerHour })),
    classes: people.classes
      .slice(0, NUMBERS_MAX_CLASSES)
      .map((c) => ({ name: c.name, count: c.count })),
  };
}
