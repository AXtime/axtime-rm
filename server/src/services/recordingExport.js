// SPDX-License-Identifier: AGPL-3.0-only

// The anonymized copy of an event-day recording (phase-17 P17.5, "Privacy"): the one that may
// leave the club, be sent to AXti.me or become a test fixture. Every person is renamed the same
// way in `start.db`, in request bodies and in outside changes; contact details and the like go;
// then the leak check searches the whole result for any name, email, phone or member number of
// the original, and refuses to hand it out if one is left.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { anonymizeSnapshot, snapshotRows } from '../db/repos/recordings.js';
import {
  ANONYMIZE_COLUMNS,
  createAnonymizer,
  FILE_BODY_KEYS,
  findLeaks,
  MARK_PLACEHOLDER,
  NO_PEOPLE_TABLES,
  notAnonymized,
  personalValues,
} from '../domain/recording/anonymize.js';
import { readChangeset, withValues, writeChangeset } from '../domain/recording/changeset.js';

/** The anonymized recording still holds personal data: nothing is handed out. */
export class LeakError extends Error {
  /** @param {{ path: string, value: string }[]} hits */
  constructor(hits) {
    const where = [...new Set(hits.map((h) => h.path.replace(/\[\d+\]/g, '[]')))].slice(0, 5);
    super(
      `The anonymized recording still holds personal data (${hits.length} value${hits.length === 1 ? '' : 's'}, in ${where.join(', ')}), so it was not made.`,
    );
    this.name = 'LeakError';
    /** Where, without the values (they are personal). */
    this.paths = where;
  }
}

/**
 * Columns with rows in the database that no anonymizing rule covers (the test keeps this
 * empty): a table added later is refused until someone writes its rules.
 * @param {Record<string, string[]>} columns
 * @param {Record<string, unknown[]>} rows
 */
export function uncoveredColumns(columns, rows) {
  /** @type {string[]} */
  const out = [];
  for (const [table, names] of Object.entries(columns)) {
    const rules = ANONYMIZE_COLUMNS[table];
    if (!rules) {
      if (!NO_PEOPLE_TABLES.has(table) && (rows[table]?.length ?? 0) > 0) out.push(`${table}.*`);
      continue;
    }
    for (const n of names) if (!(n in rules)) out.push(`${table}.${n}`);
  }
  return out;
}

/** Created ids that name a row with people in it, by the created answer's key. */
const PEOPLE_ROWS = /** @type {Record<string, string>} */ ({
  participant: 'participants',
  member: 'members',
});

/**
 * The rows with names that a request changes or made, so a later edit of one name keeps the
 * person's made-up name: `PATCH /participants/:id`, or the ids a create answered with.
 * @param {Record<string, any>} input
 * @returns {string[]}
 */
function rowKeysOf(input) {
  /** @type {string[]} */
  const keys = [];
  const m = /^\/(participants|members)\/:id$/.exec(String(input.route));
  if (m && input.params?.id !== undefined) keys.push(`${m[1]}:${input.params.id}`);
  for (const [key, table] of Object.entries(PEOPLE_ROWS)) {
    if (input.created?.[key] !== undefined) keys.push(`${table}:${input.created[key]}`);
  }
  return keys;
}

/**
 * Makes the anonymized copy of a recording.
 * @param {Uint8Array} bytes A `.axtrec` file.
 * @returns {Uint8Array} The anonymized `.axtrec`.
 * @throws {LeakError} When the leak check finds personal data left.
 */
export function anonymizeRecording(bytes) {
  const zip = unzipSync(bytes);
  const manifest = JSON.parse(new TextDecoder().decode(zip['manifest.json']));
  if (manifest.anonymized === true) return bytes;
  if (!zip['start.db']) throw new Error('Not an event-day recording (no start.db).');

  const dir = mkdtempSync(path.join(tmpdir(), 'axtime-anonymize-'));
  try {
    const anon = createAnonymizer();
    const file = path.join(dir, 'start.db');
    writeFileSync(file, zip['start.db']);
    const { before, after, columns } = anonymizeSnapshot(file, (table, row) =>
      anon.row(table, row),
    );
    const uncovered = uncoveredColumns(columns, before);
    if (uncovered.length > 0) {
      throw new Error(`No anonymizing rule for ${uncovered.join(', ')}.`);
    }
    const startDb = new Uint8Array(readFileSync(file));

    /**
     * @param {string} table
     * @param {import('../domain/recording/changeset.js').Value[] | null} values
     * @param {import('../domain/recording/changeset.js').Value[] | null} [old] An UPDATE's old
     *   values, whose key says whose row the new values are.
     */
    const rowValues = (table, values, old) => {
      if (!values) return values;
      const names = columns[table] ?? [];
      /** @type {Record<string, unknown>} */
      const row = {};
      values.forEach((v, i) => {
        if (v !== undefined && names[i]) row[names[i]] = v;
      });
      const idAt = names.indexOf('id');
      if (row.id === undefined && old && idAt >= 0 && old[idAt] !== undefined) row.id = old[idAt];
      if (['members', 'participants', 'worker_checkins'].includes(table)) changedPeople.push(row);
      const next = anon.row(table, row);
      return values.map((v, i) =>
        v === undefined || !names[i]
          ? v
          : /** @type {import('../domain/recording/changeset.js').Value} */ (next[names[i]]),
      );
    };

    /** Rows of people as they were in outside changes, for the leak check. */
    /** @type {Record<string, unknown>[]} */
    const changedPeople = [];
    const lines = new TextDecoder()
      .decode(zip['inputs.jsonl'] ?? new Uint8Array())
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l) => JSON.parse(l));
    /** What the leak check reads of the inputs: bodies, and changes as rows. */
    /** @type {unknown[]} */
    const searched = [];
    const inputs = lines.map((input) => {
      if (input.kind === 'request') {
        const out = { ...input };
        const file =
          out.body &&
          typeof out.body === 'object' &&
          Object.keys(out.body).some((k) => FILE_BODY_KEYS.has(k));
        if (out.body !== undefined && !file) out.body = anon.body(out.body, rowKeysOf(out));
        // A raw upload or a CSV's text can't be anonymized field by field: it goes, and the
        // replay says it can't replay that input.
        if (out.bodyBase64 !== undefined || file) {
          delete out.bodyBase64;
          delete out.body;
          out.bodyRemoved = 'anonymized';
        }
        searched.push({ seq: out.seq, body: out.body, query: out.query });
        return out;
      }
      if (input.kind === 'change') {
        const changes = readChangeset(new Uint8Array(Buffer.from(input.changeset, 'base64'))).map(
          (c) => {
            // Fail closed: a table with no rule might hold a person, even one empty at the start.
            if (!ANONYMIZE_COLUMNS[c.table]) {
              throw new Error(
                `No anonymizing rule for ${c.table} (changed at input ${input.seq}).`,
              );
            }
            return withValues(c, {
              old: rowValues(c.table, c.old),
              new: rowValues(c.table, c.new, c.old),
            });
          },
        );
        /** @param {string} table @param {unknown[] | null} values */
        const asRow = (table, values) =>
          values && Object.fromEntries(values.map((v, i) => [columns[table]?.[i] ?? String(i), v]));
        searched.push({
          seq: input.seq,
          changes: changes.map((c) => ({
            table: c.table,
            old: asRow(c.table, c.old),
            new: asRow(c.table, c.new),
          })),
        });
        return { ...input, changeset: Buffer.from(writeChangeset(changes)).toString('base64') };
      }
      // A note typed on the day may name anyone: only that there was one is kept.
      if (input.kind === 'mark') return { ...input, text: MARK_PLACEHOLDER };
      return input;
    });

    const personal = personalValues({
      members: [...(before.members ?? []), ...changedPeople],
      participants: before.participants ?? [],
      workers: [...(before.worker_checkins ?? []), ...changedPeople],
      bodies: lines.filter((i) => i.kind === 'request').map((i) => [i.body, i.query]),
    });
    const end = zip['end.json'] ? JSON.parse(new TextDecoder().decode(zip['end.json'])) : null;
    const leaks = findLeaks(
      { startDb: after, inputs: searched, end, manifest, startDbBytes: latinText(startDb) },
      personal,
    );
    if (leaks.length > 0) throw new LeakError(leaks);

    /** @type {Record<string, Uint8Array>} */
    const out = {
      'manifest.json': strToU8(JSON.stringify({ ...manifest, anonymized: true }, null, 2)),
      'start.db': startDb,
      'inputs.jsonl': strToU8(inputs.map((i) => `${JSON.stringify(i)}\n`).join('')),
    };
    if (zip['end.json']) out['end.json'] = zip['end.json'];
    return zipSync(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The database file as text, for one more search of what free pages or indexes might hold.
 * Only printable runs of 5+ characters, so the search isn't swamped by binary noise.
 * @param {Uint8Array} bytes
 */
function latinText(bytes) {
  const text = Buffer.from(bytes).toString('utf8');
  return text.match(/[\p{L}\p{N}@.' -]{5,}/gu) ?? [];
}

/** The files a recording holds. */
const RECORDING_ENTRIES = new Set(['manifest.json', 'start.db', 'inputs.jsonl', 'end.json']);

/**
 * Checks a recording that says it is anonymized (P17.7, before it becomes a test fixture): its
 * manifest says so, every table it holds has rules, and `notAnonymized` finds nothing.
 * @param {Uint8Array} bytes A `.axtrec`.
 * @returns {string[]} What is wrong, in words and paths; empty when it may be used.
 */
export function checkAnonymized(bytes) {
  const zip = unzipSync(bytes);
  if (!zip['manifest.json'] || !zip['start.db']) {
    return ['Not an event-day recording (no manifest.json or start.db).'];
  }
  const manifest = JSON.parse(new TextDecoder().decode(zip['manifest.json']));
  if (manifest.anonymized !== true) {
    return ['This recording is not anonymized: use Download anonymized on the event page.'];
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'axtime-check-'));
  try {
    const file = path.join(dir, 'start.db');
    writeFileSync(file, zip['start.db']);
    const { rows, columns, freePages } = snapshotRows(file);
    const uncovered = uncoveredColumns(columns, rows);
    const inputs = new TextDecoder()
      .decode(zip['inputs.jsonl'] ?? new Uint8Array())
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l) => JSON.parse(l));
    /** @type {{ seq: number, table: string, row: Record<string, unknown> }[]} */
    const changes = [];
    /** @type {string[]} */
    const unruled = [];
    for (const input of inputs) {
      if (input.kind !== 'change') continue;
      for (const c of readChangeset(new Uint8Array(Buffer.from(input.changeset, 'base64')))) {
        // Anonymizing refuses a change to a table it has no rule for, so one here wasn't made by
        // it: its values can't be checked.
        if (!ANONYMIZE_COLUMNS[c.table] || !columns[c.table]) {
          unruled.push(`No anonymizing rule for a change to ${c.table} (input ${input.seq}).`);
          continue;
        }
        for (const values of [c.old, c.new]) {
          if (!values) continue;
          const names = columns[c.table] ?? [];
          /** @type {Record<string, unknown>} */
          const row = {};
          values.forEach((v, i) => {
            if (v !== undefined && names[i]) row[names[i]] = v;
          });
          changes.push({ seq: input.seq, table: c.table, row });
        }
      }
    }
    const problems = notAnonymized({ rows, inputs, changes });
    // Anything else in the zip wasn't checked, so it can't come along.
    const extra = Object.keys(zip).filter((name) => !RECORDING_ENTRIES.has(name));
    return [
      // Anonymizing ends with a VACUUM: free pages left mean old values may still be in the file.
      ...(freePages > 0
        ? [`start.db has ${freePages} free pages where old values may remain.`]
        : []),
      ...extra.map((name) => `Unexpected file in the recording: ${name}.`),
      ...uncovered.map((c) => `No anonymizing rule for ${c}.`),
      ...unruled,
      ...[...new Set(problems.map((p) => p.replace(/\[\d+\]/g, '[]')))].map(
        (p) => `Not anonymized: ${p}`,
      ),
    ];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
