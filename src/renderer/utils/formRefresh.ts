/**
 * After a form is saved, undone or redone: make what is on screen current.
 * The form's own list reloads when it is the open one; otherwise the open
 * list (a record's page, or its board) reloads when a record it holds was
 * changed by an answer the form passed on or moved by the form, and its link
 * columns refresh either way.
 */
import type { FormChange } from '../../shared/forms'
import { useGridStore } from '../stores/gridStore'
import { pulseEvents } from '../events'

export async function refreshAfterForm(gridId: number, change: Pick<FormChange, 'rowId'> & { linkedGridIds?: number[]; carried?: FormChange['carried']; moved?: FormChange['moved'] }): Promise<void> {
  const ids = new Set<number>([change.rowId, ...(Array.isArray(change.carried) ? change.carried.map(c => c.rowId) : []),
    // A linked record the form moved along its board (the board shows the list's rows too)
    ...(Array.isArray(change.moved) ? change.moved.map(m => m.rowId) : [])])
  const grid = useGridStore.getState()
  if (grid.activeGridId === gridId) await grid.loadGrid(gridId)
  else if ((grid.activeGridId && change.linkedGridIds?.includes(grid.activeGridId)) || grid.rows.some(r => ids.has(r.row_id))) await grid.refreshRows()
  else { await grid.refreshLinkValues(); await grid.refreshWorkedOut() }
  pulseEvents.emit('form:saved', { rowIds: [...ids] })
}
