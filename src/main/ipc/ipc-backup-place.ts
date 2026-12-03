/**
 * ipc-backup-place.ts — a second place for backups (6d): choose the folder
 * (main shows the folder picker; the window never hands in a path), copy a
 * backup there now, test the newest one there, snooze the dashboard line,
 * and save the one-page backup plan as a PDF.
 */
import { IPC } from '../../shared/ipc-channels'
import { localDateString } from '../../shared/dates'
import { getDb } from '../database'
import { logger } from '../logger'
import { ok, fail, assertSafePath, pickOpenPaths, pickSavePath, logNonFatal, PATH_REFUSED_MESSAGE } from './ipc-utils'
import { handlersFor, textArg } from './ipc-define'
import { getBackupDir, getScheduledConfig, getSecondPlaceConfig } from '../backup'
import { chooseSecondPlace, copyToSecondPlace, forgetSecondPlace, secondPlaceStatus, snoozeSecondPlace, testSecondPlace } from '../backup-second-place'
import { exportBackupPlan } from '../export-backup-plan'
import { hasRecoveryKey } from '../auth'
import { rememberSavedFile } from '../saved-files'

/** The reminder settings people already have (Settings > Backup > "Backup reminders") */
function reminderSettings(): { remindAfterDays: number; remindersOn: boolean } {
  let remindAfterDays = 7
  let remindersOn = true
  try {
    const rows = getDb().prepare("SELECT key, value FROM settings WHERE key IN ('backup_reminder_enabled', 'backup_reminder_days')").all() as Array<{ key: string; value: string }>
    for (const r of rows) {
      if (r.key === 'backup_reminder_enabled') remindersOn = r.value !== 'false'
      if (r.key === 'backup_reminder_days') remindAfterDays = Math.max(1, Math.min(365, Number(r.value) || 7))
    }
  } catch (err) { logNonFatal('ipc-backup-place', 'read backup reminder settings', err) }
  return { remindAfterDays, remindersOn }
}

const status = () => secondPlaceStatus(reminderSettings())

const define = handlersFor('ipc-backup-place')

export function registerBackupPlaceHandlers(): void {
  define(IPC.BACKUP_PLACE_STATUS, [], () => ok(status()))

  define(IPC.BACKUP_PLACE_CHOOSE, [], async () => {
    const [dir] = await pickOpenPaths({
      title: 'Choose a second place for backups: a folder on a USB drive, or a folder your cloud service keeps in sync',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (!dir) return ok(null)
    try { assertSafePath(dir) } catch { return fail(PATH_REFUSED_MESSAGE) }
    const { error } = await chooseSecondPlace(dir)
    return ok({ error, status: status() })
  })

  define(IPC.BACKUP_PLACE_COPY_NOW, [], async () => {
    if (!getSecondPlaceConfig().dir) return fail('Choose a second place for backups first.')
    await copyToSecondPlace()
    return ok(status())
  })

  // Opened the way a new computer opens it: with the password or recovery key typed here, nothing from this install
  define(IPC.BACKUP_PLACE_TEST, [textArg('Enter your password or recovery key (up to 1,024 characters).', { min: 1, max: 1024 })], async (secret) => ok(await testSecondPlace(secret)))

  define(IPC.BACKUP_PLACE_SNOOZE, [], () => { snoozeSecondPlace(); return ok(status()) })

  define(IPC.BACKUP_PLACE_FORGET, [], () => { forgetSecondPlace(); return ok(status()) })

  define(IPC.BACKUP_PLAN_PDF, [], async () => {
    const filePath = await pickSavePath({
      title: 'Save the backup plan',
      defaultPath: `backup-plan-${localDateString()}.pdf`,
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    })
    if (!filePath) return ok(null)
    assertSafePath(filePath)
    const s = status()
    const scheduled = getScheduledConfig()
    let recovery = false
    try { recovery = hasRecoveryKey() } catch (err) { logNonFatal('ipc-backup-place', 'read recovery key state', err) }
    try {
      await exportBackupPlan({
        secondPlace: s.dir, localFolder: getBackupDir(), lastOffsiteISO: s.lastOffsiteISO,
        scheduledHours: scheduled.enabled ? scheduled.intervalHours : null, hasRecoveryKey: recovery, remindAfterDays: s.remindAfterDays,
      }, filePath)
    } catch (err) {
      logger.error('ipc-backup-place', 'Backup plan PDF failed', err)
      return fail("The backup plan couldn't be saved. Try again, or choose a different folder.")
    }
    rememberSavedFile(filePath)
    return ok({ filePath })
  })
}
