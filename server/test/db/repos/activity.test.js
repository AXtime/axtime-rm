// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openActivityDatabase } from '../../../src/db/activity.js';
import { activityRepo } from '../../../src/db/repos/activity.js';

/** @param {Partial<import('../../../src/db/repos/activity.js').ActivityEntry>} over */
function entry(over = {}) {
  return {
    at: 1000,
    actor: 'chris',
    role: 'club_admin',
    clubId: 1,
    eventId: 10,
    session: 'abcd1234',
    ip: '192.168.1.20',
    app: 'web',
    appVersion: '3.0.0',
    action: 'POST /events/:eventId/timing/finish',
    status: 200,
    errorCode: null,
    ms: 12,
    count: 1,
    ...over,
  };
}

function open() {
  const db = openActivityDatabase(':memory:');
  return { db, repo: activityRepo(db) };
}

test('saves a batch and lists it newest first', () => {
  const { db, repo } = open();
  repo.insertMany([entry({ at: 1 }), entry({ at: 2, actor: 'worker:time_keeper' })]);
  const rows = repo.list();
  assert.deepEqual(
    rows.map((r) => [r.at, r.actor]),
    [
      [2, 'worker:time_keeper'],
      [1, 'chris'],
    ],
  );
  assert.equal(rows[0].ip, '192.168.1.20');
  assert.equal(rows[0].appVersion, '3.0.0');
  db.close();
});

test('filters by club, event, who, app, problems and time', () => {
  const { db, repo } = open();
  repo.insertMany([
    entry({ at: 10, clubId: 1, eventId: 10, actor: 'chris' }),
    entry({ at: 20, clubId: 2, eventId: 20, actor: 'pat', app: 'ios', appVersion: '1.0.3' }),
    entry({
      at: 30,
      clubId: 1,
      eventId: 11,
      actor: 'worker:cone_counter',
      role: 'cone_counter',
      status: 409,
      errorCode: 'conflict',
    }),
    entry({ at: 40, clubId: null, eventId: null, actor: 'visitor', role: null, status: 401 }),
  ]);
  const ats = (/** @type {any} */ f) => repo.list(f).map((r) => r.at);
  assert.deepEqual(ats({ clubIds: [1] }), [30, 10]);
  assert.deepEqual(ats({ clubIds: [] }), []);
  assert.deepEqual(ats({ eventId: 20 }), [20]);
  assert.deepEqual(ats({ who: 'cone' }), [30], 'matches the role too');
  assert.deepEqual(ats({ who: 'ch' }), [10]);
  assert.deepEqual(ats({ who: '%' }), [], 'wildcards match only themselves');
  assert.deepEqual(ats({ app: 'ios' }), [20]);
  assert.deepEqual(ats({ errorsOnly: true }), [40, 30]);
  assert.deepEqual(ats({ from: 20, to: 40 }), [30, 20]);
  const first = repo.list({ limit: 2 });
  assert.deepEqual(ats({ before: { at: first[1].at, id: first[1].id } }), [20, 10]);
  // Newest by time, even when an older line is saved later (a minute's counted reads).
  repo.insertMany([entry({ at: 5 })]);
  assert.deepEqual(ats({}).slice(-2), [10, 5]);
  db.close();
});

test('pruning removes old lines, then the oldest until the log fits', () => {
  const { db, repo } = open();
  repo.insertMany([entry({ at: 1 }), entry({ at: 2 }), entry({ at: 100 })]);
  assert.equal(repo.prune({ olderThan: 50, maxBytes: Number.MAX_SAFE_INTEGER }), 2);
  assert.deepEqual(
    repo.list().map((r) => r.at),
    [100],
  );

  const many = Array.from({ length: 5000 }, (_, i) => entry({ at: 1000 + i }));
  repo.insertMany(many);
  const before = repo.usedBytes();
  const removed = repo.prune({ olderThan: 0, maxBytes: Math.floor(before / 2) });
  assert.ok(removed > 0);
  assert.ok(repo.usedBytes() <= before / 2, 'fits the limit');
  const left = repo.list({ limit: 10_000 });
  assert.ok(left.length > 0, 'the newest stay');
  assert.equal(left[0].at, 1000 + 4999);
  db.close();
});

test('pruning by size removes the oldest by time, not by when they were saved', () => {
  const { db, repo } = open();
  // A counted minute is saved after newer lines: its id is higher, its time older.
  repo.insertMany(Array.from({ length: 2000 }, (_, i) => entry({ at: 10_000 + i })));
  repo.insertMany(Array.from({ length: 2000 }, (_, i) => entry({ at: 1 + i })));
  const before = repo.usedBytes();
  repo.prune({ olderThan: 0, maxBytes: Math.floor(before / 2) });
  const left = repo.list({ limit: 10_000 });
  assert.equal(left[0].at, 10_000 + 1999, 'the newest stay');
  const newer = left.filter((r) => r.at >= 10_000).length;
  const older = left.length - newer;
  assert.ok(older === 0 || newer === 2000, 'no newer line goes while an older one stays');
});
