// SPDX-License-Identifier: AGPL-3.0-only

// Photo files on this computer (phase-13 P13.1). They live in the data folder's photos/ folder,
// beside uploads/ and never inside it: .axtbak backups copy uploads/ whole, and a season of
// photos with originals is tens of GB (conversion/phase-13-photos.md, "Storage on the RM
// computer"). Photos get their own copies instead (USB stick, event zip, live.axti.me).
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { clubsRepo } from '../db/repos/clubs.js';
import { memberCarsRepo } from '../db/repos/memberCars.js';
import { participantsRepo } from '../db/repos/participants.js';
import { photosRepo } from '../db/repos/photos.js';
import { MIN_FREE_BYTES_FOR_EVENT_PHOTOS, photoSettingsOf } from '../domain/photos/settings.js';

export const PHOTOS_DIR = 'photos';

/** Which copy a file is, as the letter in its name. */
const COPY_LETTER = Object.freeze({ display: 'd', thumb: 't', original: 'o' });

/** A stored path: an event's folder (or members/), a generated name and the copy letter. */
const STORED = /^(?:\d+|members)\/[0-9a-f-]{36}-[dto]\.jpg$/;

/**
 * Whether a path relative to the photos folder is one this module stores (the backup computer
 * copies only those, P12.9c).
 * @param {string} relative
 */
export const isStoredPhotoName = (relative) => STORED.test(relative);

/** How long a rejected photo's files stay before they are deleted (Chris's plan: 7 days). */
export const REJECTED_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** An upload that never got its files is cleared after a day. */
export const UNFINISHED_KEEP_MS = 24 * 60 * 60 * 1000;

/**
 * @param {object} deps
 * @param {string} deps.dataDir
 * @param {(dir: string) => number} [deps.freeBytes] Free space on the disk holding `dir`.
 */
export function createPhotoFiles({
  dataDir,
  freeBytes = (dir) => {
    const s = statfsSync(dir);
    return s.bavail * s.bsize;
  },
}) {
  const root = path.join(dataDir, PHOTOS_DIR);

  /**
   * The absolute path of a stored file. Refuses anything that isn't a name this module made, so
   * a damaged or hand-edited row can never point outside the photos folder.
   * @param {string} relative
   */
  function resolve(relative) {
    if (!STORED.test(relative)) throw new Error(`Not a photo file name: ${relative}`);
    return path.join(root, ...relative.split('/'));
  }

  return {
    root,
    resolve,

    /**
     * Saves one copy under a new generated name. Written to a temporary file and renamed, so a
     * crash never leaves half a photo under a real name.
     * @param {number | 'members'} owner The event id, or 'members' for a member's saved car photo.
     * @param {'display' | 'thumb' | 'original'} copy
     * @param {Uint8Array} bytes Already checked and cleaned (domain/photos/jpeg.js).
     * @returns {{ file: string, bytes: number, sha256: string }}
     */
    write(owner, copy, bytes) {
      const file = `${owner}/${randomUUID()}-${COPY_LETTER[copy]}.jpg`;
      const target = resolve(file);
      mkdirSync(path.dirname(target), { recursive: true });
      const partial = `${target}.partial`;
      // Exclusive: the name is new, so an existing file here is never written through.
      writeFileSync(partial, bytes, { flag: 'wx' });
      renameSync(partial, target);
      return {
        file,
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
    },

    /**
     * Puts a file back under its own name ("Fetch photos from live" after a restore, P13.7).
     * Written through a temporary file, like `write`; a file already there is kept.
     * @param {string} file A name a photo record holds.
     * @param {Uint8Array} bytes
     * @returns {boolean} Whether it was written.
     */
    restore(file, bytes) {
      const target = resolve(file);
      if (existsSync(target)) return false;
      mkdirSync(path.dirname(target), { recursive: true });
      const partial = `${target}.partial`;
      // A leftover from a run that stopped halfway goes first; then exclusive, like `write`, so
      // nothing already at that name is ever written through.
      rmSync(partial, { force: true });
      writeFileSync(partial, bytes, { flag: 'wx' });
      renameSync(partial, target);
      return true;
    },

    /** Whether a stored file is on this computer. @param {string} file */
    has(file) {
      return existsSync(resolve(file));
    },

    /**
     * Copies a stored file to another owner under a new name (a saved car photo, P13.3).
     * @param {string} file
     * @param {number | 'members'} owner
     */
    copy(file, owner) {
      const letter = file.slice(-5, -4);
      const copy = /** @type {'display' | 'thumb' | 'original'} */ (
        Object.keys(COPY_LETTER).find(
          (k) => COPY_LETTER[/** @type {keyof typeof COPY_LETTER} */ (k)] === letter,
        )
      );
      return this.write(owner, copy, readFileSync(resolve(file)));
    },

    /**
     * Deletes stored files; a file that is already gone is fine.
     * @param {Iterable<string | null | undefined>} files
     */
    remove(files) {
      for (const file of files) {
        if (file) rmSync(resolve(file), { force: true });
      }
    },

    /**
     * Deletes every file of an event, after the event (and with it its photo records) is gone.
     * @param {number} eventId
     */
    removeEvent(eventId) {
      if (!Number.isInteger(eventId) || eventId <= 0)
        throw new Error(`Not an event id: ${eventId}`);
      rmSync(path.join(root, String(eventId)), { recursive: true, force: true });
    },

    /** Free bytes on the disk that holds the photos (the data folder's disk until it exists). */
    freeBytes() {
      mkdirSync(root, { recursive: true });
      return freeBytes(root);
    },

    /** Whether there is room for more event photos; car photos are always taken. */
    roomForEventPhotos() {
      return this.freeBytes() >= MIN_FREE_BYTES_FOR_EVENT_PHOTOS;
    },
  };
}

/** @typedef {ReturnType<typeof createPhotoFiles>} PhotoFiles */

/**
 * Clears rejected photos after a week, uploads that never finished after a day, and car photos
 * of entries that were removed: the rows in one transaction, then the files.
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {PhotoFiles} deps.files
 * @returns {number} How many photos were cleared.
 */
export function clearStalePhotos({ db, files }) {
  const photos = photosRepo(db);
  const now = db.clock();
  const gone = db.transaction(() => {
    const stale = [
      ...photos.listStaleWithStatus('rejected', now - REJECTED_KEEP_MS),
      ...photos.listStaleWithStatus('uploading', now - UNFINISHED_KEEP_MS),
      ...photos.listOrphanedCarPhotos(),
    ];
    for (const photo of stale) photos.remove(photo.id);
    return stale;
  });
  files.remove(gone.flatMap((p) => [p.displayFile, p.thumbFile, p.originalFile]));
  return gone.length;
}

/**
 * What the Server settings page shows about photos.
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {PhotoFiles} deps.files
 */
export function photoStorage({ db, files }) {
  const totals = photosRepo(db).storageTotals();
  const freeBytes = files.freeBytes();
  return {
    photos: totals.photos,
    bytes: totals.display + totals.thumb + totals.original,
    originalBytes: totals.original,
    freeBytes,
    roomForEventPhotos: freeBytes >= MIN_FREE_BYTES_FOR_EVENT_PHOTOS,
  };
}

/**
 * Copies a finished car photo's display copy and thumbnail (not the original: a saved car photo
 * is for recognising the car) into a new photo record for another owner (P13.3). Files are
 * written first; the record is made in the caller's transaction by `record`.
 * @param {object} args
 * @param {PhotoFiles} args.files
 * @param {import('../db/repos/photos.js').Photo} args.photo
 * @param {number | 'members'} args.owner
 */
export function copyCarPhotoFiles({ files, photo, owner }) {
  if (!photo.displayFile || !photo.thumbFile) throw new Error('The photo is not finished');
  const display = files.copy(photo.displayFile, owner);
  let thumb;
  try {
    thumb = files.copy(photo.thumbFile, owner);
  } catch (err) {
    files.remove([display.file]);
    throw err;
  }
  return {
    files: [display.file, thumb.file],
    /** The copied files' fields for `photos.update`. */
    fields: {
      status: /** @type {const} */ ('approved'),
      displayFile: display.file,
      displayBytes: display.bytes,
      sha256: display.sha256,
      thumbFile: thumb.file,
      thumbBytes: thumb.bytes,
      thumbSha256: thumb.sha256,
      width: photo.width,
      height: photo.height,
      takenAt: photo.takenAt,
    },
  };
}

/**
 * A new entry for a member's car starts with that car's saved photo (P13.3): copies it into the
 * event and makes it the entry's car photo. Does nothing (returns null) when the entry has a
 * photo already, isn't a member's, or the car has no saved photo.
 * @param {object} args
 * @param {import('../db/sqlite.js').Db} args.db
 * @param {PhotoFiles} args.files
 * @param {number} args.participantId
 * @returns {import('../db/repos/participants.js').Participant | null} The entry, when changed.
 */
export function giveSavedCarPhoto({ db, files, participantId }) {
  const participants = participantsRepo(db);
  const photos = photosRepo(db);
  const entry = participants.getById(participantId);
  if (!entry || entry.memberId === null || entry.vehiclePhotoId !== null) return null;
  const saved = memberCarsRepo(db).find(entry.memberId, {
    year: entry.carYear,
    make: entry.carMake,
    model: entry.carModel,
    color: entry.carColor,
  });
  const source = saved?.photoId == null ? null : photos.getById(saved.photoId);
  if (source?.status !== 'approved') return null;
  const copied = copyCarPhotoFiles({ files, photo: source, owner: entry.eventId });
  try {
    return db.transaction(() => {
      const current = participants.getById(participantId);
      if (!current || current.vehiclePhotoId !== null) {
        files.remove(copied.files);
        return null;
      }
      const made = photos.create({
        clubId: source.clubId,
        eventId: current.eventId,
        kind: 'vehicle',
        participantId: current.id,
      });
      photos.update(made.id, copied.fields);
      return participants.update(current.id, { vehiclePhotoId: made.id });
    });
  } catch (err) {
    files.remove(copied.files);
    throw err;
  }
}

/**
 * New entries made in bulk (the CSV import, a multi-day event's entries carried to the next day)
 * start with their member car's saved photo too, like one registered at the desk (Chris,
 * 2026-12-16). Only while the club uses photos; a failure for one entry only means no photo.
 * Call after the entries' transaction.
 * @param {object} args
 * @param {import('../db/sqlite.js').Db} args.db
 * @param {PhotoFiles | undefined} args.files
 * @param {number} args.clubId
 * @param {Iterable<number>} args.entryIds
 * @returns {number} How many entries got a photo.
 */
export function giveSavedCarPhotos({ db, files, clubId, entryIds }) {
  if (!files) return 0;
  const club = clubsRepo(db).getById(clubId);
  if (!club || !photoSettingsOf(club).enabled) return 0;
  let given = 0;
  for (const participantId of entryIds) {
    try {
      if (giveSavedCarPhoto({ db, files, participantId })) given += 1;
    } catch {
      // The entry is saved either way.
    }
  }
  return given;
}
