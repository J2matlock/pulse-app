/**
 * Linking and unlinking records (W04 §7.2), each as one undo step. A link
 * that replaced another (many-to-one) puts the old one back on undo.
 */
import toast from 'react-hot-toast'
import { IPC } from '../../shared/ipc-channels'
import { currentSession } from './workspaceSession'
import type { LinkChange, LinkDirection, LinkRef } from '../../shared/links'
import { safeInvoke, mustInvoke } from './safeInvoke'
import { useUndoStore } from '../stores/undoStore'
import { friendlyError } from './friendlyError'

const ends = (direction: LinkDirection, rowId: number, otherId: number): [number, number] =>
  direction === 'forward' ? [rowId, otherId] : [otherId, rowId]

const add = (r: LinkRef) => safeInvoke(IPC.RECORD_LINK_ADD, r.typeId, r.fromRowId, r.toRowId)
const remove = (r: LinkRef) => safeInvoke(IPC.RECORD_LINK_REMOVE, r.typeId, r.fromRowId, r.toRowId)

function push(description: string, { sysLogIds, undoToken }: LinkChange): void {
  if (!undoToken) return
  useUndoStore.getState().pushWithToast({
    id: crypto.randomUUID(),
    description,
    timestamp: Date.now(),
    category: sysLogIds.length ? 'logged' : 'silent',
    icon: 'link',
    undo: async () => { await mustInvoke(IPC.RECORD_LINK_REPLAY, undoToken, 'undo') },
    redo: async () => { await mustInvoke(IPC.RECORD_LINK_REPLAY, undoToken, 'redo') },
  })
}

/** Link this record to another. Returns whether anything changed. */
export async function linkRecords(typeId: number, direction: LinkDirection, rowId: number, otherId: number, otherName: string): Promise<boolean> {
  const [fromRowId, toRowId] = ends(direction, rowId, otherId)
  const current = currentSession()
  const res = await add({ typeId, fromRowId, toRowId })
  if (!current()) return false
  if (!res.ok) { toast.error(friendlyError(res.error)); return false }
  const change = res.data
  if (!change.added) return false
  push(`Linked ${otherName}`, change)
  return true
}

/** Unlink this record from another. Returns whether anything changed. */
export async function unlinkRecords(typeId: number, direction: LinkDirection, rowId: number, otherId: number, otherName: string): Promise<boolean> {
  const [fromRowId, toRowId] = ends(direction, rowId, otherId)
  const ref = { typeId, fromRowId, toRowId }
  const current = currentSession()
  const res = await remove(ref)
  if (!current()) return false
  if (!res.ok) { toast.error(friendlyError(res.error)); return false }
  if (res.data.removed.length === 0) return false
  push(`Unlinked ${otherName}`, res.data)
  return true
}

/** "New Customer…": add a record to the other list with this name and link it. */
export async function createAndLink(typeId: number, direction: LinkDirection, rowId: number, name: string): Promise<number | null> {
  const current = currentSession()
  const res = await safeInvoke(IPC.RECORD_LINK_CREATE, typeId, direction, rowId, name)
  if (!current()) return null
  if (!res.ok) { toast.error(friendlyError(res.error)); return null }
  const created = res.data
  push(`Added and linked ${name.trim()}`, created.change)
  return created.rowId
}
