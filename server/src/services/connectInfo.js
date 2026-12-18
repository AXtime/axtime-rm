// SPDX-License-Identifier: AGPL-3.0-only

// What a device learns the moment it connects to RM (iOS plan, chunk A2): which RM this is, what
// it can do, and the live event with whether its results go to live.axti.me. The AXti.me app
// uses it to hide features an older RM doesn't have, and to decide whether a followed car's
// notifications come from live.axti.me or straight from RM's own streams. Public: everything in
// it is on the event home page or the public results anyway, except the timer's state, which
// says only whether timing hardware is working (RM's header shows it to everyone).

import { syncStatusOf } from '../api/sync.js';
import { clubsRepo } from '../db/repos/clubs.js';
import { eventsRepo } from '../db/repos/events.js';
import { runGroupsRepo } from '../db/repos/runGroups.js';

/**
 * What this RM offers to apps. Add a name when an app-visible feature lands; never rename or
 * remove one while apps may still look for it.
 */
export const CAPABILITIES = Object.freeze([
  'worker-pin-login',
  'streams:queue',
  'streams:runs',
  'streams:results',
  'cones',
  'queue',
  'tech',
  'live-status',
  'entry-codes',
  // Photos (P13): car photos on the desks (P13.2) and event photo uploads + approval (P13.4–P13.5).
  'car-photos',
  'event-photos',
  // Who may be queued: refusals carry `error.reason`, and `override: true` queues anyway.
  'queue-check',
  // `timer` below: the timing hardware's state, for the timer icon beside Wi-Fi in RM's header.
  'timer-status',
  // Messages to everyone at the event or one run group (the `announcements` stream).
  'announcements',
  // A backup computer can take over (phase 12): `role`, `term` and `peers` below, and a device
  // moves to a peer only once that peer says it is the main computer with a higher term.
  'backup-computer',
]);

/**
 * This computer's part in a pair (phase 12, P12.9).
 * @typedef {object} PairInfo
 * @property {'single' | 'primary' | 'standby'} role `primary` is the main computer, `standby` the
 *   backup computer.
 * @property {number} term Goes up at every takeover; the higher one is in charge.
 * @property {{ name: string, url: string, role: 'primary' | 'standby' }[]} peers The other
 *   computer, as this one last knew it.
 */

/**
 * The live sync status as a phone may see it: the status word and, once published, the
 * event's live.axti.me page. Never the error text, which can name the club's setup.
 * @typedef {object} PublicLiveSync
 * @property {'off' | 'paused' | 'no_key' | 'up_to_date' | 'waiting' | 'offline' | 'error'} status
 * @property {string | null} liveUrl
 */

/**
 * @typedef {object} ConnectEvent
 * @property {number} id
 * @property {string} name
 * @property {string} date YYYY-MM-DD
 * @property {{ id: number, name: string, shortName: string } | null} club
 * @property {number} sessions
 * @property {number} currentSession
 * @property {{ id: number, name: string, color: string } | null} currentRunGroup
 * @property {PublicLiveSync} liveSync
 */

/**
 * The timing hardware as anyone may see it: its state word, whether its data can't be read, and
 * TLink battery levels. Never its port, interface or log, which stay on the Hardware page.
 * @typedef {object} PublicTimer
 * @property {import('../hardware/manager.js').HardwareStatus['state']} state
 * @property {boolean} garbled
 * @property {Record<string, number> | null} battery
 */

/**
 * @typedef {object} ConnectInfo
 * @property {'axtime-rm'} app
 * @property {string} version
 * @property {string} api The API's base path.
 * @property {readonly string[]} capabilities
 * @property {ConnectEvent | null} liveEvent
 * @property {boolean} publicDemo True on a public demo (demo.axti.me): made-up data, PINs only.
 * @property {PublicTimer | null} timer The timing hardware; null when this RM has none to run.
 * @property {PairInfo['role']} role
 * @property {number} term
 * @property {PairInfo['peers']} peers
 */

/**
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {string} deps.version
 * @param {ReturnType<typeof import('./sync.js').createSync>} [deps.sync]
 * @param {boolean} [deps.liveEnabled] False when live.axti.me is turned off on this computer.
 * @param {boolean} [deps.publicDemo] A public demo (`config.publicDemo`).
 * @param {{ status: () => import('../hardware/manager.js').HardwareStatus }} [deps.hardware]
 * @param {() => PairInfo} [deps.pair] A single computer without it.
 * @returns {() => ConnectInfo}
 */
export function createConnectInfo({
  db,
  version,
  sync,
  liveEnabled = true,
  publicDemo = false,
  hardware,
  pair = () => ({ role: 'single', term: 0, peers: [] }),
}) {
  const events = eventsRepo(db);
  const clubs = clubsRepo(db);
  const runGroups = runGroupsRepo(db);

  /** @param {number} eventId @param {number} clubId @returns {PublicLiveSync} */
  function liveSyncOf(eventId, clubId) {
    if (!sync || !liveEnabled) return { status: 'off', liveUrl: null };
    const { status, liveUrl, published } = syncStatusOf({
      state: sync.state(eventId),
      pending: sync.pendingCounts().get(eventId) ?? 0,
      hasKey: sync.clubKey(clubId) !== null,
    });
    return {
      status: /** @type {PublicLiveSync['status']} */ (status),
      liveUrl: published ? liveUrl : null,
    };
  }

  /** @returns {PublicTimer | null} */
  function timerOf() {
    if (!hardware) return null;
    const { state, garbled, battery } = hardware.status();
    return { state, garbled: garbled === true, battery: battery ? { ...battery } : null };
  }

  return () => {
    const live = events.getLive();
    let liveEvent = null;
    if (live) {
      const club = clubs.getById(live.clubId);
      const group =
        live.currentRunGroupId === null
          ? undefined
          : runGroups.list(live.id).find((g) => g.id === live.currentRunGroupId);
      liveEvent = {
        id: live.id,
        name: live.name,
        date: live.date,
        club: club ? { id: club.id, name: club.name, shortName: club.shortName } : null,
        sessions: live.sessions,
        currentSession: live.currentSession,
        currentRunGroup: group ? { id: group.id, name: group.name, color: group.color } : null,
        liveSync: liveSyncOf(live.id, live.clubId),
      };
    }
    return {
      app: 'axtime-rm',
      version,
      api: '/api/v1',
      capabilities: CAPABILITIES,
      liveEvent,
      publicDemo,
      timer: timerOf(),
      ...pair(),
    };
  };
}
