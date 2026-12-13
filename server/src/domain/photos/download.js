// SPDX-License-Identifier: AGPL-3.0-only
// What goes in an event's photo download (P13.6) and the names inside the zip.

/** The times a zip entry can carry (DOS dates; kept a day inside, for time zones). */
const ZIP_FIRST_MS = Date.UTC(1980, 0, 2);
const ZIP_LAST_MS = Date.UTC(2099, 11, 30);

/** Which copy a download holds. */
export const DOWNLOAD_COPIES = /** @type {const} */ (['original', 'display']);

/** @typedef {typeof DOWNLOAD_COPIES[number]} DownloadCopy */

/**
 * Letters, digits and dashes only, so every computer can open the name.
 * @param {string} text
 */
function safePart(text) {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

/**
 * The zip's entries: approved event photos in `event-photos/`, and with `withCars` each entry's
 * current car photo in `car-photos/`, named by car number and class. An original that is no
 * longer on this computer (cleared once live holds it) falls back to the display copy.
 * @param {object} args
 * @param {readonly import('../../db/repos/photos.js').Photo[]} args.eventPhotos
 * @param {readonly { carNumber: string, className: string, vehiclePhotoId: number | null }[]} args.entries
 * @param {ReadonlyMap<number, import('../../db/repos/photos.js').Photo>} args.carPhotos By id.
 * @param {DownloadCopy} args.copy
 * @param {boolean} args.withCars
 * @returns {{ name: string, file: string, mtime: number }[]} `file` is the stored path.
 */
export function photoDownloadEntries({ eventPhotos, entries, carPhotos, copy, withCars }) {
  /**
   * The time a zip can hold (1980–2099): a camera with its clock reset sends 1970.
   * @param {import('../../db/repos/photos.js').Photo} photo
   */
  const timeOf = (photo) => {
    const t = photo.takenAt ?? photo.createdAt;
    return t >= ZIP_FIRST_MS && t <= ZIP_LAST_MS ? t : photo.createdAt;
  };
  /** @param {import('../../db/repos/photos.js').Photo} photo */
  const fileOf = (photo) =>
    (copy === 'original' ? photo.originalFile : null) ?? photo.displayFile ?? null;
  const out = [];
  for (const photo of [...eventPhotos].sort((a, b) => a.id - b.id)) {
    if (photo.kind !== 'event' || photo.status !== 'approved') continue;
    const file = fileOf(photo);
    if (!file) continue;
    const credit = safePart(photo.credit);
    out.push({
      name: `event-photos/photo-${photo.id}${credit ? `-${credit}` : ''}.jpg`,
      file,
      mtime: timeOf(photo),
    });
  }
  if (withCars) {
    const added = new Set();
    for (const entry of entries) {
      const photo = entry.vehiclePhotoId === null ? null : carPhotos.get(entry.vehiclePhotoId);
      const file = photo ? fileOf(photo) : null;
      // Each photo once, even if two entries point at it.
      if (!photo || !file || added.has(photo.id)) continue;
      added.add(photo.id);
      const car = [safePart(entry.carNumber), safePart(entry.className)].filter(Boolean).join('-');
      out.push({
        name: `car-photos/${car ? `${car}-` : ''}${photo.id}.jpg`,
        file,
        mtime: timeOf(photo),
      });
    }
  }
  return out;
}

/**
 * The download's file name, from the event's date and name.
 * @param {{ date: string, name: string }} event
 */
export function photoDownloadName(event) {
  const name = safePart(event.name);
  return `${event.date}${name ? `-${name}` : ''}-photos.zip`;
}
