// SPDX-License-Identifier: AGPL-3.0-only

// Splitting an SQLite session changeset by table (phase-17 P17.3). A recording keeps database
// changes that no recorded request made (an MSR sync, a CLI command, the demo timer) as `change`
// inputs. Those changesets can also hold rows a recording must never carry (sessions, PIN hashes,
// audit, sync state), so only the tables `start.db` keeps are copied across.
//
// The format (sqlite.org/sessionintro.html, "Changeset format"): for each table, a header of
// 'T', the column count (varint), one primary-key flag byte per column and the table name ending
// in a zero byte; then its changes, each an operation byte (INSERT 18, UPDATE 23, DELETE 9), an
// "indirect" byte and one record (INSERT, DELETE) or two (UPDATE, old then new). A record is one
// value per column: a type byte, then 0 = no value, 1 = 8-byte integer, 2 = 8-byte real,
// 3 = text and 4 = blob (a varint length, then the bytes), 5 = NULL.

const TABLE = 0x54; // 'T'
const OPS = new Map([
  [18, 1], // INSERT: the new row
  [9, 1], // DELETE: the old row
  [23, 2], // UPDATE: old values, then new
]);

/**
 * Reads an SQLite varint (big-endian, 7 bits a byte, a 9th byte of 8 bits).
 * @param {Uint8Array} buf
 * @param {number} at
 * @returns {[value: number, next: number]}
 */
function varint(buf, at) {
  let value = 0;
  for (let i = 0; i < 8; i++) {
    const byte = buf[at + i];
    if (byte === undefined) throw new RangeError('Changeset ends inside a number');
    value = value * 128 + (byte & 0x7f);
    if (byte < 0x80) return [value, at + i + 1];
  }
  const last = buf[at + 8];
  if (last === undefined) throw new RangeError('Changeset ends inside a number');
  return [value * 256 + last, at + 9];
}

/**
 * Skips one record of `columns` values.
 * @param {Uint8Array} buf
 * @param {number} at
 * @param {number} columns
 */
function skipRecord(buf, at, columns) {
  let pos = at;
  for (let c = 0; c < columns; c++) {
    const type = buf[pos++];
    if (type === 1 || type === 2) pos += 8;
    else if (type === 3 || type === 4) {
      const [length, next] = varint(buf, pos);
      pos = next + length;
    } else if (type !== 0 && type !== 5) {
      throw new RangeError(`Unknown value type ${type} in changeset`);
    }
  }
  if (pos > buf.length) throw new RangeError('Changeset ends inside a row');
  return pos;
}

/**
 * The changeset's tables, each with where its part starts and ends.
 * @param {Uint8Array} buf
 * @returns {{ table: string, start: number, end: number, changes: number }[]}
 */
export function changesetTables(buf) {
  /** @type {{ table: string, start: number, end: number, changes: number }[]} */
  const parts = [];
  let pos = 0;
  while (pos < buf.length) {
    if (buf[pos] !== TABLE) throw new RangeError(`Expected a table header at byte ${pos}`);
    const start = pos;
    const [columns, afterCount] = varint(buf, pos + 1);
    let nameEnd = afterCount + columns;
    while (nameEnd < buf.length && buf[nameEnd] !== 0) nameEnd++;
    if (nameEnd >= buf.length) throw new RangeError('Changeset ends inside a table name');
    const table = new TextDecoder().decode(buf.subarray(afterCount + columns, nameEnd));
    pos = nameEnd + 1;
    let changes = 0;
    while (pos < buf.length && buf[pos] !== TABLE) {
      const records = OPS.get(buf[pos]);
      if (records === undefined) throw new RangeError(`Unknown change ${buf[pos]} at byte ${pos}`);
      pos += 2;
      for (let r = 0; r < records; r++) pos = skipRecord(buf, pos, columns);
      changes++;
    }
    parts.push({ table, start, end: pos, changes });
  }
  return parts;
}

/**
 * The same changeset with only the tables `keep` accepts (byte for byte, so it still applies).
 * @param {Uint8Array} buf
 * @param {(table: string) => boolean} keep
 * @returns {Uint8Array} Empty when no table is kept.
 */
export function filterChangeset(buf, keep) {
  const kept = changesetTables(buf).filter((p) => keep(p.table));
  const out = new Uint8Array(kept.reduce((n, p) => n + p.end - p.start, 0));
  let at = 0;
  for (const p of kept) {
    out.set(buf.subarray(p.start, p.end), at);
    at += p.end - p.start;
  }
  return out;
}
