import React, { useCallback, useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { AlertTriangle, FolderOpen, Trash2 } from 'lucide-react'
import { IPC } from '../../../shared/ipc-channels'
import type { LeftoverDocumentsStatus } from '../../../shared/ipc-contract'
import { safeInvoke } from '../../utils/safeInvoke'
import { friendlyError } from '../../utils/friendlyError'
import { useVocab } from '../../hooks/useVocab'
import { DangerButton, SecondaryButton } from '../ui/Button'
import { ConfirmDialog } from '../shared/ConfirmDialog'

/** "12 files", "1 file", "more than 10000 files" */
function filesText(s: LeftoverDocumentsStatus): string {
  if (s.more) return `more than ${s.count.toLocaleString()} files`
  return s.count === 1 ? '1 file' : `${s.count.toLocaleString()} files`
}

/**
 * Documents attached in Pulse 1.x were kept as ordinary files, and they are
 * still on disk, not encrypted (security sweep M2). Shown in Settings →
 * Security only while that folder holds files: how many, where, and buttons
 * to show the folder or remove them (asked first: it can't be undone).
 * Nothing is removed without the person choosing it.
 */
export function LeftoverDocumentsNotice(): React.ReactElement | null {
  const { t } = useVocab(null)
  const [status, setStatus] = useState<LeftoverDocumentsStatus | null>(null)
  const [asking, setAsking] = useState(false)

  const load = useCallback(async () => {
    const r = await safeInvoke(IPC.LEFTOVER_DOCS_STATUS)
    const d: unknown = r.ok ? r.data : null
    const valid = !!d && typeof d === 'object' && typeof (d as LeftoverDocumentsStatus).dir === 'string' && typeof (d as LeftoverDocumentsStatus).count === 'number'
    setStatus(valid ? d as LeftoverDocumentsStatus : null)
  }, [])
  useEffect(() => { void load() }, [load])

  if (!status) return null

  async function show() {
    const r = await safeInvoke(IPC.LEFTOVER_DOCS_SHOW)
    if (!r.ok) toast.error(friendlyError(r.error, "Pulse couldn't open the folder. You'll find it at the place shown."))
  }

  async function remove() {
    const r = await safeInvoke(IPC.LEFTOVER_DOCS_REMOVE)
    setAsking(false)
    if (r.ok) {
      toast.success('The old files were removed from this computer.')
      setStatus(null)
    } else {
      toast.error(friendlyError(r.error, "Pulse couldn't remove all of the old files. Try again."))
      void load()
    }
  }

  const files = filesText(status)
  return (
    <section aria-labelledby="leftover-docs-title" data-testid="leftover-docs"
      className="space-y-3 rounded-lg border-2 border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-4">
      <h3 id="leftover-docs-title" className="flex items-center gap-2 text-xl font-semibold text-amber-900 dark:text-amber-100">
        <AlertTriangle className="w-5 h-5 flex-shrink-0" aria-hidden="true" />
        Old files that aren&apos;t encrypted
      </h3>
      <p className="max-w-prose text-base text-slate-800 dark:text-slate-100">
        An earlier version of Pulse (version 1) kept attached documents as ordinary files. Pulse doesn&apos;t use them any more, but {files} from then {status.count === 1 && !status.more ? 'is' : 'are'} still on this computer, in this folder:
      </p>
      <p className="text-base font-mono break-all rounded-lg bg-white dark:bg-slate-800 px-3 py-2 text-slate-800 dark:text-slate-100" data-testid="leftover-docs-dir">{status.dir}</p>
      <p className="max-w-prose text-base text-slate-800 dark:text-slate-100">
        They aren&apos;t encrypted like the rest of your data, so anyone who can open this computer&apos;s files can read them. They aren&apos;t in your backups either. If you still need one, open the folder and add it to the {t('record')}&apos;s files in Pulse, or keep it somewhere safe, then remove the rest.
      </p>
      <div className="flex flex-wrap gap-2">
        <SecondaryButton icon={<FolderOpen className="w-4 h-4" />} onClick={() => void show()}>Show the folder</SecondaryButton>
        <DangerButton icon={<Trash2 className="w-4 h-4" />} onClick={() => setAsking(true)}>Remove these files…</DangerButton>
      </div>
      <ConfirmDialog
        open={asking}
        title="Remove the old files?"
        message={`This deletes the ${files} in that folder from this computer. They can't be brought back, and they aren't in any backup.`}
        confirmLabel="Remove them"
        onConfirm={remove}
        onCancel={() => setAsking(false)}
      />
    </section>
  )
}
