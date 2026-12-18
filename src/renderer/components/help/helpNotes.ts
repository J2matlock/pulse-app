/**
 * Saving and deleting help notes written in the app, each one Undo step
 * (the toast's Undo, Ctrl+Z and the history panel). The help box reads its
 * topics again after each, so This setup and the search show the change.
 */
import toast from 'react-hot-toast'
import type { DeletedHelpNote } from '../../../shared/ipc-contract'
import { currentSession } from '../../utils/workspaceSession'
import { IPC } from '../../../shared/ipc-channels'
import type { PortableTip } from '../../../shared/starters/helpTips'
import type { TemplateTip } from '../../../shared/starters/update'
import { safeInvoke, mustInvoke } from '../../utils/safeInvoke'
import { friendlyError } from '../../utils/friendlyError'
import { useUndoStore } from '../../stores/undoStore'
import { useHelpStore } from '../../stores/helpStore'

const reload = () => useHelpStore.getState().loadRuntime()

const portable = (t: TemplateTip): PortableTip => {
  const { id: _id, own: _own, changed: _changed, ...rest } = t
  return rest
}

/** Save a new note (id null) or a changed one; the note as saved, or null after saying why not */
export async function saveNote(id: number | null, note: PortableTip, before: TemplateTip | null): Promise<TemplateTip | null> {
  const active = currentSession()
  const res = await safeInvoke(IPC.HELP_NOTE_SAVE, id, note)
  if (!active()) return null
  if (!res.ok) { toast.error(friendlyError(res.error, "We couldn't save that help note. Try again.")); return null }
  const saved = res.data
  await reload()
  if (!active()) return null
  let noteId = saved.id ?? null
  let removed: DeletedHelpNote | null = null
  useUndoStore.getState().pushWithToast({
    id: crypto.randomUUID(),
    description: id === null ? `Wrote the help note ${saved.title}` : `Changed the help note ${saved.title}`,
    timestamp: Date.now(),
    category: 'content',
    icon: 'help-circle',
    undo: async () => {
      if (noteId === null) return
      if (before) await mustInvoke(IPC.HELP_NOTE_SAVE, noteId, portable(before))
      else removed = (await mustInvoke(IPC.HELP_NOTE_DELETE, noteId)).data
      await reload()
    },
    redo: async () => {
      // Restore the original id so subsequent edits in Redo still address this note.
      const again = removed ? await mustInvoke(IPC.HELP_NOTE_RESTORE, removed) : await mustInvoke(IPC.HELP_NOTE_SAVE, noteId, note)
      noteId = again.data.id ?? noteId
      await reload()
    },
  })
  return saved
}

/** Delete a note at once, with Undo (it comes back where it was) */
export async function deleteNote(tip: TemplateTip): Promise<boolean> {
  if (tip.id === undefined) return false
  const active = currentSession()
  const res = await safeInvoke(IPC.HELP_NOTE_DELETE, tip.id)
  if (!active()) return false
  if (!res.ok) { toast.error(friendlyError(res.error, "We couldn't delete that help note. Try again.")); return false }
  let gone = res.data
  await reload()
  if (!active()) return false
  useUndoStore.getState().pushWithToast({
    id: crypto.randomUUID(),
    description: `Deleted the help note ${tip.title}`,
    timestamp: Date.now(),
    category: 'content',
    icon: 'trash',
    undo: async () => {
      gone = { ...gone, tip: (await mustInvoke(IPC.HELP_NOTE_RESTORE, gone)).data }
      await reload()
    },
    redo: async () => {
      const again = await mustInvoke(IPC.HELP_NOTE_DELETE, gone.tip.id!)
      gone = again.data
      await reload()
    },
  })
  return true
}
