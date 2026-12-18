/**
 * ipc-app.ts — APP_* and CLIPBOARD_WRITE handlers
 * App info, clipboard, file dialogs, factory reset, update checks, integrity, relaunch.
 */

import { app, BrowserWindow, shell, dialog, clipboard, net, safeStorage, session } from 'electron'
import { existsSync, unlinkSync, readdirSync, rmSync } from 'fs'
import { join, dirname, basename, win32, extname } from 'path'
import Store from 'electron-store'
import { fetchOnline } from '../offline-network'
import { privateStoreOptions } from '../private-files'
import { IPC } from '../../shared/ipc-channels'
import type { AppInfo } from '../../shared/types'
import { PRODUCT_NAME } from '../../shared/constants'
import { safeFileName } from '../../shared/fileName'
import { logger } from '../logger'
import { secureWrap, logNonFatal, ok, fail, rememberUserChosenPaths, openFileDialog, saveFileDialog, assertSafePath, clearUserChosenPaths } from './ipc-utils'
import { wasSavedByPulse, clearSavedFiles } from '../saved-files'
import { setTrayMode } from '../tray'
import { resetSentAppointments } from '../reminders'
import { applyLoginItem } from '../login-item'
import { clearPendingImport } from '../file-association'
import { resolveDatabasePath, closeDatabase, getDb, getPortableDataDir } from '../database'
import { reauthenticate, lockApp, isUnlocked } from '../auth'
import { forgetCloudBackupForErase } from '../cloud-backup'
import { stopBackupsForErase } from '../backup'
import { stopScheduledBackup } from '../index'
import { isLicenseDoc, licenseFilePath } from '../license-files'
import { isAppLink } from '../external-links'
import { legacyFilesDir } from '../leftover-documents'
import { eraseOpenedFiles, openedFilesLeftBehind } from '../attachment-files'
import { liveGrid } from '../../shared/liveRecords'
import { getSkippedUpdateVersion, setSkippedUpdateVersion, isValidVersion } from '../prefs'

/** How long "Erase everything" waits for a backup being written to stop */
const ERASE_BACKUP_WAIT_MS = 30_000
const DB_SIDECARS = ['-wal', '-shm', '-journal']

export const ERASE_DB_IN_USE = "Pulse couldn't remove your data because another program is using the file, so nothing was erased. Pulse has locked: close any backup or sync app that may be using it, sign in and try again."

/** What an erase meant to remove and is still there */
function whatEraseLeftBehind(dbPath: string, dataDir: string, leftovers: RegExp): string[] {
  const left = [dbPath, ...DB_SIDECARS.map(suffix => dbPath + suffix), join(dataDir, 'backups'), legacyFilesDir(dataDir)].filter(p => existsSync(p))
  // Opened copies: the private folder in the system's temp folder, and the data folder's old one
  left.push(...openedFilesLeftBehind())
  try {
    for (const name of readdirSync(dataDir)) if (leftovers.test(name)) left.push(join(dataDir, name))
  } catch { /* the folder itself is gone */ }
  return left
}

// A renderer suggestion can come from imported text. It may name the file,
// never the directory the native dialog opens. win32 recognizes both separators.
function suggestedName(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096) return undefined
  const name = safeFileName(win32.basename(value).replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ''), '')
  if (!name) return undefined
  if (Buffer.byteLength(name) <= 255) return name
  const ext = extname(name)
  if (Buffer.byteLength(ext) > 32) return undefined
  let stem = ''
  let bytes = Buffer.byteLength(ext)
  for (const char of name) {
    bytes += Buffer.byteLength(char)
    if (bytes > 255) break
    stem += char
  }
  return safeFileName(stem + ext, '') || undefined
}

/** Compare two pre-release tag strings per semver 2.0.0; returns >0 if a > b, <0 if a < b, 0 if equal. */
function comparePreRelease(a: string | undefined, b: string | undefined): number {
  if (!a && !b) return 0
  if (!a) return 1
  if (!b) return -1
  const aParts = a.split('.')
  const bParts = b.split('.')
  const len = Math.max(aParts.length, bParts.length)
  for (let i = 0; i < len; i++) {
    const ap = aParts[i]
    const bp = bParts[i]
    if (ap === undefined) return -1
    if (bp === undefined) return 1
    const aNum = /^\d+$/.test(ap)
    const bNum = /^\d+$/.test(bp)
    if (aNum && bNum) {
      const diff = Number(ap) - Number(bp)
      if (diff !== 0) return diff
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1
    } else if (ap !== bp) {
      return ap < bp ? -1 : 1
    }
  }
  return 0
}

/** Returns true if `remote` is a higher semver than `current` (X.Y.Z[-pre] format). */
function isNewerVersion(remote: string, current: string): boolean {
  const parse = (v: string) => {
    const clean = v.trim().replace(/^v/i, '')
    const dash = clean.indexOf('-')
    const core = dash === -1 ? clean : clean.slice(0, dash)
    const pre = dash === -1 ? undefined : clean.slice(dash + 1)
    const parts = core.split('.').map(n => parseInt(n, 10) || 0)
    return { maj: parts[0] ?? 0, min: parts[1] ?? 0, pat: parts[2] ?? 0, pre }
  }
  const r = parse(remote)
  const c = parse(current)
  if (r.maj !== c.maj) return r.maj > c.maj
  if (r.min !== c.min) return r.min > c.min
  if (r.pat !== c.pat) return r.pat > c.pat
  return comparePreRelease(r.pre, c.pre) > 0
}

/** The automatic update check is on unless switched off; unreadable means off */
function automaticUpdateCheckAllowed(): boolean {
  try {
    const row = getDb().prepare("SELECT value FROM settings WHERE key = 'auto_update_check'").get() as { value: string } | undefined
    return row?.value !== 'false'
  } catch (err) {
    logNonFatal('ipc-app', 'read auto_update_check', err)
    return false
  }
}

/**
 * Whether first-run setup is finished, read the way ONBOARDING_CHECK reads it: the
 * app_meta flag, or (an install from before the flag) any list existing. Setup asks
 * about the automatic update check, so nothing is checked until it's answered (AUDIT-087).
 */
function setupFinished(): boolean {
  try {
    const db = getDb()
    const meta = db.prepare("SELECT value FROM app_meta WHERE key = 'onboarding_complete'").get() as { value: string } | undefined
    if (meta) return meta.value === '1'
    return !!db.prepare(`SELECT 1 FROM grids WHERE ${liveGrid('')} LIMIT 1`).get()
  } catch (err) {
    logNonFatal('ipc-app', 'read onboarding_complete', err)
    return false
  }
}

/** Match auth's safeStorage API without inspecting any saved sign-in details. */
function passwordVaultAvailable(): boolean | null {
  try {
    if (!app.isReady()) return null
    if (process.platform === 'linux') {
      // Electron's basic_text fallback uses a fixed password, even if encryption is available.
      const backend = safeStorage.getSelectedStorageBackend()
      if (backend === 'basic_text') return false
      if (backend === 'unknown') return null
    }
    return safeStorage.isEncryptionAvailable()
  } catch {
    // A failed capability check should never prevent setup or imply extra protection.
    return null
  }
}

export function registerAppHandlers(): void {
  // ── Clipboard ───────────────────────────────────────────────────────────
  secureWrap(IPC.CLIPBOARD_WRITE, 'ipc-app', async (_e, text: string) => {
    if (typeof text !== 'string' || text.length > 1_000_000) return fail("That's too much text to copy at once.")
    // Electron 44 made clipboard writes async; await so a failure reaches secureWrap's catch
    await clipboard.writeText(text)
    return ok(true)
  })

  // ── App utilities ─────────────────────────────────────────────────────────
  secureWrap(IPC.APP_GET_INFO, 'ipc-app', (_e, include?: unknown) => {
    const dbPath = resolveDatabasePath()
    const info: AppInfo = {
      version: app.getVersion(),
      dbExists: existsSync(dbPath),
      backupDir: '',
      isPortable: app.isPackaged,
      platform: process.platform
    }
    // Only setup and Security need this. A platform or version check shouldn't touch the vault.
    if (include === 'password-vault') info.passwordVaultAvailable = passwordVaultAvailable()
    return ok(info)
  })

  secureWrap(IPC.APP_OPEN_EXTERNAL, 'ipc-app', async (_e, url: string) => {
    // Pulse's own https pages only (F-035): parsed, so userinfo tricks (https://github.com@evil) don't pass
    if (typeof url === 'string' && isAppLink(url)) {
      try {
        await shell.openExternal(new URL(url).href)
        return ok(true)
      } catch (err) {
        logNonFatal('ipc-app', 'APP_OPEN_EXTERNAL', err)
        return fail("Pulse couldn't open your browser. Copy the address into it instead.")
      }
    }
    return fail("That link can't be opened from here. Pulse only opens its own https pages.")
  })

  // The license texts ship inside the app, so they open offline
  secureWrap(IPC.APP_OPEN_LICENSE, 'ipc-app', async (_e, which: unknown) => {
    if (!isLicenseDoc(which)) return fail('Unknown license file')
    const file = licenseFilePath(which, app.isPackaged, process.resourcesPath, app.getAppPath())
    if (!existsSync(file)) return fail("We couldn't find the license file in this copy of Pulse.")
    const error = await shell.openPath(file)
    if (error) {
      logNonFatal('ipc-app', 'APP_OPEN_LICENSE openPath', error)
      return fail("We couldn't open the license file. Your computer may not have an app for text files.")
    }
    return ok(true)
  })

  // "Backup saved to USB · Show": only a file Pulse wrote this session, never a
  // path the renderer made up, and still through the path checks
  secureWrap(IPC.APP_SHOW_IN_FOLDER, 'ipc-app', (_e, filePath: unknown) => {
    if (typeof filePath !== 'string' || filePath.length === 0 || filePath.length > 4096 || !wasSavedByPulse(filePath)) {
      return fail('Pulse can only show files it saved itself.')
    }
    assertSafePath(filePath)
    if (!existsSync(filePath)) return fail("That file isn't there any more. It may have been moved or deleted.")
    shell.showItemInFolder(filePath)
    return ok(true)
  })

  secureWrap(IPC.APP_SHOW_FILE_DIALOG, 'ipc-app', async (_e, rawOptions: Electron.OpenDialogOptions) => {
    // No options (null) is a plain dialog, not a TypeError (Q-056)
    const options: Electron.OpenDialogOptions = rawOptions && typeof rawOptions === 'object' ? rawOptions : {}
    // Sanitize: only allow safe dialog properties from the renderer
    const safeProps: Electron.OpenDialogOptions['properties'] =
      (Array.isArray(options.properties) ? options.properties : []).filter(p =>
        ['openFile', 'openDirectory', 'multiSelections'].includes(p)
      ) as Electron.OpenDialogOptions['properties']
    const safeOptions: Electron.OpenDialogOptions = {
      title: typeof options.title === 'string' ? options.title.slice(0, 200) : undefined,
      properties: safeProps,
      filters: Array.isArray(options.filters)
        ? options.filters.slice(0, 10).map(f => ({
            name: String(f.name).slice(0, 100),
            extensions: (f.extensions ?? []).slice(0, 20).map(e => String(e).replace(/[^a-zA-Z0-9*.-]/g, '').slice(0, 20))
          }))
        : undefined,
      defaultPath: suggestedName(options.defaultPath),
    }
    const result = await openFileDialog(safeOptions)
    // The person picked these, so later handlers may use them wherever they are
    if (!result.canceled) rememberUserChosenPaths(result.filePaths)
    return ok(result)
  })

  secureWrap(IPC.APP_SHOW_SAVE_DIALOG, 'ipc-app', async (_e, rawOptions: Electron.SaveDialogOptions) => {
    const options: Electron.SaveDialogOptions = rawOptions && typeof rawOptions === 'object' ? rawOptions : {}
    // Sanitize: only allow safe dialog properties from the renderer
    const safeOptions: Electron.SaveDialogOptions = {
      title: typeof options.title === 'string' ? options.title.slice(0, 200) : undefined,
      defaultPath: suggestedName(options.defaultPath),
      filters: Array.isArray(options.filters)
        ? options.filters.slice(0, 10).map(f => ({
            name: String(f.name).slice(0, 100),
            extensions: (f.extensions ?? []).slice(0, 20).map(e => String(e).replace(/[^a-zA-Z0-9*.-]/g, '').slice(0, 20))
          }))
        : undefined,
    }
    const result = await saveFileDialog(safeOptions)
    // A save choice also vouches for its folder: handlers may add an extension (.pulse-backup)
    if (!result.canceled && result.filePath) rememberUserChosenPaths([dirname(result.filePath)])
    return ok(result)
  })

  secureWrap(IPC.APP_FACTORY_RESET, 'ipc-app', async (_e, password: string) => {
    // Verify password before allowing destructive action
    if (!password || typeof password !== 'string') return fail('Enter your password to confirm.')
    if (password.length > 1024) return fail('Passwords can be up to 1,024 characters.')
    try {
      await reauthenticate(password)
    } catch (err) {
      logNonFatal('ipc-app', 'APP_FACTORY_RESET password verify', err)
      // What matters most at this moment is that nothing was erased
      const msg = err instanceof Error ? err.message : ''
      if (msg.startsWith('Too many failed attempts')) return fail(`${msg} Nothing was erased.`)
      if (msg === 'Incorrect password') return fail("That password didn't work. Nothing was erased.")
      return fail("Pulse couldn't check your password, so nothing was erased.")
    }
    // Background mode off first: its close hook would keep counts and appointment
    // times from the erased data for the tray and its reminders
    try { setTrayMode(false) } catch (err) { logNonFatal('ipc-app', 'APP_FACTORY_RESET leave background mode', err) }
    stopScheduledBackup()
    // A backup being written (scheduled, "Run now", the copy for the second place)
    // is stopped before its file is put in place, and waited for, so no full copy
    // that opens with the old password is finished after the erase
    await stopBackupsForErase(ERASE_BACKUP_WAIT_MS)
    if (!isUnlocked()) return fail('Pulse locked before it could erase your data. Nothing was erased.')
    // Zero the in-memory DB key immediately, then close the DB connection
    lockApp()
    closeDatabase()
    // Nothing from the erased data stays in memory: reminder times, files and
    // folders chosen or saved this session, a template file waiting to open
    resetSentAppointments()
    clearSavedFiles()
    clearUserChosenPaths()
    clearPendingImport()
    const dbPath = resolveDatabasePath()
    // The data first: if another program holds the file, nothing else is erased
    // yet, so signing in again opens everything as before and the erase can be tried again
    try {
      if (existsSync(dbPath)) unlinkSync(dbPath)
    } catch (err) {
      logger.error('ipc-app', 'APP_FACTORY_RESET could not delete the database', err)
      try { _e.sender.send(IPC.AUTH_FORCE_LOCK) } catch (sendErr) { logNonFatal('ipc-app', 'send force-lock after a failed erase', sendErr) }
      return fail(ERASE_DB_IN_USE)
    }
    // A previous connection can also leave a rollback journal beside the database.
    for (const suffix of DB_SIDECARS) {
      const p = dbPath + suffix
      if (existsSync(p)) try { unlinkSync(p) } catch (err) { logNonFatal('ipc-app', `APP_FACTORY_RESET delete ${suffix}`, err) }
    }
    const dataDir = getPortableDataDir()
    // The sign-in next, with no pause in between: stopped after this point, no
    // password opens anything that is left
    try { new Store(privateStoreOptions('pulse-secure', dataDir)).clear() } catch (err) { logNonFatal('ipc-app', 'APP_FACTORY_RESET clear store pulse-secure', err) }
    // "Permanently deletes all data" must include every local copy that, together
    // with the old password, could reopen it: the credential backup copy, any
    // quarantined credential files, databases moved aside, and the local backups
    // folder (auto, pre-migration, pre-restore). Backups the user saved elsewhere
    // (USB, other folders) are theirs to keep and are not touched.
    const leftovers = /^(pulse-secure\.backup\.json(?:\.tmp)?|pulse-secure\.(?:corrupt|snapshot)-.*\.json|pulse-(orphaned|moved-for-restore)-.*\.db(-wal|-shm|-journal)?|restore-tmp-.*)$/
    try {
      for (const name of readdirSync(dataDir)) {
        if (leftovers.test(name)) {
          try { rmSync(join(dataDir, name), { recursive: true, force: true }) } catch (err) { logNonFatal('ipc-app', `APP_FACTORY_RESET delete ${name}`, err) }
        }
      }
    } catch (err) { logNonFatal('ipc-app', 'APP_FACTORY_RESET list data dir', err) }
    try { rmSync(join(dataDir, 'logs'), { recursive: true, force: true }) } catch (err) { logNonFatal('ipc-app', 'APP_FACTORY_RESET delete logs', err) }
    // Copies of attached files opened for viewing (normally already wiped by the close hook),
    // in the system's temp folder and where earlier builds put them
    try { eraseOpenedFiles() } catch (err) { logNonFatal('ipc-app', 'APP_FACTORY_RESET delete opened files', err) }
    try { rmSync(join(dataDir, 'tmp-cloud-backup'), { recursive: true, force: true }) } catch (err) { logNonFatal('ipc-app', 'APP_FACTORY_RESET delete cloud backup temp files', err) }
    try { rmSync(join(dataDir, 'backups'), { recursive: true, force: true }) } catch (err) { logNonFatal('ipc-app', 'APP_FACTORY_RESET delete local backups', err) }
    // Documents Pulse 1.x kept as plain, unencrypted copies (security sweep M2)
    try { rmSync(legacyFilesDir(dataDir), { recursive: true, force: true }) } catch (err) { logNonFatal('ipc-app', 'APP_FACTORY_RESET delete old documents', err) }
    // Cancel Pulse's Google Drive access (a few seconds at most, never stops the erase);
    // it reads its own sign-in, so that store is cleared after it
    await forgetCloudBackupForErase()
    // The other stores: preferences and backup settings
    // (pulse-license is left over from versions that had a paid license)
    for (const storeName of ['pulse-prefs', 'pulse-backup-config', 'pulse-backup-status', 'pulse-cloud-backup', 'pulse-license', 'pulse-migration-status']) {
      try { new Store(privateStoreOptions(storeName, dataDir)).clear() } catch (err) { logNonFatal('ipc-app', `APP_FACTORY_RESET clear store ${storeName}`, err) }
    }
    // The system's start-at-login entry follows the cleared preferences now, not at the next launch
    applyLoginItem()
    // The window's own storage (outside the data folder on Windows): the cached
    // workspace words and measure names, and other small window preferences
    try { await session.defaultSession.clearStorageData({ storages: ['localstorage'] }) } catch (err) { logNonFatal('ipc-app', 'APP_FACTORY_RESET clear window storage', err) }
    // The browser engine's caches sit beside it (pages and scripts of the app itself):
    // nothing of the person's, but "everything Pulse keeps" should leave none of it
    try { await session.defaultSession.clearCache() } catch (err) { logNonFatal('ipc-app', 'APP_FACTORY_RESET clear cache', err) }
    try { await session.defaultSession.clearCodeCaches({}) } catch (err) { logNonFatal('ipc-app', 'APP_FACTORY_RESET clear code caches', err) }
    // Say plainly what couldn't be removed (another program holding a file), rather than "everything"
    const leftBehind = whatEraseLeftBehind(dbPath, dataDir, leftovers)
    if (leftBehind.length > 0) {
      logger.warn('ipc-app', `APP_FACTORY_RESET left ${leftBehind.length} item(s) behind`)
      try {
        await dialog.showMessageBox({
          type: 'warning',
          message: 'Pulse erased your data and sign-in, but couldn\'t remove everything',
          detail: `Another program may have been using these. Delete them yourself:\n\n${leftBehind.join('\n')}`,
        })
      } catch (err) { logNonFatal('ipc-app', 'APP_FACTORY_RESET say what was left', err) }
    }
    return ok({ leftBehind })
  })

  // { manual: true } is the "Check for updates" button, which always runs. Any
  // other call is automatic and obeys Settings → About, read here in main so no
  // caller can skip it; if the setting can't be read, the automatic check stays off.
  secureWrap(IPC.APP_CHECK_FOR_UPDATES, 'ipc-app', async (_e, opts?: { manual?: boolean }) => {
    // End-to-end runs (NODE_ENV=test outside vitest) stay offline, so no update banner shifts their screens
    if (process.env.NODE_ENV === 'test' && !process.env.VITEST) return ok({ available: false })
    const manual = !!opts && typeof opts === 'object' && opts.manual === true
    if (!manual && !automaticUpdateCheckAllowed()) return ok({ available: false })
    // Not before setup has asked about it; the caller may try again once setup is done
    if (!manual && !setupFinished()) return ok({ available: false, setupPending: true })
    const UPDATE_CHECK_URL = 'https://raw.githubusercontent.com/J2matlock/pulse-releases/main/latest.json'
    const UPDATE_ALLOWED_URL_PREFIX = 'https://github.com/J2matlock/pulse-releases/'
    let data: { version?: string; downloadUrl?: string; downloads?: Partial<Record<'win' | 'mac' | 'linux', string>>; releaseNotes?: string }
    // Couldn't find out: the button says so instead of "You have the latest version" (F-036);
    // the automatic check stays silent, as before
    const unknown = () => ok(manual ? { available: false, unreachable: true } : { available: false })
    try {
      // Use Chromium's network stack with the computer's proxy settings.
      // The Node-only test runner has no Electron session.
      const useChromiumFetch = typeof app.isReady === 'function' && app.isReady() === true && typeof net?.fetch === 'function'
      const res = useChromiumFetch
        ? await fetchOnline(UPDATE_CHECK_URL, { signal: AbortSignal.timeout(8000) })
        : await fetch(UPDATE_CHECK_URL, { signal: AbortSignal.timeout(8000) })
      if (!res.ok) return unknown()
      data = await res.json() as typeof data
    } catch (err) {
      // Offline, timed out or a proxy in the way: normal for an offline app, not an error
      logger.info('ipc-app', 'Update check could not reach the release page', { error: err instanceof Error ? err.message : String(err) })
      return unknown()
    }
    if (!data || typeof data !== 'object') return unknown()
    if (typeof data.version !== 'string') return unknown()
    const cleanVersion = data.version.trim().replace(/^v/i, '')
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(cleanVersion)) return unknown()
    // Only a file built for this computer: releases carry a Windows .exe and an x86-64 Linux
    // AppImage, and the older single downloadUrl is the .exe. Anything else (a Mac, arm64 Linux)
    // gets no link, so the banner opens the release page instead of a file that won't run.
    const platformKey = process.platform === 'win32' ? 'win'
      : process.platform === 'darwin' ? 'mac'
      : process.platform === 'linux' && process.arch === 'x64' ? 'linux'
      : null
    const platformUrl = platformKey && data.downloads && typeof data.downloads === 'object' ? data.downloads[platformKey] : undefined
    // Validate downloadUrl: must be HTTPS, no userinfo/port, and match the expected repo prefix after normalization
    const rawDownloadUrl = typeof platformUrl === 'string' ? platformUrl : process.platform === 'win32' ? data.downloadUrl : undefined
    let safeDownloadUrl: string | undefined
    if (typeof rawDownloadUrl === 'string' && rawDownloadUrl.length > 0) {
      try {
        const parsed = new URL(rawDownloadUrl)
        if (
          parsed.protocol === 'https:' &&
          !parsed.username &&
          !parsed.password &&
          !parsed.port &&
          parsed.href.startsWith(UPDATE_ALLOWED_URL_PREFIX)
        ) {
          safeDownloadUrl = parsed.href
        }
      } catch (err) { logNonFatal('ipc-app', 'APP_CHECK_FOR_UPDATES URL parse', err) }
    }
    const releaseNotes = typeof data.releaseNotes === 'string' ? data.releaseNotes.slice(0, 10000) : undefined
    const available = isNewerVersion(cleanVersion, app.getVersion())
    return ok({ available, version: cleanVersion, downloadUrl: safeDownloadUrl, releaseNotes })
  })

  // "Skip this version" on the update banner (S-4). Kept in the preferences file,
  // not the database, and not gated by enforceWritable: it's not record data.
  secureWrap(IPC.APP_UPDATE_SKIPPED_GET, 'ipc-app', () => ok(getSkippedUpdateVersion()))

  secureWrap(IPC.APP_UPDATE_SKIP, 'ipc-app', (_e, version: unknown) => {
    if (version !== null && !isValidVersion(version)) return fail('That isn\'t a version number Pulse knows.')
    setSkippedUpdateVersion(version)
    return ok(getSkippedUpdateVersion())
  })

  secureWrap(IPC.APP_INTEGRITY_CHECK, 'ipc-app', () => {
    const result = getDb().prepare('PRAGMA integrity_check').get() as { integrity_check: string }
    return ok(result.integrity_check === 'ok')
  })

  secureWrap(IPC.APP_CREATE_DESKTOP_SHORTCUT, 'ipc-app', () => {
    if (process.platform !== 'win32') {
      return fail('Desktop shortcuts can only be created automatically on Windows.')
    }
    const rawExecDir = dirname(process.execPath)
    const portableDir = process.env.PORTABLE_EXECUTABLE_DIR
      || (basename(rawExecDir).toLowerCase() === '.pulse-app' ? dirname(rawExecDir) : null)
    const candidateLauncher = process.env.PORTABLE_EXECUTABLE_FILE
      || (portableDir ? join(portableDir, 'PULSE.exe') : null)
    const target = candidateLauncher && existsSync(candidateLauncher)
      ? candidateLauncher
      : process.execPath
    const shortcutPath = join(app.getPath('desktop'), `${PRODUCT_NAME}.lnk`)
    const created = typeof shell.writeShortcutLink === 'function' && shell.writeShortcutLink(shortcutPath, 'create', {
      target,
      cwd: dirname(target),
      description: `${PRODUCT_NAME} — Private offline tracker`,
    })
    if (!created) {
      return fail("Pulse couldn't place a shortcut on your Desktop — right-click PULSE.exe and choose Send to → Desktop instead.")
    }
    return ok({ shortcutPath })
  })

  secureWrap(IPC.APP_RELAUNCH, 'ipc-app', () => {
    // Reload the renderer instead of full process restart.
    // Full app.relaunch() + app.exit(0) can fail in dev mode because
    // the relaunched Electron process loses the Vite dev server URL.
    // Lock properly, as AUTH_LOCK does, so the reloaded renderer starts at the
    // lock screen with the database closed: left open, every data handler would
    // still answer, and the next unlock would orphan this connection.
    stopScheduledBackup()
    lockApp()
    closeDatabase()
    const wins = BrowserWindow.getAllWindows()
    if (wins.length > 0) {
      wins[0]!.webContents.reloadIgnoringCache()
    } else {
      app.relaunch()
      app.exit(0)
    }
    return ok(null)
  })
}
