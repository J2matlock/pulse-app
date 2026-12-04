import React, { useState } from 'react'
import { HardDrive, AlertCircle } from 'lucide-react'
import { IPC } from '../../../shared/ipc-channels'
import type { SecondPlaceReminder, SecondPlaceStatus } from '../../../shared/backupPlace'
import { MS_PER_DAY } from '../../../shared/constants'
import { parseDbTimestamp } from '../../../shared/dates'
import { DIRECT_DRIVE_BACKUP } from '../../../shared/directDriveBackup'
import { safeInvoke } from '../../utils/safeInvoke'
import { useVocab } from '../../hooks/useVocab'
import { SecondaryButton } from '../ui/Button'
import { useSecondPlace, chooseSecondPlace, copyToSecondPlaceNow, when } from '../settings/SecondPlacePanel'
import { friendlyError } from '../../utils/friendlyError'
import toast from 'react-hot-toast'

/** Upload to Google Drive again, then read the dashboard line's status afresh */
async function uploadToCloudNow(): Promise<SecondPlaceStatus | null> {
  const r = await safeInvoke(IPC.CLOUD_BACKUP_UPLOAD_NOW)
  if (!r.ok) toast.error(friendlyError(r.error, "The backup couldn't be uploaded. Try again."))
  else if (r.data.lastError) toast.error(friendlyError(r.data.lastError, "The backup couldn't be uploaded. Try again."))
  else toast.success('A new encrypted backup is in your Google Drive.')
  const s = await safeInvoke(IPC.BACKUP_PLACE_STATUS)
  return s.ok ? s.data : null
}

const folderName = (dir: string): string => dir.split(/[\\/]/).filter(Boolean).pop() ?? dir

/**
 * The dashboard's line about copies outside this computer (6d): quiet while
 * they're current ("Last backup outside this computer: … in …"), and a
 * reminder with one button when there's no second place, its folder can't be
 * found, the last copy failed, or the last outside copy is too old.
 * "Remind me in 3 days" snoozes it; it comes back while the problem stays.
 */
export function BackupPlaceLine(): React.ReactElement | null {
  const { t } = useVocab(null)
  const { status, set } = useSecondPlace()
  const [busy, setBusy] = useState(false)
  if (!status) return null

  const action = async (fn: () => Promise<SecondPlaceStatus | null>) => {
    setBusy(true)
    try { const next = await fn(); if (next) set(next) } finally { setBusy(false) }
  }
  const snooze = async () => {
    const r = await safeInvoke(IPC.BACKUP_PLACE_SNOOZE)
    if (r.ok) set(r.data)
  }

  if (!status.reminder) {
    if (!status.lastOffsiteISO) return null
    const where = status.lastOffsitePath ? ` in ${status.lastOffsitePath.replace(/[\\/][^\\/]+$/, '')}` : ''
    return (
      <p className="flex items-center gap-2 mb-6 text-base text-slate-600 dark:text-slate-300" data-testid="backup-place-ok">
        <HardDrive className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">Last backup outside this computer: {when(status.lastOffsiteISO)}{where}</span>
      </p>
    )
  }

  // The folder copy worked (or there's no folder) but the Google Drive upload didn't (never in a build without it)
  const cloudFailed = DIRECT_DRIVE_BACKUP && status.reminder === 'failed' && !status.lastError && !!status.cloudError
  const days = status.lastOffsiteISO ? Math.max(0, Math.floor((Date.now() - parseDbTimestamp(status.lastOffsiteISO).getTime()) / MS_PER_DAY)) : null
  const TEXT: Record<SecondPlaceReminder, string> = {
    none: `Your ${t('record', { many: true })} are only on this computer. Choose a second place for backups, like a USB drive or a folder your cloud service keeps in sync.`,
    unreachable: `Pulse can't find your second place for backups ("${folderName(status.dir ?? '')}"). If it's a USB drive, plug it in, then try again.`,
    failed: cloudFailed
      ? `The last backup to Google Drive didn't work. ${status.cloudError ?? ''}`.trim()
      : `The last copy to your second place for backups didn't work. ${status.lastError ?? ''}`.trim(),
    stale: days === null ? 'There is no backup outside this computer yet.' : `Your last backup outside this computer was ${days} ${days === 1 ? 'day' : 'days'} ago.`,
  }
  const BUTTON: Record<SecondPlaceReminder, { label: string; run: () => Promise<SecondPlaceStatus | null> }> = {
    none: { label: 'Choose a second place…', run: chooseSecondPlace },
    unreachable: { label: 'Try again', run: copyToSecondPlaceNow },
    failed: cloudFailed ? { label: 'Try Google Drive again', run: uploadToCloudNow } : { label: 'Try again', run: copyToSecondPlaceNow },
    // Without a second place, "stale" means choosing one is the way to an outside copy
    stale: status.dir ? { label: 'Back up now', run: copyToSecondPlaceNow } : { label: 'Choose a second place…', run: chooseSecondPlace },
  }
  const button = BUTTON[status.reminder]
  return (
    <div role="status" data-testid="backup-place-reminder"
      className="flex flex-wrap items-center gap-3 mb-6 rounded-lg border border-amber-300 dark:border-amber-600 bg-amber-50 dark:bg-amber-900/30 px-4 py-3">
      <AlertCircle className="w-5 h-5 flex-shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
      <p className="flex-1 min-w-[12rem] text-base text-amber-900 dark:text-amber-100">{TEXT[status.reminder]}</p>
      <SecondaryButton size="compact" busy={busy} onClick={() => void action(button.run)}>{button.label}</SecondaryButton>
      <SecondaryButton size="compact" onClick={() => void snooze()}>Remind me in 3 days</SecondaryButton>
    </div>
  )
}

