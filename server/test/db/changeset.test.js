// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readChangeset } from '../../src/db/changeset.js';
import { testDb } from '../helpers/db.js';

test('readChangeset: inserts, updates and deletes with every kind of value', (t) => {
  const db = testDb(t, { migrated: false });
  db.exec(`CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT, b REAL, c BLOB, d INTEGER);
    CREATE TABLE pair (x INTEGER, y TEXT, v TEXT, PRIMARY KEY (x, y));
    INSERT INTO t VALUES (1, 'x', 1.5, x'0102', 5), (2, 'gone', NULL, NULL, 9007199254740993);
    INSERT INTO pair VALUES (1, 'a', 'old')`);
  const session = db.raw.createSession();
  db.exec(`INSERT INTO t VALUES (3, 'héllo', 2.25, x'ff', -7);
    UPDATE t SET a = 'y' WHERE id = 1;
    DELETE FROM t WHERE id = 2;
    UPDATE pair SET v = 'new' WHERE x = 1 AND y = 'a'`);
  const changes = readChangeset(session.changeset());
  session.close();

  const byOp = (/** @type {string} */ table, /** @type {string} */ op) =>
    changes.find((c) => c.table === table && c.op === op);
  assert.deepEqual(byOp('t', 'insert')?.new, [3, 'héllo', 2.25, new Uint8Array([0xff]), -7]);
  assert.equal(byOp('t', 'insert')?.old, null);
  // An update: the key and the changed column; the rest isn't there.
  assert.deepEqual(byOp('t', 'update')?.old, [1, 'x', undefined, undefined, undefined]);
  assert.deepEqual(byOp('t', 'update')?.new, [undefined, 'y', undefined, undefined, undefined]);
  // A delete carries every old value; past 2^53 an integer stays exact.
  assert.deepEqual(byOp('t', 'delete')?.old, [2, 'gone', null, null, 9007199254740993n]);
  assert.deepEqual(byOp('t', 'delete')?.pk, [true, false, false, false, false]);
  assert.deepEqual(byOp('pair', 'update')?.pk, [true, true, false]);
  assert.deepEqual(byOp('pair', 'update')?.new, [undefined, undefined, 'new']);
});

test('readChangeset: an empty changeset has no changes; a cut one is refused', (t) => {
  assert.deepEqual(readChangeset(new Uint8Array()), []);
  const db = testDb(t, { migrated: false });
  db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT)');
  const session = db.raw.createSession();
  db.exec("INSERT INTO t VALUES (1, 'a value long enough to cut')");
  const whole = session.changeset();
  session.close();
  assert.throws(() => readChangeset(whole.subarray(0, whole.length - 5)), /ends too early/);
  assert.throws(() => readChangeset(new Uint8Array([7, 0])), /Unexpected byte/);
});
