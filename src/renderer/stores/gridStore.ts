import { isWorkedOutType } from '../../shared/workedOut'
import { create } from 'zustand'
import type { Grid, GridRow, SortConfig, CellFormatRule, CustomGroupDef, ColumnFilter } from '../../shared/types'
import { ROW_TAG_COLUMN_ID, ANY_DEADLINE_COLUMN_ID } from '../../shared/types'
import { IPC } from '../../shared/ipc-channels'
import { useUndoStore } from './undoStore'
import { wordNow } from '../utils/vocab'
import { rlog } from '../utils/rendererLogger'
import toast from 'react-hot-toast'
import { storeInvoke as invoke } from '../utils/safeInvoke'
import { createFilterSlice, viewModeKey, tagsColumnKey } from './gridFilterSlice'
import { createColumnSlice } from './gridColumnSlice'
import { createFormatSlice } from './gridFormatSlice'
import { createAcuitySlice } from './gridAcuitySlice'
import { createCustomGroupSlice } from './gridCustomGroupSlice'
import { createRowSlice } from './gridRowSlice'
import { createCellEditSlice, cellEditsSeen, clearCellCoalescing, clearCellEditMemory, withUnsavedEdits } from './gridCellEditSlice'
import type { GridState } from './gridTypes'

/** What narrows a list on screen; each list keeps its own (G-03) */
type ListView = Pick<GridState, 'activeFilters' | 'filterMode' | 'searchQuery' | 'groupByColumnId' | 'showStarredOnly'>
const DEFAULT_LIST_VIEW: ListView = { activeFilters: [], filterMode: 'and', searchQuery: '', groupByColumnId: null, showStarredOnly: false }
const _listViews = new Map<number, ListView>()
import { pulseEvents } from '../events'

export type { GridState } from './gridTypes'

export type { FilterOperator } from '../../shared/types'

// Re-export slice types for consumers that import from gridStore
export type { SavedView } from './gridFilterSlice'

// Match loadGridDeadlineContext's empty answer so a new list with no
// readings or completions doesn't immediately redraw every record.
function emptyDeadlineContext(): GridState['deadlineContext'] {
  return { meter: {}, quota: {}, progress: {}, extensions: {}, previous: {}, finished: {} }
}

/** The grid IPC payloads compared here contain only plain objects, arrays and
 * primitive values. Check every key, including removed columns and nested
 * deadline details. An unchanged timestamp alone says nothing about linked
 * values, file counts, or an optimistic edit still being saved. */
function sameGridData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) return false
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  for (const key of keys) {
    if (!Object.hasOwn(right, key) || !sameGridData(left[key], right[key])) return false
  }
  return true
}

/** Keep the table model and the Overdue count's per-record answers when a
 * fresh read agrees. A move in the returned order is a change too. */
function reconcileRows(current: GridRow[], fresh: GridRow[]): GridRow[] {
  const rows = fresh.map((row, i) => sameGridData(current[i], row) ? current[i]! : row)
  return rows.length === current.length && rows.every((row, i) => row === current[i]) ? current : rows
}

// Only the newest list-of-lists fetch may land, so a slow one from before setup can't wipe the new lists
let _gridListSeq = 0

export const useGridStore = create<GridState>((set, get) => ({
  // ── Slices ────────────────────────────────────────────────────────────
  ...createFilterSlice(set, get),
  ...createColumnSlice(set, get),
  ...createFormatSlice(set, get),
  ...createAcuitySlice(set, get),
  ...createCustomGroupSlice(set, get),
  ...createCellEditSlice(set, get),
  ...createRowSlice(set, get),

  // ── Core state ────────────────────────────────────────────────────────
  grids: [],
  gridListLoaded: false,
  activeGridId: null,
  isLoading: false,
  loadedGridId: null,
  loadError: null,
  showArchived: false,
  deadlineContext: emptyDeadlineContext(),
  refreshDeadlineContext: async () => {
    const { activeGridId: gridId, _loadVersion: version } = get()
    if (!gridId) return
    try {
      const ctx = await invoke(IPC.GRID_DEADLINE_CONTEXT, gridId)
      if (get().activeGridId !== gridId || get()._loadVersion !== version) return
      if (ctx?.meter && !sameGridData(get().deadlineContext, ctx)) set({ deadlineContext: ctx })
    } catch (err) {
      rlog.warn('GridStore', 'Could not refresh deadline context', err)
    }
  },
  refreshLinkValues: async () => {
    const gridId = get().activeGridId
    if (!gridId || !get().columns.concat(get().hiddenColumns).some(c => c.column_type === 'link')) return
    try {
      const values = await invoke(IPC.GRID_LINK_VALUES, gridId)
      if (get().activeGridId !== gridId || !Array.isArray(values)) return
      const byRow = new Map(values.map(v => [v.row_id as number, v]))
      set({ rows: get().rows.map(r => { const v = byRow.get(r.row_id); return v ? { ...r, ...v } as GridRow : r }) })
    } catch (err) {
      rlog.warn('GridStore', 'Could not refresh links', err)
    }
  },
  workedOutInfo: {},
  refreshWorkedOut: async () => {
    const { activeGridId: gridId, showArchived } = get()
    const ids = get().columns.concat(get().hiddenColumns).filter(c => isWorkedOutType(c.column_type)).map(c => `col_${c.id}`)
    if (!gridId || ids.length === 0) return
    try {
      const values = await invoke(IPC.GRID_WORKED_OUT_VALUES, gridId, showArchived)
      if (get().activeGridId !== gridId || !Array.isArray(values)) return
      const byRow = new Map(values.map(v => [v.row_id as number, v]))
      set({
        rows: get().rows.map(r => {
          const v = byRow.get(r.row_id)
          if (!v || ids.every(k => r[k as `col_${number}`] === v[k])) return r
          const next = { ...r }
          for (const k of ids) next[k as `col_${number}`] = (v[k] as string | null | undefined) ?? null
          return next
        }),
      })
    } catch (err) {
      rlog.warn('GridStore', 'Could not refresh worked-out values', err)
    }
  },
  refreshRows: async (options) => {
    const { activeGridId: gridId, _loadVersion: version, isLoading, showArchived } = get()
    if (!gridId || isLoading) return
    const editsSeen = cellEditsSeen()
    try {
      const data = await invoke(IPC.GRID_GET_FULL, gridId, showArchived)
      // A list opened or loaded meanwhile wins
      if (get()._loadVersion !== version || get().activeGridId !== gridId || !data || !Array.isArray(data.rows)) return
      const current = get()
      const fresh = withUnsavedEdits(data.rows, editsSeen)
      // At midnight even the same dates can have new colors, sort order and filter matches.
      const rows = options?.dayChanged ? fresh : reconcileRows(current.rows, fresh)
      const tags = data.rowTagsMap ?? {}
      const rowTagsMap = sameGridData(Object.fromEntries(current.rowTagsMap), tags)
        ? current.rowTagsMap
        : new Map(Object.entries(tags).map(([k, v]) => [Number(k), v]))
      const samples = data.sampleRows ?? {}
      const sampleRows = sameGridData(current.sampleRows, samples) ? current.sampleRows : samples
      if (rows !== current.rows || rowTagsMap !== current.rowTagsMap || sampleRows !== current.sampleRows) {
        set({ rows, rowTagsMap, sampleRows })
      }
      void get().refreshDeadlineContext()
      // The first tag added on a record's page brings the Tags column in (G-37), unless it was turned off
      if (!get().showTagsColumn && rowTagsMap.size > 0) {
        const tagsCol = await invoke(IPC.SETTINGS_GET, tagsColumnKey(gridId))
        if (tagsCol !== '0' && get()._loadVersion === version && get().activeGridId === gridId) set({ showTagsColumn: true })
      }
    } catch (err) {
      rlog.warn('GridStore', 'Could not refresh the list', err)
    }
  },
  frozenColumnCount: 0,

  _loadVersion: 0,

  setShowArchived: (show: boolean) => {
    set({ showArchived: show })
    const { activeGridId } = get()
    if (activeGridId) void get().loadGrid(activeGridId)
  },

  setFrozenColumnCount: (count: number) => {
    set({ frozenColumnCount: count })
    const gridId = get().activeGridId
    if (gridId) {
      void invoke(IPC.GRID_UPDATE, gridId, { frozen_columns: count })
    }
  },

  loadGridList: async () => {
    const seq = ++_gridListSeq
    try {
      const grids = await invoke(IPC.GRID_GET_ALL)
      if (seq !== _gridListSeq) return
      set({ grids, gridListLoaded: true })
    } catch (err) {
      rlog.error('GridStore', 'Failed to load grids', err)
      if (seq === _gridListSeq) set({ gridListLoaded: true })
    }
  },

  loadGrid: async (gridId: number) => {
    // The undo stack survives switching lists (L-16): every step works by row and column id and
    // reloads only the list it belongs to. It's cleared on lock, restore and sample removal.
    // A record Add just made and nobody filled goes before the list is read again: switching
    // lists, coming back after a lock, any reload while none of its cells is open (R3)
    // This call's turn is taken before anything is awaited: a list clicked while the empty
    // record is still being removed is the one that opens, not this one
    const version = get()._loadVersion + 1
    set({ _loadVersion: version })
    const fresh = get().freshRow
    if (fresh && (fresh.gridId !== gridId || !fresh.editing)) {
      await get().discardIfUntouched(fresh.rowId)
      if (get()._loadVersion !== version) return
    }
    clearCellCoalescing()
    // Another list: put this one's filters, search and grouping away and bring back that one's (G-03)
    const prevGridId = get().activeGridId
    if (prevGridId !== gridId) {
      if (prevGridId !== null) {
        const s = get()
        _listViews.set(prevGridId, { activeFilters: s.activeFilters, filterMode: s.filterMode, searchQuery: s.searchQuery, groupByColumnId: s.groupByColumnId, showStarredOnly: s.showStarredOnly })
      }
      set({ ...(_listViews.get(gridId) ?? DEFAULT_LIST_VIEW), loadedGridId: null })
    }
    set({ isLoading: true, loadError: null, activeGridId: gridId, _loadVersion: version, sortedRowIds: [], selectedRowIds: new Set<number>(), pinnedRowId: null })
    const editsSeen = cellEditsSeen()
    try {
      const showArchived = get().showArchived
      const fullData = await invoke(IPC.GRID_GET_FULL, gridId, showArchived)
      // Discard stale response if another loadGrid was called while awaiting
      if (get()._loadVersion !== version) return
      const { grid, columns, hiddenColumns, rows, acuityLevels } = fullData
      let sortConfig: SortConfig[] = []
      try {
        const parsedSort: unknown = JSON.parse(grid.sort_config || '[]')
        if (Array.isArray(parsedSort)) sortConfig = parsedSort.filter((s: unknown) =>
          typeof s === 'object' && s !== null && 'columnId' in s && 'direction' in s
        ) as SortConfig[]
      } catch { /* malformed sort_config — default to no sort */ }

      // Process cell formats from batched response
      const cellFormatsMap = new Map<string, CellFormatRule[]>()
      for (const f of fullData.cellFormats) {
        try {
          const parsed = JSON.parse(f.rules)
          if (!Array.isArray(parsed) || !parsed.every((r: unknown) => r && typeof r === 'object' && 'operator' in r)) continue
          cellFormatsMap.set(`${f.row_id}_${f.column_id}`, parsed)
        } catch { /* skip malformed */ }
      }

      // Process row tags map from batched response
      const rowTagsMapParsed = new Map<number, string[]>(
        Object.entries(fullData.rowTagsMap).map(([k, v]) => [Number(k), v])
      )

      // Process custom groups from batched response
      let customGroups: CustomGroupDef[] = []
      if (fullData.customGroups) {
        try { customGroups = JSON.parse(fullData.customGroups) } catch { /* ignore */ }
      }

      // A filter or grouping on a column this list doesn't have would hide everything (G-03)
      const known = new Set([...columns, ...hiddenColumns].map(c => c.id))
      const { activeFilters, groupByColumnId } = get()
      const keptFilters = activeFilters.filter(f => f.columnId === ROW_TAG_COLUMN_ID || f.columnId === ANY_DEADLINE_COLUMN_ID || known.has(f.columnId))
      const hasTagsSetting = 'tagsColSetting' in fullData
      const hasViewModeSetting = 'viewModeSetting' in fullData
      const resolvedShowTags = hasTagsSetting
        ? (fullData.tagsColSetting === '1' || (fullData.tagsColSetting !== '0' && rowTagsMapParsed.size > 0))
        : undefined
      const resolvedViewMode: 'table' | 'board' | undefined = hasViewModeSetting
        ? (fullData.viewModeSetting === 'board' ? 'board' : 'table')
        : undefined

      set({
        ...(keptFilters.length !== activeFilters.length ? { activeFilters: keptFilters } : {}),
        ...(typeof groupByColumnId === 'number' && !known.has(groupByColumnId) ? { groupByColumnId: null } : {}),
        ...(resolvedShowTags !== undefined ? { showTagsColumn: resolvedShowTags } : {}),
        ...(resolvedViewMode !== undefined ? { viewMode: resolvedViewMode } : {}),
        columns, hiddenColumns, rows: withUnsavedEdits(rows, editsSeen), sortConfig, isLoading: false, loadedGridId: gridId,
        acuityLevels: acuityLevels ?? [],
        acuityEnabled: grid.acuity_enabled === 1,
        cellFormats: cellFormatsMap,
        rowTagsMap: rowTagsMapParsed,
        savedViews: fullData.savedViews,
        customGroups,
        frozenColumnCount: grid.frozen_columns ?? 0,
        sampleRows: fullData.sampleRows ?? {},
        sampleKeepPrompt: null,
        workedOutInfo: fullData.workedOut ?? {},
      })
      // Fallback for callers/tests whose grid:get-full mock omits the bundled per-list settings
      if (!hasTagsSetting) {
        try {
          const tagsCol = await invoke(IPC.SETTINGS_GET, tagsColumnKey(gridId))
          if (get()._loadVersion === version) set({ showTagsColumn: tagsCol === '1' || (tagsCol !== '0' && rowTagsMapParsed.size > 0) })
        } catch { /* leave it as it was */ }
      }
      if (!hasViewModeSetting) {
        try {
          const mode = await invoke(IPC.SETTINGS_GET, viewModeKey(gridId))
          if (get()._loadVersion === version) set({ viewMode: mode === 'board' ? 'board' : 'table' })
        } catch { /* table it is */ }
      }
      // Meter readings and the like for deadline colors; the grid shows without them first
      if (get()._loadVersion === version) void get().refreshDeadlineContext()
    } catch (err) {
      rlog.error('GridStore', 'Failed to load grid', err)
      if (get()._loadVersion !== version) return
      if (get().loadedGridId === gridId) {
        // A reload of the open list: what's on screen is still this list's, so keep it and say so
        set({ isLoading: false })
        toast.error(`We couldn't refresh this ${wordNow('list')} — try again`)
      } else {
        // Another list's records must not show under this one's name (AUDIT-041)
        set({
          isLoading: false, columns: [], hiddenColumns: [], rows: [], cellFormats: new Map(), rowTagsMap: new Map(),
          sampleRows: {}, deadlineContext: emptyDeadlineContext(),
          loadError: `We couldn't open this ${wordNow('list')}.`,
        })
      }
    }
  },

  createGrid: async (name: string) => {
    try {
      const id = await invoke(IPC.GRID_CREATE, name)
      await get().loadGridList()
      return id
    } catch (err) {
      rlog.error('GridStore', 'Failed to create grid', err)
      toast.error(`We couldn't create the ${wordNow('list')} — try again`)
      return null
    }
  },

  deleteGrid: async (gridId: number) => {
    try {
      const name = get().grids.find(g => g.id === gridId)?.name ?? wordNow('list', { cap: true })
      await invoke(IPC.GRID_DELETE, gridId)
      set(s => ({
        grids: s.grids.filter(g => g.id !== gridId),
        activeGridId: s.activeGridId === gridId ? null : s.activeGridId,
        columns: s.activeGridId === gridId ? [] : s.columns,
        rows: s.activeGridId === gridId ? [] : s.rows,
      }))
      pulseEvents.emit('records:trashed', {})
      // In the Trash, so Undo brings it back (D1)
      useUndoStore.getState().pushWithToast({
        id: crypto.randomUUID(),
        description: `Moved "${name}" to the Trash`,
        timestamp: Date.now(),
        category: 'structural',
        icon: 'Trash2',
        undo: async () => { await invoke(IPC.GRID_RESTORE, gridId); await get().loadGridList() },
        redo: async () => {
          await invoke(IPC.GRID_DELETE, gridId)
          if (get().activeGridId === gridId) set({ activeGridId: null, columns: [], rows: [] })
          await get().loadGridList()
        },
      })
    } catch (err) {
      rlog.error('GridStore', 'Failed to delete grid', err)
      toast.error(`We couldn't move the ${wordNow('list')} to the Trash — try again`)
    }
  },

  updateGridMeta: async (gridId: number, updates: Partial<Grid>) => {
    try {
      await invoke(IPC.GRID_UPDATE, gridId, updates)
      // Reflect name change locally so sidebar updates immediately
      if (updates.name !== undefined) {
        set(s => ({ grids: s.grids.map(g => g.id === gridId ? { ...g, name: updates.name! } : g) }))
      }
    } catch (err) {
      rlog.error('GridStore', 'Failed to update grid', err)
      toast.error(`We couldn't rename the ${wordNow('list')} — try again`)
    }
  },

  reorderGrids: async (orderedIds: number[]) => {
    // Optimistic local update first
    set(s => {
      const map = new Map(s.grids.map(g => [g.id, g]))
      const reordered = orderedIds.map(id => map.get(id)!).filter(Boolean)
      return { grids: reordered }
    })
    try {
      await invoke(IPC.GRID_REORDER, orderedIds)
    } catch (err) {
      rlog.error('GridStore', 'Failed to reorder grids', err)
      toast.error(`We couldn't reorder the ${wordNow('list', { many: true })} — try again`)
      // Reload to restore correct order on failure
      await get().loadGridList()
    }
  },

}))

/**
 * A choice of a column was renamed (and its rules followed): filters on that column follow it,
 * on screen and in each list's remembered view, so a list left open on another screen (or an
 * Undo pressed after switching lists) doesn't come back filtering on a name nobody has.
 */
export function followRenamedChoice(columnId: number, renames: Record<string, string>): void {
  const follow = (filters: ColumnFilter[]): ColumnFilter[] | null => {
    let changed = false
    const next = filters.map(f => {
      if (f.columnId !== columnId || !Object.prototype.hasOwnProperty.call(renames, f.value)) return f
      changed = true
      return { ...f, value: renames[f.value]! }
    })
    return changed ? next : null
  }
  const active = follow(useGridStore.getState().activeFilters)
  if (active) useGridStore.setState({ activeFilters: active })
  for (const [id, view] of _listViews) {
    const next = follow(view.activeFilters)
    if (next) _listViews.set(id, { ...view, activeFilters: next })
  }
}

/** The filters a list not on screen comes back with */
export function rememberedFilters(gridId: number): ColumnFilter[] | undefined {
  return _listViews.get(gridId)?.activeFilters
}

// Locked: drop the open list's records (A24-11). The list and its view settings stay,
// so unlocking reloads the same list (GridView sees loadedGridId is null)
pulseEvents.on('app:locked', () => {
  clearCellCoalescing()
  clearCellEditMemory()
  // Other lists' search text can be a person's name; their filters and grouping stay (R3-03)
  for (const [id, view] of _listViews) if (view.searchQuery) _listViews.set(id, { ...view, searchQuery: '' })
  useGridStore.setState(s => ({
    rows: [],
    rowTagsMap: new Map<number, string[]>(),
    cellFormats: new Map(),
    searchQuery: '',
    findReplaceQuery: '',
    findReplaceActiveMatch: null,
    sortedRowIds: [],
    selectedRowIds: new Set<number>(),
    sampleRows: {},
    sampleKeepPrompt: null,
    lastAddedRowId: null,
    flashRowId: null,
    leavingRowIds: new Set<number>(),
    pinnedRowId: null,
    deadlineContext: emptyDeadlineContext(),
    loadedGridId: null,
    isLoading: false,
    // A load still on its way back is dropped
    _loadVersion: s._loadVersion + 1,
  }))
})
