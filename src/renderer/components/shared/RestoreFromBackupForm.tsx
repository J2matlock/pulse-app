import React, { useEffect, useRef, useState } from 'react'
import { FolderOpen, Eye, EyeOff, CloudDownload } from 'lucide-react'
import toast from 'react-hot-toast'
import { usePlatform, cloudFolderAdvice } from '../../utils/platformText'
import { ToastIcon } from './ToastHost'
import { IPC } from '../../../shared/ipc-channels'
import { safeInvoke } from '../../utils/safeInvoke'
import { useSettingsStore } from '../../stores/settingsStore'
import { friendlyError } from '../../utils/friendlyError'
import { PasswordStrength } from './PasswordStrength'
import { checkNewPassword, checkPasswordHint } from '../../../shared/passwordPolicy'
import { parseDbOpenFailure, dbOpenFailureText } from '../../../shared/dbOpen'
import { PRODUCT_NAME } from '../../../shared/constants'
import { DIRECT_DRIVE_BACKUP } from '../../../shared/directDriveBackup'
import { SecondaryButton } from '../ui/Button'

interface RestoreFromBackupFormProps {
  onCancel: () => void
  onRestored: (info: { safetyPath?: string }) => void
  /** The containing dialog must stay open once main starts replacing the data. */
  onBusyChange?: (busy: boolean) => void
  /**
   * 'new-install' (default): no usable Pulse sign-in on this computer.
   * 'replace': Pulse is set up and unlocked; the backup came from another
   * Pulse, and the current data is kept as a safety copy first.
   */
  mode?: 'new-install' | 'replace'
  initialBackupPath?: string
}

/**
 * Restore a .pulse-backup on a computer with no usable Pulse sign-in data
 * (new computer, reinstalled Windows, or a data folder copied from elsewhere).
 * The backup is unlocked with the password or recovery key it was made with,
 * then protected with a password for this computer.
 */
export function RestoreFromBackupForm({ onCancel, onRestored, onBusyChange, mode = 'new-install', initialBackupPath = '' }: RestoreFromBackupFormProps): React.ReactElement {
  const [backupPath, setBackupPath] = useState(initialBackupPath)
  const [secret, setSecret] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [hint, setHint] = useState('')
  const [showSecrets, setShowSecrets] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const restoring = useRef(false)
  const [error, setError] = useState<string | null>(null)
  // What's still missing, said on submit instead of a silently greyed-out button (as in password setup, F-25)
  const [missing, setMissing] = useState<string | null>(null)
  const [showCloudPull, setShowCloudPull] = useState(false)
  const [googleClientId, setGoogleClientId] = useState('')
  const [googleClientSecret, setGoogleClientSecret] = useState('')
  const [cloudBusy, setCloudBusy] = useState(false)
  const platform = usePlatform()
  // A copy downloaded from Google Drive is a full backup with its key envelope: it goes when the form closes
  const downloadedFromCloud = useRef(false)
  useEffect(() => () => {
    if (downloadedFromCloud.current) void safeInvoke(IPC.CLOUD_BACKUP_DISCARD_DOWNLOAD)
  }, [])

  async function downloadFromGoogleDrive() {
    if (cloudBusy || choosing || restoring.current) return
    setCloudBusy(true)
    setError(null)
    setMissing(null)
    try {
      const res = await safeInvoke(IPC.CLOUD_BACKUP_DOWNLOAD_RESTORE, {
        provider: 'google_drive',
        ...(googleClientId.trim() ? { googleClientId: googleClientId.trim() } : {}),
        ...(googleClientSecret.trim() ? { googleClientSecret: googleClientSecret.trim() } : {}),
      })
      if (!res.ok) {
        setError(friendlyError(res.error, "We couldn't download your Google Drive backup — check your internet connection and try again."))
        return
      }
      downloadedFromCloud.current = true
      setBackupPath(res.data.filePath)
      setShowCloudPull(false)
      toast.success('Google Drive backup downloaded — enter your Pulse password or recovery key below to unlock it.')
    } finally {
      setCloudBusy(false)
    }
  }

  const passwordsMatch = password === confirm

  async function chooseFile() {
    if (choosing || cloudBusy || restoring.current) return
    setChoosing(true)
    try {
      const res = await safeInvoke(IPC.APP_SHOW_FILE_DIALOG, {
        title: 'Choose a Pulse backup',
        properties: ['openFile'],
        filters: [
          { name: 'Pulse backup', extensions: ['pulse-backup'] },
          // Some file pickers hide capitalized endings under the default filter.
          { name: 'All files', extensions: ['*'] },
        ],
      })
      if (res.ok && !res.data.canceled && res.data.filePaths[0]) {
        setBackupPath(res.data.filePaths[0])
        setError(null)
        setMissing(null)
      }
    } finally {
      setChoosing(false)
    }
  }

  function handleRestoreError(error: string) {
    const kind = parseDbOpenFailure(error)
    if (!kind) {
      setError(friendlyError(error, "We couldn't restore that backup — try again, or choose a different one"))
      return
    }
    // The new sign-in is already committed. A Settings restore may have
    // received AUTH_FORCE_LOCK and unmounted this form before the reply.
    setSecret('')
    setPassword('')
    setConfirm('')
    setHint('')
    const state = useSettingsStore.getState()
    if (mode === 'new-install' || !state.isLocked) void state.lock('forced')
    toast.error(`Your backup was restored. Sign in with the new password you just chose. ${dbOpenFailureText(kind, PRODUCT_NAME)}`, { duration: 15000, toasterId: 'locked' })
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (restoring.current || choosing || cloudBusy) return
    // Read what's actually in the boxes: a password manager or autofill can fill
    // them without the change events that keep the state up to date
    const form = e.currentTarget as HTMLFormElement
    const boxValue = (id: string, fallback: string) => (form.querySelector<HTMLInputElement>(`#${id}`)?.value ?? fallback)
    const secretNow = boxValue('restore-secret', secret)
    const pwNow = boxValue('restore-new-password', password)
    const confirmNow = boxValue('restore-confirm', confirm)
    if (secretNow !== secret) setSecret(secretNow)
    if (pwNow !== password) setPassword(pwNow)
    if (confirmNow !== confirm) setConfirm(confirmNow)
    const pw = checkNewPassword(pwNow)
    const gap = backupPath === '' ? 'Choose the backup file first (step 1).'
      : secretNow === '' ? 'Type the password or recovery key this backup was made with (step 2).'
      : !pw.ok ? (pw.message ?? 'Choose a longer password.')
      : pwNow !== confirmNow ? "The two new passwords don't match. Type the same password in both boxes."
      : checkPasswordHint(pwNow, hint) ?? checkPasswordHint(secretNow, hint)
    setMissing(gap)
    if (gap) return
    restoring.current = true
    setIsSubmitting(true)
    setShowSecrets(false)
    onBusyChange?.(true)
    setError(null)
    try {
      let info: { safetyPath?: string } = {}
      let cloudWarning: string | null = null
      if (mode === 'replace') {
        const res = await safeInvoke(IPC.BACKUP_RESTORE_OTHER, backupPath, secretNow, pwNow, hint)
        if (!res.ok) return handleRestoreError(res.error)
        info = { safetyPath: res.data.safetyPath }
      } else {
        const res = await safeInvoke(IPC.AUTH_RESTORE_FROM_BACKUP, backupPath, secretNow, pwNow, hint)
        if (!res.ok) return handleRestoreError(res.error)
        cloudWarning = res.data.cloudWarning
      }
      setSecret('')
      setPassword('')
      setConfirm('')
      setHint('')
      // Main has opened the database. Leave the lock screen immediately so
      // Ctrl+L and inactivity locking work while the person reads the advice.
      onRestored(info)
      if (mode === 'new-install') toast.success('Your backup has been restored.')
      if (cloudWarning) {
        toast(cloudFolderAdvice(cloudWarning, platform), { duration: 20000, icon: <ToastIcon kind="warning" /> })
      }
    } catch {
      setError("We couldn't restore that backup — try again")
    } finally {
      restoring.current = false
      setIsSubmitting(false)
      onBusyChange?.(false)
    }
  }

  const fileName = backupPath.split(/[\\/]/).pop()

  return (
    <form onSubmit={handleSubmit} className="space-y-5" aria-busy={isSubmitting}>
      <div>
        <p className="block text-base font-medium text-slate-700 dark:text-slate-300 mb-2">1. Backup file</p>
        <button type="button" className="btn-secondary w-full justify-start gap-2" style={{ minHeight: 44 }} onClick={chooseFile} disabled={isSubmitting || choosing || cloudBusy}>
          <FolderOpen className="w-5 h-5 flex-shrink-0" />
          <span className="truncate">{fileName || 'Choose a .pulse-backup file…'}</span>
        </button>
        {/* Pulse 4.0 has no direct Google Drive: a synced folder's copy is chosen like any file */}
        {!DIRECT_DRIVE_BACKUP && (
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300" data-testid="restore-synced-folder-hint">
            Backups in a folder that Google Drive, OneDrive or Dropbox keeps in sync: install that app on this computer, let it finish syncing, then choose the newest .pulse-backup file in that folder.
          </p>
        )}
        {DIRECT_DRIVE_BACKUP && <div className="mt-2">
          <button
            disabled={isSubmitting}
            type="button"
            className="hit-44 inline-flex items-center gap-1 text-sm font-medium text-blue-700 dark:text-blue-300 hover:underline"
            onClick={() => setShowCloudPull(v => !v)}
          >
            <CloudDownload className="w-4 h-4" aria-hidden="true" />
            {showCloudPull ? 'Hide Google Drive download' : 'Download from Google Drive…'}
          </button>
          {showCloudPull && (
            <div className="mt-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50 p-3 space-y-2">
              <p className="text-sm text-slate-600 dark:text-slate-300">
                If your backups were saved to a synced Google Drive, OneDrive, or Dropbox folder, click <strong>Choose a .pulse-backup file…</strong> above and select that file directly. Use direct download below only if you connected a custom Google OAuth app.
              </p>
              <label className="block">
                <span className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">
                  Google OAuth desktop app key (optional if already set)
                </span>
                <input
                  disabled={isSubmitting}
                  type="text"
                  className="input w-full font-mono text-sm"
                  placeholder="Google OAuth desktop app key"
                  value={googleClientId}
                  onChange={e => setGoogleClientId(e.target.value)}
                />
              </label>
              <label className="block">
                <span className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">
                  Google OAuth app secret (if required)
                </span>
                <input
                  disabled={isSubmitting}
                  type="password"
                  className="input w-full font-mono text-sm"
                  placeholder="Google OAuth app secret"
                  value={googleClientSecret}
                  onChange={e => setGoogleClientSecret(e.target.value)}
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <SecondaryButton
                  size="compact"
                  disabled={isSubmitting || cloudBusy || choosing}
                  onClick={() => void downloadFromGoogleDrive()}
                >
                  {cloudBusy ? 'Downloading…' : 'Download from Google Drive'}
                </SecondaryButton>
              </div>
            </div>
          )}
        </div>}
      </div>

      <div>
        <label htmlFor="restore-secret" className="block text-base font-medium text-slate-700 dark:text-slate-300 mb-2">
          2. Password or recovery key for this backup
        </label>
        <div className="relative">
          <input
            disabled={isSubmitting}
            id="restore-secret"
            type={showSecrets ? 'text' : 'password'}
            className="input pr-12"
            value={secret}
            onChange={e => setSecret(e.target.value)}
            placeholder="Password or recovery key"
            aria-describedby="restore-secret-help"
            autoComplete="off"
          />
          <button
            disabled={isSubmitting}
            type="button"
            className="hit-44 absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 dark:text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            onClick={() => setShowSecrets(v => !v)}
            title={showSecrets ? 'Hide' : 'Show'}
            aria-label={showSecrets ? 'Hide password' : 'Show password'}
          >
            {showSecrets ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
          </button>
        </div>
        <p id="restore-secret-help" className="text-sm text-slate-600 dark:text-slate-300 mt-1">
          Use the password you had when this backup was made.
        </p>
      </div>

      <div>
        <label htmlFor="restore-new-password" className="block text-base font-medium text-slate-700 dark:text-slate-300 mb-2">
          {mode === 'replace' ? '3. Your Pulse password from now on' : '3. Password for this computer'}
        </label>
        <input
          disabled={isSubmitting}
          id="restore-new-password"
          type={showSecrets ? 'text' : 'password'}
          className="input"
          value={password}
          onChange={e => setPassword(e.target.value)}
          placeholder="At least 12 characters"
          aria-describedby="restore-new-password-help"
          autoComplete="new-password"
        />
        <PasswordStrength password={password} id="restore-new-password-help" />
        <input
          disabled={isSubmitting}
          type={showSecrets ? 'text' : 'password'}
          className="input mt-3"
          value={confirm}
          onChange={e => setConfirm(e.target.value)}
          id="restore-confirm"
          placeholder="Re-enter password"
          aria-label="Confirm password"
          autoComplete="new-password"
        />
        {confirm.length > 0 && !passwordsMatch && <p className="text-red-600 dark:text-red-400 text-base mt-1">Passwords do not match</p>}
        <input
          disabled={isSubmitting}
          type="text"
          className="input mt-3"
          value={hint}
          onChange={e => setHint(e.target.value)}
          placeholder="Password hint (optional)"
          aria-label="Password hint"
          autoComplete="off"
        />
      </div>

      {missing && <p role="alert" className="text-base text-red-700 dark:text-red-300">{missing}</p>}

      {error && (
        <div role="alert" className="bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-700 rounded-lg p-3 text-base text-red-800 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="flex gap-3">
        <button type="button" className="btn-secondary flex-1" onClick={onCancel} disabled={isSubmitting}>Cancel</button>
        <button type="submit" className="btn-primary flex-1" disabled={isSubmitting || choosing || cloudBusy}>
          {isSubmitting ? 'Restoring…' : 'Restore backup'}
        </button>
      </div>
    </form>
  )
}
