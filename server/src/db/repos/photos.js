// SPDX-License-Identifier: AGPL-3.0-only

/**
 * @typedef {'vehicle' | 'event'} PhotoKind
 * @typedef {'uploading' | 'waiting' | 'approved' | 'hidden' | 'rejected'} PhotoStatus
 */

/**
 * A photo's record (phase-13, migration 018). The files are under the data folder's photos/.
 * @typedef {object} Photo
 * @property {number} id
 * @property {number} clubId
 * @property {number | null} eventId Null for a member's saved car photo.
 * @property {PhotoKind} kind
 * @property {number | null} participantId The entry a car photo belongs to.
 * @property {PhotoStatus} status
 * @property {string | null} displayFile
 * @property {string | null} thumbFile
 * @property {string | null} originalFile
 * @property {number | null} width
 * @property {number | null} height
 * @property {number | null} displayBytes
 * @property {number | null} thumbBytes
 * @property {number | null} originalWidth
 * @property {number | null} originalHeight
 * @property {number | null} originalBytes
 * @property {string | null} sha256
 * @property {string | null} thumbSha256
 * @property {string | null} originalSha256
 * @property {number | null} originalOnLiveAt
 * @property {string} caption
 * @property {string} credit
 * @property {number | null} uploadedByUserId
 * @property {string | null} uploadedByRole The sender's role (`photo_uploader` for a visitor).
 * @property {string | null} uploadSession
 * @property {string | null} uploadAddress
 * @property {number | null} takenAt
 * @property {number} createdAt
 * @property {number | null} reviewedByUserId
 * @property {number | null} reviewedAt
 * @property {number | null} liveFilesAt When live last said it holds the display copy and
 *   thumbnail (phase-13 P13.7); null until then.
 * @property {number | null} backupAt When live last said it holds all of the photo's files in
 *   the club's private photo backups (P13.7, live L21).
 */

/** camelCase field → column, for every column but id. */
const COLUMNS = /** @type {const} */ ([
  ['clubId', 'club_id'],
  ['eventId', 'event_id'],
  ['kind', 'kind'],
  ['participantId', 'participant_id'],
  ['status', 'status'],
  ['displayFile', 'display_file'],
  ['thumbFile', 'thumb_file'],
  ['originalFile', 'original_file'],
  ['width', 'width'],
  ['height', 'height'],
  ['displayBytes', 'display_bytes'],
  ['thumbBytes', 'thumb_bytes'],
  ['originalWidth', 'original_width'],
  ['originalHeight', 'original_height'],
  ['originalBytes', 'original_bytes'],
  ['sha256', 'sha256'],
  ['thumbSha256', 'thumb_sha256'],
  ['originalSha256', 'original_sha256'],
  ['originalOnLiveAt', 'original_on_live_at'],
  ['caption', 'caption'],
  ['credit', 'credit'],
  ['uploadedByUserId', 'uploaded_by_user_id'],
  ['uploadedByRole', 'uploaded_by_role'],
  ['uploadSession', 'upload_session'],
  ['uploadAddress', 'upload_address'],
  ['takenAt', 'taken_at'],
  ['createdAt', 'created_at'],
  ['reviewedByUserId', 'reviewed_by_user_id'],
  ['reviewedAt', 'reviewed_at'],
  ['liveFilesAt', 'live_files_at'],
  ['backupAt', 'backup_at'],
]);

/** Fields that are numbers or null in the database. */
const NUMBERS = new Set([
  'clubId',
  'eventId',
  'participantId',
  'width',
  'height',
  'displayBytes',
  'thumbBytes',
  'originalWidth',
  'originalHeight',
  'originalBytes',
  'originalOnLiveAt',
  'uploadedByUserId',
  'takenAt',
  'createdAt',
  'reviewedByUserId',
  'reviewedAt',
  'liveFilesAt',
  'backupAt',
]);

/** Fields `update` may change (not the owner, kind or creation time). */
const CHANGEABLE = new Set(
  COLUMNS.map(([field]) => field).filter(
    (f) => !['clubId', 'eventId', 'kind', 'createdAt'].includes(f),
  ),
);

// A photo whose files can go to live's photo backups: approved or hidden (a waiting photo may
// still be rejected), with a fingerprint for every file it has.
const BACKUP_WAITING = `backup_at IS NULL AND status IN ('approved', 'hidden')
  AND display_file IS NOT NULL AND thumb_file IS NOT NULL
  AND sha256 IS NOT NULL AND thumb_sha256 IS NOT NULL
  AND (original_file IS NULL OR original_sha256 IS NOT NULL)`;

const SELECT = `SELECT id, ${COLUMNS.map(([, col]) => col).join(', ')} FROM photos`;

/** @param {Record<string, any> | undefined} row @returns {Photo | null} */
function toPhoto(row) {
  if (!row) return null;
  /** @type {Record<string, unknown>} */
  const photo = { id: Number(row.id) };
  for (const [field, col] of COLUMNS) {
    const value = row[col];
    photo[field] =
      value === null || value === undefined ? null : NUMBERS.has(field) ? Number(value) : value;
  }
  photo.caption = photo.caption ?? '';
  photo.credit = photo.credit ?? '';
  return /** @type {Photo} */ (photo);
}

/**
 * Photo records. Only this file writes SQL for photos.
 * @param {import('../sqlite.js').Db} db
 */
export function photosRepo(db) {
  return {
    /**
     * @param {{ clubId: number, eventId: number | null, kind: PhotoKind, participantId?: number | null, status?: PhotoStatus,
     *   caption?: string, credit?: string, uploadedByUserId?: number | null, uploadedByRole?: string | null,
     *   uploadSession?: string | null, uploadAddress?: string | null, takenAt?: number | null }} fields
     * @returns {Photo}
     */
    create(fields) {
      const result = db
        .prepare(
          `INSERT INTO photos (club_id, event_id, kind, participant_id, status, caption, credit,
             uploaded_by_user_id, uploaded_by_role, upload_session, upload_address, taken_at,
             created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          fields.clubId,
          fields.eventId,
          fields.kind,
          fields.participantId ?? null,
          fields.status ?? 'uploading',
          fields.caption ?? '',
          fields.credit ?? '',
          fields.uploadedByUserId ?? null,
          fields.uploadedByRole ?? null,
          fields.uploadSession ?? null,
          fields.uploadAddress ?? null,
          fields.takenAt ?? null,
          db.clock(),
        );
      return /** @type {Photo} */ (this.getById(Number(result.lastInsertRowid)));
    },

    /** @param {number} id @returns {Photo | null} */
    getById(id) {
      return toPhoto(db.prepare(`${SELECT} WHERE id = ?`).get(id));
    },

    /**
     * Changes the given fields; fields left undefined keep their value.
     * @param {number} id
     * @param {Partial<Photo>} changes
     * @returns {Photo | null}
     */
    update(id, changes) {
      const sets = [];
      /** @type {import('node:sqlite').SQLInputValue[]} */
      const values = [];
      for (const [field, col] of COLUMNS) {
        if (!CHANGEABLE.has(field)) continue;
        const value = /** @type {Record<string, unknown>} */ (changes)[field];
        if (value === undefined) continue;
        sets.push(`${col} = ?`);
        values.push(/** @type {import('node:sqlite').SQLInputValue} */ (value));
      }
      if (sets.length > 0) {
        db.prepare(`UPDATE photos SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
      }
      return this.getById(id);
    },

    /**
     * An event's photos, newest first (by id: ids only grow).
     * @param {number} eventId
     * @param {{ kind?: PhotoKind, statuses?: readonly PhotoStatus[], participantId?: number,
     *   beforeId?: number, limit?: number }} [filter] `participantId`: only photos tagged with
     *   that entry; `beforeId` and `limit` page the list.
     * @returns {Photo[]}
     */
    listByEvent(eventId, { kind, statuses, participantId, beforeId, limit } = {}) {
      const where = ['event_id = ?'];
      /** @type {import('node:sqlite').SQLInputValue[]} */
      const values = [eventId];
      if (kind) {
        where.push('kind = ?');
        values.push(kind);
      }
      if (statuses && statuses.length > 0) {
        where.push(`status IN (${statuses.map(() => '?').join(', ')})`);
        values.push(...statuses);
      }
      if (participantId !== undefined) {
        where.push('id IN (SELECT photo_id FROM photo_cars WHERE participant_id = ?)');
        values.push(participantId);
      }
      if (beforeId !== undefined) {
        where.push('id < ?');
        values.push(beforeId);
      }
      const page = limit === undefined ? '' : ' LIMIT ?';
      if (limit !== undefined) values.push(limit);
      return db
        .prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY id DESC${page}`)
        .all(...values)
        .map((row) => /** @type {Photo} */ (toPhoto(row)));
    },

    /**
     * Blocks an upload session and device address from an event's photos.
     * @param {{ eventId: number, uploadSession: string | null, uploadAddress: string | null, createdByUserId: number | null }} block
     */
    addBlock({ eventId, uploadSession, uploadAddress, createdByUserId }) {
      db.prepare(
        `INSERT INTO photo_blocks (event_id, upload_session, upload_address, created_by_user_id, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(eventId, uploadSession, uploadAddress, createdByUserId, db.clock());
    },

    /**
     * A visitor's waiting photos at an event, by their upload session. Only visitors' photos
     * (`photo_uploader`): others on the same address are left alone.
     * @param {number} eventId
     * @param {string} uploadSession
     * @returns {Photo[]}
     */
    listWaitingFromVisitor(eventId, uploadSession) {
      return db
        .prepare(
          `${SELECT} WHERE event_id = ? AND kind = 'event' AND status IN ('uploading', 'waiting')
             AND uploaded_by_role = 'photo_uploader' AND upload_session = ?`,
        )
        .all(eventId, uploadSession)
        .map((row) => /** @type {Photo} */ (toPhoto(row)));
    },

    /**
     * Photos with a status that were last changed before a time: rejected photos to clear, and
     * uploads that never finished.
     * @param {PhotoStatus} status
     * @param {number} before Epoch ms.
     * @returns {Photo[]}
     */
    listStaleWithStatus(status, before) {
      return db
        .prepare(`${SELECT} WHERE status = ? AND COALESCE(reviewed_at, created_at) < ?`)
        .all(status, before)
        .map((row) => /** @type {Photo} */ (toPhoto(row)));
    },

    /**
     * Car photos nobody uses: an event's whose entry was removed (the entry's delete sets
     * `participant_id` to null), and saved car photos no member's car points at any more.
     * @returns {Photo[]}
     */
    listOrphanedCarPhotos() {
      return db
        .prepare(
          `${SELECT} WHERE kind = 'vehicle' AND (
             (event_id IS NOT NULL AND participant_id IS NULL)
             OR (event_id IS NULL AND status <> 'uploading' AND id NOT IN (
               SELECT photo_id FROM member_cars WHERE photo_id IS NOT NULL)))`,
        )
        .all()
        .map((row) => /** @type {Photo} */ (toPhoto(row)));
    },

    /**
     * An upload session's own event photos, newest first (the upload page's "my uploads").
     * @param {number} eventId
     * @param {string} uploadSession
     * @returns {Photo[]}
     */
    listBySession(eventId, uploadSession) {
      return db
        .prepare(
          `${SELECT} WHERE event_id = ? AND kind = 'event' AND upload_session = ?
           ORDER BY created_at DESC, id DESC`,
        )
        .all(eventId, uploadSession)
        .map((row) => /** @type {Photo} */ (toPhoto(row)));
    },

    /**
     * Event photos started since a time by one upload session or one device address, for the
     * hourly limit.
     * @param {{ eventId: number, since: number, uploadSession?: string, uploadAddress?: string }} args
     * @returns {number}
     */
    countStartedSince({ eventId, since, uploadSession, uploadAddress }) {
      const by = uploadSession !== undefined ? 'upload_session' : 'upload_address';
      const row = db
        .prepare(
          `SELECT COUNT(*) AS n FROM photos
           WHERE event_id = ? AND kind = 'event' AND created_at >= ? AND ${by} = ?`,
        )
        .get(eventId, since, uploadSession ?? uploadAddress ?? '');
      return Number(row?.n ?? 0);
    },

    /**
     * Bytes of an event's photos that are waiting for approval or still uploading.
     * @param {number} eventId
     * @returns {number}
     */
    waitingBytes(eventId) {
      const row = db
        .prepare(
          `SELECT COALESCE(SUM(COALESCE(display_bytes, 0) + COALESCE(thumb_bytes, 0)
             + COALESCE(original_bytes, 0)), 0) AS n
           FROM photos WHERE event_id = ? AND kind = 'event' AND status IN ('uploading', 'waiting')`,
        )
        .get(eventId);
      return Number(row?.n ?? 0);
    },

    /**
     * Tags a photo with entries, replacing its tags.
     * @param {number} photoId
     * @param {readonly number[]} participantIds
     */
    setCars(photoId, participantIds) {
      db.prepare('DELETE FROM photo_cars WHERE photo_id = ?').run(photoId);
      const insert = db.prepare(
        'INSERT OR IGNORE INTO photo_cars (photo_id, participant_id) VALUES (?, ?)',
      );
      for (const id of participantIds) insert.run(photoId, id);
    },

    /**
     * The entries each photo is tagged with.
     * @param {readonly number[]} photoIds
     * @returns {Map<number, number[]>}
     */
    carsOf(photoIds) {
      /** @type {Map<number, number[]>} */
      const out = new Map(photoIds.map((id) => [id, []]));
      if (photoIds.length === 0) return out;
      // In slices, under SQLite's limit on bound values.
      for (let i = 0; i < photoIds.length; i += 500) {
        const slice = photoIds.slice(i, i + 500);
        const rows = db
          .prepare(
            `SELECT photo_id, participant_id FROM photo_cars
             WHERE photo_id IN (${slice.map(() => '?').join(', ')})
             ORDER BY photo_id, participant_id`,
          )
          .all(...slice);
        for (const row of rows) out.get(Number(row.photo_id))?.push(Number(row.participant_id));
      }
      return out;
    },

    /**
     * Whether an upload session or device address is blocked from an event's photos.
     * @param {number} eventId
     * @param {{ uploadSession: string | null, uploadAddress: string | null }} who
     * @returns {boolean}
     */
    isBlocked(eventId, { uploadSession, uploadAddress }) {
      const row = db
        .prepare(
          `SELECT 1 FROM photo_blocks WHERE event_id = ?
             AND ((upload_session IS NOT NULL AND upload_session = ?)
               OR (upload_address IS NOT NULL AND upload_address = ?))
           LIMIT 1`,
        )
        .get(eventId, uploadSession, uploadAddress);
      return row !== undefined;
    },

    /**
     * Photos of a club's published events whose public files live may not hold yet: finished
     * and approved (the sender checks the rest). By id, a page at a time from `afterId`.
     * @param {number} clubId
     * @param {{ afterId?: number, limit?: number }} [page]
     * @returns {Photo[]}
     */
    listForLiveFiles(clubId, { afterId = 0, limit = 100 } = {}) {
      return db
        .prepare(
          `${SELECT}
           WHERE event_id IN (SELECT event_id FROM sync_state WHERE enabled = 1 AND club_id = ?)
             AND id > ? AND live_files_at IS NULL
             AND display_file IS NOT NULL AND thumb_file IS NOT NULL
             AND sha256 IS NOT NULL AND thumb_sha256 IS NOT NULL
             AND status = 'approved'
           ORDER BY id LIMIT ?`,
        )
        .all(clubId, afterId, limit)
        .map((row) => /** @type {Photo} */ (toPhoto(row)));
    },

    /**
     * Whether `listForLiveFiles` has anything for the club (the sender asks live's capabilities
     * for it).
     * @param {number} clubId
     */
    hasLiveFilesWaiting(clubId) {
      const row = db
        .prepare(
          `SELECT 1 AS found FROM photos
           WHERE event_id IN (SELECT event_id FROM sync_state WHERE enabled = 1 AND club_id = ?)
             AND live_files_at IS NULL AND display_file IS NOT NULL AND thumb_file IS NOT NULL
             AND sha256 IS NOT NULL AND thumb_sha256 IS NOT NULL AND status = 'approved'
           LIMIT 1`,
        )
        .get(clubId);
      return row !== undefined;
    },

    /**
     * Live holds these photos' public files.
     * @param {readonly number[]} ids
     * @param {number} at
     */
    markLiveFiles(ids, at) {
      const mark = db.prepare('UPDATE photos SET live_files_at = ? WHERE id = ?');
      for (const id of ids) mark.run(at, id);
    },

    /**
     * A club's photos whose files live's private photo backups may not hold yet (P13.7, live
     * L21): finished, not rejected, with every stored file's fingerprint. Saved car photos too.
     * @param {number} clubId
     * @param {{ afterId?: number, limit?: number }} [page]
     * @returns {Photo[]}
     */
    listForBackup(clubId, { afterId = 0, limit = 100 } = {}) {
      return db
        .prepare(`${SELECT} WHERE club_id = ? AND id > ? AND ${BACKUP_WAITING} ORDER BY id LIMIT ?`)
        .all(clubId, afterId, limit)
        .map((row) => /** @type {Photo} */ (toPhoto(row)));
    },

    /** Whether `listForBackup` has anything for the club. @param {number} clubId */
    hasBackupWaiting(clubId) {
      return (
        db
          .prepare(`SELECT 1 AS found FROM photos WHERE club_id = ? AND ${BACKUP_WAITING} LIMIT 1`)
          .get(clubId) !== undefined
      );
    },

    /**
     * Live's photo backups hold these files of these photos. A photo is marked only when every
     * file it has now was sent (an original that arrived meanwhile goes next time); one whose
     * record went meanwhile has its sent files queued to come off live. With `clearOriginals`,
     * the local originals live now holds go (their rows lose the file; the caller deletes the
     * files after the commit).
     * @param {number} clubId
     * @param {readonly { id: number, sent: readonly string[] }[]} items
     * @param {number} at
     * @param {{ clearOriginals?: boolean }} [options]
     * @returns {string[]} The original files to delete.
     */
    markBackedUp(clubId, items, at, { clearOriginals = false } = {}) {
      const get = db.prepare(
        `SELECT backup_at, sha256, thumb_sha256, original_file, original_sha256
         FROM photos WHERE id = ? AND club_id = ?`,
      );
      const mark = db.prepare(
        `UPDATE photos SET backup_at = ?,
           original_on_live_at = CASE WHEN original_file IS NOT NULL THEN ? ELSE original_on_live_at END
         WHERE id = ?`,
      );
      const clear = db.prepare('UPDATE photos SET original_file = NULL WHERE id = ?');
      const queue = db.prepare(
        'INSERT OR IGNORE INTO photo_backup_removals (club_id, sha256) VALUES (?, ?)',
      );
      /** @type {string[]} */
      const originals = [];
      for (const { id, sent } of items) {
        const row = get.get(id, clubId);
        if (!row) {
          for (const sha of sent) queue.run(clubId, sha);
          continue;
        }
        if (row.backup_at !== null) continue;
        const has = [row.sha256, row.thumb_sha256, row.original_file ? row.original_sha256 : null];
        if (!has.every((sha) => sha === null || sent.includes(String(sha)))) continue;
        mark.run(at, at, id);
        if (clearOriginals && row.original_file) {
          clear.run(id);
          originals.push(String(row.original_file));
        }
      }
      return originals;
    },

    /**
     * How many of the club's photos have an original that is no longer on this computer because
     * live's photo backups held it.
     * @param {number} clubId
     */
    countClearedOriginals(clubId) {
      return Number(
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM photos WHERE club_id = ? AND original_file IS NULL
               AND original_sha256 IS NOT NULL AND original_on_live_at IS NOT NULL`,
          )
          .get(clubId)?.n ?? 0,
      );
    },

    /**
     * Forgets what live's photo backups hold (a new key), and the removals noted for the old one.
     * @param {number} clubId
     */
    clearBackups(clubId) {
      db.prepare('UPDATE photos SET backup_at = NULL WHERE club_id = ?').run(clubId);
      db.prepare('DELETE FROM photo_backup_removals WHERE club_id = ?').run(clubId);
    },

    /**
     * Files to take off live's photo backups (a backed-up photo's record went), at most `limit`.
     * @param {number} clubId
     * @param {number} [limit]
     * @returns {string[]}
     */
    backupRemovals(clubId, limit = 100) {
      return db
        .prepare(
          'SELECT sha256 FROM photo_backup_removals WHERE club_id = ? ORDER BY sha256 LIMIT ?',
        )
        .all(clubId, limit)
        .map((r) => String(r.sha256));
    },

    /**
     * Whether another of the club's photos still has this file, so live's backup of it stays.
     * @param {number} clubId
     * @param {string} sha256
     */
    fileStillUsed(clubId, sha256) {
      return (
        db
          .prepare(
            `SELECT 1 AS found FROM photos WHERE club_id = ?
               AND (sha256 = ? OR thumb_sha256 = ? OR original_sha256 = ?) LIMIT 1`,
          )
          .get(clubId, sha256, sha256, sha256) !== undefined
      );
    },

    /** A file is off live's photo backups (or stays for another photo). @param {number} clubId @param {string} sha256 */
    backupRemoved(clubId, sha256) {
      db.prepare('DELETE FROM photo_backup_removals WHERE club_id = ? AND sha256 = ?').run(
        clubId,
        sha256,
      );
    },

    /** Whether files wait to come off live's photo backups. @param {number} clubId */
    hasBackupRemovals(clubId) {
      return (
        db
          .prepare('SELECT 1 AS found FROM photo_backup_removals WHERE club_id = ? LIMIT 1')
          .get(clubId) !== undefined
      );
    },

    /**
     * A club's photos live's photo backups hold, for "Fetch photos from live" (P13.7).
     * @param {number} clubId
     * @returns {Photo[]}
     */
    listBackedUp(clubId) {
      return db
        .prepare(`${SELECT} WHERE club_id = ? AND backup_at IS NOT NULL ORDER BY id`)
        .all(clubId)
        .map((row) => /** @type {Photo} */ (toPhoto(row)));
    },

    /**
     * Forgets what live holds (a new key may be another club on live, or a resync asks again).
     * @param {{ clubId?: number, eventId?: number }} which
     */
    clearLiveFiles({ clubId, eventId }) {
      if (eventId !== undefined) {
        db.prepare('UPDATE photos SET live_files_at = NULL WHERE event_id = ?').run(eventId);
      } else if (clubId !== undefined) {
        db.prepare('UPDATE photos SET live_files_at = NULL WHERE club_id = ?').run(clubId);
      }
    },

    /** @param {number} id @returns {boolean} Whether a row was removed. */
    remove(id) {
      return Number(db.prepare('DELETE FROM photos WHERE id = ?').run(id).changes) > 0;
    },

    /**
     * Every file path a club's photo records name (event photos, car photos and members' saved
     * car photos), to delete with the club.
     * @param {number} clubId
     * @returns {string[]}
     */
    filesOfClub(clubId) {
      /** @type {string[]} */
      const files = [];
      for (const row of db
        .prepare('SELECT display_file, thumb_file, original_file FROM photos WHERE club_id = ?')
        .all(clubId)) {
        for (const value of Object.values(row)) if (typeof value === 'string') files.push(value);
      }
      return files;
    },

    /**
     * Every file path the records name, for checking the folder against the database.
     * @returns {Set<string>}
     */
    allFiles() {
      /** @type {Set<string>} */
      const files = new Set();
      for (const row of db
        .prepare('SELECT display_file, thumb_file, original_file FROM photos')
        .all()) {
        for (const value of Object.values(row)) if (typeof value === 'string') files.add(value);
      }
      return files;
    },

    /**
     * Bytes held on this computer, by kind of copy.
     * @returns {{ photos: number, display: number, thumb: number, original: number }}
     */
    storageTotals() {
      const row = /** @type {Record<string, any>} */ (
        db
          .prepare(
            `SELECT COUNT(*) AS photos,
               COALESCE(SUM(CASE WHEN display_file IS NOT NULL THEN display_bytes END), 0) AS display,
               COALESCE(SUM(CASE WHEN thumb_file IS NOT NULL THEN thumb_bytes END), 0) AS thumb,
               COALESCE(SUM(CASE WHEN original_file IS NOT NULL THEN original_bytes END), 0) AS original
             FROM photos`,
          )
          .get()
      );
      return {
        photos: Number(row.photos),
        display: Number(row.display),
        thumb: Number(row.thumb),
        original: Number(row.original),
      };
    },
  };
}
