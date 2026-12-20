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
  let writing = false;
  let stopped = false;
  /** Set by destroy while a write runs: it closes once that write has come back. @type {(() => void) | null} */
  let closeWhenDone = null;

  return new Writable({
    construct(callback) {
      open(file, 'w', (err, opened) => {
        fd = err ? null : opened;
        callback(err);
      });
    },
    write(chunk, _encoding, callback) {
      const buffer = /** @type {Buffer} */ (chunk);
      writing = true;
      /** @param {number} offset */
      const rest = (offset) => {
        if (stopped || fd === null) return done(new Error('the file was closed'));
        if (offset >= buffer.length) return done(null);
        write(fd, buffer, offset, buffer.length - offset, null, (err, n) =>
          err ? done(err) : rest(offset + n),
        );
      };
      /** @param {Error | null} err */
      const done = (err) => {
        writing = false;
        const close = closeWhenDone;
        closeWhenDone = null;
        close?.();
        callback(err);
      };
      rest(0);
    },
    final(callback) {
      const opened = fd;
      fd = null;
      if (opened === null) return callback();
      close(opened, (err) => callback(err));
    },
    // The descriptor is closed only once no write is using it: a number closed under a running
    // write could be handed to the next file opened, which would then get these bytes.
    destroy(err, callback) {
      stopped = true;
      const opened = fd;
      fd = null;
      const finish = () => (opened === null ? callback(err) : close(opened, () => callback(err)));
      if (writing) closeWhenDone = finish;
      else finish();
    },
  });
}
