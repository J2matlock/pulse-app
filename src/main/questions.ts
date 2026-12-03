/**
 * questions.ts — native question boxes that close when Pulse locks.
 *
 * A box asked from main ("…pdf is already attached. Attach it again?") is a
 * window of its own: the lock screen doesn't cover it, so it stayed on screen
 * with a file name from a record until someone clicked it, and a click then
 * acted on a closed database. Every open box is closed when the database
 * closes (lock, sleep, quit, restore), answering as its Cancel button.
 */
import { BrowserWindow, dialog, type MessageBoxOptions, type MessageBoxReturnValue } from 'electron'
import { registerCloseHook } from './database'

const open = new Set<AbortController>()

/** Close every question box still open; each answers as if Cancel was clicked */
export function closeOpenQuestions(): void {
  for (const c of open) c.abort()
  open.clear()
}

registerCloseHook(closeOpenQuestions)

/**
 * Ask with a native box over `win` (the focused window when not given; macOS
 * can only close a box that has one). Answers `cancelId` if Pulse locked or
 * closed while it was open, whatever was clicked.
 */
export async function askQuestion(options: MessageBoxOptions, win: BrowserWindow | null = BrowserWindow.getFocusedWindow()): Promise<MessageBoxReturnValue> {
  const ctl = new AbortController()
  open.add(ctl)
  try {
    const opts: MessageBoxOptions = { ...options, signal: ctl.signal }
    const answer = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
    return ctl.signal.aborted ? { response: options.cancelId ?? 0, checkboxChecked: false } : answer
  } finally {
    open.delete(ctl)
  }
}
