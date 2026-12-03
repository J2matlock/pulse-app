/**
 * Ticking a checklist item off from outside its record page (Tasks, Focus mode,
 * Dashboard), with the same undo step the record page's checklist pushes:
 * - a repeating item that main moved on to its next due date goes back to the old one
 * - undo and redo are silent, so main neither writes a "Reopened" note nor repeats again
 * - the "Completed" note is voided on undo and restored on redo
 * - `onRepeat` hears the next due date of a repeating item, which stays open
 */
import toast from 'react-hot-toast'
import { IPC } from '../../shared/ipc-channels'
import type { ChecklistItem } from '../../shared/types'
import { safeInvoke, mustInvoke } from './safeInvoke'
import { useUndoStore } from '../stores/undoStore'
import { pulseEvents } from '../events'

export async function tickChecklistItem(
  item: { id: number; title: string; client_name?: string | null; row_id?: number | null; due_date?: string | null },
  hooks: { onUndo?: () => void; onRedo?: () => void; onRepeat?: (nextDue: string) => void } = {},
): Promise<boolean> {
  const completedAt = new Date().toISOString()
  const updates: Partial<ChecklistItem> = { is_completed: 1, completed_at: completedAt }
  // Sent with the due date it was shown with, so a second tick of the same item (shown in two
  // places) can't log it twice or move a repeating item on a second cycle
  const res = 'due_date' in item
    ? await safeInvoke(IPC.CHECKLIST_UPDATE_ITEM, item.id, updates, { expectedDue: item.due_date ?? null })
    : await safeInvoke(IPC.CHECKLIST_UPDATE_ITEM, item.id, updates)
  if (!res.ok) {
    toast.error(`We couldn't tick off "${item.title}" — try again`)
    return false
  }
  const changed = () => {
    pulseEvents.emit('urgentchecklist:changed')
    if (item.row_id != null) pulseEvents.emit('checklist:changed', { rowId: item.row_id })
  }
  if (res.data?.stale) {
    toast(`"${item.title}" was already ticked off`)
    changed()
    return false
  }
  const sysLogId = res.data?.sysLogId ?? null
  const repeat = res.data?.repeat ?? null
  const before: Partial<ChecklistItem> = { is_completed: 0, completed_at: null, ...(repeat ? { due_date: repeat.previousDue } : {}) }
  const after: Partial<ChecklistItem> = repeat
    ? { is_completed: 0, completed_at: null, completed_by: null, due_date: repeat.nextDue }
    : { is_completed: 1, completed_at: completedAt }
  const nextText = repeat ? ` · next due ${new Date(`${repeat.nextDue}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : ''
  useUndoStore.getState().pushWithToast({
    id: crypto.randomUUID(),
    description: `Completed "${item.title}"${nextText}`,
    timestamp: Date.now(),
    category: sysLogId != null ? 'logged' : 'silent',
    icon: 'check-square',
    contextLabel: item.client_name ?? undefined,
    contextId: item.row_id ?? undefined,
    sideEffects: sysLogId != null ? [{ type: 'void_case_log', caseLogId: sysLogId }] : undefined,
    undo: async () => {
      await mustInvoke(IPC.CHECKLIST_UPDATE_ITEM, item.id, before, { silent: true })
      hooks.onUndo?.()
      changed()
    },
    redo: async () => {
      await mustInvoke(IPC.CHECKLIST_UPDATE_ITEM, item.id, after, { silent: true })
      hooks.onRedo?.()
      changed()
    },
  })
  // A repeating item is still open, due again on its next date (bug sweep S2)
  if (repeat) hooks.onRepeat?.(repeat.nextDue)
  return true
}
