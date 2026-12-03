/**
 * Opening a template file (.pulse, a whole setup someone made): the main
 * process shows the file chooser and checks the file; the window only gets a
 * token for it and a summary. Pulse has no built-in templates, so this is the
 * one way a template comes in (besides double-clicking a file).
 */
import { useCallback, useState } from 'react'
import toast from 'react-hot-toast'
import { IPC } from '../../../shared/ipc-channels'
import type { StarterRef, StarterSummary } from '../../../shared/starters/schema'
import { safeInvoke } from '../../utils/safeInvoke'
import { friendlyError } from '../../utils/friendlyError'

export interface OpenedTemplate { source: StarterRef; summary: StarterSummary }

/** Said when the main process's reason isn't fit to show */
export const TEMPLATE_FILE_REFUSED = "We couldn't open that file. It may be damaged, or it isn't a Pulse template file (those end in .pulse)."

/** The file chooser: the opened file, why it was refused, or null when cancelled */
export async function pickTemplateFile(): Promise<{ opened: OpenedTemplate } | { error: string } | null> {
  try {
    const r = await safeInvoke(IPC.STARTER_OPEN_FILE)
    if (!r.ok) return { error: friendlyError(r.error, TEMPLATE_FILE_REFUSED) }
    return r.data ? { opened: r.data } : null
  } catch {
    return { error: TEMPLATE_FILE_REFUSED }
  }
}

/** For screens that show the apply dialog themselves: a refused file is a toast */
export function useTemplateFile(): { opened: OpenedTemplate | null; busy: boolean; open: () => Promise<void>; close: () => void } {
  const [opened, setOpened] = useState<OpenedTemplate | null>(null)
  const [busy, setBusy] = useState(false)
  const open = useCallback(async () => {
    setBusy(true)
    try {
      const res = await pickTemplateFile()
      if (res && 'error' in res) toast.error(friendlyError(res.error, TEMPLATE_FILE_REFUSED))
      else if (res) setOpened(res.opened)
    } finally { setBusy(false) }
  }, [])
  const close = useCallback(() => setOpened(null), [])
  return { opened, busy, open, close }
}
