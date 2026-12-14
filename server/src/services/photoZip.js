// SPDX-License-Identifier: AGPL-3.0-only
// The event photo download (P13.6): a zip written straight to the response, file by file, so a
// season of originals (gigabytes) never sits in memory. JPEGs don't compress, so files are stored
// as they are. fflate writes Zip64 headers when the archive passes 4 GB.
import { createReadStream } from 'node:fs';
import { Zip, ZipPassThrough } from 'fflate';

/**
 * @typedef {object} ZipEntry
 * @property {string} name The path inside the zip.
 * @property {string} file The file on disk.
 * @property {number} mtime When the photo was taken or sent (ms).
 */

/**
 * Writes the entries as a zip to `out`. Files missing from this computer are left out. Waits for
 * the reader when the response's buffer is full, so a slow phone doesn't fill the server's memory.
 * @param {readonly ZipEntry[]} entries
 * @param {import('node:stream').Writable} out
 * @returns {Promise<{ files: number, missing: number }>}
 */
export function writePhotoZip(entries, out) {
  return new Promise((resolve, reject) => {
    let failed = false;
    /** @type {import('node:fs').ReadStream | null} */
    let reader = null;
    const zip = new Zip((err, chunk, final) => {
      if (failed) return;
      if (err) {
        fail(err);
        return;
      }
      out.write(chunk);
      if (final) out.end();
    });

    /** @param {unknown} err */
    function fail(err) {
      if (failed) return;
      failed = true;
      reader?.destroy();
      zip.terminate();
      reject(err);
    }

    out.on('error', fail);
    out.on('close', () => {
      // The phone went away: stop reading files.
      if (!out.writableFinished) fail(new Error('The download was cancelled'));
    });

    let files = 0;
    let missing = 0;
    let index = 0;

    function next() {
      if (failed) return;
      if (index >= entries.length) {
        zip.end();
        out.once('finish', () => resolve({ files, missing }));
        return;
      }
      const entry = entries[index++];
      const current = createReadStream(entry.file);
      reader = current;
      /** @type {ZipPassThrough | null} */
      let item = null;
      current.on('error', (err) => {
        if (failed) return;
        if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT' && item === null) {
          missing++;
          next();
          return;
        }
        fail(err);
      });
      current.on('open', () => {
        if (failed) return;
        item = new ZipPassThrough(entry.name);
        item.mtime = new Date(entry.mtime);
        zip.add(item);
      });
      current.on('data', (chunk) => {
        if (failed) return;
        /** @type {ZipPassThrough} */ (item).push(
          typeof chunk === 'string' ? Buffer.from(chunk) : chunk,
        );
        if (out.writableNeedDrain) {
          current.pause();
          out.once('drain', () => current.resume());
        }
      });
      current.on('end', () => {
        if (failed) return;
        /** @type {ZipPassThrough} */ (item).push(new Uint8Array(0), true);
        files++;
        next();
      });
    }

    next();
  });
}
