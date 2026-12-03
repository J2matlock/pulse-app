import type { Database } from 'better-sqlite3-multiple-ciphers'

/**
 * Migration 054: "must be filled in" has one truth, the column's settings
 * (`config.required`), which the column settings switch writes and the
 * "Missing" label, the Missing information report and forms read.
 *
 * Before this, applying a template file wrote only `columns.is_required`,
 * which nothing read, so a file's required columns were never treated as
 * required. Here:
 *   1. a column with is_required = 1 whose settings don't mention `required`
 *      was marked by a template and never touched: it gets `required: true`.
 *      Settings that say `required: false` (or anything else) are left alone,
 *      unreadable settings too; nothing a person ticked is cleared.
 *   2. is_required becomes a copy of the settings for every column, and two
 *      triggers keep it so on every insert and every change of settings or
 *      type. Nothing reads it; it stays for older files and tools.
 *
 * The types that can't be missing are written out as they were when this
 * shipped (columnTraits `requirable: false`); tests/required-truth.test.ts
 * fails if a new one is added without a migration that updates the triggers.
 */
const NOT_REQUIRABLE = "'checkbox', 'age_from_dob', 'calculated_days', 'auto_number', 'deadline', 'link', 'file_count', 'summary', 'formula'"

/** The settings say required, in SQL, for the row `t` */
const REQUIRED = (t: string) =>
  `(CASE WHEN json_valid(${t}.config) THEN json_type(${t}.config, '$.required') END = 'true' AND ${t}.column_type NOT IN (${NOT_REQUIRABLE}))`

export function up(db: Database): void {
  // 1. A template's mark, never touched since: honoured (only on an object of settings, or none)
  db.exec(`
    UPDATE columns SET config = json_set(CASE WHEN config IS NULL OR trim(config) = '' THEN '{}' ELSE config END, '$.required', json('true'))
    WHERE is_required = 1
      AND column_type NOT IN (${NOT_REQUIRABLE})
      AND (config IS NULL OR trim(config) = ''
        OR (json_valid(config) AND json_type(config) = 'object' AND json_type(config, '$.required') IS NULL))
  `)

  // 2. The copy follows the settings, now and from now on
  db.exec(`UPDATE columns SET is_required = CASE WHEN ${REQUIRED('columns')} THEN 1 ELSE 0 END`)
  db.exec(`
    DROP TRIGGER IF EXISTS trg_columns_required_insert;
    CREATE TRIGGER trg_columns_required_insert AFTER INSERT ON columns
    BEGIN
      UPDATE columns SET is_required = CASE WHEN ${REQUIRED('NEW')} THEN 1 ELSE 0 END WHERE id = NEW.id;
    END;
    DROP TRIGGER IF EXISTS trg_columns_required_update;
    CREATE TRIGGER trg_columns_required_update AFTER UPDATE OF config, column_type, is_required ON columns
    WHEN NEW.is_required IS NOT (CASE WHEN ${REQUIRED('NEW')} THEN 1 ELSE 0 END)
    BEGIN
      UPDATE columns SET is_required = CASE WHEN ${REQUIRED('NEW')} THEN 1 ELSE 0 END WHERE id = NEW.id;
    END;
  `)

  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('schema_version', '54')").run()
}
