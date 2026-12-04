import { useCallback, useEffect } from 'react'
import { useSettingsStore } from '../stores/settingsStore'
import { useUndoStore } from '../stores/undoStore'
import { useGridStore } from '../stores/gridStore'
import { isEditableElement } from '../utils/domHelpers'
import { pulseEvents } from '../events'
import { isMod, IS_MAC, keyOf } from '../utils/keys'
import { IPC } from '../../shared/ipc-channels'
import { featureNow } from './useFeature'
import { useHelpStore } from '../stores/helpStore'

/**
 * Global keyboard shortcuts: Ctrl+K (command palette), ? (shortcuts modal),
 * Ctrl+Z (undo), Ctrl+Y/Ctrl+Shift+Z (redo), Ctrl+Shift+D (dashboard), Ctrl+Shift+P (contacts),
 * Ctrl+Shift+T (new task), Ctrl+Shift+F (focus mode toggle),
 * Ctrl+H (find and replace), Ctrl+N (add new client), F1 (the help box).
 */
/**
 * Undo or redo. In a text field, that's the field's own typing history: the
 * browser does it on Windows and Linux; on a Mac (where the menu bar doesn't
 * grab Cmd+Z, see app-menu.ts) Pulse asks for it. Elsewhere it's Pulse's undo.
 * Returns true when the key press was handled here.
 */
function runUndo(kind: 'undo' | 'redo'): boolean {
  if (isEditableElement(document.activeElement)) {
    if (!IS_MAC) return false
    document.execCommand(kind)
    return true
  }
  void (kind === 'undo' ? useUndoStore.getState().undo() : useUndoStore.getState().redo())
  return true
}

export function useGlobalKeyboard(
  setCommandPaletteOpen: React.Dispatch<React.SetStateAction<boolean>>,
  setShortcutsOpen: React.Dispatch<React.SetStateAction<boolean>>,
  setGlobalTaskOpen: React.Dispatch<React.SetStateAction<boolean>>,
  /** False on the lock screen, password setup, first-run setup and the recovery reset */
  enabled = true,
): void {
  const handleGlobalKeyDown = useCallback((e: KeyboardEvent) => {
    if (!enabled) return
    // Focus mode covers the app: the palette, shortcuts list, task dialog and
    // new record would open hidden behind it
    const inFocusMode = useSettingsStore.getState().focusModeOpen
    // Letters compared small, so Caps Lock doesn't switch the shortcuts off
    const key = keyOf(e)
    // F1: the help box, from anywhere (it floats above focus mode and dialogs)
    if (e.key === 'F1' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      useHelpStore.getState().ask()
      return
    }
    // Ctrl+K — command palette
    if (isMod(e) && key === 'k' && !inFocusMode) {
      e.preventDefault()
      setCommandPaletteOpen(v => !v)
    }
    // Ctrl+Shift+D — Dashboard
    if (isMod(e) && e.shiftKey && key === 'd' && !inFocusMode) {
      e.preventDefault()
      window.location.hash = '#/dashboard'
    }
    // Ctrl+Shift+P — Contacts / Provider Directory
    if (isMod(e) && e.shiftKey && key === 'p' && featureNow('contactsDirectory') && !inFocusMode) {
      e.preventDefault()
      window.location.hash = '#/contacts'
    }
    // Ctrl+Shift+T — New Task (global overlay)
    if (isMod(e) && e.shiftKey && key === 't' && featureNow('tasks') && !inFocusMode) {
      e.preventDefault()
      setGlobalTaskOpen(true)
    }
    // Ctrl+Shift+F — Focus Mode toggle
    if (isMod(e) && e.shiftKey && key === 'f' && featureNow('focusMode')) {
      e.preventDefault()
      const cur = useSettingsStore.getState().focusModeOpen
      useSettingsStore.getState().setFocusModeOpen(!cur)
    }
    // Ctrl+Z — Undo; Ctrl+Y or Ctrl+Shift+Z — Redo (Cmd on a Mac)
    const isUndo = isMod(e) && !e.shiftKey && key === 'z'
    const isRedo = isMod(e) && (key === 'y' || (e.shiftKey && key === 'z'))
    if (isUndo || isRedo) {
      if (runUndo(isRedo ? 'redo' : 'undo')) e.preventDefault()
    }
    // Ctrl+H — Find and Replace (grid view only)
    if (isMod(e) && !e.shiftKey && key === 'h' && !inFocusMode) {
      const active = document.activeElement
      if (!isEditableElement(active)) {
        e.preventDefault()
        const route = window.location.hash.split('?')[0] ?? ''
        if (route === '#/' || route === '#/grid' || route.startsWith('#/grid/')) {
          pulseEvents.emit('toggle-find-replace')
        }
      }
    }
    // Ctrl+N — Add new client (grid view only)
    if (isMod(e) && !e.shiftKey && key === 'n' && !inFocusMode) {
      const active = document.activeElement
      if (!isEditableElement(active)) {
        const hash = window.location.hash.split('?')[0] ?? ''
        if (hash === '#/' || hash === '#/grid' || hash.startsWith('#/grid/')) {
          e.preventDefault()
          void useGridStore.getState().addRow()
        }
      }
    }
    // '?' shortcut — only when not in an input/textarea to avoid interfering with typing
    if (e.key === '?' && !e.ctrlKey && !e.metaKey && !inFocusMode) {
      const active = document.activeElement
      if (!isEditableElement(active)) {
        e.preventDefault()
        setShortcutsOpen(v => !v)
      }
    }
  }, [setCommandPaletteOpen, setShortcutsOpen, setGlobalTaskOpen, enabled])

  useEffect(() => {
    window.addEventListener('keydown', handleGlobalKeyDown)
    return () => window.removeEventListener('keydown', handleGlobalKeyDown)
  }, [handleGlobalKeyDown])

  useEffect(() => pulseEvents.on('palette:open', () => {
    if (enabled && !useSettingsStore.getState().focusModeOpen) setCommandPaletteOpen(true)
  }), [setCommandPaletteOpen, enabled])

  // A mouse's back and forward buttons move through the pages visited (audit N-14)
  useEffect(() => {
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3) { e.preventDefault(); window.history.back() }
      else if (e.button === 4) { e.preventDefault(); window.history.forward() }
    }
    window.addEventListener('mouseup', onMouse)
    return () => window.removeEventListener('mouseup', onMouse)
  }, [])

  // macOS menu bar: Edit → Undo / Redo clicked with the mouse
  useEffect(() => window.api.on(IPC.MENU_COMMAND, (cmd: unknown) => {
    if (cmd === 'undo' || cmd === 'redo') runUndo(cmd)
  }), [])
}
