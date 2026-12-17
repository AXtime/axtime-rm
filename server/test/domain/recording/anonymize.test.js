// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { migrate } from '../../../src/db/migrate.js';
import { RECORDING_TABLES } from '../../../src/db/repos/recordings.js';
import { openDatabase } from '../../../src/db/sqlite.js';
import {
  ANONYMIZE_COLUMNS,
  createAnonymizer,
  findLeaks,
  personalValues,
} from '../../../src/domain/recording/anonymize.js';
import {
  readChangeset,
  withValues,
  writeChangeset,
} from '../../../src/domain/recording/changeset.js';

test('every column of every table a recording keeps rows of has an anonymizing rule', () => {
  const db = openDatabase(':memory:');
  migrate(db);
  const missing = [];
  for (const [table, rule] of Object.entries(RECORDING_TABLES)) {
    if (rule !== 'trim') continue;
    const rules = ANONYMIZE_COLUMNS[table];
    const columns = db.raw
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((c) => String(c.name));
    for (const c of columns) if (!rules || !(c in rules)) missing.push(`${table}.${c}`);
    // And no rule for a column that no longer exists.
    for (const c of Object.keys(rules ?? {})) assert.ok(columns.includes(c), `${table}.${c}`);
  }
  assert.deepEqual(missing, [], 'Mark each new column keep, drop, json, first, last or name');
  db.close();
});

test('a person gets the same made-up name in rows and bodies; contact details go', () => {
  const anon = createAnonymizer();
  const member = anon.row('members', {
    id: 1,
    first_name: 'Ada',
    last_name: 'Lane',
    email: 'ada@example.test',
    club_member_no: 'M-1042',
    contact_json: '{"phones":[{"number":"555 010 4477"}]}',
    dedicated_number: '7',
  });
  assert.deepEqual(member, {
    id: 1,
    first_name: 'Member',
    last_name: '001',
    email: '',
    club_member_no: '',
    contact_json: '{}',
    dedicated_number: '7',
  });
  const entry = anon.row('participants', {
    id: 3,
    member_id: 1,
    first_name: 'ada ',
    last_name: 'LANE',
    car_color: 'Brown',
    notes: 'pays later',
    paid: 1,
  });
  assert.deepEqual(entry, {
    id: 3,
    member_id: 1,
    first_name: 'Member',
    last_name: '001',
    car_color: 'Brown',
    notes: '',
    paid: 0,
  });
  // An entry with no member is a Driver; the same name again is the same Driver.
  assert.equal(
    anon.row('participants', { first_name: 'Cy', last_name: 'Park' }).first_name,
    'Driver',
  );
  assert.deepEqual(
    anon.body({ firstName: 'Cy', lastName: 'Park', carNumber: '3', notes: 'x', email: 'c@x.test' }),
    // Emptied, not removed: an edit of only an email still has something to change.
    { firstName: 'Driver', lastName: '001', carNumber: '3', notes: '', email: '' },
  );
  assert.deepEqual(
    anon.body({ items: [{ firstName: 'Ada', lastName: 'Lane', contact: { phones: [] } }] }),
    { items: [{ firstName: 'Member', lastName: '001', contact: { phones: [] } }] },
  );
  // A worker known by whole name: the member if it is one, else a Worker.
  assert.deepEqual(anon.row('worker_checkins', { name: 'Ada Lane' }), { name: 'Member 001' });
  assert.deepEqual(anon.row('worker_checkins', { name: 'Flo Ray' }), { name: 'Worker 001' });
  // A change to one name keeps the person's made-up name.
  assert.deepEqual(anon.row('members', { id: 1, last_name: 'Lane-Hart' }), {
    id: 1,
    last_name: '001',
  });
  // An edit of one name in a request keeps the made-up name of the row it changes; a new
  // row's whole name links it.
  assert.deepEqual(anon.body({ lastName: 'Lane-Hart' }, ['members:1']), { lastName: '001' });
  assert.deepEqual(anon.body({ firstName: 'Eve', lastName: 'Stone' }, ['participants:9']), {
    firstName: 'Driver',
    lastName: '002',
  });
  assert.deepEqual(anon.row('participants', { id: 9, last_name: 'Stone-Ray' }), {
    id: 9,
    last_name: '002',
  });
  // An UPDATE's missing columns stay missing.
  assert.deepEqual(anon.row('participants', { id: 3, car_number: '9' }), {
    id: 3,
    car_number: '9',
  });
});

test('the leak check finds a name planted anywhere, and leaves car colors alone', () => {
  const personal = personalValues({
    members: [
      {
        first_name: 'Ada',
        last_name: 'Brown',
        email: 'ada@example.test',
        club_member_no: 'M-1042',
        contact_json: '{"phones":[{"number":"(555) 010-4477"}]}',
      },
    ],
    participants: [],
    workers: [],
    bodies: [{ firstName: 'Dee', lastName: 'Quill' }],
  });
  const clean = {
    startDb: { participants: [{ first_name: 'Member', last_name: '001', car_color: 'Brown' }] },
  };
  assert.deepEqual(findLeaks(clean, personal), []);
  const leaks = findLeaks(
    {
      inputs: [
        { seq: 4, body: { note: 'Ada Brown called' } },
        { seq: 5, body: { lastName: 'Quill' } },
        { seq: 6, text: 'ring 555-010-4477' },
        { seq: 7, body: { who: 'M-1042' } },
        { seq: 8, body: { reply: 'ADA@example.test' } },
      ],
    },
    personal,
  );
  assert.deepEqual(
    leaks.map((l) => l.path),
    [
      'inputs[0].body.note',
      'inputs[1].body.lastName',
      'inputs[2].text',
      'inputs[3].body.who',
      'inputs[4].body.reply',
    ],
  );
});

test('a changeset is written again with other values and still reads the same', () => {
  const db = openDatabase(':memory:');
  db.raw.exec('CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT, n INTEGER, b BLOB)');
  db.raw.exec("INSERT INTO people VALUES (1, 'Ada', 2, x'0102')");
  const session = db.raw.createSession();
  db.raw.exec("INSERT INTO people VALUES (2, 'Cy', 3, NULL)");
  db.raw.exec("UPDATE people SET name = 'Ada Lane' WHERE id = 1");
  const changes = readChangeset(session.changeset());
  const renamed = changes.map((c) =>
    withValues(c, {
      old: c.old && c.old.map((v, i) => (i === 1 && v !== undefined ? 'X' : v)),
      new: c.new && c.new.map((v, i) => (i === 1 && v !== undefined ? 'Member 001' : v)),
    }),
  );
  const back = readChangeset(writeChangeset(renamed));
  assert.deepEqual(
    back.map((c) => [c.op, c.old, c.new]),
    [
      ['update', [1, 'X', undefined, undefined], [undefined, 'Member 001', undefined, undefined]],
      ['insert', null, [2, 'Member 001', 3, null]],
    ],
  );
  db.close();
});

test('a table with rows and no anonymizing rules is refused', async () => {
  const { uncoveredColumns } = await import('../../../src/services/recordingExport.js');
  assert.deepEqual(
    uncoveredColumns(
      { event_notes: ['id', 'text'], schema_migrations: ['version'], members: ['id', 'shoe'] },
      { event_notes: [{ id: 1 }], schema_migrations: [{ version: 1 }], members: [] },
    ),
    ['event_notes.*', 'members.shoe'],
  );
});

test("an entry with an out-of-date copy of its member's name gets the member's made-up name", () => {
  const anon = createAnonymizer();
  const member = anon.row('members', { id: 7, first_name: 'Ada', last_name: 'Wed' });
  // The member married and was renamed; the entry still has the old name.
  const entry = anon.row('participants', {
    id: 3,
    member_id: 7,
    first_name: 'Ada',
    last_name: 'Single',
  });
  assert.deepEqual([entry.first_name, entry.last_name], [member.first_name, member.last_name]);
  const body = /** @type {any} */ (
    anon.body({ memberId: 7, firstName: 'Ada', lastName: 'Single', carNumber: '9' })
  );
  assert.deepEqual([body.firstName, body.lastName], [member.first_name, member.last_name]);
});

test("an imported person's old id goes, and long member numbers are looked for", () => {
  const anon = createAnonymizer();
  const legacy = '5f1a2b3c4d5e6f7a8b9c0d1e';
  const row = anon.row('members', {
    id: 1,
    first_name: 'Ada',
    last_name: 'Lane',
    legacy_id: legacy,
    club_member_no: '104273',
  });
  assert.equal(row.legacy_id, '');
  assert.equal(row.club_member_no, '');
  const personal = personalValues({
    members: [
      { first_name: 'Ada', last_name: 'Lane', legacy_id: legacy, club_member_no: '104273' },
    ],
    participants: [{ first_name: 'Ada', last_name: 'Lane', club_member_no: '12' }],
    workers: [],
  });
  assert.ok(personal.exact.has(legacy));
  assert.ok(personal.exact.has('104273'));
  // A short number can't be told from a car number.
  assert.equal(personal.exact.has('12'), false);
  assert.equal(findLeaks({ note: { x: '104273' } }, personal).length, 1);
  assert.equal(findLeaks({ carNumber: '12', rawMs: 104273 }, personal).length, 0);
});

test('people who came in an import file are in the leak check, by its mapping or the suggestions', () => {
  const personal = personalValues({
    members: [],
    participants: [],
    workers: [],
    bodies: [
      [{ csv: 'First Name,Last Name,Car Number,Class\nDee,Ray,11,SS\n' }, { mode: 'apply' }],
      [{ csv: 'First,Last,E-mail,Mobile\nEve,Shaw,eve@example.com,555 010 4477\n' }, null],
      [{ csv: 'a,b\nFay,Lowe\n', mapping: ['firstName', 'lastName'] }, null],
    ],
  });
  assert.ok(personal.names.has('dee'));
  assert.ok(personal.contained.has('dee ray'));
  assert.ok(personal.contained.has('eve@example.com'));
  assert.ok(personal.contained.has('5550104477'));
  assert.ok(personal.contained.has('fay lowe'));
  // A name typed into a note later is found.
  assert.equal(findLeaks({ note: 'Dee Ray’s helmet' }, personal).length, 1);
  assert.equal(findLeaks({ carNumber: '11', className: 'SS' }, personal).length, 0);
});
