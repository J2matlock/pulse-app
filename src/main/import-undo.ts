/**
 * "Undo this import": main keeps what each list's last import made (in memory,
 * forgotten when the database closes) and undoes only that, whatever ids the
 * request names. Everything goes to the Trash rather than away for good, so
 * the imported records, the columns made for them and the records "Add the
 * missing ones" made can all be restored.
 */
import { getDb, invalidateGridStmtCache } from './database'
import { invalidateColumnCache } from './column-cache'
import { TrashError, restoreColumn, trashColumn } from './list-trash'
import { keepSamplesUntouched } from './sample-marks'
import { refreshDisplayNames } from './display-names'
import { canNameRecords } from '../shared/types'
import { putBackLinks, removeLink } from './links'
import type { LinkRef } from '../shared/links'

/** Both batches returned to the wizard must fit in one Undo request. */
export const MAX_IMPORT_ROWS = 50_000
export const MAX_IMPORT_COLUMNS = 200

export interface ImportUndoRecord {
  gridId: number
  newRowIds: number[]
  createdColumnIds: number[]
  /** Records "Add the missing ones" made, in any list (the import's own when it links to itself) */
  createdLinkedRowIds: number[]
  /** Existing columns whose choices (and Board lanes) the import added to: put back unless changed since */
  configs: Array<{ columnId: number; before: string | null; after: string }>
  /** The list's name format, when putting first and last names together set it */
  displayFormat?: { before: string | null; after: string }
  /** Links the import's own replaced where a record holds only one, in the order it made them */
  replacedLinks?: Array<{ added: LinkRef; removed: LinkRef[] }>
  /** An empty list's own name column the import set aside for one of its columns: its Trash entry, the column that took over and its width before */
  nameColumn?: { deletedId: number; standInId: number; standInWidth: number | null }
}

export class ImportUndoError extends Error {}

const lastImports = new Map<number, ImportUndoRecord>()
/** The connection the records belong to: a lock, a restore or another database opens a new one, and they're forgotten */
let recordsDb: unknown = null

export function clearImportUndo(): void {
  lastImports.clear()
  recordsDb = null
}

function forFreshConnection(): void {
  const db = getDb()
  if (db !== recordsDb) { lastImports.clear(); recordsDb = db }
}

/** Remember what an import made, replacing the list's earlier one */
export function rememberImport(rec: ImportUndoRecord): void {
  forFreshConnection()
  lastImports.set(rec.gridId, rec)
}

export interface ImportUndoResult { moved: number; deletedColumns?: number; deletedLinkedRows?: number; linksPutBack?: number }

/**
 * Undo the list's last import. Only what that import made is touched; ids in
 * the request that it didn't make are ignored. One transaction; afterwards the
 * import can't be undone again.
 */
export function undoImport(gridId: number, rowIds: number[], extra?: { createdColumnIds?: number[]; createdLinkedRowIds?: number[] }): ImportUndoResult {
  forFreshConnection()
  const rec = lastImports.get(gridId)
  if (!rec) throw new ImportUndoError("This import can't be undone any more. Pulse was locked or closed since, or it was already undone.")
  const named = (ids: number[] | undefined, made: number[]) => {
    const asked = new Set(ids ?? [])
    return made.filter(id => asked.has(id))
  }
  const rows = named(rowIds, rec.newRowIds)
  // The wizard names created columns from the summary when the result had none listed
  const colIds = named(extra?.createdColumnIds, rec.createdColumnIds)
  const linkedRowIds = named(extra?.createdLinkedRowIds, rec.createdLinkedRowIds)
  // A delayed Undo from a previous import must neither roll back the newer
  // import's settings nor consume its one chance to undo.
  if (!rows.length && !colIds.length && !linkedRowIds.length) {
    throw new ImportUndoError("Only the most recent import here can be undone.")
  }

  const db = getDb()
  let moved = 0
  let deletedColumns = 0
  let deletedLinkedRows = 0
  let linksPutBack = 0
  let restoredNameColumn = false
  db.transaction(() => {
    const trash = db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND grid_id = ? AND deleted_at IS NULL")
    for (const id of rows) moved += trash.run(id, gridId).changes
    const trashAnywhere = db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND deleted_at IS NULL")
    for (const id of linkedRowIds) deletedLinkedRows += trashAnywhere.run(id).changes

    // Links the import replaced where a record holds only one come back: the import's link from a
    // record now in the Trash gives up the place first. Newest first, so a link the import replaced
    // twice ends as it was before; a link someone made since is never replaced (putBackLinks).
    // Amounts a form carried over them follow (form-carry.ts).
    const undone = new Set([...rows, ...linkedRowIds])
    const made = new Set([...rec.newRowIds, ...rec.createdLinkedRowIds])
    for (const r of [...(rec.replacedLinks ?? [])].reverse()) {
      if (!undone.has(r.added.fromRowId) && !undone.has(r.added.toRowId)) continue
      removeLink(r.added.typeId, r.added.fromRowId, r.added.toRowId, { quiet: true })
      linksPutBack += putBackLinks(r.removed.filter(l => !made.has(l.fromRowId) && !made.has(l.toRowId)))
    }

    // The list's own name column the import set aside comes back first, with the same id (forms,
    // letters and views point at it), and takes the name role back from the column that stood in
    const aside = rec.nameColumn
    if (aside && db.prepare('SELECT 1 FROM deleted_columns WHERE id = ? AND grid_id = ?').get(aside.deletedId, gridId)) {
      try {
        invalidateColumnCache(restoreColumn(aside.deletedId).columnId)
        restoredNameColumn = true
      } catch (err) {
        if (!(err instanceof TrashError)) throw err
      }
      db.prepare('UPDATE columns SET width = ? WHERE id = ? AND is_name_column = 0').run(aside.standInWidth, aside.standInId)
    }

    // Columns go to the column Trash with their values, as a deleted column does
    keepSamplesUntouched(db, gridId, () => {
      const colOf = db.prepare('SELECT id, is_name_column FROM columns WHERE id = ? AND grid_id = ?')
      const leaving = new Set(colIds)
      for (const colId of colIds) {
        const col = colOf.get(colId, gridId) as { id: number; is_name_column: number } | undefined
        if (!col) continue
        let standInId: number | null | undefined
        if (col.is_name_column === 1) {
          const others = (db.prepare('SELECT id, column_type FROM columns WHERE grid_id = ? ORDER BY position, id').all(gridId) as Array<{ id: number; column_type: string }>)
            .filter(c => !leaving.has(c.id))
          if (others.length === 0) {
            standInId = Number(db.prepare("INSERT INTO columns (grid_id, name, column_type, position, is_name_column, is_identifier, width) VALUES (?, 'Name', 'text', 0, 1, 1, 200)").run(gridId).lastInsertRowid)
          } else {
            // As deleting a name column: one that can name a record takes over, never a checkbox or notes
            const other = others.find(c => canNameRecords(c.column_type))
            if (other) db.prepare('UPDATE columns SET is_name_column = 1 WHERE id = ?').run(other.id)
            standInId = other?.id ?? null
          }
        }
        trashColumn(colId, { standInId })
        db.prepare('DELETE FROM columns WHERE id = ?').run(colId)
        deletedColumns++
      }
    })

    // Choices and Board lanes it added, unless someone changed the column since
    const configNow = db.prepare('SELECT config FROM columns WHERE id = ?')
    const putBack = db.prepare('UPDATE columns SET config = ? WHERE id = ?')
    for (const c of rec.configs) {
      if ((configNow.get(c.columnId) as { config: string | null } | undefined)?.config === c.after) putBack.run(c.before, c.columnId)
    }
    if (rec.displayFormat) {
      db.prepare('UPDATE grids SET display_format = ? WHERE id = ? AND display_format = ?').run(rec.displayFormat.before, gridId, rec.displayFormat.after)
    }
    if (deletedColumns > 0 || restoredNameColumn || rec.displayFormat) refreshDisplayNames(gridId)
  })()
  lastImports.delete(gridId)
  for (const colId of [...colIds, ...rec.configs.map(c => c.columnId)]) invalidateColumnCache(colId)
  if (deletedColumns > 0 || restoredNameColumn) invalidateGridStmtCache()
  return { moved, ...(deletedColumns > 0 ? { deletedColumns } : {}), ...(deletedLinkedRows > 0 ? { deletedLinkedRows } : {}), ...(linksPutBack > 0 ? { linksPutBack } : {}) }
}
