/**
 * An amount or date a form carried is kept in step by main when the record
 * that carried it is edited, linked elsewhere or moved to the Trash
 * (form-carry.ts). Main says which records it wrote; the open list (the grid,
 * or the list behind a record's page) reloads when it holds one, so a balance
 * on screen isn't left stale. A form's own save refreshes itself (formRefresh.ts).
 */
import { useEffect } from 'react'
import { IPC } from '../../shared/ipc-channels'
import { useGridStore } from '../stores/gridStore'

export function onCarriedWritten(ids: unknown): void {
  if (!Array.isArray(ids)) return
  const written = new Set(ids.filter((id): id is number => typeof id === 'number'))
  if (written.size === 0) return
  const grid = useGridStore.getState()
  if (grid.rows.some(r => written.has(r.row_id))) void grid.refreshRows()
  // A summary on the open list may add up the records that changed
  else void grid.refreshWorkedOut()
}

export function useCarriedWrites(active: boolean): void {
  useEffect(() => {
    if (!active) return
    return window.api?.on?.(IPC.CARRIED_WRITTEN, onCarriedWritten)
  }, [active])
}
