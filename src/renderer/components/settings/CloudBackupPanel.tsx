import React, { useCallback, useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { Cloud, CloudUpload, CheckCircle, HardDrive, ShieldCheck, AlertCircle } from 'lucide-react'
import { IPC } from '../../../shared/ipc-channels'
import type { CloudBackupStatus, CloudDisconnectResult, DetectedSyncFolder } from '../../../shared/cloudBackup'
import type { SecondPlaceTestResult } from '../../../shared/backupPlace'
import { parseDbTimestamp } from '../../../shared/dates'
import { formatBytes } from '../../../shared/attachments'
import { DIRECT_DRIVE_BACKUP } from '../../../shared/directDriveBackup'
import { safeInvoke } from '../../utils/safeInvoke'
import { friendlyError } from '../../utils/friendlyError'
import { pulseEvents } from '../../events'
import { useVocab } from '../../hooks/useVocab'
import { PrimaryButton, SecondaryButton } from '../ui/Button'

const when = (iso: string): string =>
  parseDbTimestamp(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })

const DRIVE_COPIES_STAY = 'The copies already in your Google Drive stay there until you delete them in Google Drive.'

const PASSWORD_NOTE = 'Each copy carries your password and recovery key in locked form, so it is only as safe as your password: choose a long one. A copy made before you changed your password still opens with the old password.'

export function CloudBackupPanel(): React.ReactElement {
  const { t } = useVocab(null)
  const [status, setStatus] = useState<CloudBackupStatus | null>(null)
  const [folders, setFolders] = useState<DetectedSyncFolder[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [googleClientId, setGoogleClientId] = useState('')
  const [googleClientSecret, setGoogleClientSecret] = useState('')
  const [showGoogleAdvanced, setShowGoogleAdvanced] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testSecret, setTestSecret] = useState('')
  const [testResult, setTestResult] = useState<SecondPlaceTestResult | null>(null)
  const [googleKeyHint, setGoogleKeyHint] = useState(false)

  const reload = useCallback(async () => {
    // Without direct Google Drive in this build there is no connection to ask about
    const [st, f] = await Promise.all([
      DIRECT_DRIVE_BACKUP ? safeInvoke<CloudBackupStatus>(IPC.CLOUD_BACKUP_STATUS) : Promise.resolve(null),
      safeInvoke<DetectedSyncFolder[]>(IPC.CLOUD_BACKUP_DETECT_FOLDERS),
    ])
    if (st?.ok) setStatus(st.data)
    if (f.ok) setFolders(f.data)
  }, [])

  useEffect(() => { void reload() }, [reload])

  async function run(kind: string, fn: () => Promise<void>) {
    setBusy(kind)
    try { await fn() } finally { setBusy(null) }
  }

  async function connectGoogle() {
    if (!status?.googleClientConfigured && !googleClientId.trim()) {
      setShowGoogleAdvanced(true)
      setGoogleKeyHint(true)
      return
    }
    setGoogleKeyHint(false)
    await run('google', async () => {
      const res = await safeInvoke<CloudBackupStatus>(IPC.CLOUD_BACKUP_CONNECT_GOOGLE, {
        ...(googleClientId.trim() ? { clientId: googleClientId.trim() } : {}),
        ...(googleClientSecret.trim() ? { clientSecret: googleClientSecret.trim() } : {}),
        uploadNow: true,
      })
      if (!res.ok) { toast.error(friendlyError(res.error)); return }
      setStatus(res.data)
      pulseEvents.emit('backup-place:changed')
      if (res.data.lastError) toast.error(friendlyError(res.data.lastError))
      else if (res.data.lastUploadISO) toast.success('Google Drive is connected and your first encrypted backup is uploaded.')
      else toast.success('Google Drive is connected. Pulse will upload the first backup while it is unlocked.')
    })
  }

  async function pickDetectedFolder(folder: DetectedSyncFolder) {
    await run(`folder:${folder.service}`, async () => {
      const res = await safeInvoke<{ error: string | null }>(IPC.CLOUD_BACKUP_USE_SYNC_FOLDER, folder.path)
      if (!res.ok) { toast.error(friendlyError(res.error)); return }
      pulseEvents.emit('backup-place:changed')
      if (res.data.error) toast.error(friendlyError(res.data.error))
      else toast.success(`Automatic encrypted backups are now saving to your ${folder.service} folder.`)
    })
  }

  async function uploadNow() {
    await run('upload', async () => {
      const res = await safeInvoke<CloudBackupStatus>(IPC.CLOUD_BACKUP_UPLOAD_NOW)
      if (!res.ok) { toast.error(friendlyError(res.error)); return }
      setStatus(res.data)
      pulseEvents.emit('backup-place:changed')
      if (res.data.lastError) toast.error(friendlyError(res.data.lastError))
      else toast.success('Encrypted cloud backup uploaded.')
    })
  }

  async function runTest() {
    if (!testSecret) return
    await run('test', async () => {
      const res = await safeInvoke<SecondPlaceTestResult>(IPC.CLOUD_BACKUP_TEST, testSecret)
      setTestSecret('')
      if (!res.ok) { toast.error(friendlyError(res.error)); return }
      setTestResult(res.data)
      if (res.data.ok) setTesting(false)
    })
  }

  async function disconnect() {
    await run('disconnect', async () => {
      const res = await safeInvoke<CloudDisconnectResult>(IPC.CLOUD_BACKUP_DISCONNECT)
      if (!res.ok) { toast.error(friendlyError(res.error)); return }
      setStatus(res.data.status)
      setTestResult(null)
      pulseEvents.emit('backup-place:changed')
      toast.success(res.data.accessRevoked
        ? `Google Drive backup is off, and Pulse can no longer reach your Google Drive. ${DRIVE_COPIES_STAY}`
        : `Google Drive backup is off on this computer. Pulse couldn't reach Google to cancel its access, so remove Pulse under Security in your Google Account. ${DRIVE_COPIES_STAY}`)
    })
  }

  async function forgetAppKey() {
    await run('forget-key', async () => {
      const res = await safeInvoke<CloudDisconnectResult>(IPC.CLOUD_BACKUP_DISCONNECT, { forgetAppKey: true })
      if (!res.ok) { toast.error(friendlyError(res.error)); return }
      setStatus(res.data.status)
      setGoogleClientId('')
      setGoogleClientSecret('')
      toast.success('Pulse no longer keeps the Google app key on this computer.')
    })
  }

  const provider = status?.provider ?? 'none'
  const gdriveFolder = folders.find(f => f.service === 'Google Drive')

  const folderChoices = (
    <>
      {gdriveFolder && (
        <PrimaryButton
          className="w-full justify-center"
          onClick={() => void pickDetectedFolder(gdriveFolder)}
          busy={busy === `folder:${gdriveFolder.service}`}
          icon={<HardDrive className="w-4 h-4" />}
        >
          Use Google Drive folder on this computer
        </PrimaryButton>
      )}
      {folders.filter(f => f.service !== 'Google Drive').length > 0 && (
        <div className="flex flex-wrap gap-2">
          {folders.filter(f => f.service !== 'Google Drive').map(f => (
            <SecondaryButton
              key={f.service}
              size="compact"
              busy={busy === `folder:${f.service}`}
              onClick={() => void pickDetectedFolder(f)}
              icon={<HardDrive className="w-4 h-4" />}
            >
              Use {f.service} folder
            </SecondaryButton>
          ))}
        </div>
      )}
      {folders.length === 0 && (
        <p className="text-sm text-slate-600 dark:text-slate-300 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50 p-3">
          No synced cloud folder was detected automatically. Install Google Drive for Desktop, OneDrive, or Dropbox — or click <strong>Choose a folder…</strong> above under <em>A second place for backups</em> to pick any synced folder or USB drive.
        </p>
      )}
    </>
  )

  // Pulse 4.0: no sign-in to Google Drive, only the synced-folder route
  if (!DIRECT_DRIVE_BACKUP) {
    return (
      <section aria-labelledby="cloud-backup-heading" data-testid="cloud-backup-panel" className="space-y-4">
        <div className="space-y-1">
          <h3 id="cloud-backup-heading" className="text-xl font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2">
            <Cloud className="w-5 h-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            Keep a copy in the cloud
          </h3>
          <p className="max-w-prose text-base text-slate-700 dark:text-slate-200">
            Pulse doesn&apos;t sign in to Google Drive, OneDrive or Dropbox itself. To keep a copy of your {t('record', { many: true })} off this computer, use a folder that one of them already keeps in sync here: Pulse saves an encrypted backup there each day while it&apos;s open, and that app uploads it. No sign-in or key is needed, and the service can&apos;t read the backup without your password or recovery key.
          </p>
          <p className="max-w-prose text-sm text-slate-600 dark:text-slate-300">{PASSWORD_NOTE}</p>
        </div>
        <div className="space-y-2 max-w-xl">{folderChoices}</div>
      </section>
    )
  }

  return (
    <section
      aria-labelledby="cloud-backup-heading"
      data-testid="cloud-backup-panel"
      className="space-y-4"
    >
      <div className="space-y-1">
        <h3 id="cloud-backup-heading" className="text-xl font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2">
          <Cloud className="w-5 h-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
          Cloud backup (Google Drive)
        </h3>
        <p className="max-w-prose text-base text-slate-700 dark:text-slate-200">
          Optional automatic offsite backup straight from Pulse. Every backup is encrypted with AES-256 on this computer before it is uploaded — Google cannot read your {t('record', { many: true })} without your Pulse password or recovery key.
        </p>
        <p className="max-w-prose text-sm text-slate-600 dark:text-slate-300">{PASSWORD_NOTE}</p>
      </div>

      {provider === 'google_drive' && status && (
        <div className="rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/50 dark:bg-blue-950/30 p-4 space-y-3" data-testid="cloud-backup-active">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-slate-100">
              <CheckCircle className="w-5 h-5 text-green-600 dark:text-green-400" aria-hidden="true" />
              Google Drive backup
            </div>
            {status.lastUploadISO && (
              <span className="text-sm text-slate-600 dark:text-slate-300">
                Last uploaded: {when(status.lastUploadISO)}{status.lastUploadBytes ? ` (${formatBytes(status.lastUploadBytes)})` : ''}
              </span>
            )}
          </div>

          {status.lastError && (
            <p role="alert" className="flex items-start gap-2 text-base text-red-700 dark:text-red-300">
              <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5" aria-hidden="true" />
              {status.lastError}
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <PrimaryButton onClick={() => void uploadNow()} busy={busy === 'upload'} icon={<CloudUpload className="w-4 h-4" />}>
              Back up to cloud now
            </PrimaryButton>
            <SecondaryButton onClick={() => setTesting(v => !v)} icon={<ShieldCheck className="w-4 h-4" />}>
              Test cloud backup
            </SecondaryButton>
            <SecondaryButton onClick={() => void disconnect()} busy={busy === 'disconnect'}>
              Turn off
            </SecondaryButton>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Turning it off signs Pulse out of Google Drive. {DRIVE_COPIES_STAY}
          </p>

          {testing && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-3 space-y-2">
              <label className="block">
                <span className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">
                  Enter your Pulse password or recovery key to test downloading and opening your cloud backup
                </span>
                <input
                  type="password"
                  className="input max-w-md"
                  value={testSecret}
                  onChange={e => setTestSecret(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && testSecret) void runTest() }}
                />
              </label>
              <div className="flex gap-2">
                <PrimaryButton onClick={() => void runTest()} disabled={!testSecret} busy={busy === 'test'}>Test it</PrimaryButton>
                <SecondaryButton onClick={() => { setTesting(false); setTestSecret('') }}>Cancel</SecondaryButton>
              </div>
            </div>
          )}

          {testResult && (
            <p
              role="status"
              data-testid="cloud-backup-test-result"
              className={`text-base ${testResult.ok ? 'text-green-700 dark:text-green-300' : 'text-red-700 dark:text-red-300'}`}
            >
              {testResult.ok && testResult.contents
                ? `Cloud backup verified: opens cleanly on a new computer (${testResult.contents.lists} ${t('list', { count: testResult.contents.lists })}, ${testResult.contents.records} ${t('record', { count: testResult.contents.records })}, ${testResult.contents.notes} ${t('activity', { count: testResult.contents.notes })}, ${testResult.contents.files} ${testResult.contents.files === 1 ? 'file' : 'files'}).`
                : (testResult.error || 'Could not verify the cloud backup.')}
            </p>
          )}
        </div>
      )}

      {provider === 'none' && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 p-4 space-y-4 max-w-xl">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Synced cloud folder</h4>
              <span className="px-2 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200">
                Recommended · No sign-in needed
              </span>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Pick a local folder that Google Drive for Desktop, OneDrive, Dropbox, or Mega already syncs on this computer. Pulse writes AES-256 encrypted <code>.pulse-backup</code> copies there daily without needing any browser login or API key.
            </p>
          </div>
          <div className="space-y-2">
            {folderChoices}

            {status?.appKeySaved && (
              <div className="pt-2 border-t border-slate-200 dark:border-slate-700 flex flex-wrap items-center gap-2" data-testid="cloud-backup-key-kept">
                <p className="text-sm text-slate-600 dark:text-slate-300 flex-1 min-w-[12rem]">
                  Pulse still keeps the Google app key you entered, so signing in again is quicker.
                </p>
                <SecondaryButton size="compact" onClick={() => void forgetAppKey()} busy={busy === 'forget-key'}>
                  Forget the app key
                </SecondaryButton>
              </div>
            )}

            {status?.googleClientConfigured ? (
              <div className="pt-2 border-t border-slate-200 dark:border-slate-700">
                <SecondaryButton
                  className="w-full justify-center"
                  onClick={() => void connectGoogle()}
                  busy={busy === 'google'}
                  icon={<Cloud className="w-4 h-4" />}
                >
                  Sign in to Google Drive
                </SecondaryButton>
              </div>
            ) : (
              <div className="pt-2 border-t border-slate-200 dark:border-slate-700 space-y-3">
                <button
                  type="button"
                  className="hit-44 text-sm text-slate-600 dark:text-slate-300 hover:underline"
                  onClick={() => setShowGoogleAdvanced(v => !v)}
                >
                  {showGoogleAdvanced ? 'Hide direct Google OAuth setup' : 'Advanced: Connect custom Google OAuth app…'}
                </button>
                {showGoogleAdvanced && (
                  <div className="space-y-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50 p-3">
                    <p className="text-sm text-slate-600 dark:text-slate-300">
                      For IT teams or self-hosted Google Cloud desktop OAuth apps (<code>drive.file</code> scope): enter your Google desktop app key and optional app secret, then sign in.
                    </p>
                    {googleKeyHint && (
                      <p role="status" className="text-sm text-amber-800 dark:text-amber-300">
                        Enter your Google desktop app key below first — or use a synced folder above without any key.
                      </p>
                    )}
                    <input
                      type="text"
                      className="input w-full text-sm font-mono"
                      placeholder="Google OAuth desktop app key"
                      aria-label="Google OAuth desktop app key"
                      value={googleClientId}
                      onChange={e => setGoogleClientId(e.target.value)}
                    />
                    <input
                      type="password"
                      className="input w-full text-sm font-mono"
                      placeholder="Google OAuth app secret (if required)"
                      aria-label="Google OAuth app secret"
                      value={googleClientSecret}
                      onChange={e => setGoogleClientSecret(e.target.value)}
                    />
                    <SecondaryButton
                      className="w-full justify-center"
                      onClick={() => void connectGoogle()}
                      busy={busy === 'google'}
                      icon={<Cloud className="w-4 h-4" />}
                    >
                      Sign in to Google Drive
                    </SecondaryButton>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
