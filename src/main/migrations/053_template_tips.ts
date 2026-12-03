import type { Database } from 'better-sqlite3-multiple-ciphers'

/**
 * Migration 053: keep a template file's help tips ("helpTips") when it is
 * applied, so the help box can search them and an update can add and change
 * them like the template's other setup (template_items, kind "tip").
 *
 * One row per tip, under the template it came from (`template_id`, as in
 * template_sources; no foreign key, so a tip never stops a template's record
 * from being replaced), in the file's order. Setup only: nothing a person
 * typed. Workspaces from before this have none until an update brings them.
 */
export function up(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS template_tips (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_id TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_template_tips_template ON template_tips(template_id, position);
  `)

  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('schema_version', '53')").run()
}
