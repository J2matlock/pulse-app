/**
 * Records that move along their board by themselves (PLAN 6b-3), in the
 * window: a new day while Pulse is open asks main to make the moves now; when
 * main says records moved, the open list shows where they are, a toast says
 * so, and the dashboard line reads them again.
 */
import { useEffect } from 'react'
import toast from 'react-hot-toast'
import { IPC } from '../../shared/ipc-channels'
import type { AutoMovesRunResult } from '../../shared/ipc-contract'
import { pulseEvents } from '../events'
import { safeInvoke } from '../utils/safeInvoke'
import { useGridStore } from '../stores/gridStore'
import { wordNow } from '../utils/vocab'

function isRun(v: unknown): v is AutoMovesRunResult {
  return !!v && typeof v === 'object' && typeof (v as AutoMovesRunResult).moved === 'number' && Array.isArray((v as AutoMovesRunResult).gridIds)
}

export function useAutoMoves(active: boolean): void {
  useEffect(() => {
    if (!active) return
    const offDay = pulseEvents.on('day:changed', () => { void safeInvoke(IPC.AUTO_MOVES_RUN) })
    const offMoved = window.api?.on?.(IPC.AUTO_MOVES_HAPPENED, (run: unknown) => {
      if (!isRun(run) || run.moved === 0) return
      const grid = useGridStore.getState()
      if (grid.activeGridId !== null && run.gridIds.includes(grid.activeGridId)) void grid.refreshRows()
      const one = run.gridIds.length === 1 ? run.gridIds[0] : null
      toast.success(`${run.moved} ${wordNow('record', { count: run.moved }, one)} moved along the board by ${run.moved === 1 ? 'itself' : 'themselves'}. The dashboard lists ${run.moved === 1 ? 'it' : 'them'}.`)
      pulseEvents.emit('auto-moves:changed')
    })
    return () => { offDay(); offMoved?.() }
  }, [active])
}
