import React, { useEffect, useState } from 'react'
import { AlertTriangle, Download, RefreshCw } from 'lucide-react'
import { IPC } from '../../../shared/ipc-channels'
import { safeInvoke } from '../../utils/safeInvoke'
import toast from 'react-hot-toast'
import { noteUnencryptedExport } from '../../utils/exportNotice'
import { pulseEvents } from '../../events'
import { useGridStore } from '../../stores/gridStore'
import { RemoveSampleDataDialog } from '../shared/SampleDataBanner'
import { ConfirmDialog } from '../shared/ConfirmDialog'
import { showBackupSaved } from '../shared/BackupSavedToast'
import { savedBackupPath } from '../../utils/saveBackupArchive'
import { useVocab } from '../../hooks/useVocab'
import { FilesStorageSection } from './FilesStorageSection'
import { MoreSettings } from './MoreSettings'
import { ImportWizard } from '../grid/ImportWizard'
import { useFeature } from '../../hooks/useFeature'
import { localDateString } from '../../../shared/dates'
import { friendlyError } from '../../utils/friendlyError'
import { DangerButton, SecondaryButton } from '../ui/Button'
import { useEverydayMode } from '../../stores/everydayModeStore'
import { DIRECT_DRIVE_BACKUP } from '../../../shared/directDriveBackup'

/** "Remove sample data", while a template file's sample entries (or an old sample list) are still out. */
function SampleDataControls(): React.ReactElement | null {
  const { t } = useVocab(null)
  const [hasSample, setHasSample] = useState(false)
  const [confirming, setConfirming] = useState(false)
  useEffect(() => {
    const refresh = () => void safeInvoke(IPC.SAMPLE_DATA_STATUS).then(r => setHasSample(r.ok && (r.data.gridId !== null || r.data.sampleRows > 0)))
    refresh()
    return pulseEvents.on('sample-data:changed', refresh)
  }, [])
  if (!hasSample) return null
  return (
    <div className="space-y-2 pt-4 border-t border-slate-200 dark:border-slate-700">
      <p className="text-base font-medium text-slate-700 dark:text-slate-300">Sample data</p>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        Made-up {t('record', { many: true })} for trying features or training a coworker. Removing them leaves your real {t('record', { many: true })} alone.
      </p>
      <button type="button" className="btn-secondary" onClick={() => setConfirming(true)}>
        Remove sample data
      </button>
      <RemoveSampleDataDialog open={confirming} onClose={() => setConfirming(false)} />
    </div>
  )
}

export function DataSection(): React.ReactElement {
  const { t } = useVocab(null)
  const filesOn = useFeature('attachments')
  const [dbInfo, setDbInfo] = useState<{ path: string; size: string; clientCount: number } | null>(null)
  const [resetTyped, setResetTyped] = useState('')
  const [resetPassword, setResetPassword] = useState('')
  const [pulseRegistered, setPulseRegistered] = useState<boolean | null>(null)
  const [platform, setPlatform] = useState<string>('')
  const [confirmDeleteHistory, setConfirmDeleteHistory] = useState(false)

  /** months = 0 removes every cell change */
  async function compactHistory(months: number) {
    const res = await safeInvoke(IPC.CELL_HISTORY_COMPACT, months)
    // "records removed" read as if entries were deleted; these are old cell changes
    if (res.ok) toast.success(res.data === 0 ? 'There were no old cell changes to remove.' : `Removed ${res.data} old cell ${res.data === 1 ? 'change' : 'changes'} from the edit history.`)
    else toast.error("We couldn't clean up the edit history — try again")
  }
  const [exportingAllCsv, setExportingAllCsv] = useState(false)
  const [backingUp, setBackingUp] = useState(false)
  const everydayMode = useEverydayMode()
  const grids = useGridStore(s => s.grids)
  const activeGridId = useGridStore(s => s.activeGridId)
  const [importGridId, setImportGridId] = useState<number | null>(null)
  const [importing, setImporting] = useState(false)
  useEffect(() => {
    if (importGridId == null && grids.length > 0) setImportGridId(grids.some(g => g.id === activeGridId) ? activeGridId : grids[0]!.id)
  }, [grids, activeGridId, importGridId])

  async function backUpFirst() {
    setBackingUp(true)
    try {
      const saveRes = await safeInvoke(IPC.APP_SHOW_SAVE_DIALOG, {
        title: 'Save a backup before erasing',
        defaultPath: `pulse-backup-${localDateString()}.pulse-backup`,
        filters: [{ name: 'Pulse backup', extensions: ['pulse-backup'] }],
      })
      if (!saveRes.ok || saveRes.data.canceled || !saveRes.data.filePath) return
      const res = await safeInvoke(IPC.BACKUP_MANUAL_CREATE, saveRes.data.filePath)
      if (res.ok) showBackupSaved(savedBackupPath(res.data, saveRes.data.filePath), 'Keep it somewhere safe.')
      else toast.error(friendlyError(res.error, 'The backup couldn\'t be saved. Try again, or choose a different folder.'))
    } finally {
      setBackingUp(false)
    }
  }

  useEffect(() => {
    async function load() {
      const res = await safeInvoke(IPC.BACKUP_GET_INFO)
      if (res.ok) {
        const mb = (res.data.dbSize / (1024 * 1024)).toFixed(2)
        setDbInfo({ path: res.data.dbPath, size: `${mb} MB`, clientCount: res.data.totalClients })
      }

      const infoRes = await safeInvoke(IPC.APP_GET_INFO)
      if (infoRes.ok && infoRes.data.platform) setPlatform(infoRes.data.platform)
      const regRes = await safeInvoke(IPC.FILE_ASSOC_IS_REGISTERED)
      if (regRes.ok) setPulseRegistered(regRes.data)
    }
    load()
  }, [])

  // Clear sensitive data on unmount
  useEffect(() => {
    return () => {
      setResetPassword('')
    }
  }, [])

  return (
    <>
      <h2 className="text-xl font-semibold text-slate-800 dark:text-slate-100">Data</h2>

      {dbInfo && (
        <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-slate-700 space-y-3 text-sm">
          <div className="flex justify-between gap-4 max-sm:flex-col max-sm:gap-1">
            <span className="text-slate-500 dark:text-slate-400 flex-shrink-0">Where your data is kept</span>
            <span className="font-mono text-slate-700 dark:text-slate-300 text-sm text-right max-sm:text-left break-all"
              title={dbInfo.path}>{dbInfo.path}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-500 dark:text-slate-400">Size of your data</span>
            <span className="text-slate-700 dark:text-slate-300">{dbInfo.size}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-500 dark:text-slate-400">Total active {t('record', { many: true })}</span>
            <span className="text-slate-700 dark:text-slate-300">{dbInfo.clientCount}</span>
          </div>
        </div>
      )}

      {filesOn && <FilesStorageSection />}

      <div className="space-y-3 pt-4 border-t border-slate-200 dark:border-slate-700">
        <div>
          <p className="text-base font-medium text-slate-700 dark:text-slate-300">Import and export data</p>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Bring a spreadsheet into {t('list', { article: true })} here, or with <strong>More → Import from CSV or Excel…</strong> above the {t('list')}. To save one {t('list')} as CSV or PDF, use <strong>More</strong> there; to save every {t('list')} at once, use the button below.
          </p>
          <p className="text-sm text-slate-500 dark:text-slate-400">"Export everything as CSV…" saves one file per {t('list')} (hidden columns too) and one with every {t('activity')}. Tasks, contacts and appointments aren't included.</p>
          {filesOn && <p className="text-sm text-slate-500 dark:text-slate-400">Files attached to {t('record', { many: true })} aren't included in CSV exports; open or save them from each profile.</p>}
        </div>
        {grids.length > 0 && (
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor="settings-import-list" className="block text-base text-slate-700 dark:text-slate-300 mb-1">Import into</label>
              <select id="settings-import-list" className="input" style={{ minHeight: 44, fontSize: 15 }}
                value={importGridId ?? ''} onChange={e => setImportGridId(Number(e.target.value))}>
                {grids.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            </div>
            <button type="button" className="btn-secondary" style={{ minHeight: 44 }} disabled={importGridId == null} onClick={() => setImporting(true)}>
              Import a spreadsheet…
            </button>
          </div>
        )}
        {importing && importGridId != null && (
          <ImportWizard open gridId={importGridId} onClose={() => setImporting(false)}
            onImported={() => {
              void useGridStore.getState().loadGridList()
              if (useGridStore.getState().activeGridId === importGridId) void useGridStore.getState().loadGrid(importGridId)
            }} />
        )}
        <button
          onClick={async () => {
            const dialogRes = await safeInvoke(IPC.APP_SHOW_FILE_DIALOG, {
              title: 'Choose where to save the export',
              properties: ['openDirectory']
            })
            if (!dialogRes.ok || dialogRes.data.canceled || !dialogRes.data.filePaths?.length) return
            const dir = dialogRes.data.filePaths[0]!
            setExportingAllCsv(true)
            try {
              const res = await safeInvoke(IPC.EXPORT_ALL_CSV, dir)
              if (res.ok) {
                // errors is the list of failed grids (it used to be compared to 0 as if it
                // were a count, so failures were reported as success)
                const failed = res.data.errors.length
                if (failed > 0) {
                  toast.error(`Exported ${res.data.exported} ${t('list', { count: res.data.exported })}, but ${failed} failed: ${res.data.errors.join('; ')}`, { duration: 10000 })
                } else {
                  toast.success(`Exported ${res.data.exported} ${t('list', { count: res.data.exported })} and ${res.data.notes ?? 0} ${t('activity', { count: res.data.notes ?? 0 })} as CSV.`)
                  noteUnencryptedExport()
                }
              } else {
                toast.error("We couldn't export your data — try again")
              }
            } catch {
              toast.error("We couldn't export your data — try again")
            } finally {
              setExportingAllCsv(false)
            }
          }}
          disabled={exportingAllCsv}
          className="btn-secondary flex items-center gap-1.5 disabled:opacity-50"
          style={{ minHeight: 44 }}
        >
          <Download className="w-4 h-4" />
          {exportingAllCsv ? 'Exporting…' : 'Export everything as CSV…'}
        </button>
      </div>

      {/* Upkeep and support tools: rarely needed, so folded away (Q1c). Open by itself when .pulse files were registered */}
      <div className="pt-4 border-t border-slate-200 dark:border-slate-700">
        <MoreSettings changed={pulseRegistered === true} data-testid="data-more">
          <div className="space-y-3">
            <h3 className="text-base font-medium text-slate-700 dark:text-slate-300">Old cell values</h3>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Pulse keeps a record of every cell change so you can see what a value used to be ("View history" on a cell). Removing old changes frees space.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <label htmlFor="history-retention" className="text-base text-slate-700 dark:text-slate-300">Keep</label>
              <select
                id="history-retention"
                className="input"
                style={{ minHeight: 44, width: 'auto' }}
                defaultValue="12"
                onChange={e => {
                  const el = e.target
                  el.dataset.months = el.value
                }}
                data-months="12"
              >
                <option value="6">6 months</option>
                <option value="12">12 months</option>
                <option value="24">24 months</option>
              </select>
              <button
                className="btn-secondary"
                style={{ minHeight: 44, padding: '0 16px', fontSize: 15 }}
                onClick={() => void compactHistory(parseInt((document.getElementById('history-retention') as HTMLSelectElement | null)?.value ?? '12', 10))}
              >
                Remove older ones
              </button>
            </div>
            {/* Destructive, so not an option in the "keep" dropdown (E-32) */}
            {!everydayMode && (
              <button
                className="btn-secondary text-red-700 dark:text-red-300"
                style={{ minHeight: 44, padding: '0 16px', fontSize: 15 }}
                onClick={() => setConfirmDeleteHistory(true)}
              >
                Delete all history…
              </button>
            )}
            <ConfirmDialog
              open={confirmDeleteHistory}
              title="Delete all cell history?"
              message='Every record of what a cell used to say goes away, for every cell. "View history" will be empty until values change again. Your current values stay as they are.'
              confirmLabel="Delete all history"
              destructive
              onConfirm={() => { setConfirmDeleteHistory(false); void compactHistory(0) }}
              onCancel={() => setConfirmDeleteHistory(false)}
            />
          </div>

          <div className="space-y-3">
            <p className="text-base font-medium text-slate-700 dark:text-slate-300">Check your data file</p>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Looks for damage in the file that holds your data. It takes a few seconds and changes nothing.
            </p>
            <button
              className="btn-secondary"
              style={{ minHeight: 44, padding: '0 16px', fontSize: 15 }}
              onClick={async () => {
                const res = await safeInvoke(IPC.APP_INTEGRITY_CHECK)
                if (res.ok && res.data) toast.success('No problems found in your data file.')
                else if (res.ok && !res.data) toast.error('Your data file has a problem. Restore a backup from Settings → Backup.')
                else toast.error("We couldn't check the data file — try again")
              }}
            >
              <RefreshCw className="w-4 h-4 inline mr-2" />
              Check the data file
            </button>
          </div>

          {/* File association */}
          <div className="space-y-2">
            <p className="text-base font-medium text-slate-700 dark:text-slate-300">
              File association
            </p>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Register .pulse files so you can double-click them to open in Pulse.
            </p>
            {platform === 'win32' && pulseRegistered !== null && (
              <button
                onClick={async () => {
                  const shouldRegister = !pulseRegistered
                  const res = await safeInvoke(IPC.FILE_ASSOC_REGISTER, shouldRegister)
                  if (res.ok) {
                    setPulseRegistered(shouldRegister)
                    toast.success(shouldRegister ? 'Pulse now opens .pulse files when you double-click them.' : 'Pulse no longer opens .pulse files on a double-click.')
                  } else {
                    toast.error("Pulse couldn't set itself up to open .pulse files — you can still drag a .pulse file onto the Pulse window")
                  }
                }}
                className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-600
                           text-base text-slate-700 dark:text-slate-300
                           hover:bg-slate-50 dark:hover:bg-slate-700 min-h-[44px]
                           focus:outline-hidden focus:ring-3 focus:ring-blue-500 transition-colors"
              >
                {pulseRegistered ? 'Unregister .pulse files' : 'Register .pulse files'}
              </button>
            )}
            {platform === 'linux' && (
              <p className="text-sm text-slate-500 dark:text-slate-400">
                On Linux, double-clicking a .pulse file isn't set up automatically. Drag the .pulse file onto the Pulse window. For a whole setup, use Settings &gt; Words &amp; features &gt; "Open a template file…". For one {t('list')} layout, use Templates &gt; "Open a layout file…".
              </p>
            )}
          </div>

          {platform === 'win32' && (
            <div className="space-y-2">
              <p className="text-base font-medium text-slate-700 dark:text-slate-300">
                Desktop shortcut
              </p>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Place a shortcut to Pulse on your Windows Desktop so you can always find it in one click.
              </p>
              <SecondaryButton
                onClick={async () => {
                  const res = await safeInvoke(IPC.APP_CREATE_DESKTOP_SHORTCUT)
                  if (res.ok) toast.success('Added a Pulse shortcut to your Desktop.')
                  else toast.error(friendlyError(res.error))
                }}
              >
                Create desktop shortcut
              </SecondaryButton>
            </div>
          )}
        </MoreSettings>
      </div>

      {!everydayMode && <SampleDataControls />}

      {!everydayMode && (
      <div className="space-y-4 pt-4 border-t border-slate-200 dark:border-slate-700">
        <div className="flex items-start gap-3 p-4 bg-red-50 dark:bg-red-900/20 rounded-lg border border-red-200 dark:border-red-800">
          <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400 flex-shrink-0 mt-0.5" />
          <div className="space-y-3 flex-1 min-w-0">
            <div>
              <p className="text-base font-medium text-red-700 dark:text-red-400">Start over</p>
              <p className="text-sm text-slate-500 dark:text-slate-400">Erase all data and start fresh. This can't be undone.</p>
              <p className="text-sm text-red-600 dark:text-red-400 mt-1">
                Deletes everything Pulse keeps on this computer, so Pulse can&apos;t open it again: every {t('record')}, column and setting, the automatic backups, and any files an earlier version of Pulse left behind. Backups you saved somewhere else (a USB drive, another folder, your second place or Google Drive) are not deleted: delete those yourself if you no longer want them.{DIRECT_DRIVE_BACKUP && ' If Google Drive backup is on, Pulse also signs out of it.'} The files are deleted, not shredded: if this computer&apos;s disk is encrypted (BitLocker or FileVault, for example), what&apos;s left on it stays protected.
              </p>
            </div>
            <div className="flex items-center gap-3 flex-wrap">
              <p className="text-base text-slate-700 dark:text-slate-300 flex-1 min-w-[12rem]">Not sure? Save a backup first, so you can get everything back.</p>
              <button type="button" className="btn-secondary" style={{ minHeight: 44 }} disabled={backingUp} onClick={() => void backUpFirst()}>
                {backingUp ? 'Backing up…' : 'Back up first…'}
              </button>
            </div>
            <div>
              <label htmlFor="settings-reset-confirm" className="block text-base font-medium text-red-700 dark:text-red-400 mb-1">
                Type <strong>RESET EVERYTHING</strong> to enable:
              </label>
              <input
                id="settings-reset-confirm"
                className="input w-full border-red-300 dark:border-red-700"
                style={{ minHeight: 44 }}
                value={resetTyped}
                onChange={e => setResetTyped(e.target.value)}
                placeholder="RESET EVERYTHING"
              />
            </div>
            <div>
              <label htmlFor="settings-reset-password" className="block text-base font-medium text-red-700 dark:text-red-400 mb-1">
                Enter your password to confirm:
              </label>
              <input
                id="settings-reset-password"
                type="password"
                className="input w-full border-red-300 dark:border-red-700"
                style={{ minHeight: 44 }}
                value={resetPassword}
                onChange={e => setResetPassword(e.target.value)}
                placeholder="Password"
              />
            </div>
            <DangerButton
              disabled={resetTyped !== 'RESET EVERYTHING' || !resetPassword}
              onClick={async () => {
                const res = await safeInvoke(IPC.APP_FACTORY_RESET, resetPassword)
                setResetPassword('')
                if (res.ok) {
                  // Nothing is left to show; start again at setup instead of leaving a broken window.
                  // Anything that couldn't be removed was listed in a message from Pulse first
                  toast.success(res.data.leftBehind.length > 0
                    ? 'Your data was erased, apart from the files Pulse listed. Pulse is restarting.'
                    : 'Everything was erased. Pulse is restarting.')
                  void safeInvoke(IPC.APP_RELAUNCH)
                } else {
                  // Main may have locked by now, so this never claims nothing changed; its own message says what happened
                  toast.error(friendlyError(res.error, "We couldn't finish erasing. If Pulse locked, sign in to see what is still there, then try again."))
                }
              }}
              className="w-full"
            >
              Erase everything
            </DangerButton>
          </div>
        </div>
      </div>
      )}
    </>
  )
}
