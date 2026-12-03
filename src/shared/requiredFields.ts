/**
 * Required fields (brainstorm B2): a column can be marked required; empty
 * cells then show "Missing" and appear in the Missing information report.
 *
 * One truth: the column's settings say `required: true` and its type can be
 * missing. The `columns.is_required` database column is only a copy the
 * database keeps in step (triggers from migration 054); nothing reads it
 * (tests/required-truth.test.ts). A template file says `is_required: 1` (files Pulse saves also keep
 * `required: true` in the settings, which older versions read); applying a
 * file turns either into the settings flag (`withRequired`).
 */
import { columnTraits, columnTypesSql } from './columnTraits'

/** Computed and yes/no columns can't be "missing". */
export function canBeRequired(columnType: string): boolean {
  return columnTraits(columnType).requirable
}

export function isMissingValue(value: string | null | undefined): boolean {
  return value == null || value.trim() === ''
}

function settingsOf(config: string | null | undefined): Record<string, unknown> | null {
  try {
    const v = JSON.parse(config || '{}') as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
  } catch { return null }
}

/** Whether the app treats a column as "must be filled in" (the only place that's decided) */
export function isRequiredColumn(column: { column_type: string; config?: string | null }): boolean {
  return canBeRequired(column.column_type) && settingsOf(column.config)?.required === true
}

/** The same test in SQL, for a columns table under `alias` (unreadable settings: not required) */
export function requiredColumnSql(alias: string): string {
  const a = alias ? `${alias}.` : ''
  return `(CASE WHEN json_valid(${a}config) THEN json_type(${a}config, '$.required') END = 'true' AND ${a}column_type NOT IN (${columnTypesSql(t => !t.requirable)}))`
}

/** What a template file's column says: `is_required: 1`, or `required: true` in its settings (files Pulse saved) */
export function fileSaysRequired(column: { column_type: string; is_required?: number | null; config?: string | null }): boolean {
  return canBeRequired(column.column_type) && (column.is_required === 1 || settingsOf(column.config)?.required === true)
}

/**
 * A column's settings with the required flag set to `required` (never on a
 * type that can't be missing: a summary or calculation is refused). Settings
 * that can't be read are left as they are.
 */
export function withRequired(config: string | null | undefined, columnType: string, required: boolean): string {
  const cfg = settingsOf(config)
  if (!cfg) return config || '{}'
  if (required && canBeRequired(columnType)) cfg.required = true
  else delete cfg.required
  return JSON.stringify(cfg)
}
