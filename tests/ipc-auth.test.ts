/**
 * IPC Auth Handler Tests — AUTH_* channels
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'
import { IPC } from '../src/shared/ipc-channels'
import { DatabaseOpenError } from '../src/main/database'

// ── Handler capture ──────────────────────────────────────────────────────────
const handlers = new Map<string, (...args: unknown[]) => unknown>()
const mockMessageBox = vi.fn(async (_opts: { message?: string; detail?: string }) => ({ response: 0, checkboxChecked: false }))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => '/tmp/pulse-test-auth',
    getName: () => 'Pulse Test',
    getVersion: () => '0.0.0-test',
    commandLine: { appendSwitch: () => {} },
    requestSingleInstanceLock: () => true,
    quit: () => {},
    exit: () => {},
    on: () => {},
    whenReady: () => Promise.resolve(),
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    },
    on: () => {},
  },
  BrowserWindow: class { static getAllWindows() { return [] } static getFocusedWindow() { return null } },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showMessageBox: (opts: { message?: string; detail?: string }) => mockMessageBox(opts) },
  shell: { openPath: async () => '', openExternal: async () => {} },
  protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
  net: { fetch: async () => new Response() },
  session: { defaultSession: { webRequest: { onHeadersReceived: () => {} } } },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
  clipboard: { writeText: () => {}, clear: vi.fn() },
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
let dbClosed = false
const mockOpenDatabase = vi.fn((): void => {})
const mockCloseDatabase = vi.fn((): void => {})

vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return {
    ...actual,
    getDb: () => { if (dbClosed) throw new Error('Database is not open'); return testDb.db },
    databaseIsOpen: () => !dbClosed,
    openDatabase: () => mockOpenDatabase(),
    closeDatabase: () => mockCloseDatabase(),
    resolveDatabasePath: () => '/tmp/test.db',
    checkCloudSyncPath: () => null,
    cachedStmt: (_key: string, sql: string) => testDb.db.prepare(sql),
  }
})

const mockSetupPassword = vi.fn(async () => 'key')
const mockVerifyAndUnlock = vi.fn(async (pw: string) => {
  if (pw === 'wrong-password') throw new Error('Incorrect password')
  return 'key'
})
const mockVerifyAndUnlockRecovery = vi.fn(async (key: string) => {
  if (key === 'invalid-key') throw new Error('Invalid recovery key')
  return 'key'
})
const mockChangePassword = vi.fn(async (oldPw: string) => {
  if (oldPw === 'wrong-old') throw new Error('Incorrect password')
})
const mockResetPasswordAfterRecovery = vi.fn(async () => {})
const mockGenerateRecoveryKey = vi.fn(async () => 'ABCD-EFGH-IJKL-MNOP')
const mockRevokeRecoveryKey = vi.fn()
const mockLockApp = vi.fn()

const mockIsPasswordSetup = vi.fn(() => true)
const mockCredentialsUnreadable = vi.fn(() => false)
const mockRestoreOnNewInstall = vi.fn(async (_opts: unknown) => ({ schemaVersion: 31 }))
const mockLockBackup = vi.fn()
const mockCopyBeforeClosing = vi.fn()
const mockRestoreDone = vi.fn(async () => {})
const mockWhileRestoring = vi.fn((run: () => Promise<unknown>) => run())
const mockRecoverMissing = vi.fn(() => false)
const mockSpareKeyMatches = vi.fn(() => false)
const mockPutBack = vi.fn((_hexKey: string) => false)
vi.mock('../src/main/backup', () => ({
  setDatabaseBridge: () => {},
  runPreMigrationBackup: () => {},
  moveAsideExistingDatabase: () => null,
  restoreBackupOnNewInstall: (opts: unknown) => mockRestoreOnNewInstall(opts),
  runAutoBackupOnLock: () => mockLockBackup(),
  copyBeforeClosingIfSet: async (ms: number) => mockCopyBeforeClosing(ms),
  LOCK_COPY_MS: 5000,
  restoreDone: () => mockRestoreDone(),
  whileRestoring: (run: () => Promise<unknown>) => mockWhileRestoring(run),
  recoverMissingDatabase: () => mockRecoverMissing(),
  putBackDatabaseARestoreMovedAside: (hexKey: string) => mockPutBack(hexKey),
}))
vi.mock('../src/main/auth', () => ({
  areCredentialsUnreadable: () => mockCredentialsUnreadable(),
  workspaceCreationPending: () => false,
  hasPendingKeySwitch: () => false,
  spareKeyMatches: () => mockSpareKeyMatches(),
  isPasswordSetup: (...args: unknown[]) => mockIsPasswordSetup(...args),
  isUnlocked: () => !dbClosed,
  setupPassword: (...args: unknown[]) => mockSetupPassword(...args),
  verifyAndUnlock: (pw: string) => mockVerifyAndUnlock(pw),
  verifyAndUnlockRecovery: (key: string) => mockVerifyAndUnlockRecovery(key),
  changePassword: (...args: unknown[]) => mockChangePassword(...args),
  resetPasswordAfterRecovery: (...args: unknown[]) => mockResetPasswordAfterRecovery(...args),
  generateRecoveryKey: () => mockGenerateRecoveryKey(),
  revokeRecoveryKey: () => mockRevokeRecoveryKey(),
  lockApp: () => mockLockApp(),
  getDbKey: () => Buffer.alloc(32, 7),
  getPasswordHint: () => 'my pet name',
  hasRecoveryKey: () => true,
  recoveryKeyWasUsed: () => true,
  setStoredDbPath: () => {},
  normalizePassword: (pw: string) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const crypto = require('crypto')
    return Buffer.byteLength(pw, 'utf8') > 72
      ? crypto.createHash('sha256').update(pw).digest('hex')
      : pw
  },
}))

// Re-encrypt (P-001) is tested end to end in key-switch.test.ts; here only the handler's wiring
const mockReencrypt = vi.fn(async (..._args: unknown[]): Promise<'switched' | 'locked'> => 'switched')
const mockRevokeReencrypt = vi.fn(async (..._args: unknown[]): Promise<'switched' | 'locked'> => 'switched')
vi.mock('../src/main/key-switch', () => ({
  openWithUnlockKeys: (open: () => void) => open(),
  changePasswordAndReencrypt: (...args: unknown[]) => mockReencrypt(...args),
  revokeRecoveryKeyAndReencrypt: (...args: unknown[]) => mockRevokeReencrypt(...args),
  REENCRYPT_FAILED_LOCKED: 'Pulse could not finish re-encrypting and has locked',
}))

vi.mock('../src/main/index', () => ({
  startScheduledBackup: () => {},
  stopScheduledBackup: () => {},
}))

const fakeEvent = { senderFrame: { parent: null, url: 'app://bundle/index.html' } }

async function invoke(channel: string, ...args: unknown[]): Promise<any> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`No handler for: ${channel}`)
  return await handler(fakeEvent, ...args)
}

beforeAll(async () => {
  testDb = createTestDb()
  const { registerAuthHandlers } = await import('../src/main/ipc/ipc-auth')
  registerAuthHandlers()
})

beforeEach(() => {
  testDb = createTestDb()
  vi.clearAllMocks()
})
afterEach(() => { cleanupTestDb(testDb) })

// ── Tests ────────────────────────────────────────────────────────────────────

it('rejects sign-in changes during a restore but lets a lock through', async () => {
  const { wrapHandler, ok } = await import('../src/main/ipc/ipc-utils')
  const finish = Promise.withResolvers<void>()
  const restore = wrapHandler('test', async () => { await finish.promise; return ok(true) }, IPC.BACKUP_RESTORE_OTHER)()
  try {
    expect((await invoke(IPC.AUTH_CHANGE_PASSWORD, 'correct', 'New-password-123', '', { reencrypt: true })).ok).toBe(false)
    expect(mockReencrypt).not.toHaveBeenCalled()
    expect((await invoke(IPC.AUTH_LOCK, 'idle')).ok).toBe(true)
    await new Promise<void>(resolve => setImmediate(resolve))
  } finally {
    finish.resolve()
    await restore
  }
  expect((await invoke(IPC.AUTH_VERIFY_PASSWORD, 'correct-password')).ok).toBe(true)
})

describe('AUTH_IS_SETUP', () => {
  it('returns boolean', async () => {
    const r = await invoke(IPC.AUTH_IS_SETUP) as any
    expect(r.ok).toBe(true)
    expect(typeof r.data).toBe('boolean')
  })
})

describe('AUTH_GET_HINT', () => {
  it('returns the password hint', async () => {
    const r = await invoke(IPC.AUTH_GET_HINT) as any
    expect(r.ok).toBe(true)
    expect(r.data).toBe('my pet name')
  })
})

describe('AUTH_HAS_RECOVERY_KEY', () => {
  it('returns boolean', async () => {
    const r = await invoke(IPC.AUTH_HAS_RECOVERY_KEY) as any
    expect(r.ok).toBe(true)
    expect(r.data).toBe(true)
  })
})

describe('AUTH_SETUP_PASSWORD', () => {
  beforeEach(() => { mockIsPasswordSetup.mockReturnValue(false) })
  afterEach(() => { mockIsPasswordSetup.mockReturnValue(true) })

  it('rejects if password already configured', async () => {
    mockIsPasswordSetup.mockReturnValue(true)
    const r = await invoke(IPC.AUTH_SETUP_PASSWORD, 'validpass123', 'my hint') as any
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/already set up/)
  })

  it('sends existing data without a sign-in to restore and refuses a new key', async () => {
    mockCredentialsUnreadable.mockReturnValue(true)
    try {
      expect(await invoke(IPC.AUTH_IS_SETUP)).toMatchObject({ ok: true, data: true })
      const r = await invoke(IPC.AUTH_SETUP_PASSWORD, 'validpass123', 'my hint')
      expect(r.ok).toBe(false)
      expect(r.error).toContain('Restore from a backup')
      expect(mockSetupPassword).not.toHaveBeenCalled()
    } finally { mockCredentialsUnreadable.mockReturnValue(false) }
  })

  it('sets up password and returns cloudWarning', async () => {
    const r = await invoke(IPC.AUTH_SETUP_PASSWORD, 'validpass123', 'my hint') as any
    expect(r.ok).toBe(true)
    expect(r.data).toHaveProperty('cloudWarning')
    expect(mockSetupPassword).toHaveBeenCalled()
  })

  it('rejects password shorter than 12 chars', async () => {
    const r = await invoke(IPC.AUTH_SETUP_PASSWORD, 'short', 'hint') as any
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/12 characters/)
  })

  it('rejects password over 1024 chars', async () => {
    const r = await invoke(IPC.AUTH_SETUP_PASSWORD, 'x'.repeat(1025), 'hint') as any
    expect(r.ok).toBe(false)
  })

  it('rejects non-string password', async () => {
    const r = await invoke(IPC.AUTH_SETUP_PASSWORD, 12345678, 'hint') as any
    expect(r.ok).toBe(false)
  })

  it('rejects hint over 512 chars', async () => {
    const r = await invoke(IPC.AUTH_SETUP_PASSWORD, 'validpass123', 'h'.repeat(513)) as any
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/[Hh]int/)
  })

  it('rejects non-string hint', async () => {
    const r = await invoke(IPC.AUTH_SETUP_PASSWORD, 'validpass123', 123) as any
    expect(r.ok).toBe(false)
  })

  it('passes the raw password through (auth.ts normalizes and handles legacy forms)', async () => {
    const longPw = 'a long passphrase that is well over seventy-two bytes in total length, really' // >72 bytes
    await invoke(IPC.AUTH_SETUP_PASSWORD, longPw, 'hint')
    expect(mockSetupPassword.mock.calls[0][0]).toBe(longPw)
  })
})

describe('AUTH_VERIFY_PASSWORD', () => {
  it('succeeds with correct password', async () => {
    const r = await invoke(IPC.AUTH_VERIFY_PASSWORD, 'correct-password') as any
    expect(r.ok).toBe(true)
    expect(r.data).toHaveProperty('cloudWarning')
  })

  it('fails with wrong password', async () => {
    const r = await invoke(IPC.AUTH_VERIFY_PASSWORD, 'wrong-password') as any
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/Incorrect/)
  })

  it('rejects empty password', async () => {
    const r = await invoke(IPC.AUTH_VERIFY_PASSWORD, '') as any
    expect(r.ok).toBe(false)
  })

  it('rejects non-string password', async () => {
    const r = await invoke(IPC.AUTH_VERIFY_PASSWORD, 42) as any
    expect(r.ok).toBe(false)
  })

  it('rejects password over 1024 chars', async () => {
    const r = await invoke(IPC.AUTH_VERIFY_PASSWORD, 'p'.repeat(1025)) as any
    expect(r.ok).toBe(false)
  })

  it("passes its own code when the computer's password vault isn't ready, and opens nothing (AUDIT-021)", async () => {
    mockVerifyAndUnlock.mockRejectedValueOnce(new Error('KEYRING_UNAVAILABLE'))
    const r = await invoke(IPC.AUTH_VERIFY_PASSWORD, 'correct-password') as any
    expect(r).toEqual({ ok: false, error: 'KEYRING_UNAVAILABLE' })
    expect(mockOpenDatabase).not.toHaveBeenCalled()
  })
})

describe('AUTH_VERIFY_RECOVERY_KEY', () => {
  it('succeeds with valid recovery key', async () => {
    const r = await invoke(IPC.AUTH_VERIFY_RECOVERY_KEY, 'VALID-KEY') as any
    expect(r.ok).toBe(true)
  })

  it('fails with invalid recovery key', async () => {
    const r = await invoke(IPC.AUTH_VERIFY_RECOVERY_KEY, 'invalid-key') as any
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/[Ii]nvalid recovery key/)
  })

  it('rejects empty key', async () => {
    const r = await invoke(IPC.AUTH_VERIFY_RECOVERY_KEY, '') as any
    expect(r.ok).toBe(false)
  })

  it('rejects non-string key', async () => {
    const r = await invoke(IPC.AUTH_VERIFY_RECOVERY_KEY, 999) as any
    expect(r.ok).toBe(false)
  })

  it('rejects key over 512 chars', async () => {
    const r = await invoke(IPC.AUTH_VERIFY_RECOVERY_KEY, 'k'.repeat(513)) as any
    expect(r.ok).toBe(false)
  })

  it("passes its own code when the computer's password vault isn't ready (AUDIT-021)", async () => {
    mockVerifyAndUnlockRecovery.mockRejectedValueOnce(new Error('KEYRING_UNAVAILABLE'))
    const r = await invoke(IPC.AUTH_VERIFY_RECOVERY_KEY, 'VALID-KEY') as any
    expect(r).toEqual({ ok: false, error: 'KEYRING_UNAVAILABLE' })
    expect(mockOpenDatabase).not.toHaveBeenCalled()
  })
})

describe('AUTH_RECOVERY_KEY_USED', () => {
  it('says whether the current recovery key has unlocked Pulse (Settings suggests a new one)', async () => {
    expect(await invoke(IPC.AUTH_RECOVERY_KEY_USED)).toEqual({ ok: true, data: true })
  })
})

describe('AUTH_CHANGE_PASSWORD', () => {
  it('changes password with valid inputs', async () => {
    const r = await invoke(IPC.AUTH_CHANGE_PASSWORD, 'old-password', 'new-password-123', 'new hint') as any
    expect(r.ok).toBe(true)
    expect(mockChangePassword).toHaveBeenCalled()
  })

  it('fails with wrong old password', async () => {
    const r = await invoke(IPC.AUTH_CHANGE_PASSWORD, 'wrong-old', 'new-password-123', 'hint') as any
    expect(r.ok).toBe(false)
    // Exactly this text: Settings → Security matches it to say "Your current password is incorrect." by the box
    expect(r.error).toBe('Incorrect password')
  })

  it('checks the current password at the edge too: wrong type or over 1024 characters (Q-056)', async () => {
    mockChangePassword.mockClear()
    for (const old of [null, 42, 'x'.repeat(1025)]) {
      const r = await invoke(IPC.AUTH_CHANGE_PASSWORD, old, 'new-password-123', 'hint') as any
      expect(r).toEqual({ ok: false, error: 'Passwords can be up to 1,024 characters.' })
    }
    expect(mockChangePassword).not.toHaveBeenCalled()
  })

  it('rejects new password shorter than 12 chars', async () => {
    const r = await invoke(IPC.AUTH_CHANGE_PASSWORD, 'old-password', 'short', 'hint') as any
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/12 characters/)
  })

  it('rejects new password over 1024 chars', async () => {
    const r = await invoke(IPC.AUTH_CHANGE_PASSWORD, 'old-password', 'x'.repeat(1025), 'hint') as any
    expect(r.ok).toBe(false)
  })

  it('rejects hint over 512 chars', async () => {
    const r = await invoke(IPC.AUTH_CHANGE_PASSWORD, 'old-password', 'new-password-123', 'h'.repeat(513)) as any
    expect(r.ok).toBe(false)
  })

  it('rejects non-string new password', async () => {
    const r = await invoke(IPC.AUTH_CHANGE_PASSWORD, 'old-password', 12345678, 'hint') as any
    expect(r.ok).toBe(false)
  })

  it('re-encrypts only when asked: { reencrypt: true } takes the key-switch path (P-001)', async () => {
    let r = await invoke(IPC.AUTH_CHANGE_PASSWORD, 'old-password', 'new-password-123', 'hint') as any
    expect(r.ok).toBe(true)
    expect(mockReencrypt).not.toHaveBeenCalled()
    mockChangePassword.mockClear()
    r = await invoke(IPC.AUTH_CHANGE_PASSWORD, 'old-password', 'new-password-123', 'hint', { reencrypt: true }) as any
    expect(r).toEqual({ ok: true, data: true })
    expect(mockReencrypt).toHaveBeenCalledWith('old-password', 'new-password-123', 'hint')
    expect(mockChangePassword).not.toHaveBeenCalled()
  })

  it('a wrong current password with re-encrypt says so plainly (P-001)', async () => {
    mockReencrypt.mockRejectedValueOnce(new Error('Incorrect password'))
    const r = await invoke(IPC.AUTH_CHANGE_PASSWORD, 'wrong-old', 'new-password-123', 'hint', { reencrypt: true }) as any
    expect(r).toEqual({ ok: false, error: 'Incorrect password' })
  })

  it('a re-encrypt that had to lock answers with its message (P-001)', async () => {
    mockReencrypt.mockResolvedValueOnce('locked')
    const r = await invoke(IPC.AUTH_CHANGE_PASSWORD, 'old-password', 'new-password-123', 'hint', { reencrypt: true }) as any
    expect(r).toEqual({ ok: false, error: 'Pulse could not finish re-encrypting and has locked' })
  })

  it('refuses options that are not an object (P-001)', async () => {
    const r = await invoke(IPC.AUTH_CHANGE_PASSWORD, 'old-password', 'new-password-123', 'hint', 'reencrypt') as any
    expect(r).toEqual({ ok: false, error: 'Invalid options' })
    expect(mockReencrypt).not.toHaveBeenCalled()
  })
})

describe('AUTH_REVOKE_RECOVERY_KEY with re-encrypt (P-001)', () => {
  it('takes the key-switch path with the current password', async () => {
    const r = await invoke(IPC.AUTH_REVOKE_RECOVERY_KEY, 'current-password', { reencrypt: true }) as any
    expect(r).toEqual({ ok: true, data: true })
    expect(mockRevokeReencrypt).toHaveBeenCalledWith('current-password')
    expect(mockRevokeRecoveryKey).not.toHaveBeenCalled()
  })

  it('needs the current password to wrap the new key', async () => {
    const r = await invoke(IPC.AUTH_REVOKE_RECOVERY_KEY, undefined, { reencrypt: true }) as any
    expect(r).toEqual({ ok: false, error: 'Enter your current password to continue' })
    expect(mockRevokeReencrypt).not.toHaveBeenCalled()
  })

  it('without the option it only revokes', async () => {
    const r = await invoke(IPC.AUTH_REVOKE_RECOVERY_KEY, 'current-password') as any
    expect(r.ok).toBe(true)
    expect(mockRevokeRecoveryKey).toHaveBeenCalled()
    expect(mockRevokeReencrypt).not.toHaveBeenCalled()
  })
})

describe('AUTH_LOCK', () => {
  it('locks the app', async () => {
    const r = await invoke(IPC.AUTH_LOCK) as any
    expect(r.ok).toBe(true)
    expect(mockLockApp).toHaveBeenCalled()
  })

  it('makes an auto-backup before locking, while the database is open', async () => {
    mockLockBackup.mockClear()
    await invoke(IPC.AUTH_LOCK)
    expect(mockLockBackup).toHaveBeenCalledTimes(1)
    expect(mockLockBackup.mock.invocationCallOrder[0]!).toBeLessThan(mockLockApp.mock.invocationCallOrder.at(-1)!)
  })

  it('first copies to the second place (6d), with the short lock time limit, while the database is open', async () => {
    mockCopyBeforeClosing.mockClear()
    mockLockBackup.mockClear()
    await invoke(IPC.AUTH_LOCK)
    expect(mockCopyBeforeClosing).toHaveBeenCalledWith(5000)
    expect(mockCopyBeforeClosing.mock.invocationCallOrder[0]!).toBeLessThan(mockLockBackup.mock.invocationCallOrder[0]!)
  })

  it('skips the lock backup when already locked, so no false failure is recorded', async () => {
    mockLockBackup.mockClear()
    dbClosed = true
    try {
      const r = await invoke(IPC.AUTH_LOCK) as any
      expect(r.ok).toBe(true)
      expect(mockLockBackup).not.toHaveBeenCalled()
    } finally { dbClosed = false }
  })

  it("on 'idle', locks and closes at once without copying to the second place, then schedules the local backup", async () => {
    mockCopyBeforeClosing.mockClear()
    mockLockBackup.mockClear()
    mockLockApp.mockClear()
    mockCloseDatabase.mockClear()

    const r = await invoke(IPC.AUTH_LOCK, 'idle') as any
    expect(r.ok).toBe(true)
    expect(mockLockApp).toHaveBeenCalledTimes(1)
    expect(mockCloseDatabase).toHaveBeenCalledTimes(1)
    expect(mockCopyBeforeClosing).not.toHaveBeenCalled()
    expect(mockLockBackup).not.toHaveBeenCalled()

    await new Promise(resolve => setImmediate(resolve))
    expect(mockLockBackup).toHaveBeenCalledTimes(1)
  })

  it.each([undefined, 'idle'])('waits for a restore under way before locking (how: %s)', async (how) => {
    mockLockApp.mockClear()
    let finish!: () => void
    mockRestoreDone.mockImplementationOnce(() => new Promise<void>(r => { finish = r }))
    const locking = invoke(IPC.AUTH_LOCK, how)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(mockLockApp).not.toHaveBeenCalled()
    finish()
    expect((await locking as any).ok).toBe(true)
    expect(mockLockApp).toHaveBeenCalledTimes(1)
    // The idle lock's backup runs on the next turn; let it go before the next test
    await new Promise(resolve => setImmediate(resolve))
  })

  it("on 'idle' when the database is already closed, does not schedule a local backup", async () => {
    mockLockBackup.mockClear()
    dbClosed = true
    try {
      const r = await invoke(IPC.AUTH_LOCK, 'idle') as any
      expect(r.ok).toBe(true)
      await new Promise(resolve => setImmediate(resolve))
      expect(mockLockBackup).not.toHaveBeenCalled()
    } finally { dbClosed = false }
  })
})

describe('AUTH_GENERATE_RECOVERY_KEY', () => {
  it('returns a recovery key string', async () => {
    const r = await invoke(IPC.AUTH_GENERATE_RECOVERY_KEY) as any
    expect(r.ok).toBe(true)
    expect(typeof r.data).toBe('string')
    expect(r.data.length).toBeGreaterThan(0)
  })
})

describe('AUTH_REVOKE_RECOVERY_KEY', () => {
  it('revokes the recovery key', async () => {
    const r = await invoke(IPC.AUTH_REVOKE_RECOVERY_KEY) as any
    expect(r.ok).toBe(true)
    expect(mockRevokeRecoveryKey).toHaveBeenCalled()
  })
})

describe('AUTH_RESET_PASSWORD_AFTER_RECOVERY', () => {
  it('resets password with valid inputs', async () => {
    const r = await invoke(IPC.AUTH_RESET_PASSWORD_AFTER_RECOVERY, 'new-password-123', 'new hint') as any
    expect(r.ok).toBe(true)
    expect(mockResetPasswordAfterRecovery).toHaveBeenCalled()
  })

  it('rejects password shorter than 12 chars', async () => {
    const r = await invoke(IPC.AUTH_RESET_PASSWORD_AFTER_RECOVERY, 'short', 'hint') as any
    expect(r.ok).toBe(false)
  })

  it('rejects password over 1024 chars', async () => {
    const r = await invoke(IPC.AUTH_RESET_PASSWORD_AFTER_RECOVERY, 'x'.repeat(1025), 'hint') as any
    expect(r.ok).toBe(false)
  })

  it('rejects hint over 512 chars', async () => {
    const r = await invoke(IPC.AUTH_RESET_PASSWORD_AFTER_RECOVERY, 'valid-pass-123', 'h'.repeat(513)) as any
    expect(r.ok).toBe(false)
  })

  it('rejects non-string password', async () => {
    const r = await invoke(IPC.AUTH_RESET_PASSWORD_AFTER_RECOVERY, 12345678, 'hint') as any
    expect(r.ok).toBe(false)
  })

  it('rejects non-string hint', async () => {
    const r = await invoke(IPC.AUTH_RESET_PASSWORD_AFTER_RECOVERY, 'valid-pass-123', 999) as any
    expect(r.ok).toBe(false)
  })
})

describe('AUTH_RESTORE_FROM_BACKUP', () => {
  afterEach(() => {
    mockIsPasswordSetup.mockReturnValue(true)
    mockCredentialsUnreadable.mockReturnValue(false)
    mockRestoreOnNewInstall.mockClear()
  })

  it('refuses to replace a read-only workspace from the lock screen', async () => {
    const { registerReadOnlyChecker } = await import('../src/main/ipc/ipc-utils')
    mockIsPasswordSetup.mockReturnValue(false)
    registerReadOnlyChecker(() => true)
    try {
      const r = await invoke(IPC.AUTH_RESTORE_FROM_BACKUP, '/tmp/pulse-test-auth/x.pulse-backup', 'old-pass', 'new-password-123', '')
      expect(r.ok).toBe(false)
      expect(r.error).toMatch(/read.only/i)
      expect(mockRestoreOnNewInstall).not.toHaveBeenCalled()
    } finally { registerReadOnlyChecker(null) }
  })

  it('refuses when this computer already has working credentials', async () => {
    mockIsPasswordSetup.mockReturnValue(true)
    mockCredentialsUnreadable.mockReturnValue(false)
    const r = await invoke(IPC.AUTH_RESTORE_FROM_BACKUP, '/tmp/x.pulse-backup', 'old-pass', 'new-password', '')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/already set up/)
    expect(mockRestoreOnNewInstall).not.toHaveBeenCalled()
  })

  it('validates the new password length', async () => {
    mockIsPasswordSetup.mockReturnValue(false)
    const r = await invoke(IPC.AUTH_RESTORE_FROM_BACKUP, '/tmp/x.pulse-backup', 'old-pass', 'short', '')
    expect(r.ok).toBe(false)
    expect(mockRestoreOnNewInstall).not.toHaveBeenCalled()
  })

  it('translates a wrong secret into a human message', async () => {
    mockIsPasswordSetup.mockReturnValue(true)
    mockCredentialsUnreadable.mockReturnValue(true)
    mockWhileRestoring.mockClear()
    mockRestoreOnNewInstall.mockRejectedValueOnce(new Error('Incorrect password or recovery key'))
    const r = await invoke(IPC.AUTH_RESTORE_FROM_BACKUP, '/tmp/pulse-test-auth/x.pulse-backup', 'nope', 'new-password', '')
    expect(mockWhileRestoring).toHaveBeenCalledOnce()
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/doesn't match this backup/)
  })
})


describe('right password, but the data could not be opened (AUDIT-003)', () => {
  afterEach(async () => {
    mockOpenDatabase.mockReset()
    mockIsPasswordSetup.mockReturnValue(true)
    mockCredentialsUnreadable.mockReturnValue(false)
    // A good unlock clears the "may restore" state for the next test
    await invoke(IPC.AUTH_VERIFY_PASSWORD, 'correct-password')
  })

  it.each([
    ['newer', new DatabaseOpenError('newer', 'This database was created by a newer version of Pulse')],
    ['migration', new DatabaseOpenError('migration', 'Migration to version 48 failed: no such column: x')],
    ['unreadable', new DatabaseOpenError('unreadable', 'Incorrect password or database is corrupt')],
    ['storage', Object.assign(new Error('unable to open database file'), { code: 'SQLITE_CANTOPEN' })],
  ])('returns DB_OPEN_FAILED:%s instead of a misleading message, and locks again', async (kind, err) => {
    mockOpenDatabase.mockImplementationOnce(() => { throw err })
    const r = await invoke(IPC.AUTH_VERIFY_PASSWORD, 'correct-password')
    expect(r).toEqual({ ok: false, error: `DB_OPEN_FAILED:${kind}` })
    expect(mockLockApp).toHaveBeenCalled()
  })

  it.each(['safety-copy', 'credential-write', 'newer', 'busy', 'full', 'read-only', 'storage'] as const)('does not replace readable data on a %s failure', async kind => {
    mockOpenDatabase.mockImplementationOnce(() => { throw new DatabaseOpenError(kind, 'Existing data') })
    const result = await invoke(IPC.AUTH_VERIFY_PASSWORD, 'correct-password')
    expect(result).toEqual({ ok: false, error: 'DB_OPEN_FAILED:' + kind })
    expect(mockPutBack).not.toHaveBeenCalled()
    const other = await invoke(IPC.AUTH_RESTORE_FROM_BACKUP, '/tmp/pulse-test-auth/x.pulse-backup', 'old-pass', 'new-password-123', '')
    expect(other.ok).toBe(false)
    expect(mockRestoreOnNewInstall).not.toHaveBeenCalled()
  })

  it.each([
    [{ code: 'ENOSPC' }, 'full'], [{ code: 'EDQUOT' }, 'full'], [{ code: 'UNKNOWN', errno: -122 }, 'full'],
    [{ code: 'EBUSY' }, 'busy'], [{ code: 'EACCES' }, 'read-only'], [{ code: 'EPERM' }, 'read-only'],
    [{ code: 'EROFS' }, 'read-only'], [{ code: 'EIO' }, 'storage'], [{ code: 'ENODEV' }, 'storage'],
  ] as const)('refuses replacement when the folder check fails with %j, even after an earlier damaged file', async (failure, kind) => {
    mockOpenDatabase.mockImplementationOnce(() => { throw new DatabaseOpenError('unreadable', 'damaged') })
    await invoke(IPC.AUTH_VERIFY_PASSWORD, 'correct-password')
    mockPutBack.mockClear()
    mockOpenDatabase.mockClear()
    mockRecoverMissing.mockImplementationOnce(() => { throw Object.assign(new Error('folder check failed'), failure) })
    expect(await invoke(IPC.AUTH_VERIFY_RECOVERY_KEY, 'VALID-KEY')).toEqual({ ok: false, error: 'DB_OPEN_FAILED:' + kind })
    expect(mockOpenDatabase).not.toHaveBeenCalled()
    expect(mockPutBack).not.toHaveBeenCalled()
    const other = await invoke(IPC.AUTH_RESTORE_FROM_BACKUP, '/tmp/pulse-test-auth/x.pulse-backup', 'old-pass', 'new-password-123', '')
    expect(other.ok).toBe(false)
    expect(mockRestoreOnNewInstall).not.toHaveBeenCalled()
  })

  it('stops on a storage error while checking a moved file', async () => {
    mockOpenDatabase.mockImplementationOnce(() => { throw new DatabaseOpenError('unreadable', 'wrong key') })
    mockPutBack.mockImplementationOnce(() => { throw Object.assign(new Error('read failed'), { code: 'SQLITE_IOERR_READ' }) })
    expect(await invoke(IPC.AUTH_VERIFY_PASSWORD, 'correct-password')).toEqual({ ok: false, error: 'DB_OPEN_FAILED:storage' })
    expect(mockOpenDatabase).toHaveBeenCalledTimes(1)
    expect(mockLockApp).toHaveBeenCalled()
  })

  it('repairs an interrupted restore with no live file before SQLite could create an empty one', async () => {
    mockRecoverMissing.mockReturnValueOnce(true)
    expect((await invoke(IPC.AUTH_VERIFY_PASSWORD, 'correct-password')).ok).toBe(true)
    expect(mockRecoverMissing).toHaveBeenCalledBefore(mockOpenDatabase)
    expect(mockOpenDatabase).toHaveBeenCalledTimes(1)
    expect(mockPutBack).not.toHaveBeenCalled()
  })

  it('tries the next viable key on the live database before considering an older one', async () => {
    mockOpenDatabase.mockImplementationOnce(() => { throw new DatabaseOpenError('unreadable', 'wrong key') })
    mockSpareKeyMatches.mockReturnValueOnce(true)
    // This suite runs one key at a time. key-switch.test.ts covers the retry itself.
    expect(await invoke(IPC.AUTH_VERIFY_PASSWORD, 'correct-password')).toEqual({ ok: false, error: 'DB_OPEN_FAILED:unreadable' })
    expect(mockPutBack).not.toHaveBeenCalled()
  })

  it('a restore cut short before its sign-in was written: the data from before it goes back and opens', async () => {
    mockOpenDatabase.mockImplementationOnce(() => { throw new DatabaseOpenError('unreadable', 'Incorrect password or database is corrupt') })
    mockPutBack.mockReturnValueOnce(true)
    const r = await invoke(IPC.AUTH_VERIFY_PASSWORD, 'correct-password')
    expect(r.ok).toBe(true)
    expect(mockPutBack).toHaveBeenCalledWith(Buffer.alloc(32, 7).toString('hex'))
    expect(mockOpenDatabase).toHaveBeenCalledTimes(2)
  })

  it('says once that the restore didn\'t finish, so nobody takes the old data for the restored backup', async () => {
    mockMessageBox.mockClear()
    mockOpenDatabase.mockImplementationOnce(() => { throw new DatabaseOpenError('unreadable', 'Incorrect password or database is corrupt') })
    mockPutBack.mockReturnValueOnce(true)
    expect((await invoke(IPC.AUTH_VERIFY_PASSWORD, 'correct-password')).ok).toBe(true)
    await vi.waitFor(() => expect(mockMessageBox).toHaveBeenCalledTimes(1))
    const box = mockMessageBox.mock.calls[0]![0]
    expect(box.message).toBe('The restore didn\'t finish')
    expect(box.detail).toMatch(/nothing was changed/)
    expect(box.detail).toMatch(/Settings → Backup/)
    // An ordinary unlock afterwards says nothing
    expect((await invoke(IPC.AUTH_VERIFY_PASSWORD, 'correct-password')).ok).toBe(true)
    await Promise.resolve()
    expect(mockMessageBox).toHaveBeenCalledTimes(1)
  })

  it('says nothing after an unlock that put nothing back', async () => {
    mockMessageBox.mockClear()
    expect((await invoke(IPC.AUTH_VERIFY_PASSWORD, 'correct-password')).ok).toBe(true)
    await Promise.resolve()
    expect(mockMessageBox).not.toHaveBeenCalled()
  })

  it('does the same after a recovery-key unlock', async () => {
    mockOpenDatabase.mockImplementationOnce(() => { throw new DatabaseOpenError('migration', 'Migration to version 48 failed') })
    const r = await invoke(IPC.AUTH_VERIFY_RECOVERY_KEY, 'VALID-KEY')
    expect(r).toEqual({ ok: false, error: 'DB_OPEN_FAILED:migration' })
    expect(mockLockApp).toHaveBeenCalled()
  })

  it('lets the person restore a backup, but only until the next good unlock', async () => {
    mockOpenDatabase.mockImplementationOnce(() => { throw new DatabaseOpenError('unreadable', 'Database may be corrupted') })
    await invoke(IPC.AUTH_VERIFY_PASSWORD, 'correct-password')

    const restored = await invoke(IPC.AUTH_RESTORE_FROM_BACKUP, '/tmp/pulse-test-auth/x.pulse-backup', 'old-pass', 'new-password-123', '')
    expect(restored.ok).toBe(true)
    expect(mockRestoreOnNewInstall).toHaveBeenCalledTimes(1)

    // A restore that worked ends it
    const again = await invoke(IPC.AUTH_RESTORE_FROM_BACKUP, '/tmp/pulse-test-auth/x.pulse-backup', 'old-pass', 'new-password-123', '')
    expect(again.ok).toBe(false)
    expect(again.error).toMatch(/already set up/)
  })

  it('first-time setup whose new data won\'t open says why and keeps no key (F-031)', async () => {
    mockIsPasswordSetup.mockReturnValue(false)
    mockLockApp.mockClear()
    mockOpenDatabase.mockImplementationOnce(() => { throw new DatabaseOpenError('migration', 'Migration to version 48 failed') })
    const r = await invoke(IPC.AUTH_SETUP_PASSWORD, 'validpass123', 'hint')
    expect(r).toEqual({ ok: false, error: 'DB_OPEN_FAILED:migration' })
    expect(mockLockApp).toHaveBeenCalled()
  })

  it('a restore on a new computer whose data won\'t open says why, keeps no key, and may be tried again (F-031)', async () => {
    mockIsPasswordSetup.mockReturnValue(false)
    mockLockApp.mockClear()
    mockOpenDatabase.mockImplementationOnce(() => { throw new DatabaseOpenError('migration', 'Migration to version 48 failed') })
    const r = await invoke(IPC.AUTH_RESTORE_FROM_BACKUP, '/tmp/pulse-test-auth/x.pulse-backup', 'old-pass', 'new-password-123', '')
    expect(r).toEqual({ ok: false, error: 'DB_OPEN_FAILED:migration' })
    expect(mockLockApp).toHaveBeenCalled()
    // Credentials now exist, but the person may try another backup
    mockIsPasswordSetup.mockReturnValue(true)
    const again = await invoke(IPC.AUTH_RESTORE_FROM_BACKUP, '/tmp/pulse-test-auth/x.pulse-backup', 'old-pass', 'new-password-123', '')
    expect(again.ok).toBe(true)
  })

  it('a wrong password never opens the restore path', async () => {
    await invoke(IPC.AUTH_VERIFY_PASSWORD, 'wrong-password')
    const r = await invoke(IPC.AUTH_RESTORE_FROM_BACKUP, '/tmp/pulse-test-auth/x.pulse-backup', 'old-pass', 'new-password-123', '')
    expect(r.ok).toBe(false)
    expect(mockRestoreOnNewInstall).not.toHaveBeenCalled()
  })
})
