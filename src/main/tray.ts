/**
 * tray.ts — "Keep running in the background" (generalization W11 §3).
 *
 * When on, closing the window locks (backup, key zeroed, database closed) and
 * hides it instead of quitting; a tray icon offers Open, Lock now and Quit.
 * Reminders keep coming from counts and appointment times captured at lock
 * time and held in memory only (see `snapshotForLock` in reminders.ts).
 */
import { app, Menu, Tray, nativeImage, type BrowserWindow } from 'electron'
import { join } from 'path'
import { prefs } from './prefs'
import { cancelPendingSignIn } from './lockers'
import { registerCloseHook } from './database'
import { runAutoBackup, recordAutoBackupFailure, describeBackupError, copyBeforeClosingIfSet, LOCK_COPY_MS } from './backup'
import { snapshotForLock, setLockedSnapshot, setReminderShowGate, type LockedSnapshot } from './reminders'
import { logger } from './logger'
import { logNonFatal } from './ipc/ipc-utils'
import { PRODUCT_NAME } from '../shared/constants'
import { localDateString } from '../shared/dates'

let tray: Tray | null = null
let pendingLock: Promise<void> | null = null
/** Refreshes the tooltip just after midnight */
let dayTimer: ReturnType<typeof setTimeout> | null = null

export function isTrayMode(): boolean {
  try { return prefs().get('trayMode', false) === true } catch { return false }
}

/**
 * "Pulse: 3 due today, 1 overdue" — counts only; the window title when there's nothing.
 * Counts taken on an earlier day are out of date after midnight ("due today" is now overdue),
 * so they aren't shown then.
 */
export function trayTooltip(snap: Pick<LockedSnapshot, 'counts'> & { date?: string; notificationsOn?: boolean } | null, unlocked: boolean, today: string = localDateString()): string {
  if (unlocked) return PRODUCT_NAME
  // Reminders switched off: the icon doesn't keep saying what's due either
  if (snap?.notificationsOn === false) return `${PRODUCT_NAME} (locked)`
  if (snap?.date && snap.date !== today) return `${PRODUCT_NAME} (locked): unlock to see what's due`
  const parts: string[] = []
  if (snap && snap.counts.dueToday > 0) parts.push(`${snap.counts.dueToday} due today`)
  if (snap && snap.counts.overdue > 0) parts.push(`${snap.counts.overdue} overdue`)
  return parts.length ? `${PRODUCT_NAME} (locked): ${parts.join(', ')}` : `${PRODUCT_NAME} (locked)`
}

function iconPath(): string {
  return app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, '../../build/icon-256.png')
}

interface TrayHooks {
  window: () => BrowserWindow | null
  isUnlocked: () => boolean
  /** Settles once locked: the window's edits sent, a copy made, any restore under way finished */
  lock: (reason: string) => Promise<void>
}

let hooks: TrayHooks | null = null

function showWindow(): void {
  const win = hooks?.window()
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function buildMenu(): Menu {
  return Menu.buildFromTemplate([
    // Wait for a lock in progress, so "Open" never shows the unlocked app
    { label: `Open ${PRODUCT_NAME}`, click: () => { void afterTrayLock().then(showWindow) } },
    { label: 'Lock now', enabled: hooks?.isUnlocked() ?? false, click: () => { void hooks?.lock('locked from the tray') } },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ])
}

/** Settles once a close to the tray has finished locking (at once when none is under way) */
export function afterTrayLock(): Promise<void> {
  return pendingLock ?? Promise.resolve()
}

/** Refresh the icon's menu and tooltip (after locking or unlocking) */
export function refreshTray(snap: LockedSnapshot | null = null): void {
  if (!tray) return
  const unlocked = hooks?.isUnlocked() ?? false
  tray.setToolTip(trayTooltip(snap, unlocked))
  tray.setContextMenu(buildMenu())
  // Again just after midnight, so yesterday's counts don't stay up overnight
  if (dayTimer) clearTimeout(dayTimer)
  const now = new Date()
  dayTimer = setTimeout(() => refreshTray(snap), new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5).getTime() - now.getTime())
  dayTimer.unref?.()
}

function createTray(): void {
  if (tray) return
  try {
    const image = nativeImage.createFromPath(iconPath()).resize({ width: process.platform === 'darwin' ? 18 : 22 })
    tray = new Tray(image)
    tray.on('click', () => { void afterTrayLock().then(showWindow) })
    refreshTray()
  } catch (err) {
    logNonFatal('tray', 'create tray icon', err)
    tray = null
  }
}

function destroyTray(): void {
  tray?.destroy()
  tray = null
  if (dayTimer) clearTimeout(dayTimer)
  dayTimer = null
}

/** Called once at startup with how to reach the window and lock */
export function initTray(h: TrayHooks): void {
  hooks = h
  // A reminder clicked while the window closes to the tray waits for the lock too
  setReminderShowGate(afterTrayLock)
  // Any lock while in background mode keeps what reminders need (memory only)
  registerCloseHook(() => {
    if (!isTrayMode()) return
    const snap = snapshotForLock()
    setLockedSnapshot(snap)
    // The database closes right after this hook; refresh once it has
    setImmediate(() => refreshTray(snap))
  })
  if (isTrayMode()) createTray()
}

export function setTrayMode(on: boolean): boolean {
  prefs().set('trayMode', on)
  if (on) createTray(); else destroyTray()
  return on
}

/**
 * The window's close button in background mode: back up, lock and hide.
 * Returns once locked; "Open" from the tray waits for this.
 */
export function closeToTray(win: BrowserWindow): Promise<void> {
  if (pendingLock) return pendingLock
  win.hide()
  // A password check or restore can still be preparing the first live key.
  // Don't let it unlock the hidden window. No backup or lock is needed yet.
  if (!hooks?.isUnlocked()) {
    cancelPendingSignIn()
    return Promise.resolve()
  }
  const active = hooks
  pendingLock = (async () => {
    try {
      try {
        // A copy outside this computer if anything changed, waited for briefly (6d)
        await copyBeforeClosingIfSet(LOCK_COPY_MS)
        await Promise.race([runAutoBackup(), new Promise(resolve => setTimeout(resolve, 12000))])
      } catch (err) {
        logNonFatal('tray', 'auto-backup on close to tray', err)
        try { recordAutoBackupFailure(describeBackupError(err)) } catch (recErr) { logNonFatal('tray', 'record backup failure', recErr) }
      }
      // Until this settles the window is still unlocked; "Open", a second launch
      // and a reminder click wait for it through afterTrayLock()
      try { await active.lock('window closed to the tray') } catch (err) { logNonFatal('tray', 'lock on close to tray', err) }
      logger.info('tray', 'Running in the background')
    } finally {
      pendingLock = null
    }
  })()
  return pendingLock
}
