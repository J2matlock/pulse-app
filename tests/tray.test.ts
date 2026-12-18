/** Background mode (W11 §3–4): close-to-tray, the tooltip's counts, and the sign-in entry. */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const h = vi.hoisted(() => ({
  prefs: {} as Record<string, unknown>,
  order: [] as string[],
  closeHooks: [] as Array<() => void>,
  tooltip: '' as string,
  loginCalls: [] as unknown[],
  openedAtLogin: false,
  /** A backup that waits for this before it finishes */
  backupGate: null as Promise<void> | null,
}))

vi.mock('electron', () => ({
  app: { isPackaged: false, quit: () => {}, setLoginItemSettings: (o: unknown) => { h.loginCalls.push(o) }, getLoginItemSettings: () => ({ wasOpenedAtLogin: h.openedAtLogin }) },
  Menu: { buildFromTemplate: (t: unknown) => t },
  Tray: class { on() {} setToolTip(s: string) { h.tooltip = s } setContextMenu() {} destroy() {} },
  nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
}))
vi.mock('../src/main/prefs', () => ({ prefs: () => ({ get: (k: string, d: unknown) => (k in h.prefs ? h.prefs[k] : d), set: (k: string, v: unknown) => { h.prefs[k] = v } }) }))
vi.mock('../src/main/database', () => ({ registerCloseHook: (fn: () => void) => { h.closeHooks.push(fn) } }))
vi.mock('../src/main/backup', () => ({ runAutoBackup: async () => { h.order.push('backup'); if (h.backupGate) await h.backupGate }, copyBeforeClosingIfSet: async () => { h.order.push('copy outside') }, LOCK_COPY_MS: 5000, recordAutoBackupFailure: () => {}, describeBackupError: () => 'The backup couldn\'t be saved.' }))
vi.mock('../src/main/reminders', () => ({ snapshotForLock: () => null, setLockedSnapshot: () => {}, setReminderShowGate: () => {} }))
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
vi.mock('../src/main/ipc/ipc-utils', () => ({ logNonFatal: () => {} }))

import { trayTooltip, closeToTray, initTray, isTrayMode, setTrayMode, afterTrayLock } from '../src/main/tray'
import { loginItemOptions, startedHidden, HIDDEN_FLAG } from '../src/main/login-item'
import { signInGuard } from '../src/main/lockers'

const win = () => ({ hide: () => { h.order.push('hide') } }) as unknown as import('electron').BrowserWindow

beforeEach(() => { h.prefs = {}; h.order = []; h.loginCalls = []; h.tooltip = ''; h.openedAtLogin = false })

describe('the tray tooltip', () => {
  it('shows counts only, and just the name when unlocked', () => {
    const snap = { counts: { dueToday: 3, overdue: 1, appointments: 2 } }
    expect(trayTooltip(snap, true)).not.toMatch(/due/)
    expect(trayTooltip(snap, false)).toMatch(/locked\): 3 due today, 1 overdue$/)
    expect(trayTooltip(null, false)).toMatch(/\(locked\)$/)
    expect(trayTooltip({ counts: { dueToday: 0, overdue: 0, appointments: 4 } }, false)).toMatch(/\(locked\)$/)
  })

  it('drops counts taken on an earlier day, once it is past midnight', () => {
    const snap = { date: '2026-12-02', counts: { dueToday: 2, overdue: 0, appointments: 0 } }
    expect(trayTooltip(snap, false, '2026-12-02')).toMatch(/locked\): 2 due today$/)
    expect(trayTooltip(snap, false, '2026-12-03')).toMatch(/locked\): unlock to see what's due$/)
  })

  it('shows no counts while Reminders is switched off', () => {
    const snap = { date: '2026-12-02', counts: { dueToday: 3, overdue: 1, appointments: 0 }, notificationsOn: false }
    expect(trayTooltip(snap, false, '2026-12-02')).toMatch(/\(locked\)$/)
    expect(trayTooltip(snap, false, '2026-12-03')).toMatch(/\(locked\)$/)
  })
})

describe('closing the window in background mode', () => {
  it('hides, backs up, then locks', async () => {
    let unlocked = true
    initTray({ window: () => null, isUnlocked: () => unlocked, lock: async () => { h.order.push('lock'); unlocked = false } })
    await closeToTray(win())
    expect(h.order).toEqual(['hide', 'copy outside', 'backup', 'lock'])
  })

  it('a second launch while it is still locking waits until it has locked (security sweep L1)', async () => {
    let unlocked = true
    let finishBackup = () => {}
    initTray({ window: () => null, isUnlocked: () => unlocked, lock: async () => { h.order.push('lock'); unlocked = false } })
    h.backupGate = new Promise<void>(r => { finishBackup = r })
    void closeToTray(win())
    let shownWhileUnlocked: boolean | null = null
    const shown = afterTrayLock().then(() => { shownWhileUnlocked = unlocked })
    await new Promise(r => setTimeout(r, 10))
    expect(shownWhileUnlocked).toBeNull()
    finishBackup()
    await shown
    expect(shownWhileUnlocked).toBe(false)
    h.backupGate = null
  })

  it('waits for a lock that takes time (the window sends its edits, a copy, a restore under way)', async () => {
    let unlocked = true
    initTray({ window: () => null, isUnlocked: () => unlocked, lock: () => new Promise<void>(r => setTimeout(() => { h.order.push('lock'); unlocked = false; r() }, 20)) })
    void closeToTray(win())
    await new Promise(r => setTimeout(r, 0))
    let shownWhileUnlocked: boolean | null = null
    await afterTrayLock().then(() => { shownWhileUnlocked = unlocked })
    expect(shownWhileUnlocked).toBe(false)
    expect(h.order).toEqual(['hide', 'copy outside', 'backup', 'lock'])
  })

  it('cancels a sign-in before the key is ready and still locks on a later close', async () => {
    let unlocked = false
    initTray({ window: () => null, isUnlocked: () => unlocked, lock: async () => { h.order.push('lock'); unlocked = false } })
    const pending = signInGuard()
    await closeToTray(win())
    expect(h.order).toEqual(['hide'])
    expect(pending).toThrow(/locked/)

    // Reopen from the tray, sign in normally and close a second time.
    const next = signInGuard()
    expect(next).not.toThrow()
    unlocked = true
    await closeToTray(win())
    expect(unlocked).toBe(false)
    expect(h.order).toEqual(['hide', 'hide', 'copy outside', 'backup', 'lock'])
  })

  it('is off until turned on, and the choice is remembered', () => {
    expect(isTrayMode()).toBe(false)
    setTrayMode(true)
    expect(isTrayMode()).toBe(true)
    setTrayMode(false)
    expect(isTrayMode()).toBe(false)
  })
})

describe('open when I sign in', () => {
  const platform = process.platform
  const set = (p: string) => Object.defineProperty(process, 'platform', { value: p })
  beforeEach(() => { delete process.env.PORTABLE_EXECUTABLE_FILE })

  it('starts hidden only in background mode', () => {
    set('win32')
    expect(loginItemOptions(true, true)).toEqual({ openAtLogin: true, args: [HIDDEN_FLAG] })
    expect(loginItemOptions(true, false)).toEqual({ openAtLogin: true })
    expect(loginItemOptions(false, true)).toEqual({ openAtLogin: false })
    set(platform)
  })

  it('points a portable copy at the real exe', () => {
    set('win32'); process.env.PORTABLE_EXECUTABLE_FILE = 'D:\\Pulse\\Pulse.exe'
    expect(loginItemOptions(true, false).path).toBe('D:\\Pulse\\Pulse.exe')
    set(platform)
  })

  it('only counts as a hidden start when both choices are on and the flag is there', () => {
    expect(startedHidden([HIDDEN_FLAG])).toBe(false)
    h.prefs.trayMode = true; h.prefs.openAtLogin = true
    expect(startedHidden([HIDDEN_FLAG])).toBe(true)
    expect(startedHidden([])).toBe(false)
    h.prefs.openAtLogin = false
    expect(startedHidden([HIDDEN_FLAG])).toBe(false)
  })

  it('on a Mac, a start by the sign-in item counts as hidden (macOS 13+ has no hidden login items)', () => {
    set('darwin')
    h.prefs.trayMode = true; h.prefs.openAtLogin = true
    expect(startedHidden([])).toBe(false)
    h.openedAtLogin = true
    expect(startedHidden([])).toBe(true)
    h.prefs.trayMode = false
    expect(startedHidden([])).toBe(false)
    set(platform)
  })
})
