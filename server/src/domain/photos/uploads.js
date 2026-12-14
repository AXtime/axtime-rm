// SPDX-License-Identifier: AGPL-3.0-only

// Event photo uploads (phase-13 P13.4): who waits for approval, the upload limits, and the hours
// the upload page takes photos from people without a role.

/** Limits on event photos (conversion/phase-13-photos.md, "Who uploads and who approves"). */
export const UPLOAD_LIMITS = Object.freeze({
  /** Photos one upload session, or one device address, may start in an hour. */
  perHour: 50,
  /** Bytes of photos waiting for approval an event may hold. */
  waitingBytesPerEvent: 2 * 1024 * 1024 * 1024,
  /** Cars one photo may be tagged with. */
  cars: 20,
  caption: 200,
  credit: 80,
});

/** One hour, the window of `UPLOAD_LIMITS.perHour`. */
export const HOUR_MS = 60 * 60 * 1000;

/**
 * When people without a role may get an upload session: the event's day, local time. The caller
 * passes how to find local midnight, so this stays pure.
 * @param {string} date 'YYYY-MM-DD'
 * @param {(y: number, m: number, d: number) => number} localMidnight Epoch ms of local midnight.
 * @returns {{ opensAt: number, closesAt: number }}
 */
export function uploadWindow(date, localMidnight) {
  const [y, m, d] = date.split('-').map(Number);
  return { opensAt: localMidnight(y, m - 1, d), closesAt: localMidnight(y, m - 1, d + 1) };
}

/**
 * The state of an event photo once its display copy and thumbnail are in (Chris, 2026-12-12):
 * an approver's (Photographer, admins) is approved at once; with approval off every photo is; a
 * volunteer's is unless the club wants volunteers' photos checked too; anyone else's waits.
 * @param {object} args
 * @param {Pick<import('./settings.js').PhotoSettings, 'requireApproval' | 'autoApproveVolunteers'>} args.settings
 * @param {boolean} args.moderator The uploader may approve photos.
 * @param {boolean} args.guest The uploader has only a photo upload session (no role).
 * @returns {'approved' | 'waiting'}
 */
export function statusWhenDone({ settings, moderator, guest }) {
  if (moderator || !settings.requireApproval) return 'approved';
  if (guest) return 'waiting';
  return settings.autoApproveVolunteers ? 'approved' : 'waiting';
}

/**
 * Whether an approver may move an event photo from one state to another (P13.5): a finished
 * photo (waiting, approved or hidden) may be approved, hidden or rejected. Rejected is final (its
 * files are cleared after a week), and an unfinished upload has nothing to look at yet.
 * @param {'uploading' | 'waiting' | 'approved' | 'hidden' | 'rejected'} from
 * @param {'approved' | 'hidden' | 'rejected'} to
 * @returns {boolean}
 */
export function canReview(from, to) {
  return from !== to && ['waiting', 'approved', 'hidden'].includes(from);
}
