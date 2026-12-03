import type { Database } from 'better-sqlite3-multiple-ciphers'

/**
 * Migration 056: the index the meter-history and stage-duration scans read,
 * cell_history(column_id, changed_at).
 *
 * It used to be created on every open, after the ladder, so it had no
 * schema_version, no pre-migration backup before a large build, and test
 * databases made from the ladder never had it. Installs that already got it
 * that way keep theirs (IF NOT EXISTS).
 *
 * Only an index: nothing stored changes, and a downgrade ignores it.
 */
export function up(db: Database): void {
  db.exec('CREATE INDEX IF NOT EXISTS idx_cell_history_col_changed ON cell_history(column_id, changed_at)')

  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('schema_version', '56')").run()
}
