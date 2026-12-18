import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useGridStore } from '../stores/gridStore'
import { useUndoStore, batchUndoItem, type UndoItem } from '../stores/undoStore'
import toast from 'react-hot-toast'
import { DataGrid } from '../components/grid/DataGrid'
import { GridToolbar } from '../components/grid/GridToolbar'
import { FilterBar } from '../components/grid/FilterBar'
import { FindReplaceBar } from '../components/grid/FindReplaceBar'
import { GridStatusFooter } from '../components/grid/GridStatusFooter'
import { EmptyState } from '../components/shared/EmptyState'
import { ConfirmDialog } from '../components/shared/ConfirmDialog'
import { pulseEvents } from '../events'
import { useVocab } from '../hooks/useVocab'
import { useFeature } from '../hooks/useFeature'
import { BoardView } from '../components/board/BoardView'
import { stageConfigOf } from '../../shared/stages'
import { columnTypeLabel } from '../../shared/columnTypes'
import { useNavigate } from 'react-router-dom'
import { IPC } from '../../shared/ipc-channels'
import { safeInvoke } from '../utils/safeInvoke'
import { DeadlineCardHost } from '../components/deadlines/DeadlineCardHost'
import { PipMascot, type PipMood } from '../components/help/PipMascot'
import { useHelpStore } from '../stores/helpStore'
import { SecondaryButton } from '../components/ui/Button'

/** Mounted only while Find & Replace is open so GridView doesn't subscribe to s.rows on every cell edit. */
function GridFindReplaceHost({ onClose }: { onClose: () => void }): React.ReactElement {
  const { rows, columns, sortedRowIds, updateCell, setFindReplaceQuery, setFindReplaceActiveMatch } = useGridStore(
    useShallow(s => ({
      rows: s.rows,
      columns: s.columns,
      sortedRowIds: s.sortedRowIds,
      updateCell: s.updateCell,
      setFindReplaceQuery: s.setFindReplaceQuery,
      setFindReplaceActiveMatch: s.setFindReplaceActiveMatch,
    }))
  )
  const visibleRows = useMemo(() => {
    const byId = new Map(rows.map(r => [r.row_id, r]))
    return sortedRowIds.map(id => byId.get(id)).filter((r): r is NonNullable<typeof r> => r !== undefined)
  }, [rows, sortedRowIds])

  const handleClose = useCallback(() => {
    onClose()
    setFindReplaceQuery('')
    setFindReplaceActiveMatch(null)
  }, [onClose, setFindReplaceQuery, setFindReplaceActiveMatch])

  // Ctrl+H closes the bar by unmounting it, without handleClose: the highlights go with it
  useEffect(() => () => {
    setFindReplaceQuery('')
    setFindReplaceActiveMatch(null)
  }, [setFindReplaceQuery, setFindReplaceActiveMatch])

  const handleReplace = useCallback(async (rowId: number, colId: number, _oldVal: string, newVal: string) => {
    await updateCell(rowId, colId, newVal)
  }, [updateCell])

  // One undo step for the whole Replace All (G-26)
  const handleReplaceAll = useCallback(async (replacements: Array<{ rowId: number; colId: number; oldVal: string; newVal: string }>) => {
    const steps: UndoItem[] = []
    let failed = 0
    for (const r of replacements) {
      if (!await updateCell(r.rowId, r.colId, r.newVal, { collect: steps })) failed++
    }
    if (steps.length > 0) useUndoStore.getState().pushWithToast(batchUndoItem(`Replaced text in ${steps.length} ${steps.length === 1 ? 'cell' : 'cells'}`, steps))
    if (failed > 0) toast.error(`${failed} ${failed === 1 ? 'cell' : 'cells'} couldn't be changed. The rest were.`)
  }, [updateCell])

  return (
    <FindReplaceBar
      open={true}
      onClose={handleClose}
      rows={visibleRows}
      columns={columns}
      onReplace={handleReplace}
      onReplaceAll={handleReplaceAll}
      onHighlightChange={setFindReplaceQuery}
      onActiveMatchChange={setFindReplaceActiveMatch}
    />
  )
}

export default function GridView(): React.ReactElement {
  const { t } = useVocab()
  const { grids, gridListLoaded, activeGridId } = useGridStore(useShallow(s => ({
    grids: s.grids, gridListLoaded: s.gridListLoaded, activeGridId: s.activeGridId,
  })))
  const { loadGridList, loadGrid } = useGridStore(useShallow(s => ({
    loadGridList: s.loadGridList, loadGrid: s.loadGrid,
  })))
  // Board (W06): when the stage feature is on, the list has a stage, and the board was chosen
  const stagesOn = useFeature('stages')
  const viewMode = useGridStore(s => s.viewMode)
  const hasStage = useGridStore(s => s.columns.concat(s.hiddenColumns).some(c => stageConfigOf(c) !== null))
  const showBoard = stagesOn && hasStage && viewMode === 'board'
  const pendingTypeChange = useGridStore(s => s.pendingColumnTypeChange)
  const confirmColumnTypeChange = useGridStore(s => s.confirmColumnTypeChange)
  const cancelColumnTypeChange = useGridStore(s => s.cancelColumnTypeChange)
  const creatingRef = useRef(false)
  const [findReplaceOpen, setFindReplaceOpen] = useState(false)

  // Listen for Ctrl+H toggle-find-replace event
  useEffect(() => {
    function handleToggle() {
      setFindReplaceOpen(v => !v)
    }
    const unsub = pulseEvents.on('toggle-find-replace', handleToggle)
    // The More menu's "Find and replace…" opens it by mouse (UX-B-15)
    const unsubOpen = pulseEvents.on('open-find-replace', () => setFindReplaceOpen(true))
    return () => { unsub(); unsubOpen() }
  }, [])

  const closeFindReplace = useCallback(() => setFindReplaceOpen(false), [])

  useEffect(() => {
    if (!gridListLoaded) loadGridList()
  }, [gridListLoaded, loadGridList])

  // Deadline colors and days-until are worked out against today: redraw at midnight
  useEffect(() => pulseEvents.on('day:changed', () => { void useGridStore.getState().refreshRows({ dayChanged: true }) }), [])

  // Coming back to a list that's already loaded: read its records again, so ones restored
  // from the Trash or reactivated on the Dashboard show (R2). Quietly, keeping the selection.
  // After an unlock the records were dropped (A24-11): load the same list again in full.
  useEffect(() => {
    const s = useGridStore.getState()
    if (s.activeGridId !== null && s.loadedGridId === null && !s.isLoading) void s.loadGrid(s.activeGridId)
    else void s.refreshRows()
  }, [])

  // Auto-select first grid — only after loadGridList has resolved.
  // If no grids exist, re-fetch once to avoid acting on stale state (e.g. after onboarding import).
  useEffect(() => {
    if (!gridListLoaded) return
    if (grids.length === 0) {
      // Re-fetch to catch grids created during onboarding
      if (creatingRef.current) return
      creatingRef.current = true
      loadGridList().then(() => {
        const current = useGridStore.getState().grids
        if (current.length > 0) {
          loadGrid(current[0]!.id)
        }
        creatingRef.current = false
      })
    } else if (!activeGridId) {
      loadGrid(grids[0]!.id)
    }
  }, [gridListLoaded, grids, activeGridId, loadGrid, loadGridList])

  // No lists at all: the same three ways to start as first-run setup
  if (gridListLoaded && grids.length === 0) {
    const start = (step: 'template-file' | 'sheet-name' | 'blank') => pulseEvents.emit('setup:open', { step })
    return (
      <div className="flex flex-col h-full overflow-y-auto">
        <div className="m-auto w-full max-w-xl px-6 py-10 space-y-4">
          <PipMascot
            mood={'welcome' as PipMood}
            speech="Brand-new workspace? Pick one of these three starts, or open Build it yourself and I'll walk you through step by step!"
          />
          <div>
            <SecondaryButton onClick={() => useHelpStore.getState().ask('')}>
              Build your own setup, step by step
            </SecondaryButton>
          </div>
          <h2 className="text-2xl font-bold text-slate-900 dark:text-slate-100">You don't have any {t('list', { many: true })} yet</h2>
          <p className="text-base text-slate-600 dark:text-slate-300">Pick a way to start. You can change everything later.</p>
          {([
            ['sheet-name', 'Bring in a spreadsheet', "Excel or CSV. We'll help you match the columns."],
            ['blank', 'Start blank', `Set up your first ${t('list')} step by step.`],
            ['template-file', 'Open a template file…', 'A setup someone made for you. The file ends in .pulse.'],
          ] as const).map(([step, title, description]) => (
            <button key={step} type="button" onClick={() => start(step)}
              className="w-full text-left p-5 rounded-xl border-2 border-slate-200 dark:border-slate-600 hover:border-blue-500 dark:hover:border-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
              style={{ minHeight: 44 }}>
              <span className="block text-lg font-semibold text-slate-900 dark:text-slate-100">{title}</span>
              <span className="block text-base text-slate-600 dark:text-slate-300">{description}</span>
            </button>
          ))}
          <DeletedListsLink />
        </div>
      </div>
    )
  }

  // No grid selected — show helpful empty state
  if (gridListLoaded && !activeGridId) {
    return (
      <div className="flex flex-col h-full overflow-auto">
        <div className="flex-1 flex items-center-safe justify-center-safe">
          <EmptyState
            icon={
              <svg className="w-12 h-12" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6A2.25 2.25 0 0 1 6 3.75h2.25A2.25 2.25 0 0 1 10.5 6v2.25a2.25 2.25 0 0 1-2.25 2.25H6a2.25 2.25 0 0 1-2.25-2.25V6ZM3.75 15.75A2.25 2.25 0 0 1 6 13.5h2.25a2.25 2.25 0 0 1 2.25 2.25V18a2.25 2.25 0 0 1-2.25 2.25H6A2.25 2.25 0 0 1 3.75 18v-2.25ZM13.5 6a2.25 2.25 0 0 1 2.25-2.25H18A2.25 2.25 0 0 1 20.25 6v2.25A2.25 2.25 0 0 1 18 10.5h-2.25a2.25 2.25 0 0 1-2.25-2.25V6ZM13.5 15.75a2.25 2.25 0 0 1 2.25-2.25H18a2.25 2.25 0 0 1 2.25 2.25V18A2.25 2.25 0 0 1 18 20.25h-2.25a2.25 2.25 0 0 1-2.25-2.25v-2.25Z" />
              </svg>
            }
            title={`Choose ${t('list', { article: true })}`}
            description={`Pick ${t('list', { article: true })} in the sidebar on the left, or make a new one with "New ${t('list')}" there.`}
          />
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      {/* The page's heading for screen readers; the toolbar shows the name visually (audit A06-10) */}
      <h1 className="sr-only">{grids.find(g => g.id === activeGridId)?.name ?? t('list', { cap: true })}</h1>
      <GridToolbar />
      <FilterBar />
      {/* Leave room for rows even with several filters, banners or wrapped
          controls. The toolbar and footer can scroll past the list. */}
      <div className="flex-1 min-h-[min(65vh,16rem)] overflow-hidden relative">
        {findReplaceOpen && <GridFindReplaceHost onClose={closeFindReplace} />}
        {showBoard ? <BoardView /> : <DataGrid />}
        <DeadlineCardHost />
      </div>
      <GridStatusFooter />

      {/* Column type change confirmation dialog (8A) */}
      <ConfirmDialog
        open={pendingTypeChange != null}
        title="Change column type?"
        message={
          pendingTypeChange
            ? `"${columnTypeLabel(pendingTypeChange.oldType)}" becomes "${columnTypeLabel(pendingTypeChange.newType)}". The values stay as they are; any that don't fit the new type show as they were typed until you change them.`
            : ''
        }
        confirmLabel={pendingTypeChange ? `Change to ${columnTypeLabel(pendingTypeChange.newType)}` : 'Change type'}
        destructive={false}
        onConfirm={() => void confirmColumnTypeChange()}
        onCancel={cancelColumnTypeChange}
      />
    </div>
  )
}

/** Lists stay in the Trash for 30 days: after deleting the last one, say how to get it back (R5) */
function DeletedListsLink(): React.ReactElement | null {
  const { t } = useVocab(null)
  const navigate = useNavigate()
  const [deleted, setDeleted] = useState<Array<{ id: number; name: string }>>([])
  useEffect(() => {
    let live = true
    void safeInvoke(IPC.GRID_DELETED_LIST).then(r => { if (live && r.ok && Array.isArray(r.data)) setDeleted(r.data) })
    return () => { live = false }
  }, [])
  if (deleted.length === 0) return null
  const label = deleted.length === 1
    ? `Bring back "${deleted[0]!.name}" from the Trash`
    : `Bring back a deleted ${t('list')} from the Trash`
  return (
    <button type="button" onClick={() => navigate('/trash')}
      className="w-full text-left p-5 rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-600 hover:border-blue-500 dark:hover:border-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
      style={{ minHeight: 44 }}>
      <span className="block text-lg font-semibold text-slate-900 dark:text-slate-100">{label}</span>
      <span className="block text-base text-slate-600 dark:text-slate-300">Deleted {t('list', { many: true })} stay in the Trash for 30 days.</span>
    </button>
  )
}
