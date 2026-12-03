import type { Database } from 'better-sqlite3-multiple-ciphers'

/**
 * Migration 055: help tips become full help topics, and a setup can have
 * help notes written in the app.
 *
 *   guide        JSON: everything a tip has beyond its title and body (the
 *                questions people ask, an intro, steps with named targets,
 *                when you would do it, deeper sections, what it covers;
 *                shared/starters/helpTips.ts). NULL for a plain tip, which is
 *                every tip stored before this, so they read as before.
 *   written_here 1 for a note someone wrote with "Write a help note for this
 *                setup…" (its template_id is ''), 0 for one a file brought.
 *
 * Setup only, like the rest of template_tips; nothing is rewritten.
 */
export function up(db: Database): void {
  const cols = (db.prepare("SELECT name FROM pragma_table_info('template_tips')").all() as Array<{ name: string }>).map(c => c.name)
  if (!cols.includes('guide')) db.exec('ALTER TABLE template_tips ADD COLUMN guide TEXT')
  if (!cols.includes('written_here')) db.exec('ALTER TABLE template_tips ADD COLUMN written_here INTEGER NOT NULL DEFAULT 0')

  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('schema_version', '55')").run()
}
