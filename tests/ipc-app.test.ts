/**
 * IPC App Handler Tests — APP_*, CLIPBOARD_WRITE channels
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'
import { IPC } from '../src/shared/ipc-channels'
import { TERMS_URL, PRIVACY_URL } from '../src/shared/constants'
import type { LockedSnapshot } from '../src/main/reminders'
import * as fs from 'fs'
import Store from 'electron-store'

// ── Handler capture ──────────────────────────────────────────────────────────
const handlers = new Map<string, (...args: unknown[]) => unknown>()

let mockClipboardText = ''
const mockDialogOpen = vi.fn(async () => ({ canceled: true, filePaths: [] }))
const mockDialogSave = vi.fn(async () => ({ canceled: true, filePath: undefined }))
const mockShellOpenExternal = vi.fn(async () => {})
const mockShellOpenPath = vi.fn(async (_p: string) => '')
const mockShowItemInFolder = vi.fn((_p: string) => {})
const mockReloadIgnoringCache = vi.fn()
const mockAppRelaunch = vi.fn()
const mockAppExit = vi.fn()
const mockGetVersion = vi.fn(() => '1.2.3')
const mockReady = vi.fn(() => false)
const mockVault = vi.fn(() => false)
const mockBackend = vi.fn(() => 'gnome_libsecret')
const mockClearStorage = vi.fn(async (_o: unknown) => {})
const mockClearCache = vi.fn(async () => {})
const mockClearCodeCaches = vi.fn(async (_o: unknown) => {})

/** Runs `fn` as if on another operating system and processor, then puts both back */
async function onPlatform<T>(platform: NodeJS.Platform, arch: string, fn: () => Promise<T>): Promise<T> {
  const was = { platform: process.platform, arch: process.arch }
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  Object.defineProperty(process, 'arch', { value: arch, configurable: true })
  try {
    return await fn()
  } finally {
    Object.defineProperty(process, 'platform', { value: was.platform, configurable: true })
    Object.defineProperty(process, 'arch', { value: was.arch, configurable: true })
  }
}

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    isReady: mockReady,
    getPath: () => '/tmp/pulse-test-app',
    getName: () => 'Pulse Test',
    getVersion: () => mockGetVersion(),
    getAppPath: () => process.cwd(),
    commandLine: { appendSwitch: () => {} },
    requestSingleInstanceLock: () => true,
    quit: () => {},
    exit: mockAppExit,
    on: () => {},
    whenReady: () => Promise.resolve(),
    relaunch: mockAppRelaunch,
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    },
    on: () => {},
  },
  BrowserWindow: class {
    static getAllWindows() {
      return [{
        isDestroyed: () => false,
        webContents: { reloadIgnoringCache: mockReloadIgnoringCache, send: () => {} },
      }]
    }
  },
  dialog: {
    showOpenDialog: mockDialogOpen,
    showSaveDialog: mockDialogSave,
  },
  shell: {
    openPath: mockShellOpenPath,
    showItemInFolder: mockShowItemInFolder,
    openExternal: mockShellOpenExternal,
  },
  clipboard: {
    writeText: (t: string) => { mockClipboardText = t },
  },
  protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
  net: { fetch: async () => new Response() },
  session: { defaultSession: { webRequest: { onHeadersReceived: () => {} }, clearStorageData: (o: unknown) => mockClearStorage(o), clearCache: () => mockClearCache(), clearCodeCaches: (o: unknown) => mockClearCodeCaches(o) } },
  safeStorage: { isEncryptionAvailable: mockVault, getSelectedStorageBackend: mockBackend },
}))

vi.mock('electron-store', () => {
  const map = new Map<string, unknown>()
  return {
    default: class {
      get(k: string, d?: unknown) { return map.has(k) ? map.get(k) : d }
      set(k: string | Record<string, unknown>, v?: unknown) { if (typeof k === 'object') { for (const [key, val] of Object.entries(k)) map.set(key, val) } else { map.set(k, v) } }
      has(k: string) { return map.has(k) }
      delete(k: string) { map.delete(k) }
      clear() { map.clear() }
    },
  }
})

let testDb: TestDb

vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return {
    ...actual,
    getDb: () => testDb.db,
    openDatabase: () => {},
    closeDatabase: () => { lifecycle.calls.push('closeDatabase') },
    resolveDatabasePath: () => lifecycle.dbPath,
    checkCloudSyncPath: () => null,
    getPortableDataDir: () => '/tmp/pulse-test-app',
    cachedStmt: (_key: string, sql: string) => testDb.db.prepare(sql),
  }
})

vi.mock('../src/main/auth', () => ({
  isPasswordSetup: () => true,
  setupPassword: async () => 'key',
  isUnlocked: () => true,
  reauthenticate: async (pw: string) => {
    if (pw === 'wrong') throw new Error('Incorrect password')
    if (pw === 'locked-out') throw new Error('Too many failed attempts. Try again in 30 seconds.')
    return 'key'
  },
  verifyAndUnlockRecovery: async () => 'key',
  changePassword: async () => {},
  resetPasswordAfterRecovery: async () => {},
  generateRecoveryKey: async () => 'ABCD-EFGH',
  revokeRecoveryKey: () => {},
  lockApp: () => { lifecycle.calls.push('lockApp') },
  getPasswordHint: () => 'hint',
  hasRecoveryKey: () => false,
  setStoredDbPath: () => {},
  normalizePassword: (pw: string) => pw,
}))

vi.mock('../src/main/index', () => ({
  startScheduledBackup: () => {},
  stopScheduledBackup: () => { lifecycle.calls.push('stopScheduledBackup') },
}))

const lifecycle = vi.hoisted(() => ({ calls: [] as string[], dbPath: '/tmp/test.db', secureAtRevoke: null as boolean | null }))

// A backup being written is stopped and waited for before anything is erased
vi.mock('../src/main/backup', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/main/backup')>(),
  stopBackupsForErase: async () => { lifecycle.calls.push('stopBackups') },
}))
// Whether the sign-in was already cleared when the Google revoke (up to 5 s) starts
vi.mock('../src/main/cloud-backup', async (importOriginal) => {
  const { default: Store } = await import('electron-store')
  return {
    ...await importOriginal<typeof import('../src/main/cloud-backup')>(),
    forgetCloudBackupForErase: async () => { lifecycle.secureAtRevoke = new Store().has('password_hash') },
  }
})

const fakeEvent = { senderFrame: { parent: null, url: 'app://bundle/index.html' } }

async function invoke(channel: string, ...args: unknown[]): Promise<any> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`No handler for: ${channel}`)
  return await handler(fakeEvent, ...args)
}

beforeAll(async () => {
  testDb = createTestDb()
  const { registerAppHandlers } = await import('../src/main/ipc/ipc-app')
  registerAppHandlers()
})

beforeEach(() => {
  testDb = createTestDb()
  mockClipboardText = ''
  mockDialogOpen.mockClear()
  mockDialogSave.mockClear()
  mockShellOpenExternal.mockClear()
  mockReloadIgnoringCache.mockClear()
})
afterEach(() => { cleanupTestDb(testDb) })

// ── Tests ────────────────────────────────────────────────────────────────────

describe('CLIPBOARD_WRITE', () => {
  it('writes text to clipboard', async () => {
    const r = await invoke(IPC.CLIPBOARD_WRITE, 'hello') as any
    expect(r.ok).toBe(true)
    expect(mockClipboardText).toBe('hello')
  })

  it('rejects non-string input', async () => {
    const r = await invoke(IPC.CLIPBOARD_WRITE, 123) as any
    expect(r.ok).toBe(false)
  })

  it('rejects text over 1MB', async () => {
    const r = await invoke(IPC.CLIPBOARD_WRITE, 'x'.repeat(1_000_001)) as any
    expect(r.ok).toBe(false)
    expect(r.error).toBe("That's too much text to copy at once.")
  })
})

describe('APP_GET_INFO', () => {
  beforeEach(() => {
    mockReady.mockReturnValue(true)
    mockVault.mockReset()
    mockBackend.mockReset()
  })
  afterEach(() => { mockReady.mockReset() })

  it('returns app info object', async () => {
    const r = await invoke(IPC.APP_GET_INFO) as any
    expect(r.ok).toBe(true)
    expect(r.data.version).toBe('1.2.3')
    expect(r.data.platform).toBe(process.platform)
    expect(typeof r.data.dbExists).toBe('boolean')
    expect(r.data).not.toHaveProperty('dbPath')
    expect(r.data).not.toHaveProperty('passwordVaultAvailable')
    expect(mockVault).not.toHaveBeenCalled()
    expect(mockBackend).not.toHaveBeenCalled()
  })

  const status = () => invoke(IPC.APP_GET_INFO, 'password-vault')

  it('does not query the vault before Electron is ready', async () => {
    mockReady.mockReturnValueOnce(false)
    expect(await status()).toMatchObject({ ok: true, data: { passwordVaultAvailable: null } })
    expect(mockVault).not.toHaveBeenCalled()
    expect(mockBackend).not.toHaveBeenCalled()
  })

  it('does not count the Linux basic_text fallback as extra protection', async () => {
    mockVault.mockReturnValue(true)
    mockBackend.mockReturnValue('basic_text')
    const r = await onPlatform('linux', 'x64', status)
    expect(r.data.passwordVaultAvailable).toBe(false)
  })

  it('rechecks a Linux keyring that became available since the last visit', async () => {
    mockVault.mockReturnValueOnce(false).mockReturnValueOnce(true)
    await onPlatform('linux', 'x64', async () => {
      expect((await status()).data.passwordVaultAvailable).toBe(false)
      expect((await status()).data.passwordVaultAvailable).toBe(true)
    })
  })

  it.each(['win32', 'darwin'] as const)('skips Linux backend detection on %s', async platform => {
    mockVault.mockReturnValue(true)
    expect((await onPlatform(platform, 'x64', status)).data.passwordVaultAvailable).toBe(true)
    expect(mockBackend).not.toHaveBeenCalled()
  })

  it('keeps app info usable when vault detection fails or the backend is unknown', async () => {
    mockBackend.mockReturnValueOnce('unknown')
    mockVault.mockImplementation(() => { throw new Error('unavailable') })
    for (const platform of ['linux', 'darwin'] as const) {
      expect(await onPlatform(platform, 'x64', status)).toMatchObject({
        ok: true, data: { platform, passwordVaultAvailable: null },
      })
    }
  })
})

describe('APP_OPEN_EXTERNAL', () => {
  it('opens Pulse\'s own https pages: source, releases, terms and privacy (F-035)', async () => {
    for (const url of ['https://github.com/J2matlock/pulse-app', 'https://github.com/J2matlock/pulse-releases/releases/latest', TERMS_URL, PRIVACY_URL]) {
      mockShellOpenExternal.mockClear()
      const r = await invoke(IPC.APP_OPEN_EXTERNAL, url) as any
      expect(r.ok).toBe(true)
      expect(mockShellOpenExternal).toHaveBeenCalledWith(url)
    }
  })

  it('refuses any other site, plain http, and lookalikes, so a compromised window can\'t send data out (F-035)', async () => {
    mockShellOpenExternal.mockClear()
    for (const url of ['https://evil.example/', 'https://example.com', 'http://github.com/J2matlock/pulse-app', 'https://github.com/someone-else/x',
      'https://github.com@evil.example/J2matlock/', 'https://www.baringasoft.com.evil.example/terms.html', 'https://github.com.evil.example/J2matlock/', 'https://github.com:8443/J2matlock/x', `https://evil.example/?d=${'x'.repeat(100)}`]) {
      const r = await invoke(IPC.APP_OPEN_EXTERNAL, url) as any
      expect(r.ok).toBe(false)
    }
    expect(mockShellOpenExternal).not.toHaveBeenCalled()
  })

  it('returns a helpful message if the OS fails to open the browser', async () => {
    mockShellOpenExternal.mockRejectedValueOnce(new Error('no browser'))
    const r = await invoke(IPC.APP_OPEN_EXTERNAL, 'https://github.com/J2matlock/pulse-app') as any
    expect(r.ok).toBe(false)
    expect(r.error).toBe("Pulse couldn't open your browser. Copy the address into it instead.")
  })

  it('rejects file:// URLs', async () => {
    const r = await invoke(IPC.APP_OPEN_EXTERNAL, 'file:///etc/passwd') as any
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/http/)
  })

  it('rejects javascript: URLs', async () => {
    const r = await invoke(IPC.APP_OPEN_EXTERNAL, 'javascript:alert(1)') as any
    expect(r.ok).toBe(false)
  })

  it('rejects invalid URLs', async () => {
    const r = await invoke(IPC.APP_OPEN_EXTERNAL, 'not a url') as any
    expect(r.ok).toBe(false)
  })

  it('rejects ftp:// URLs', async () => {
    const r = await invoke(IPC.APP_OPEN_EXTERNAL, 'ftp://files.example.com') as any
    expect(r.ok).toBe(false)
  })
})

describe('APP_OPEN_LICENSE', () => {
  beforeEach(() => { mockShellOpenPath.mockReset(); mockShellOpenPath.mockResolvedValue('') })

  it('opens the bundled license text and the third-party notices', async () => {
    expect((await invoke(IPC.APP_OPEN_LICENSE, 'license')).ok).toBe(true)
    expect(mockShellOpenPath).toHaveBeenLastCalledWith(expect.stringMatching(/LICENSE$/))
    expect((await invoke(IPC.APP_OPEN_LICENSE, 'third-party')).ok).toBe(true)
    expect(mockShellOpenPath).toHaveBeenLastCalledWith(expect.stringMatching(/THIRD_PARTY_LICENSES\.txt$/))
  })

  it('rejects anything but the two known documents', async () => {
    const r = await invoke(IPC.APP_OPEN_LICENSE, '../package.json')
    expect(r.ok).toBe(false)
    expect(mockShellOpenPath).not.toHaveBeenCalled()
  })

  it('explains when the computer cannot open the file', async () => {
    mockShellOpenPath.mockResolvedValue('No application found')
    const r = await invoke(IPC.APP_OPEN_LICENSE, 'license')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/couldn't open the license file/)
  })
})

describe('APP_SHOW_IN_FOLDER ("Backup saved to … · Show")', () => {
  const dir = '/tmp/pulse-test-app/show-in-folder'
  const saved = `${dir}/pulse-backup-2026-10-15.pulse-backup`
  beforeEach(async () => {
    mockShowItemInFolder.mockClear()
    const { mkdirSync, writeFileSync } = await import('fs')
    mkdirSync(dir, { recursive: true })
    writeFileSync(saved, 'x')
    const { clearSavedFiles } = await import('../src/main/saved-files')
    clearSavedFiles()
  })

  it('shows a file Pulse saved this session', async () => {
    const { rememberSavedFile } = await import('../src/main/saved-files')
    rememberSavedFile(saved)
    expect(await invoke(IPC.APP_SHOW_IN_FOLDER, saved)).toEqual({ ok: true, data: true })
    expect(mockShowItemInFolder).toHaveBeenCalledWith(saved)
  })

  it('refuses any path Pulse did not save itself, even an existing one', async () => {
    for (const p of [saved, '/etc/passwd', '', 42, null, `${dir}/../show-in-folder/other.pulse-backup`]) {
      const r = await invoke(IPC.APP_SHOW_IN_FOLDER, p)
      expect(r).toEqual({ ok: false, error: 'Pulse can only show files it saved itself.' })
    }
    expect(mockShowItemInFolder).not.toHaveBeenCalled()
  })

  it('says so when the saved file has since been moved', async () => {
    const { rememberSavedFile } = await import('../src/main/saved-files')
    const { rmSync } = await import('fs')
    rememberSavedFile(saved)
    rmSync(saved)
    const r = await invoke(IPC.APP_SHOW_IN_FOLDER, saved)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/isn't there any more/)
    expect(mockShowItemInFolder).not.toHaveBeenCalled()
  })
})

describe('APP_SHOW_FILE_DIALOG', () => {
  it('calls showOpenDialog with sanitized options', async () => {
    mockDialogOpen.mockResolvedValueOnce({ canceled: false, filePaths: ['/tmp/file.csv'] })
    const r = await invoke(IPC.APP_SHOW_FILE_DIALOG, {
      title: 'Choose File',
      properties: ['openFile'],
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    }) as any
    expect(r.ok).toBe(true)
    expect(mockDialogOpen).toHaveBeenCalled()
  })

  it('null options open a plain dialog instead of failing (Q-056)', async () => {
    mockDialogOpen.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    expect((await invoke(IPC.APP_SHOW_FILE_DIALOG, null) as any).ok).toBe(true)
    expect((mockDialogOpen.mock.calls.at(-1)![0] as any).properties).toEqual([])
    expect((await invoke(IPC.APP_SHOW_SAVE_DIALOG, null) as any).ok).toBe(true)
  })

  it('strips unsafe dialog properties', async () => {
    mockDialogOpen.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    await invoke(IPC.APP_SHOW_FILE_DIALOG, {
      properties: ['openFile', 'showHiddenFiles' as any, 'openDirectory'],
    })
    const calledWith = mockDialogOpen.mock.calls[0][0] as any
    expect(calledWith.properties).toEqual(['openFile', 'openDirectory'])
  })

  it('truncates long title', async () => {
    mockDialogOpen.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    await invoke(IPC.APP_SHOW_FILE_DIALOG, { title: 'x'.repeat(300), properties: [] })
    const calledWith = mockDialogOpen.mock.calls[0][0] as any
    expect(calledWith.title.length).toBe(200)
  })

  it('limits filter count to 10', async () => {
    mockDialogOpen.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    const filters = Array.from({ length: 15 }, (_, i) => ({ name: `F${i}`, extensions: ['txt'] }))
    await invoke(IPC.APP_SHOW_FILE_DIALOG, { properties: [], filters })
    const calledWith = mockDialogOpen.mock.calls[0][0] as any
    expect(calledWith.filters.length).toBe(10)
  })
})

describe('APP_SHOW_SAVE_DIALOG', () => {
  it('calls showSaveDialog', async () => {
    mockDialogSave.mockResolvedValueOnce({ canceled: false, filePath: '/tmp/out.csv' })
    const r = await invoke(IPC.APP_SHOW_SAVE_DIALOG, {
      title: 'Save As',
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    }) as any
    expect(r.ok).toBe(true)
    expect(mockDialogSave).toHaveBeenCalled()
  })

  it('truncates long title', async () => {
    mockDialogSave.mockResolvedValueOnce({ canceled: true, filePath: undefined })
    await invoke(IPC.APP_SHOW_SAVE_DIALOG, { title: 'y'.repeat(300) })
    const calledWith = mockDialogSave.mock.calls[0][0] as any
    expect(calledWith.title.length).toBe(200)
  })
})

describe('renderer suggestions for native dialogs', () => {
  it.each([
    ['\\\\archive\\share\\Élodie.pulse', 'Élodie.pulse'],
    ['C:\\temp\\data.csv', 'data.csv'],
    ['../../photos/CON.pdf', '_CON.pdf'],
    ['/tmp/a:\u202e\0b.csv', 'ab.csv'],
    ['..', undefined],
    ['文'.repeat(100) + '.pulse-backup', '文'.repeat(80) + '.pulse-backup'],
  ])('uses only a safe file name from %s', async (defaultPath, expected) => {
    await invoke(IPC.APP_SHOW_FILE_DIALOG, { defaultPath })
    await invoke(IPC.APP_SHOW_SAVE_DIALOG, { defaultPath })
    for (const dialog of [mockDialogOpen, mockDialogSave]) {
      expect(dialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: expected }))
    }
  })
})

describe('dialog choices vouch for paths (AUDIT-001)', () => {
  it('ignores open and save choices returned after a lock, including permission to use the folders', async () => {
    const { clearUserChosenPaths, assertSafePath } = await import('../src/main/ipc/ipc-utils')
    const path = '/srv/closed-session/file.csv'
    mockDialogOpen.mockImplementationOnce(async () => {
      clearUserChosenPaths()
      return { canceled: false, filePaths: [path] }
    })
    expect(await invoke(IPC.APP_SHOW_FILE_DIALOG, {})).toEqual({ ok: true, data: { canceled: true, filePaths: [] } })
    expect(() => assertSafePath(path)).toThrow()
    mockDialogSave.mockImplementationOnce(async () => {
      clearUserChosenPaths()
      return { canceled: false, filePath: path }
    })
    expect(await invoke(IPC.APP_SHOW_SAVE_DIALOG, {})).toEqual({ ok: true, data: { canceled: true, filePath: '' } })
    expect(() => assertSafePath(path)).toThrow()
  })

  it('a file picked in the open dialog passes the path check later, wherever it is', async () => {
    const { assertSafePath } = await import('../src/main/ipc/ipc-utils')
    expect(() => assertSafePath('/srv/test-share/pick.pulse-backup')).toThrow()
    mockDialogOpen.mockResolvedValueOnce({ canceled: false, filePaths: ['/srv/test-share/pick.pulse-backup'] } as never)
    await invoke(IPC.APP_SHOW_FILE_DIALOG, { properties: ['openFile'] })
    expect(() => assertSafePath('/srv/test-share/pick.pulse-backup')).not.toThrow()
  })

  it('a save choice vouches for its folder, so an added extension still passes', async () => {
    const { assertSafePath } = await import('../src/main/ipc/ipc-utils')
    mockDialogSave.mockResolvedValueOnce({ canceled: false, filePath: '/srv/test-save/backup' } as never)
    await invoke(IPC.APP_SHOW_SAVE_DIALOG, { title: 'Save' })
    expect(() => assertSafePath('/srv/test-save/backup.pulse-backup')).not.toThrow()
  })

  it('a cancelled dialog vouches for nothing', async () => {
    const { assertSafePath } = await import('../src/main/ipc/ipc-utils')
    mockDialogOpen.mockResolvedValueOnce({ canceled: true, filePaths: ['/srv/test-cancel/x.csv'] } as never)
    await invoke(IPC.APP_SHOW_FILE_DIALOG, { properties: ['openFile'] })
    expect(() => assertSafePath('/srv/test-cancel/x.csv')).toThrow()
  })
})

describe('APP_FACTORY_RESET', () => {
  it('rejects missing password', async () => {
    const r = await invoke(IPC.APP_FACTORY_RESET, '') as any
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/[Pp]assword/)
  })

  it('rejects non-string password', async () => {
    const r = await invoke(IPC.APP_FACTORY_RESET, 123) as any
    expect(r.ok).toBe(false)
  })

  it('rejects passwords longer than the sign-in limit before starting an erase', async () => {
    lifecycle.calls.length = 0
    const result = await invoke(IPC.APP_FACTORY_RESET, 'x'.repeat(1025))
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/1,024/)
    expect(lifecycle.calls).toEqual([])
  })

  it('rejects wrong password and says nothing was erased (AUDIT-064)', async () => {
    const r = await invoke(IPC.APP_FACTORY_RESET, 'wrong') as any
    expect(r.ok).toBe(false)
    expect(r.error).toBe("That password didn't work. Nothing was erased.")
  })

  it('passes a lockout message through, still saying nothing was erased (AUDIT-064)', async () => {
    const r = await invoke(IPC.APP_FACTORY_RESET, 'locked-out') as any
    expect(r.ok).toBe(false)
    expect(r.error).toBe('Too many failed attempts. Try again in 30 seconds. Nothing was erased.')
  })

  it('succeeds with correct password', async () => {
    const r = await invoke(IPC.APP_FACTORY_RESET, 'correct-password') as any
    expect(r.ok).toBe(true)
  })

  it('removes the rollback journal and reports one that could not be deleted', async () => {
    const dir = fs.mkdtempSync('/tmp/pulse-erase-journal-')
    const original = lifecycle.dbPath
    lifecycle.dbPath = `${dir}/pulse.db`
    const journal = lifecycle.dbPath + '-journal'
    try {
      fs.writeFileSync(journal, 'test')
      expect(await invoke(IPC.APP_FACTORY_RESET, 'correct-password')).toEqual({ ok: true, data: { leftBehind: [] } })
      expect(fs.existsSync(journal)).toBe(false)
      fs.mkdirSync(journal)
      expect(await invoke(IPC.APP_FACTORY_RESET, 'correct-password')).toEqual({ ok: true, data: { leftBehind: [journal] } })
    } finally {
      lifecycle.dbPath = original
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('removes every local copy that could reopen the data, and nothing else', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as typeof import('fs')
    const dir = '/tmp/pulse-test-app'
    fs.mkdirSync(`${dir}/backups`, { recursive: true })
    const leftovers = ['pulse-secure.backup.json', 'pulse-secure.backup.json.tmp', 'pulse-secure.snapshot-345.json', 'pulse-secure.corrupt-123.json', 'pulse-orphaned-20260930-120000.db', 'pulse-moved-for-restore-20260930-120000.db']
    for (const f of leftovers) fs.writeFileSync(`${dir}/${f}`, 'x')
    fs.writeFileSync(`${dir}/backups/pulse-auto-20260930-120000.db`, 'x')
    fs.writeFileSync(`${dir}/unrelated.txt`, 'keep me')
    // Documents Pulse 1.x kept as plain copies (security sweep M2)
    fs.mkdirSync(`${dir}/pulse-files/documents/12_Intake`, { recursive: true })
    fs.writeFileSync(`${dir}/pulse-files/documents/12_Intake/scan.pdf`, 'not encrypted')
    // Opened copies: in the system's temp folder, and in the data folder where earlier builds put them
    const { openedFilesDir, dataFolderOpenedFilesDir } = await import('../src/main/attachment-files')
    for (const d of [openedFilesDir(), dataFolderOpenedFilesDir()]) {
      fs.mkdirSync(d, { recursive: true })
      fs.writeFileSync(`${d}/0123456789abcdef01234567.pdf`, 'not encrypted')
    }

    const r = await invoke(IPC.APP_FACTORY_RESET, 'correct-password') as any
    expect(r.ok).toBe(true)
    expect(r.data.leftBehind).toEqual([])
    expect(fs.existsSync(openedFilesDir())).toBe(false)
    expect(fs.existsSync(dataFolderOpenedFilesDir())).toBe(false)
    for (const f of leftovers) expect(fs.existsSync(`${dir}/${f}`)).toBe(false)
    expect(fs.existsSync(`${dir}/backups`)).toBe(false)
    expect(fs.existsSync(`${dir}/pulse-files`)).toBe(false)
    expect(fs.existsSync(`${dir}/unrelated.txt`)).toBe(true)
    fs.rmSync(`${dir}/unrelated.txt`)
  })

  it('stops backups being written, then clears the sign-in before the Google revoke starts', async () => {
    new Store().set('password_hash', 'x')
    lifecycle.calls.length = 0
    lifecycle.secureAtRevoke = null
    const r = await invoke(IPC.APP_FACTORY_RESET, 'correct-password') as any
    expect(r).toEqual({ ok: true, data: { leftBehind: [] } })
    expect(lifecycle.calls.indexOf('stopBackups')).toBeGreaterThanOrEqual(0)
    expect(lifecycle.calls.indexOf('stopBackups')).toBeLessThan(lifecycle.calls.indexOf('lockApp'))
    expect(lifecycle.secureAtRevoke).toBe(false)
  })

  it('when another program holds the data file: locks the window, erases nothing else, and says so', async () => {
    const dir = fs.mkdtempSync('/tmp/pulse-erase-busy-')
    // A folder where the file should be: deleting it fails like a file another program holds
    lifecycle.dbPath = `${dir}/pulse.db`
    fs.mkdirSync(`${lifecycle.dbPath}/held`, { recursive: true })
    new Store().set('password_hash', 'x')
    const send = vi.fn()
    try {
      const r = await handlers.get(IPC.APP_FACTORY_RESET)!({ ...fakeEvent, sender: { send } }, 'correct-password') as any
      expect(r.ok).toBe(false)
      expect(r.error).toMatch(/so nothing was erased. Pulse has locked/)
      expect(r.error).not.toMatch(/nothing was changed/)
      expect(send).toHaveBeenCalledWith(IPC.AUTH_FORCE_LOCK)
      // The sign-in is still there, so signing in opens everything as before
      expect(new Store().has('password_hash')).toBe(true)
    } finally {
      lifecycle.dbPath = '/tmp/test.db'
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('in background mode, leaves nothing from the erased data for the tray and its reminders', async () => {
    const { setTrayMode, isTrayMode } = await import('../src/main/tray')
    const { setLockedSnapshot, lockedSnapshot } = await import('../src/main/reminders')
    const { rememberSavedFile, wasSavedByPulse } = await import('../src/main/saved-files')
    setTrayMode(true)
    // Counts and an appointment time captured at an earlier lock
    setLockedSnapshot({ date: '2026-11-30', counts: { dueToday: 3, overdue: 1, appointments: 1 } } as unknown as LockedSnapshot)
    rememberSavedFile('/tmp/pulse-test-app/Jane Doe.pdf')
    mockClearStorage.mockClear()

    const r = await invoke(IPC.APP_FACTORY_RESET, 'correct-password') as any
    expect(r.ok).toBe(true)
    expect(isTrayMode()).toBe(false)
    expect(lockedSnapshot()).toBeNull()
    expect(wasSavedByPulse('/tmp/pulse-test-app/Jane Doe.pdf')).toBe(false)
    expect(mockClearStorage).toHaveBeenCalledWith({ storages: ['localstorage'] })
    // and the browser engine's caches beside it
    expect(mockClearCache).toHaveBeenCalled()
    expect(mockClearCodeCaches).toHaveBeenCalled()
    // Background mode is left before the database closes, so its close hook keeps nothing
    expect(lifecycle.calls.indexOf('stopScheduledBackup')).toBeLessThan(lifecycle.calls.lastIndexOf('closeDatabase'))
  })
})

describe('APP_INTEGRITY_CHECK', () => {
  it('returns true for healthy DB', async () => {
    const r = await invoke(IPC.APP_INTEGRITY_CHECK) as any
    expect(r.ok).toBe(true)
    expect(r.data).toBe(true)
  })
})

describe('APP_CHECK_FOR_UPDATES', () => {
  it('stays offline in an end-to-end run, so no update banner appears there (polish V1)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const vitest = process.env.VITEST
    const nodeEnv = process.env.NODE_ENV
    delete process.env.VITEST
    process.env.NODE_ENV = 'test'
    try {
      const r = await invoke(IPC.APP_CHECK_FOR_UPDATES) as any
      expect(r).toEqual({ ok: true, data: { available: false } })
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      process.env.VITEST = vitest
      process.env.NODE_ENV = nodeEnv
      fetchSpy.mockRestore()
    }
  })
})

describe('APP_CHECK_FOR_UPDATES honours the setting in main (AUDIT-188) and stays quiet offline (AUDIT-099)', () => {
  const latest = () => new Response(JSON.stringify({ version: '9.9.9' }), { status: 200 })

  it('an automatic check does nothing when the setting is off; the button still checks', async () => {
    testDb.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('auto_update_check', 'false')").run()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => latest())
    try {
      expect(await invoke(IPC.APP_CHECK_FOR_UPDATES)).toEqual({ ok: true, data: { available: false } })
      expect(fetchSpy).not.toHaveBeenCalled()
      const manual = await invoke(IPC.APP_CHECK_FOR_UPDATES, { manual: true }) as any
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(manual.data).toMatchObject({ available: true, version: '9.9.9' })
    } finally { fetchSpy.mockRestore() }
  })

  it('an automatic check runs when the setting is on or unset', async () => {
    testDb.db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('onboarding_complete', '1')").run()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => latest())
    try {
      expect((await invoke(IPC.APP_CHECK_FOR_UPDATES) as any).data.available).toBe(true)
      testDb.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('auto_update_check', 'true')").run()
      expect((await invoke(IPC.APP_CHECK_FOR_UPDATES) as any).data.available).toBe(true)
      expect(fetchSpy).toHaveBeenCalledTimes(2)
    } finally { fetchSpy.mockRestore() }
  })

  it('an automatic check waits until first-run setup is finished; the button still checks (AUDIT-087)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => latest())
    try {
      // A new workspace: no lists and no finished-setup flag yet
      expect(await invoke(IPC.APP_CHECK_FOR_UPDATES)).toEqual({ ok: true, data: { available: false, setupPending: true } })
      // Setup under way (it has made a list but not finished)
      testDb.db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('onboarding_complete', '0')").run()
      testDb.db.prepare("INSERT INTO grids (name, created_at, updated_at) VALUES ('Test list', datetime('now'), datetime('now'))").run()
      expect(await invoke(IPC.APP_CHECK_FOR_UPDATES)).toEqual({ ok: true, data: { available: false, setupPending: true } })
      expect(fetchSpy).not.toHaveBeenCalled()
      expect((await invoke(IPC.APP_CHECK_FOR_UPDATES, { manual: true }) as any).data.available).toBe(true)
      // Setup finished
      testDb.db.prepare("UPDATE app_meta SET value = '1' WHERE key = 'onboarding_complete'").run()
      expect((await invoke(IPC.APP_CHECK_FOR_UPDATES) as any).data.available).toBe(true)
      expect(fetchSpy).toHaveBeenCalledTimes(2)
    } finally { fetchSpy.mockRestore() }
  })

  it('an install from before the setup flag counts as set up when it has a list', async () => {
    testDb.db.prepare("DELETE FROM app_meta WHERE key = 'onboarding_complete'").run()
    testDb.db.prepare("INSERT INTO grids (name, created_at, updated_at) VALUES ('Test list', datetime('now'), datetime('now'))").run()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => latest())
    try {
      expect((await invoke(IPC.APP_CHECK_FOR_UPDATES) as any).data.available).toBe(true)
    } finally { fetchSpy.mockRestore() }
  })

  it('fails closed: an automatic check does nothing when the setting cannot be read', async () => {
    testDb.db.close()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => latest())
    try {
      expect(await invoke(IPC.APP_CHECK_FOR_UPDATES)).toEqual({ ok: true, data: { available: false } })
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally { fetchSpy.mockRestore() }
  })

  it('offline: answers "no update" without logging an error', async () => {
    const { logger } = await import('../src/main/logger')
    const errorSpy = vi.spyOn(logger, 'error')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'))
    try {
      // The button says it couldn't find out (F-036); nothing is logged as an error
      expect(await invoke(IPC.APP_CHECK_FOR_UPDATES, { manual: true })).toEqual({ ok: true, data: { available: false, unreachable: true } })
      expect(errorSpy).not.toHaveBeenCalled()
    } finally { fetchSpy.mockRestore(); errorSpy.mockRestore() }
  })

  it('a manual check that can\'t reach the page or read it says so; the automatic one stays a plain "no update" (F-036)', async () => {
    testDb.db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('onboarding_complete', '1')").run()
    testDb.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('auto_update_check', 'true')").run()
    const answers: Array<() => Promise<Response>> = [
      async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError') },
      async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }) },
      async () => new Response('busy', { status: 503 }),
      async () => new Response('not json', { status: 200 }),
      async () => new Response(JSON.stringify({ notes: 'no version' }), { status: 200 }),
    ]
    for (const answer of answers) {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(answer)
      try {
        expect(await invoke(IPC.APP_CHECK_FOR_UPDATES, { manual: true })).toEqual({ ok: true, data: { available: false, unreachable: true } })
        expect(await invoke(IPC.APP_CHECK_FOR_UPDATES)).toEqual({ ok: true, data: { available: false } })
      } finally { fetchSpy.mockRestore() }
    }
  })

  it('compares pre-release versions properly, normalizes v-prefixed versions, and rejects .. URL traversal', async () => {
    const check = async (current: string, body: Record<string, unknown>) => {
      mockGetVersion.mockReturnValueOnce(current)
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(body), { status: 200 }))
      try {
        return await invoke(IPC.APP_CHECK_FOR_UPDATES, { manual: true }) as { ok: true; data: { available: boolean; version?: string; downloadUrl?: string; unreachable?: boolean } }
      } finally { fetchSpy.mockRestore() }
    }

    // Final release beats pre-release of the same version
    expect((await check('4.1.0-beta.1', { version: '4.1.0' })).data.available).toBe(true)
    // Pre-release does not beat final release of the same version
    expect((await check('4.1.0', { version: '4.1.0-beta.1' })).data.available).toBe(false)
    // Higher pre-release tag beats lower pre-release tag
    expect((await check('4.1.0-beta.1', { version: '4.1.0-beta.2' })).data.available).toBe(true)
    // v-prefixed version normalizes cleanly
    expect((await check('1.2.3', { version: 'v9.9.9' })).data).toMatchObject({ available: true, version: '9.9.9' })
    // .. traversal in downloadUrl is rejected after URL normalization
    const traversed = await check('1.2.3', {
      version: '9.9.9',
      downloadUrl: 'https://github.com/J2matlock/pulse-releases/../../evil/repo/Pulse.exe',
    })
    expect(traversed.data.available).toBe(true)
    expect(traversed.data.downloadUrl).toBeUndefined()
    // Valid downloadUrl is preserved (it's the Windows .exe, so only on Windows)
    const valid = await onPlatform('win32', 'x64', () => check('1.2.3', {
      version: '9.9.9',
      downloadUrl: 'https://github.com/J2matlock/pulse-releases/releases/download/v9.9.9/Pulse.exe',
    }))
    expect(valid.data.downloadUrl).toBe('https://github.com/J2matlock/pulse-releases/releases/download/v9.9.9/Pulse.exe')
  })

  it('links only to a file built for this computer; a Mac or an arm64 Linux computer gets the release page', async () => {
    const base = 'https://github.com/J2matlock/pulse-releases/releases/download/v9.9.9'
    const manifest = {
      version: '9.9.9',
      downloadUrl: `${base}/PULSE.exe`,
      downloads: { win: `${base}/PULSE.exe`, linux: `${base}/BaringaSoftPulse-9.9.9.AppImage` },
    }
    const check = async () => {
      mockGetVersion.mockReturnValueOnce('1.2.3')
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(manifest), { status: 200 }))
      try {
        return await invoke(IPC.APP_CHECK_FOR_UPDATES, { manual: true }) as { ok: true; data: { available: boolean; downloadUrl?: string } }
      } finally { fetchSpy.mockRestore() }
    }
    expect((await onPlatform('win32', 'x64', check)).data.downloadUrl).toBe(`${base}/PULSE.exe`)
    expect((await onPlatform('linux', 'x64', check)).data.downloadUrl).toBe(`${base}/BaringaSoftPulse-9.9.9.AppImage`)
    const mac = await onPlatform('darwin', 'arm64', check)
    expect(mac.data.available).toBe(true)
    expect(mac.data.downloadUrl).toBeUndefined()
    const armLinux = await onPlatform('linux', 'arm64', check)
    expect(armLinux.data.available).toBe(true)
    expect(armLinux.data.downloadUrl).toBeUndefined()
  })

  it('uses Chromium net.fetch (BoringSSL PQ-TLS) when Electron app.isReady() is true', async () => {
    const electron = await import('electron')
    const appObj = electron.app as unknown as { isReady?: () => boolean }
    const netSpy = vi.spyOn(electron.net, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ version: '9.9.9', releaseNotes: '- PQ TLS check' }), { status: 200 }),
    )
    const nodeFetchSpy = vi.spyOn(globalThis, 'fetch')
    appObj.isReady = () => true
    try {
      const r = await invoke(IPC.APP_CHECK_FOR_UPDATES, { manual: true }) as { ok: true; data: { available: boolean; version?: string } }
      expect(r.data).toMatchObject({ available: true, version: '9.9.9' })
      expect(netSpy).toHaveBeenCalledTimes(1)
      expect(netSpy.mock.calls[0]?.[1]).toMatchObject({ bypassCustomProtocolHandlers: true })
      expect(nodeFetchSpy).not.toHaveBeenCalled()
    } finally {
      delete appObj.isReady
      netSpy.mockRestore()
      nodeFetchSpy.mockRestore()
    }
  })
})

describe('APP_RELAUNCH', () => {
  it('reloads the window', async () => {
    // Answers { ok } like every handler, not undefined (Q-055)
    expect(await invoke(IPC.APP_RELAUNCH)).toEqual({ ok: true, data: null })
    expect(mockReloadIgnoringCache).toHaveBeenCalled()
  })

  it('stops scheduled backups, locks and closes the database before reloading (AUDIT-020)', async () => {
    lifecycle.calls.length = 0
    await invoke(IPC.APP_RELAUNCH)
    expect(lifecycle.calls).toEqual(['stopScheduledBackup', 'lockApp', 'closeDatabase'])
  })
})

describe('APP_CREATE_DESKTOP_SHORTCUT', () => {
  it('refuses cleanly on non-Windows platforms', async () => {
    const res = await invoke(IPC.APP_CREATE_DESKTOP_SHORTCUT) as { ok: false; error: string }
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/Windows/)
  })
})

describe('APP_UPDATE_SKIP / APP_UPDATE_SKIPPED_GET: "Skip this version" on the update banner (S-4)', () => {
  afterEach(async () => { await invoke(IPC.APP_UPDATE_SKIP, null) })

  it('stores the skipped version in the preferences file, not the database, and clears it with null', async () => {
    const { prefs } = await import('../src/main/prefs')
    expect(await invoke(IPC.APP_UPDATE_SKIPPED_GET)).toEqual({ ok: true, data: null })
    expect(await invoke(IPC.APP_UPDATE_SKIP, '2.5.0')).toEqual({ ok: true, data: '2.5.0' })
    expect(await invoke(IPC.APP_UPDATE_SKIPPED_GET)).toEqual({ ok: true, data: '2.5.0' })
    expect(prefs().get('skippedUpdateVersion')).toBe('2.5.0')
    expect(testDb.db.prepare("SELECT COUNT(*) AS n FROM settings WHERE value = '2.5.0'").get()).toEqual({ n: 0 })
    // Skipping a newer one replaces it
    expect(await invoke(IPC.APP_UPDATE_SKIP, '2.6.0-beta.1')).toEqual({ ok: true, data: '2.6.0-beta.1' })
    expect(await invoke(IPC.APP_UPDATE_SKIP, null)).toEqual({ ok: true, data: null })
    expect(prefs().has('skippedUpdateVersion')).toBe(false)
    expect(await invoke(IPC.APP_UPDATE_SKIPPED_GET)).toEqual({ ok: true, data: null })
  })

  it('refuses anything that is not a version number and keeps what was stored', async () => {
    await invoke(IPC.APP_UPDATE_SKIP, '2.5.0')
    for (const bad of [undefined, '', 'abc', '2.5', '2.5.0.1', ' 2.5.0', '2.5.0; rm -rf', '1.2.3-' + 'x'.repeat(200), 250, {}, ['2.5.0'], true]) {
      const r = await invoke(IPC.APP_UPDATE_SKIP, bad)
      expect(r.ok).toBe(false)
      expect(r.error).toMatch(/version number/)
    }
    expect(await invoke(IPC.APP_UPDATE_SKIPPED_GET)).toEqual({ ok: true, data: '2.5.0' })
  })

  it('reads an unusable stored value as nothing skipped', async () => {
    const { prefs } = await import('../src/main/prefs')
    prefs().set('skippedUpdateVersion', { evil: true } as unknown as string)
    expect(await invoke(IPC.APP_UPDATE_SKIPPED_GET)).toEqual({ ok: true, data: null })
  })

  it('the update check itself still reports a skipped version (the banner decides; the button shows it)', async () => {
    await invoke(IPC.APP_UPDATE_SKIP, '9.9.9')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ version: '9.9.9' }), { status: 200 }))
    try {
      expect((await invoke(IPC.APP_CHECK_FOR_UPDATES, { manual: true })).data).toMatchObject({ available: true, version: '9.9.9' })
    } finally { fetchSpy.mockRestore() }
  })
})
