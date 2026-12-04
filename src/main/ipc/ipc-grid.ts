/**
 * ipc-grid.ts — GRID_*, COLUMN_*, SORT_* IPC handlers
 */

import { textLength } from '../../shared/textLength'
import { z } from 'zod'
import { IPC } from '../../shared/ipc-channels'
import { ok, fail, buildSafeSetClause, validId, logNonFatal } from './ipc-utils'
import { handlersFor, idArg, idListArg, textArg } from './ipc-define'
import { getDb, buildGridQuery, cachedStmt, invalidateGridStmtCache } from '../database'
import { gridWorkedOut, workedOutKey } from '../worked-out'
import { linkColumnSpecs, linkSpecKey } from '../../shared/links'
import { fileCountColumnIds } from '../../shared/attachments'
import type { Column, Grid, GridRow } from '../../shared/types'
import { VALID_COLUMN_TYPES, canNameRecords } from '../../shared/types'
import { columnDependents } from '../column-usage'
import { trashColumn, listDeletedColumns, restoreColumn, purgeDeletedColumn, trashList, listDeletedLists, restoreList, purgeList, TrashError } from '../list-trash'
import { optionUsage, optionUsageInTrash, saveColumnOptions, OptionsError } from '../column-options'
import { previewTypeChange, changeColumnType, undoColumnTypeChange, ColumnTypeError, type TypeChangeSnapshot } from '../column-type'
import { invalidateColumnCache } from './ipc-cell'
import { afterColumnRenamed, hasDisplayFormat, isLastNameColumnName, refreshDisplayNames } from '../display-names'
import { numberExistingRows } from '../auto-number'
import { keepSamplesUntouched } from '../sample-marks'
import { word } from '../vocab'
import { DEFAULT_AUTO_NUMBER } from '../../shared/autoNumber'
import { liveGrid } from '../../shared/liveRecords'
import { isWorkedOutType } from '../../shared/workedOut'
import { canBeRequired, withRequired } from '../../shared/requiredFields'
import { checkWorkedOutConfig, workedOutInfo, workedOutSources, WorkedOutError } from '../worked-out-setup'
import { followRenames } from '../rename-follow'
import { descriptionSchema, defaultSchema, defaultProblem } from '../../shared/columnDefault'

// ── IPC payload size limits ────────────────────────────────────────────────
const MAX_REORDER_GRIDS = 500
const MAX_REORDER_COLUMNS = 500

/**
 * Resolves visible/hidden columns for a grid and builds the pivot query result.
 * Computed columns (age_from_dob, calculated_days) reference a source column by ID.
 * Even if that source column is hidden, its values must be included in the pivot
 * query so the renderer can compute the derived value.
 */
function resolveGridColumns(gridId: number, showArchived: boolean): {
  columns: Column[]
  hiddenColumns: Column[]
  rows: GridRow[]
  acuityLevels: unknown[]
} {
  const allColumns = cachedStmt('grid_columns', 'SELECT * FROM columns WHERE grid_id = ? ORDER BY position')
    .all(gridId) as Column[]

  const columns = allColumns.filter(c => c.is_visible !== 0)
  const hiddenColumns = allColumns.filter(c => c.is_visible === 0)

  const neededSourceIds = new Set<number>()
  for (const col of columns) {
    if (col.column_type === 'age_from_dob' || col.column_type === 'calculated_days') {
      try {
        const cfg = JSON.parse(col.config || '{}') as { source_column_id?: number }
        if (cfg.source_column_id) neededSourceIds.add(cfg.source_column_id)
      } catch (err) { logNonFatal('ipc-grid', `Malformed column config for column ${col.id}`, err) }
    }
  }

  // Include ALL columns in the pivot query (not just visible ones)
  // so that ProfileView's GridDataSummary can show data from hidden columns.
  const queryColumnIds = allColumns.map(c => c.id)
  // Cache key includes actual column IDs (not just count) since different grids
  // with the same column count produce different SQL shapes.
  const links = linkColumnSpecs(allColumns)
  const fileCounts = fileCountColumnIds(allColumns)
  // Summaries and calculations are worked out in the same query (worked-out.ts)
  const workedOut = gridWorkedOut(getDb(), allColumns, gridId)
  const pivotKey = `pivot_${queryColumnIds.join('_')}_${showArchived ? 'a' : 'i'}_${linkSpecKey(links)}_${fileCounts.join('_')}_${workedOutKey(workedOut)}`
  const rows = queryColumnIds.length > 0
    ? cachedStmt(pivotKey, buildGridQuery(queryColumnIds, showArchived, links, fileCounts, workedOut)).all(gridId) as GridRow[]
    : []

  const acuityLevels = cachedStmt('grid_acuity', 'SELECT * FROM acuity_levels WHERE grid_id = ? ORDER BY position')
    .all(gridId)

  return { columns, hiddenColumns, rows, acuityLevels }
}

const define = handlersFor('ipc-grid')

/** A letter's placeholder can't hold { or }: a column or link named with them could never be filled in */
const BRACES = /[{}]/
const BRACES_IN_COLUMN_NAME = "A column's name can't have { or } in it, because letters use them around placeholders. Try ( ) instead."

export function registerGridHandlers(): void {
  // ── Grids ─────────────────────────────────────────────────────────────────
  define(IPC.GRID_GET_ALL, [], () => {
    const grids = cachedStmt('grid_get_all_v2', `
      SELECT id, name, description, created_at, updated_at, sort_config,
             filter_config, column_order, frozen_columns, row_height,
             show_gridlines, show_row_numbers, show_alternating_rows,
             position, is_active, acuity_enabled, record_kind, display_format
      FROM grids WHERE ${liveGrid('')} ORDER BY position, id
    `).all() as Grid[]
    return ok(grids)
  })

  define(IPC.GRID_GET, [idArg(), z.custom<boolean | undefined>()], (gridId, showArchived = false) => {
    const grid = cachedStmt('grid_by_id', 'SELECT * FROM grids WHERE id = ?').get(gridId) as Grid | undefined
    if (!grid) return fail(`That ${word('list')} no longer exists. It may have been deleted.`)

    const { columns, hiddenColumns, rows, acuityLevels } = resolveGridColumns(gridId, showArchived)
    const sampleRows: Record<number, number> = {}
    for (const s of cachedStmt('grid_sample_rows', 'SELECT s.row_id, s.asked FROM sample_rows s JOIN rows r ON r.id = s.row_id WHERE r.grid_id = ?')
      .all(gridId) as Array<{ row_id: number; asked: number }>) sampleRows[s.row_id] = s.asked

    return ok({ grid, columns, hiddenColumns, rows, acuityLevels, sampleRows })
  })

  define(IPC.GRID_GET_FULL, [idArg(), z.custom<boolean | undefined>()], (gridId, showArchived = false) => {
    const grid = cachedStmt('grid_by_id', 'SELECT * FROM grids WHERE id = ?').get(gridId) as import('../../shared/types').Grid | undefined
    if (!grid) return fail(`That ${word('list')} no longer exists. It may have been deleted.`)

    const { columns, hiddenColumns, rows, acuityLevels } = resolveGridColumns(gridId, showArchived)

    // Cell formats
    const cellFormats = cachedStmt('cell_format_get_for_grid', `
      SELECT cf.row_id, cf.column_id, cf.rules
      FROM cell_formats cf
      JOIN rows r ON r.id = cf.row_id
      WHERE r.grid_id = ?
    `).all(gridId) as { row_id: number; column_id: number; rules: string }[]

    // Row tags map
    const tagRows = cachedStmt('grid_row_tags', `
      SELECT rt.row_id, t.name
      FROM row_tags rt
      JOIN tags t ON t.id = rt.tag_id
      JOIN rows r ON r.id = rt.row_id
      WHERE r.grid_id = ?
      ORDER BY rt.row_id, t.name
    `).all(gridId) as { row_id: number; name: string }[]
    const rowTagsMap: Record<number, string[]> = {}
    for (const r of tagRows) {
      if (!rowTagsMap[r.row_id]) rowTagsMap[r.row_id] = []
      rowTagsMap[r.row_id]!.push(r.name)
    }

    // Saved views
    const savedViews = cachedStmt('saved_views_by_grid', 'SELECT * FROM saved_views WHERE grid_id = ? ORDER BY name ASC').all(gridId)

    // Per-list settings bundled into GRID_GET_FULL to avoid sequential renderer IPC waterfalls on sheet switch
    const settingStmt = cachedStmt('grid_setting_by_key', 'SELECT value FROM settings WHERE key = ?')
    const customGroups = (settingStmt.get(`custom_groups_${gridId}`) as { value: string } | undefined)?.value ?? null
    const tagsColSetting = (settingStmt.get(`grid_tags_column_${gridId}`) as { value: string } | undefined)?.value ?? null
    const viewModeSetting = (settingStmt.get(`grid_view_mode_${gridId}`) as { value: string } | undefined)?.value ?? null

    // Made-up sample entries, so the list can mark them (audit 2.6)
    const sampleRows: Record<number, number> = {}
    for (const s of cachedStmt('grid_sample_rows', 'SELECT s.row_id, s.asked FROM sample_rows s JOIN rows r ON r.id = s.row_id WHERE r.grid_id = ?')
      .all(gridId) as Array<{ row_id: number; asked: number }>) sampleRows[s.row_id] = s.asked

    // How each summary and calculated column is worked out, for hover and the header's warning
    const workedOut = [...columns, ...hiddenColumns].some(c => isWorkedOutType(c.column_type)) ? workedOutInfo(gridId) : undefined

    return ok({
      grid, columns, hiddenColumns, rows, acuityLevels, cellFormats, rowTagsMap, savedViews,
      customGroups, tagsColSetting, viewModeSetting, sampleRows, ...(workedOut ? { workedOut } : {}),
    })
  })

  define(IPC.GRID_CREATE, [textArg('Invalid grid name', { max: 200, notBlank: true })], (name) => {
    const db = getDb()
    const doCreate = db.transaction(() => {
      const result = db.prepare(`
        INSERT INTO grids (name, created_at, updated_at)
        VALUES (?, datetime('now'), datetime('now'))
      `).run(name)

      const gridId = result.lastInsertRowid as number

      // Create a default "Name" column
      db.prepare(`
        INSERT INTO columns (grid_id, name, column_type, position, is_name_column, is_identifier, width)
        VALUES (?, 'Name', 'text', 0, 1, 1, 200)
      `).run(gridId)

      return gridId
    })
    return ok(doCreate())
  }, { write: true })

  define(IPC.GRID_UPDATE, [idArg(), z.custom<Partial<Grid>>()], (gridId, updates) => {
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) return fail('Invalid payload')
    // grids.filter_config is left as it is: nothing reads it (a list's filter on screen lives in the window,
    // saved ones in saved_filters), so it isn't written either
    const stringFields = ['sort_config', 'column_order', 'name', 'description'] as const
    for (const field of stringFields) {
      const val = (updates as Record<string, unknown>)[field]
      if (val !== undefined && typeof val === 'string' && val.length > 500_000) return fail(`${field} value too large`)
    }
    const allowed = ['name', 'description', 'sort_config',
      'column_order', 'frozen_columns', 'row_height', 'show_gridlines', 'show_row_numbers', 'show_alternating_rows'] as const
    const result = buildSafeSetClause(updates as Record<string, unknown>, allowed, ["updated_at = datetime('now')"])
    if (!result) return fail('No valid fields to update')

    const db = getDb()
    const before = db.prepare('SELECT name FROM grids WHERE id = ?').get(gridId) as { name: string } | undefined
    const renamed = before && typeof updates.name === 'string' && updates.name !== before.name
      ? [{ kind: 'list' as const, gridId, from: before.name, to: updates.name }] : []
    followRenames(renamed, () => db.prepare(`UPDATE grids SET ${result.setClause} WHERE id = ?`).run(...result.values, gridId))
    return ok(true)
  }, { write: true })

  define(IPC.GRID_DELETE, [idArg()], (gridId) => {
    // To the Trash for 30 days with its records; its links are kept as a copy for a restore (D1)
    try { trashList(gridId) } catch (err) { if (err instanceof TrashError) return fail(err.message); throw err }
    invalidateGridStmtCache()
    return ok(true)
  }, { write: true })

  define(IPC.GRID_REORDER, [
    idListArg('Invalid reorder payload', 'Invalid IDs in reorder payload', { max: MAX_REORDER_GRIDS }),
  ], (orderedIds) => {
    const db = getDb()
    const update = db.prepare("UPDATE grids SET position = ? WHERE id = ?")
    const run = db.transaction(() => {
      orderedIds.forEach((id, idx) => update.run(idx, id))
    })
    run()
    return ok(true)
  }, { write: true })

  // ── Columns ───────────────────────────────────────────────────────────────
  // The type's message names the type it got, so that check stays in the body
  define(IPC.COLUMN_CREATE, [
    idArg(), textArg('Invalid column name', { max: 200, notBlank: true }), z.custom<string>(),
    z.string('Invalid column settings').check(textLength({ max: 100_000 }, 'Invalid column settings')).optional(),
  ], (gridId, name, columnType, config) => {
    if (!VALID_COLUMN_TYPES.has(columnType as never)) return fail(`Invalid column type: ${columnType}`)
    if (columnType === 'link') return fail(`Use "Link to another ${word('list', {}, gridId)}" to add a link column.`)
    if (BRACES.test(name)) return fail(BRACES_IN_COLUMN_NAME)
    const db = getDb()
    // Two columns with one name can't be told apart in filters, reports or an import (B-14)
    const taken = db.prepare('SELECT name FROM columns WHERE grid_id = ? AND LOWER(TRIM(name)) = LOWER(TRIM(?))').get(gridId, name) as { name: string } | undefined
    if (taken) return fail(`There's already a column called "${taken.name}". Give the new one a different name.`)
    // A summary or calculation comes with its settings, checked before the column exists
    let startConfig = columnType === 'auto_number' ? JSON.stringify(DEFAULT_AUTO_NUMBER) : '{}'
    if (isWorkedOutType(columnType)) {
      try { startConfig = checkWorkedOutConfig(gridId, null, columnType, config) } catch (err) { if (err instanceof WorkedOutError) return fail(err.message); throw err }
    }
    const createColumn = db.transaction(() => {
      const maxPos = (db.prepare('SELECT MAX(position) as p FROM columns WHERE grid_id = ?').get(gridId) as { p: number | null }).p ?? -1
      const result = db.prepare(`
        INSERT INTO columns (grid_id, name, column_type, position, config, created_at)
        VALUES (?, ?, ?, ?, ?, datetime('now'))
      `).run(gridId, name, columnType, maxPos + 1, startConfig)
      return Number(result.lastInsertRowid)
    })
    const lastId = createColumn()
    invalidateGridStmtCache()
    return ok(lastId)
  }, { write: true })

  define(IPC.COLUMN_UPDATE, [idArg(), z.custom<Partial<Column>>()], (columnId, updates) => {
    if ((updates as Record<string, unknown>)['config'] !== undefined) {
      const cfg = (updates as Record<string, unknown>)['config']
      if (typeof cfg === 'string' && cfg.length > 100_000) return fail('Config too large')
    }
    if ((updates as Record<string, unknown>)['conditional_format'] !== undefined) {
      const cf = (updates as Record<string, unknown>)['conditional_format']
      if (typeof cf === 'string' && cf.length > 100_000) return fail('Conditional format config too large')
    }
    if (updates.column_type && !VALID_COLUMN_TYPES.has(updates.column_type as never)) {
      return fail('Invalid column type')
    }
    // A link column's settings come from its link; nothing converts to or from one
    if (updates.column_type !== undefined) {
      const cur = getDb().prepare('SELECT column_type FROM columns WHERE id = ?').get(columnId) as { column_type: string } | undefined
      if ((updates.column_type === 'link') !== (cur?.column_type === 'link') && cur) return fail('Link columns can\'t be changed to another type, or made from one.')
      if ((updates.column_type === 'file_count') !== (cur?.column_type === 'file_count') && cur) return fail('A Files column can\'t be changed to another type, or made from one. Add a new column instead.')
      if (cur && updates.column_type !== cur.column_type && (isWorkedOutType(updates.column_type) || isWorkedOutType(cur.column_type))) return fail('A summary or calculated column can\'t be changed to another type, or made from one. Add a new column instead.')
    }
    // A summary's or calculation's settings are checked (and put in their stored form) before they're saved
    if (typeof updates.config === 'string') {
      const cur = getDb().prepare('SELECT grid_id, column_type FROM columns WHERE id = ?').get(columnId) as { grid_id: number; column_type: string } | undefined
      if (cur && isWorkedOutType(cur.column_type)) {
        try { updates = { ...updates, config: checkWorkedOutConfig(cur.grid_id, columnId, cur.column_type, updates.config) } } catch (err) { if (err instanceof WorkedOutError) return fail(err.message); throw err }
      }
    }
    // Existing values wouldn't be in sequence; numbering starts with a new column
    if (updates.column_type === 'auto_number') {
      const cur = getDb().prepare('SELECT column_type FROM columns WHERE id = ?').get(columnId) as { column_type: string } | undefined
      if (cur && cur.column_type !== 'auto_number') return fail('To number each one automatically, add a new auto-number column.')
    }
    // "Must be filled in" is the settings' `required` (shared/requiredFields.ts): never on a type that
    // can't be missing; is_required is only a copy the database keeps in step (migration 054), so it isn't set directly
    if (typeof updates.config === 'string' && updates.config.includes('"required"')) {
      const type = updates.column_type ?? (getDb().prepare('SELECT column_type FROM columns WHERE id = ?').get(columnId) as { column_type: string } | undefined)?.column_type
      if (type && !canBeRequired(type)) updates = { ...updates, config: withRequired(updates.config, type, false) }
    }
    // "What this column is for" and "Start new … with": plain text of a sensible length, blank kept as none,
    // and a default only where new records can start with one, as a good value for the column
    if (updates.description !== undefined) {
      if (updates.description !== null && !descriptionSchema.safeParse(updates.description).success) return fail('Keep the description under 500 characters.')
      updates = { ...updates, description: updates.description?.trim() || null }
    }
    if (updates.default_value !== undefined) {
      if (updates.default_value !== null && !defaultSchema.safeParse(updates.default_value).success) return fail('Keep the starting value under 200 characters.')
      const v = updates.default_value?.trim() || null
      if (v !== null) {
        const cur = getDb().prepare('SELECT name, column_type, config FROM columns WHERE id = ?').get(columnId) as { name: string; column_type: string; config: string | null } | undefined
        if (!cur) return fail('Column not found')
        const problem = defaultProblem({ ...cur, column_type: updates.column_type ?? cur.column_type, config: typeof updates.config === 'string' ? updates.config : cur.config, default_value: v }, v)
        if (problem) return fail(problem)
      }
      updates = { ...updates, default_value: v }
    }
    const allowed = ['name', 'column_type', 'width', 'position', 'is_visible',
      'is_identifier', 'default_value', 'description', 'config', 'conditional_format'] as const
    const result = buildSafeSetClause(updates as Record<string, unknown>, allowed)
    if (!result) return fail('No valid fields to update')

    const db = getDb()
    const before = db.prepare('SELECT grid_id, name, is_visible FROM columns WHERE id = ?').get(columnId) as { grid_id: number; name: string; is_visible: number } | undefined
    // A name that already has them keeps working; a new one can't be given them
    if (before && typeof updates.name === 'string' && updates.name !== before.name && BRACES.test(updates.name)) return fail(BRACES_IN_COLUMN_NAME)
    // Letters and report filters that name the column by name follow it (rename-follow.ts)
    const renamed = before && typeof updates.name === 'string' && updates.name !== before.name
      ? [{ kind: 'column' as const, columnId, gridId: before.grid_id, from: before.name, to: updates.name }] : []
    followRenames(renamed, () => db.transaction(() => {
      db.prepare(`UPDATE columns SET ${result.setClause} WHERE id = ?`).run(...result.values, columnId)
      if (before && typeof updates.name === 'string' && updates.name !== before.name) afterColumnRenamed(before.grid_id, before.name, updates.name)
      // Names join a "Last name" column only while it shows: hiding or showing one renames everyone
      if (before && 'is_visible' in updates && Number(updates.is_visible) !== before.is_visible && isLastNameColumnName(before.name)) refreshDisplayNames(before.grid_id)
    })())
    invalidateColumnCache(columnId)
    return ok(true)
  }, { write: true })

  // Each entry is checked in the body, as before
  define(IPC.COLUMN_BATCH_UPDATE_VISIBILITY, [
    z.array(z.custom<{ columnId: number; isVisible: 0 | 1 }>(), 'Invalid visibility payload').min(1, 'Invalid visibility payload').max(500, 'Invalid visibility payload'),
  ], (updates) => {
    if (!updates.every(u => Number.isInteger(u.columnId) && u.columnId > 0 && (u.isVisible === 0 || u.isVisible === 1))) {
      return fail('Invalid visibility entry — each must have integer columnId and isVisible 0|1')
    }
    const db = getDb()
    const stmt = cachedStmt('col_batch_vis', 'UPDATE columns SET is_visible = ? WHERE id = ?')
    const colOf = db.prepare('SELECT grid_id, name, is_visible FROM columns WHERE id = ?')
    const run = db.transaction(() => {
      const renamed = new Set<number>()
      for (const u of updates) {
        const c = colOf.get(u.columnId) as { grid_id: number; name: string; is_visible: number } | undefined
        stmt.run(u.isVisible, u.columnId)
        if (c && c.is_visible !== u.isVisible && isLastNameColumnName(c.name)) renamed.add(c.grid_id)
      }
      // A "Last name" column shown or hidden changes everyone's name
      for (const gridId of renamed) refreshDisplayNames(gridId)
    })
    run()
    return ok(true)
  }, { write: true })

  // Each entry is checked in the body, as before
  define(IPC.COLUMN_BATCH_UPDATE_WIDTHS, [
    z.array(z.custom<{ columnId: number; width: number }>(), 'Invalid width update payload').min(1, 'Invalid width update payload').max(500, 'Invalid width update payload'),
  ], (updates) => {
    if (!updates.every(u => Number.isInteger(u.columnId) && u.columnId > 0 && typeof u.width === 'number' && u.width > 0)) {
      return fail('Invalid width entry — each must have integer columnId and positive width')
    }
    if (updates.some(u => u.width > 2000)) {
      return fail("A column can't be wider than 2,000 pixels.")
    }
    const db = getDb()
    const stmt = cachedStmt('col_batch_width', 'UPDATE columns SET width = ? WHERE id = ?')
    const run = db.transaction(() => {
      for (const u of updates) {
        stmt.run(Math.round(u.width), u.columnId)
      }
    })
    run()
    return ok(true)
  }, { write: true })

  define(IPC.COLUMN_DELETE, [idArg()], (columnId) => {
    const db = getDb()
    const col = db.prepare('SELECT id, grid_id, name, is_name_column FROM columns WHERE id = ?').get(columnId) as
      { id: number; grid_id: number; name: string; is_name_column: number } | undefined
    if (!col) return fail('Column not found')

    let deletedId = 0
    const doDelete = db.transaction(() => {
      let standInId: number | null | undefined
      if (col.is_name_column === 1) {
        const others = db.prepare('SELECT id, column_type FROM columns WHERE grid_id = ? AND id != ? ORDER BY (column_type = \'text\') DESC, position')
          .all(col.grid_id, columnId) as Array<{ id: number; column_type: string }>
        if (!others.length) {
          throw new Error("A list needs at least one column, so this one can't be deleted.")
        }
        // Another column takes over naming: a text column if there is one, else the first
        // that can name records (never a checkbox, notes, deadline or link column)
        const other = others.find(o => canNameRecords(o.column_type))
        standInId = other?.id ?? null
        if (other) db.prepare('UPDATE columns SET is_name_column = 1 WHERE id = ?').run(other.id)
      }
      // A copy of it and its values waits in the Trash for 30 days (D1), then the delete cascades
      deletedId = trashColumn(columnId, { standInId })
      // Its values go with it; that isn't an edit to the list's sample entries
      keepSamplesUntouched(db, col.grid_id, () => db.prepare('DELETE FROM columns WHERE id = ?').run(columnId))
      // Names elsewhere (dashboard, search, links) come from rows.display_name, which no trigger updates here
      if (col.is_name_column === 1 || hasDisplayFormat(col.grid_id) || isLastNameColumnName(col.name)) refreshDisplayNames(col.grid_id)
    })
    doDelete()
    invalidateGridStmtCache()
    invalidateColumnCache(columnId)
    return ok({ deletedId })
  }, { write: true })

  // The Trash for columns and lists (audit 5.2, D1)
  define(IPC.COLUMN_DELETED_LIST, [idArg()], (gridId) => {
    return ok(listDeletedColumns(gridId))
  })

  define(IPC.COLUMN_RESTORE, [idArg()], (deletedId) => {
    try {
      const res = restoreColumn(deletedId)
      invalidateGridStmtCache()
      invalidateColumnCache(res.columnId)
      return ok(res)
    } catch (err) { if (err instanceof TrashError) return fail(err.message); throw err }
  }, { write: true })

  define(IPC.COLUMN_PURGE, [idArg()], (deletedId) => {
    purgeDeletedColumn(deletedId)
    return ok(true as const)
  }, { write: true })

  define(IPC.GRID_DELETED_LIST, [], () => ok(listDeletedLists()))

  define(IPC.GRID_RESTORE, [idArg()], (gridId) => {
    try { restoreList(gridId) } catch (err) { if (err instanceof TrashError) return fail(err.message); throw err }
    invalidateGridStmtCache()
    return ok(true as const)
  }, { write: true })

  define(IPC.GRID_PURGE, [idArg()], (gridId) => {
    if (!purgeList(gridId)) return fail(`That ${word('list')} isn't in the Trash.`)
    invalidateGridStmtCache()
    return ok(true as const)
  }, { write: true })

  // What a summary column can use: the links from this list and the other lists' columns
  define(IPC.COLUMN_WORKED_OUT_SOURCES, [idArg()], (gridId) => ok(workedOutSources(gridId)))

  // The summaries and calculations alone, in one query, after an edit changed something they use
  define(IPC.GRID_WORKED_OUT_VALUES, [idArg(), z.custom<boolean | undefined>()], (gridId, showArchived = false) => {
    const db = getDb()
    const cols = db.prepare('SELECT id, grid_id, name, column_type, config FROM columns WHERE grid_id = ?').all(gridId) as Array<{ id: number; grid_id: number; name: string; column_type: string; config: string | null }>
    const workedOut = gridWorkedOut(db, cols, gridId)
    if (workedOut.length === 0) return ok([])
    return ok(db.prepare(buildGridQuery(workedOut.map(w => w.columnId), showArchived === true, [], [], workedOut)).all(gridId) as Array<Record<string, unknown>>)
  })

  // Everything that points at this column, for the delete dialog (audit 1.8)
  define(IPC.COLUMN_DEPENDENTS, [idArg()], (columnId) => {
    return ok(columnDependents(columnId))
  })

  // "Use as name": this column names the list's records everywhere
  define(IPC.COLUMN_SET_NAME, [idArg()], (columnId) => {
    const db = getDb()
    const col = db.prepare('SELECT id, grid_id, column_type FROM columns WHERE id = ?').get(columnId) as { id: number; grid_id: number; column_type: string } | undefined
    if (!col) return fail('Column not found')
    if (!canNameRecords(col.column_type)) return fail("This kind of column can't be used as the name.")
    const prev = db.prepare('SELECT id FROM columns WHERE grid_id = ? AND is_name_column = 1').get(col.grid_id) as { id: number } | undefined
    db.transaction(() => {
      db.prepare('UPDATE columns SET is_name_column = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE grid_id = ?').run(columnId, col.grid_id)
      refreshDisplayNames(col.grid_id)
    })()
    invalidateGridStmtCache()
    return ok({ previousId: prev?.id ?? null })
  }, { write: true })

  // Change a column's type (G-19): how many values fit, then convert them; undo puts everything back
  define(IPC.COLUMN_TYPE_PREVIEW, [idArg(), z.string('Invalid ID')], (columnId, to) => {
    try { return ok(previewTypeChange(columnId, to)) } catch (err) { if (err instanceof ColumnTypeError) return fail(err.message); throw err }
  })

  define(IPC.COLUMN_CHANGE_TYPE, [idArg(), z.string('Invalid ID')], (columnId, to) => {
    try {
      const snap = changeColumnType(columnId, to)
      invalidateColumnCache(columnId)
      invalidateGridStmtCache()
      return ok(snap)
    } catch (err) { if (err instanceof ColumnTypeError) return fail(err.message); throw err }
  }, { write: true })

  // The snapshot is checked in the body (every failure answers 'Invalid ID'), as before
  define(IPC.COLUMN_CHANGE_TYPE_UNDO, [idArg(), z.custom<TypeChangeSnapshot>()], (columnId, snap) => {
    if (!snap || typeof snap.previousType !== 'string' || !Array.isArray(snap.changed) || snap.changed.length > 100_000) return fail('Invalid ID')
    if (!snap.changed.every(c => validId(c.rowId) && typeof c.old === 'string')) return fail('Invalid ID')
    if (snap.previousConfig !== null && typeof snap.previousConfig !== 'string') return fail('Invalid ID')
    try {
      undoColumnTypeChange(columnId, snap)
      invalidateColumnCache(columnId)
      invalidateGridStmtCache()
      return ok(true as const)
    } catch (err) { if (err instanceof ColumnTypeError) return fail(err.message); throw err }
  }, { write: true })

  // How many records use each choice (those in the Trash too, and how many of them are), for the options editor (G-36)
  define(IPC.COLUMN_OPTION_USAGE, [idArg()], (columnId) => {
    return ok({ counts: optionUsage(columnId), trashed: optionUsageInTrash(columnId) })
  })

  // Save a status or dropdown column's choices; renamed ones can carry their records along (G-02, G-36)
  define(IPC.COLUMN_SET_OPTIONS, [
    idArg(), z.custom<{ options: string[]; renames?: Record<string, string>; updateRecords?: boolean }>(),
  ], (columnId, change) => {
    if (!change || !Array.isArray(change.options)) return fail('Choose the options first.')
    if (change.renames !== undefined && (typeof change.renames !== 'object' || change.renames === null)) return fail('Invalid rename list')
    try {
      // Rules, forms, reports, filters and letters that hold a renamed choice (or stage) follow it
      const col = getDb().prepare('SELECT grid_id FROM columns WHERE id = ?').get(columnId) as { grid_id: number } | undefined
      const options = change.options.map(o => typeof o === 'string' ? o.trim() : '')
      // Records left on the old choice ("Also change N records" unticked) keep matching the
      // rules, filters and colour rules that name it, so those follow only a choice nobody holds
      const usage = change.updateRecords === true ? null : optionUsage(columnId)
      const renamed = col ? Object.entries(change.renames ?? {})
        .filter((e): e is [string, string] => typeof e[1] === 'string' && e[0] !== e[1] && options.includes(e[1]))
        .filter(([from]) => !usage || (usage[from] ?? 0) === 0)
        .map(([from, to]) => ({ kind: 'choice' as const, columnId, gridId: col.grid_id, from, to })) : []
      const res = followRenames(renamed, () => saveColumnOptions(columnId, change))
      invalidateColumnCache(columnId)
      return ok(res)
    } catch (err) {
      if (err instanceof OptionsError) return fail(err.message)
      throw err
    }
  }, { write: true })

  // After adding an auto-number column: give the records already in the list a number
  define(IPC.COLUMN_NUMBER_EXISTING, [idArg()], (columnId) => {
    const isAuto = getDb().prepare("SELECT 1 FROM columns WHERE id = ? AND column_type = 'auto_number'").get(columnId)
    if (!isAuto) return fail("That column doesn't number automatically.")
    return ok({ numbered: numberExistingRows(columnId) })
  }, { write: true })

  define(IPC.COLUMN_REORDER, [
    idArg(), idListArg('Invalid reorder payload', 'Invalid IDs in reorder payload', { max: MAX_REORDER_COLUMNS }),
  ], (gridId, orderedIds) => {
    const db = getDb()
    // The table sends only the columns it shows. Columns left out (hidden ones) keep
    // their slots, and the sent ones fill the other slots in the new order, so every
    // column of the list gets its own position and a hidden one shown again comes
    // back where it was.
    const current = (db.prepare('SELECT id FROM columns WHERE grid_id = ? ORDER BY position, id').all(gridId) as Array<{ id: number }>).map(c => c.id)
    const sent = new Set(orderedIds)
    const queue = orderedIds.filter(id => current.includes(id))
    const full = current.map(id => sent.has(id) ? queue.shift()! : id)
    const stmt = cachedStmt('col_reorder', 'UPDATE columns SET position = ? WHERE id = ? AND grid_id = ?')
    const reorder = db.transaction(() => {
      for (let i = 0; i < full.length; i++) {
        stmt.run(i, full[i], gridId)
      }
    })
    reorder()
    return ok(true)
  }, { write: true })

  // ── Sort & Filter ─────────────────────────────────────────────────────────
  // Each sort entry is checked in the body, as before
  define(IPC.SORT_UPDATE, [idArg(), z.array(z.unknown(), 'Sort config must be an array or null').nullable()], (gridId, sortConfig) => {
    if (Array.isArray(sortConfig)) {
      for (const item of sortConfig) {
        if (typeof item !== 'object' || item === null) return fail('Invalid sort config')
        if (!validId((item as Record<string, unknown>).columnId)) return fail('Invalid sort column')
        const dir = (item as Record<string, unknown>).direction
        if (dir !== 'asc' && dir !== 'desc') return fail('Invalid sort direction')
      }
    }
    getDb().prepare("UPDATE grids SET sort_config = ? WHERE id = ?")
      .run(JSON.stringify(sortConfig ?? []), gridId)
    return ok(true)
  }, { write: true })

}
