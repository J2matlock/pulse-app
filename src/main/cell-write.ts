/** Writing one cell outside CELL_UPDATE (deadline and stage actions), with its history; and the edit CELL_UPDATE makes. */
import { getDb, upsertCell, cachedStmt } from './database'
import { columnAffectsDisplayName, refreshDisplayNames } from './display-names'
import { shortYmd } from '../shared/dates'
import { cellText } from '../shared/cellText'
import { carryChanged } from './carry-hooks'

/**
 * A value as a change note or a form's note shows it: tags as "a, b", Yes/No,
 * money as $1,200.50, a date as "Dec 3, 2026" (cellText, with dates short)
 */
export function noteValueText(columnType: string, value: string | null): string {
  if (value !== null && /^\d{4}-\d{2}-\d{2}/.test(value) && (columnType === 'date' || columnType === 'deadline')) return shortYmd(value.slice(0, 10))
  return cellText(columnType, value)
}

/** Write one cell with history, returning what it was. */
export function setCellWithHistory(rowId: number, columnId: number, value: string | null): string | null {
  const db = getDb()
  const existing = db.prepare('SELECT id, value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, columnId) as { id: number; value: string | null } | undefined
  db.prepare(`INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(rowId, columnId, value)
  const cellId = existing?.id ?? (db.prepare('SELECT id FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, columnId) as { id: number }).id
  if ((existing?.value ?? null) !== value) {
    db.prepare("INSERT INTO cell_history (cell_id, row_id, column_id, old_value, new_value, changed_at) VALUES (?, ?, ?, ?, ?, datetime('now'))")
      .run(cellId, rowId, columnId, existing?.value ?? null, value)
    // An amount a form added on or took off elsewhere follows the edit (form-carry.ts)
    carryChanged([rowId], { kind: 'edit', columnId, previous: existing?.value ?? null })
  }
  return existing?.value ?? null
}

/** A column as a cell edit needs it: its name, type and parsed settings */
export interface CellEditColumn { name: string; column_type: string; config: Record<string, unknown> }

export interface CellEditOptions {
  /** Mark done: this note is written instead of the change note, tagged so the dashboard counts completions */
  doneNote?: string | null
  /** Undo and redo put a value back: no new change note (the edit's own one is voided or restored with it) */
  silent?: boolean
  /** An amount kept in step by Pulse (form-carry.ts): this system note is written instead of the change note */
  carryNote?: string
}

/** Number columns always keep their first value, for the history chart on the record page */
const NUMBER_TYPES = new Set(['number', 'currency'])

/**
 * One cell edit as a person makes it in the table (CELL_UPDATE): the value,
 * the record's name when the column is part of it, the change history (with
 * the first value too for numbers and columns that keep a history of
 * changes), the record's "last changed", and the change note on a column
 * with "Keep a history of changes". Run inside a transaction; the caller has
 * checked the value and that the record and column belong together. Returns
 * the value it replaced and the note it wrote. A date column's repeating
 * appointments are the caller's to update afterwards (rematerializeForRecord).
 */
export function writeCellEdit(rowId: number, columnId: number, gridId: number, value: string | null, col: CellEditColumn | undefined, opts: CellEditOptions = {}): { previous: string | null; sysLogId: number | null } {
  const existing = cachedStmt('cell_select', 'SELECT id, value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, columnId) as { id: number, value: string | null } | undefined
  const previous = existing?.value ?? null
  let sysLogId: number | null = null

  upsertCell(rowId, columnId, value)
  if (columnAffectsDisplayName(gridId, columnId)) refreshDisplayNames(gridId, [rowId])

  if (existing) {
    cachedStmt('cell_history_insert', `
      INSERT INTO cell_history (cell_id, row_id, column_id, old_value, new_value, changed_at)
      VALUES (?, ?, ?, ?, ?, datetime('now'))
    `).run(existing.id, rowId, columnId, existing.value, value)
  } else if (value !== null && (col?.config.log_changes || NUMBER_TYPES.has(col?.column_type ?? ''))) {
    // Number columns (and any column that records every change) keep the first value too,
    // so a number's history chart is complete from the start (W10 §5, 3.5)
    const cellId = (cachedStmt('cell_id_for', 'SELECT id FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, columnId) as { id: number }).id
    cachedStmt('cell_history_insert', `
      INSERT INTO cell_history (cell_id, row_id, column_id, old_value, new_value, changed_at)
      VALUES (?, ?, ?, ?, ?, datetime('now'))
    `).run(cellId, rowId, columnId, null, value)
  }

  cachedStmt('row_update_ts', "UPDATE rows SET updated_at = datetime('now') WHERE id = ?").run(rowId)

  // System log: only when value changed and column has log_changes enabled
  const doneNote = opts.doneNote ?? null
  if (doneNote) {
    const logResult = cachedStmt('syslog_insert_done', `INSERT INTO case_log (row_id, content, log_type, source_action_id, created_at, updated_at) VALUES (?, ?, 'system', ?, datetime('now'), datetime('now'))`)
      .run(rowId, doneNote, `deadline_done:${columnId}`)
    sysLogId = logResult.lastInsertRowid as number
  } else if (opts.carryNote && previous !== value) {
    sysLogId = cachedStmt('syslog_insert', `INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, ?, 'system', datetime('now'), datetime('now'))`).run(rowId, opts.carryNote).lastInsertRowid as number
  } else if (previous !== value && !opts.silent && col && col.config.log_changes) {
    let content: string
    if (col.column_type === 'date' || col.column_type === 'deadline') {
      const from = previous ? shortYmd(previous) : 'blank'
      const to = value ? shortYmd(value) : 'cleared'
      // Clearing a date is not finishing it (G-16): only Mark done says "completed"
      content = value ? `${col.name} changed from ${from} to ${to}` : `${col.name} cleared (was ${from})`
    } else if (col.column_type === 'checkbox') {
      content = (value === '1' || value === 'true') ? `${col.name}: checked` : `${col.name}: unchecked`
    } else {
      const was = noteValueText(col.column_type, previous)
      const now = noteValueText(col.column_type, value)
      if (!was && now) content = `${col.name} set to "${now}"`
      else if (!now) content = `${col.name} cleared`
      else content = `${col.name} changed to "${now}"`
    }
    const logResult = cachedStmt('syslog_insert', `INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, ?, 'system', datetime('now'), datetime('now'))`).run(rowId, content)
    sysLogId = logResult.lastInsertRowid as number
  }
  if (previous !== value) carryChanged([rowId], { kind: 'edit', columnId, previous })
  return { previous, sysLogId }
}
