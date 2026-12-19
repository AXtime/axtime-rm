// SPDX-License-Identifier: AGPL-3.0-only

// One table of who may do what (phase-01 "Roles and permissions"). The web app imports this file
// too, to hide controls a person can't use; the server still checks every request.
// rm checked role names at ~60 call sites; here routes ask for a permission instead.

/** Role keys stored in `users.role` and `sessions.role`, with their display names. */
export const ROLES = Object.freeze({
  owner: 'Owner',
  club_admin: 'Club Admin',
  event_admin: 'Event Admin',
  time_keeper: 'Time Keeper',
  registrar: 'Registrar',
  car_queuer: 'Car Queuer',
  cone_counter: 'Cone Counter',
  tech_inspector: 'Tech Inspector',
  worker_checkin: 'Worker Check-in',
  photographer: 'Photographer',
  photo_uploader: 'Photo uploader',
});

/**
 * Roles only an event session has, never a user account: `photo_uploader` is someone at the event
 * sending photos, signed in by the upload page itself or with the event's Photo PIN (P13.4).
 */
export const SESSION_ONLY_ROLES = Object.freeze(['photo_uploader']);

/** @typedef {keyof typeof ROLES} Role */

/** Permission → roles that have it. The owner has every permission in every club. */
export const PERMISSIONS = Object.freeze({
  'club.manage': ['club_admin'],
  'members.manage': ['club_admin', 'event_admin', 'registrar'],
  'events.manage': ['club_admin', 'event_admin'],
  'registration.manage': ['club_admin', 'event_admin', 'time_keeper', 'registrar'],
  'checkin.drivers': ['club_admin', 'event_admin', 'time_keeper', 'registrar', 'worker_checkin'],
  'checkin.workers': ['club_admin', 'event_admin', 'time_keeper', 'registrar', 'worker_checkin'],
  'tech.inspect': ['club_admin', 'event_admin', 'time_keeper', 'tech_inspector'],
  'queue.manage': ['club_admin', 'event_admin', 'time_keeper', 'car_queuer'],
  'timing.manage': ['club_admin', 'event_admin', 'time_keeper'],
  'cones.enter': ['club_admin', 'event_admin', 'time_keeper', 'cone_counter'],
  'results.publish': ['club_admin', 'event_admin', 'time_keeper'],
  'audit.view': ['club_admin', 'event_admin'],
  // Event and club stats pages (phase-18): they name no-shows and first-timers, so admins only
  // (Chris, 2026-12-19, the plan's recommendation).
  'stats.view': ['club_admin', 'event_admin'],
  // Event photos (phase-13). Every event-day role may send them; anyone at the event gets a
  // `photo_uploader` session from the upload page (or with the Photo PIN, by the club's setting).
  'photos.upload': [
    'club_admin',
    'event_admin',
    'time_keeper',
    'registrar',
    'car_queuer',
    'cone_counter',
    'tech_inspector',
    'worker_checkin',
    'photographer',
    'photo_uploader',
  ],
  // Approving, hiding and removing event photos, and seeing every one (Chris, 2026-12-12).
  'photos.moderate': ['club_admin', 'event_admin', 'photographer'],
  // Creating clubs is only for the owner of the install.
  'clubs.create': [],
  // A backup holds every club's data, members' contact details included, so only the owner of
  // the install makes, downloads or restores them (P8.5).
  'backups.manage': [],
  // Server settings: this computer's data folder and version, and checking for and downloading
  // updates. The owner and club admins (Chris, 2026-12-10: "admins only").
  'server.manage': ['club_admin'],
  // Pairing and unpairing a backup computer (phase 12, P12.6): the live event's club admin,
  // event admin or Time Keeper, who are at the timing table on race morning (Chris,
  // 2026-12-18). The owner too.
  'standby.manage': ['club_admin', 'event_admin', 'time_keeper'],
});

/** @typedef {keyof typeof PERMISSIONS} Permission */

/**
 * Who is asking: a logged-in user or an event worker session.
 * @typedef {object} Principal
 * @property {string} role
 * @property {number | null} clubId Null for the owner.
 * @property {number | null} [eventId] Set when the session only covers one event.
 */

/**
 * May this principal use `permission` on the given club and event?
 *
 * Rules: the owner may do anything. Everyone else needs the permission through their role, only
 * in their own club, and an event-scoped session only for its own event.
 *
 * @param {Principal | null | undefined} principal
 * @param {Permission} permission
 * @param {{ clubId?: number | null, eventId?: number | null }} [scope]
 * @returns {boolean}
 */
export function can(principal, permission, scope = {}) {
  if (!principal) return false;
  if (principal.role === 'owner') return true;
  const roles = /** @type {readonly string[] | undefined} */ (PERMISSIONS[permission]);
  if (!roles?.includes(principal.role)) return false;
  // An omitted club means "role check only"; an explicit null is the install owner's own
  // resource (for example the owner's account), which only the owner may touch.
  if (Object.hasOwn(scope, 'clubId') && scope.clubId === null) return false;
  if (scope.clubId != null && principal.clubId !== scope.clubId) return false;
  if (principal.eventId != null && principal.eventId !== scope.eventId) return false;
  return true;
}

/**
 * Every permission a role has, for `/auth/me` and the web app.
 * @param {string} role
 * @returns {Permission[]}
 */
export function permissionsForRole(role) {
  const all = /** @type {Permission[]} */ (Object.keys(PERMISSIONS));
  if (role === 'owner') return all;
  return all.filter((perm) => /** @type {readonly string[]} */ (PERMISSIONS[perm]).includes(role));
}

/** @param {unknown} role @returns {role is Role} */
export function isRole(role) {
  return typeof role === 'string' && Object.hasOwn(ROLES, role);
}
