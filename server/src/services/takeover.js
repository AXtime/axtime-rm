// SPDX-License-Identifier: AGPL-3.0-only

// Taking over from the main computer, handing over to the backup computer, and rejoining as the
// backup after the partner took over (phase 12, P12.8).
//
// Take over is manual only, never automatic, so two computers never both think they are in
// charge. It is offered once the backup computer has heard its partner since it started and the
// partner has been silent for 15 s; **take over anyway** (typed TAKE OVER on the screen) covers a
// main computer that still answers but can't time. Each takeover raises the term: a main computer
// that hears a higher term from its partner stops and becomes its backup ("rejoin, never fight"),
// keeping any changes the new main computer never received in a `before-rejoin` backup.

import { hashPassword, verifyPassword } from '../auth/password.js';
import { can } from '../auth/permissions.js';
import { eventsRepo } from '../db/repos/events.js';
import { replicaLogRepo } from '../db/repos/replicaLog.js';
import { usersRepo } from '../db/repos/users.js';
import { workerPinsRepo } from '../db/repos/workerPins.js';

/** How often a main computer asks its partner who is in charge. */
export const TERM_CHECK_MS = 5000;
/** How long a hand-over waits for the backup computer to have every change. */
export const HAND_OVER_WAIT_MS = 15_000;
/** Wrong PINs or passwords allowed per address in a minute (counted in memory: a backup
 * computer writes nothing). */
export const TRIES_PER_MINUTE = 5;

/**
 * @typedef {'not-backup' | 'never-heard' | 'talking' | 'problem' | 'no-copy'} NotOffered
 * @typedef {{ offered: boolean, reason: NotOffered | null, behindBy: number, heardAt: number | null }} Offer
 * @typedef {{ userId: number | null, role: string, clubId: number | null, eventId: number | null,
 *   actor: string, workerPinId: number | null, expiresAt: number | null }} TakeOverWho
 */

/**
 * Whether **Take over** is offered, from the backup computer's copy health.
 * @param {string} role
 * @param {ReturnType<ReturnType<typeof import('./replica.js').createReplicaFollower>['health']> | null} health
 * @param {boolean} [hasCopy] A whole copy is here. Not the change number: a copy taken before
 *   the main computer's first logged change is whole at change 0.
 * @returns {Offer}
 */
export function takeOverOffer(role, health, hasCopy = (health?.seq ?? 0) > 0) {
  const behindBy = health?.behindBy ?? 0;
  const heardAt = health?.heardAt ?? null;
  /** @param {NotOffered | null} reason */
  const result = (reason) => ({ offered: reason === null, reason, behindBy, heardAt });
  if (role !== 'standby' || !health) return result('not-backup');
  if (!hasCopy) return result('no-copy');
  if (health.state === 'problem') return result('problem');
  if (health.state === 'waiting') return result('never-heard');
  if (health.state !== 'lost-contact') return result('talking');
  return result(null);
}

/**
 * Who may confirm a takeover: today's Time Keeper PIN, or the username and password of a user
 * with `timing.manage` for the live event (Chris, 2026-12-18). Checked against the copied hashes
 * without writing anything; wrong tries are counted in memory.
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {() => number} [deps.clock]
 */
export function createTakeOverCheck({ db, clock = Date.now }) {
  const events = eventsRepo(db);
  const pins = workerPinsRepo(db);
  const users = usersRepo(db);
  const dummy = hashPassword('000000');
  /** @type {Map<string, number[]>} address → times of wrong tries */
  const wrong = new Map();

  /** @param {string} address */
  function tooMany(address) {
    const since = clock() - 60_000;
    const recent = (wrong.get(address) ?? []).filter((t) => t > since);
    wrong.set(address, recent);
    return recent.length >= TRIES_PER_MINUTE;
  }

  /**
   * @param {{ pin?: string, username?: string, password?: string }} body
   * @param {string} address
   * @returns {Promise<{ ok: true, who: TakeOverWho } | { ok: false, problem: string, tooMany?: boolean }>}
   */
  async function check(body, address) {
    if (tooMany(address)) {
      return { ok: false, problem: 'Too many wrong tries. Wait a minute.', tooMany: true };
    }
    const live = events.getLive();
    const scope = live ? { clubId: live.clubId, eventId: live.id } : {};
    if (body.pin !== undefined) {
      const record = live ? pins.getForLogin(live.id, 'time_keeper') : null;
      const usable = record && record.expiresAt > clock() ? record : null;
      const ok = await verifyPassword(body.pin, usable ? usable.pinHash : await dummy);
      if (live && usable && ok) {
        return {
          ok: true,
          who: {
            userId: null,
            role: 'time_keeper',
            clubId: live.clubId,
            eventId: live.id,
            actor: 'worker:time_keeper',
            workerPinId: usable.id,
            expiresAt: usable.expiresAt,
          },
        };
      }
    } else if (body.username !== undefined && body.password !== undefined) {
      const password = body.password;
      let matched = null;
      for (const user of users.listByUsername(body.username)) {
        const stored = users.getPasswordHash(user.id);
        if (!stored || user.disabled) continue;
        if (!(await verifyPassword(password, stored))) continue;
        if (can({ role: user.role, clubId: user.clubId, eventId: null }, 'timing.manage', scope)) {
          matched = user;
        }
      }
      if (matched) {
        return {
          ok: true,
          who: {
            userId: matched.id,
            role: matched.role,
            clubId: matched.clubId,
            eventId: null,
            actor: matched.username,
            workerPinId: null,
            expiresAt: null,
          },
        };
      }
    }
    const times = wrong.get(address) ?? [];
    times.push(clock());
    wrong.set(address, times);
    return {
      ok: false,
      problem: live
        ? `That isn’t today’s Time Keeper PIN, or a sign-in that may run timing for ${live.name}.`
        : 'That sign-in may not run timing.',
    };
  }

  return { check };
}

/**
 * The changes this computer made after `atSeq`, the last one its partner had when it took over:
 * they never reached the new main computer.
 * @param {import('../db/sqlite.js').Db} db
 * @param {number | null} atSeq
 */
export function changesAfter(db, atSeq) {
  if (atSeq === null) return 0;
  const last = replicaLogRepo(db).last()?.seq ?? 0;
  return Math.max(0, last - atSeq);
}
