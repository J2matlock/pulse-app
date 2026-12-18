/**
 * ipc-row.ts — ROW_* IPC handlers
 */

import { copyForwardLinks, dropLinksThatWontFit, putBackLinks } from '../links'
import { z } from 'zod'
import { TRANSFER_BATCH_SIZE } from '../../shared/constants'
import { IPC } from '../../shared/ipc-channels'
import type { RowLocation, MovedAway } from '../../shared/ipc-contract'
import { replayStore } from './replay'
import { logNonFatal, ok, fail, validId, notifyCaseLogChanged } from './ipc-utils'
import { gridForRead, gridUnavailable } from './grid-read'
import { handlersFor, idArg, idListArg, textArg, schemaArg } from './ipc-define'
import { getDb, getRow, cachedStmt } from '../database'
import { word } from '../vocab'
import { refreshDisplayNames } from '../display-names'
import { assignAutoNumbers } from '../auto-number'
import { forgetPurgedRows } from '../list-trash'
import { numberRestored, recordWord, trashRecord, restoreRecord } from '../record-trash'
import { carryChanged } from '../carry-hooks'
import { purgeRecordLeftovers, pruneAfterPurge } from '../purge-hooks'
import { LIVE_GRID, LIVE_ROW, archivedRow, notTrashedRow, liveGrid } from '../../shared/liveRecords'
import { COLUMN_TYPES, COLUMN_TRAITS } from '../../shared/columnTraits'
import { isStartingValue } from '../../shared/columnDefault'
import { localDateString, parseDbTimestamp } from '../../shared/dates'
import { applyStartingValues } from '../starting-values'
import { carryKind } from '../../shared/columnCarry'
import { trackSampleRows } from '../sample-marks'
import { columnOptionLabels } from '../../shared/stages'
import { convertValue, valueReading, type ValueReading } from '../column-type'
import { containsPattern, phoneDigitsSql, searchTerms } from '../../shared/searchTerms'

// ── IPC payload size limits ────────────────────────────────────────────────
const MAX_REORDER_ROWS = 5000
const MAX_BULK_ROW_ACTION = 1000
const ALLOWED_BULK_ACTIONS = new Set(['archive', 'unarchive', 'delete', 'restore'])

// ── Shared column-mapping helpers ─────────────────────────────────────────

interface ColumnMapping {
  srcColMap: Map<number, string>  // source column id → name
  toTarget: Map<number, number>   // source column id → the same-named target column id
  /** Source columns whose target is the same kind of column: values go as they are, deadline marks follow */
  same: Set<number>
  /** Source columns whose target is another kind: source type, target type and its choices, to check each value, and how its dates and numbers read */
  convert: Map<number, { from: string; to: string; choices: string[] | null; reading: ValueReading }>
}

/** Target types whose values are read from text the way the source column writes them */
const READ_AS_WRITTEN = new Set(['date', 'number', 'currency'])

/**
 * Match columns between two lists by name (case-insensitive) and kind: a value
 * only goes into a column that can hold it (never an auto number, a link, a
 * summary or a deadline of another kind; carryKind). Names can repeat within a
 * list ("Phone" and "phone"), so each target column takes at most one source
 * column, the first by position; the others count as unmatched (parked on a
 * move, left out of a copy) instead of colliding in one cell.
 */
function buildColumnMapping(srcGridId: number, tgtGridId: number): ColumnMapping {
  const select = cachedStmt('row_col_map_select_typed', 'SELECT id, name, column_type, config FROM columns WHERE grid_id = ? ORDER BY position, id')
  type Col = { id: number; name: string; column_type: string; config: string | null }
  const srcCols = select.all(srcGridId) as Col[]
  const tgtCols = select.all(tgtGridId) as Col[]
  const byName = new Map<string, Col>()
  for (const c of tgtCols) if (!byName.has(c.name.toLowerCase())) byName.set(c.name.toLowerCase(), c)
  const toTarget = new Map<number, number>()
  const same = new Set<number>()
  const convert: ColumnMapping['convert'] = new Map()
  const taken = new Set<number>()
  for (const c of srcCols) {
    const tgt = byName.get(c.name.toLowerCase())
    if (tgt === undefined || taken.has(tgt.id)) continue
    const kind = carryKind(c.column_type, tgt.column_type)
    if (kind === 'no') continue
    taken.add(tgt.id)
    toTarget.set(c.id, tgt.id)
    if (kind === 'same') { same.add(c.id); continue }
    // Dates and numbers are read as this column writes them (its whole set of values, then
    // Settings → Date format), as Import and Change type read them (column-type.ts)
    const values = READ_AS_WRITTEN.has(tgt.column_type)
      ? (cachedStmt('row_col_values_for_reading', `SELECT c.value FROM cells c JOIN rows r ON r.id = c.row_id
          WHERE c.column_id = ? AND ${notTrashedRow('r')} AND c.value IS NOT NULL AND TRIM(c.value) != ''`).all(c.id) as Array<{ value: string }>).map(v => v.value)
      : []
    convert.set(c.id, { from: c.column_type, to: tgt.column_type, choices: tgt.column_type === 'dropdown' || tgt.column_type === 'status' ? columnOptionLabels(tgt) : null,
      reading: valueReading(c.name, values) })
  }
  return { srcColMap: new Map(srcCols.map(c => [c.id, c.name])), toTarget, same, convert }
}

/**
 * The value as the target column holds it, or null when it doesn't fit there
 * ("Spring 2026" for a date, a choice the dropdown doesn't have), as paste checks.
 */
function carriedValue(mapping: ColumnMapping, srcColId: number, value: string | null): string | null {
  const conv = mapping.convert.get(srcColId)
  if (!conv || value == null || value.trim() === '') return value
  const v = convertValue(value, conv.to, conv.from, conv.reading)
  if (v === null) return null
  if (conv.choices && !conv.choices.includes(v)) return null
  return v
}

/** Copy cells from sourceRowId into targetRowId, remapping column IDs by name (values that don't fit are left out). */
function copyCellsToGrid(
  sourceRowId: number,
  targetRowId: number,
  mapping: ColumnMapping,
): void {
  const srcCells = cachedStmt('row_copy_cells_select', 'SELECT column_id, value FROM cells WHERE row_id = ?').all(sourceRowId) as { column_id: number; value: string | null }[]
  const insertCell = cachedStmt('row_copy_cells_insert', "INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))")
  for (const cell of srcCells) {
    const tgtColId = mapping.toTarget.get(cell.column_id)
    if (tgtColId === undefined) continue
    const value = carriedValue(mapping, cell.column_id, cell.value)
    if (value !== null || cell.value === null) insertCell.run(targetRowId, tgtColId, value)
  }
}

/** Re-map cell_formats entries for a row being moved, carrying only owned rules. */
function transferCellFormats(
  rowId: number,
  mapping: ColumnMapping,
): void {
  const srcFmts = cachedStmt('row_cellfmt_select', 'SELECT row_id, column_id, rules FROM cell_formats WHERE row_id = ?').all(rowId) as { row_id: number; column_id: number; rules: string }[]
  const deleteFmtStmt = cachedStmt('row_cellfmt_delete', 'DELETE FROM cell_formats WHERE row_id = ? AND column_id = ?')
  for (const f of srcFmts) {
    const colName = mapping.srcColMap.get(f.column_id)
    if (!colName) { deleteFmtStmt.run(rowId, f.column_id); continue }
    const tgtColId = mapping.toTarget.get(f.column_id)
    if (tgtColId !== undefined) {
      try {
        const parsed = JSON.parse(f.rules) as Array<{ sourceColumnId?: number; sourceRowId?: number; originRowId?: number }>
        // Only carry rules that this row owns (no originRowId = self-created, or originRowId matches this row)
        const ownRules = parsed.filter(r => r.originRowId == null || r.originRowId === rowId)
        if (ownRules.length === 0) {
          // All rules were inherited — don't carry them to the new grid
          deleteFmtStmt.run(rowId, f.column_id)
          continue
        }
        // Remap column references inside the rules JSON
        const remapped = ownRules.map(r => {
          const updated = { ...r }
          if (r.sourceColumnId != null) {
            const mapped = mapping.toTarget.get(r.sourceColumnId)
            if (mapped != null) updated.sourceColumnId = mapped
          }
          // Keep originRowId so the panel knows this is an "all rows" rule
          updated.originRowId = rowId
          if (r.sourceRowId != null && r.sourceRowId !== rowId) {
            delete updated.sourceRowId
            ;(updated as Record<string, unknown>).sourceType = 'self'
          }
          return updated
        })
        cachedStmt('row_cellfmt_update_col', 'UPDATE cell_formats SET column_id = ?, rules = ? WHERE row_id = ? AND column_id = ?').run(tgtColId, JSON.stringify(remapped), rowId, f.column_id)
      } catch (err) {
        // Parse failed — delete rather than carry broken rules
        logNonFatal('ipc-row', `transferCellFormats: parse rules for row ${rowId} col ${f.column_id}`, err)
        cachedStmt('row_cellfmt_delete', 'DELETE FROM cell_formats WHERE row_id = ? AND column_id = ?').run(rowId, f.column_id)
      }
    } else {
      cachedStmt('row_cellfmt_delete', 'DELETE FROM cell_formats WHERE row_id = ? AND column_id = ?').run(rowId, f.column_id)
    }
  }
}

// Remember only values rewritten by a grouped move. Replay can put the exact
// original spelling back until the cell, its destination or its type changes.
type Conversions = Map<number, { source: number; target: number; from: string; to: string; original: string; converted: string }>
interface MoveConversions { save: Conversions; previous?: Conversions }

interface ParkedHistory { old_value: string | null; new_value: string | null; changed_at: string }

/** Keep a cell (and its edit history) aside under its own column, to come back on a return move (G-18, L-11). */
function parkCell(rowId: number, columnId: number, cellId: number, value: string | null, withHistory: boolean): void {
  const history = withHistory
    ? cachedStmt('row_park_hist', 'SELECT old_value, new_value, changed_at FROM cell_history WHERE cell_id = ? ORDER BY id').all(cellId) as ParkedHistory[]
    : []
  cachedStmt('row_park_cell', `INSERT INTO parked_cells (row_id, column_id, value, history, parked_at) VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value, history = excluded.history, parked_at = excluded.parked_at`)
    .run(rowId, columnId, value, history.length ? JSON.stringify(history) : null)
}

/**
 * Re-map existing cells and cell_history in place for a row being moved
 * between grids. Cells with no same-named column in the target are parked,
 * not deleted, and so is the row's own number in each auto-number column.
 */
function remapCellsForMove(
  rowId: number,
  mapping: ColumnMapping,
  conversions?: MoveConversions,
): void {
  const autoSrc = new Set((cachedStmt('row_move_auto_cols', "SELECT c.id FROM columns c JOIN rows r ON r.grid_id = c.grid_id WHERE r.id = ? AND c.column_type = 'auto_number'")
    .all(rowId) as Array<{ id: number }>).map(c => c.id))
  const srcCells = cachedStmt('row_remap_cells_select', 'SELECT id, column_id, value FROM cells WHERE row_id = ?').all(rowId) as { id: number; column_id: number; value: string | null }[]
  const updateCell = cachedStmt('row_remap_cell_col', 'UPDATE cells SET column_id = ? WHERE id = ?')
  const updateHist = cachedStmt('row_remap_hist_by_cell', 'UPDATE cell_history SET column_id = ? WHERE cell_id = ?')
  const deleteCell = cachedStmt('row_remap_cell_delete', 'DELETE FROM cells WHERE id = ?')
  const setValue = cachedStmt('row_remap_cell_value', "UPDATE cells SET value = ?, updated_at = datetime('now') WHERE id = ?")
  const addHist = cachedStmt('row_remap_hist_add', "INSERT INTO cell_history (cell_id, row_id, column_id, old_value, new_value, changed_at) VALUES (?, ?, ?, ?, ?, datetime('now'))")
  for (const cell of srcCells) {
    const colName = mapping.srcColMap.get(cell.column_id)
    const tgtColId = mapping.toTarget.get(cell.column_id)
    const prior = conversions?.previous?.get(cell.id)
    const type = mapping.convert.get(cell.column_id)
    const value = prior && type && prior.target === cell.column_id && prior.source === tgtColId &&
        type.from === prior.to && type.to === prior.from && cell.value === prior.converted &&
        (!type.choices || type.choices.includes(prior.original))
      ? prior.original
      : tgtColId === undefined ? null : carriedValue(mapping, cell.column_id, cell.value)
    if (tgtColId === undefined || (value === null && cell.value !== null)) {
      // A value for a column the target doesn't have, or one that doesn't fit the target's kind of
      // column: park it with its history (history cascades with the cell)
      if (colName !== undefined) parkCell(rowId, cell.column_id, cell.id, cell.value, true)
      deleteCell.run(cell.id)
      continue
    }
    // The target issues its own numbers; this list's number waits here for a move back
    if (autoSrc.has(cell.column_id) && cell.value?.trim()) parkCell(rowId, cell.column_id, cell.id, cell.value, false)
    updateCell.run(tgtColId, cell.id)
    updateHist.run(tgtColId, cell.id)
    // Rewritten in the target's form ("$1,200" as 1200, tags as "urgent, new"), with a history line
    if (value !== cell.value) {
      setValue.run(value, cell.id)
      addHist.run(cell.id, rowId, tgtColId, cell.value, value)
      if (type && cell.value !== null && value !== null) {
        conversions?.save.set(cell.id, {
          source: cell.column_id, target: tgtColId, from: type.from, to: type.to,
          original: cell.value, converted: value,
        })
      }
    }
  }
  // A deadline's finished marks, done steps and extensions follow it to the same-named column.
  // Ones for a column the target doesn't have stay keyed to it, so a move back finds them.
  const follow = ['deadline_done', 'deadline_progress', 'deadline_extensions'].map(table =>
    cachedStmt(`row_remap_${table}`, `UPDATE OR REPLACE ${table} SET column_id = ? WHERE row_id = ? AND column_id = ?`))
  for (const [srcColId, tgtColId] of mapping.toTarget) {
    if (tgtColId === srcColId || !mapping.same.has(srcColId)) continue
    for (const stmt of follow) stmt.run(tgtColId, rowId, srcColId)
  }
}

/**
 * Put back what was parked for this row in the list it just moved into.
 * A parked number wins over a carried one; other parked values only fill
 * empty cells. Returns the auto-number columns that got their number back.
 */
function unparkCells(rowId: number, gridId: number): Set<number> {
  const parked = cachedStmt('row_unpark_select', `SELECT p.id, p.column_id, p.value, p.history, c.column_type FROM parked_cells p
    JOIN columns c ON c.id = p.column_id WHERE p.row_id = ? AND c.grid_id = ?`).all(rowId, gridId) as
    Array<{ id: number; column_id: number; value: string | null; history: string | null; column_type: string }>
  const restoredAuto = new Set<number>()
  const current = cachedStmt('row_unpark_current', 'SELECT id, value FROM cells WHERE row_id = ? AND column_id = ?')
  const setValue = cachedStmt('row_unpark_set', "UPDATE cells SET value = ?, updated_at = datetime('now') WHERE id = ?")
  const insert = cachedStmt('row_unpark_insert', "INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))")
  const insertHist = cachedStmt('row_unpark_hist', 'INSERT INTO cell_history (cell_id, row_id, column_id, old_value, new_value, changed_at) VALUES (?, ?, ?, ?, ?, ?)')
  const drop = cachedStmt('row_unpark_drop', 'DELETE FROM parked_cells WHERE id = ?')
  for (const p of parked) {
    const isAuto = p.column_type === 'auto_number'
    const cur = current.get(rowId, p.column_id) as { id: number; value: string | null } | undefined
    let cellId: number | null = null
    if (!cur) cellId = Number(insert.run(rowId, p.column_id, p.value).lastInsertRowid)
    else if (isAuto || !cur.value?.trim()) { setValue.run(p.value, cur.id); cellId = cur.id }
    if (cellId !== null) {
      if (isAuto && p.value?.trim()) restoredAuto.add(p.column_id)
      let history: ParkedHistory[] = []
      try { history = p.history ? JSON.parse(p.history) as ParkedHistory[] : [] } catch { history = [] }
      for (const h of history) insertHist.run(cellId, rowId, p.column_id, h.old_value, h.new_value, h.changed_at)
    }
    drop.run(p.id)
  }
  return restoredAuto
}

/**
 * Archive, unarchive, delete and restore only change a record that's in the state
 * they expect (AUDIT-101): a stale screen could otherwise bring a trashed record back
 * into search and the dashboard, or restart its 30 days in the Trash.
 */
function rowState(rowId: number): 'missing' | 'trash' | 'kept' {
  const r = cachedStmt('row_state', 'SELECT deleted_at FROM rows WHERE id = ?').get(rowId) as { deleted_at: string | null } | undefined
  return !r ? 'missing' : r.deleted_at ? 'trash' : 'kept'
}

function rowGone(): ReturnType<typeof fail> {
  return fail(`That ${word('record')} is no longer available.`)
}

/** A record's "Add contact info" list, tolerating old or damaged JSON */
function parseManualContacts(raw: string | null): Array<{ type: string; label: string; value: string }> {
  if (!raw) return []
  try {
    const list = JSON.parse(raw) as unknown
    return Array.isArray(list) ? list.filter((c): c is { type: string; label: string; value: string } => !!c && typeof c === 'object' && typeof (c as { value?: unknown }).value === 'string') : []
  } catch { return [] }
}

const define = handlersFor('ipc-row')

/** Name columns a duplicate's name gets " (copy)" in: free text, where it can't make the value unreadable */
const COPY_MARKED_TYPES = new Set(['text', 'phone', 'email', 'url', 'address'])

/** What a move took away (links that don't fit the new list, the priority), handed back on Undo */
const MOVED_AWAY = z.object({
  links: z.array(z.object({ typeId: z.number().int().positive(), fromRowId: z.number().int().positive(), toRowId: z.number().int().positive() })).max(10000),
  acuityLevelId: z.number().int().positive().nullable(),
})

type TransferMove = MovedAway & { conversions: Conversions }
type Transfer = { mode: 'move' | 'copy'; source: number; target: number; ids: number[]; away: TransferMove[] }
const transfers = replayStore<Transfer>()

function moveOne(rowId: number, targetGridId: number, mapping: ColumnMapping, maxPos: number, prior: number | null, restorePriority?: number | null, conversions?: MoveConversions): MovedAway {
  // 0. Links whose type doesn't connect the target list go (the move dialog warned); Undo puts them back.
  // First, so amounts a form carried over them go back while every value is still in its own list
  const links = dropLinksThatWontFit(rowId, targetGridId)

  // 1. Re-map cells and cell_history to target column IDs by matching column names
  remapCellsForMove(rowId, mapping, conversions)

  // 2. Re-map cell_formats entries — only carry rules that originated from this row
  transferCellFormats(rowId, mapping)

  // "All rows" highlights are column rules now (L-19), so nothing is stamped on other records

  // 5. Update provider_client_links to reflect new grid
  cachedStmt('row_move_provider_links', 'UPDATE provider_client_links SET grid_id = ? WHERE row_id = ?')
    .run(targetGridId, rowId)

  // 6. Clear acuity_level_id — acuity levels are grid-specific, old ID is invalid in target grid
  cachedStmt('row_move_clear_acuity', 'UPDATE rows SET acuity_level_id = NULL WHERE id = ?').run(rowId)

  // 7. Move the row itself — preserves row_id so all profile data stays
  cachedStmt('row_move_grid', 'UPDATE rows SET grid_id = ?, position = ?, updated_at = datetime(\'now\') WHERE id = ?').run(targetGridId, maxPos, rowId)

  // 8. Values parked on an earlier move out of this list come back, number included
  const restoredAuto = unparkCells(rowId, targetGridId)

  // 9. Number and name it the way the target list does (keeping a number it had here before)
  assignAutoNumbers(targetGridId, [rowId], { overwrite: true, keep: restoredAuto })
  refreshDisplayNames(targetGridId, [rowId])

  if (restorePriority != null) {
    cachedStmt('row_move_put_back_acuity', 'UPDATE rows SET acuity_level_id = ? WHERE id = ? AND EXISTS (SELECT 1 FROM acuity_levels WHERE id = ? AND grid_id = ?)')
      .run(restorePriority, rowId, restorePriority, targetGridId)
  }
  return { rowId, links, acuityLevelId: prior }
}

function copyOne(rowId: number, targetGridId: number, mapping: ColumnMapping, maxPos: number): number {
  const result = cachedStmt('row_copy_insert', `
    INSERT INTO rows (grid_id, position, is_active, is_starred, created_at, updated_at)
    VALUES (?, ?, 1, 0, datetime('now'), datetime('now'))
  `).run(targetGridId, maxPos)
  const newRowId = result.lastInsertRowid as number
  copyCellsToGrid(rowId, newRowId, mapping)
  assignAutoNumbers(targetGridId, [newRowId], { overwrite: true })
  refreshDisplayNames(targetGridId, [newRowId])
  return newRowId
}

function nextPosition(gridId: number): number {
  return (cachedStmt('row_next_position', 'SELECT COALESCE(MAX(position)+1, 0) as p FROM rows WHERE grid_id = ?').get(gridId) as { p: number }).p
}

class TransferError extends Error {}

/** Read membership and priority once. Restoring a link between two selected
 * records has to wait until both ends have reached their original list. */
function transfer(mode: Transfer['mode'], source: number, target: number, ids: number[], putBack: TransferMove[] = []): Transfer {
  const db = getDb()
  const rows = db.prepare(`SELECT r.id, r.acuity_level_id FROM rows r JOIN grids g ON r.grid_id = g.id
    WHERE r.grid_id = ? AND ${notTrashedRow('r')} AND ${liveGrid('g')} AND r.id IN (SELECT value FROM json_each(?))`)
    .all(source, JSON.stringify(ids)) as Array<{ id: number; acuity_level_id: number | null }>
  if (source === target || rows.length !== ids.length || !db.prepare(`SELECT 1 FROM grids WHERE id = ? AND ${liveGrid('')}`).get(target)) {
    throw new TransferError('The selection or its destination has changed. Choose again.')
  }
  const mapping = buildColumnMapping(source, target)
  const start = nextPosition(target)
  if (mode === 'copy') return { mode, source, target, ids: ids.map((id, i) => copyOne(id, target, mapping, start + i)), away: [] }
  const priority = new Map(rows.map(r => [r.id, r.acuity_level_id]))
  const away = ids.map((id, i) => {
    const conversions: Conversions = new Map()
    const moved = moveOne(id, target, mapping, start + i, priority.get(id) ?? null, putBack[i]?.acuityLevelId,
      { save: conversions, previous: putBack[i]?.conversions })
    return { ...moved, conversions }
  })
  if (putBack.length) putBackLinks(putBack.flatMap(r => r.links))
  return { mode, source, target, ids, away }
}

function replayTransfer(step: Transfer, direction: 'undo' | 'redo'): TransferMove[] {
  const { mode, source, target, ids, away } = step
  if (mode === 'copy') {
    const { n } = getDb().prepare(`SELECT COUNT(*) AS n FROM rows r JOIN grids g ON r.grid_id = g.id
      WHERE r.grid_id = ? AND ${liveGrid('g')} AND r.id IN (SELECT value FROM json_each(?))`).get(target, JSON.stringify(ids)) as { n: number }
    if (n !== ids.length) throw new TransferError('One of the copies is no longer available.')
    for (const id of ids) {
      if (!(direction === 'undo' ? trashRecord(id) : restoreRecord(id))) throw new TransferError('One of the copies is no longer available.')
    }
    return []
  }
  return direction === 'undo' ? transfer(mode, target, source, ids, away).away : transfer(mode, source, target, ids, away).away
}

export function registerRowHandlers(): void {
  // The action's message names it and the list's use the workspace words, so they stay in the body
  define(IPC.ROW_BULK_ACTION, [z.custom<'archive' | 'unarchive' | 'delete' | 'restore'>(), z.custom<number[]>()], (action, rowIds) => {
    if (!ALLOWED_BULK_ACTIONS.has(action)) return fail(`Invalid bulk action: ${action}`)
    if (!Array.isArray(rowIds) || rowIds.length === 0) return fail(`Choose at least one ${word('record')}.`)
    if (rowIds.length > MAX_BULK_ROW_ACTION) return fail(`You can change up to ${MAX_BULK_ROW_ACTION.toLocaleString('en-US')} ${word('record', { many: true })} at once.`)
    if (!rowIds.every(validId)) return fail('Invalid row IDs')
    const db = getDb()
    const logStmt = cachedStmt('row_sys_log', `INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, ?, 'system', datetime('now'), datetime('now'))`)
    const run = db.transaction(() => {
      if (action === 'archive') {
        const stmt = cachedStmt('row_bulk_archive_v2', `
          UPDATE rows SET is_active = 0, archived_at = datetime('now'),
          archived_reason = 'Bulk action', updated_at = datetime('now') WHERE id = ? AND deleted_at IS NULL
        `)
        rowIds.forEach(id => {
          if (stmt.run(id).changes > 0) logStmt.run(id, `${recordWord(id)} archived: Bulk action`)
        })
      } else if (action === 'unarchive') {
        const stmt = cachedStmt('row_bulk_unarchive_v2', `
          UPDATE rows SET is_active = 1, archived_at = NULL, archived_reason = NULL,
          updated_at = datetime('now') WHERE id = ? AND deleted_at IS NULL AND (is_active = 0 OR archived_at IS NOT NULL)
        `)
        rowIds.forEach(id => {
          if (stmt.run(id).changes > 0) logStmt.run(id, `${recordWord(id)} unarchived`)
        })
      } else if (action === 'delete') {
        const stmt = cachedStmt('row_bulk_delete_v2', `
          UPDATE rows SET is_active = 0, deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND deleted_at IS NULL
        `)
        rowIds.forEach(id => {
          if (stmt.run(id).changes > 0) { logStmt.run(id, `${recordWord(id)} moved to the Trash`); carryChanged([id], { kind: 'trash' }) }
        })
      } else if (action === 'restore') {
        // Undo of a bulk move to trash (G-34); archived records come back archived
        const stmt = cachedStmt('row_bulk_restore', `
          UPDATE rows SET is_active = CASE WHEN archived_at IS NULL THEN 1 ELSE 0 END, deleted_at = NULL,
          updated_at = datetime('now') WHERE id = ? AND deleted_at IS NOT NULL
        `)
        const back: number[] = []
        rowIds.forEach(id => {
          if (stmt.run(id).changes > 0) { back.push(id); logStmt.run(id, `${recordWord(id)} restored from the Trash`); carryChanged([id], { kind: 'restore' }) }
        })
        numberRestored(back)
      }
    })
    run()
    // Notify renderer once with rowId=0 as a "refresh all" signal
    // (avoids O(n) IPC messages for bulk actions — renderer reloads anyway)
    notifyCaseLogChanged(0)
    return ok(rowIds.length)
  }, { write: true })

  define(IPC.ROW_GET, [idArg(), idArg()], (gridId, rowId) => {
    if (!gridForRead(gridId)) return gridUnavailable()
    const row = getRow(gridId, rowId)
    if (!row) return fail('Row not found')
    return ok(row)
  })

  define(IPC.ROW_LOCATE, [idArg()], (rowId) => {
    const r = cachedStmt('row_locate', `
      SELECT r.grid_id, r.is_active, r.deleted_at, r.archived_at, r.archived_reason, g.is_active AS grid_active
      FROM rows r JOIN grids g ON g.id = r.grid_id WHERE r.id = ?
    `).get(rowId) as { grid_id: number; is_active: number; deleted_at: string | null; archived_at: string | null; archived_reason: string | null; grid_active: number } | undefined
    if (!r) return ok(null)
    const status: RowLocation['status'] = r.deleted_at ? 'trash'
      : !r.grid_active ? 'list-deleted'
      : r.is_active ? 'active' : 'archived'
    return ok({ gridId: r.grid_id, status, archivedReason: status === 'archived' ? r.archived_reason : null })
  })

  define(IPC.ROW_CREATE, [idArg()], (gridId) => {
    const db = getDb()
    const newRowId = db.transaction(() => {
      const maxPos = (cachedStmt('row_max_pos', 'SELECT MAX(position) as p FROM rows WHERE grid_id = ?').get(gridId) as { p: number | null }).p ?? -1
      const result = cachedStmt('row_insert', `INSERT INTO rows (grid_id, position, created_at, updated_at)
        VALUES (?, ?, datetime('now'), datetime('now'))`).run(gridId, maxPos + 1)
      // Its columns' "Start new … with" values
      applyStartingValues(gridId, Number(result.lastInsertRowid))
      assignAutoNumbers(gridId, [Number(result.lastInsertRowid)])
      return Number(result.lastInsertRowid)
    })()
    return ok(newRowId)
  }, { write: true })

  // ROW_SNAPSHOT_GET + ROW_RESTORE: removed — undo uses ROW_RESTORE_DELETED / ROW_HARD_DELETE

  define(IPC.ROW_DELETE, [idArg()], (rowId) => {
    const moved = trashRecord(rowId)
    if (!moved) return rowState(rowId) === 'missing' ? rowGone() : ok(true)
    notifyCaseLogChanged(rowId)
    return ok(true)
  }, { write: true })

  define(IPC.ROW_HARD_DELETE, [idArg()], (rowId) => {
    // True hard delete — restricted to recently-created rows (within 60 seconds) (the link picker's undo of a record it just made)
    const db = getDb()
    const result = db.transaction(() => {
      const row = cachedStmt('row_check_recent', "SELECT created_at FROM rows WHERE id = ? AND created_at >= datetime('now', '-60 seconds')").get(rowId) as { created_at: string } | undefined
      if (!row) {
        // Either row doesn't exist or it's too old for hard delete
        const exists = cachedStmt('row_exists', "SELECT 1 FROM rows WHERE id = ?").get(rowId)
        return exists ? fail("That can't be undone any more.") : fail('Row not found')
      }
      purgeRecordLeftovers(db, [rowId])
      cachedStmt('row_hard_delete', 'DELETE FROM rows WHERE id = ?').run(rowId)
      return ok(true)
    })()
    return result
  }, { write: true })

  define(IPC.ROW_RESTORE_DELETED, [idArg()], (rowId) => {
    const restored = restoreRecord(rowId)
    if (!restored) return rowState(rowId) === 'missing' ? rowGone() : ok(true)
    notifyCaseLogChanged(rowId)
    return ok(true)
  }, { write: true })

  define(IPC.ROW_PURGE, [idArg()], (rowId) => {
    // Permanent hard delete — only allowed for soft-deleted rows
    // Wrapped in transaction so FK cascades are atomic
    const db = getDb()
    db.transaction(() => {
      // Its values go from the Trash's copies of deleted columns and lists too (AUDIT-108)
      if (!cachedStmt('row_in_trash', 'SELECT 1 FROM rows WHERE id = ? AND deleted_at IS NOT NULL').get(rowId)) return
      forgetPurgedRows([rowId])
      purgeRecordLeftovers(db, [rowId])
      cachedStmt('row_purge', 'DELETE FROM rows WHERE id = ? AND deleted_at IS NOT NULL').run(rowId)
      pruneAfterPurge(db, [rowId])
    })()
    return ok(true)
  }, { write: true })

  // Empty Trash: every record in the Trash, for good, in one transaction (X-38)
  define(IPC.ROW_PURGE_ALL, [], () => {
    const db = getDb()
    const info = db.transaction(() => {
      const ids = (db.prepare(`SELECT id FROM rows WHERE deleted_at IS NOT NULL
        OR grid_id IN (SELECT id FROM grids WHERE is_active = 0 AND deleted_at IS NOT NULL)`).all() as Array<{ id: number }>).map(r => r.id)
      forgetPurgedRows(ids)
      purgeRecordLeftovers(db, ids)
      const r = db.prepare('DELETE FROM rows WHERE deleted_at IS NOT NULL').run()
      // Lists in the Trash go too, with their records (D1)
      db.prepare('DELETE FROM grids WHERE is_active = 0 AND deleted_at IS NOT NULL').run()
      // And deleted columns with their values: the Trash page lists them, so emptying it removes them
      // (nothing else points at a deleted column; it is only its copy, as Delete forever on one shows)
      db.prepare('DELETE FROM deleted_columns').run()
      pruneAfterPurge(db, ids)
      return r
    })()
    return ok(info.changes)
  }, { write: true })

  define(IPC.ROW_GET_DELETED, [], () => {
    const rows = cachedStmt('row_get_deleted_v2', `
      SELECT r.id, r.grid_id, r.deleted_at, g.name AS grid_name,
             r.display_name AS client_name, g.is_active AS grid_is_active
      FROM rows r JOIN grids g ON g.id = r.grid_id
      WHERE r.deleted_at IS NOT NULL
      ORDER BY r.deleted_at DESC LIMIT 500
    `).all()
    return ok(rows)
  })

  // The list above stops at 500; Empty the Trash removes them all, so the
  // Trash says how many there really are (Q-029)
  define(IPC.ROW_COUNT_DELETED, [], () => {
    const r = cachedStmt('row_count_deleted', 'SELECT COUNT(*) AS n FROM rows WHERE deleted_at IS NOT NULL').get() as { n: number }
    return ok(r.n)
  })

  define(IPC.ROW_ARCHIVE, [
    idArg(), z.custom<string | undefined>(v => typeof v !== 'string' || v.length <= 1000, 'Reason too long'),
  ], (rowId, reason) => {
    const db = getDb()
    const archived = db.transaction(() => {
      if (cachedStmt('row_archive_v2', `
        UPDATE rows SET is_active = 0, archived_at = datetime('now'), archived_reason = ?,
        updated_at = datetime('now') WHERE id = ? AND deleted_at IS NULL
      `).run(reason ?? null, rowId).changes === 0) return false
      const logMsg = reason ? `${recordWord(rowId)} archived: ${reason}` : `${recordWord(rowId)} archived`
      cachedStmt('row_sys_log', `INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, ?, 'system', datetime('now'), datetime('now'))`).run(rowId, logMsg)
      return true
    })()
    if (!archived) return rowGone()
    notifyCaseLogChanged(rowId)
    return ok(true)
  }, { write: true })

  define(IPC.ROW_UNARCHIVE, [idArg()], (rowId) => {
    const db = getDb()
    const unarchived = db.transaction(() => {
      // A record in the Trash stays there; unarchiving it would show it in search and the dashboard
      if (cachedStmt('row_unarchive_v2', `
        UPDATE rows SET is_active = 1, archived_at = NULL, archived_reason = NULL,
        updated_at = datetime('now') WHERE id = ? AND deleted_at IS NULL AND (is_active = 0 OR archived_at IS NOT NULL)
      `).run(rowId).changes === 0) return false
      cachedStmt('row_sys_log', `INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, ?, 'system', datetime('now'), datetime('now'))`).run(rowId, `${recordWord(rowId)} unarchived`)
      return true
    })()
    if (!unarchived) return rowState(rowId) === 'kept' ? ok(true) : rowGone()
    notifyCaseLogChanged(rowId)
    return ok(true)
  }, { write: true })

  define(IPC.ROW_DUPLICATE, [idArg()], (rowId) => {
    const db = getDb()
    const row = cachedStmt('row_select_by_id', 'SELECT * FROM rows WHERE id = ?').get(rowId) as { id: number; grid_id: number } | undefined
    if (!row) return fail('Row not found')

    const newRowId = db.transaction(() => {
      // Create new row at end of grid
      const result = cachedStmt('row_dup_insert', `
        INSERT INTO rows (grid_id, position, is_active, is_starred, created_at, updated_at)
        VALUES (?, (SELECT COALESCE(MAX(position) + 1, 0) FROM rows WHERE grid_id = ?),
                1, 0, datetime('now'), datetime('now'))
      `).run(row.grid_id, row.grid_id)
      const id = result.lastInsertRowid as number

      // Copy all cells including the name column
      const cells = cachedStmt('row_dup_cells_all',
        'SELECT * FROM cells WHERE row_id = ?'
      ).all(rowId) as Array<{ column_id: number; value: string | null }>

      const insertCell = cachedStmt('row_dup_cell_insert',
        'INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime(\'now\'))'
      )
      for (const cell of cells) {
        insertCell.run(id, cell.column_id, cell.value)
      }
      // The copy says it's a copy: two identical "Maria Garcia" rows mean the next note
      // lands on the wrong one (C-03). Notes, files and the checklist aren't copied.
      // Only in a column of free text: "2026-03-04 (copy)" isn't a date, "Active (copy)" not a choice
      const nameCol = cachedStmt('row_dup_name_col_typed', 'SELECT id, column_type FROM columns WHERE grid_id = ? AND is_name_column = 1').get(row.grid_id) as { id: number; column_type: string } | undefined
      const name = nameCol ? cells.find(c => c.column_id === nameCol.id)?.value : null
      if (nameCol && COPY_MARKED_TYPES.has(nameCol.column_type) && name && name.trim()) {
        cachedStmt('row_dup_name_copy', 'UPDATE cells SET value = ? WHERE row_id = ? AND column_id = ?').run(`${name.trim()} (copy)`, id, nameCol.id)
      }
      // A duplicate is a new record: it gets its own number
      assignAutoNumbers(row.grid_id, [id], { overwrite: true })
      refreshDisplayNames(row.grid_id, [id])
      // Same owner, same facility… (W04 §8)
      copyForwardLinks(rowId, id)
      // A copy of a made-up sample entry is made up too: "Remove sample data" takes it as well
      if (cachedStmt('row_dup_is_sample', 'SELECT 1 FROM sample_rows WHERE row_id = ?').get(rowId)) trackSampleRows(db, [id])

      return id
    })()

    return ok(newRowId)
  }, { write: true })

  define(IPC.ROW_TRANSFER_MANY, [
    z.enum(['move', 'copy'], 'Invalid request'), idArg(), idArg(),
    idListArg('Invalid request', 'Invalid ID', { min: 1, max: TRANSFER_BATCH_SIZE }),
  ], (mode, source, target, ids) => {
    try {
      const step = getDb().transaction(() => transfer(mode, source, target, ids))()
      return ok(transfers.keep(step))
    } catch (err) {
      if (err instanceof TransferError) return fail(err.message)
      throw err
    }
  }, { write: true })

  define(IPC.ROW_TRANSFER_REPLAY, [
    textArg('Invalid request', { min: 36, max: 36 }), z.enum(['undo', 'redo'], 'Invalid request'),
    textArg('Invalid request', { min: 36, max: 36 }).optional(),
  ], (token, direction, oldest) => {
    try {
      // Undo starts with the newest group. Check the oldest first so FIFO
      // eviction cannot leave a selection only partly undone.
      if (oldest && !transfers.has(oldest)) return fail(`That Undo step expired. Check both ${word('list', { many: true })} and move ${word('record', { many: true })} back or remove extra copies.`)
      const replay = transfers.run(token, direction, step => ({ step, away: replayTransfer(step, direction) }))
      if (!replay) return fail("That change can't be replayed any more.")
      // Never swap the remembered links or priority until the entire batch has committed.
      replay.step.away = replay.away
      if (replay.step.mode === 'copy') notifyCaseLogChanged(0)
      return ok(true)
    } catch (err) {
      if (err instanceof TransferError) return fail(err.message)
      throw err
    }
  }, { write: true })

  define(IPC.ROW_MOVE_TO_GRID, [idArg(), idArg(), schemaArg(MOVED_AWAY.optional(), 'Invalid move details')], (rowId, targetGridId, putBack) => {
    const srcRow = cachedStmt('row_select_by_id', 'SELECT * FROM rows WHERE id = ?').get(rowId) as { grid_id: number; acuity_level_id: number | null } | undefined
    if (!srcRow) return fail('Row not found')
    if (srcRow.grid_id === targetGridId) return ok({ rowId, links: [], acuityLevelId: null } satisfies MovedAway)
    const mapping = buildColumnMapping(srcRow.grid_id, targetGridId)
    return ok(getDb().transaction(() => {
      const result = moveOne(rowId, targetGridId, mapping, nextPosition(targetGridId), srcRow.acuity_level_id, putBack?.acuityLevelId)
      if (putBack) putBackLinks(putBack.links)
      return result
    })())
  }, { write: true })

  define(IPC.ROW_COPY_TO_GRID, [idArg(), idArg()], (rowId, targetGridId) => {
    const srcRow = cachedStmt('row_select_by_id', 'SELECT * FROM rows WHERE id = ?').get(rowId) as { grid_id: number } | undefined
    if (!srcRow) return fail('Row not found')
    const mapping = buildColumnMapping(srcRow.grid_id, targetGridId)
    return ok(getDb().transaction(() => copyOne(rowId, targetGridId, mapping, nextPosition(targetGridId)))())
  }, { write: true })

  define(IPC.ROW_REORDER, [
    idArg(), idListArg('Invalid reorder payload', 'Invalid IDs in reorder payload', { max: MAX_REORDER_ROWS }),
  ], (gridId, orderedIds) => {
    // Nothing to move (an empty CASE is a SQL syntax error)
    if (orderedIds.length === 0) return ok(true)
    const db = getDb()
    const cases = orderedIds.map((id, idx) => `WHEN ${Number(id)} THEN ${idx}`).join(' ')
    const idList = orderedIds.map(Number).join(',')
    const reorder = db.transaction(() => {
      db.exec(`UPDATE rows SET position = CASE id ${cases} END WHERE grid_id = ${Number(gridId)} AND id IN (${idList})`)
    })
    reorder()
    return ok(true)
  }, { write: true })

  define(IPC.ROW_UPDATE, [
    idArg(), schemaArg(z.object({ is_starred: z.literal([0, 1]) }), 'No valid fields to update'),
  ], (rowId, updates) => {
    getDb().prepare("UPDATE rows SET is_starred = ?, updated_at = datetime('now') WHERE id = ?").run(updates.is_starred, rowId)
    return ok(true)
  }, { write: true })

  // ── Manual Contacts ──────────────────────────────────────────────────────
  define(IPC.ROW_GET_MANUAL_CONTACTS, [idArg()], (rowId) => {
    const row = cachedStmt('row_get_manual_contacts', 'SELECT manual_contacts FROM rows WHERE id = ?').get(rowId) as { manual_contacts: string | null } | undefined
    if (!row) return fail('Row not found')
    let contacts: unknown[] = []
    if (row.manual_contacts) {
      try {
        contacts = JSON.parse(row.manual_contacts)
        if (!Array.isArray(contacts)) contacts = []
      } catch (err) {
        logNonFatal('ipc-row', `ROW_GET_MANUAL_CONTACTS: corrupted JSON for row ${rowId}`, err)
        contacts = []
      }
    }
    return ok(contacts)
  })

  // Each entry is checked in the body, as before
  define(IPC.ROW_SET_MANUAL_CONTACTS, [
    idArg(),
    z.array(z.custom<{ type: string; label: string; value: string }>(), 'Invalid contacts: must be an array of at most 50 items').max(50, 'Invalid contacts: must be an array of at most 50 items'),
  ], (rowId, contacts) => {
    let needsNotify = false
    for (const c of contacts) {
      if (typeof c.type !== 'string' || typeof c.label !== 'string' || typeof c.value !== 'string') return fail('Invalid contact: each item must have type, label, and value strings')
      if (c.type.length > 50 || c.label.length > 100 || c.value.length > 500) return fail('Invalid contact: type/label/value exceed maximum lengths')
    }
    const db = getDb()
    db.transaction(() => {
      // What changed goes in the notes log, so it's in the audit trail too (R-27)
      const before = parseManualContacts((cachedStmt('row_get_manual_contacts', 'SELECT manual_contacts FROM rows WHERE id = ?').get(rowId) as { manual_contacts: string | null } | undefined)?.manual_contacts ?? null)
      cachedStmt('row_set_manual_contacts', 'UPDATE rows SET manual_contacts = ?, updated_at = datetime(\'now\') WHERE id = ?')
        .run(JSON.stringify(contacts), rowId)
      const key = (c: { label: string; value: string }) => `${c.label}\u0000${c.value}`
      const was = new Set(before.map(key)), now = new Set(contacts.map(key))
      const lines = [
        ...contacts.filter(c => !was.has(key(c))).map(c => `Contact info added: ${c.label || c.type} ${c.value}`),
        ...before.filter(c => !now.has(key(c))).map(c => `Contact info removed: ${c.label || c.type} ${c.value}`),
      ]
      for (const line of lines) {
        cachedStmt('row_sys_log', `INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, ?, 'system', datetime('now'), datetime('now'))`).run(rowId, line)
      }
      if (lines.length) needsNotify = true
    })()
    if (needsNotify) notifyCaseLogChanged(rowId)
    return ok(true)
  }, { write: true })

  // ── Cross-grid client search ──────────────────────────────────────────────
  // A search that's too short or long answers an empty list, not a failure, so it stays in the body
  // excludeGridId: the palette shows the open list's matches itself, so it asks for the others only;
  // otherwise a big open list took all 20 places
  define(IPC.SEARCH_CLIENTS_CROSS_GRID, [z.custom<string>(), z.custom<number | undefined>(), z.custom<number | undefined>()], (search, offset, excludeGridId) => {
    // Nothing is called anything this long; a pasted page of text needn't scan every record (Q-056)
    if (typeof search !== 'string' || search.length < 2 || search.length > 200) return ok([])
    const safeOffset = Math.max(0, Math.min(Number.isInteger(offset) ? offset as number : 0, 10000))
    // 0 is no list, so nothing is left out
    const exclude = Number.isSafeInteger(excludeGridId) && (excludeGridId as number) > 0 ? excludeGridId as number : 0
    const pattern = `%${search.replace(/[%_\\]/g, '\\$&')}%`
    // A phone number by its digits and an amount however it's written, as the list's own search (shared/searchTerms.ts)
    const terms = searchTerms(search)
    const digits = terms.digits ? containsPattern(terms.digits) : null
    const amount = terms.amount ? containsPattern(terms.amount) : null
    const rows = cachedStmt('row_search_cross_grid_excl_v5', `
      SELECT r.id as rowId, r.grid_id as gridId, g.name as gridName,
             r.display_name AS clientName
      FROM rows r
      JOIN grids g ON g.id = r.grid_id AND ${LIVE_GRID}
      WHERE ${LIVE_ROW}
        AND r.grid_id != ?
        AND (r.display_name LIKE ? ESCAPE '\\'
          -- Phone numbers and emails added with "Add contact info" are found too (R-27)
          OR (r.manual_contacts IS NOT NULL AND EXISTS (
            SELECT 1 FROM json_each(CASE WHEN json_valid(r.manual_contacts) THEN r.manual_contacts ELSE '[]' END) j
            WHERE json_extract(j.value, '$.value') LIKE ? ESCAPE '\\' OR json_extract(j.value, '$.label') LIKE ? ESCAPE '\\'))
          -- Also match addresses, unit numbers, phone columns, etc. across active non-note cells,
          -- in shown columns only, as the list's own search: a hidden SSN column isn't searchable
          OR EXISTS (
            SELECT 1 FROM cells cv
            JOIN columns c ON c.id = cv.column_id
            WHERE cv.row_id = r.id
              AND c.is_visible = 1
              AND c.column_type IN ('text', 'number', 'dropdown', 'phone', 'email', 'url', 'status', 'address', 'currency', 'tag', 'auto_number')
              AND cv.value IS NOT NULL AND (cv.value LIKE ? ESCAPE '\\'
                OR (c.column_type = 'phone' AND ${phoneDigitsSql('cv.value')} LIKE ? ESCAPE '\\')
                OR (c.column_type IN ('number', 'currency') AND cv.value LIKE ? ESCAPE '\\'))
          ))
      ORDER BY CASE WHEN r.display_name LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END, r.display_name
      LIMIT 20 OFFSET ?
    `).all(exclude, pattern, pattern, pattern, pattern, digits, amount, pattern, safeOffset)
    return ok(rows)
  })
  // "Add a reason…" on the Undo toast after archiving (Q4): the reason is saved on the
  // records that are still archived, and each gets its own note, because the "archived"
  // note was already written and the case log isn't rewritten. The note ids go back so
  // undoing the archive can void them.
  define(IPC.ROW_ARCHIVE_REASON, [
    idListArg('Invalid rowIds', 'Invalid IDs in rowIds', { min: 1, max: MAX_BULK_ROW_ACTION }),
    textArg('Keep the reason under 1,000 characters.', { min: 1, max: 1000, notBlank: true }),
  ], (rowIds, reason) => {
    const text = reason.trim()
    const db = getDb()
    const noteIds = db.transaction(() => {
      const update = cachedStmt('row_archive_reason', `
        UPDATE rows SET archived_reason = ?, updated_at = datetime('now')
        WHERE id = ? AND deleted_at IS NULL AND is_active = 0 AND archived_at IS NOT NULL
      `)
      const note = cachedStmt('row_sys_log', `INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, ?, 'system', datetime('now'), datetime('now'))`)
      const ids: number[] = []
      for (const id of new Set(rowIds)) {
        if (update.run(text, id).changes === 0) continue
        ids.push(Number(note.run(id, `Reason for archiving: ${text}`).lastInsertRowid))
      }
      return ids
    })()
    if (noteIds.length === 0) return fail(`That ${word('record')} isn't archived any more, so the reason wasn't saved.`)
    for (const id of new Set(rowIds)) notifyCaseLogChanged(id)
    return ok({ noteIds })
  }, { write: true })

  // A record Add just made and nobody put anything in (persona study R3): Esc on its name,
  // walking away or switching lists removes it, so a nameless record isn't left and counted.
  // Deleted for good, not trashed (a ghost in the Trash is clutter too), and only when it holds
  // nothing at all: the renderer's guess from the grid is checked here against every table.
  define(IPC.ROW_DISCARD_IF_EMPTY, [idArg()], (rowId) => {
    const db = getDb()
    const gone = db.transaction(() => {
      if (!recordIsEmpty(db, rowId)) return false
      purgeRecordLeftovers(db, [rowId])
      return db.prepare('DELETE FROM rows WHERE id = ?').run(rowId).changes > 0
    })()
    if (gone) pruneAfterPurge(db, [rowId])
    return ok(gone)
  }, { write: true })

  // Search found nothing in the open list (persona study R3: "No clients found" for a home
  // in the Trash, and for one archived). Reads the Trash and the archive on purpose, for this
  // one list only, and sends back only how many match and the newest one's name.
  define(IPC.ROW_SEARCH_ELSEWHERE, [idArg(), textArg('Invalid search', { min: 1, max: 200 })], (gridId, query) => {
    const q = query.trim()
    const none = { count: 0, firstRowId: null, firstName: null }
    if (!q) return ok({ trashed: none, archived: none })
    const like = containsPattern(q)
    // What the list's own search reads: shown columns only (never a hidden SSN), a phone number by
    // its digits and an amount however it's written (shared/searchTerms.ts)
    const terms = searchTerms(q)
    const digits = terms.digits ? containsPattern(terms.digits) : null
    const amount = terms.amount ? containsPattern(terms.amount) : null
    const types = SEARCHED_TYPES.map(() => '?').join(', ')
    const matches = (where: string) => `
      FROM rows r
      WHERE r.grid_id = ? AND ${where} AND (
        r.display_name LIKE ? ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM cells c JOIN columns col ON col.id = c.column_id
          WHERE c.row_id = r.id AND (col.is_name_column = 1 OR (col.is_visible = 1 AND col.column_type IN (${types})))
            AND (c.value LIKE ? ESCAPE '\\'
              OR (col.column_type = 'phone' AND ${phoneDigitsSql('c.value')} LIKE ? ESCAPE '\\')
              OR (col.column_type IN ('number', 'currency') AND c.value LIKE ? ESCAPE '\\')))
        OR EXISTS (SELECT 1 FROM row_tags rt JOIN tags t ON t.id = rt.tag_id WHERE rt.row_id = r.id AND t.name LIKE ? ESCAPE '\\')
      )`
    const args = [gridId, like, ...SEARCHED_TYPES, like, digits, amount, like]
    // Every match counted; only the newest one's name goes back
    const find = (where: string, newestFirst: string) => {
      const db = getDb()
      const { n } = db.prepare(`SELECT COUNT(*) AS n ${matches(where)}`).get(...args) as { n: number }
      const first = n > 0
        ? db.prepare(`SELECT r.id, r.display_name AS name ${matches(where)} ORDER BY ${newestFirst} DESC, r.id DESC LIMIT 1`).get(...args) as { id: number; name: string | null } | undefined
        : undefined
      return { count: n, firstRowId: first?.id ?? null, firstName: first?.name?.trim() || null }
    }
    return ok({
      trashed: find(`NOT (${notTrashedRow('r')})`, 'r.deleted_at'),
      archived: find(archivedRow('r'), 'r.archived_at'),
    })
  })
}

/** What the grid's search box looks in (renderer utils/searchMatch.ts), less links, whose values are ids */
const SEARCHED_TYPES = ['text', 'number', 'dropdown', 'phone', 'email', 'url', 'notes', 'status', 'address', 'currency', 'tag', 'auto_number']

/** Worked out by Pulse, never typed: an auto number or an age doesn't make a record "used" */
const COMPUTED_TYPES = COLUMN_TYPES.filter(t => COLUMN_TRAITS[t].readOnly)
/** Looked at on their own terms below; every other table that points at the record must have nothing for it */
const CHECKED_APART = new Set(['rows', 'cells', 'case_log', 'scrap_notes'])

type Db = ReturnType<typeof getDb>

/** Every (table, column) that refers to a record, read from the schema, so a table added later is covered too */
function recordReferences(db: Db): Array<{ table: string; column: string }> {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]
  const refs: Array<{ table: string; column: string }> = []
  for (const { name } of tables) {
    if (CHECKED_APART.has(name)) continue
    const keys = db.prepare('SELECT "table" AS target, "from" AS col FROM pragma_foreign_key_list(?)').all(name) as { target: string; col: string }[]
    for (const k of keys) if (k.target === 'rows') refs.push({ table: name, column: k.col })
  }
  // Kept without a foreign key, so the history outlives the record
  if (tables.some(t => t.name === 'cell_history')) refs.push({ table: 'cell_history', column: 'row_id' })
  return refs
}

const quoteId = (id: string) => `"${id.replace(/"/g, '""')}"`

/** True only when nothing at all was put in the record: a value, note, file, tag, star, link, appointment… */
function recordIsEmpty(db: Db, rowId: number): boolean {
  const row = db.prepare('SELECT is_starred, acuity_level_id, archived_at, deleted_at, created_at FROM rows WHERE id = ?').get(rowId) as
    { is_starred: number; acuity_level_id: number | null; archived_at: string | null; deleted_at: string | null; created_at: string } | undefined
  if (!row || row.is_starred || row.acuity_level_id != null || row.archived_at || row.deleted_at) return false
  const marks = COMPUTED_TYPES.map(() => '?').join(', ')
  const typed = db.prepare(`SELECT c.value, col.column_type, col.config, col.default_value FROM cells c JOIN columns col ON col.id = c.column_id
    WHERE c.row_id = ? AND TRIM(COALESCE(c.value, '')) != '' AND col.column_type NOT IN (${marks})`).all(rowId, ...COMPUTED_TYPES) as
    Array<{ value: string; column_type: string; config: string | null; default_value: string | null }>
  // A value it started with ("Start new … with") isn't something put in it
  const addedOn = localDateString(parseDbTimestamp(row.created_at))
  if (typed.some(c => !isStartingValue(c, c.value, addedOn))) return false
  if (db.prepare("SELECT 1 FROM case_log WHERE row_id = ? AND COALESCE(log_type, '') != 'system' LIMIT 1").get(rowId)) return false
  if (db.prepare("SELECT 1 FROM scrap_notes WHERE row_id = ? AND TRIM(COALESCE(content, '')) NOT IN ('', '<p></p>') LIMIT 1").get(rowId)) return false
  return recordReferences(db).every(({ table, column }) =>
    !db.prepare(`SELECT 1 FROM ${quoteId(table)} WHERE ${quoteId(column)} = ? LIMIT 1`).get(rowId))
}
