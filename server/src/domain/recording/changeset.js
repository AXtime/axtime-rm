// SPDX-License-Identifier: AGPL-3.0-only

// Reading and cutting SQLite session changesets (phase-17 P17.3). A recording keeps database
// changes that no recorded input made (an MSR import, the demo timer, a recombine of another
// day) as `change` inputs. Such a changeset can hold rows a recording must never carry (sessions,
// PIN hashes, settings, another club's members), so it is cut down change by change to the rows
// of the recorded event and club.
//
// The format (sqlite.org/sessionintro.html, "Changeset format"): for each table, a header of
// 'T', the column count (varint), one primary-key flag byte per column and the table name ending
// in a zero byte; then its changes, each an operation byte (INSERT 18, UPDATE 23, DELETE 9), an
// "indirect" byte and one record (INSERT: the new row, DELETE: the old row) or two (UPDATE: the
// old values, then the new; columns that didn't change and aren't the key have no value). A
// record is one value per column: a type byte, then 0 = no value, 1 = 8-byte integer, 2 = 8-byte
// real, 3 = text and 4 = blob (a varint length, then the bytes), 5 = NULL.

const TABLE = 0x54; // 'T'
/** @type {Map<number, 'insert' | 'update' | 'delete'>} */
const OPS = new Map([
  [18, 'insert'],
  [23, 'update'],
  [9, 'delete'],
]);

/**
 * A value as read: `undefined` for "no value" (an unchanged column of an UPDATE).
 * @typedef {number | bigint | string | Uint8Array | null | undefined} Value
 * @typedef {{
 *   table: string, columns: number, pk: boolean[], header: Uint8Array,
 *   op: 'insert' | 'update' | 'delete', bytes: Uint8Array,
 *   old: Value[] | null, new: Value[] | null,
 * }} Change
 * `header` is the table's header bytes and `bytes` the change's own, so a changeset can be put
 * back together from any of its changes.
 */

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

const decoder = new TextDecoder();

/**
 * Reads one record of `columns` values.
 * @param {Uint8Array} buf
 * @param {number} at
 * @param {number} columns
 * @returns {[values: Value[], next: number]}
 */
function readRecord(buf, at, columns) {
  let pos = at;
  /** @type {Value[]} */
  const values = [];
  for (let c = 0; c < columns; c++) {
    const type = buf[pos++];
    if (type === 0) values.push(undefined);
    else if (type === 5) values.push(null);
    else if (type === 1 || type === 2) {
      if (pos + 8 > buf.length) throw new RangeError('Changeset ends inside a row');
      const view = new DataView(buf.buffer, buf.byteOffset + pos, 8);
      if (type === 2) values.push(view.getFloat64(0));
      else {
        const big = view.getBigInt64(0);
        const small = Number(big);
        values.push(Number.isSafeInteger(small) ? small : big);
      }
      pos += 8;
    } else if (type === 3 || type === 4) {
      const [length, next] = varint(buf, pos);
      if (next + length > buf.length) throw new RangeError('Changeset ends inside a row');
      const bytes = buf.subarray(next, next + length);
      values.push(type === 3 ? decoder.decode(bytes) : bytes);
      pos = next + length;
    } else {
      throw new RangeError(`Unknown value type ${type} in changeset`);
    }
  }
  return [values, pos];
}

/**
 * Every change in the changeset, in order.
 * @param {Uint8Array} buf
 * @returns {Change[]}
 */
export function readChangeset(buf) {
  /** @type {Change[]} */
  const changes = [];
  let pos = 0;
  while (pos < buf.length) {
    if (buf[pos] !== TABLE) throw new RangeError(`Expected a table header at byte ${pos}`);
    const start = pos;
    const [columns, afterCount] = varint(buf, pos + 1);
    const pk = [...buf.subarray(afterCount, afterCount + columns)].map((b) => b !== 0);
    let nameEnd = afterCount + columns;
    while (nameEnd < buf.length && buf[nameEnd] !== 0) nameEnd++;
    if (nameEnd >= buf.length) throw new RangeError('Changeset ends inside a table name');
    const table = decoder.decode(buf.subarray(afterCount + columns, nameEnd));
    pos = nameEnd + 1;
    const header = buf.subarray(start, pos);
    while (pos < buf.length && buf[pos] !== TABLE) {
      const op = OPS.get(buf[pos]);
      if (op === undefined) throw new RangeError(`Unknown change ${buf[pos]} at byte ${pos}`);
      const changeStart = pos;
      pos += 2;
      /** @type {Value[] | null} */
      let before = null;
      /** @type {Value[] | null} */
      let after = null;
      if (op !== 'insert') [before, pos] = readRecord(buf, pos, columns);
      if (op !== 'delete') [after, pos] = readRecord(buf, pos, columns);
      changes.push({
        table,
        columns,
        pk,
        header,
        op,
        bytes: buf.subarray(changeStart, pos),
        old: before,
        new: after,
      });
    }
  }
  return changes;
}

/**
 * Puts a changeset back together from some of its changes (in their order), byte for byte, so
 * it still applies.
 * @param {readonly Change[]} changes
 * @returns {Uint8Array} Empty when there are none.
 */
export function writeChangeset(changes) {
  /** @type {Uint8Array[]} */
  const parts = [];
  /** @type {Uint8Array | null} */
  let header = null;
  for (const change of changes) {
    if (change.header !== header) {
      header = change.header;
      parts.push(header);
    }
    parts.push(change.bytes);
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * The changeset's tables, with how many changes each has.
 * @param {Uint8Array} buf
 * @returns {{ table: string, changes: number }[]}
 */
export function changesetTables(buf) {
  /** @type {{ table: string, changes: number }[]} */
  const out = [];
  for (const change of readChangeset(buf)) {
    const last = out.at(-1);
    if (last && last.table === change.table) last.changes++;
    else out.push({ table: change.table, changes: 1 });
  }
  return out;
}

/**
 * The same changeset with only the changes `keep` accepts.
 * @param {Uint8Array} buf
 * @param {(change: Change) => boolean} keep
 * @returns {Uint8Array} Empty when none is kept.
 */
export function filterChangeset(buf, keep) {
  return writeChangeset(readChangeset(buf).filter(keep));
}

/**
 * An SQLite varint for a length (lengths in a changeset stay far below 2^56: 8 bytes at most).
 * @param {number} n
 * @returns {number[]}
 */
function varintBytes(n) {
  const out = [n % 128];
  let rest = Math.floor(n / 128);
  while (rest > 0) {
    out.unshift((rest % 128) | 0x80);
    rest = Math.floor(rest / 128);
  }
  return out;
}

const encoder = new TextEncoder();

/**
 * One record's bytes (the reverse of `readRecord`). A whole number is written as an integer:
 * the tables a recording keeps have no REAL columns.
 * @param {readonly Value[]} values
 * @returns {number[]}
 */
function recordBytes(values) {
  /** @type {number[]} */
  const out = [];
  for (const v of values) {
    if (v === undefined) out.push(0);
    else if (v === null) out.push(5);
    else if (typeof v === 'bigint' || (typeof v === 'number' && Number.isInteger(v))) {
      const view = new DataView(new ArrayBuffer(8));
      view.setBigInt64(0, BigInt(v));
      out.push(1, ...new Uint8Array(view.buffer));
    } else if (typeof v === 'number') {
      const view = new DataView(new ArrayBuffer(8));
      view.setFloat64(0, v);
      out.push(2, ...new Uint8Array(view.buffer));
    } else {
      const bytes = typeof v === 'string' ? encoder.encode(v) : v;
      out.push(typeof v === 'string' ? 3 : 4, ...varintBytes(bytes.length), ...bytes);
    }
  }
  return out;
}

/**
 * The same change with other values (anonymized names, P17.5): its `bytes` written again from
 * `old` and `new`, keeping the operation and "indirect" bytes.
 * @param {Change} change
 * @param {{ old: Value[] | null, new: Value[] | null }} values
 * @returns {Change}
 */
export function withValues(change, values) {
  const bytes = [change.bytes[0], change.bytes[1]];
  if (change.op !== 'insert' && values.old) bytes.push(...recordBytes(values.old));
  if (change.op !== 'delete' && values.new) bytes.push(...recordBytes(values.new));
  return { ...change, old: values.old, new: values.new, bytes: Uint8Array.from(bytes) };
}
