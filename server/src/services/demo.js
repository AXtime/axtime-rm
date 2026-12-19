// SPDX-License-Identifier: AGPL-3.0-only

// The demo club: a made-up club that sits beside the install's real clubs, for trying the app,
// training volunteers and screenshots. It has about 150 members, a login for every role, a
// season of finished events with points and standings (one of them a two-day weekend with
// combined results), and today's event half way through its first heat, with cars queued,
// workers at their stations and a PIN for every event-day role. The demo timer
// (services/demoTimer.js) can then keep today's event running.
//
// Adding it touches nothing outside the demo club, and removing it deletes only that club: the
// install remembers which club is the demo (settings key `demo`), so a real club that happens
// to use the short name "demo" is never mistaken for it. Runs go through the real timing
// service, so the demo is scored exactly like a real event.
//
// With the photo files (`photoFiles`), the demo also has photos turned on and sample photos
// (domain/demoPhotos.js): a saved car photo for most members' cars, which their entries at today's
// event start with, and approved event photos tagged with the drivers they show. They are written
// to the photos folder and deleted with the demo club.

import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../auth/password.js';
import { auditRepo } from '../db/repos/audit.js';
import { clubsRepo } from '../db/repos/clubs.js';
import { eventsRepo } from '../db/repos/events.js';
import { memberCarsRepo } from '../db/repos/memberCars.js';
import { membersRepo } from '../db/repos/members.js';
import { multiDayRepo } from '../db/repos/multiDay.js';
import { participantsRepo } from '../db/repos/participants.js';
import { photosRepo } from '../db/repos/photos.js';
import { pointsTablesRepo } from '../db/repos/pointsTables.js';
import { DEFAULT_RUN_GROUPS, runGroupsRepo } from '../db/repos/runGroups.js';
import { runsRepo } from '../db/repos/runs.js';
import { seasonClassesRepo } from '../db/repos/seasonClasses.js';
import { seasonPointsRepo } from '../db/repos/seasonPoints.js';
import { seasonsRepo } from '../db/repos/seasons.js';
import { sessionsRepo } from '../db/repos/sessions.js';
import { settingsRepo } from '../db/repos/settings.js';
import { usersRepo } from '../db/repos/users.js';
import { workerCheckinsRepo } from '../db/repos/workerCheckins.js';
import { workerPinsRepo } from '../db/repos/workerPins.js';
import { classPreset } from '../domain/classes/presets.js';
import {
  DEMO_FUN_CLASS,
  DEMO_NO_SHOW_RATE,
  DEMO_POINTS_TABLES,
  DEMO_SEASON,
  demoEvents,
  demoFinishTimes,
  demoLastSeason,
  demoMembers,
  demoRun,
  seededRandom,
} from '../domain/demo.js';
import { DEMO_PHOTO_CREDIT, demoCarPhotoName, planDemoEventPhotos } from '../domain/demoPhotos.js';
import { cleanJpeg } from '../domain/photos/jpeg.js';
import { DEFAULT_PHOTO_SETTINGS, PHOTO_LIMITS } from '../domain/photos/settings.js';
import { DEFAULT_STATIONS } from '../domain/workers/stations.js';
import { carryOverService } from './carryOver.js';
import { giveSavedCarPhoto } from './photos.js';

/** The sample photos, each as `<name>-d.jpg` (display copy) and `<name>-t.jpg` (thumbnail). */
export const DEMO_PHOTOS_DIR = fileURLToPath(new URL('../assets/demo-photos', import.meta.url));
/** Event photos at today's event and at each finished day. */
export const DEMO_PHOTOS_TODAY = 6;
export const DEMO_PHOTOS_PAST = 4;

/** Install setting that names the demo club: `{ clubId }`. */
export const DEMO_SETTINGS_KEY = 'demo';

export const DEMO_CLUB = Object.freeze({ name: 'Demo Autocross Club', shortName: 'demo' });

/** Every demo login uses this password; they can only reach the demo club. */
export const DEMO_PASSWORD = 'demo';

/** One login per club role. */
export const DEMO_LOGINS = Object.freeze([
  { username: 'demo-admin', role: 'club_admin', displayName: 'Demo Club Admin' },
  { username: 'demo-eventadmin', role: 'event_admin', displayName: 'Demo Event Admin' },
  { username: 'demo-timekeeper', role: 'time_keeper', displayName: 'Demo Time Keeper' },
  { username: 'demo-registrar', role: 'registrar', displayName: 'Demo Registrar' },
  { username: 'demo-queuer', role: 'car_queuer', displayName: 'Demo Car Queuer' },
  { username: 'demo-cones', role: 'cone_counter', displayName: 'Demo Cone Counter' },
  { username: 'demo-tech', role: 'tech_inspector', displayName: 'Demo Tech Inspector' },
  { username: 'demo-checkin', role: 'worker_checkin', displayName: 'Demo Worker Check-in' },
]);

/** Today's event PINs, one per event-day role (easy to type on a phone). */
export const DEMO_PINS = Object.freeze({
  time_keeper: '111111',
  registrar: '222222',
  car_queuer: '333333',
  cone_counter: '444444',
  tech_inspector: '555555',
  worker_checkin: '666666',
});

export const DEMO_SEED = 20140412;
export const DEMO_MEMBERS = 150;
export const DEMO_RUNS_PER_DRIVER = 4;
/** Cars waiting in today's queue when the demo is added. */
export const DEMO_QUEUE_LENGTH = 6;
/** How long the demo PINs work: the most the PIN page allows. */
const PIN_LIFE_MS = 7 * 24 * 60 * 60 * 1000;

const ACTOR = 'demo';
/** Runs between pauses while adding (a few hundred milliseconds of work on a Pi). */
const PAUSE_EVERY = 20;

/**
 * @typedef {object} DemoStatus
 * @property {number} clubId
 * @property {string} shortName
 * @property {string} name
 * @property {number | null} todayEventId Today's event when the demo was added.
 * @property {number | null} seasonYear The demo season's year.
 */

/**
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {ReturnType<typeof import('./timing.js').createTimingService>} deps.timing
 * @param {() => number} [deps.clock] Epoch ms.
 * @param {Partial<typeof import('../auth/password.js').SCRYPT_PARAMS>} [deps.hashParams] Faster hashing
 *   in tests.
 * @param {string} [deps.uploadsDir] Where course maps are kept, to delete the demo's.
 * @param {import('./photos.js').PhotoFiles} [deps.photoFiles] Where photos are kept: with it the
 *   demo gets sample photos, and its photos' files are deleted with it.
 * @param {number} [deps.members] How many members (a smaller club makes tests quicker).
 * @param {() => Promise<void>} [deps.pause] Called every few runs while adding, so a server
 *   keeps answering other requests (the whole season takes several seconds, longer on a Pi).
 * @param {boolean} [deps.requireSetup] False lets the demo be added before the setup wizard: a
 *   public demo (`config.publicDemo`) has no owner and never shows the wizard.
 */
export function createDemoService({
  db,
  timing,
  clock = Date.now,
  hashParams,
  uploadsDir,
  photoFiles,
  members: memberCount = DEMO_MEMBERS,
  pause = () => new Promise((resolve) => setImmediate(resolve)),
  requireSetup = true,
}) {
  const settings = settingsRepo(db);
  const clubs = clubsRepo(db);
  /** @type {Promise<unknown> | null} */
  let adding = null;

  return {
    /**
     * The demo club, or null when there is none.
     * @returns {DemoStatus | null}
     */
    status() {
      const saved = /** @type {{ clubId?: number, todayEventId?: number } | undefined} */ (
        settings.get(DEMO_SETTINGS_KEY)
      );
      const club = saved?.clubId ? clubs.getById(saved.clubId) : null;
      if (!club) return null;
      const today = saved?.todayEventId ? eventsRepo(db).getById(saved.todayEventId) : null;
      return {
        clubId: club.id,
        shortName: club.shortName,
        name: club.name,
        todayEventId: today && today.clubId === club.id ? today.id : null,
        seasonYear: seasonsRepo(db).listByClub(club.id)[0]?.year ?? null,
      };
    },

    /** Whether the demo is being added right now. */
    get adding() {
      return adding !== null;
    },

    /**
     * Adds the demo club. Refused (ok: false) before the setup wizard is done, while another add
     * runs, or when a real club already uses the short name "demo"; an existing demo club is
     * left as it is.
     * @param {{ today: string }} options Today's date, YYYY-MM-DD, in the club's time zone.
     * @returns {Promise<{ ok: boolean, added: boolean, message: string, status: DemoStatus | null }>}
     */
    async add({ today }) {
      if (requireSetup && usersRepo(db).count() === 0) {
        return {
          ok: false,
          added: false,
          message:
            'Finish the setup wizard first (start the server and open it), then add the demo.',
          status: null,
        };
      }
      const existing = this.status();
      if (existing) {
        return {
          ok: true,
          added: false,
          message: `There is already a demo club (/c/${existing.shortName}). Nothing added.`,
          status: existing,
        };
      }
      if (adding) {
        return { ok: false, added: false, message: 'The demo club is being added.', status: null };
      }
      if (clubs.getByShortName(DEMO_CLUB.shortName)) {
        return {
          ok: false,
          added: false,
          message: `A club already uses the short name "${DEMO_CLUB.shortName}". Rename it to add the demo club.`,
          status: null,
        };
      }
      // Thousands of small commits: skip the per-commit flush while they run (db/sqlite.js).
      const run = db.withFastWrites(() => build(today));
      adding = run;
      try {
        const summary = await run;
        return {
          ok: true,
          added: true,
          message: `Added "${DEMO_CLUB.name}" (/c/${DEMO_CLUB.shortName}): ${summary.members} members, ${summary.events} events, ${summary.runs} runs.`,
          status: this.status(),
        };
      } catch (err) {
        // Half a demo is no use: take away whatever was made.
        removeClub();
        throw err;
      } finally {
        adding = null;
      }
    },

    /**
     * Refreshes the demo data: removes the demo club (as `remove` does, so no other club is
     * touched) and adds it again with today's dates, as if it had never been used. With no demo
     * club it just adds one. Refused while the demo is being added.
     * @param {{ today: string }} options Today's date, YYYY-MM-DD, in the club's time zone.
     * @returns {Promise<{ ok: boolean, added: boolean, message: string, status: DemoStatus | null }>}
     */
    async refresh({ today }) {
      if (adding) {
        return { ok: false, added: false, message: 'The demo club is being added.', status: null };
      }
      const removed = removeClub();
      if (!removed) return this.add({ today });
      let done;
      try {
        done = await this.add({ today });
      } catch (err) {
        throw new Error(`The demo club was removed, but adding it again failed: ${err}`);
      }
      if (!done.ok) {
        return {
          ...done,
          message: `The demo club was removed, but not added again: ${done.message}`,
        };
      }
      return { ...done, message: done.message.replace(/^Added/, 'Refreshed') };
    },

    /**
     * Removes the demo club and everything in it. Other clubs are never touched.
     * @returns {{ removed: boolean }}
     */
    remove() {
      if (adding) return { removed: false };
      return { removed: removeClub() };
    },
  };

  /** @returns {boolean} */
  function removeClub() {
    const saved = /** @type {{ clubId?: number } | undefined} */ (settings.get(DEMO_SETTINGS_KEY));
    // Course maps someone uploaded while trying the demo live outside the database.
    const maps = saved?.clubId
      ? eventsRepo(db)
          .listByClub(saved.clubId)
          .map((e) => eventsRepo(db).courseMapPath(e.id))
          .filter((p) => p !== null)
      : [];
    // Photo files too (the sample photos and any taken while trying the demo).
    const photoFilesOfClub = saved?.clubId ? photosRepo(db).filesOfClub(saved.clubId) : [];
    const eventIds = saved?.clubId
      ? eventsRepo(db)
          .listByClub(saved.clubId)
          .map((e) => e.id)
      : [];
    const removed = db.transaction(() => {
      const clubId = saved?.clubId;
      const found = clubId ? clubs.getById(clubId) : null;
      settings.remove(DEMO_SETTINGS_KEY);
      if (!found) return false;
      sessionsRepo(db).removeForClub(found.id);
      auditRepo(db).removeForClub(found.id);
      clubs.remove(found.id);
      auditRepo(db).record({ actor: ACTOR, action: 'demo.remove', detail: { clubId: found.id } });
      return true;
    });
    // The timing service may still hold the demo's events in memory.
    if (removed) timing.forgetAll();
    if (removed && uploadsDir) {
      for (const map of maps) {
        rmSync(path.join(uploadsDir, path.dirname(map)), { recursive: true, force: true });
      }
    }
    if (removed && photoFiles) {
      photoFiles.remove(photoFilesOfClub);
      for (const id of eventIds) photoFiles.removeEvent(id);
    }
    return removed;
  }

  /**
   * @param {string} today
   * @returns {Promise<{ members: number, events: number, runs: number }>}
   */
  async function build(today) {
    // Hash before any transaction: node:sqlite transactions must stay synchronous.
    const passwordHash = await hashPassword(DEMO_PASSWORD, hashParams);
    /** @type {[string, string][]} */
    const pinHashes = await Promise.all(
      Object.entries(DEMO_PINS).map(
        async ([role, pin]) =>
          /** @type {[string, string]} */ ([role, await hashPassword(pin, hashParams)]),
      ),
    );

    const rng = seededRandom(DEMO_SEED);
    const year = Number(today.slice(0, 4));
    const classes = [
      .../** @type {import('../domain/classes/validate.js').ClassDef[]} */ (
        classPreset('scca-2026')
      ),
      DEMO_FUN_CLASS,
    ];
    const classByName = new Map(classes.map((c) => [c.name, c]));
    const people = demoMembers(
      rng,
      memberCount,
      (name) => classByName.get(name)?.paxIndexE4 ?? 10000,
    );
    // The weekend's second day draws from its own stream, so the rest of the demo (today's
    // event above all) comes out the same as before the weekend was added.
    const weekendRng = seededRandom(DEMO_SEED + 1);
    const plan = demoEvents(rng, people, {
      today,
      count: DEMO_SEASON.totalEvents,
      weekendRng,
    });
    // What the club stats need (phase-18 P18.5), each from a stream of its own so the season's
    // entries and runs above come out the same: last season (and its runs), a few no-shows at
    // past events, and finish times spread through each day.
    const lastPlan = demoLastSeason(seededRandom(DEMO_SEED + 3), people, {
      firstDate: plan[0].date,
    });
    const noShowRng = seededRandom(DEMO_SEED + 4);
    const timesRng = seededRandom(DEMO_SEED + 5);
    const lastSeasonRuns = seededRandom(DEMO_SEED + 6);

    const { club, season, lastSeason, memberIds } = db.transaction(() => {
      const club = clubs.create(DEMO_CLUB);
      clubs.update(club.id, {
        settings: photoFiles
          ? { demo: true, photos: { ...DEFAULT_PHOTO_SETTINGS, enabled: true } }
          : { demo: true },
      });
      settings.set(DEMO_SETTINGS_KEY, { clubId: club.id });
      const users = usersRepo(db);
      for (const login of DEMO_LOGINS) {
        users.create({ clubId: club.id, email: '', passwordHash, ...login });
      }
      /** @param {number} y @param {Partial<Record<keyof typeof DEMO_SEASON, number>>} more */
      const addSeason = (y, more = {}) => {
        const made = seasonsRepo(db).create({ clubId: club.id, year: y, ...DEMO_SEASON, ...more });
        seasonClassesRepo(db).replaceAll(made.id, classes);
        pointsTablesRepo(db).replace(made.id, {
          class: [...DEMO_POINTS_TABLES.class],
          pax: [...DEMO_POINTS_TABLES.pax],
        });
        return made;
      };
      const lastSeason = addSeason(year - 1, {
        totalEvents: lastPlan.length,
        classMaxEvents: lastPlan.length - 1,
        paxMaxEvents: lastPlan.length - 1,
        eventsToQualify: Math.ceil(lastPlan.length / 2),
      });
      const season = addSeason(year);
      const members = membersRepo(db);
      const memberIds = people.map(
        (p) =>
          members.create({
            clubId: club.id,
            firstName: p.firstName,
            lastName: p.lastName,
            clubMemberNo: p.clubMemberNo,
            isMember: p.isMember,
            membershipExpiresOn: p.isMember ? `${year}-12-31` : null,
            dedicatedNumber: p.carNumber,
            dedicatedClass: p.className,
            lastClass: p.className,
            email: p.email,
            region: 'Demo Region',
            cars: [
              {
                year: p.carYear,
                make: p.carMake,
                model: p.carModel,
                color: p.carColor,
                description: '',
              },
            ],
          }).id,
      );
      auditRepo(db).record({ actor: ACTOR, clubId: club.id, action: 'demo.add' });
      return { club, season, lastSeason, memberIds };
    });

    let runs = 0;
    for (const planned of lastPlan) {
      runs += await addPastEvent(club.id, lastSeason.id, planned, lastSeasonRuns);
    }
    const pastEvents = plan.slice(0, -1);
    for (const planned of pastEvents) {
      runs += await addPastEvent(club.id, season.id, planned);
    }
    await pause();
    const todayPlan = /** @type {import('../domain/demo.js').DemoEvent} */ (plan.at(-1));
    const todayRun = await addTodayEvent(club.id, season.id, todayPlan, pinHashes);
    runs += todayRun.runs;
    settings.set(DEMO_SETTINGS_KEY, { clubId: club.id, todayEventId: todayRun.eventId });
    seasonPointsRepo(db).refreshMemberTotals(club.id);
    if (photoFiles) await addPhotos(photoFiles, club.id, todayRun.eventId);
    const events = lastPlan.length + plan.length + plan.filter((p) => p.nextDay).length;
    return { members: memberIds.length, events, runs };

    /**
     * The sample photos: a saved photo for each member's car that has one drawn (today's entries
     * then start with it, as a new entry does), and approved event photos at every event, tagged
     * with a driver of the car they show. Draws from its own random stream, so the rest of the
     * demo comes out the same with or without photos.
     * @param {import('./photos.js').PhotoFiles} files
     * @param {number} clubId
     * @param {number} todayEventId
     */
    async function addPhotos(files, clubId, todayEventId) {
      const photos = photosRepo(db);
      const memberCars = memberCarsRepo(db);
      /** @type {Map<string, { display: Uint8Array, thumb: Uint8Array, width: number, height: number }>} */
      const assets = new Map();
      const asset = (/** @type {string} */ name) => {
        let found = assets.get(name);
        if (!found) {
          const display = readAsset(`${name}-d.jpg`, PHOTO_LIMITS.display.maxDimension);
          const thumb = readAsset(`${name}-t.jpg`, PHOTO_LIMITS.thumb.maxDimension);
          found = {
            display: display.bytes,
            thumb: thumb.bytes,
            width: display.width,
            height: display.height,
          };
          assets.set(name, found);
        }
        return found;
      };
      /**
       * Writes a photo's two copies and makes its record, approved.
       * @param {{ owner: number | 'members', name: string, eventId: number | null,
       *   kind: 'vehicle' | 'event', participantId?: number | null, caption?: string,
       *   takenAt?: number | null }} args
       */
      const addPhoto = ({
        owner,
        name,
        eventId,
        kind,
        participantId = null,
        caption = '',
        takenAt = null,
      }) => {
        const { display, thumb, width, height } = asset(name);
        const d = files.write(owner, 'display', display);
        const t = files.write(owner, 'thumb', thumb);
        return db.transaction(() => {
          const made = photos.create({
            clubId,
            eventId,
            kind,
            participantId,
            status: 'approved',
            caption,
            credit: DEMO_PHOTO_CREDIT,
            takenAt,
          });
          photos.update(made.id, {
            displayFile: d.file,
            displayBytes: d.bytes,
            sha256: d.sha256,
            thumbFile: t.file,
            thumbBytes: t.bytes,
            thumbSha256: t.sha256,
            width,
            height,
            reviewedAt: db.clock(),
          });
          return made.id;
        });
      };

      for (let i = 0; i < people.length; i++) {
        const p = people[i];
        const name = demoCarPhotoName({ model: p.carModel, color: p.carColor });
        if (!name) continue;
        const car = memberCars.find(memberIds[i], {
          year: p.carYear,
          make: p.carMake,
          model: p.carModel,
          color: p.carColor,
        });
        if (!car) continue;
        const photoId = addPhoto({ owner: 'members', name, eventId: null, kind: 'vehicle' });
        db.transaction(() => memberCars.setPhoto(car.id, photoId));
        if ((i + 1) % PAUSE_EVERY === 0) await pause();
      }
      // Today's entries start with their car's saved photo, as a new entry for a member does.
      for (const entry of participantsRepo(db).listByEvent(todayEventId)) {
        giveSavedCarPhoto({ db, files, participantId: entry.id });
      }
      await pause();

      const photoRng = seededRandom(DEMO_SEED + 2);
      for (const event of eventsRepo(db).listByClub(clubId)) {
        const entries = participantsRepo(db)
          .listByEvent(event.id)
          .map((e) => ({ id: e.id, model: e.carModel, color: e.carColor }));
        const plan = planDemoEventPhotos(
          photoRng,
          entries,
          event.id === todayEventId ? DEMO_PHOTOS_TODAY : DEMO_PHOTOS_PAST,
        );
        // Through the day from 9:30, about every 40 minutes, on the computer's clock.
        const start = new Date(`${event.date}T09:30:00`).getTime();
        plan.forEach(({ photo, participantIds }, n) => {
          const id = addPhoto({
            owner: event.id,
            name: photo.name,
            eventId: event.id,
            kind: 'event',
            caption: photo.caption,
            takenAt: start + n * 40 * 60 * 1000,
          });
          if (participantIds.length > 0) {
            db.transaction(() => photos.setCars(id, participantIds));
          }
        });
        await pause();
      }
    }

    /**
     * @param {number} clubId
     * @param {number} seasonId
     * @param {import('../domain/demo.js').DemoEvent} planned
     * @param {{ live?: boolean }} [options]
     */
    function createEvent(clubId, seasonId, planned, { live = false } = {}) {
      return db.transaction(() => {
        const event = eventsRepo(db).create(
          {
            clubId,
            seasonId,
            name: planned.name,
            date: planned.date,
            eventNumber: planned.eventNumber,
            countsForPoints: true,
            locationName: planned.locationName,
            sessions: 2,
            conePenaltyMs: 2000,
            maxRunsPerDriver: planned.runsPerDriver ?? DEMO_RUNS_PER_DRIVER,
            courseDesigner: 'Demo Course Crew',
          },
          DEFAULT_RUN_GROUPS.slice(0, 2),
        );
        const groups = runGroupsRepo(db).list(event.id);
        // Heats by class, as a club would set them up (registration then places drivers).
        runGroupsRepo(db).replaceClassGroups(
          event.id,
          [...new Set(planned.entries.map((e) => people[e.member].className))].map((className) => ({
            className,
            runGroupId:
              groups[
                planned.entries.find((e) => people[e.member].className === className)?.runGroup ?? 0
              ].id,
          })),
        );
        if (live && !eventsRepo(db).getLive()) eventsRepo(db).setLive(event.id);
        return { event, groups };
      });
    }

    /**
     * Registers the event's drivers; `state` says who has checked in, teched and paid.
     * @param {number} eventId
     * @param {import('../db/repos/runGroups.js').RunGroup[]} groups
     * @param {import('../domain/demo.js').DemoEvent} planned
     * @param {(index: number) => { checkedIn: boolean, teched: boolean, paid: boolean }} state
     * @returns {{ id: number, member: number, runGroup: number, ready: boolean }[]}
     */
    function register(eventId, groups, planned, state) {
      const participants = participantsRepo(db);
      return db.transaction(() =>
        planned.entries.map((entry, i) => {
          const p = people[entry.member];
          const cls = classByName.get(p.className);
          const s = state(i);
          const id = participants.create({
            eventId,
            memberId: memberIds[entry.member],
            firstName: p.firstName,
            lastName: p.lastName,
            carNumber: p.carNumber,
            carYear: p.carYear,
            carMake: p.carMake,
            carModel: p.carModel,
            carColor: p.carColor,
            className: p.className,
            paxClass: cls?.paxClass ?? '',
            paxIndexE4: cls?.paxIndexE4 ?? 10000,
            isFun: Boolean(cls?.isFun),
            isLadies: p.isLadies,
            isRookie: p.isRookie,
            runGroupId: groups[entry.runGroup]?.id ?? null,
            ...s,
          });
          return {
            id,
            member: entry.member,
            runGroup: entry.runGroup,
            ready: s.checkedIn && s.teched,
          };
        }),
      );
    }

    /**
     * The timing service stamps each run with the moment it was added, so a whole day lands in
     * one second; this spreads an event's finished runs through its day instead (its Flow of the
     * day, runs per hour), or, with `endAt`, so the last one finishes then.
     * @param {number} eventId
     * @param {import('../domain/demo.js').DemoEvent} planned
     * @param {number} [endAt] Epoch ms.
     */
    function spreadFinishes(eventId, planned, endAt) {
      const runs = runsRepo(db)
        .listByEvent(eventId)
        .filter((r) => r.status === 'F');
      if (runs.length === 0) return;
      const times = demoFinishTimes(timesRng, runs, planned);
      const shift = endAt === undefined ? 0 : endAt - /** @type {number} */ (times.at(-1));
      db.transaction(() =>
        runsRepo(db).setFinishedAt(
          runs.map((r, i) => ({ id: r.id, finishedAt: times[i] + shift })),
        ),
      );
    }

    /**
     * One run through the timing service: queue, finish, then cones or a penalty as a cone
     * counter or the Time Keeper would add them.
     * @param {number} eventId
     * @param {{ id: number, member: number }} driver
     * @param {number} session
     * @param {number} runIndex
     * @param {() => number} [random]
     */
    function runOnce(eventId, driver, session, runIndex, random = rng) {
      const run = demoRun(random, people[driver.member], runIndex);
      const who = { actor: ACTOR, source: /** @type {const} */ ('replay') };
      ok(timing.apply(eventId, 'queueAdd', { participantId: driver.id, session }, who));
      const done = ok(timing.apply(eventId, 'finishNext', { rawMs: run.rawMs }, who));
      if (run.cones || run.penalty) {
        ok(
          timing.apply(
            eventId,
            'finishRun',
            { runId: done.matchedRunId, cones: run.cones, penalty: run.penalty },
            who,
          ),
        );
      }
    }

    /**
     * A finished event, and for a weekend its second day too.
     * @param {number} clubId
     * @param {number} seasonId
     * @param {import('../domain/demo.js').DemoEvent} planned
     * @param {() => number} [random] Draws the runs (last season has its own stream).
     * @returns {Promise<number>} Runs added.
     */
    async function addPastEvent(clubId, seasonId, planned, random) {
      const day1 = await addFinishedDay(clubId, seasonId, planned, undefined, random);
      if (!planned.nextDay) return day1.runs;
      const { multiDayName, ...nextDay } = planned.nextDay;
      const day2 = await addFinishedDay(
        clubId,
        seasonId,
        { ...planned, ...nextDay },
        { previousEventId: day1.eventId, multiDayName, rng: weekendRng },
      );
      return day1.runs + day2.runs;
    }

    /**
     * A finished day: everyone ran all their runs, heat by heat. With `link`, the day is first
     * linked as the next day of a multi-day event, as Add next day does, and each entry to the
     * same driver's entry on the day before, so timing keeps the combined results as it goes.
     * @param {number} clubId
     * @param {number} seasonId
     * @param {import('../domain/demo.js').DemoEvent} planned
     * @param {{ previousEventId: number, multiDayName: string, rng: () => number }} [link]
     * @param {() => number} [random] Draws the day's runs (last season has its own stream).
     *   `rng` draws the day's runs.
     * @returns {Promise<{ eventId: number, runs: number }>}
     */
    async function addFinishedDay(clubId, seasonId, planned, link, random) {
      const { event, groups } = createEvent(clubId, seasonId, planned);
      if (link) {
        db.transaction(() => {
          const days = multiDayRepo(db);
          const group = days.create({
            eventId: link.previousEventId,
            clubId,
            seasonId,
            name: link.multiDayName,
          });
          days.appendDay(group.id, event.id);
        });
      }
      // A few registered and never came: no check-in, no runs.
      const drivers = register(event.id, groups, planned, () =>
        noShowRng() < DEMO_NO_SHOW_RATE
          ? { checkedIn: false, teched: false, paid: false }
          : { checkedIn: true, teched: true, paid: true },
      );
      if (link) {
        const day = db.transaction(() => {
          const day = /** @type {import('../db/repos/events.js').Event} */ (
            eventsRepo(db).getById(event.id)
          );
          const carry = carryOverService(db);
          for (const d of drivers) carry.autoLink(day, d.id);
          return day;
        });
        // As after any link change (api/multiDay.js); the runs below then keep it up to date.
        timing.recombine(/** @type {number} */ (day.multiDayId));
      }
      let count = 0;
      for (const session of [1, 2]) {
        const heat = drivers.filter((d) => d.runGroup === session - 1);
        const draw = link?.rng ?? random;
        for (let n = 0; n < (planned.runsPerDriver ?? DEMO_RUNS_PER_DRIVER); n++) {
          for (const d of heat) {
            // A no-show's run is drawn and thrown away, so every run after it (today's event
            // too) comes out as it did before no-shows.
            if (!d.ready) {
              demoRun(draw ?? rng, people[d.member], n);
              continue;
            }
            runOnce(event.id, d, session, n, draw);
            if (++count % PAUSE_EVERY === 0) await pause();
          }
        }
      }
      eventsRepo(db).setSession(event.id, 2, groups[1]?.id ?? null);
      spreadFinishes(event.id, planned);
      return { eventId: event.id, runs: count };
    }

    /**
     * Today's event, half way through the first heat: most drivers checked in and teched (a few
     * walk-ups still to come), the first heat on its third run with cars queued, the second heat
     * working the course, and a PIN for each event-day role.
     * @param {number} clubId
     * @param {number} seasonId
     * @param {import('../domain/demo.js').DemoEvent} planned
     * @param {[string, string][]} pinHashes
     * @returns {Promise<{ eventId: number, runs: number }>}
     */
    async function addTodayEvent(clubId, seasonId, planned, pinHashes) {
      const { event, groups } = createEvent(clubId, seasonId, planned, { live: true });
      const drivers = register(event.id, groups, planned, () => {
        const roll = rng();
        return roll < 0.06
          ? { checkedIn: false, teched: false, paid: false }
          : roll < 0.1
            ? { checkedIn: true, teched: false, paid: true }
            : { checkedIn: true, teched: true, paid: true };
      });
      eventsRepo(db).setSession(event.id, 1, groups[0]?.id ?? null);

      const firstHeat = drivers.filter((d) => d.runGroup === 0 && d.ready);
      let count = 0;
      for (let n = 0; n < 2; n++) {
        for (const d of firstHeat) {
          runOnce(event.id, d, 1, n);
          if (++count % PAUSE_EVERY === 0) await pause();
        }
      }
      // Today's runs so far end a minute ago, however late in the day the demo is added.
      spreadFinishes(event.id, planned, clock() - 60_000);
      const who = { actor: ACTOR };
      for (const d of firstHeat.slice(0, DEMO_QUEUE_LENGTH)) {
        ok(timing.apply(event.id, 'queueAdd', { participantId: d.id, session: 1 }, who));
      }

      db.transaction(() => {
        const checkins = workerCheckinsRepo(db);
        const stations = DEFAULT_STATIONS.filter((s) => s !== 'Other');
        const workers = drivers.filter((d) => d.runGroup === 1 && d.ready);
        workers.forEach((d, i) => {
          const p = people[d.member];
          checkins.insert({
            eventId: event.id,
            participantId: d.id,
            name: `${p.firstName} ${p.lastName}`,
            station: stations[i % stations.length],
            session: 1,
            runGroupId: groups[0]?.id ?? null,
            checkedIn: i % 5 !== 4,
          });
        });
        const pins = workerPinsRepo(db);
        for (const [role, pinHash] of pinHashes) {
          pins.put({ eventId: event.id, role, pinHash, expiresAt: clock() + PIN_LIFE_MS });
        }
      });
      return { eventId: event.id, runs: count };
    }
  }
}

/**
 * A sample photo's copy, checked as an upload would be (a whole JPEG within the size limit).
 * @param {string} file
 * @param {number} maxDimension
 */
function readAsset(file, maxDimension) {
  const read = cleanJpeg(readFileSync(path.join(DEMO_PHOTOS_DIR, file)), { maxDimension });
  if (!read.ok) {
    throw new Error(`Demo photo ${file}: ${/** @type {{ problem: string }} */ (read).problem}`);
  }
  return /** @type {{ ok: true, width: number, height: number, bytes: Uint8Array }} */ (read);
}

/**
 * @template {{ ok: boolean }} T
 * @param {T} result
 * @returns {any}
 */
function ok(result) {
  if (!result.ok) {
    throw new Error(`Demo timing refused: ${/** @type {any} */ (result).message}`);
  }
  return result;
}

/**
 * YYYY-MM-DD of a date in this computer's time zone.
 * @param {Date} date
 */
export function localDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
