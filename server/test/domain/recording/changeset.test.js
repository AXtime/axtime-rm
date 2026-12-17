// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { changesetTables, filterChangeset } from '../../../src/domain/recording/changeset.js';

const SCHEMA = `CREATE TABLE runs (id INTEGER PRIMARY KEY, raw REAL, note TEXT, data BLOB, n INTEGER);
  CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id INTEGER);`;

/** A changeset touching both tables with every kind of value and change. */
function sample() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  db.exec("INSERT INTO runs VALUES (1, 1.5, 'old', x'00', 5), (2, NULL, 'gone', NULL, 300)");
  const session = db.createSession();
  db.exec(`INSERT INTO runs VALUES (3, 45.25, '${'long text '.repeat(30)}', x'0102ff', -7);
    INSERT INTO sessions VALUES ('secret-session-id', 9);
    UPDATE runs SET note = 'new', n = 9007199254740991 WHERE id = 1;
    DELETE FROM runs WHERE id = 2;`);
  const changeset = session.changeset();
  session.close();
  return { db, changeset };
}

test('a changeset lists its tables and changes', () => {
  const { changeset } = sample();
  assert.deepEqual(
    changesetTables(changeset).map((p) => [p.table, p.changes]),
    [
      ['runs', 3],
      ['sessions', 1],
    ],
  );
});

test('the filtered changeset applies and leaves the other table untouched', () => {
  const { changeset } = sample();
  const kept = filterChangeset(changeset, (table) => table !== 'sessions');
  assert.equal(Buffer.from(kept).includes('secret-session-id'), false);

  const copy = new DatabaseSync(':memory:');
  copy.exec(SCHEMA);
  copy.exec("INSERT INTO runs VALUES (1, 1.5, 'old', x'00', 5), (2, NULL, 'gone', NULL, 300)");
  assert.equal(copy.applyChangeset(kept), true);
  assert.deepEqual(
    copy
      .prepare('SELECT id, note, n FROM runs ORDER BY id')
      .all()
      .map((r) => [r.id, r.note, r.n]),
    [
      [1, 'new', 9007199254740991],
      [3, 'long text '.repeat(30), -7],
    ],
  );
  assert.equal(copy.prepare('SELECT count(*) AS n FROM sessions').get()?.n, 0);
});

test('nothing kept gives an empty changeset, everything kept gives it back', () => {
  const { changeset } = sample();
  assert.equal(filterChangeset(changeset, () => false).length, 0);
  assert.deepEqual(
    filterChangeset(changeset, () => true),
    changeset,
  );
  assert.deepEqual(changesetTables(new Uint8Array()), []);
});

test('a cut or foreign changeset is refused, not misread', () => {
  const { changeset } = sample();
  assert.throws(() => changesetTables(changeset.subarray(0, changeset.length - 3)), RangeError);
  assert.throws(() => changesetTables(new Uint8Array([0x50, 1, 1, 0x61, 0])), RangeError);
});
