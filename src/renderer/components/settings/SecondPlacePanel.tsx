import React, { useCallback, useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { CheckCircle, FolderOpen, HardDriveUpload, ShieldCheck, AlertCircle } from 'lucide-react'
import { IPC } from '../../../shared/ipc-channels'
import type { SecondPlaceStatus, SecondPlaceTestResult } from '../../../shared/backupPlace'
import { parseDbTimestamp } from '../../../shared/dates'
import { safeInvoke } from '../../utils/safeInvoke'
import { friendlyError } from '../../utils/friendlyError'
import { useVocab } from '../../hooks/useVocab'
import { pulseEvents } from '../../events'
import { PrimaryButton, SecondaryButton } from '../ui/Button'

/** "27 Nov 2026, 14:03" */
export const when = (iso: string): string => parseDbTimestamp(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })

/** The second place's status, kept fresh across the screens that show it */
export function useSecondPlace(): { status: SecondPlaceStatus | null; reload: () => Promise<void>; set: (s: SecondPlaceStatus) => void } {
  const [status, setStatus] = useState<SecondPlaceStatus | null>(null)
  const reload = useCallback(async () => {
    const r = await safeInvoke(IPC.BACKUP_PLACE_STATUS)
    if (r.ok && r.data && typeof r.data === 'object' && !Array.isArray(r.data) && 'dir' in r.data) setStatus(r.data)
  }, [])
  useEffect(() => {
    void reload()
    return pulseEvents.on('backup-place:changed', () => { void reload() })
  }, [reload])
  const set = useCallback((s: SecondPlaceStatus) => { setStatus(s); pulseEvents.emit('backup-place:changed') }, [])
  return { status, reload, set }
}

/** Choose the folder (main shows the picker) and make the first copy; says how it went */
export async function chooseSecondPlace(): Promise<SecondPlaceStatus | null> {
  const r = await safeInvoke(IPC.BACKUP_PLACE_CHOOSE)
  if (!r.ok) { toast.error(friendlyError(r.error, "Pulse can't use that folder. Choose a different one.")); return null }
  if (!r.data) return null
  if (r.data.error) toast.error(friendlyError(r.data.error, "The first copy couldn't be made there. Try again, or choose a different folder."))
  else toast.success('Backups now go to your second place too. The first copy is there and opens.')
  pulseEvents.emit('backup-place:changed')
  return r.data.status
}

/** Copy a backup to the second place now */
export async function copyToSecondPlaceNow(): Promise<SecondPlaceStatus | null> {
  const r = await safeInvoke(IPC.BACKUP_PLACE_COPY_NOW)
  if (!r.ok) { toast.error(friendlyError(r.error, "The backup couldn't be copied. Try again.")); return null }
  if (r.data.lastError) toast.error(friendlyError(r.data.lastError, "The backup couldn't be copied. Try again."))
  else toast.success('A new backup is in your second place, and it opens.')
  pulseEvents.emit('backup-place:changed')
  return r.data
}

/** Files in the second place named like Pulse's copies that Pulse didn't make there: never deleted, never counted */
function leftAloneText(n: number): string {
  const one = n === 1
  return one
    ? "One file in this folder has a name like Pulse's copies, but Pulse didn't make it here (or it changed after Pulse did), so Pulse left it alone and doesn't count it as one of your backups. You can delete it yourself if you don't need it."
    : `${n} files in this folder have names like Pulse's copies, but Pulse didn't make them here (or they changed after Pulse did), so Pulse left them alone and doesn't count them as your backups. You can delete them yourself if you don't need them.`
}

interface Props {
  /** First run shows the offer only; Settings shows everything */
  mode: 'setup' | 'settings'
}

/**
 * "A second place for backups": a folder on a USB drive or one a cloud
 * service keeps in sync. Pulse copies each new backup there, checks it
 * opens, and keeps the newest few. "Test my backup" opens the newest one
 * the way a new computer would, with only the password or recovery key typed
 * here, and counts what's in it without restoring anything.
 */
export function SecondPlacePanel({ mode }: Props): React.ReactElement {
  const { t } = useVocab(null)
  const { status, set } = useSecondPlace()
  const [busy, setBusy] = useState<'choose' | 'copy' | 'test' | 'print' | null>(null)
  const [test, setTest] = useState<SecondPlaceTestResult | null>(null)
  // "Test my backup" asks for the password or recovery key, as a new computer would; never kept
  const [asking, setAsking] = useState(false)
  const [secret, setSecret] = useState('')

  const run = async <T,>(what: NonNullable<typeof busy>, fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(what)
    try { return await fn() } finally { setBusy(null) }
  }

  async function choose() {
    const next = await run('choose', chooseSecondPlace)
    if (next) set(next)
  }
  async function copyNow() {
    const next = await run('copy', copyToSecondPlaceNow)
    if (next) set(next)
  }
  async function testNow() {
    if (!secret) return
    const r = await run('test', () => safeInvoke(IPC.BACKUP_PLACE_TEST, secret))
    setSecret('')
    if (r?.ok) { setTest(r.data); setAsking(false); pulseEvents.emit('backup-place:changed') }
    else if (r) toast.error(friendlyError(r.error, "The backup couldn't be tested. Try again."))
  }
  async function forget() {
    const r = await safeInvoke(IPC.BACKUP_PLACE_FORGET)
    if (r.ok) { set(r.data); setTest(null) }
  }
  async function printPlan() {
    const r = await run('print', () => safeInvoke(IPC.BACKUP_PLAN_PDF))
    if (r?.ok && r.data) toast.success(`Saved the backup plan to ${r.data.filePath}. Print it and keep it with your recovery key.`)
    else if (r && !r.ok) toast.error(friendlyError(r.error, "The backup plan couldn't be saved. Try again."))
  }

  const shown = test ?? status?.lastTest ?? null
  const dir = status?.dir ?? null

  return (
    <section aria-labelledby={`second-place-${mode}`} className="space-y-3" data-testid="second-place">
      <h3 id={`second-place-${mode}`} className="text-xl font-semibold text-slate-800 dark:text-slate-100">A second place for backups</h3>
      <p className="max-w-prose text-base text-slate-700 dark:text-slate-200">
        If this computer breaks or is lost, the backups on it go with it, so Pulse can also copy each backup to a second place: a USB drive, or a folder that a service like Mega, Dropbox, Google Drive or OneDrive already keeps in sync on this computer.
        {' '}The copies are encrypted, so nobody can read them without your Pulse password or recovery key.
      </p>
      <p className="max-w-prose text-base text-slate-700 dark:text-slate-200" data-testid="second-place-password-caveat">
        A copy can only be as safe as your password: someone who has the file can keep guessing, so use a long one (a few words strung together works well). Keep your recovery key on paper, somewhere other than next to the computer.
      </p>
      <p className="max-w-prose text-base text-slate-600 dark:text-slate-300">Pulse only saves files into that folder. It never connects to the internet itself; your sync service does that part.</p>

      {status && !dir && (
        <PrimaryButton icon={<FolderOpen className="w-4 h-4" />} busy={busy === 'choose'} onClick={() => void choose()}>
          {busy === 'choose' ? 'Copying…' : 'Choose a folder…'}
        </PrimaryButton>
      )}

      {status && dir && (
        <div className="space-y-3">
          <div>
            <p className="text-base text-slate-700 dark:text-slate-200">Backups also go to:</p>
            <p className="text-base font-mono break-all rounded-lg bg-slate-100 dark:bg-slate-700 px-3 py-2 text-slate-800 dark:text-slate-100" data-testid="second-place-dir">{dir}</p>
          </div>
          {!status.reachable && (
            <p role="alert" className="flex items-start gap-2 text-base text-amber-800 dark:text-amber-200">
              <AlertCircle className="w-5 h-5 mt-1 flex-shrink-0" aria-hidden="true" />
              Pulse can't find this folder right now. If it's on a USB drive, plug the drive in.
            </p>
          )}
          {status.reachable && status.lastError && (
            <p role="alert" className="flex items-start gap-2 text-base text-red-700 dark:text-red-300">
              <AlertCircle className="w-5 h-5 mt-1 flex-shrink-0" aria-hidden="true" />
              The last copy didn't work: {status.lastError}
            </p>
          )}
          <p className="text-base text-slate-700 dark:text-slate-200" data-testid="second-place-last">
            {status.lastCopyISO ? `Last copy there: ${when(status.lastCopyISO)}. Pulse makes a new one once a day while it's open and keeps the newest ${status.keep}.` : 'No copy there yet.'}
          </p>
          {status.lastPrune && (
            <div className="max-w-prose space-y-1 text-base text-slate-700 dark:text-slate-200" data-testid="second-place-prune">
              {status.lastPrune.leftAlone > 0 && <p>{leftAloneText(status.lastPrune.leftAlone)}</p>}
              {status.lastPrune.couldNotRemove > 0 && (
                <p>Pulse couldn't remove {status.lastPrune.couldNotRemove === 1 ? 'one of its older copies' : `${status.lastPrune.couldNotRemove} of its older copies`} there, so the folder may hold more than {status.keep}.</p>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <PrimaryButton icon={<HardDriveUpload className="w-4 h-4" />} busy={busy === 'copy'} onClick={() => void copyNow()}>
              {busy === 'copy' ? 'Copying…' : 'Back up now'}
            </PrimaryButton>
            {mode === 'settings' && (
              <SecondaryButton icon={<ShieldCheck className="w-4 h-4" />} aria-expanded={asking} onClick={() => setAsking(a => !a)}>
                Test my backup
              </SecondaryButton>
            )}
            <SecondaryButton icon={<FolderOpen className="w-4 h-4" />} busy={busy === 'choose'} onClick={() => void choose()}>Change folder…</SecondaryButton>
          </div>
          {mode === 'settings' && <p className="text-base text-slate-600 dark:text-slate-300">"Test my backup" opens the newest backup there the way a new computer would, with only your password or recovery key, and counts what's in it. Nothing is restored or changed.</p>}
          {mode === 'settings' && asking && (
            <form className="space-y-2" onSubmit={e => { e.preventDefault(); void testNow() }} data-testid="second-place-test-form">
              <label htmlFor="second-place-secret" className="block text-base font-medium text-slate-700 dark:text-slate-200">Your Pulse password or recovery key</label>
              <input id="second-place-secret" type="password" autoComplete="off" className="input w-full max-w-md" style={{ minHeight: 44 }}
                value={secret} onChange={e => setSecret(e.target.value)} maxLength={1024} autoFocus />
              <p className="text-base text-slate-600 dark:text-slate-300">Pulse uses it only for this test and doesn't keep it.</p>
              <PrimaryButton type="submit" busy={busy === 'test'} disabled={!secret}>{busy === 'test' ? 'Testing…' : 'Test it'}</PrimaryButton>
            </form>
          )}
          {mode === 'settings' && shown && (
            <div role="status" data-testid="second-place-test"
              className={`rounded-lg border px-4 py-3 text-base ${shown.ok ? 'border-green-300 dark:border-green-700 bg-green-50 dark:bg-green-900/20 text-green-900 dark:text-green-100' : 'border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-900/20 text-red-900 dark:text-red-100'}`}>
              {shown.ok && shown.contents ? (
                <p className="flex items-start gap-2">
                  <CheckCircle className="w-5 h-5 mt-1 flex-shrink-0" aria-hidden="true" />
                  <span>
                    A new computer could open your backup{shown.madeAt ? ` from ${when(shown.madeAt)}` : ''} with the password or recovery key you typed: Pulse opened it that way, using nothing from this computer. It holds {shown.contents.lists} {t('list', { count: shown.contents.lists })}, {shown.contents.records} {t('record', { count: shown.contents.records })}, {shown.contents.notes} {t('activity', { count: shown.contents.notes })} and {shown.contents.files} {shown.contents.files === 1 ? 'file' : 'files'}. Nothing was restored or changed.
                    {' '}(Tested {when(shown.atISO)}.)
                  </span>
                </p>
              ) : (
                <p>{shown.error}</p>
              )}
            </div>
          )}
        </div>
      )}

      {mode === 'settings' && (
        <div className="flex flex-wrap items-center gap-2 pt-2">
          <SecondaryButton busy={busy === 'print'} onClick={() => void printPlan()}>Print the backup plan</SecondaryButton>
          {dir && <SecondaryButton size="compact" onClick={() => void forget()}>Stop copying to this folder</SecondaryButton>}
        </div>
      )}
      {mode === 'settings' && <p className="text-base text-slate-600 dark:text-slate-300">One page to keep on paper: where the backups go, where your recovery key is, and what to do with a new computer.</p>}
    </section>
  )
}
