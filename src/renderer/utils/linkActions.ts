/**
 * Linking and unlinking records (W04 §7.2), each as one undo step. A link
 * that replaced another (many-to-one) puts the old one back on undo.
 */
import toast from 'react-hot-toast'
import { IPC } from '../../shared/ipc-channels'
import type { LinkChange, LinkDirection, LinkRef } from '../../shared/links'
import { safeInvoke } from './safeInvoke'
import { useUndoStore } from '../stores/undoStore'
import { friendlyError } from './friendlyError'

const ends = (direction: LinkDirection, rowId: number, otherId: number): [number, number] =>
  direction === 'forward' ? [rowId, otherId] : [otherId, rowId]

const add = (r: LinkRef) => safeInvoke<LinkChange>(IPC.RECORD_LINK_ADD, r.typeId, r.fromRowId, r.toRowId)
const remove = (r: LinkRef) => safeInvoke<LinkChange>(IPC.RECORD_LINK_REMOVE, r.typeId, r.fromRowId, r.toRowId)
// Undo and redo: the step's own change notes are voided and unvoided, so main writes none
const addQuietly = (r: LinkRef) => safeInvoke<LinkChange>(IPC.RECORD_LINK_ADD, r.typeId, r.fromRowId, r.toRowId, { silent: true })
const removeQuietly = (r: LinkRef) => safeInvoke<LinkChange>(IPC.RECORD_LINK_REMOVE, r.typeId, r.fromRowId, r.toRowId, { silent: true })

function push(description: string, sysLogIds: number[], undo: () => Promise<void>, redo: () => Promise<void>): void {
  useUndoStore.getState().pushWithToast({
    id: crypto.randomUUID(),
    description,
    timestamp: Date.now(),
    category: sysLogIds.length ? 'logged' : 'silent',
    icon: 'link',
    sideEffects: sysLogIds.map(caseLogId => ({ type: 'void_case_log' as const, caseLogId })),
    undo,
    redo,
  })
}

/** Link this record to another. Returns whether anything changed. */
export async function linkRecords(typeId: number, direction: LinkDirection, rowId: number, otherId: number, otherName: string): Promise<boolean> {
  const [fromRowId, toRowId] = ends(direction, rowId, otherId)
  const res = await add({ typeId, fromRowId, toRowId })
  if (!res.ok) { toast.error(friendlyError(res.error)); return false }
  const change = res.data
  if (!change.added) return false
  const added = change.added
  push(`Linked ${otherName}`, change.sysLogIds,
    async () => { await removeQuietly(added); for (const r of change.removed) await addQuietly(r) },
    async () => { await addQuietly(added) })
  return true
}

/** Unlink this record from another. Returns whether anything changed. */
export async function unlinkRecords(typeId: number, direction: LinkDirection, rowId: number, otherId: number, otherName: string): Promise<boolean> {
  const [fromRowId, toRowId] = ends(direction, rowId, otherId)
  const ref = { typeId, fromRowId, toRowId }
  const res = await remove(ref)
  if (!res.ok) { toast.error(friendlyError(res.error)); return false }
  if (res.data.removed.length === 0) return false
  push(`Unlinked ${otherName}`, res.data.sysLogIds, async () => { await addQuietly(ref) }, async () => { await removeQuietly(ref) })
  return true
}

/** "New Customer…": add a record to the other list with this name and link it. */
export async function createAndLink(typeId: number, direction: LinkDirection, rowId: number, name: string): Promise<number | null> {
  const res = await safeInvoke<{ rowId: number; change: LinkChange }>(IPC.RECORD_LINK_CREATE, typeId, direction, rowId, name)
  if (!res.ok) { toast.error(friendlyError(res.error)); return null }
  let created = res.data
  push(`Added and linked ${name.trim()}`, res.data.change.sysLogIds,
    async () => {
      // Brand-new records go away completely; an older one (redo long ago) goes to the trash
      const hard = await safeInvoke(IPC.ROW_HARD_DELETE, created.rowId)
      if (!hard.ok) await safeInvoke(IPC.ROW_DELETE, created.rowId)
      // On a link that holds one record, the one it replaced comes back
      for (const r of created.change.removed) await addQuietly(r)
    },
    async () => {
      const again = await safeInvoke<{ rowId: number; change: LinkChange }>(IPC.RECORD_LINK_CREATE, typeId, direction, rowId, name, { silent: true })
      if (again.ok) created = again.data
    })
  return created.rowId
}
