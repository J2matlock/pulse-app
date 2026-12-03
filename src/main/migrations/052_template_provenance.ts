import type { Database } from 'better-sqlite3-multiple-ciphers'

/**
 * Migration 052: remember which template file a workspace was set up from,
 * so a newer version of the same file can update the setup in place.
 *
 * template_sources: one row per template id applied here, with the version
 * the setup is at (null when the file had no version) and when it was
 * applied and last updated.
 *
 * template_items: which lists, columns, rules, forms, letters, reports,
 * checklists, stages, link types, requirements and note types came from that
 * template, under what name in the file (`item_key`), where they are now
 * (`item_id`; no foreign key, the kinds live in several tables), and two
 * fingerprints: of the item as it was applied (null when it was matched by
 * name and nobody knows what it looked like then) and of the file's version
 * of it, so an update can tell "the customer changed it" from "the template
 * changed it".
 *
 * Setup only: nothing here is a record, a note or a file. Workspaces from
 * before this have no rows; an update matches them by name instead.
 */
export function up(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS template_sources (
      template_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      version INTEGER,
      variant TEXT,
      applied_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS template_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_id TEXT NOT NULL REFERENCES template_sources(template_id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      item_key TEXT NOT NULL,
      list_key TEXT,
      file_name TEXT NOT NULL,
      item_id INTEGER,
      fingerprint TEXT,
      file_fingerprint TEXT,
      UNIQUE (template_id, kind, item_key)
    );
    CREATE INDEX IF NOT EXISTS idx_template_items_target ON template_items(kind, item_id);
  `)

  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('schema_version', '52')").run()
}
