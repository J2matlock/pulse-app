import { getDb, cachedStmt } from './database'
import { word } from './vocab'
import { assignAutoNumbers } from './auto-number'
import { carryChanged } from './carry-hooks'

function gridOfRow(rowId: number): number | null {
  const row = cachedStmt('row_grid_of', 'SELECT grid_id FROM rows WHERE id = ?').get(rowId) as { grid_id: number } | undefined
  return row?.grid_id ?? null
}

/** "Client" / "Vehicle"… for this row's list, for system entries in its activity log */
export function recordWord(rowId: number): string {
  return word('record', { cap: true }, gridOfRow(rowId))
}

/**
 * Records back from the Trash get a number in any auto-number column added
 * while they were there ("Number the ones already here" skips the Trash);
 * a record that has its number keeps it.
 */
export function numberRestored(rowIds: number[]): void {
  const byList = new Map<number, number[]>()
  for (const id of rowIds) {
    const row = cachedStmt('row_grid_of', 'SELECT grid_id FROM rows WHERE id = ?').get(id) as { grid_id: number } | undefined
    if (row) byList.set(row.grid_id, [...(byList.get(row.grid_id) ?? []), id])
  }
  for (const [gridId, ids] of byList) assignAutoNumbers(gridId, ids)
}

export function trashRecord(rowId: number): boolean {
  const db = getDb()
  return db.transaction(() => {
    // Soft-delete: move to trash instead of hard delete. Already there: leave its 30 days alone.
    if (cachedStmt('row_soft_delete_v2', `UPDATE rows SET is_active = 0, deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND deleted_at IS NULL`).run(rowId).changes === 0) return false
    // Pulse's own entry in the record's notes log
    cachedStmt('row_sys_log', `INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, ?, 'system', datetime('now'), datetime('now'))`).run(rowId, `${recordWord(rowId)} moved to the Trash`)
    // What its answers added on or took off elsewhere is taken back (form-carry.ts)
    carryChanged([rowId], { kind: 'trash' })
    return true
  })()
}

export function restoreRecord(rowId: number): boolean {
  const db = getDb()
  return db.transaction(() => {
    // An archived record comes back archived (audit L-12)
    if (cachedStmt('row_restore_v3', `UPDATE rows SET is_active = CASE WHEN archived_at IS NULL THEN 1 ELSE 0 END, deleted_at = NULL, updated_at = datetime('now') WHERE id = ? AND deleted_at IS NOT NULL`).run(rowId).changes === 0) return false
    cachedStmt('row_sys_log', `INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, ?, 'system', datetime('now'), datetime('now'))`).run(rowId, `${recordWord(rowId)} restored from the Trash`)
    carryChanged([rowId], { kind: 'restore' })
    numberRestored([rowId])
    return true
  })()
}
