import React, { useEffect, useRef, useState } from 'react'
import { ArrowRightLeft, Copy, AlertCircle } from 'lucide-react'
import { Dialog } from '../ui/Dialog'
import { PrimaryButton, SecondaryButton } from '../ui/Button'
import toast from 'react-hot-toast'
import { IPC_READ_ONLY, PASSING_ERRORS, TRANSFER_BATCH_SIZE } from '../../../shared/constants'
import { IPC } from '../../../shared/ipc-channels'
import type { Grid, Column } from '../../../shared/types'
import { safeInvoke } from '../../utils/safeInvoke'
import { useUndoStore } from '../../stores/undoStore'
import { useGridStore } from '../../stores/gridStore'
import { rlog } from '../../utils/rendererLogger'
import { currentSession } from '../../utils/workspaceSession'
import { friendlyError } from '../../utils/friendlyError'
import { useVocab } from '../../hooks/useVocab'
import type { MovedAway, ContractChannel, IPCContract } from '../../../shared/ipc-contract'
import { carryKind } from '../../../shared/columnCarry'
import { filesStayBehind } from '../../../shared/attachments'
import { useFeature } from '../../hooks/useFeature'

/** How many files the records hold, when Files is on (a copy leaves them with the originals) */
function useFilesOn(rowIds: number[]): number {
  const filesOn = useFeature('attachments')
  const [count, setCount] = useState(0)
  const key = rowIds.join(',')
  useEffect(() => {
    if (!filesOn || !key) { setCount(0); return }
    let live = true
    void safeInvoke(IPC.ATTACHMENT_COUNT, key.split(',').map(Number)).then(r => { if (live) setCount(r.ok ? r.data : 0) })
    return () => { live = false }
  }, [filesOn, key])
  return count
}

function FilesStayNote({ count, many }: { count: number; many: boolean }): React.ReactElement {
  return (
    <p className="flex items-start gap-2 text-base text-slate-600 dark:text-slate-300" data-testid="copy-files-stay">
      <AlertCircle className="w-4 h-4 flex-shrink-0 mt-1" />
      <span>{filesStayBehind(count, many)}</span>
    </p>
  )
}

async function invoke<C extends ContractChannel>(channel: C, ...args: IPCContract[C]['args']): Promise<IPCContract[C]['return']> {
  const result = await safeInvoke(channel, ...args)
  if (!result.ok) throw new Error(result.error === IPC_READ_ONLY ? PASSING_ERRORS.cantSaveNow : result.error)
  return result.data
}

/** Undo of a copy moves the new copies to the Trash; redo brings the same ones back */
function pushCopyUndo(copyIds: number[], description: string): void {
  const reload = async () => {
    const gId = useGridStore.getState().activeGridId
    if (gId) await useGridStore.getState().loadGrid(gId)
  }
  useUndoStore.getState().pushWithToast({
    id: crypto.randomUUID(),
    description,
    timestamp: Date.now(),
    category: 'structural',
    icon: 'copy',
    undo: async () => {
      for (const id of copyIds) await invoke(IPC.ROW_DELETE, id)
      await reload()
    },
    redo: async () => {
      for (const id of copyIds) await invoke(IPC.ROW_RESTORE_DELETED, id)
      await reload()
    },
  })
}

/**
 * Move a record and, on Undo, move it back with what the move took away (links that
 * don't fit the other list, its priority). Redo and Undo again keep handing it on.
 */
export function moveWithUndo(rowId: number, from: number, to: number) {
  let away: MovedAway | null = null
  const move = async (target: number) => {
    away = await invoke(IPC.ROW_MOVE_TO_GRID, rowId, target, away ? { links: away.links, acuityLevelId: away.acuityLevelId } : undefined)
  }
  return { first: () => move(to), back: () => move(from), again: () => move(to) }
}

/** Which columns carry over by name and kind, and what waits behind (G-18): the same note in both dialogs */
export function ColumnCarryPreview({ sourceColumns, targetColumns, targetName, mode, many }: {
  sourceColumns: Column[]; targetColumns: Column[]; targetName: string; mode: 'move' | 'copy'; many: boolean
}): React.ReactElement | null {
  if (targetColumns.length === 0) return null
  // As the move matches them: the first target column of that name, if it can hold the values
  const kindOf = (sc: Column) => {
    const tc = targetColumns.find(c => c.name.toLowerCase() === sc.name.toLowerCase())
    return tc ? carryKind(sc.column_type, tc.column_type) : null
  }
  const unmatched = sourceColumns.filter(sc => kindOf(sc) === null)
  const otherKind = sourceColumns.filter(sc => kindOf(sc) === 'no')
  const mayNotFit = sourceColumns.filter(sc => kindOf(sc) === 'convert')
  const matched = sourceColumns.length - unmatched.length - otherKind.length
  const kept = mode === 'move' ? ` It's kept, and comes back if you move ${many ? 'them' : 'it'} back.` : ''
  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-3 space-y-2" data-testid="column-carry-preview">
      <p className="text-base text-slate-600 dark:text-slate-300">
        {matched} of {sourceColumns.length} columns match by name in <strong>{targetName}</strong> and carry over.
      </p>
      {unmatched.length > 0 && (
        <div className="flex items-start gap-1.5 text-amber-700 dark:text-amber-400 text-base">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-1" />
          <span>
            Data in {unmatched.length} {unmatched.length === 1 ? 'column' : 'columns'} won't show in {targetName}: {unmatched.map(c => c.name).join(', ')}.
            {kept}
          </span>
        </div>
      )}
      {otherKind.length > 0 && (
        <div className="flex items-start gap-2 text-amber-700 dark:text-amber-400 text-base">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-1" />
          <span>
            {otherKind.map(c => c.name).join(', ')} {otherKind.length === 1 ? 'is a different kind of column' : 'are different kinds of column'} in {targetName}, so {otherKind.length === 1 ? 'its' : 'their'} data won't carry over.
            {kept}
          </span>
        </div>
      )}
      {mayNotFit.length > 0 && (
        <div className="flex items-start gap-2 text-slate-600 dark:text-slate-300 text-base">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-1" />
          <span>
            {mayNotFit.map(c => c.name).join(', ')} {mayNotFit.length === 1 ? 'is a different kind of column' : 'are different kinds of column'} in {targetName}: values that don't fit there (text in a date column, a choice it doesn't have) won't carry over.
            {kept}
          </span>
        </div>
      )}
    </div>
  )
}

interface Props {
  rowId: number
  sourceGridId: number
  sourceColumns: Column[]
  onDone: () => void
  onCancel: () => void
}

export function MoveToGridModal({ rowId, sourceGridId, sourceColumns, onDone, onCancel }: Props): React.ReactElement {
  const { t } = useVocab(sourceGridId)
  const [grids, setGrids] = useState<Grid[]>([])
  const [targetGridId, setTargetGridId] = useState<number | null>(null)
  const [targetColumns, setTargetColumns] = useState<Column[]>([])
  const [mode, setMode] = useState<'move' | 'copy'>('move')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const files = useFilesOn([rowId])

  useEffect(() => {
    void invoke(IPC.GRID_GET_ALL).then(all => {
      setGrids(all.filter(g => g.id !== sourceGridId))
    }).catch(() => {})
  }, [sourceGridId])

  useEffect(() => {
    setTargetColumns([])
    if (targetGridId === null) return
    let live = true
    // Hidden columns there still take the values
    void invoke(IPC.GRID_GET, targetGridId, false)
      .then(r => { if (live) setTargetColumns([...r.columns, ...(r.hiddenColumns ?? [])]) })
      .catch(() => {})
    return () => { live = false }
  }, [targetGridId])

  // Links whose type doesn't connect the target list are removed by a move (W04 §8)
  const [lostLinks, setLostLinks] = useState<string[]>([])
  useEffect(() => {
    setLostLinks([])
    if (targetGridId === null) return
    let live = true
    void safeInvoke(IPC.RECORD_LINKS_MOVE_CHECK, rowId, targetGridId).then(r => { if (live) setLostLinks(r.ok ? r.data : []) })
    return () => { live = false }
  }, [rowId, targetGridId])

  async function handleConfirm() {
    if (!targetGridId) return
    setBusy(true)
    setError(null)
    const current = currentSession()
    try {
      const targetGrid = grids.find(g => g.id === targetGridId)
      const targetName = targetGrid?.name ?? `another ${t('list')}`
      if (mode === 'move') {
        const moved = moveWithUndo(rowId, sourceGridId, targetGridId)
        await moved.first()
        if (!current()) return
        useUndoStore.getState().pushWithToast({
          id: crypto.randomUUID(),
          description: `Moved ${t('record')} to ${targetName}`,
          timestamp: Date.now(),
          category: 'structural',
          icon: 'arrow-right-left',
          // Back with the links and priority the move removed
          undo: async () => {
            await moved.back()
            const gId = useGridStore.getState().activeGridId
            if (gId) await useGridStore.getState().loadGrid(gId)
          },
          redo: async () => {
            await moved.again()
            const gId = useGridStore.getState().activeGridId
            if (gId) await useGridStore.getState().loadGrid(gId)
          },
        })
      } else {
        const copyId = await invoke(IPC.ROW_COPY_TO_GRID, rowId, targetGridId)
        if (!current()) return
        pushCopyUndo([copyId], `Copied ${t('record')} to ${targetName}`)
      }
      onDone()
    } catch (err) {
      rlog.error('MoveToGridModal', 'Move/copy failed', err)
      setError(`We couldn't finish the ${mode} — nothing was changed. Try again.`)
      setBusy(false)
    }
  }

  const targetGrid = grids.find(g => g.id === targetGridId)

  return (
    // Escape, the X and a click outside cancel like the Cancel button, which waits while a move is under way
    <Dialog open onClose={() => { if (!busy) onCancel() }} size="md"
      title={<>Move or Copy to Another {t('list', { cap: true })}</>}
      footer={<>
        <SecondaryButton onClick={onCancel} disabled={busy}>Cancel</SecondaryButton>
        <PrimaryButton onClick={handleConfirm} disabled={!targetGridId || busy}>
          {busy ? 'Working…' : `${mode === 'move' ? 'Move' : 'Copy'} ${t('record')}`}
        </PrimaryButton>
      </>}>
      <div className="space-y-5">
        {/* Mode selection */}
        <div className="flex gap-3">
          <button
            onClick={() => setMode('move')}
            className={`flex-1 flex items-center gap-2 justify-center py-2.5 px-3 rounded-lg border-2 text-base font-medium transition-colors ${
              mode === 'move'
                ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300'
                : 'border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-300 hover:border-slate-300'
            }`}
          >
            <ArrowRightLeft className="w-4 h-4" />
            Move
          </button>
          <button
            onClick={() => setMode('copy')}
            className={`flex-1 flex items-center gap-2 justify-center py-2.5 px-3 rounded-lg border-2 text-base font-medium transition-colors ${
              mode === 'copy'
                ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300'
                : 'border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-300 hover:border-slate-300'
            }`}
          >
            <Copy className="w-4 h-4" />
            Copy
          </button>
        </div>

        <p className="text-sm text-slate-500 dark:text-slate-400">
          {mode === 'move'
            ? `The ${t('record')} will be moved to the selected ${t('list')} and removed from this one. Columns with matching names will carry over their data.`
            : `A copy of the ${t('record')} will be added to the selected ${t('list')}. The original stays here. Checklists, ${t('activity', { many: true })} and the ${t('activityLog')} are not copied.`}
        </p>
        {mode === 'copy' && files > 0 && <FilesStayNote count={files} many={false} />}

        {/* Grid picker */}
        <div>
          <label htmlFor="move-dest-grid" className="block text-base font-medium text-slate-700 dark:text-slate-300 mb-1.5">
            Destination {t('list')}
          </label>
          {grids.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 italic">No other {t('list', { many: true })} available.</p>
          ) : (
            <select
              id="move-dest-grid"
              className="input w-full"
              value={targetGridId ?? ''}
              onChange={e => setTargetGridId(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">— select {t('list', { article: true })} —</option>
              {grids.map(g => (
                <option key={g.id} value={g.id}>{g.name}</option>
              ))}
            </select>
          )}
        </div>

        {/* Column match preview */}
        {targetGridId !== null && (
          <ColumnCarryPreview sourceColumns={sourceColumns} targetColumns={targetColumns} targetName={targetGrid?.name ?? ''} mode={mode} many={false} />
        )}

        {mode === 'move' && lostLinks.length > 0 && (
          <div className="flex items-start gap-1.5 text-amber-700 dark:text-amber-400 text-sm">
            <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
            <span>These links don't apply in {targetGrid?.name} and will be removed: {lostLinks.join(', ')}</span>
          </div>
        )}

        {error && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>
        )}
      </div>
    </Dialog>
  )
}

// ── Bulk version ─────────────────────────────────────────────────────────────

interface BulkProps {
  rowIds: number[]
  sourceGridId: number
  sourceColumns: Column[]
  onDone: () => void
  onCancel: () => void
}

export function BulkMoveToGridModal({ rowIds, sourceGridId, sourceColumns, onDone, onCancel }: BulkProps): React.ReactElement {
  const { t } = useVocab(sourceGridId)
  const [grids, setGrids] = useState<Grid[]>([])
  const [targetGridId, setTargetGridId] = useState<number | null>(null)
  const [mode, setMode] = useState<'move' | 'copy'>('move')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [targetColumns, setTargetColumns] = useState<Column[]>([])
  const files = useFilesOn(rowIds)
  const stop = useRef(false)
  const [progress, setProgress] = useState(0)
  const large = rowIds.length > TRANSFER_BATCH_SIZE

  useEffect(() => {
    void invoke(IPC.GRID_GET_ALL).then(all => {
      setGrids(all.filter(g => g.id !== sourceGridId))
    }).catch(() => {})
  }, [sourceGridId])

  useEffect(() => {
    setTargetColumns([])
    if (targetGridId === null) return
    let live = true
    // Hidden columns there still take the values
    void invoke(IPC.GRID_GET, targetGridId, false)
      .then(r => { if (live) setTargetColumns([...r.columns, ...(r.hiddenColumns ?? [])]) })
      .catch(() => {})
    return () => { live = false }
  }, [targetGridId])

  async function handleConfirm() {
    if (!targetGridId) return
    setBusy(true)
    setError(null)
    const current = currentSession()
    const targetName = grids.find(g => g.id === targetGridId)?.name ?? `another ${t('list')}`
    const batches: Array<{ token: string; count: number }> = []
    stop.current = false
    let done = 0
    let failure = ''
    while (done < rowIds.length && !stop.current) {
      const ids = rowIds.slice(done, done + TRANSFER_BATCH_SIZE)
      const result = await safeInvoke(IPC.ROW_TRANSFER_MANY, mode, sourceGridId, targetGridId, ids)
      if (!current()) return
      if (!result.ok) { failure = friendlyError(result.error); break }
      batches.push({ token: result.data, count: ids.length })
      done += ids.length
      setProgress(done)
    }
    if (!done) {
      setError(`We couldn't finish the ${mode} — nothing was changed. ${failure}`)
      setBusy(false)
      return
    }
    // Undo in reverse order. A link spanning two batches was removed by the
    // first one, so the second has to return to its original list first.
    let cursor = batches.length
    const replay = async (direction: 'undo' | 'redo') => {
      const back = direction === 'undo'
      try {
        while (current() && (back ? cursor > 0 : cursor < batches.length)) {
          const part = batches[back ? cursor - 1 : cursor]!
          if (back && cursor === batches.length && cursor > 1) {
            await invoke(IPC.ROW_TRANSFER_REPLAY, part.token, direction, batches[0]!.token)
          } else {
            await invoke(IPC.ROW_TRANSFER_REPLAY, part.token, direction)
          }
          cursor += back ? -1 : 1
        }
      } catch (err) {
        if (!cursor || cursor === batches.length) throw err
        const active = batches.slice(0, cursor).reduce((n, b) => n + b.count, 0)
        const completed = back ? done - active : active
        throw new Error(`${completed} of ${done} changed. Try ${back ? 'Undo' : 'Redo'} again to continue.`, { cause: err })
      } finally {
        const grid = useGridStore.getState()
        if (current() && grid.activeGridId) await grid.loadGrid(grid.activeGridId)
      }
    }
    const verb = mode === 'move' ? 'Moved' : 'Copied'
    if (done < rowIds.length) {
      const reason = failure || 'Stopped as requested.'
      toast(`${verb} ${done} of ${rowIds.length} to ${targetName}. ${reason} Undo reverses those ${done}.`, { duration: 8000 })
    }
    useUndoStore.getState().pushWithToast({
      id: crypto.randomUUID(),
      description: `${verb} ${done} ${t('record', { count: done })} to ${targetName}`,
      timestamp: Date.now(),
      category: 'structural',
      icon: mode === 'move' ? 'arrow-right-left' : 'copy',
      undo: () => replay('undo'),
      redo: () => replay('redo'),
    }, { evenWhileUndoing: true })
    onDone()
  }

  return (
    <Dialog open dismissible={!busy} onClose={onCancel} size="md"
      title={<>Move / Copy {rowIds.length} {t('record', { count: rowIds.length })} to Another {t('list', { cap: true })}</>}
      footer={<>
        <SecondaryButton onClick={() => { if (busy) stop.current = true; else onCancel() }} disabled={busy && !large}>
          {busy && large ? 'Stop after this group' : 'Cancel'}
        </SecondaryButton>
        <PrimaryButton onClick={handleConfirm} disabled={!targetGridId || busy}>
          {busy ? `Processing ${rowIds.length}…` : mode === 'move' ? `Move ${rowIds.length}` : `Copy ${rowIds.length}`}
        </PrimaryButton>
      </>}>
      <div className="space-y-5">
        <div className="flex gap-3">
          <button disabled={busy} onClick={() => setMode('move')}
            className={`flex-1 flex items-center gap-2 justify-center py-2.5 px-3 rounded-lg border-2 text-base font-medium transition-colors
              ${mode === 'move' ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300'
                : 'border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-300'}`}>
            <ArrowRightLeft className="w-4 h-4" /> Move
          </button>
          <button disabled={busy} onClick={() => setMode('copy')}
            className={`flex-1 flex items-center gap-2 justify-center py-2.5 px-3 rounded-lg border-2 text-base font-medium transition-colors
              ${mode === 'copy' ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300'
                : 'border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-300'}`}>
            <Copy className="w-4 h-4" /> Copy
          </button>
        </div>

        <p className="text-base text-slate-500 dark:text-slate-400">
          {mode === 'move' ? `${t('record', { many: true, cap: true })} will be removed from this ${t('list')}. Any links that don't fit in the destination will be removed too.` : `The originals stay in this ${t('list')}.`}
        </p>
        {mode === 'copy' && files > 0 && <FilesStayNote count={files} many />}

        <div>
          <label htmlFor="bulk-move-dest-grid" className="block text-base font-medium text-slate-700 dark:text-slate-300 mb-1.5">Destination {t('list')}</label>
          {grids.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 italic">No other {t('list', { many: true })} available.</p>
          ) : (
            <select disabled={busy} id="bulk-move-dest-grid" className="input w-full" value={targetGridId ?? ''} onChange={e => setTargetGridId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">— select {t('list', { article: true })} —</option>
              {grids.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          )}
        </div>

        {targetGridId !== null && (
          <ColumnCarryPreview sourceColumns={sourceColumns} targetColumns={targetColumns} targetName={grids.find(g => g.id === targetGridId)?.name ?? ''} mode={mode} many />
        )}

        {large && <p role="status" className="text-base">
          {busy ? `${progress} of ${rowIds.length} finished.` : `Pulse saves groups of ${TRANSFER_BATCH_SIZE.toLocaleString('en-US')}. If you stop or lock Pulse, completed groups stay saved.`}
        </p>}
        {error && <p role="alert" className="text-base text-red-600 dark:text-red-400">{error}</p>}
      </div>
    </Dialog>
  )
}
