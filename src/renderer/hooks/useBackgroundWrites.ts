/**
 * Values on the open list that main changes as a side effect of something
 * else, so what is on screen (the grid, or the details on a record's page)
 * doesn't go stale until the list is opened again:
 * - an amount or date a form carried, kept in step when the record that
 *   carried it is edited, linked elsewhere or moved to the Trash
 *   (form-carry.ts); a form's own save refreshes itself (formRefresh.ts)
 * - a Files count, when files are added, removed or restored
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

/** `rowId`: the record whose files changed; null for several (the Trash) */
export function onFilesChanged(rowId: unknown): void {
  const grid = useGridStore.getState()
  const counts = [...grid.columns, ...grid.hiddenColumns].some(c => c.column_type === 'file_count')
  if (counts && (rowId === null || grid.rows.some(r => r.row_id === rowId))) void grid.refreshRows()
  // A summary may count the files of linked records
  else void grid.refreshWorkedOut()
}

export function useBackgroundWrites(active: boolean): void {
  useEffect(() => {
    if (!active) return
    const offCarried = window.api?.on?.(IPC.CARRIED_WRITTEN, onCarriedWritten)
    const offFiles = window.api?.on?.(IPC.ATTACHMENTS_CHANGED, onFilesChanged)
    return () => { offCarried?.(); offFiles?.() }
  }, [active])
}
