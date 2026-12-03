/**
 * A new record starts with its columns' defaults ("Start new … with",
 * columns.default_value, shared/columnDefault.ts): added in the list, made
 * from a record's page through a link, or added by a form (for the columns
 * the form doesn't ask). A default never overwrites a value. Such a record
 * still counts as untouched (ROW_DISCARD_IF_EMPTY) while it only holds them.
 */
import { getDb } from './database'
import { localDateString } from '../shared/dates'
import { startingValue } from '../shared/columnDefault'
import { columnAffectsDisplayName, hasDisplayFormat, refreshDisplayNames } from './display-names'

/** Write the defaults into a new record's empty cells; returns the columns filled */
export function applyStartingValues(gridId: number, rowId: number, skip: ReadonlySet<number> = new Set(), today = localDateString()): number[] {
  const db = getDb()
  const cols = db.prepare("SELECT id, column_type, config, default_value FROM columns WHERE grid_id = ? AND TRIM(COALESCE(default_value, '')) != ''").all(gridId) as
    Array<{ id: number; column_type: string; config: string | null; default_value: string | null }>
  if (!cols.length) return []
  const put = db.prepare(`INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE TRIM(COALESCE(cells.value, '')) = ''`)
  const filled: number[] = []
  for (const c of cols) {
    if (skip.has(c.id)) continue
    const v = startingValue(c, today)
    if (v !== null && put.run(rowId, c.id, v).changes > 0) filled.push(c.id)
  }
  // The name is made from them, when the list names records from its columns
  if (filled.length && hasDisplayFormat(gridId) && filled.some(id => columnAffectsDisplayName(gridId, id))) refreshDisplayNames(gridId, [rowId])
  return filled
}
