// SPDX-License-Identifier: AGPL-3.0-only

// Reads which rows a changeset touched (phase 12, P12.7b). `node:sqlite` applies changesets but
// has no way to look inside one, and a backup computer must know which events and runs a batch
// changed to tell its screens. The format is SQLite's documented session changeset format
// (https://www.sqlite.org/sessionintro.html, "Changeset Format" in sqlite3session.h):
//
//   table   'T' (0x54), varint column count, one byte per column (non-zero = primary key),
//           the table name, NUL-terminated
//   change  op byte (INSERT 18, DELETE 9, UPDATE 23), indirect byte, then the old values
//           (DELETE, UPDATE) and the new values (INSERT, UPDATE), one per column
//   value   0 not present, 1 integer (8 bytes, big-endian), 2 real (8 bytes), 3 text and
//           4 blob (varint length, bytes), 5 NULL
//
// An UPDATE carries the primary key and the changed columns only, so a caller that needs
// another column reads the row afterwards.

/** @type {Record<number, 'insert' | 'delete' | 'update'>} */
const OP = { 18: 'insert', 9: 'delete', 23: 'update' };

/**
 * @typedef {null | number | bigint | string | Uint8Array | undefined} ChangeValue
 *   `undefined`: not in the change (an UPDATE's unchanged columns).
 * @typedef {object} RowChange
 * @property {string} table
 * @property {'insert' | 'delete' | 'update'} op
 * @property {boolean[]} pk Which columns are the primary key, by position.
 * @property {ChangeValue[] | null} old Values before (DELETE, UPDATE).
 * @property {ChangeValue[] | null} new Values after (INSERT, UPDATE).
 */

/**
 * Every row change in a changeset, in order.
 * @param {Uint8Array} changeset
 * @returns {RowChange[]}
 */
export function readChangeset(changeset) {
  const bytes = changeset;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = new TextDecoder();
  let at = 0;

  const need = (/** @type {number} */ n) => {
    if (at + n > bytes.length) throw new Error('The changeset ends too early');
  };
  const varint = () => {
    let value = 0;
    for (let i = 0; i < 9; i++) {
      need(1);
      const b = bytes[at++];
      if (i === 8) return value * 256 + b;
      value = value * 128 + (b & 0x7f);
      if ((b & 0x80) === 0) return value;
    }
    return value;
  };
  const value = () => {
    need(1);
    const type = bytes[at++];
    switch (type) {
      case 0:
        return undefined;
      case 1: {
        need(8);
        const n = view.getBigInt64(at);
        at += 8;
        return n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER)
          ? Number(n)
          : n;
      }
      case 2: {
        need(8);
        const n = view.getFloat64(at);
        at += 8;
        return n;
      }
      case 3:
      case 4: {
        const length = varint();
        need(length);
        const slice = bytes.subarray(at, at + length);
        at += length;
        return type === 3 ? text.decode(slice) : slice;
      }
      case 5:
        return null;
      default:
        throw new Error(`Unknown value type ${type} in the changeset`);
    }
  };

  /** @type {RowChange[]} */
  const changes = [];
  /** @type {{ name: string, pk: boolean[] } | null} */
  let table = null;
  while (at < bytes.length) {
    const marker = bytes[at];
    if (marker === 0x54) {
      at += 1;
      const columns = varint();
      need(columns);
      const pk = Array.from(bytes.subarray(at, at + columns), (b) => b !== 0);
      at += columns;
      const end = bytes.indexOf(0, at);
      if (end < 0) throw new Error('The changeset ends too early');
      table = { name: text.decode(bytes.subarray(at, end)), pk };
      at = end + 1;
      continue;
    }
    const op = OP[marker];
    if (!op || !table) throw new Error(`Unexpected byte ${marker} in the changeset`);
    at += 2; // op and the indirect flag
    const record = () => table?.pk.map(() => value()) ?? [];
    const old = op === 'insert' ? null : record();
    const fresh = op === 'delete' ? null : record();
    changes.push({ table: table.name, op, pk: table.pk, old, new: fresh });
  }
  return changes;
}
