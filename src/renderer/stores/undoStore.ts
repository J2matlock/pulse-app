/**
 * In-memory undo/redo stack.
 * Clears on app close (not persisted between sessions).
 * Max 100 actions per session.
 *
 * UndoItem carries metadata for the history panel (id, timestamp, category, icon,
 * contextLabel) plus optional sideEffects that void/unvoid case log entries that
 * were auto-created by the primary action.
 */
import { create } from 'zustand'
import { IPC } from '../../shared/ipc-channels'
import { storeInvoke, ReadOnlyError } from '../utils/safeInvoke'
import { rlog } from '../utils/rendererLogger'
import { isTechnicalError } from '../utils/friendlyError'
import { PASSING_ERRORS } from '../../shared/constants'

// ── Side effects ──────────────────────────────────────────────────────────────

/**
 * A side effect that runs alongside the undo or redo callback.
 * 'void_case_log' means: on undo → void the entry; on redo → unvoid it.
 */
export interface SideEffect {
  type: 'void_case_log'
  caseLogId: number
}

// A lock clears all history. Late replies must not restore it or replay a note in a new workspace.
let historyVersion = 0

async function applySideEffects(effects: SideEffect[] | undefined, session: number, direction: 'undo' | 'redo'): Promise<void> {
  if (!effects || effects.length === 0) return
  for (const fx of effects) {
    if (session !== historyVersion) return
    try {
      if (fx.type === 'void_case_log') {
        if (direction === 'undo') {
          await storeInvoke(IPC.CASE_LOG_VOID, fx.caseLogId, 'Undone action')
        } else {
          await storeInvoke(IPC.CASE_LOG_UNVOID, fx.caseLogId)
        }
      }
    } catch (err) { rlog.warn('UndoStore', 'Side effect failed', err) }
  }
}

// ── UndoItem ──────────────────────────────────────────────────────────────────

export type UndoCategory =
  | 'silent'      // no audit trail implications (cell edit on non-logged col, column rename, etc.)
  | 'logged'      // has auto-created case log entry that gets voided on undo
  | 'content'     // user-authored content (case note creation/edit)
  | 'structural'  // row/grid-level changes (add/delete/archive)

export interface UndoItem {
  id: string             // crypto.randomUUID()
  description: string    // shown in history panel and toast
  timestamp: number      // Date.now() when pushed
  category: UndoCategory
  icon: string           // lucide icon name for history panel display
  contextLabel?: string  // e.g. "Jane Smith" — whose data this affects
  contextId?: number     // rowId or gridId for context
  sideEffects?: SideEffect[]
  undo: () => Promise<void>
  redo: () => Promise<void>
}

// ── Store ─────────────────────────────────────────────────────────────────────

/** A second button on the Undo toast, next to Undo (Archive's "Add a reason…") */
export interface ToastAction { label: string; run: () => void }

/**
 * What the Undo toast shows. itemId is the step its Undo button undoes: the
 * toast goes as soon as that step is no longer on top of the stack, so Undo
 * never reaches a different step than the one it names. A toast with no
 * itemId (a failed undo or redo) has no Undo button.
 */
export interface UndoToastState {
  description: string
  itemId?: string
  action?: ToastAction
}

interface UndoState {
  undoStack: UndoItem[]
  redoStack: UndoItem[]
  toast: UndoToastState | null
  isUndoing: boolean  // true while executing undo/redo callbacks — suppresses new pushes

  /**
   * Pushes are dropped while an undo runs (the callbacks re-run actions that
   * would push again). A user action that merely overlaps an undo passes
   * evenWhileUndoing, so it keeps its own undo entry (L-24).
   */
  push: (item: UndoItem, opts?: PushOptions) => void
  pushWithToast: (item: UndoItem, opts?: ToastPushOptions) => void
  /** Replace an existing undo entry (matched by predicate) with an updated one, preserving original undo callback. */
  coalesce: (predicate: (item: UndoItem) => boolean, updated: UndoItem, opts?: PushOptions) => void
  undo: () => Promise<void>
  redo: () => Promise<void>
  undoTo: (itemId: string) => Promise<void>
  /** Redo everything from the next step to redo up to and including this one, in order */
  redoTo: (itemId: string) => Promise<void>
  /** The toast's Undo button: undoes the step the toast names, and nothing else */
  undoFromToast: () => Promise<void>
  dismissToast: () => void
  /** Keep the toast up while the pointer or focus is on it; letting go starts its time again */
  holdToast: (hold: boolean) => void
  clear: () => void
  /** Drop one step without running it: what it would undo is gone already (an untouched new record removed, R3) */
  discardTop: (itemId: string) => void
  /**
   * Drop every step about this record without running it: the record is gone for good
   * (an untouched new record removed), so an Undo there would write to nothing. Esc in its
   * name cell left a "Not saved in …" step (R1) that R3's removal made point at nothing.
   */
  discardForRecord: (rowId: number) => void
}

const MAX_STACK = 100
/** How long the Undo toast stays up; the top bar's Undo, Ctrl+Z and the history panel work after that (UX D-28, Q4) */
export const UNDO_TOAST_MS = 8000

export interface PushOptions { evenWhileUndoing?: boolean }
export interface ToastPushOptions extends PushOptions { action?: ToastAction }

/** The reason an undo or redo failed, for the toast: handler messages are already plain English */
/** A handler's own plain-English reason, or '' for technical text that shouldn't reach the screen */
function plainReason(err: unknown): string {
  const reason = err instanceof Error ? err.message.trim() : ''
  return reason && reason.length < 200 && !isTechnicalError(reason) && !/sqlite|ipc|undefined|null|TypeError/i.test(reason) ? reason : ''
}

// Failures that may clear up by themselves (busy, unplugged drive, read-only, "try again"): never a reason to drop a step (R3-01)
const PASSING_REASONS: ReadonlySet<string> = new Set(Object.values(PASSING_ERRORS))
function isPassingFailure(err: unknown): boolean {
  // A progress message for a part-finished batch keeps the original failure as its cause.
  const passing = (e: unknown) => e instanceof ReadOnlyError || (e instanceof Error && PASSING_REASONS.has(e.message.trim()))
  return passing(err) || (err instanceof Error && passing(err.cause))
}

function failureText(kind: 'Undo' | 'Redo', err: unknown): string {
  const reason = plainReason(err)
  return reason ? `${kind} didn't work: ${reason}` : `${kind} failed — your change could not be ${kind === 'Undo' ? 'reverted' : 'reapplied'}`
}

// The step whose undo failed last time. A failed step stays on top so it can be tried again (L-08),
// but one that fails twice running for a plain reason ("That record was deleted.") can never work,
// and would block every older step (Q-045), so the second failure takes it off the list.
let _lastFailedUndo: UndoItem | null = null

/**
 * For store actions that catch their own errors: while an undo or redo runs,
 * rethrow instead of toasting, so the undo store reports the failure and
 * keeps the item (L-08).
 */
export function rethrowIfUndoing(err: unknown): void {
  if (useUndoStore.getState().isUndoing) throw err
}

/**
 * One undo step for a bulk action made of many small ones (Bulk Edit,
 * Replace All, bulk stage moves: G-26). Undo runs them last-first; a step
 * that fails is counted and reported once at the end.
 */
export function batchUndoItem(description: string, items: UndoItem[], extra?: Partial<Pick<UndoItem, 'icon' | 'contextLabel' | 'contextId'>>): UndoItem {
  // Retry only failed actions. A second application may create a duplicate
  // stage transition or overwrite the values captured by the first one.
  const undone = new Set<UndoItem>()
  const runAll = async (steps: UndoItem[], dir: 'undo' | 'redo') => {
    const session = historyVersion
    let failed = 0
    let cause: unknown
    for (const step of steps) {
      if (session !== historyVersion) return
      if (undone.has(step) === (dir === 'undo')) continue
      try {
        await step[dir]()
        if (dir === 'undo') undone.add(step)
        else undone.delete(step)
        await applySideEffects(step.sideEffects, session, dir)
      } catch (err) {
        failed++
        if (isPassingFailure(err)) cause = err
        rlog.warn('UndoStore', `Batch ${dir} step failed`, err)
      }
    }
    if (failed) throw new Error(`${failed} of ${steps.length} couldn't be ${dir === 'undo' ? 'changed back' : 'changed again'}.`, { cause })
  }
  return {
    id: crypto.randomUUID(),
    description,
    timestamp: Date.now(),
    category: items.some(i => i.category === 'logged') ? 'logged' : 'silent',
    icon: extra?.icon ?? 'pencil',
    contextLabel: extra?.contextLabel,
    contextId: extra?.contextId,
    undo: () => runAll([...items].reverse(), 'undo'),
    redo: () => runAll(items, 'redo'),
  }
}

/**
 * Put a step whose undo failed back on the undo stack where it was: under any
 * step added while it ran (Q-085), not over it, and without dropping those.
 */
function reinsert(stack: UndoItem[], item: UndoItem, idsBefore: ReadonlySet<string>): UndoItem[] {
  const at = stack.findIndex(i => !idsBefore.has(i.id))
  return at === -1 ? [...stack, item] : [...stack.slice(0, at), item, ...stack.slice(at)]
}

// Module-scope mutex — set synchronously before any await in undo/redo.
// Using a plain boolean outside Zustand ensures two rapid Ctrl+Z presses
// cannot both pass the guard before the first setState propagates.
let _undoMutex = false

export const useUndoStore = create<UndoState>((set, get) => {
  // Module-scope closure (not Zustand state) — JS is single-threaded so no concurrent mutation risk.
  // Kept outside store to avoid serialization and simplify the debounce pattern.
  let toastTimeout: ReturnType<typeof setTimeout> | null = null

  function finishUndo(session: number) {
    if (session !== historyVersion) return
    _undoMutex = false
    set({ isUndoing: false })
  }

  function startToastTimer() {
    if (toastTimeout) clearTimeout(toastTimeout)
    toastTimeout = setTimeout(() => {
      set({ toast: null })
      toastTimeout = null
    }, UNDO_TOAST_MS)
  }

  function showToast(description: string, itemId?: string, action?: ToastAction) {
    set({ toast: { description, ...(itemId ? { itemId } : {}), ...(action ? { action } : {}) } })
    startToastTimer()
  }

  function clearToast() {
    if (toastTimeout) { clearTimeout(toastTimeout); toastTimeout = null }
    set({ toast: null })
  }

  // A step pushed or replaced under a showing toast: if the step the toast names is
  // no longer on top, its Undo would undo something else, so the toast goes (Q4)
  function dropStaleToast() {
    const { toast, undoStack } = get()
    if (toast?.itemId && undoStack[undoStack.length - 1]?.id !== toast.itemId) clearToast()
  }

  return {
    undoStack: [],
    redoStack: [],
    toast: null,
    isUndoing: false,

    push(item: UndoItem, opts?: PushOptions) {
      if (get().isUndoing && !opts?.evenWhileUndoing) return  // don't push during undo/redo callbacks
      set(s => {
        const next = [...s.undoStack, item]
        if (next.length > MAX_STACK) next.shift()
        return { undoStack: next, redoStack: [] }
      })
      dropStaleToast()
    },

    pushWithToast(item: UndoItem, opts?: ToastPushOptions) {
      if (get().isUndoing && !opts?.evenWhileUndoing) return
      set(s => {
        const next = [...s.undoStack, item]
        if (next.length > MAX_STACK) next.shift()
        return { undoStack: next, redoStack: [] }
      })
      showToast(item.description, item.id, opts?.action)
    },

    coalesce(predicate: (item: UndoItem) => boolean, updated: UndoItem, opts?: PushOptions) {
      if (get().isUndoing && !opts?.evenWhileUndoing) return
      set(s => {
        const idx = s.undoStack.findIndex(predicate)
        if (idx === -1) {
          // No match — push as new item
          const next = [...s.undoStack, updated]
          if (next.length > MAX_STACK) next.shift()
          return { undoStack: next, redoStack: [] }
        }
        // Replace existing entry, keeping its position
        const next = [...s.undoStack]
        next[idx] = updated
        return { undoStack: next, redoStack: [] }
      })
      dropStaleToast()
    },

    async undo() {
      const { undoStack } = get()
      if (undoStack.length === 0 || _undoMutex) return
      const session = historyVersion
      _undoMutex = true
      const item = undoStack[undoStack.length - 1]!
      // Steps already there, so a failure can tell them from ones added while this ran (Q-085)
      const idsBefore = new Set(undoStack.map(i => i.id))
      set(s => ({
        undoStack: s.undoStack.slice(0, -1),
        redoStack: [...s.redoStack, item],
        toast: null,
        isUndoing: true,
      }))
      clearToast()
      try {
        // The change first: its note is voided only once the change is really undone (AUDIT-023)
        await item.undo()
        await applySideEffects(item.sideEffects, session, 'undo')
        if (session === historyVersion) _lastFailedUndo = null
      } catch (err) {
        if (session !== historyVersion) return
        rlog.error('UndoStore', 'Undo failed', err)
        // Read-only or a passing hiccup may clear up, so only a plain reason given twice counts as "can't work"
        const reason = isPassingFailure(err) ? '' : plainReason(err)
        if (reason && _lastFailedUndo === item) {
          _lastFailedUndo = null
          set(s => ({ redoStack: s.redoStack.filter(i => i !== item) }))
          showToast(`Undo didn't work: ${reason} That step was taken off the undo list.`)
        } else {
          _lastFailedUndo = item
          // Only the failed step goes back; steps added while it ran stay (Q-085)
          set(s => ({ undoStack: reinsert(s.undoStack, item, idsBefore), redoStack: s.redoStack.filter(i => i !== item) }))
          // Undo on this toast tries the same step again, if it's back on top
          const top = get().undoStack[get().undoStack.length - 1]
          showToast(failureText('Undo', err), top === item ? item.id : undefined)
        }
      } finally {
        finishUndo(session)
      }
    },

    async redo() {
      const { redoStack } = get()
      if (redoStack.length === 0 || _undoMutex) return
      const session = historyVersion
      _undoMutex = true
      const item = redoStack[redoStack.length - 1]!
      const idsBefore = new Set(get().undoStack.map(i => i.id))
      set(s => ({
        redoStack: s.redoStack.slice(0, -1),
        undoStack: [...s.undoStack, item],
        isUndoing: true,
      }))
      try {
        await item.redo()
        await applySideEffects(item.sideEffects, session, 'redo')
      } catch (err) {
        if (session !== historyVersion) return
        rlog.error('UndoStore', 'Redo failed', err)
        // The step goes back to be redone, unless a new step was made meanwhile (which ends redo);
        // either way steps added while it ran stay (Q-085)
        set(s => {
          const undoStack = s.undoStack.filter(i => i !== item)
          const changedSince = undoStack.some(i => !idsBefore.has(i.id))
          return { undoStack, redoStack: changedSince ? s.redoStack : [...s.redoStack, item] }
        })
        showToast(failureText('Redo', err))
      } finally {
        finishUndo(session)
      }
    },

    async undoTo(itemId: string) {
      if (_undoMutex) return  // Already in an undo operation
      const { undoStack } = get()
      const targetIdx = undoStack.findIndex(i => i.id === itemId)
      if (targetIdx === -1) return

      const session = historyVersion
      _undoMutex = true
      try {
        // Undo everything from the top of the stack down to and including itemId: exactly the steps
        // there now, newest first. A step added while this runs (a save landing) is never undone in
        // their place; if one lands on top, stop rather than undo past it (Q-085)
        const ids = undoStack.slice(targetIdx).map(i => i.id).reverse()
        for (const id of ids) {
          if (session !== historyVersion) return
          const { undoStack: currentStack } = get()
          const item = currentStack[currentStack.length - 1]
          if (!item || item.id !== id) break
          const idsBefore = new Set(currentStack.map(i => i.id))
          set(s => ({
            undoStack: s.undoStack.filter(i => i !== item),
            redoStack: [...s.redoStack, item],
            toast: null,
            isUndoing: true,
          }))
          try {
            await item.undo()
            await applySideEffects(item.sideEffects, session, 'undo')
          } catch (err) {
            if (session !== historyVersion) return
            // Earlier steps really were undone; this one wasn't, so it goes back on the undo stack
            rlog.error('UndoStore', 'undoTo partial failure:', err)
            set(s => ({ undoStack: reinsert(s.undoStack, item, idsBefore), redoStack: s.redoStack.filter(i => i.id !== item.id) }))
            const top = get().undoStack[get().undoStack.length - 1]
            showToast(failureText('Undo', err), top === item ? item.id : undefined)
            return
          }
        }
      } finally {
        finishUndo(session)
      }
    },

    async redoTo(itemId: string) {
      if (_undoMutex) return
      const { redoStack } = get()
      const targetIdx = redoStack.findIndex(i => i.id === itemId)
      if (targetIdx === -1) return

      const session = historyVersion
      _undoMutex = true
      try {
        // The redo stack's top is the next step to redo: redo from there down to itemId, oldest
        // change first, exactly the steps there now. A new step made meanwhile ends redo, so stop
        const ids = redoStack.slice(targetIdx).map(i => i.id).reverse()
        for (const id of ids) {
          if (session !== historyVersion) return
          const { redoStack: currentStack } = get()
          const item = currentStack[currentStack.length - 1]
          if (!item || item.id !== id) break
          const idsBefore = new Set(get().undoStack.map(i => i.id))
          set(s => ({
            redoStack: s.redoStack.filter(i => i !== item),
            undoStack: [...s.undoStack, item],
            isUndoing: true,
          }))
          try {
            await item.redo()
            await applySideEffects(item.sideEffects, session, 'redo')
          } catch (err) {
            if (session !== historyVersion) return
            // Earlier steps really were redone; this one goes back to be redone, as redo() does
            rlog.error('UndoStore', 'redoTo partial failure:', err)
            set(s => {
              const undoStack = s.undoStack.filter(i => i !== item)
              const changedSince = undoStack.some(i => !idsBefore.has(i.id))
              return { undoStack, redoStack: changedSince ? s.redoStack : [...s.redoStack, item] }
            })
            showToast(failureText('Redo', err))
            return
          }
        }
      } finally {
        finishUndo(session)
      }
    },

    async undoFromToast() {
      const { toast, undoStack } = get()
      if (!toast?.itemId) return
      if (undoStack[undoStack.length - 1]?.id !== toast.itemId) { clearToast(); return }
      await get().undo()
    },

    dismissToast() {
      clearToast()
    },

    holdToast(hold: boolean) {
      if (!get().toast) return
      if (hold) { if (toastTimeout) { clearTimeout(toastTimeout); toastTimeout = null } }
      else startToastTimer()
    },

    clear() {
      historyVersion++
      clearToast()
      _lastFailedUndo = null
      _undoMutex = false
      set({ undoStack: [], redoStack: [], isUndoing: false })
    },

    discardTop(itemId: string) {
      if (get().toast?.itemId === itemId) clearToast()
      set(s => ({ undoStack: s.undoStack.filter(i => i.id !== itemId), redoStack: s.redoStack.filter(i => i.id !== itemId) }))
    },

    discardForRecord(rowId: number) {
      const about = (i: UndoItem) => i.contextId === rowId
      const { undoStack, redoStack, toast } = get()
      if (toast?.itemId && [...undoStack, ...redoStack].some(i => i.id === toast.itemId && about(i))) clearToast()
      set(s => ({ undoStack: s.undoStack.filter(i => !about(i)), redoStack: s.redoStack.filter(i => !about(i)) }))
    },
  }
})
