/**
 * UndoToast — the toast for undoable actions, at the bottom of the app's one
 * toast column (ToastHost places it; other toasts stack above it), not over
 * the buttons in the middle (UX D-28). Shows a countdown bar and an [Undo]
 * button; it waits while the pointer or focus is on it. It never takes focus, so
 * Enter meant for the page doesn't land on it, and it says Ctrl+Z works too, for
 * whoever's hands stay on the keyboard (persona study R3).
 */
import React, { useEffect, useState } from 'react'
import { RotateCcw, X } from 'lucide-react'
import { motion } from 'motion/react'
import { MOTION, easeOut } from '../../utils/animations'
import { useShallow } from 'zustand/react/shallow'
import { useUndoStore, UNDO_TOAST_MS } from '../../stores/undoStore'
import { PrimaryButton, SecondaryButton, IconButton } from '../ui/Button'
import { modHelp } from '../../utils/keys'
import { ArchiveReasonDialog } from './ArchiveReasonDialog'

export function UndoToast(): React.ReactElement {
  // The dialog a toast's "Add a reason…" opens outlives the toast, so it's mounted here, not inside it
  const key = useUndoStore(s => s.toast?.itemId ?? s.toast?.description)
  return <><UndoToastBody key={key} /><ArchiveReasonDialog /></>
}

function UndoToastBody(): React.ReactElement | null {
  const { toast, undoFromToast, dismissToast, holdToast, topId } = useUndoStore(useShallow(s => ({
    toast: s.toast, undoFromToast: s.undoFromToast, dismissToast: s.dismissToast, holdToast: s.holdToast,
    topId: s.undoStack[s.undoStack.length - 1]?.id,
  })))
  // Moving the pointer away must not restart the timer while a keyboard
  // user is still on Undo (and moving focus must not cancel a hover).
  const [hover, setHover] = useState(false)
  const [focus, setFocus] = useState(false)
  const held = hover || focus
  useEffect(() => {
    if (!toast || !held) return
    holdToast(true)
    return () => {
      if (useUndoStore.getState().toast === toast) holdToast(false)
    }
  }, [toast, held, holdToast])

  if (!toast) return null

  const canUndo = !!toast.itemId && toast.itemId === topId
  const action = toast.action
  const dismiss = <IconButton label="Dismiss" size="compact" tone="inverse" icon={<X className="w-4 h-4" />} onClick={dismissToast} />

  return (
    // Each new toast rises 12 px into place (Q6); under reduced motion it only fades in
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: MOTION.enter, ease: easeOut }}
      className="flex min-w-[min(300px,92vw)] max-w-[420px] flex-col overflow-hidden rounded-lg shadow-2xl bg-slate-800 text-white"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocus(false) }}
      role="status"
      aria-live="polite"
    >
      {/* With a second button the words get their own line, so they aren't squeezed into a narrow column */}
      <div className={`flex gap-3 px-4 py-3 max-h-[45vh] overflow-y-auto ${action ? 'flex-col' : 'items-center'}`}>
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <span className="flex-1 text-base break-words min-w-0">
            {toast.description}
            {canUndo && <span className="text-slate-300"> · {modHelp('Ctrl+Z')} also undoes</span>}
          </span>
          {action && dismiss}
        </div>
        <div className="flex items-center justify-end gap-3">
          {action && (
            <SecondaryButton tone="inverse" onClick={() => { dismissToast(); action.run() }}>
              {action.label}
            </SecondaryButton>
          )}
          {canUndo && (
            <PrimaryButton tone="inverse" icon={<RotateCcw className="w-4 h-4" />} title={`Undo (${modHelp('Ctrl+Z')})`} aria-keyshortcuts="Control+Z" onClick={() => void undoFromToast()}>
              Undo
            </PrimaryButton>
          )}
          {!action && dismiss}
        </div>
      </div>
      {/* Countdown bar */}
      <div className="h-0.5 bg-slate-700">
        <div
          className={`h-full bg-blue-500 origin-left ${held ? '' : 'motion-undo-countdown'}`}
          style={{ animationDuration: `${UNDO_TOAST_MS}ms` }}
        />
      </div>
    </motion.div>
  )
}
