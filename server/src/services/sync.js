// SPDX-License-Identifier: AGPL-3.0-only

// Live results sync, the RM side (phase-10 P10.1). Migration 010's triggers note each change to a
// published event in the outbox, in the same transaction as the change. This service publishes
// and pauses events, turns the waiting changes into requests for the live server (per club, since
// a key belongs to one club) and, once the server has taken a request, removes what it
// covered. The sender (P10.3) does the HTTP. See conversion/sync-protocol.md.

import { randomUUID } from 'node:crypto';
import { announcementsRepo } from '../db/repos/announcements.js';
import { clubsRepo } from '../db/repos/clubs.js';
import { eventStatsRepo } from '../db/repos/eventStats.js';
import { eventsRepo } from '../db/repos/events.js';
import { multiDayRepo } from '../db/repos/multiDay.js';
import { participantsRepo } from '../db/repos/participants.js';
import { photosRepo } from '../db/repos/photos.js';
import { runGroupsRepo } from '../db/repos/runGroups.js';
import { runsRepo } from '../db/repos/runs.js';
import { seasonsRepo } from '../db/repos/seasons.js';
import { settingsRepo } from '../db/repos/settings.js';
import { syncRepo } from '../db/repos/sync.js';
import { photoSettingsOf } from '../domain/photos/settings.js';
import { uploadWindow } from '../domain/photos/uploads.js';
import {
  eventData,
  numbersData,
  PROTOCOL,
  participantData,
  photoData,
  runData,
  sharesStats,
} from '../domain/sync/wire.js';
import { VERSION } from '../version.js';
import { createCombiner } from './combined.js';
import { createStatsService } from './stats.js';

/** @typedef {import('../db/repos/sync.js').ChangeKind} ChangeKind */

/**
 * @typedef {object} Change
 * @property {number} id
 * @property {ChangeKind} kind
 * @property {number} rowId
 * @property {boolean} deleted
 * @property {unknown} data Null when deleted.
 */

/**
 * @typedef {object} EventChanges
 * @property {string} liveId
 * @property {boolean} full The whole event: the server drops rows that aren't in it.
 * @property {Change[]} changes
 */

/**
 * One request for the live server, and what to clear once it has been taken.
 * @typedef {object} Batch
 * @property {number} clubId
 * @property {string} key The club key.
 * @property {{ protocol: number, rmVersion: string, epoch: string, events: EventChanges[] }} body
 * @property {number[]} outboxIds Changes sent one by one.
 * @property {{ eventId: number, liveId: string, changeId: number, fullGen: number }[]} full
 *   Events sent whole, and which ask for a whole send each answers.
 * @property {Map<string, number>} eventIds liveId → local event id (absent for removed events).
 */

/**
 * What the live server answers for each event in a batch.
 * @typedef {{ liveId: string, url?: string | null, resync?: boolean }} EventReply
 */

/** Changes per request, besides whole events (which go in one piece). */
export const MAX_CHANGES = 2000;

/** The settings key of this install's sync epoch: renewed by each restore. */
export const EPOCH_KEY = 'sync.epoch';

/**
 * The settings key listing clubs whose live server said it takes no photos: their photo changes
 * were dropped, so their events go whole once it does (phase-13 P13.7).
 */
export const NO_PHOTOS_KEY = 'sync.noPhotos';

/**
 * The settings key keeping, per shared published event, what its numbers were last noted for
 * (phase-18 P18.7), so a restart doesn't send every event's numbers again.
 */
export const NUMBERS_KEY = 'sync.numbersRevs';

/** Epoch ms of local midnight (the event day's end, for `sendToLive: after-event`). */
const localMidnight = (/** @type {number} */ y, /** @type {number} */ m, /** @type {number} */ d) =>
  new Date(y, m, d).getTime();

/**
 * Whether a club's live server takes photos: true, false, or null while not known (not asked
 * yet, or it couldn't be reached). Photo changes go only on true.
 * @typedef {(clubId: number) => boolean | null} PhotosFor
 */

/**
 * A photo whose public files the sender should make sure live holds.
 * @typedef {{ id: number, files: { sha256: string, file: string, size: 'display' | 'thumb' }[] }} PhotoFilesToSend
 */

/**
 * Whether a club's photos go to live's photo backups (P13.7): photos on, and not "never" sent to
 * live.
 * @param {import('../db/repos/clubs.js').Club} club
 */
function backupsWanted(club) {
  const settings = photoSettingsOf(club);
  return settings.enabled && settings.sendToLive !== 'never';
}

/**
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {() => number} [deps.clock]
 * @param {() => string} [deps.newId] Makes live ids (tests pass a counter).
 * @param {() => string} [deps.newEpoch] Makes sync epochs.
 * @param {{ eventReport: (event: import('../db/repos/events.js').Event) => any }} [deps.statsService]
 *   Builds event numbers (tests pass one that fails).
 */
export function createSync({
  db,
  clock = Date.now,
  newId = randomUUID,
  newEpoch = randomUUID,
  statsService = createStatsService({ db }),
}) {
  const sync = syncRepo(db);
  const events = eventsRepo(db);
  const seasons = seasonsRepo(db);
  const runGroups = runGroupsRepo(db);
  const announcements = announcementsRepo(db);
  const participants = participantsRepo(db);
  const runs = runsRepo(db);
  const stats = eventStatsRepo(db);
  const settings = settingsRepo(db);
  const multiDay = multiDayRepo(db);
  const combiner = createCombiner({ db });
  const photos = photosRepo(db);
  const clubs = clubsRepo(db);

  /**
   * An event's `stats` change: the stored TTOD block, with the event's numbers when its club
   * shares them on live.axti.me and `numbers: null` when it doesn't, so live drops numbers it
   * had (phase-18 P18.7). Null when the event has no stats yet.
   * @param {number} eventId
   */
  function statsPayload(eventId) {
    const block = stats.get(eventId);
    if (!block) return null;
    const event = events.getById(eventId);
    const club = event ? clubs.getById(event.clubId) : null;
    if (!event || !club || !sharesStats(club)) return { ...block, numbers: null };
    try {
      return { ...block, numbers: numbersData(statsService.eventReport(event)) };
    } catch {
      // The numbers are extra: an event whose report fails still sends its TTOD block, and the
      // field left out keeps what live has, rather than holding up every club's results. Its key
      // is forgotten, so the next send notes its numbers again and tries once more.
      forgetNumbersKey(eventId);
      return block;
    }
  }

  /** @param {number} eventId */
  function forgetNumbersKey(eventId) {
    const stored = settings.get(NUMBERS_KEY, {});
    if (!stored || typeof stored !== 'object' || !(String(eventId) in stored)) return;
    const { [String(eventId)]: _, ...rest } = /** @type {Record<string, string>} */ (stored);
    settings.set(NUMBERS_KEY, rest);
  }

  /**
   * Notes a `stats` change for each published event of a sharing club whose numbers may have
   * moved since they were last noted: its entries or runs, its date, or the club's earlier events
   * (first-timers) changed. The event_stats triggers only see the TTOD block change. Runs at the
   * start of each send, inside its transaction, so the numbers follow at the pace of the results
   * and what was noted is kept (in settings) only if the send's notes are.
   */
  function noteMovedNumbers() {
    const sharing = clubs
      .list()
      .filter(sharesStats)
      .map((c) => c.id);
    const stored = settings.get(NUMBERS_KEY, {});
    /** @type {Record<string, string>} */
    const was = stored && typeof stored === 'object' ? /** @type {any} */ (stored) : {};
    /** @type {Record<string, string>} */
    const now = {};
    let changed = false;
    for (const { eventId, key } of sync.statsRevs(sharing)) {
      now[eventId] = key;
      if (was[eventId] === key) continue;
      sync.noteStats(eventId);
      changed = true;
    }
    if (changed || Object.keys(was).length !== Object.keys(now).length) {
      settings.set(NUMBERS_KEY, now);
    }
  }

  /**
   * What live shows of each photo, for one event's photos (null: shown as removed).
   * @param {number} eventId
   * @param {import('../db/repos/photos.js').Photo[]} list
   * @returns {Map<number, ReturnType<typeof photoData>>}
   */
  function photoRecords(eventId, list) {
    /** @type {Map<number, ReturnType<typeof photoData>>} */
    const out = new Map();
    if (list.length === 0) return out;
    const event = events.getById(eventId);
    const club = event ? clubs.getById(event.clubId) : null;
    if (!club) return out;
    const settings = photoSettingsOf(club);
    const entries = new Map(participants.listByEvent(eventId).map((p) => [p.id, p]));
    const tags = photos.carsOf(list.map((p) => p.id));
    for (const photo of list) {
      if (photo.eventId !== eventId) continue;
      const tagged = (tags.get(photo.id) ?? []).flatMap((id) => {
        const entry = entries.get(id);
        return entry ? [{ id, photoOptOut: entry.photoOptOut }] : [];
      });
      const entry =
        photo.participantId === null ? null : (entries.get(photo.participantId) ?? null);
      out.set(photo.id, photoData(photo, { settings, tags: tagged, entry }));
    }
    return out;
  }

  /** This install's epoch, made on first use. @returns {string} */
  function currentEpoch() {
    const epoch = settings.get(EPOCH_KEY, null);
    if (typeof epoch === 'string') return epoch;
    const made = newEpoch();
    settings.set(EPOCH_KEY, made);
    return made;
  }

  /** @param {import('../db/repos/events.js').Event} event */
  function eventPayload(event) {
    const group = event.multiDayId === null ? null : multiDay.getById(event.multiDayId);
    return eventData(event, {
      seasonName: String(seasons.getById(event.seasonId)?.year ?? ''),
      runGroups: runGroups.list(event.id),
      announcements: announcements.listByEvent(event.id),
      multiDay: group && {
        name: group.name,
        dayNumber: event.dayNumber,
        pointsFrom: group.pointsFrom,
        missingDay: group.missingDay,
        days: group.days.map((d) => {
          const state = sync.state(d.eventId);
          return { liveId: state?.enabled ? state.liveId : null, date: d.date, name: d.name };
        }),
      },
    });
  }

  /**
   * Each entry's combined results and day bests, on day 2 or later of a multi-day event; null
   * otherwise (phase-14 P14.7).
   * @param {number} eventId
   * @returns {Map<number, import('../domain/sync/wire.js').WireCombinedInput> | null}
   */
  function combinedOf(eventId) {
    const event = events.getById(eventId);
    if (!event || event.multiDayId === null || event.dayNumber < 2) return null;
    const stored = participants.combinedByEvent(eventId);
    const bests = combiner.dayBests(event);
    return new Map([...stored].map(([id, c]) => [id, { ...c, ...bests.get(id) }]));
  }

  /**
   * Reads an event's rows lazily, once per batch.
   * @param {number} eventId
   */
  function eventReader(eventId) {
    /** @type {Map<number, object> | null} */
    let drivers = null;
    /** @type {Map<number, object> | null} */
    let runRows = null;
    /** @type {Map<number, ReturnType<typeof photoData>> | null} */
    let photoRows = null;
    return {
      event: () => {
        const event = events.getById(eventId);
        return event ? eventPayload(event) : null;
      },
      participant(/** @type {number} */ id) {
        if (!drivers) {
          const results = participants.resultsByEvent(eventId);
          const combined = combinedOf(eventId);
          drivers = new Map(
            participants
              .listByEvent(eventId)
              .map((p) => [
                p.id,
                participantData(p, results.get(p.id), combined && (combined.get(p.id) ?? {})),
              ]),
          );
        }
        return drivers.get(id) ?? null;
      },
      run(/** @type {number} */ id) {
        if (!runRows) runRows = new Map(runs.listByEvent(eventId).map((r) => [r.id, runData(r)]));
        return runRows.get(id) ?? null;
      },
      photo(/** @type {number} */ id) {
        if (!photoRows) photoRows = photoRecords(eventId, photos.listByEvent(eventId));
        return photoRows.get(id) ?? null;
      },
      stats: () => statsPayload(eventId),
    };
  }

  /**
   * The whole event, every row carrying the same fresh change id.
   * @param {number} eventId
   * @param {number} changeId
   * @param {{ withPhotos?: boolean }} [options] Photos only to a live server that takes them.
   * @returns {Change[]}
   */
  function fullChanges(eventId, changeId, { withPhotos = true } = {}) {
    const event = events.getById(eventId);
    if (!event) return [];
    const results = participants.resultsByEvent(eventId);
    const combined = combinedOf(eventId);
    /** @type {Change[]} */
    const changes = [
      { id: changeId, kind: 'event', rowId: 0, deleted: false, data: eventPayload(event) },
    ];
    for (const p of participants.listByEvent(eventId)) {
      const data = participantData(p, results.get(p.id), combined && (combined.get(p.id) ?? {}));
      changes.push({ id: changeId, kind: 'participant', rowId: p.id, deleted: false, data });
    }
    for (const r of runs.listByEvent(eventId)) {
      changes.push({ id: changeId, kind: 'run', rowId: r.id, deleted: false, data: runData(r) });
    }
    const s = statsPayload(eventId);
    if (s) changes.push({ id: changeId, kind: 'stats', rowId: 0, deleted: false, data: s });
    // Only the photos live shows: a whole send removes the ones it leaves out.
    if (withPhotos) {
      for (const [rowId, data] of photoRecords(eventId, photos.listByEvent(eventId))) {
        if (data) changes.push({ id: changeId, kind: 'photo', rowId, deleted: false, data });
      }
    }
    return changes;
  }

  return {
    /**
     * Publishes an event to the live server (or turns a paused one back on). The first time it
     * gets its live id. The whole event goes with the next send.
     * @param {number} eventId
     * @returns {import('../db/repos/sync.js').SyncState | null} Null when there is no such event.
     */
    publish(eventId) {
      return db.transaction(() => {
        const event = events.getById(eventId);
        if (!event) return null;
        const liveId = sync.state(eventId)?.liveId ?? newId();
        sync.publish({ eventId, clubId: event.clubId, liveId });
        return sync.state(eventId);
      });
    },

    /** Stops sending an event's changes. It stays on the live server. @param {number} eventId */
    pause(eventId) {
      db.transaction(() => sync.pause(eventId));
    },

    /**
     * The event as a whole send would carry it, by `kind:rowId` (what the live server should
     * show once it is up to date).
     * @param {number} eventId
     * @returns {Record<string, unknown>}
     */
    snapshot(eventId) {
      return Object.fromEntries(
        fullChanges(eventId, 0).map((c) => [`${c.kind}:${c.rowId}`, c.data]),
      );
    },

    /** This install's sync epoch (made on first use); a restore renews it. */
    epoch: currentEpoch,

    /**
     * Sends an event whole next time (the Resync button), and asks live again which of its photo
     * files it holds.
     * @param {number} eventId
     */
    resync(eventId) {
      db.transaction(() => {
        sync.needFull(eventId);
        photos.clearLiveFiles({ eventId });
      });
    },

    /**
     * After a restore: change ids may have gone back, so every published event goes whole.
     */
    afterRestore() {
      db.transaction(() => {
        // The restored outbox may hand out change ids the server has already seen. A new epoch
        // tells it to take the next whole sends as the truth and drop deltas from before.
        settings.set(EPOCH_KEY, newEpoch());
        sync.needFull();
      });
    },

    /**
     * The requests to send now, per club that has a key: each event that goes whole in a request
     * of its own (so one big event can't push a request past the server's size limit), then one
     * request with that club's waiting changes. Each club's changes are read on their own, so a
     * club whose key the server refuses can't hold up the others. Changes of clubs without a key
     * wait; those of clubs that no longer exist are dropped.
     * @param {{ maxChanges?: number, photosFor?: PhotosFor }} [options] `photosFor`: photo
     *   changes go only to clubs whose live server takes photos, and while that isn't known a
     *   club's events aren't sent whole (a whole send without its photos would take them off
     *   live). Without it, no photos are sent.
     * @returns {Batch[]}
     */
    takeBatches({ maxChanges = MAX_CHANGES, photosFor = () => false } = {}) {
      return db.transaction(() => {
        sync.dropOrphans();
        noteMovedNumbers();
        const epoch = currentEpoch();
        /** @param {number} clubId @param {string} key @returns {Batch} */
        const newBatch = (clubId, key) => ({
          clubId,
          key,
          body: { protocol: PROTOCOL, rmVersion: VERSION, epoch, events: [] },
          outboxIds: [],
          full: [],
          eventIds: new Map(),
        });
        /** @type {Batch[]} */
        const batches = [];
        const states = sync.states();

        for (const { clubId, key } of sync.keyedClubs()) {
          const takesPhotos = photosFor(clubId);
          const withPhotos = takesPhotos === true;
          // A live server without photos: photo changes noted since the last look go.
          if (takesPhotos === false) sync.dropPhotoChanges(clubId);
          // Whole events first; their waiting changes are covered by them.
          /** @type {Set<string>} */
          const sentWhole = new Set();
          for (const state of states) {
            if (state.clubId !== clubId || !state.enabled || !state.needsFull) continue;
            if (takesPhotos === null) {
              sentWhole.add(state.liveId); // its changes wait for the whole send too
              continue;
            }
            const changeId = sync.nextChangeId();
            const changes = fullChanges(state.eventId, changeId, { withPhotos });
            // The server refuses a whole send without its `event` row (and the whole request with
            // it). The event is gone; its removal goes as a single change instead.
            if (changes.length === 0) continue;
            const batch = newBatch(clubId, key);
            batch.body.events.push({ liveId: state.liveId, full: true, changes });
            batch.full.push({
              eventId: state.eventId,
              liveId: state.liveId,
              changeId,
              fullGen: state.fullGen,
            });
            batch.eventIds.set(state.liveId, state.eventId);
            sentWhole.add(state.liveId);
            batches.push(batch);
          }

          const batch = newBatch(clubId, key);
          /** @type {Map<string, EventChanges>} */
          const byLiveId = new Map();
          /** @type {Map<number, ReturnType<typeof eventReader>>} */
          const readers = new Map();
          for (const row of sync.pending({ limit: maxChanges, clubId, photos: withPhotos })) {
            if (sentWhole.has(row.liveId)) continue;
            let reader = readers.get(row.eventId);
            if (!reader) {
              reader = eventReader(row.eventId);
              readers.set(row.eventId, reader);
            }
            /** @type {unknown} */
            let data = null;
            if (!row.deleted) {
              if (row.kind === 'event') data = reader.event();
              else if (row.kind === 'participant') data = reader.participant(row.rowId);
              else if (row.kind === 'run') data = reader.run(row.rowId);
              else if (row.kind === 'photo') data = reader.photo(row.rowId);
              else data = reader.stats();
            }
            let entry = byLiveId.get(row.liveId);
            if (!entry) {
              entry = { liveId: row.liveId, full: false, changes: [] };
              byLiveId.set(row.liveId, entry);
              batch.body.events.push(entry);
              // A removed event has no state any more; its id may already belong to a new event.
              if (sync.state(row.eventId)?.liveId === row.liveId) {
                batch.eventIds.set(row.liveId, row.eventId);
              }
            }
            // A row that is gone is sent as removed, whatever the note said.
            entry.changes.push({
              id: row.id,
              kind: row.kind,
              rowId: row.rowId,
              deleted: data === null,
              data,
            });
            batch.outboxIds.push(row.id);
          }
          if (batch.body.events.length > 0) batches.push(batch);
        }
        return batches;
      });
    },

    /**
     * The live server took a batch: clear what it covered and note what it said.
     * @param {Batch} batch
     * @param {{ events?: EventReply[] }} reply
     */
    ack(batch, reply) {
      const at = clock();
      db.transaction(() => {
        sync.removeSent(batch.outboxIds);
        for (const f of batch.full) sync.removeCoveredBy(f.liveId, f.changeId);
        const fullGens = new Map(batch.full.map((f) => [f.liveId, f.fullGen]));
        const replies = new Map((reply.events ?? []).map((e) => [e.liveId, e]));
        for (const liveId of batch.eventIds.keys()) {
          const r = replies.get(liveId);
          sync.recordSend(liveId, { at, url: r?.url ?? null, fullGen: fullGens.get(liveId) });
          // By live id: the local event id may belong to another event by now.
          const state = sync.stateByLiveId(liveId);
          if (r?.resync && state) sync.needFull(state.eventId);
        }
      });
    },

    /**
     * A send failed: note why on each event in it. The changes stay and go again.
     * @param {Batch} batch
     * @param {string} error
     * @param {{ offline?: boolean }} [options] `offline`: the server could not be reached at all.
     */
    failed(batch, error, { offline = false } = {}) {
      const at = clock();
      db.transaction(() => {
        for (const liveId of batch.eventIds.keys()) {
          sync.recordSend(liveId, { at, error, offline });
        }
      });
    },

    /**
     * What a club's live server said about photos (its `hello` capabilities). Without them its
     * photo changes are dropped; once it takes photos, its events that missed them go whole.
     * @param {number} clubId
     * @param {boolean} takesPhotos
     */
    setPhotoCapability(clubId, takesPhotos) {
      db.transaction(() => {
        const stored = settings.get(NO_PHOTOS_KEY, []);
        const without = new Set(Array.isArray(stored) ? stored.map(Number) : []);
        if (!takesPhotos) {
          sync.dropPhotoChanges(clubId);
          if (!without.has(clubId)) settings.set(NO_PHOTOS_KEY, [...without, clubId]);
          return;
        }
        if (!without.has(clubId)) return;
        for (const s of sync.states()) if (s.clubId === clubId) sync.needFull(s.eventId);
        without.delete(clubId);
        settings.set(NO_PHOTOS_KEY, [...without]);
      });
    },

    /**
     * Photos whose public files live may not hold yet and that live shows, a page at a time
     * (from `afterId`). With `sendToLive: after-event`, only photos of events whose day has
     * ended. `nextAfterId` is where the next page starts, or null after the last.
     * @param {number} clubId
     * @param {{ afterId?: number, limit?: number }} [page]
     * @returns {{ items: PhotoFilesToSend[], nextAfterId: number | null }}
     */
    photoFilesToSend(clubId, { afterId = 0, limit = 100 } = {}) {
      const club = clubs.getById(clubId);
      if (!club) return { items: [], nextAfterId: null };
      const settingsNow = photoSettingsOf(club);
      const found = photos.listForLiveFiles(clubId, { afterId, limit });
      /** @type {Map<number, import('../db/repos/photos.js').Photo[]>} */
      const byEvent = new Map();
      for (const photo of found) {
        const list = byEvent.get(/** @type {number} */ (photo.eventId)) ?? [];
        list.push(photo);
        byEvent.set(/** @type {number} */ (photo.eventId), list);
      }
      /** @type {PhotoFilesToSend[]} */
      const items = [];
      for (const [eventId, list] of byEvent) {
        if (settingsNow.sendToLive === 'after-event') {
          const event = events.getById(eventId);
          if (!event || uploadWindow(event.date, localMidnight).closesAt > clock()) continue;
        }
        const records = photoRecords(eventId, list);
        for (const photo of list) {
          if (!records.get(photo.id)) continue;
          items.push({
            id: photo.id,
            files: [
              {
                sha256: /** @type {string} */ (photo.sha256),
                file: /** @type {string} */ (photo.displayFile),
                size: 'display',
              },
              {
                sha256: /** @type {string} */ (photo.thumbSha256),
                file: /** @type {string} */ (photo.thumbFile),
                size: 'thumb',
              },
            ],
          });
        }
      }
      items.sort((a, b) => a.id - b.id);
      return {
        items,
        nextAfterId: found.length < limit ? null : (found.at(-1)?.id ?? null),
      };
    },

    /**
     * A page of the club's photos whose files live's private photo backups may not hold (P13.7,
     * live L21): every file each photo has (original, display copy, thumbnail). Nothing while
     * the club's photos are off or never go to live.
     * @param {number} clubId
     * @param {{ afterId?: number, limit?: number }} [page]
     * @returns {{ items: { id: number, files: { sha256: string, file: string }[] }[], nextAfterId: number | null }}
     */
    photoBackupsToSend(clubId, { afterId = 0, limit = 100 } = {}) {
      const club = clubs.getById(clubId);
      if (!club || !backupsWanted(club)) return { items: [], nextAfterId: null };
      const found = photos.listForBackup(clubId, { afterId, limit });
      return {
        items: found.map((photo) => ({
          id: photo.id,
          files: /** @type {[string | null, string | null][]} */ ([
            [photo.originalSha256, photo.originalFile],
            [photo.sha256, photo.displayFile],
            [photo.thumbSha256, photo.thumbFile],
          ])
            .filter(([sha, file]) => sha !== null && file !== null)
            .map(([sha, file]) => ({ sha256: String(sha), file: String(file) })),
        })),
        nextAfterId: found.length < limit ? null : (found.at(-1)?.id ?? null),
      };
    },

    /**
     * Live's photo backups hold these files (`sent`, by SHA-256) of these photos. With "Keep
     * originals until they are on live" (the default), their local originals go: returns the
     * files to delete, after this.
     * @param {number} clubId
     * @param {readonly { id: number, sent: readonly string[] }[]} items
     * @returns {string[]}
     */
    photoBackupsOnLive(clubId, items) {
      if (items.length === 0) return [];
      const club = clubs.getById(clubId);
      const clearOriginals = club ? photoSettingsOf(club).keepOriginals === 'until-live' : false;
      const at = clock();
      return db.transaction(() => photos.markBackedUp(clubId, items, at, { clearOriginals }));
    },

    /**
     * Files to take off the club's photo backups on live, each with whether it must stay
     * because another of the club's photos has it.
     * @param {number} clubId
     * @returns {{ sha256: string, stillUsed: boolean }[]}
     */
    photoBackupRemovals: (clubId) =>
      photos
        .backupRemovals(clubId)
        .map((sha256) => ({ sha256, stillUsed: photos.fileStillUsed(clubId, sha256) })),

    /** @param {number} clubId @param {string} sha256 */
    photoBackupRemoved: (clubId, sha256) => photos.backupRemoved(clubId, sha256),

    /** Whether the club has photo backups to send or take off live. @param {number} clubId */
    photoBackupsWaiting(clubId) {
      const club = clubs.getById(clubId);
      if (!club) return false;
      return (
        photos.hasBackupRemovals(clubId) || (backupsWanted(club) && photos.hasBackupWaiting(clubId))
      );
    },

    /**
     * Live said it holds these photos' public files.
     * @param {readonly number[]} ids
     */
    photoFilesOnLive(ids) {
      if (ids.length === 0) return;
      const at = clock();
      db.transaction(() => photos.markLiveFiles(ids, at));
    },

    /**
     * Whether a club has results changes waiting (photo files wait for them), photo changes
     * included when `photos`.
     * @param {number} clubId
     * @param {{ photos?: boolean }} [options]
     */
    hasPending: (clubId, options) => sync.hasPending(clubId, options),

    /** Clubs with a key. */
    keyedClubs: () => sync.keyedClubs(),

    /**
     * Whether a club has anything for the next send: waiting changes or an event to send whole.
     * @param {number} clubId
     */
    needsSend(clubId) {
      if (sync.hasPending(clubId)) return true;
      if (sync.states().some((s) => s.clubId === clubId && s.enabled && s.needsFull)) return true;
      return photos.hasLiveFilesWaiting(clubId) || this.photoBackupsWaiting(clubId);
    },

    /**
     * A club's send couldn't start (its live server's capabilities couldn't be read): note why on
     * each of its published events, as a failed send would.
     * @param {number} clubId
     * @param {string} error
     * @param {{ offline?: boolean }} [options]
     */
    failedClub(clubId, error, { offline = false } = {}) {
      const at = clock();
      db.transaction(() => {
        for (const s of sync.states()) {
          if (s.clubId === clubId && s.enabled) sync.recordSend(s.liveId, { at, error, offline });
        }
      });
    },

    /** @param {number} eventId */
    state: (eventId) => sync.state(eventId),
    pendingCounts: () => sync.pendingCounts(),
    /** @param {number} clubId */
    clubKey: (clubId) => sync.clubKey(clubId),
    /** @param {number} clubId */
    liveClub: (clubId) => sync.liveClub(clubId),
    /** @param {number} clubId @param {import('../db/repos/sync.js').LiveClub} liveClub */
    setLiveClub: (clubId, liveClub) => sync.setLiveClub(clubId, liveClub),
    /**
     * @param {number} clubId
     * @param {string | null} key
     * @param {import('../db/repos/sync.js').LiveClub | null} [liveClub] Which club on live it is.
     */
    setClubKey(clubId, key, liveClub = null) {
      db.transaction(() => {
        // Live's photo backups are kept: `notePhotoBackupClub` forgets them once `hello` says the
        // key is for another club on live (a key pasted by hand carries no club to compare).
        sync.setClubKey(clubId, key, liveClub);
        // A new key may be another club on the live server: send its events whole, and ask
        // again which photo files it holds.
        if (key) for (const s of sync.states()) if (s.clubId === clubId) sync.needFull(s.eventId);
        if (key) photos.clearLiveFiles({ clubId });
      });
    },

    /**
     * Notes which club on live the club's photo backups are kept for, as `hello` names it (its
     * address). When the key now belongs to another club there, what the old one held is
     * forgotten, so everything goes again; relinking the same club (after a restore, say) keeps
     * it, so nothing is sent twice and "Fetch photos from live" still works.
     * @param {number} clubId
     * @param {string} liveClubUrl
     * @returns {{ changed: boolean, originalsOnlyOnOldClub: number }} `originalsOnlyOnOldClub`:
     *   originals already deleted here, which the new club's backups can't get.
     */
    notePhotoBackupClub(clubId, liveClubUrl) {
      const key = `photoBackupLiveClub:${clubId}`;
      return db.transaction(() => {
        const before = settings.get(key);
        if (before === liveClubUrl) return { changed: false, originalsOnlyOnOldClub: 0 };
        settings.set(key, liveClubUrl);
        if (typeof before !== 'string') return { changed: false, originalsOnlyOnOldClub: 0 };
        const originalsOnlyOnOldClub = photos.countClearedOriginals(clubId);
        photos.clearBackups(clubId);
        return { changed: true, originalsOnlyOnOldClub };
      });
    },
  };
}
