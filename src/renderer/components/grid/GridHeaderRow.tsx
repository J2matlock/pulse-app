import React, { useMemo, useState } from 'react'
import {
  DndContext,
  closestCenter,
  type DragEndEvent,
  type SensorDescriptor,
  type SensorOptions,
} from '@dnd-kit/core'
import {
  SortableContext,
  horizontalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { dndAccessibility } from '../../utils/dndAnnouncements'
import { User, Star, EyeOff, MoreHorizontal, Plus } from 'lucide-react'
import type { SortingState } from '@tanstack/react-table'
import type { GridTableHeader } from './gridTable'
import type { Column } from '../../../shared/types'
import { ColumnHeader } from './ColumnHeader'
import { HANDLE_WIDTH, OPEN_COL_WIDTH, STAR_COL_WIDTH, MENU_COL_WIDTH, PROFILE_BTN_WIDTH, TAGS_COL_WIDTH, ADD_COL_WIDTH, FROZEN_EDGE_STYLE } from './gridConstants'
import { BADGE_WIDTH as ACUITY_BADGE_WIDTH } from './AcuityBadge'
import { useVocab } from '../../hooks/useVocab'
import { HeaderStopsContext, useHeaderStop, neighbourStop, type HeaderStops } from './headerStops'

// ── Sortable column header wrapper ────────────────────────────────────────────

interface SortableColHeaderProps {
  header: GridTableHeader
  col: Column
  /** This column's place, counting the leading columns (AUDIT-012) */
  colIndex?: number
  onAutoFit: (colId: number) => void
  rowHeight: number
  frozenLeft: number | undefined
  isLastFrozen: boolean
  /** Just added: lit for a moment so it's seen (UX-B-30) */
  flash?: boolean
  /**
   * How the table sorts this column, and whether its edge is being dragged. Props, not read
   * from `header` here: the header object stays the same when only these change, so the memo
   * wouldn't redraw for them (UX pass Q9b)
   */
  sortDir?: false | 'asc' | 'desc'
  isResizing?: boolean
}

export const SortableColHeader = React.memo(function SortableColHeader({ header, col, colIndex, onAutoFit, rowHeight, frozenLeft, isLastFrozen, flash = false, sortDir = false, isResizing = false }: SortableColHeaderProps): React.ReactElement {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `col_${col.id}`
  })

  const isFrozen = frozenLeft !== undefined

  return (
    <div
      ref={setNodeRef}
      role="columnheader"
      aria-colindex={colIndex}
      aria-sort={sortDir === 'asc' ? 'ascending' : sortDir === 'desc' ? 'descending' : 'none'}
      className={`group/colhead relative flex-shrink-0 border-r border-slate-300 dark:border-slate-600
                  ${flash ? 'bg-blue-100 dark:bg-blue-900/50 ring-3 ring-inset ring-blue-400 motion-col-enter' : 'bg-slate-50 dark:bg-slate-800'} transition-colors duration-700 select-none`}
      data-flash={flash || undefined}
      style={{
        width: `var(--cw-${col.id})`,
        height: rowHeight,
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.5 : 1,
        zIndex: isDragging ? 10 : isFrozen ? 12 : 'auto',
        ...(isFrozen ? { position: 'sticky' as const, left: frozenLeft } : {}),
        ...(isLastFrozen ? FROZEN_EDGE_STYLE : {}),
      }}
    >
      <ColumnHeader column={col} dragHandleProps={{ ...attributes, ...listeners }} />

      {/* Resize handle: a 12 px grab zone straddling the column's right border (UX pass Q3).
          Its 3 px bar shows when the header is hovered and turns blue on the handle and while
          dragging. Pointer only: the keyboard's way is Narrower · Fit · Wider in the column's menu */}
      {header.column.getCanResize() && (
        <div
          onMouseDown={header.getResizeHandler()}
          onTouchStart={header.getResizeHandler()}
          onDoubleClick={e => { e.stopPropagation(); onAutoFit(col.id) }}
          className="group/resize absolute top-0 -right-1.5 z-20 flex h-full w-3 justify-center cursor-col-resize"
          style={{ touchAction: 'none', userSelect: 'none' }}
          title="Drag to resize · Double-click to fit"
          data-testid="column-resize-handle"
          data-resizing={isResizing || undefined}
        >
          <span aria-hidden="true" className={`block h-full w-[3px] rounded-full transition-colors ${isResizing
            ? 'bg-blue-500'
            : 'bg-transparent group-hover/colhead:bg-slate-400 dark:group-hover/colhead:bg-slate-500 group-hover/resize:bg-blue-500 dark:group-hover/resize:bg-blue-500'}`} />
        </div>
      )}
    </div>
  )
})

// ── Grid header row ───────────────────────────────────────────────────────────

/** The Tags column's Hide button, a stop in the header row's roving group */
function HideTagsButton({ onHide }: { onHide: () => void }): React.ReactElement {
  const stop = useHeaderStop('tags')
  return (
    <button type="button" className="hit-44 p-1 rounded text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 focus-visible:ring-3 focus-visible:ring-blue-500"
      {...stop}
      onClick={onHide} aria-label="Hide the Tags column" title="Hide the Tags column">
      <EyeOff className="w-4 h-4" />
    </button>
  )
}

/** The "+" after the last column, a stop in the header row's roving group */
function AddColumnButton({ onAdd }: { onAdd: () => void }): React.ReactElement {
  const stop = useHeaderStop('add')
  return (
    <button
      type="button"
      onClick={onAdd}
      {...stop}
      className="hit-44 flex items-center justify-center w-7 h-7 rounded text-slate-500 hover:text-slate-800 hover:bg-slate-200 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-700 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
      aria-label="Add a column"
      title="Add a column"
      data-testid="add-column-header"
    >
      <Plus className="w-4 h-4" />
    </button>
  )
}

export interface GridHeaderRowProps {
  headers: GridTableHeader[]
  columns: Column[]
  columnIds: string[]
  rowHeight: number
  acuityEnabled: boolean
  acuitySortDir: 'asc' | 'desc' | null
  setAcuitySortDir: React.Dispatch<React.SetStateAction<'asc' | 'desc' | null>>
  selectedRowIds: Set<number>
  /** The records on screen, leaving out those inside collapsed groups: select-all picks these (AUDIT-139) */
  selectableRowIds: number[]
  setSelectedRowIds: React.Dispatch<React.SetStateAction<Set<number>>>
  colSensors: SensorDescriptor<SensorOptions>[]
  onColumnDragEnd: (event: DragEndEvent) => void
  autoFitColumn: (colId: number) => void
  frozenLeftOffsets: Map<number, number>
  frozenColumnCount: number
  setFrozenColumnCount: (count: number) => void
  /** The built-in Tags column (G-37) */
  showTags?: boolean
  onHideTags?: () => void
  /** The "+" after the last column: opens Add column (UX-B-03) */
  onAddColumn?: () => void
  /** A column just added, lit for a moment (UX-B-30) */
  flashColumnId?: number | null
  /** The table's sort and the column whose edge is being dragged: the headers redraw when they change */
  sorting?: SortingState
  resizingColumnId?: string | null
}

interface SortableColumnHeadersProps {
  headers: GridTableHeader[]
  columns: Column[]
  columnIds: string[]
  leadingColCount: number
  rowHeight: number
  colSensors: SensorDescriptor<SensorOptions>[]
  onColumnDragEnd: (event: DragEndEvent) => void
  autoFitColumn: (colId: number) => void
  frozenLeftOffsets: Map<number, number>
  frozenColumnCount: number
  flashColumnId: number | null
  sorting?: SortingState
  resizingColumnId?: string | null
}

/**
 * The list's own columns, draggable to reorder. A memo of its own: every header listens to the
 * drag context, so redrawing the context redraws all of them, and nothing here changes when a
 * record changes, the selection changes or the list scrolls (UX pass Q9b)
 */
const SortableColumnHeaders = React.memo(function SortableColumnHeaders({
  headers, columns, columnIds, leadingColCount, rowHeight, colSensors, onColumnDragEnd,
  autoFitColumn, frozenLeftOffsets, frozenColumnCount, flashColumnId, sorting, resizingColumnId,
}: SortableColumnHeadersProps): React.ReactElement {
  // A dragged column is read out by name, not its id (AUDIT-049)
  const dragA11y = useMemo(() => dndAccessibility(id => columns.find(c => `col_${c.id}` === id)?.name), [columns])
  const sortDirOf = (header: GridTableHeader): false | 'asc' | 'desc' => {
    if (!sorting) return header.column.getIsSorted()
    const s = sorting.find(x => x.id === header.column.id)
    return s ? (s.desc ? 'desc' : 'asc') : false
  }
  return (
    <DndContext
      sensors={colSensors}
      collisionDetection={closestCenter}
      onDragEnd={onColumnDragEnd}
      accessibility={dragA11y}
    >
      <SortableContext items={columnIds} strategy={horizontalListSortingStrategy}>
        {headers.map((header, i) => {
          const col = columns[i]
          if (!col) return null
          return (
            <SortableColHeader
              key={header.id}
              header={header}
              col={col}
              colIndex={leadingColCount + i + 1}
              onAutoFit={autoFitColumn}
              rowHeight={rowHeight}
              frozenLeft={frozenLeftOffsets.get(col.id)}
              isLastFrozen={frozenLeftOffsets.has(col.id) && i === frozenColumnCount - 1}
              flash={flashColumnId === col.id}
              sortDir={sortDirOf(header)}
              isResizing={resizingColumnId === undefined ? header.column.getIsResizing() : resizingColumnId === header.column.id}
            />
          )
        })}
      </SortableContext>
    </DndContext>
  )
})

/** Redrawn only when one of its props changes: not on a scroll (UX pass Q9b) */
export const GridHeaderRow = React.memo(function GridHeaderRow({
  headers,
  columns,
  columnIds,
  rowHeight,
  acuityEnabled,
  acuitySortDir,
  setAcuitySortDir,
  selectedRowIds,
  selectableRowIds,
  setSelectedRowIds,
  colSensors,
  onColumnDragEnd,
  autoFitColumn,
  frozenLeftOffsets,
  frozenColumnCount,
  setFrozenColumnCount: _setFrozenColumnCount,
  showTags,
  onHideTags,
  onAddColumn,
  flashColumnId = null,
  sorting,
  resizingColumnId,
}: GridHeaderRowProps): React.ReactElement {
  const { t } = useVocab()
  // Screen readers pair each cell with the header in the same place (AUDIT-012)
  const leadingColCount = 4 + (acuityEnabled ? 1 : 0) + (showTags ? 1 : 0)
  // Every record on screen is ticked (records hidden in a collapsed group don't count)
  const allSelected = selectableRowIds.length > 0 && selectableRowIds.every(id => selectedRowIds.has(id))

  // One Tab stop for the whole header row: the column name used last, else the first.
  // Left and Right move along it (persona study, Mark: 66 Tabs to the first cell)
  const [lastStop, setLastStop] = useState<string | null>(null)
  const firstStop = columns[0] ? `col-${columns[0].id}` : showTags && onHideTags ? 'tags' : 'add'
  const stillThere = lastStop !== null && (lastStop === 'add' ? !!onAddColumn : lastStop === 'tags' ? !!(showTags && onHideTags) : columns.some(c => `col-${c.id}` === lastStop))
  const active = stillThere ? lastStop : firstStop
  const stops = useMemo<HeaderStops>(() => ({ active, setActive: setLastStop }), [active])
  function handleRowKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    if (!(e.target instanceof HTMLElement) || !e.target.hasAttribute('data-header-stop')) return
    e.preventDefault()
    neighbourStop(e.currentTarget, e.target, e.key === 'ArrowLeft' ? -1 : 1)?.focus()
  }

  return (
    <HeaderStopsContext.Provider value={stops}>
    <div role="rowgroup" className="bg-slate-50 dark:bg-slate-800 border-b-2 border-slate-300 dark:border-slate-600">
      <div className="flex" role="row" aria-rowindex={1} onKeyDown={handleRowKeyDown}>
        {/* Select-all checkbox in header */}
        <div
          role="columnheader"
          aria-colindex={1}
          className="flex-shrink-0 border-r border-slate-300 dark:border-slate-600 flex items-center justify-center bg-slate-50 dark:bg-slate-800"
          style={{
            width: HANDLE_WIDTH, height: rowHeight,
            ...(frozenColumnCount > 0 ? { position: 'sticky' as const, left: 0, zIndex: 12 } : {}),
          }}
        >
          <button
            onClick={() => {
              if (allSelected) {
                setSelectedRowIds(new Set())
              } else {
                setSelectedRowIds(new Set(selectableRowIds))
              }
            }}
            className={`hit-44 w-5 h-5 flex items-center justify-center focus-visible:ring-3 focus-visible:ring-blue-500 focus-visible:ring-offset-1 rounded-sm
              ${selectableRowIds.length === 0 ? 'opacity-0 pointer-events-none' : 'opacity-60 hover:opacity-100'}
              ${selectedRowIds.size > 0 ? 'opacity-100!' : ''}
              transition-opacity`}
            tabIndex={-1}
            role="checkbox"
            aria-checked={
              allSelected
                ? 'true'
                : selectedRowIds.size > 0
                  ? 'mixed'
                  : 'false'
            }
            aria-label={allSelected ? `Deselect all ${t('record', { many: true })}` : `Select all ${t('record', { many: true })}`}
            title={allSelected ? 'Deselect all' : 'Select all'}
          >
            <div className={`w-4 h-4 rounded-sm border-2 flex items-center justify-center transition-colors
              ${allSelected
                ? 'bg-blue-500 border-blue-500'
                : selectedRowIds.size > 0
                  ? 'bg-blue-200 border-blue-400'
                  : 'border-slate-300 dark:border-slate-500 bg-white dark:bg-slate-800'}`
            }>
              {selectedRowIds.size > 0 && (
                <svg className="w-3 h-3 text-white" fill="none" viewBox="0 0 12 12">
                  {allSelected
                    ? <path d="M2 6l3 3 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    : <path d="M3 6h6" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
                  }
                </svg>
              )}
            </div>
          </button>
        </div>
        {/* Open-record column header */}
        <div
          role="columnheader"
          aria-colindex={2}
          className="flex-shrink-0 border-r border-slate-300 dark:border-slate-600 flex items-center justify-center bg-slate-50 dark:bg-slate-800"
          style={{
            width: OPEN_COL_WIDTH, height: rowHeight,
            ...(frozenColumnCount > 0 ? { position: 'sticky' as const, left: HANDLE_WIDTH, zIndex: 12 } : {}),
          }}
          aria-label={`${t('record', { cap: true })}'s page`}
          title={`The person icon opens the ${t('record')}'s page`}
        >
          <User className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
        </div>
        {/* Star column header */}
        <div
          role="columnheader"
          aria-colindex={3}
          className="flex-shrink-0 border-r border-slate-300 dark:border-slate-600 flex items-center justify-center bg-slate-50 dark:bg-slate-800"
          style={{
            width: STAR_COL_WIDTH, height: rowHeight,
            ...(frozenColumnCount > 0 ? { position: 'sticky' as const, left: HANDLE_WIDTH + OPEN_COL_WIDTH, zIndex: 12 } : {}),
          }}
          aria-label="Starred"
          title={`Star ${t('record', { article: true })} to find them quickly with the Starred button above`}
        >
          <Star className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
        </div>
        {/* Row menu column header (UX-B-01) */}
        <div
          role="columnheader"
          aria-colindex={4}
          className="flex-shrink-0 border-r border-slate-300 dark:border-slate-600 flex items-center justify-center bg-slate-50 dark:bg-slate-800"
          style={{
            width: MENU_COL_WIDTH, height: rowHeight,
            ...(frozenColumnCount > 0 ? { position: 'sticky' as const, left: HANDLE_WIDTH + OPEN_COL_WIDTH + STAR_COL_WIDTH, zIndex: 12 } : {}),
          }}
          aria-label="Actions"
          title={`The ⋯ has more for each ${t('record')}: duplicate, archive, move and more`}
        >
          <MoreHorizontal className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
        </div>
        {/* Acuity column header — clickable to sort */}
        {acuityEnabled && (
          <div
            role="columnheader"
            aria-colindex={5}
            aria-sort={acuitySortDir === 'asc' ? 'ascending' : acuitySortDir === 'desc' ? 'descending' : 'none'}
            className="flex-shrink-0 border-r border-slate-300 dark:border-slate-600 flex items-center justify-center text-sm font-semibold select-none cursor-pointer
                       hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors bg-slate-50 dark:bg-slate-800"
            style={{
              width: ACUITY_BADGE_WIDTH, height: rowHeight,
              ...(frozenColumnCount > 0 ? { position: 'sticky' as const, left: HANDLE_WIDTH + PROFILE_BTN_WIDTH, zIndex: 12 } : {}),
            }}
            title={acuitySortDir === 'desc' ? 'Sorted: high \u2192 low (click for low \u2192 high)' : acuitySortDir === 'asc' ? 'Sorted: low \u2192 high (click to clear)' : `Click to sort by ${t('priority')}`}
            onClick={() => setAcuitySortDir(prev => prev === null ? 'desc' : prev === 'desc' ? 'asc' : null)}
          >
            <span className={acuitySortDir ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'}>Level</span>
            {acuitySortDir && (
              <svg className="w-3 h-3 ml-0.5 text-blue-600 dark:text-blue-400" viewBox="0 0 12 12" fill="currentColor">
                {acuitySortDir === 'desc'
                  ? <path d="M6 8L2 4h8L6 8z" />
                  : <path d="M6 4L2 8h8L6 4z" />
                }
              </svg>
            )}
          </div>
        )}
        {showTags && (
          <div role="columnheader" aria-colindex={5 + (acuityEnabled ? 1 : 0)} className="flex-shrink-0 flex items-center gap-1 px-2 border-r border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 text-base font-semibold text-slate-700 dark:text-slate-200"
            style={{ width: TAGS_COL_WIDTH, height: rowHeight, ...(frozenColumnCount > 0 ? { position: 'sticky' as const, left: HANDLE_WIDTH + PROFILE_BTN_WIDTH + (acuityEnabled ? ACUITY_BADGE_WIDTH : 0), zIndex: 12 } : {}) }}>
            <span className="flex-1 truncate" title={`Tags from each ${t('record')}'s page`}>Tags</span>
            {onHideTags && <HideTagsButton onHide={onHideTags} />}
          </div>
        )}
        <SortableColumnHeaders
          headers={headers}
          columns={columns}
          columnIds={columnIds}
          leadingColCount={leadingColCount}
          rowHeight={rowHeight}
          colSensors={colSensors}
          onColumnDragEnd={onColumnDragEnd}
          autoFitColumn={autoFitColumn}
          frozenLeftOffsets={frozenLeftOffsets}
          frozenColumnCount={frozenColumnCount}
          flashColumnId={flashColumnId}
          sorting={sorting}
          resizingColumnId={resizingColumnId}
        />
        {/* Where a spreadsheet's next empty column would be: a "+" that adds one (UX-B-03).
            A header of its own (the rows have no cell under it), so the grid's shape stays honest */}
        {onAddColumn ? (
          <div
            role="columnheader"
            aria-colindex={leadingColCount + headers.length + 1}
            aria-label="Add a column"
            className="flex-shrink-0 flex items-center justify-center bg-slate-50 dark:bg-slate-800"
            style={{ width: ADD_COL_WIDTH, height: rowHeight }}
          >
            <AddColumnButton onAdd={onAddColumn} />
          </div>
        ) : (
          <div aria-hidden="true" className="flex-shrink-0" style={{ width: 8, height: rowHeight }} />
        )}
      </div>
    </div>
    </HeaderStopsContext.Provider>
  )
})
