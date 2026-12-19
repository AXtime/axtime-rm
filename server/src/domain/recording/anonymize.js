// SPDX-License-Identifier: AGPL-3.0-only

// Anonymizing an event-day recording (phase-17 P17.5, "Privacy"): every person gets a made-up
// name, the same one everywhere it appears (in `start.db`, in request bodies, in outside
// changes), and contact details, member numbers, outside ids, notes and payment state go.
// What a public results sheet shows stays: car number, class, car, run group, times. Pure: the
// caller reads the rows and writes them back (db/repos/recordings.js).

import { parseCsv } from '../importers/csv.js';
import { autoMap } from '../importers/memberCsv.js';
import { autoMapRegistration } from '../importers/registrationCsv.js';

/**
 * What happens to each column of every table a recording keeps rows of:
 * - `keep`: as it is;
 * - `first` / `last`: a person's first or last name, renamed;
 * - `name`: a person's whole name in one column, renamed;
 * - `drop`: emptied (`''`, `0` or `NULL`, by what was there);
 * - `json`: emptied to `{}`.
 * A column added by a later migration must be listed, or the test fails: nothing new reaches an
 * anonymized recording without someone deciding it may.
 * @type {Readonly<Record<string, Readonly<Record<string, 'keep' | 'first' | 'last' | 'name' | 'drop' | 'json'>>>>}
 */
export const ANONYMIZE_COLUMNS = Object.freeze({
  clubs: keep(
    'id name short_name unique_number_per_class default_cone_penalty_ms settings_json legacy_id created_at updated_at',
  ),
  seasons: keep(
    'id club_id year cone_penalty_ms total_events class_max_events pax_max_events events_to_qualify class_points_method time_calc_method min_class_points min_pax_points legacy_id standings_tie_rule',
  ),
  season_classes: keep(
    'id season_id name pax_class pax_index_e4 category description is_ladies is_stock is_fun include_in_points sort_order',
  ),
  season_points_table: keep('season_id board position points'),
  multi_day_events: keep('id club_id season_id name points_from missing_day created_at updated_at'),
  events: {
    ...keep(
      'id club_id season_id name date event_number counts_for_points location_name sessions current_session current_run_group_id cone_penalty_ms max_runs_per_driver number_of_splits cone_counter_mode unique_number_per_class is_live course_map_path settings_json legacy_id created_at updated_at data_rev multi_day_id day_number results_settled queue_check recording',
    ),
    course_designer: 'drop',
  },
  event_run_groups: keep('id event_id name color label sort_order'),
  event_class_run_groups: keep('event_id class_name run_group_id'),
  event_stats: keep('event_id stats_json updated_at'),
  participants: {
    ...keep(
      'id event_id member_id car_number car_year car_make car_model car_color class_name pax_class pax_index_e4 is_ladies is_fun run_group_id checked_in teched is_rookie is_placeholder worker_role best_ms best_pax_ms total_runs counted_runs total_cones total_dnfs total_reruns rank_overall rank_class rank_pax diff_overall_ms diff_prev_overall_ms diff_class_ms diff_prev_class_ms diff_pax_ms diff_prev_pax_ms class_points_e3 pax_points_e3 created_at updated_at previous_day_participant_id combined_ms combined_pax_ms combined_days rank_combined_overall diff_combined_overall_ms diff_prev_combined_overall_ms rank_combined_pax diff_combined_pax_ms diff_prev_combined_pax_ms rank_combined_class diff_combined_class_ms diff_prev_combined_class_ms combined_flags vehicle_photo_id photo_opt_out',
    ),
    // An RM 2.x import's id: a stable outside id for the person, so it goes.
    legacy_id: 'drop',
    first_name: 'first',
    last_name: 'last',
    paid: 'drop',
    external_id: 'drop',
    notes: 'drop',
    tech_note: 'drop',
  },
  members: {
    ...keep(
      'id club_id is_member membership_expires_on dedicated_number dedicated_class last_class total_events total_runs created_at updated_at',
    ),
    legacy_id: 'drop',
    first_name: 'first',
    last_name: 'last',
    club_member_no: 'drop',
    email: 'drop',
    region: 'drop',
    msr_id: 'drop',
    contact_json: 'json',
  },
  member_cars: {
    ...keep('id member_id year make model color sort_order photo_id'),
    description: 'drop',
  },
  runs: keep(
    'id event_id participant_id run_number driver_run_number session run_group_id status raw_ms cones penalty total_ms pax_ms splits_json finished_at rank_overall rank_class rank_pax rank_overall_change rank_class_change rank_pax_change time_off_best_ms time_off_pax_ms legacy_id created_at updated_at rank_combined_overall rank_combined_overall_change rank_combined_class rank_combined_class_change diff_prev_combined_ms',
  ),
  run_cone_hits: keep('run_id station cones'),
  timer_events: keep('id event_id source kind raw_ms stamp run_id at start_id split_index'),
  worker_checkins: {
    ...keep('id event_id participant_id station session run_group_id kind at'),
    name: 'name',
  },
  settings: keep('key value_json updated_at'),
});

/** @param {string} names @returns {Record<string, 'keep'>} */
function keep(names) {
  return Object.fromEntries(names.split(' ').map((n) => [n, 'keep']));
}

/**
 * Request body keys (at any depth) that are emptied in an anonymized recording: contact
 * details, member numbers, outside ids, notes and payment state. None of them changes a time,
 * rank or point. They are emptied (`''`, `false`, `[]`) rather than removed, so an edit of only
 * an email still has something to change and replays the same.
 */
export const DROPPED_BODY_KEYS = Object.freeze(
  new Set([
    'email',
    'contact',
    'phone',
    'phones',
    'addresses',
    'clubMemberNo',
    'msrId',
    'externalId',
    'region',
    'notes',
    'note',
    'techNote',
    'paid',
    'courseDesigner',
    'description',
  ]),
);

/**
 * Body keys holding a whole file's text (a CSV import): it can't be anonymized field by field,
 * so the input's body is left out and the replay says it can't replay that input.
 */
export const FILE_BODY_KEYS = Object.freeze(new Set(['csv']));

/** Tables with no people in them, which need no rule. */
export const NO_PEOPLE_TABLES = Object.freeze(new Set(['schema_migrations', 'data_rev_seq']));

/** @param {number} n */
const pad = (n) => String(n).padStart(3, '0');

/**
 * An emptied value of the same shape: `''`, `false`, `0`, `[]`, or an object of emptied values.
 * @param {unknown} v
 * @returns {unknown}
 */
function blank(v) {
  if (typeof v === 'string') return '';
  if (typeof v === 'boolean') return false;
  if (typeof v === 'number') return 0;
  if (Array.isArray(v)) return [];
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, blank(x)]));
  }
  return v;
}

/** @param {unknown} v */
const plain = (v) => (typeof v === 'string' ? v.trim().toLowerCase().replace(/\s+/g, ' ') : '');

/**
 * Made-up names, one per person, handed out in the order people are met: `Member 001` for a club
 * member, `Driver 001` for an entry with no member, `Worker 001` for a worker known only by name.
 * The same person (same first and last name) always gets the same one.
 */
export function createAnonymizer() {
  /** @type {Map<string, { first: string, last: string }>} */
  const byName = new Map();
  /** `members:12` → the made-up name of that row, for a change that has only one name in it. */
  /** @type {Map<string, { first: string, last: string }>} */
  const byRow = new Map();
  /** @type {Record<'Member' | 'Driver' | 'Worker', number>} */
  const counts = { Member: 0, Driver: 0, Worker: 0 };

  /**
   * @param {unknown} first
   * @param {unknown} last
   * @param {'Member' | 'Driver' | 'Worker'} kind Only for someone not met yet.
   */
  function person(first, last, kind) {
    const key = `${plain(first)} ${plain(last)}`.trim();
    let alias = byName.get(key);
    if (!alias) {
      counts[kind] += 1;
      alias = { first: kind, last: pad(counts[kind]) };
      byName.set(key, alias);
    }
    return alias;
  }

  /**
   * A whole name in one string (a worker check-in): someone already met by first and last name,
   * or a new worker.
   * @param {unknown} name
   */
  function wholeName(name) {
    if (typeof name !== 'string' || name.trim() === '') return name;
    const words = name.trim().split(/\s+/);
    for (let i = 1; i < words.length; i++) {
      const key = `${plain(words.slice(0, i).join(' '))} ${plain(words.slice(i).join(' '))}`;
      const alias = byName.get(key);
      if (alias) return `${alias.first} ${alias.last}`;
    }
    const alias = person(name, '', 'Worker');
    return `${alias.first} ${alias.last}`;
  }

  /**
   * @param {unknown} value
   * @param {string} rule
   */
  function emptied(value, rule) {
    if (rule === 'json') return '{}';
    if (value === null || value === undefined) return value;
    if (typeof value === 'number') return 0;
    if (typeof value === 'bigint') return 0n;
    return '';
  }

  return {
    person,
    wholeName,

    /**
     * One row, by column name; columns not listed are refused by the caller's check. A member
     * row makes a `Member`, an entry without a member a `Driver`.
     * @template {Record<string, unknown>} R
     * @param {string} table
     * @param {R} row Missing columns (an UPDATE's unchanged ones) stay missing; `id`, when
     *   there, links a change to one name to the person's made-up name.
     * @returns {R}
     */
    row(table, row) {
      const rules = ANONYMIZE_COLUMNS[table];
      if (!rules) return row;
      /** @type {Record<string, unknown>} */
      const out = { ...row };
      if ('first_name' in row || 'last_name' in row) {
        const kind = table === 'members' || row.member_id ? 'Member' : 'Driver';
        const rowKey = row.id === undefined || row.id === null ? null : `${table}:${row.id}`;
        const whole = row.first_name !== undefined && row.last_name !== undefined;
        // A change to one name (an UPDATE of last_name) keeps the person's made-up name.
        // An entry's names are copied from its member and can be out of date after a rename:
        // the member's made-up name wins.
        const ofMember =
          table === 'participants' && row.member_id ? byRow.get(`members:${row.member_id}`) : null;
        const known = (!whole && rowKey ? byRow.get(rowKey) : undefined) ?? ofMember ?? undefined;
        const alias = known ?? person(row.first_name, row.last_name, kind);
        if (rowKey && !known) byRow.set(rowKey, alias);
        if ('first_name' in row && row.first_name !== undefined) out.first_name = alias.first;
        if ('last_name' in row && row.last_name !== undefined) out.last_name = alias.last;
      }
      for (const [column, value] of Object.entries(row)) {
        const rule = rules[column];
        if (value === undefined || rule === undefined || rule === 'keep') continue;
        if (rule === 'name') out[column] = wholeName(value);
        else if (rule === 'drop' || rule === 'json') out[column] = emptied(value, rule);
      }
      return /** @type {R} */ (out);
    },

    /**
     * A request body: names renamed, contact details and the like emptied, at any depth.
     * @param {unknown} body
     * @param {string[]} [rowKeys] The rows the request changes or made (`participants:5`), so
     *   an edit of one name keeps the person's made-up name and a new row is linked to it.
     * @returns {unknown}
     */
    body(body, rowKeys = []) {
      let top = true;
      /** @param {unknown} v @returns {unknown} */
      const walk = (v) => {
        if (Array.isArray(v)) return v.map(walk);
        if (!v || typeof v !== 'object') return v;
        const obj = /** @type {Record<string, unknown>} */ (v);
        /** @type {Record<string, unknown>} */
        const out = {};
        const named = 'firstName' in obj || 'lastName' in obj;
        const whole = obj.firstName !== undefined && obj.lastName !== undefined;
        const keys = top ? rowKeys : [];
        top = false;
        const ofMember = obj.memberId ? byRow.get(`members:${obj.memberId}`) : undefined;
        const known = named
          ? ((!whole ? keys.map((k) => byRow.get(k)).find((a) => a !== undefined) : undefined) ??
            ofMember)
          : undefined;
        const kind =
          obj.memberId || obj.createMember || keys.some((k) => k.startsWith('members:'))
            ? 'Member'
            : 'Driver';
        const alias = named ? (known ?? person(obj.firstName, obj.lastName, kind)) : null;
        if (alias && whole) for (const k of keys) byRow.set(k, alias);
        for (const [key, value] of Object.entries(obj)) {
          if (DROPPED_BODY_KEYS.has(key)) {
            out[key] = blank(value);
            continue;
          }
          if (alias && key === 'firstName') out[key] = alias.first;
          else if (alias && key === 'lastName') out[key] = alias.last;
          else out[key] = walk(value);
        }
        return out;
      };
      return walk(body);
    },
  };
}

/**
 * Keys whose value is a person's name, where a first or last name alone counts as a leak. (A
 * worker check-in's `name` too; other `name`s are events, classes and run groups.)
 */
const NAME_KEYS = new Set(['first_name', 'last_name', 'firstName', 'lastName']);

/**
 * The people in an import's CSV file, one object per row with the fields its columns were mapped
 * to (the request's own mapping, else the member and registration imports' suggestions), in the
 * names request bodies use: `firstName`, `email`, `phone`, `street` and so on.
 * @param {string} csv
 * @param {unknown} mapping
 * @returns {Record<string, unknown>[]}
 */
function csvPeople(csv, mapping) {
  const [headers = [], ...rows] = parseCsv(csv).rows;
  const given = Array.isArray(mapping) ? mapping : [];
  const members = autoMap(headers);
  const entries = autoMapRegistration(headers);
  const fields = headers.map((_, i) =>
    typeof given[i] === 'string' ? given[i] : (members[i] ?? entries[i] ?? null),
  );
  return rows.map((cells) => {
    /** @type {Record<string, unknown>} */
    const person = {};
    fields.forEach((field, i) => {
      if (field && cells[i] !== undefined) person[field] = cells[i];
    });
    // Every phone column, as phone digits.
    for (const [field, value] of Object.entries(person)) {
      if (/^phone/i.test(field))
        person.phones = [
          .../** @type {unknown[]} */ (person.phones ?? []),
          { label: field, number: value },
        ];
    }
    return person;
  });
}

/**
 * What the leak check looks for: every name, email, phone, member number and outside id in the
 * recording before it was anonymized.
 * @param {{ members: Record<string, unknown>[], participants: Record<string, unknown>[], workers: Record<string, unknown>[], bodies?: unknown[] }} rows
 *   `bodies`: the original request bodies, for people who came during the day (a walk-up).
 * @returns {{ names: Set<string>, exact: Set<string>, contained: Set<string> }}
 *   `names`: a first or last name, a hit as the whole value of a name field (`Brown` is also a
 *   car color); `exact`: a member number or outside id, a hit as any whole value; `contained`:
 *   a whole name, an email, a street or a phone number's digits, a hit anywhere inside a value.
 */
export function personalValues({ members, participants, workers, bodies = [] }) {
  /** @type {Set<string>} */
  const names = new Set();
  /** @type {Set<string>} */
  const exact = new Set();
  /** @type {Set<string>} */
  const contained = new Set();
  /** @param {unknown} v @param {Set<string>} set @param {number} [min] */
  const add = (v, set, min = 2) => {
    const s = plain(typeof v === 'number' ? String(v) : v);
    // Numbers alone would match times and counts everywhere. A whole-value match of a long one
    // (a member number like 104273, an MSR id) is still a person's; a short one can't be told
    // from a car number.
    const numeric = /^\d+$/.test(s);
    if (s.length >= min && (!numeric || (set === exact && s.length >= 5))) set.add(s);
  };
  for (const p of [...members, ...participants]) {
    add(p.first_name, names);
    add(p.last_name, names);
    add(`${p.first_name ?? ''} ${p.last_name ?? ''}`, contained, 5);
    add(p.email, contained);
    add(p.club_member_no, exact);
    add(p.msr_id, exact);
    add(p.external_id, exact);
    add(p.legacy_id, exact);
    if (typeof p.contact_json === 'string') {
      try {
        const contact = JSON.parse(p.contact_json);
        for (const phone of contact.phones ?? []) {
          const digits = String(phone.number ?? '').replace(/\D/g, '');
          if (digits.length >= 7) contained.add(digits);
        }
        for (const a of contact.addresses ?? []) add(a.street, contained, 5);
      } catch {
        // Not JSON: nothing to add.
      }
    }
  }
  for (const w of workers) add(w.name, contained, 5);
  /** @param {unknown} v */
  const walk = (v) => {
    if (Array.isArray(v)) for (const x of v) walk(x);
    else if (v && typeof v === 'object') {
      const o = /** @type {Record<string, unknown>} */ (v);
      if ('firstName' in o || 'lastName' in o) {
        add(o.firstName, names);
        add(o.lastName, names);
        add(`${o.firstName ?? ''} ${o.lastName ?? ''}`, contained, 5);
      }
      add(o.email, contained);
      add(o.clubMemberNo, exact);
      add(o.msrId, exact);
      add(o.externalId, exact);
      add(o.street, contained, 5);
      if (typeof o.number === 'string' && Array.isArray(v) === false && 'label' in o) {
        const digits = o.number.replace(/\D/g, '');
        if (digits.length >= 7) contained.add(digits);
      }
      // An import's file: the people in it are only there (their rows are the import's own
      // writes, not changes), and a name typed later into a note must still be found.
      if (typeof o.csv === 'string') for (const person of csvPeople(o.csv, o.mapping)) walk(person);
      for (const x of Object.values(o)) walk(x);
    }
  };
  walk(bodies);
  // The made-up names themselves.
  for (const word of ['member', 'driver', 'worker']) names.delete(word);
  return { names, exact, contained };
}

/**
 * The leak check: every string in `values` (any depth) that matches personal data.
 * @param {unknown} values
 * @param {{ names: Set<string>, exact: Set<string>, contained: Set<string> }} personal
 * @returns {{ path: string, value: string }[]}
 */
export function findLeaks(values, { names, exact, contained }) {
  /** @type {{ path: string, value: string }[]} */
  const hits = [];
  const words = [...contained].filter((c) => !/^\d+$/.test(c));
  const numbers = [...contained].filter((c) => /^\d+$/.test(c));
  /** @param {unknown} v @param {string} at @param {string} key */
  const walk = (v, at, key) => {
    if (typeof v === 'string') {
      const s = plain(v);
      if (s === '') return;
      const digits = s.replace(/\D/g, '');
      if (
        exact.has(s) ||
        ((NAME_KEYS.has(key) || (key === 'name' && at.includes('worker_checkins'))) &&
          names.has(s)) ||
        words.some((c) => s.includes(c)) ||
        numbers.some((c) => digits.includes(c))
      ) {
        hits.push({ path: at, value: v });
      }
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => {
        walk(x, `${at}[${i}]`, key);
      });
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) walk(x, at ? `${at}.${k}` : k, k);
    }
  };
  walk(values, '', '');
  return hits;
}

/** What the anonymizer puts in place of a typed note's text. */
export const MARK_PLACEHOLDER = '(note left out when anonymized)';

const ALIAS_FIRST = /^(Member|Driver|Worker)$/;
const ALIAS_LAST = /^\d{3,}$/;
const ALIAS_WHOLE = /^(Member|Driver|Worker) \d{3,}$/;

/** @param {unknown} v Empty as the anonymizer leaves it: `''`, `0`, `false`, `null`, `[]`, `{}`. */
function isBlank(v) {
  if (v === null || v === undefined || v === '' || v === 0 || v === 0n || v === false) return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.values(v).every(isBlank);
  return false;
}

/**
 * The check on a recording said to be anonymized already (P17.7: before it becomes a test
 * fixture), where the original names are gone so the leak check can't run: every name is a
 * made-up one, every dropped column and body key is empty, no raw or CSV body is left, and every
 * typed note's text is gone. Pure.
 * @param {{
 *   rows: Record<string, Record<string, unknown>[]>,
 *   inputs: Record<string, any>[],
 *   changes?: { seq: number, table: string, row: Record<string, unknown> }[],
 * }} recording `changes`: outside changes' values as rows, by column name.
 * @returns {string[]} Where something isn't anonymized (paths only, never the values).
 */
export function notAnonymized({ rows, inputs, changes = [] }) {
  /** @type {string[]} */
  const problems = [];
  /** @param {string} table @param {Record<string, unknown>} row @param {string} at */
  const checkRow = (table, row, at) => {
    const rules = ANONYMIZE_COLUMNS[table];
    if (!rules) return;
    for (const [column, value] of Object.entries(row)) {
      const rule = rules[column];
      if (value === undefined || value === null || rule === undefined || rule === 'keep') continue;
      const ok =
        rule === 'first'
          ? value === '' || ALIAS_FIRST.test(String(value))
          : rule === 'last'
            ? value === '' || ALIAS_LAST.test(String(value))
            : rule === 'name'
              ? value === '' || ALIAS_WHOLE.test(String(value))
              : rule === 'json'
                ? value === '{}'
                : isBlank(value);
      if (!ok) problems.push(`${at}.${column}`);
    }
  };
  for (const [table, list] of Object.entries(rows)) {
    list.forEach((row, i) => {
      checkRow(table, row, `startDb.${table}[${i}]`);
    });
  }
  for (const c of changes) checkRow(c.table, c.row, `inputs[seq ${c.seq}].${c.table}`);

  /** @param {unknown} v @param {string} at */
  const walk = (v, at) => {
    if (Array.isArray(v)) {
      v.forEach((x, i) => {
        walk(x, `${at}[${i}]`);
      });
      return;
    }
    if (!v || typeof v !== 'object') return;
    for (const [key, value] of Object.entries(v)) {
      const here = `${at}.${key}`;
      if (DROPPED_BODY_KEYS.has(key) || FILE_BODY_KEYS.has(key)) {
        if (!isBlank(value)) problems.push(here);
      } else if (key === 'firstName' && typeof value === 'string' && value !== '') {
        if (!ALIAS_FIRST.test(value)) problems.push(here);
      } else if (key === 'lastName' && typeof value === 'string' && value !== '') {
        if (!ALIAS_LAST.test(value)) problems.push(here);
      } else {
        walk(value, here);
      }
    }
  };
  for (const input of inputs) {
    const at = `inputs[seq ${input.seq}]`;
    if (input.kind === 'request') {
      if (input.bodyBase64 !== undefined) problems.push(`${at}.bodyBase64`);
      walk(input.body, `${at}.body`);
      walk(input.query, `${at}.query`);
    } else if (input.kind === 'mark' && input.text !== MARK_PLACEHOLDER) {
      problems.push(`${at}.text`);
    }
  }
  return problems;
}
