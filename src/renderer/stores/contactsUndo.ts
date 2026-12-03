import { useUndoStore, type SideEffect, type UndoCategory } from './undoStore'

// Undo steps for the contact directory. A deleted contact comes back from
// main's own copy under its old id (contacts:restore), so older steps still find it.

export function pushContactUndo(
  description: string,
  icon: string,
  undoFn: () => Promise<void>,
  redoFn: () => Promise<void>,
  opts?: { category?: UndoCategory; sideEffects?: SideEffect[]; toast?: boolean }
) {
  // toast: the standard Undo toast (with its button), for steps that can't be seen being undone otherwise
  const store = useUndoStore.getState()
  ;(opts?.toast ? store.pushWithToast : store.push)({
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    description,
    icon,
    category: opts?.category ?? 'logged',
    undo: undoFn,
    redo: redoFn,
    sideEffects: opts?.sideEffects,
  })
}
