// SPDX-License-Identifier: AGPL-3.0-only

// A writable stream to a file, for downloads (Check for updates, `axtime upgrade`). Use it instead
// of fs.createWriteStream: inside the single executable, Node 26.14's virtual file system routes
// fs.writev through a handler that doesn't exist, so a WriteStream that has more than one chunk
// waiting (always the case while the file is still opening) crashes with "h.writev is not a
// function". This stream writes one chunk at a time with fs.write, which the handler has.

import { close, open, write } from 'node:fs';
import { Writable } from 'node:stream';

/**
 * Opens `file` for writing (replacing it) and writes each chunk in turn.
 * @param {string} file
 * @returns {Writable}
 */
export function fileSink(file) {
  /** @type {number | null} */
  let fd = null;
  return new Writable({
    construct(callback) {
      open(file, 'w', (err, opened) => {
        fd = err ? null : opened;
        callback(err);
      });
    },
    write(chunk, _encoding, callback) {
      const buffer = /** @type {Buffer} */ (chunk);
      /** @param {number} offset */
      const rest = (offset) => {
        if (offset >= buffer.length) return callback();
        write(/** @type {number} */ (fd), buffer, offset, buffer.length - offset, null, (err, n) =>
          err ? callback(err) : rest(offset + n),
        );
      };
      rest(0);
    },
    final(callback) {
      const opened = fd;
      fd = null;
      if (opened === null) return callback();
      close(opened, (err) => callback(err));
    },
    destroy(err, callback) {
      const opened = fd;
      fd = null;
      if (opened === null) return callback(err);
      close(opened, () => callback(err));
    },
  });
}
