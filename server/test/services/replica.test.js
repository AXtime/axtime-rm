// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { test } from 'node:test';
import { replaceDatabase } from '../../src/db/backup.js';
import { changeLogOf } from '../../src/db/changeLog.js';
import { listMigrations } from '../../src/db/migrate.js';
import { followAsCopy } from '../../src/db/replicaCopy.js';
import { replicaLogRepo } from '../../src/db/repos/replicaLog.js';
import { ReadOnlyDatabaseError } from '../../src/db/sqlite.js';
import {
  BEHIND_FOR_MS,
  BEHIND_LAG_MS,
  createReplicaFollower,
  createReplicaSource,
  emptyDatabase,
  LOST_CONTACT_MS,
} from '../../src/services/replica.js';
import { StandbyError } from '../../src/services/standby.js';
import { open, seal } from '../../src/standby/crypto.js';
import { aClub, aUser } from '../builders.js';
import { testDb } from '../helpers/db.js';
import { dumpTables } from '../helpers/replica.js';
import { tempDir } from '../helpers/tmp.js';

const KEY = randomBytes(32).toString('base64url');
const KNOWN = listMigrations().at(-1)?.version ?? 0;

/** @param {string} sealed */
const unseal = (sealed) => JSON.parse(open(KEY, Buffer.from(sealed, 'base64')).toString('utf8'));

/** @param {import('node:test').TestContext} t */
function mainComputer(t, { waitMs = 50 } = {}) {
  let now = 1_750_000_000_000;
  const clock = () => now;
  const db = testDb(t, { clock });
  const source = createReplicaSource({ db, dataDir: tempDir(t), clock, waitMs });
  return {
    db,
    source,
    clock,
    /** @param {number} ms */
    tick: (ms) => {
      now += ms;
    },
  };
}

/**
 * A backup computer following `main` in this process: requests go straight to the source.
 * @param {import('node:test').TestContext} t
 * @param {ReturnType<typeof mainComputer>} main
 * @param {{ fail?: () => Error | null, answer?: (a: { sealed: string }) => { sealed: string } }} [options]
 *   `fail` makes a request fail when it returns an error; `answer` changes a `changes` answer.
 */
function backupComputer(t, main, { fail = () => null, answer = (a) => a } = {}) {
  const db = testDb(t);
  /** @type {number[]} */
  const sleeps = [];
  const swaps = { count: 0 };
  /** @type {number[]} */
  const clocks = [];
  const follower = createReplicaFollower({
    db,
    dataDir: tempDir(t),
    knownSchema: KNOWN,
    pair: () => ({ key: KEY, installId: 'main-install' }),
    post: async (route, body) => {
      const err = fail();
      if (err) throw err;
      if (route === '/replica/snapshot') return main.source.snapshot({ key: KEY });
      return answer(
        await main.source.changes(/** @type {{ after: number }} */ (body), { key: KEY }),
      );
    },
    heardMainClock: (time) => clocks.push(time),
    swapIn: async (file) => {
      swaps.count += 1;
      await replaceDatabase(db, file);
    },
    sleep: async (ms) => {
      sleeps.push(ms);
      await new Promise((resolve) => setTimeout(resolve, 1));
    },
  });
  followAsCopy(db);
  t.after(() => follower.stop());
  return { db, follower, sleeps, swaps, clocks };
}

/** @param {() => boolean} ready @param {string} what */
async function until(ready, what) {
  const deadline = Date.now() + 10_000;
  while (!ready()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('replica source: answers entries after the ack, and a snapshot when the copy can’t carry on', async (t) => {
  const main = mainComputer(t);
  aClub(main.db);
  const last = replicaLogRepo(main.db).last()?.seq ?? 0;
  assert.ok(last > 0);

  const first = unseal((await main.source.changes({ after: 0 }, { key: KEY })).sealed);
  assert.equal(first.last, last);
  assert.equal(first.entries.at(-1).seq, last);
  assert.equal(first.schemaVersion, KNOWN);

  // Nothing new: waits, then answers with none.
  const none = unseal((await main.source.changes({ after: last }, { key: KEY })).sealed);
  assert.deepEqual(none.entries, []);

  assert.equal(first.now, main.clock());

  // Ahead of the log (the main computer was restored to something older): start over. That's
  // no acknowledgement, so the main computer doesn't show it in sync while it copies again.
  const ahead = unseal((await main.source.changes({ after: last + 5 }, { key: KEY })).sealed);
  assert.equal(ahead.snapshot, true);
  assert.equal(main.source.health().state, 'catching-up');
  // …nor does the old ack hold the log back while it copies again (or never manages to).
  assert.equal(main.source.keepFromSeq(), Number.POSITIVE_INFINITY);
  main.source.snapshot({ key: KEY });
  assert.equal(main.source.health().state, 'catching-up');
  await main.source.changes({ after: last }, { key: KEY });
  assert.equal(main.source.health().state, 'in-sync');

  // Sealed with the pair's key: another key can't open it.
  const { sealed } = await main.source.changes({ after: 0 }, { key: KEY });
  assert.throws(() => open(randomBytes(32).toString('base64url'), Buffer.from(sealed, 'base64')));
});

test('replica source: a waiting request answers as soon as a change commits, or when it goes away', async (t) => {
  const main = mainComputer(t, { waitMs: 10_000 });
  const last = replicaLogRepo(main.db).last()?.seq ?? 0;
  const started = Date.now();
  const waiting = main.source.changes({ after: last }, { key: KEY });
  setTimeout(() => aClub(main.db), 20);
  const answer = unseal((await waiting).sealed);
  assert.ok(answer.entries.length > 0);
  assert.ok(Date.now() - started < 5000);

  const gone = new AbortController();
  const newest = replicaLogRepo(main.db).last()?.seq ?? 0;
  const cut = main.source.changes({ after: newest }, { key: KEY, signal: gone.signal });
  gone.abort();
  assert.deepEqual(unseal((await cut).sealed).entries, []);
});

test('replica source: health from the backup’s acks (not connected, in sync, catching up, behind, lost contact)', async (t) => {
  const main = mainComputer(t, { waitMs: 1 });
  assert.equal(main.source.health().state, 'not-connected');
  assert.equal(main.source.keepFromSeq(), Number.POSITIVE_INFINITY);
  // A whole copy is no acknowledgement: the log isn't held back for it.
  main.source.snapshot({ key: KEY });
  assert.equal(main.source.keepFromSeq(), Number.POSITIVE_INFINITY);

  const last = replicaLogRepo(main.db).last()?.seq ?? 0;
  await main.source.changes({ after: last }, { key: KEY });
  assert.equal(main.source.health().state, 'in-sync');
  assert.equal(main.source.keepFromSeq(), last + 1);

  // A change the backup hasn't asked for yet: catching up while it is fresh…
  aClub(main.db);
  assert.equal(main.source.health().state, 'catching-up');
  assert.ok(main.source.health().behindBy > 0);
  // …still catching up once it is old, until that has lasted BEHIND_FOR_MS…
  main.tick(BEHIND_LAG_MS + 1);
  assert.equal(main.source.health().state, 'catching-up');
  main.tick(BEHIND_FOR_MS);
  // (the backup asked a moment ago, with the old ack)
  await main.source.changes({ after: last }, { key: KEY });
  assert.equal(main.source.health().state, 'behind');
  // …and in sync again once it acks everything.
  const newest = replicaLogRepo(main.db).last()?.seq ?? 0;
  await main.source.changes({ after: newest }, { key: KEY });
  assert.equal(main.source.health().state, 'in-sync');

  main.tick(LOST_CONTACT_MS + 1);
  assert.equal(main.source.health().state, 'lost-contact');

  main.source.reset();
  assert.equal(main.source.health().state, 'not-connected');
});

test('replica follower: copies the main computer, then follows its changes', async (t) => {
  const main = mainComputer(t);
  aClub(main.db, { name: 'Before pairing' });
  aUser(main.db, { clubId: null, username: 'owner', role: 'owner' });
  const backup = backupComputer(t, main);
  assert.equal(backup.follower.health().state, 'waiting');
  backup.follower.start();

  const lastSeq = () => replicaLogRepo(main.db).last()?.seq ?? 0;
  await until(() => backup.follower.health().state === 'in-sync', 'the first copy');
  assert.deepEqual(dumpTables(backup.db), dumpTables(main.db));

  aClub(main.db, { name: 'After pairing' });
  await until(() => backup.follower.health().seq === lastSeq(), 'the new club');
  assert.deepEqual(dumpTables(backup.db), dumpTables(main.db));

  // The copy refuses every other write.
  assert.equal(backup.db.readOnly, 'standby');
  assert.throws(() => aClub(backup.db), ReadOnlyDatabaseError);
});

test('replica follower: carries on after the Wi-Fi drops, and starts over when told to', async (t) => {
  const main = mainComputer(t);
  aClub(main.db);
  let down = false;
  const backup = backupComputer(t, main, {
    fail: () => (down ? new StandbyError('not_found', 'Couldn’t reach the main computer') : null),
  });
  backup.follower.start();
  await until(() => backup.follower.health().state === 'in-sync', 'the first copy');

  down = true;
  aClub(main.db, { name: 'While the Wi-Fi was down' });
  await until(() => backup.sleeps.length >= 2, 'a few failed tries');
  // Not reaching the main computer isn't a problem someone has to fix.
  assert.notEqual(backup.follower.health().state, 'problem');
  down = false;
  const lastSeq = replicaLogRepo(main.db).last()?.seq ?? 0;
  await until(() => backup.follower.health().seq === lastSeq, 'catching up');
  assert.deepEqual(dumpTables(backup.db), dumpTables(main.db));

  // The main computer's log no longer has what the backup needs (it was off for a week): a new
  // snapshot.
  down = true;
  const tries = backup.sleeps.length;
  await until(() => backup.sleeps.length > tries, 'the backup to lose contact');
  aClub(main.db, { name: 'Pruned away' });
  aClub(main.db, { name: 'Kept' });
  main.tick(60_000);
  changeLogOf(main.db)?.prune({ limits: { minAgeMs: 0, maxAgeMs: 0 } });
  assert.ok(replicaLogRepo(main.db).firstSeq() > backup.follower.health().seq + 1);
  down = false;
  const after = replicaLogRepo(main.db).last()?.seq ?? 0;
  await until(
    () => backup.swaps.count === 2 && backup.follower.health().state === 'in-sync',
    'the new snapshot',
  );
  assert.equal(backup.follower.health().seq, after);
  assert.deepEqual(dumpTables(backup.db), dumpTables(main.db));
});

test('replica follower: a main computer on a newer version is a problem to fix, not a copy', async (t) => {
  const main = mainComputer(t);
  main.db
    .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
    .run(KNOWN + 1, 'from-the-future', 0);
  const backup = backupComputer(t, main);
  backup.follower.start();
  await until(() => backup.follower.health().state === 'problem', 'the problem');
  assert.match(String(backup.follower.health().problem), /newer version/);
  assert.equal(backup.db.prepare('SELECT COUNT(*) AS n FROM clubs').get()?.n, 0);
});

test('emptyDatabase: an unpaired backup computer becomes an empty install', async (t) => {
  const db = testDb(t);
  aClub(db);
  aUser(db, { clubId: null, username: 'owner', role: 'owner' });
  await emptyDatabase({ db, dataDir: path.join(tempDir(t), 'data') });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get()?.n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM clubs').get()?.n, 0);
  assert.equal(
    Number(db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()?.v),
    KNOWN,
  );
});

test('replica follower: an answer from another database version is a problem, not applied', async (t) => {
  const main = mainComputer(t);
  let older = false;
  const backup = backupComputer(t, main, {
    answer: (a) => {
      if (!older) return a;
      const data = unseal(a.sealed);
      return {
        sealed: seal(
          KEY,
          Buffer.from(JSON.stringify({ ...data, schemaVersion: KNOWN - 1 })),
        ).toString('base64'),
      };
    },
  });
  backup.follower.start();
  await until(() => backup.clocks.length > 0, 'the first answer to changes');
  assert.equal(backup.clocks[0], main.clock());
  older = true;
  const seq = backup.follower.health().seq;
  aClub(main.db);
  await until(() => backup.follower.health().state === 'problem', 'the problem');
  assert.match(String(backup.follower.health().problem), /newer version of AXti\.me than the main/);
  assert.equal(backup.follower.health().seq, seq);
  assert.ok(backup.sleeps.includes(30_000));
});

test('replica follower: told it isn’t paired, or refused with the main computer’s time', async (t) => {
  const main = mainComputer(t);
  /** @type {Error | null} */
  let refusal = null;
  const backup = backupComputer(t, main, { fail: () => refusal });
  backup.follower.start();
  await until(() => backup.follower.health().state === 'in-sync', 'the first copy');

  // A refused signature (a clock that jumped): the main computer's time is used, and it isn't a
  // problem until it keeps happening.
  const notSigned = new StandbyError('conflict', 'not signed', 'not_signed');
  notSigned.peerTime = 1_800_000_000_000;
  refusal = notSigned;
  await until(() => backup.clocks.includes(1_800_000_000_000), 'the main computer’s time');
  await until(() => backup.follower.health().unpaired, 'giving up after a few');
  assert.match(String(backup.follower.health().problem), /Pair the two computers again/);

  refusal = null;
  await until(() => !backup.follower.health().unpaired, 'carrying on');
  refusal = new StandbyError('conflict', 'not paired', 'not_paired');
  await until(() => backup.follower.health().unpaired, 'the unpaired state');
  assert.equal(backup.follower.health().state, 'problem');
});
