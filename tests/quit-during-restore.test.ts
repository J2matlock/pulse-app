/**
 * quit-during-restore.test.ts — quitting waits for a restore under way, like a lock does.
 *
 * Cut short between putting another Pulse's backup in place and writing its
 * sign-in, the old password was accepted at the next start and nothing opened.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const handlers = new Map<string, (...a: unknown[]) => unknown>()
const calls = { exit: vi.fn(), closeDatabase: vi.fn() }
let finishRestore: () => void = () => {}

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    commandLine: { appendSwitch: () => {}, hasSwitch: () => true },
    setName: () => {}, setPath: () => {}, getPath: () => '/tmp', getName: () => 'Pulse', getVersion: () => '0.0.0-test',
    requestSingleInstanceLock: () => true,
    quit: () => {},
    exit: (...a: unknown[]) => calls.exit(...a),
    on: (name: string, fn: (...a: unknown[]) => unknown) => { handlers.set(name, fn) },
    whenReady: () => new Promise(() => {}),
  },
  BrowserWindow: class { static getAllWindows() { return [] } static getFocusedWindow() { return null } },
  dialog: { showErrorBox: () => {} },
  shell: {}, session: {}, net: {}, clipboard: { clear: () => {} }, powerMonitor: { on: () => {} }, Menu: {}, screen: {},
  protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
}))
vi.mock('../src/main/database', () => ({
  initDatabase: async () => {}, closeDatabase: () => calls.closeDatabase(), getDb: () => null,
}))
vi.mock('../src/main/ipc-handlers', () => ({ registerIpcHandlers: () => {} }))
vi.mock('../src/main/backup', () => ({
  runAutoBackup: async () => {}, checkAndRunScheduled: async () => {}, recordAutoBackupFailure: () => {},
  runAutoBackupOnLock: async () => {}, describeBackupError: () => '',
  stopScheduledBackup: () => {}, startScheduledBackup: () => {}, cleanCrashLeftovers: () => {},
  copyBeforeClosingIfSet: async () => {}, LOCK_COPY_MS: 0, QUIT_COPY_MS: 0,
  restoreDone: () => new Promise<void>(r => { finishRestore = r }),
}))
vi.mock('../src/main/reminders', () => ({ startReminders: () => {}, stopReminders: () => {} }))
vi.mock('../src/main/tray', () => ({ initTray: () => {}, isTrayMode: () => false, closeToTray: async () => {}, refreshTray: () => {} }))
vi.mock('../src/main/prefs', () => ({ prefs: () => ({ get: () => undefined, set: () => {} }) }))
vi.mock('../src/main/login-item', () => ({ applyLoginItem: () => {}, startedHidden: () => false }))
vi.mock('../src/main/attachment-files', () => ({ wipeOpenedFiles: () => {} }))
vi.mock('../src/main/file-association', () => ({ extractPulseFileFromArgv: () => null, handleFileOpen: () => {} }))
// Locked once the restore is over, so the quit has nothing more to back up
vi.mock('../src/main/auth', () => ({ getDbKey: () => null, lockApp: () => {}, isUnlocked: () => false }))
vi.mock('../src/main/import', () => ({ clearImportCache: () => {} }))
vi.mock('../src/main/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {} }, formatForwardedLogData: (d: unknown) => d,
}))
vi.mock('../src/main/ipc/ipc-utils', () => ({ secureWrap: () => {}, logNonFatal: () => {} }))

describe('quitting while a restore runs', () => {
  beforeEach(() => { vi.spyOn(process, 'on').mockImplementation(() => process) })

  it('waits for the restore before it closes the database and exits', async () => {
    vi.resetModules()
    await import('../src/main/index')
    const beforeQuit = handlers.get('before-quit')
    expect(beforeQuit).toBeTypeOf('function')
    const preventDefault = vi.fn()
    void beforeQuit!({ preventDefault })
    void beforeQuit!({ preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(2)
    for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0))
    expect(calls.closeDatabase).not.toHaveBeenCalled()
    expect(calls.exit).not.toHaveBeenCalled()
    finishRestore()
    for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0))
    expect(calls.closeDatabase).toHaveBeenCalled()
    expect(calls.exit).toHaveBeenCalledTimes(1)
    expect(calls.exit).toHaveBeenCalledWith(0)
  })
})
