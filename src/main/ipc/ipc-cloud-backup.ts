/**
 * ipc-cloud-backup.ts — IPC handlers for opt-in direct Cloud Backup (Google Drive)
 * and local synced cloud-folder detection.
 *
 * While DIRECT_DRIVE_BACKUP is false (Pulse 4.0) every direct-Drive handler
 * answers with one refusal; the synced-folder ones (detect, use) work as always.
 */
import { z } from 'zod'
import { IPC } from '../../shared/ipc-channels'
import { textLength } from '../../shared/textLength'
import { ok, fail, assertSafePath, rememberUserChosenPaths, PATH_REFUSED_MESSAGE, logNonFatal } from './ipc-utils'
import { handlersFor, textArg } from './ipc-define'
import {
  connectGoogleDrive,
  detectLocalSyncFolders,
  disconnectCloudBackup,
  discardCloudRestoreDownloads,
  downloadCloudBackupForRestore,
  getCloudBackupStatus,
  prepareSyncFolder,
  testCloudBackup,
  uploadCloudBackupNow,
} from '../cloud-backup'
import { chooseSecondPlace, secondPlaceStatus } from '../backup-second-place'
import { getDb } from '../database'
import { getDbKey } from '../auth'
import { DIRECT_DRIVE_BACKUP, DIRECT_DRIVE_OFF_MESSAGE } from '../../shared/directDriveBackup'

/** The one answer a direct-Drive request gets in a build without it, or null to go ahead */
function refuseWhileDriveOff(): { ok: false; error: string } | null {
  return DIRECT_DRIVE_BACKUP ? null : fail(DIRECT_DRIVE_OFF_MESSAGE)
}

function requireUnlocked(): { ok: false; error: string } | null {
  try {
    if (getDbKey().length > 0) return null
  } catch { /* locked */ }
  return fail('Unlock Pulse first to change cloud backup settings.')
}

function reminderSettings(): { remindAfterDays: number; remindersOn: boolean } {
  let remindAfterDays = 7
  let remindersOn = true
  try {
    const rows = getDb().prepare("SELECT key, value FROM settings WHERE key IN ('backup_reminder_enabled', 'backup_reminder_days')").all() as Array<{ key: string; value: string }>
    for (const r of rows) {
      if (r.key === 'backup_reminder_enabled') remindersOn = r.value !== 'false'
      if (r.key === 'backup_reminder_days') remindAfterDays = Math.max(1, Math.min(365, Number(r.value) || 7))
    }
  } catch (err) { logNonFatal('ipc-cloud-backup', 'read backup reminder settings', err) }
  return { remindAfterDays, remindersOn }
}

const define = handlersFor('ipc-cloud-backup')

export function registerCloudBackupHandlers(): void {
  define(IPC.CLOUD_BACKUP_STATUS, [], () => refuseWhileDriveOff() ?? ok(getCloudBackupStatus()))

  define(IPC.CLOUD_BACKUP_DETECT_FOLDERS, [], () => ok(detectLocalSyncFolders()))

  define(IPC.CLOUD_BACKUP_USE_SYNC_FOLDER, [
    textArg('Invalid folder path', { min: 1, max: 1024 }),
  ], async (dir) => {
    const locked = requireUnlocked()
    if (locked) return locked
    const detected = detectLocalSyncFolders()
    if (!detected.some(f => f.path === dir)) return fail(PATH_REFUSED_MESSAGE)
    const prepared = prepareSyncFolder(dir)
    rememberUserChosenPaths([prepared])
    try { assertSafePath(prepared) } catch { return fail(PATH_REFUSED_MESSAGE) }
    const { error } = await chooseSecondPlace(prepared)
    return ok({ error, status: secondPlaceStatus(reminderSettings()) })
  })

  define(IPC.CLOUD_BACKUP_CONNECT_GOOGLE, [
    z.object({
      clientId: z.string().check(textLength({ max: 300 })).optional(),
      clientSecret: z.string().check(textLength({ max: 300 })).optional(),
      uploadNow: z.boolean().optional(),
    }).optional(),
  ], async (input) => {
    const off = refuseWhileDriveOff()
    if (off) return off
    const locked = requireUnlocked()
    if (locked) return locked
    return ok(await connectGoogleDrive(input ?? {}))
  })

  define(IPC.CLOUD_BACKUP_UPLOAD_NOW, [], async () => {
    const off = refuseWhileDriveOff()
    if (off) return off
    const locked = requireUnlocked()
    if (locked) return locked
    return ok(await uploadCloudBackupNow())
  })

  define(IPC.CLOUD_BACKUP_TEST, [
    textArg('Enter your password or recovery key (up to 1,024 characters).', { min: 1, max: 1024 }),
  ], async (secret) => refuseWhileDriveOff() ?? ok(await testCloudBackup(secret)))

  define(IPC.CLOUD_BACKUP_DOWNLOAD_RESTORE, [
    z.object({
      provider: z.literal('google_drive').optional(),
      googleClientId: z.string().check(textLength({ max: 300 })).optional(),
      googleClientSecret: z.string().check(textLength({ max: 300 })).optional(),
    }).optional(),
  ], async (input) => {
    const off = refuseWhileDriveOff()
    if (off) return off
    // Works on the lock screen too (restoring on a new computer): it stores no sign-in
    // unless Google Drive was already connected in Settings, so nothing starts uploading
    const res = await downloadCloudBackupForRestore(input ?? { provider: 'google_drive' })
    rememberUserChosenPaths([res.filePath])
    return ok(res)
  })

  // The restore form closed (restored, cancelled or left): its downloaded copy goes
  define(IPC.CLOUD_BACKUP_DISCARD_DOWNLOAD, [], () => refuseWhileDriveOff() ?? ok(discardCloudRestoreDownloads()))

  define(IPC.CLOUD_BACKUP_DISCONNECT, [
    z.object({ forgetAppKey: z.boolean().optional() }).optional(),
  ], async (input) => {
    const off = refuseWhileDriveOff()
    if (off) return off
    const locked = requireUnlocked()
    if (locked) return locked
    return ok(await disconnectCloudBackup(input ?? {}))
  })
}
