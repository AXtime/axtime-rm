// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What a backup computer needs to know about the rows a copied changeset touched (phase 12,
 * P12.7b): the tables' column names, and the event of a row whose change didn't carry it.
 * @param {import('../sqlite.js').Db} db
 */
export function copiedRowsRepo(db) {
  /** @type {Map<string, string[]>} */
  const columns = new Map();
  /** @type {Set<string> | null} */
  let tables = null;

  /** @param {string} table */
  const known = (table) => {
    tables ??= new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => String(row.name)),
    );
    return tables.has(table);
  };

  return {
    /**
     * A table's column names in order, as a changeset numbers them; empty for a table this
     * database doesn't have.
     * @param {string} table
     * @returns {string[]}
     */
    columns(table) {
      const hit = columns.get(table);
      if (hit) return hit;
      if (!known(table)) return [];
      const names = db
        .prepare(`SELECT name FROM pragma_table_info(?) ORDER BY cid`)
        .all(table)
        .map((row) => String(row.name));
      columns.set(table, names);
      return names;
    },

    /**
     * The event of a row found by its `id` (an UPDATE carries only the changed columns).
     * @param {string} table A table with `id` and `event_id` columns.
     * @param {number} id
     * @returns {number | null}
     */
    eventOf(table, id) {
      if (!known(table)) return null;
      // The name is one of this database's own tables (checked above), quoted.
      const row = db
        .prepare(`SELECT event_id FROM "${table.replaceAll('"', '""')}" WHERE id = ?`)
        .get(id);
      return row ? Number(row.event_id) : null;
    },

    /** The event of a run. @param {number} runId @returns {number | null} */
    eventOfRun(runId) {
      const row = db.prepare('SELECT event_id FROM runs WHERE id = ?').get(runId);
      return row ? Number(row.event_id) : null;
    },

    /** The days of a multi-day event. @param {number} multiDayId @returns {number[]} */
    daysOf(multiDayId) {
      return db
        .prepare('SELECT id FROM events WHERE multi_day_id = ?')
        .all(multiDayId)
        .map((row) => Number(row.id));
    },

    /** Forget the tables and columns (the database was swapped for another copy). */
    reset() {
      columns.clear();
      tables = null;
    },
  };
}
