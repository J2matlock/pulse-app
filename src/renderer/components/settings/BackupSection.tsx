import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  RotateCcw, FolderOpen, Play, Upload, Download, CheckCircle, Loader2, HardDrive,
} from 'lucide-react'
import { isMod, keyOf } from '../../utils/keys'
import { useUndoStore } from '../../stores/undoStore'
import { IPC } from '../../../shared/ipc-channels'
import { safeInvoke } from '../../utils/safeInvoke'
import toast from 'react-hot-toast'
import { ConfirmDialog } from '../shared/ConfirmDialog'
import { Dialog } from '../ui/Dialog'
import { LoadingOverlay } from '../shared/LoadingSpinner'
import { parseDbTimestamp } from '../../../shared/dates'
import { isPulseBackupPath } from '../../../shared/fileName'
import { AUTO_BACKUP } from '../../../shared/help/behavior'
import { MoveComputerWizard } from './MoveComputerWizard'
import { MoreSettings } from './MoreSettings'
import { RestoreFromBackupForm } from '../shared/RestoreFromBackupForm'
import { useVocab } from '../../hooks/useVocab'
import { useBackupStatusStore } from '../../stores/backupStatusStore'
import { friendlyError } from '../../utils/friendlyError'
import { saveBackupArchive } from '../../utils/saveBackupArchive'
import { showBackupSaved } from '../shared/BackupSavedToast'
import { PrimaryButton, SecondaryButton } from '../ui/Button'
import { EmptyState } from '../shared/EmptyState'
import { SecondPlacePanel } from './SecondPlacePanel'
import { CloudBackupPanel } from './CloudBackupPanel'
import { pulseEvents } from '../../events'
import { ExplainOptions } from '../help/ExplainOptions'

interface BackupPreviewData {
  gridCount: number
  rowCount: number
  /** When the backup was made (null when it can't be told) */
  madeAt: string | null
  appVersion: string | null
}

interface AutoBackupEntry {
  path: string
  filename: string
  timestamp: Date
  sizeBytes: number
}

interface ScheduledConfig {
  enabled: boolean
  intervalHours: number
  destinationDir: string
  lastRunISO: string | null
  lastError?: string | null
  lastAttemptISO?: string | null
  /** What the last tidy-up of a folder outside Pulse's own left alone */
  lastPrune?: { leftAlone: number; couldNotRemove: number } | null
}

const LARGE_BACKUP_BYTES = 500 * 1024 * 1024

/** `dir` is `parent` or a folder under it (so "/data2" isn't inside "/data") */
function isInside(dir: string, parent: string): boolean {
  return dir === parent || (dir.startsWith(parent) && /^[\\/]/.test(dir.slice(parent.length)))
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

// HashRouter and the global shortcuts also receive keys and mouse buttons
// outside the dialog. Keep Settings mounted through the handoff to Restart.
function useRestoreGuard(active: boolean, finished: boolean): void {
  useLayoutEffect(() => {
    if (!active) return
    const panel = document.querySelector<HTMLElement>('[data-restore-active]')
    if (!panel) return
    const focusTarget = panel.querySelector<HTMLElement>('[data-restore-restart]') ?? panel
    focusTarget.focus()
    const url = window.location.href
    const state = window.history.state
    function stop(e: Event) {
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    function guardKey(e: KeyboardEvent) {
      if (isMod(e) && !e.shiftKey && keyOf(e) === 'l') return // manual lock
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.key === 'Tab') return // handled by the dialog's focus trap
        if (finished && e.target === focusTarget && (e.key === 'Enter' || e.key === ' ')) return
      }
      stop(e)
    }
    function guardPointer(e: MouseEvent) {
      if (e.button === 3 || e.button === 4 || !(e.target instanceof Node && panel?.contains(e.target))) stop(e)
    }
    function guardFocus(e: FocusEvent) {
      if (e.target instanceof Node && !panel?.contains(e.target)) focusTarget.focus()
    }
    function keepRoute(e: Event) {
      stop(e)
      if (window.location.href !== url) window.history.replaceState(state, '', url)
    }
    window.addEventListener('keydown', guardKey, true)
    window.addEventListener('pointerdown', guardPointer, true)
    window.addEventListener('click', guardPointer, true)
    window.addEventListener('mouseup', guardPointer, true)
    window.addEventListener('focusin', guardFocus, true)
    window.addEventListener('popstate', keepRoute, true)
    window.addEventListener('hashchange', keepRoute, true)
    return () => {
      window.removeEventListener('keydown', guardKey, true)
      window.removeEventListener('pointerdown', guardPointer, true)
      window.removeEventListener('click', guardPointer, true)
      window.removeEventListener('mouseup', guardPointer, true)
      window.removeEventListener('focusin', guardFocus, true)
      window.removeEventListener('popstate', keepRoute, true)
      window.removeEventListener('hashchange', keepRoute, true)
    }
  }, [active, finished])
}

interface BackupSectionProps {
  saveSetting: (key: string, value: string) => Promise<void>
  /** Jump to another Settings section (the move wizard links to Security) */
  onGoToSection?: (section: 'security') => void
}

export function BackupSection({ saveSetting, onGoToSection }: BackupSectionProps): React.ReactElement {
  const { t } = useVocab(null)
  const [showMove, setShowMove] = useState(false)
  const [backupInfo, setBackupInfo] = useState<{ lastAuto: string | null; autoCount: number; lastAutoBackupFailed?: boolean; lastAutoBackupError?: string | null; dbSize?: number; folderBytes?: number; driveFreeBytes?: number | null } | null>(null)
  const [autoBackups, setAutoBackups] = useState<AutoBackupEntry[]>([])
  const [scheduledConfig, setScheduledConfig] = useState<ScheduledConfig>({
    enabled: false, intervalHours: 24, destinationDir: '', lastRunISO: null
  })
  const [restoreTarget, setRestoreTarget] = useState<{ path: string; label: string } | null>(null)
  const [restoring, setRestoring] = useState(false)
  const [restoreResult, setRestoreResult] = useState<{ safetyPath: string; otherPulse?: boolean } | null>(null)
  // A backup made by another Pulse, waiting for that Pulse's password or recovery key
  const [otherPulsePath, setOtherPulsePath] = useState<string | null>(null)
  const [runningBackup, setRunningBackup] = useState(false)
  const [runningScheduled, setRunningScheduled] = useState(false)
  // Reminders are on unless the user switched them off
  const [backupReminderEnabled, setBackupReminderEnabled] = useState(true)
  const [lastOffsiteISO, setLastOffsiteISO] = useState<string | null>(null)
  const [lastOffsitePath, setLastOffsitePath] = useState<string | null>(null)
  const [backupReminderDays, setBackupReminderDays] = useState(7)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [validatingDestination, setValidatingDestination] = useState(false)
  // The folder the database lives in: scheduled copies kept there defeat the point (E-11)
  const [dataDir, setDataDir] = useState<string | null>(null)
  const [backupPreview, setBackupPreview] = useState<BackupPreviewData | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const restoreActive = restoring || restoreResult != null
  const restoreUnavailable = previewLoading || restoreActive || !!restoreTarget || !!otherPulsePath
  const restoreTrigger = useRef<HTMLButtonElement | null>(null)
  useRestoreGuard(restoreActive, restoreResult != null)
  useEffect(() => {
    if (!restoreUnavailable) {
      restoreTrigger.current?.focus()
      restoreTrigger.current = null
    }
  }, [restoreUnavailable])

  // Load backup info and settings on mount
  useEffect(() => {
    async function load() {
      const res = await safeInvoke(IPC.BACKUP_GET_INFO)
      if (res.ok) {
        setBackupInfo({ lastAuto: res.data.lastAutoBackup, autoCount: res.data.autoBackupCount, lastAutoBackupFailed: res.data.lastAutoBackupFailed, lastAutoBackupError: res.data.lastAutoBackupError, dbSize: res.data.dbSize, folderBytes: res.data.backupFolderBytes, driveFreeBytes: res.data.backupDriveFreeBytes })
        setDataDir(res.data.dbPath ? res.data.dbPath.replace(/[\\/][^\\/]+$/, '') : null)
      }
      const listRes = await safeInvoke(IPC.BACKUP_AUTO_LIST)
      if (listRes.ok) setAutoBackups(listRes.data)
      const cfgRes = await safeInvoke(IPC.BACKUP_SCHEDULED_GET_CONFIG)
      if (cfgRes.ok) setScheduledConfig(cfgRes.data)
      await refreshOffsite()

      // Load reminder settings
      const settingsRes = await safeInvoke(IPC.SETTINGS_GET_ALL)
      if (settingsRes.ok) {
        setBackupReminderEnabled(settingsRes.data.backup_reminder_enabled !== 'false')
        if (settingsRes.data.backup_reminder_days) setBackupReminderDays(Number(settingsRes.data.backup_reminder_days) || 7)
      }
    }
    load()
  }, [])

  async function refreshOffsite() {
    const statusRes = await safeInvoke(IPC.BACKUP_GET_STATUS)
    if (statusRes.ok) {
      setLastOffsiteISO(statusRes.data.lastOffsiteISO)
      setLastOffsitePath(statusRes.data.lastOffsitePath ?? null)
      useBackupStatusStore.setState({ status: statusRes.data, loadedAt: Date.now() })
    }
  }

  async function handleManualBackup() {
    setRunningBackup(true)
    try {
      const res = await saveBackupArchive()
      if (res.status === 'saved') {
        showBackupSaved(res.path)
        await refreshOffsite()
        pulseEvents.emit('backup-place:changed')
      } else if (res.status === 'failed') {
        toast.error(friendlyError(res.error, 'The backup couldn\'t be saved. Try again, or choose a different folder.'))
      }
    } finally {
      setRunningBackup(false)
    }
  }

  // One picker or verification at a time. A late answer from another
  // backup must never replace the confirmation or the restart dialog.
  async function prepareRestore(trigger: HTMLButtonElement, entry?: AutoBackupEntry) {
    if (restoreUnavailable) return
    restoreTrigger.current = trigger
    setPreviewLoading(true)
    try {
      if (entry) await initiateRestore(entry.path, new Date(entry.timestamp).toLocaleString())
      else await handleLoadBackupFile()
    } finally {
      setPreviewLoading(false)
    }
  }

  async function initiateRestore(path: string, label: string) {
    const verifyRes = await safeInvoke(IPC.BACKUP_VERIFY, path)
    if (verifyRes.ok && !verifyRes.data.valid && verifyRes.data.otherPulse) {
      setOtherPulsePath(path)
      return
    }
    if (!verifyRes.ok || !verifyRes.data.valid) {
      const message = isPulseBackupPath(path) || /\.db$/i.test(path)
        ? "Pulse can't open this file. It may be damaged, may not be a Pulse backup, or may have been made by an older Pulse on another computer (restore those on that computer)."
        : "Pulse can't open this file. Choose the original .pulse-backup file without unzipping it, or an automatic .db backup from this computer."
      toast.error(message, { duration: 10000 })
      return
    }
    setBackupPreview(null)
    const previewRes = await safeInvoke(IPC.BACKUP_PREVIEW, path)
    if (previewRes.ok) {
      setBackupPreview(previewRes.data)
    }
    // If preview fails, we still allow restore — just without preview info
    setRestoreTarget({ path, label })
  }

  async function executeRestore() {
    if (!restoreTarget || restoring || restoreResult) return
    const target = restoreTarget
    setRestoreTarget(null)
    setRestoring(true)
    try {
      const channel = isPulseBackupPath(target.path) ? IPC.BACKUP_RESTORE_FILE : IPC.BACKUP_RESTORE_AUTO
      const res = await safeInvoke(channel, target.path)
      if (res.ok) {
        useUndoStore.getState().clear()
        setRestoreResult({ safetyPath: res.data.safetyPath })
      } else {
        // Main says why in plain words ("This file is damaged…"); your data is unchanged either way
        toast.error(friendlyError(res.error, 'Restore failed. Please try a different backup.'))
      }
    } catch {
      toast.error("Pulse couldn't finish the restore. Close and reopen Pulse to check your data.")
    } finally {
      setRestoring(false)
    }
  }

  async function restartAfterRestore() {
    const result = await safeInvoke(IPC.APP_RELAUNCH)
    if (!result.ok) toast.error("Pulse couldn't restart. Close and reopen Pulse to see your restored data.")
  }

  async function handleLoadBackupFile() {
    const dialogRes = await safeInvoke(IPC.APP_SHOW_FILE_DIALOG, {
      title: 'Choose a backup file',
      properties: ['openFile'],
      filters: [
        { name: 'All files', extensions: ['*'] }
      ]
    })
    if (!dialogRes.ok || dialogRes.data.canceled || !dialogRes.data.filePaths?.length) return
    const path = dialogRes.data.filePaths[0]!
    await initiateRestore(path, path.split(/[\\/]/).pop() ?? path)
  }

  /** The copies would sit next to the database (the default folder, or one inside the data folder) */
  const destinationBesideData = !scheduledConfig.destinationDir || (dataDir !== null && isInside(scheduledConfig.destinationDir, dataDir))

  async function handleScheduledDestinationChange(config: ScheduledConfig = scheduledConfig) {
    const dialogRes = await safeInvoke(IPC.APP_SHOW_FILE_DIALOG, {
      title: 'Where should the copies go? Pick a different drive or a network folder.',
      properties: ['openDirectory']
    })
    if (!dialogRes.ok || dialogRes.data.canceled || !dialogRes.data.filePaths?.length) return
    const dir = dialogRes.data.filePaths[0]!
    setValidationError(null)
    setValidatingDestination(true)
    const valRes = await safeInvoke(IPC.BACKUP_VALIDATE_DESTINATION, dir)
    if (!valRes.ok || !valRes.data.valid) {
      setValidationError(valRes.ok ? (valRes.data.error || 'This folder is not writable. Choose a different location.') : 'Could not validate this folder. Choose a different location.')
      setValidatingDestination(false)
      return
    }
    setValidatingDestination(false)
    saveScheduledConfig({ ...config, destinationDir: dir })
    setScheduledConfig(prev => ({ ...prev, destinationDir: dir }))
  }

  /** Turning the schedule on with the default folder asks where the copies should go straight away (E-11) */
  function toggleScheduled(enabled: boolean) {
    const next = { ...scheduledConfig, enabled }
    setScheduledConfig(next)
    saveScheduledConfig(next)
    if (enabled && destinationBesideData) void handleScheduledDestinationChange(next)
  }

  // Saved straight away: every change here is a single click, and a delayed
  // save was lost when the user switched tabs within half a second
  function saveScheduledConfig(config: ScheduledConfig) {
    void safeInvoke(IPC.BACKUP_SCHEDULED_SET_CONFIG, config).then(res => {
      if (!res.ok) toast.error('We couldn\'t save your backup settings. Try again.')
    })
  }

  function updateScheduledConfig(updates: Partial<ScheduledConfig>) {
    const next = { ...scheduledConfig, ...updates }
    setScheduledConfig(next)
    saveScheduledConfig(next)
  }

  async function handleRunScheduledNow() {
    if (runningScheduled) return
    setRunningScheduled(true)
    try {
      const runRes = await safeInvoke(IPC.BACKUP_SCHEDULED_RUN_NOW)
      if (runRes.ok && runRes.data.ran) {
        toast.success(`Backup saved to ${runRes.data.destPath ?? 'your backup folder'}.`)
        setScheduledConfig(prev => ({ ...prev, lastRunISO: runRes.data.lastRunISO ?? new Date().toISOString(), lastError: null }))
        await refreshOffsite()
      } else {
        const reason = runRes.ok ? (runRes.data.error ?? '') : runRes.error
        toast.error(`The backup didn't run. ${reason}`.trim())
        if (runRes.ok) setScheduledConfig(prev => ({ ...prev, lastError: reason || 'The backup couldn\'t be saved.' }))
      }
    } finally {
      setRunningScheduled(false)
    }
  }

  return (
    <>
      <div className="flex items-center gap-3 flex-wrap">
        <h2 className="text-xl font-semibold text-slate-800 dark:text-slate-100 flex-1">Backup</h2>
        <SecondaryButton size="compact" onClick={() => setShowMove(true)}>Move to a new computer…</SecondaryButton>
      </div>
      <MoveComputerWizard open={showMove} onClose={() => setShowMove(false)} onGoToSecurity={onGoToSection ? () => onGoToSection('security') : undefined} />

      {/* The one safety action everyone needs, always visible; space, not a box, sets it apart (Q8) */}
      <div>
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex-1 min-w-[12rem]">
            <p className="text-base text-slate-700 dark:text-slate-300">
              Save a copy of everything to a USB drive or another folder.
            </p>
            <p className="text-sm text-slate-600 dark:text-slate-400" data-testid="last-offsite">
              {lastOffsiteISO
                ? `Last backup saved to another place: ${parseDbTimestamp(lastOffsiteISO).toLocaleString()}${lastOffsitePath ? `, in ${lastOffsitePath.replace(/[\\/][^\\/]+$/, '')}` : ''}`
                : 'No backup saved to another place yet.'}
            </p>
          </div>
          <PrimaryButton onClick={() => void handleManualBackup()} busy={runningBackup}
            icon={runningBackup ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}>
            {runningBackup ? 'Backing up…' : 'Back up now…'}
          </PrimaryButton>
        </div>
      </div>

      {/* A copy outside this computer, made without thinking about it (6d) */}
      <div className="pt-4 border-t border-slate-200 dark:border-slate-700">
        <SecondPlacePanel mode="settings" />
      </div>

      {/* Synced cloud folders (and direct Google Drive in a build that has it) */}
      <div className="pt-4 border-t border-slate-200 dark:border-slate-700">
        <CloudBackupPanel />
      </div>

      <ExplainOptions topic="backup-how" />
      <p className="max-w-prose text-base text-slate-600 dark:text-slate-300">
        Before a big change, use <strong>Back up now…</strong> to save a copy wherever you choose. For regular copies in another folder, set up <strong>Scheduled backups</strong>.
      </p>

      {/* Files live inside the database, so a big one makes every backup big */}
      {(backupInfo?.dbSize ?? 0) > LARGE_BACKUP_BYTES && (
        <p className="rounded-lg border border-amber-300 dark:border-amber-600 bg-amber-50 dark:bg-amber-900/30 px-4 py-3 text-base text-amber-900 dark:text-amber-100">
          Your data is {formatBytes(backupInfo!.dbSize!)}, so each backup needs that much room and takes longer. Removing files you no longer need (Settings → Data) makes backups smaller.
        </p>
      )}

      {/* Every copy is a whole database, files included, so say how much room they take */}
      {(backupInfo?.folderBytes ?? 0) > 0 && (
        <p className="max-w-prose text-base text-slate-600 dark:text-slate-300">
          Pulse's own backups on this computer use {formatBytes(backupInfo!.folderBytes!)}
          {backupInfo!.driveFreeBytes != null ? `, and ${formatBytes(backupInfo!.driveFreeBytes)} is free on that drive.` : '.'}
        </p>
      )}

      {/* Scheduled backups that keep failing would otherwise only show up in a log file */}
      {scheduledConfig.enabled && scheduledConfig.lastError && (
        <div role="alert" className="rounded-lg border-2 border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-900/30 px-4 py-3">
          <p className="text-base font-medium text-red-800 dark:text-red-200">
            {scheduledConfig.lastRunISO
              ? `Scheduled backup hasn't worked since ${parseDbTimestamp(scheduledConfig.lastRunISO).toLocaleString()}`
              : 'Scheduled backup hasn\'t worked yet'}
          </p>
          <p className="text-base text-red-700 dark:text-red-300 mt-0.5">{scheduledConfig.lastError}</p>
        </div>
      )}

      {scheduledConfig.enabled && !!scheduledConfig.lastPrune && (scheduledConfig.lastPrune.leftAlone > 0 || scheduledConfig.lastPrune.couldNotRemove > 0) && (
        <p className="max-w-prose text-base text-slate-700 dark:text-slate-200" data-testid="scheduled-prune">
          {scheduledConfig.lastPrune.leftAlone > 0
            ? `The scheduled backup folder has ${scheduledConfig.lastPrune.leftAlone === 1 ? 'a file' : `${scheduledConfig.lastPrune.leftAlone} files`} named like Pulse's scheduled backups that Pulse didn't make there, so Pulse left ${scheduledConfig.lastPrune.leftAlone === 1 ? 'it' : 'them'} alone. You can delete ${scheduledConfig.lastPrune.leftAlone === 1 ? 'it' : 'them'} yourself if you don't need ${scheduledConfig.lastPrune.leftAlone === 1 ? 'it' : 'them'}.`
            : "Pulse couldn't remove some of its older scheduled backups, so the folder may hold more than 10."}
        </p>
      )}

      {/* Warning: last auto-backup failed */}
      {backupInfo?.lastAutoBackupFailed && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-300 dark:border-amber-600 bg-amber-50 dark:bg-amber-900/30 px-4 py-3">
          <span className="text-amber-700 dark:text-amber-400 text-lg mt-0.5">&#9888;</span>
          <div className="min-w-0">
            <p className="text-base font-medium text-amber-800 dark:text-amber-200">
              Your last auto-backup didn't complete
            </p>
            <p className="text-sm text-amber-700 dark:text-amber-300 mt-0.5">
              {(backupInfo.lastAutoBackupError || "We don't know why").replace(/\.$/, '')}. Use "Back up now" above to make sure your data is safe.
            </p>
          </div>
        </div>
      )}

      {/* Panel 1: Auto-Backups */}
      <div className="space-y-3">
        <div>
          <p className="text-base font-medium text-slate-700 dark:text-slate-300">Auto-backups</p>
          <p className="max-w-prose text-base text-slate-600 dark:text-slate-300">
            {AUTO_BACKUP}
          </p>
          <p className="max-w-prose text-base text-slate-600 dark:text-slate-300">
            Pulse keeps the 5 newest copies, plus one from each of the last 7 days and 4 weeks that had a backup.
          </p>
        </div>
        {autoBackups.length === 0 ? (
          <EmptyState size="panel" icon={<HardDrive />} title="No auto-backups yet"
            description="The first successful auto-backup will appear here." />
        ) : (
          <div
            className="border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden"
            style={{ maxHeight: 240, overflowY: 'auto' }}
          >
            {autoBackups.map((entry, i) => (
              <div
                key={entry.path}
                className={`flex items-center justify-between px-3 py-2 gap-3 ${i > 0 ? 'border-t border-slate-200 dark:border-slate-700' : ''} bg-white dark:bg-slate-800`}
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                    {new Date(entry.timestamp).toLocaleString()}
                  </p>
                  <p className="text-sm text-slate-500 dark:text-slate-400">{formatBytes(entry.sizeBytes)}</p>
                </div>
                <button
                  disabled={restoreUnavailable}
                  onClick={event => void prepareRestore(event.currentTarget, entry)}
                  className="btn-secondary flex items-center gap-1.5 flex-shrink-0 text-base"
                  style={{ minHeight: 44 }}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Restore
                </button>
              </div>
            ))}
          </div>
        )}
        <button
          disabled={restoreUnavailable}
          onClick={event => void prepareRestore(event.currentTarget)}
          className="btn-secondary flex items-center gap-1.5 text-base"
          style={{ minHeight: 44 }}
        >
          <Upload className="w-3.5 h-3.5" />
          Restore from file…
        </button>
        {previewLoading && (
          <div role="status" className="mt-2 flex items-center gap-2 text-base text-slate-600 dark:text-slate-300">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            Checking backup…
          </div>
        )}
      </div>

      {/* Panel 2: Scheduled Backups */}
      <div className="space-y-3 pt-4 border-t border-slate-200 dark:border-slate-700">
        <div>
          <p className="text-base font-medium text-slate-700 dark:text-slate-300">Scheduled backups</p>
          <p className="max-w-prose text-base text-slate-600 dark:text-slate-300">
            While Pulse is open and unlocked, it tries to save a copy on your schedule and keeps the newest 10. Choose a destination folder and open More settings to change how often it runs.
          </p>
        </div>

        {/* Enable toggle */}
        <label
          className="flex items-center gap-3 cursor-pointer select-none rounded-lg border border-slate-200 dark:border-slate-700 px-4 bg-white dark:bg-slate-800"
          style={{ minHeight: 44 }}
        >
          <input
            type="checkbox"
            checked={scheduledConfig.enabled}
            onChange={e => toggleScheduled(e.target.checked)}
            className="w-5 h-5 accent-blue-600 flex-shrink-0"
          />
          <span className="text-sm font-medium text-slate-700 dark:text-slate-300">
            Enable scheduled backups
          </span>
        </label>

        {scheduledConfig.enabled && (
          <div className="space-y-3 pl-1">
            {/* Destination */}
            <div className="space-y-1">
              <label className="block text-base font-medium text-slate-600 dark:text-slate-400">Destination folder</label>
              <div className="flex items-center gap-2">
                <span
                  className="flex-1 text-sm font-mono text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-sm px-3 py-2 truncate"
                  title={scheduledConfig.destinationDir}
                >
                  {scheduledConfig.destinationDir || 'Default backup folder'}
                </span>
                <button
                  onClick={() => void handleScheduledDestinationChange()}
                  disabled={validatingDestination}
                  className="btn-secondary flex items-center gap-1.5 flex-shrink-0"
                  style={{ minHeight: 44 }}
                >
                  {validatingDestination ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <FolderOpen className="w-4 h-4" />
                  )}
                  {validatingDestination ? 'Checking…' : 'Change…'}
                </button>
              </div>
              {validationError && (
                <p role="alert" className="text-sm text-red-600 dark:text-red-400 mt-1">
                  {validationError}
                </p>
              )}
              {destinationBesideData && (
                <p role="status" className="text-sm text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-700 rounded-md px-3 py-2 mt-1">
                  These copies would go to the same folder as your data, so one failure takes both. Click "Change…" and pick a different drive or a network folder.
                </p>
              )}
            </div>

            {/* Last run + Run now */}
            <div className="flex max-sm:flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {scheduledConfig.lastRunISO
                  ? `Last run: ${new Date(scheduledConfig.lastRunISO).toLocaleString()}`
                  : 'Never run'}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleRunScheduledNow()}
                  disabled={runningScheduled}
                  className="btn-secondary flex items-center gap-1.5 disabled:opacity-50"
                  style={{ minHeight: 44 }}
                >
                  {runningScheduled ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  {runningScheduled ? 'Running…' : 'Run now'}
                </button>
              </div>
            </div>

            {/* Daily suits nearly everyone (Q1c) */}
            <MoreSettings changed={scheduledConfig.intervalHours !== 24}>
              <div className="space-y-1">
                <label htmlFor="settings-backup-freq" className="block text-base font-medium text-slate-600 dark:text-slate-400">Frequency</label>
                <select
                  id="settings-backup-freq"
                  className="input"
                  style={{ minHeight: 44, fontSize: 15 }}
                  value={scheduledConfig.intervalHours}
                  onChange={e => updateScheduledConfig({ intervalHours: Number(e.target.value) })}
                >
                  <option value={24}>Daily (every 24 hours)</option>
                  <option value={72}>Every 3 days</option>
                  <option value={168}>Weekly</option>
                  <option value={12}>Every 12 hours</option>
                </select>
              </div>
            </MoreSettings>
          </div>
        )}
      </div>

      {/* Panel 3: Backup Reminders */}
      <div className="space-y-3 pt-4 border-t border-slate-200 dark:border-slate-700">
        <div>
          <p className="text-base font-medium text-slate-700 dark:text-slate-300">Backup reminders</p>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            After you unlock Pulse, get a reminder if you haven't saved a backup to a USB drive or another folder in a while.
          </p>
        </div>
        <label
          className="flex items-center gap-3 cursor-pointer select-none rounded-lg border border-slate-200 dark:border-slate-700 px-4 bg-white dark:bg-slate-800"
          style={{ minHeight: 44 }}
        >
          <input
            type="checkbox"
            checked={backupReminderEnabled}
            onChange={e => {
              setBackupReminderEnabled(e.target.checked)
              void saveSetting('backup_reminder_enabled', e.target.checked ? 'true' : 'false')
            }}
            className="w-5 h-5 accent-blue-600 flex-shrink-0"
          />
          <span className="text-sm font-medium text-slate-700 dark:text-slate-300">
            Enable backup reminders
          </span>
        </label>
        {/* A week suits nearly everyone (Q1c) */}
        {backupReminderEnabled && (
          <MoreSettings changed={backupReminderDays !== 7}>
            <div className="space-y-1">
              <label htmlFor="settings-backup-reminder-days" className="block text-base font-medium text-slate-600 dark:text-slate-400">
                Remind after how many days without a backup?
              </label>
              <select
                id="settings-backup-reminder-days"
                className="input"
                style={{ minHeight: 44, fontSize: 15 }}
                value={backupReminderDays}
                onChange={e => {
                  const d = Number(e.target.value)
                  setBackupReminderDays(d)
                  void saveSetting('backup_reminder_days', String(d))
                }}
              >
                <option value={3}>3 days</option>
                <option value={7}>7 days (usual)</option>
                <option value={14}>14 days</option>
                <option value={30}>30 days</option>
              </select>
            </div>
          </MoreSettings>
        )}
      </div>

      {/* Restore confirm dialog */}
      {restoreTarget && (
        <ConfirmDialog
          open
          variant="typed"
          title="Restore from backup?"
          message={`This will replace all your current data with the backup from "${restoreTarget.label}". Your current data is saved as a safety backup first, so you can go back.\n\nType RESTORE to confirm.`}
          requiredPhrase="RESTORE"
          confirmLabel="Replace my data with this backup"
          destructive
          onConfirm={() => { setBackupPreview(null); void executeRestore() }}
          onCancel={() => { setBackupPreview(null); setRestoreTarget(null) }}
        >
          {backupPreview && (
            <div className="mb-4 p-3 bg-slate-50 dark:bg-slate-700/50 rounded-lg border border-slate-200 dark:border-slate-600 text-sm space-y-1">
              <p className="font-medium text-slate-700 dark:text-slate-300">Backup contents</p>
              <div className="flex justify-between text-slate-600 dark:text-slate-400">
                <span>{t('list', { many: true, cap: true })}</span>
                <span className="font-medium text-slate-700 dark:text-slate-300">{backupPreview.gridCount}</span>
              </div>
              <div className="flex justify-between text-slate-600 dark:text-slate-400">
                <span>{t('record', { many: true, cap: true })}</span>
                <span className="font-medium text-slate-700 dark:text-slate-300">{backupPreview.rowCount}</span>
              </div>
              <div className="flex justify-between text-slate-600 dark:text-slate-400">
                <span>Backup made</span>
                <span className="font-medium text-slate-700 dark:text-slate-300">{backupPreview.madeAt ? parseDbTimestamp(backupPreview.madeAt).toLocaleString() : 'Unknown'}</span>
              </div>
              {backupPreview.appVersion && (
                <div className="flex justify-between text-slate-600 dark:text-slate-400">
                  <span>Made by</span>
                  <span className="font-medium text-slate-700 dark:text-slate-300">Pulse {backupPreview.appVersion}</span>
                </div>
              )}
            </div>
          )}
        </ConfirmDialog>
      )}

      {/* Backup from another Pulse: unlock it with that Pulse's password or recovery key */}
      {otherPulsePath && (
        <Dialog open onClose={() => setOtherPulsePath(null)} title="This backup is from another Pulse" size="lg"
          dismissible={!restoring} data-restore-active={restoring ? '' : undefined}
          description="It was made on another computer, or before Pulse was set up again here. Enter the password or recovery key it was made with to restore it. Your current data is saved as a safety copy first.">
            <RestoreFromBackupForm
              mode="replace"
              initialBackupPath={otherPulsePath}
              onBusyChange={setRestoring}
              onCancel={() => setOtherPulsePath(null)}
              onRestored={info => {
                setOtherPulsePath(null)
                useUndoStore.getState().clear()
                setRestoreResult({ safetyPath: info.safetyPath ?? '', otherPulse: true })
              }}
            />
        </Dialog>
      )}

      {restoring && !otherPulsePath && (
        <Dialog open dismissible={false} onClose={() => {}} data-restore-active="" title="Restoring your data">
          <LoadingOverlay label="Restoring backup…" />
        </Dialog>
      )}

      {restoreResult && (
        <Dialog open dismissible={false} onClose={() => {}} data-restore-active="" title="Restore complete"
          icon={<CheckCircle className="w-6 h-6 text-green-500 flex-shrink-0" aria-hidden="true" />}
          footer={
            <PrimaryButton data-restore-restart="" onClick={() => void restartAfterRestore()}>
              Restart now
            </PrimaryButton>
          }>
          <div className="space-y-4 text-base text-slate-600 dark:text-slate-300">
            <p>Your data has been restored. A safety backup of your previous data was saved here.</p>
            <p className="font-mono bg-slate-100 dark:bg-slate-700 rounded-sm px-3 py-2 break-all text-slate-700 dark:text-slate-300">
              {restoreResult.safetyPath}
            </p>
            {restoreResult.otherPulse && (
              <p>That safety copy opens with your old password. From now on, unlock Pulse with the new password you just chose.</p>
            )}
            <p>Pulse needs to restart to show the restored data.</p>
          </div>
        </Dialog>
      )}
    </>
  )
}
