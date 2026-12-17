// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canonicalJson,
  checkpoint,
  DIGEST_FORMAT,
  diffDigests,
  entryKeys,
  eventDigest,
} from '../../../src/domain/recording/digest.js';

/**
 * @param {number} id
 * @param {string} carNumber
 * @param {Partial<import('../../../src/domain/recording/digest.js').DigestEntryInput>} [over]
 * @returns {import('../../../src/domain/recording/digest.js').DigestEntryInput}
 */
const entry = (id, carNumber, over = {}) => ({
  id,
  carNumber,
  className: 'SS',
  paxClass: '',
  paxIndexE4: 8570,
  runGroup: 'Red',
  checkedIn: true,
  teched: true,
  bestMs: 45000,
  bestPaxMs: 38565,
  rankOverall: 1,
  rankPax: 1,
  rankClass: 1,
  classPointsE3: 10000,
  paxPointsE3: 10000,
  ...over,
});

/**
 * @param {number} participantId
 * @param {number} runNumber
 * @param {Partial<import('../../../src/domain/recording/digest.js').DigestRunInput>} [over]
 * @returns {import('../../../src/domain/recording/digest.js').DigestRunInput}
 */
const run = (participantId, runNumber, over = {}) => ({
  participantId,
  runNumber,
  driverRunNumber: 1,
  session: 1,
  status: 'F',
  rawMs: 45000,
  cones: 0,
  penalty: '',
  totalMs: 45000,
  paxMs: 38565,
  ...over,
});

/** @type {import('../../../src/domain/scoring/stats.js').EventStats} */
const stats = {
  ttod: { participantId: 1, ms: 45000 },
  pax: { participantId: 1, ms: 38565 },
  mens: { participantId: 1, ms: 45000 },
  womens: { participantId: null, ms: 0 },
  fun: { participantId: null, ms: 0 },
  coneKiller: { participantId: 2, count: 3 },
  mostDnfs: { participantId: null, count: 0 },
  mostReruns: { participantId: null, count: 0 },
};

const day = () => ({
  entries: [entry(1, '7'), entry(2, '12', { className: 'STR', rankOverall: 2, rankClass: 1 })],
  runs: [
    run(1, 1),
    run(2, 2, { cones: 3, totalMs: 52000 }),
    run(1, 3, { driverRunNumber: 2, penalty: 'dnf' }),
    run(2, 4, { status: 'Q', driverRunNumber: 0 }),
    run(1, 5, { status: 'Q', driverRunNumber: 0 }),
  ],
  stats,
  onCourse: 1,
});

test('the digest is keyed by car number and class, with runs, queue and stats', () => {
  const d = eventDigest(day());
  assert.equal(d.format, DIGEST_FORMAT);
  assert.deepEqual(Object.keys(d.entries).sort(), ['12 STR', '7 SS']);
  assert.deepEqual(
    d.entries['7 SS'].runs.map((r) => [r.n, r.penalty]),
    [
      [1, ''],
      [2, 'dnf'],
    ],
  );
  assert.deepEqual(d.queue, ['12 STR', '7 SS']);
  assert.equal(d.onCourse, 1);
  assert.deepEqual(d.stats?.ttod, { car: '7 SS', ms: 45000 });
  assert.deepEqual(d.stats?.coneKiller, { car: '12 STR', count: 3 });
  assert.deepEqual(d.stats?.womens, { car: null, ms: 0 });
});

test('the digest does not depend on row order, row ids or names', () => {
  const base = day();
  const shuffled = {
    ...base,
    entries: [...base.entries].reverse(),
    runs: [...base.runs].reverse(),
  };
  assert.equal(checkpoint(eventDigest(shuffled)), checkpoint(eventDigest(base)));

  // A replay gives every row a new id; keep the relative order (rows are made in the same order).
  const shift = 1000;
  const renumbered = {
    ...base,
    entries: base.entries.map((e) => ({ ...e, id: e.id + shift })),
    runs: base.runs.map((r) => ({ ...r, participantId: r.participantId + shift })),
    stats: Object.fromEntries(
      Object.entries(stats).map(([k, s]) => [
        k,
        { ...s, participantId: s.participantId == null ? null : Number(s.participantId) + shift },
      ]),
    ),
  };
  assert.equal(
    checkpoint(eventDigest(/** @type {any} */ (renumbered))),
    checkpoint(eventDigest(base)),
  );

  // Extra fields such as names never reach the digest.
  const named = {
    ...base,
    entries: base.entries.map((e) => ({ ...e, firstName: 'Zelda', lastName: 'Quist' })),
  };
  const text = canonicalJson(eventDigest(named));
  assert.equal(text.includes('Zelda'), false);
  assert.equal(text.includes('Quist'), false);
  assert.equal(checkpoint(eventDigest(named)), checkpoint(eventDigest(base)));
});

test('any result change moves the checkpoint', () => {
  const base = checkpoint(eventDigest(day()));
  /** @type {[string, (d: ReturnType<typeof day>) => void][]} */
  const changes = [
    ['cones', (d) => (d.runs[0].cones = 1)],
    ['penalty', (d) => (d.runs[0].penalty = 'rerun')],
    ['rank', (d) => (d.entries[1].rankOverall = 3)],
    ['points', (d) => (d.entries[0].classPointsE3 = 9000)],
    ['checked in', (d) => (d.entries[0].checkedIn = false)],
    ['run group', (d) => (d.entries[0].runGroup = 'Blue')],
    ['queue order', (d) => (d.runs[3].runNumber = 6)],
    ['on course', (d) => (d.onCourse = 2)],
    ['stats', (d) => (d.stats = { ...stats, ttod: { participantId: 2, ms: 45000 } })],
  ];
  for (const [name, change] of changes) {
    const d = day();
    change(d);
    assert.notEqual(checkpoint(eventDigest(d)), base, name);
  }
});

test('checkpoints are 16 hex digits and inputs are not changed', () => {
  const input = day();
  const before = structuredClone(input);
  const c = checkpoint(eventDigest(input));
  assert.match(c, /^[0-9a-f]{16}$/);
  assert.deepEqual(input, before);
});

test('two entries with the same number and class get #2 in the order they were added', () => {
  const keys = entryKeys([entry(5, '9'), entry(3, '9'), entry(4, '9', { className: 'STR' })]);
  assert.deepEqual([keys.get(3), keys.get(5), keys.get(4)], ['9 SS', '9 SS #2', '9 STR']);
});

test('combined results appear only when a day has them', () => {
  const plain = eventDigest(day());
  assert.equal('combinedMs' in plain.entries['7 SS'], false);
  const d = day();
  d.entries[0] = { ...d.entries[0], combinedMs: 91000, rankCombinedOverall: 1 };
  const combined = eventDigest(d);
  assert.equal(combined.entries['7 SS'].combinedMs, 91000);
  assert.equal(combined.entries['7 SS'].rankCombinedOverall, 1);
});

test('a change in combined days or the class-change flag changes the checkpoint', () => {
  const d = day();
  d.entries[0] = { ...d.entries[0], combinedMs: 91000, combinedDays: 2, combinedFlags: 0 };
  const base = checkpoint(eventDigest(d));
  for (const change of [{ combinedDays: 1 }, { combinedFlags: 1 }]) {
    const e = day();
    e.entries[0] = { ...d.entries[0], ...change };
    assert.notEqual(checkpoint(eventDigest(e)), base, JSON.stringify(change));
  }
});

test('on course is never more than the queue', () => {
  assert.equal(eventDigest({ ...day(), onCourse: 9 }).onCourse, 2);
});

test('diffDigests names each difference by car and field', () => {
  const a = eventDigest(day());
  assert.deepEqual(diffDigests(a, eventDigest(day())), []);
  const d = day();
  d.runs[1].cones = 2;
  d.entries.push(entry(3, '33'));
  const diff = diffDigests(a, eventDigest(d));
  assert.deepEqual(
    diff.map((x) => x.path),
    ['entries.12 STR.runs', 'entries.33 SS'],
  );
});

test('canonical JSON sorts keys at every level and reads back as the same value', () => {
  const value = { b: [{ z: 1, a: null }, 'x'], a: { d: true, c: -2.5 } };
  assert.equal(canonicalJson(value), '{"a":{"c":-2.5,"d":true},"b":[{"a":null,"z":1},"x"]}');
  const d = eventDigest(day());
  assert.equal(canonicalJson(JSON.parse(canonicalJson(d))), canonicalJson(d));
});

test('a digest is already in canonical order, so its checkpoint hashes the canonical text', () => {
  const d = day();
  d.entries[0] = { ...d.entries[0], combinedMs: 91000 };
  const digest = eventDigest(d);
  assert.equal(JSON.stringify(digest), canonicalJson(digest));
  assert.equal(checkpoint(JSON.parse(canonicalJson(digest))), checkpoint(digest));
});
