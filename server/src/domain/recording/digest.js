// SPDX-License-Identifier: AGPL-3.0-only

// The results digest of an event-day recording (phase-17 P17.2, "The digest"): a canonical JSON
// of what decides results, keyed by car number and class and never by row id or name. A replay
// makes ids of its own, and an anonymized recording has other names, but both must reach the
// same digest. `end.json` is the digest when a recording stops; each input's checkpoint is a
// short hash of the digest after it.

import { createHash } from 'node:crypto';

/** @typedef {import('../scoring/stats.js').EventStats} EventStats */

/**
 * @typedef {{
 *   id: number, carNumber: string, className: string, paxClass: string, paxIndexE4: number,
 *   runGroup: string | null, checkedIn: boolean, teched: boolean, bestMs: number,
 *   bestPaxMs: number, rankOverall: number, rankPax: number, rankClass: number,
 *   classPointsE3: number, paxPointsE3: number, combinedMs?: number | null,
 *   combinedPaxMs?: number | null, rankCombinedOverall?: number | null,
 *   rankCombinedPax?: number | null, rankCombinedClass?: number | null,
 *   combinedDays?: number | null, combinedFlags?: number | null,
 * }} DigestEntryInput
 * @typedef {{
 *   participantId: number, runNumber: number, driverRunNumber: number, session: number,
 *   status: 'Q' | 'F', rawMs: number, cones: number, penalty: string, totalMs: number,
 *   paxMs: number,
 * }} DigestRunInput
 * @typedef {{
 *   entries: readonly DigestEntryInput[],
 *   runs: readonly DigestRunInput[],
 *   stats: EventStats | null,
 *   onCourse: number,
 * }} DigestInput
 * `onCourse` is how many cars have started and not finished: the first that many in the queue.
 * @typedef {{ n: number, session: number, penalty: string, raw: number, cones: number, total: number, pax: number }} DigestRun
 * @typedef {Record<string, unknown> & { runs: DigestRun[] }} DigestEntry
 * @typedef {{
 *   format: number,
 *   entries: Record<string, DigestEntry>,
 *   queue: string[],
 *   onCourse: number,
 *   stats: Record<string, { car: string | null, ms?: number, count?: number }> | null,
 * }} Digest
 */

/** Bumped when the digest's shape changes, so a replay can say why every checkpoint differs. */
export const DIGEST_FORMAT = 1;

const COMBINED_KEYS = /** @type {const} */ ([
  'combinedMs',
  'combinedPaxMs',
  'rankCombinedOverall',
  'rankCombinedPax',
  'rankCombinedClass',
  // Not derived from the times above: how many days counted, and the class-change flag.
  'combinedDays',
  'combinedFlags',
]);

/**
 * Car number and class, the key results go by. Two entries with the same number in the same
 * class (allowed when numbers needn't be unique per class) get `#2`, `#3`… in the order they
 * were added, which a replay repeats.
 * @param {readonly DigestEntryInput[]} entries
 * @returns {Map<number, string>} Entry id → key.
 */
export function entryKeys(entries) {
  /** @type {Map<number, string>} */
  const keys = new Map();
  /** @type {Map<string, number>} */
  const seen = new Map();
  for (const e of [...entries].sort((a, b) => a.id - b.id)) {
    const base = `${e.carNumber} ${e.className}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    keys.set(e.id, n === 1 ? base : `${base} #${n}`);
  }
  return keys;
}

/**
 * The event's digest. Doesn't change its inputs.
 * @param {DigestInput} input
 * @returns {Digest}
 */
export function eventDigest({ entries, runs, stats, onCourse }) {
  const keys = entryKeys(entries);
  /** @param {number | string | null} id */
  const keyOf = (id) => (id == null ? null : (keys.get(Number(id)) ?? '?'));

  const ordered = [...runs].sort((a, b) => a.runNumber - b.runNumber);
  /** @type {Map<number, DigestRun[]>} */
  const runsOf = new Map();
  for (const r of ordered) {
    if (r.status !== 'F') continue;
    const list = runsOf.get(r.participantId) ?? [];
    list.push({
      n: r.driverRunNumber,
      session: r.session,
      penalty: r.penalty,
      raw: r.rawMs,
      cones: r.cones,
      total: r.totalMs,
      pax: r.paxMs,
    });
    runsOf.set(r.participantId, list);
  }

  /** @type {Record<string, DigestEntry>} */
  const byKey = {};
  for (const e of entries) {
    /** @type {DigestEntry} */
    const entry = {
      class: e.className,
      paxClass: e.paxClass,
      index: e.paxIndexE4,
      runGroup: e.runGroup,
      checkedIn: e.checkedIn,
      teched: e.teched,
      best: e.bestMs,
      bestPax: e.bestPaxMs,
      rankOverall: e.rankOverall,
      rankPax: e.rankPax,
      rankClass: e.rankClass,
      classPoints: e.classPointsE3,
      paxPoints: e.paxPointsE3,
      runs: runsOf.get(e.id) ?? [],
    };
    // Only days of a multi-day event have combined results; leave them out elsewhere.
    for (const k of COMBINED_KEYS) {
      const v = e[k];
      if (v != null && v !== 0) entry[k] = v;
    }
    byKey[/** @type {string} */ (keys.get(e.id))] = entry;
  }

  const queue = ordered
    .filter((r) => r.status === 'Q')
    .map((r) => /** @type {string} */ (keyOf(r.participantId)));

  return {
    format: DIGEST_FORMAT,
    entries: byKey,
    queue,
    onCourse: Math.min(onCourse, queue.length),
    stats: stats
      ? Object.fromEntries(
          Object.entries(stats).map(([name, s]) => {
            const { participantId, ...rest } = s;
            return [name, { car: keyOf(participantId), ...rest }];
          }),
        )
      : null,
  };
}

/**
 * JSON with object keys sorted at every level, so equal digests give equal text.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  return JSON.stringify(sortKeys(value));
}

/** @param {unknown} value @returns {unknown} */
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sortKeys(/** @type {Record<string, unknown>} */ (value)[k])]),
    );
  }
  return value;
}

/**
 * An input's checkpoint: the first 8 bytes of a SHA-256 over the canonical digest, in hex.
 * @param {Digest} digest
 * @returns {string}
 */
export function checkpoint(digest) {
  return createHash('sha256').update(canonicalJson(digest)).digest('hex').slice(0, 16);
}

/**
 * What differs between two digests, entry by entry, for a replay's report. Empty when equal.
 * @param {Digest} expected
 * @param {Digest} actual
 * @returns {{ path: string, expected: unknown, actual: unknown }[]}
 */
export function diffDigests(expected, actual) {
  /** @type {{ path: string, expected: unknown, actual: unknown }[]} */
  const out = [];
  const cars = [...new Set([...Object.keys(expected.entries), ...Object.keys(actual.entries)])];
  for (const car of cars.sort()) {
    const a = expected.entries[car];
    const b = actual.entries[car];
    if (!a || !b) {
      out.push({ path: `entries.${car}`, expected: a ?? null, actual: b ?? null });
      continue;
    }
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      if (canonicalJson(a[k]) !== canonicalJson(b[k])) {
        out.push({ path: `entries.${car}.${k}`, expected: a[k] ?? null, actual: b[k] ?? null });
      }
    }
  }
  for (const k of /** @type {const} */ (['format', 'queue', 'onCourse', 'stats'])) {
    if (canonicalJson(expected[k]) !== canonicalJson(actual[k])) {
      out.push({ path: k, expected: expected[k], actual: actual[k] });
    }
  }
  return out;
}
