/**
 * Auth Round-Trip Tests — tests password setup, lock/unlock, recovery key, and password change.
 * Mocks electron and electron-store before importing auth.ts. No Electron runtime needed.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// The electron mock uses tmpdir for getPath — ensure the directory exists
const mockDataDir = join(tmpdir(), 'pulse-test-electron-mock')
mkdirSync(mockDataDir, { recursive: true })

// Must mock electron before importing auth.ts (top-level app.isPackaged access)
// Cannot reference mockDataDir in vi.mock factory (hoisted above const declarations)
vi.mock('electron', () => {
  const os = require('os')
  const path = require('path')
  const dir = path.join(os.tmpdir(), 'pulse-test-electron-mock')
  return {
    app: {
      isPackaged: false,
      getPath: () => dir,
    },
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (s: string) => Buffer.from(s),
      decryptString: (b: Buffer) => b.toString(),
    },
    dialog: { showMessageBoxSync: () => 0 },
    clipboard: { clear: () => {} },
  }
})

// vi.hoisted() ensures mockStoreData is initialized before any mocked module
// code runs (auth.ts calls store.get() at module scope, which runs during import).
const mockStoreData = vi.hoisted(() => new Map<string, unknown>())

vi.mock('electron-store', () => ({
  default: class {
    constructor(_opts?: unknown) {}
    get(k: string, d?: unknown) { return mockStoreData.has(k) ? mockStoreData.get(k) : d }
    set(k: string | Record<string, unknown>, v?: unknown) {
      if (typeof k === 'object') {
        for (const [key, val] of Object.entries(k)) mockStoreData.set(key, val)
      } else {
        mockStoreData.set(k, v)
      }
    }
    has(k: string) { return mockStoreData.has(k) }
    delete(k: string) { mockStoreData.delete(k) }
    clear() { mockStoreData.clear() }
    get store() { return Object.fromEntries(mockStoreData) }
    set store(v: Record<string, unknown>) { this.clear(); this.set(v) }
  },
}))

import {
  setupPassword,
  verifyAndUnlock,
  settleUnlockedKey,
  verifyAndUnlockRecovery,
  generateRecoveryKey,
  changePassword,
  revokeRecoveryKey,
  lockApp,
  getDbKey,
  getPasswordHint,
  isPasswordSetup,
  hasRecoveryKey,
  recoveryKeyWasUsed,
  resetPasswordAfterRecovery,
  getKeyEnvelope,
  unwrapKeyEnvelope,
  adoptRestoredDbKey,
  isValidKeyEnvelope,
  isScryptWrapped,
  SETUP_GRACE_MS,
} from '../src/main/auth'
import { NEWER_SIGN_IN } from '../src/shared/authErrors'
import { isNewerKeyEnvelope } from '../src/main/key-format'
import * as nodeCrypto from 'crypto'
import bcrypt from 'bcryptjs'

beforeEach(() => {
  lockApp()
  mockStoreData.clear()
})

describe('Auth', () => {
  const TEST_PWD = 'MyStr0ngP@ssword!'
  const TEST_HINT = 'Strong one'
  const TEST_DB_PATH = '/tmp/test-pulse.db'

  it('setupPassword sets up key accessible via getDbKey', async () => {
    await setupPassword(TEST_PWD, TEST_HINT, TEST_DB_PATH)
    const key = getDbKey()
    expect(key.toString('hex')).toMatch(/^[0-9a-f]{64}$/)
  })

  it('verifyAndUnlock with correct password restores the same key', async () => {
    await setupPassword(TEST_PWD, TEST_HINT, TEST_DB_PATH)
    const setupKeyHex = getDbKey().toString('hex') // clone before lockApp zeroes the buffer
    lockApp()
    await verifyAndUnlock(TEST_PWD)
    expect(getDbKey().toString('hex')).toBe(setupKeyHex)
  })

  it('verifyAndUnlock with wrong password throws', async () => {
    await setupPassword(TEST_PWD, TEST_HINT, TEST_DB_PATH)
    lockApp()
    await expect(verifyAndUnlock('wrong-password')).rejects.toThrow('Incorrect password')
  })

  it('a lock during setup, password unlock or recovery prevents a late sign-in', async () => {
    const setup = setupPassword(TEST_PWD, TEST_HINT, TEST_DB_PATH)
    lockApp()
    await expect(setup).rejects.toThrow(/locked/)
    expect(isPasswordSetup()).toBe(false)

    await setupPassword(TEST_PWD, TEST_HINT, TEST_DB_PATH)
    const recovery = await generateRecoveryKey()
    lockApp()
    const unlocking = verifyAndUnlock(TEST_PWD)
    lockApp()
    await expect(unlocking).rejects.toThrow(/locked/)
    expect(() => getDbKey()).toThrow(/locked/)
    const recovering = verifyAndUnlockRecovery(recovery)
    lockApp()
    await expect(recovering).rejects.toThrow(/locked/)
    expect(() => getDbKey()).toThrow(/locked/)
    expect(recoveryKeyWasUsed()).toBe(false)
  }, 30_000)

  it('generateRecoveryKey returns XXXX-XXXX-... formatted string (29 chars)', async () => {
    await setupPassword(TEST_PWD, TEST_HINT, TEST_DB_PATH)
    const recoveryKey = await generateRecoveryKey()
    // Format: XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX = 28 chars + 6 dashes = 34
    expect(recoveryKey).toHaveLength(34)
    expect(recoveryKey).toMatch(/^[A-Z0-9]{4}(-[A-Z0-9]{4}){6}$/)
  })

  it('verifyAndUnlockRecovery restores same DB key', async () => {
    await setupPassword(TEST_PWD, TEST_HINT, TEST_DB_PATH)
    const setupKeyHex = getDbKey().toString('hex') // clone before lockApp zeroes the buffer
    const recoveryKey = await generateRecoveryKey()
    lockApp()
    await verifyAndUnlockRecovery(recoveryKey)
    expect(getDbKey().toString('hex')).toBe(setupKeyHex)
  })

  it('notes that the recovery key was used, until a new key is made or it is revoked (persona study #19)', async () => {
    await setupPassword(TEST_PWD, TEST_HINT, TEST_DB_PATH)
    const recoveryKey = await generateRecoveryKey()
    expect(recoveryKeyWasUsed()).toBe(false)
    lockApp()
    await verifyAndUnlockRecovery(recoveryKey)
    expect(recoveryKeyWasUsed()).toBe(true)
    const next = await generateRecoveryKey()
    expect(recoveryKeyWasUsed()).toBe(false)
    lockApp()
    await verifyAndUnlockRecovery(next)
    expect(recoveryKeyWasUsed()).toBe(true)
    await revokeRecoveryKey()
    expect(recoveryKeyWasUsed()).toBe(false)
  })

  it('a lock during password verification cancels the change and cannot reinstate the key', async () => {
    await setupPassword(TEST_PWD, TEST_HINT, TEST_DB_PATH)
    const changing = changePassword(TEST_PWD, 'Changed-Pass-123', 'different')
    lockApp()
    await expect(changing).rejects.toThrow(/locked/)
    expect(() => getDbKey()).toThrow(/locked/)
    await verifyAndUnlock(TEST_PWD)
    expect(getPasswordHint()).toBe(TEST_HINT)
  })

  it('a lock during recovery-key generation leaves the previous key in place', async () => {
    await setupPassword(TEST_PWD, TEST_HINT, TEST_DB_PATH)
    const old = await generateRecoveryKey()
    const generating = generateRecoveryKey()
    lockApp()
    await expect(generating).rejects.toThrow(/locked/)
    expect(() => getDbKey()).toThrow(/locked/)
    await verifyAndUnlockRecovery(old)
  })

  it('clears the live key even when the clipboard is unavailable', async () => {
    await setupPassword(TEST_PWD, TEST_HINT, TEST_DB_PATH)
    const { clipboard } = await import('electron')
    const clear = vi.spyOn(clipboard, 'clear').mockImplementationOnce(() => { throw new Error('Busy') })
    try {
      lockApp()
      expect(() => getDbKey()).toThrow(/locked/)
    } finally { clear.mockRestore() }
  })

  it('changePassword: new password works, old fails', async () => {
    await setupPassword(TEST_PWD, TEST_HINT, TEST_DB_PATH)
    const setupKeyHex = getDbKey().toString('hex') // clone before lockApp zeroes the buffer
    const NEW_PWD = 'NewP@ss2024!'
    await changePassword(TEST_PWD, NEW_PWD, 'New hint')
    lockApp()

    // New password should work
    await verifyAndUnlock(NEW_PWD)
    expect(getDbKey().toString('hex')).toBe(setupKeyHex)

    // Old password should fail
    lockApp()
    await expect(verifyAndUnlock(TEST_PWD)).rejects.toThrow('Incorrect password')
  })

  it('revokeRecoveryKey: recovery unlock throws after revocation', async () => {
    await setupPassword(TEST_PWD, TEST_HINT, TEST_DB_PATH)
    const recoveryKey = await generateRecoveryKey()
    await revokeRecoveryKey()
    lockApp()
    await expect(verifyAndUnlockRecovery(recoveryKey)).rejects.toThrow('No recovery key configured')
    await verifyAndUnlock(TEST_PWD)
  })

  it('lockApp: getDbKey() throws "Database is locked"', async () => {
    await setupPassword(TEST_PWD, TEST_HINT, TEST_DB_PATH)
    expect(() => getDbKey()).not.toThrow() // unlocked after setup
    lockApp()
    expect(() => getDbKey()).toThrow('Database is locked')
  })

  it('refuses a hint that reveals the password even with changes in case or surrounding spaces', async () => {
    await expect(setupPassword(TEST_PWD, '  ' + TEST_PWD.toLowerCase(), TEST_DB_PATH)).rejects.toThrow(/hint/)
    expect(isPasswordSetup()).toBe(false)
    await setupPassword(TEST_PWD, TEST_HINT, TEST_DB_PATH)
    await expect(changePassword(TEST_PWD, 'New-Password-22', 'new-password-22 ')).rejects.toThrow(/hint/)
    await expect(changePassword(TEST_PWD, 'New-Password-22', TEST_PWD.toUpperCase())).rejects.toThrow(/hint/)
    expect(getPasswordHint()).toBe(TEST_HINT)
  })

  it('password hint stored and retrieved', async () => {
    await setupPassword(TEST_PWD, TEST_HINT, TEST_DB_PATH)
    expect(getPasswordHint()).toBe(TEST_HINT)
  })

  it('empty string password rejects', async () => {
    await expect(setupPassword('', 'hint', TEST_DB_PATH)).rejects.toThrow()
  })

  it('unicode-only password (emoji, CJK) succeeds', async () => {
    const unicodePwd = '🔐密码🗝️安全测试密钥很长'
    await setupPassword(unicodePwd, 'emoji', TEST_DB_PATH)
    const keyHex = getDbKey().toString('hex')
    expect(keyHex).toMatch(/^[0-9a-f]{64}$/)
    lockApp()
    await verifyAndUnlock(unicodePwd)
    expect(getDbKey().toString('hex')).toBe(keyHex)
  })

  it('very long password (>512 chars) succeeds', async () => {
    const longPwd = 'A'.repeat(600) + '!1a'
    await setupPassword(longPwd, 'long', TEST_DB_PATH)
    const keyHex = getDbKey().toString('hex')
    expect(keyHex).toMatch(/^[0-9a-f]{64}$/)
    lockApp()
    await verifyAndUnlock(longPwd)
    expect(getDbKey().toString('hex')).toBe(keyHex)
  })
})

describe('Legacy long passwords (pre-normalization credentials)', () => {
  it('unlocks credentials created with a raw >72-byte password and migrates them', async () => {
    const longPwd = 'correct horse battery staple '.repeat(4) // 116 bytes
    const dbKey = nodeCrypto.randomBytes(32)
    // Build credentials exactly as v1.1.6 did: bcrypt + PBKDF2 over the RAW password
    const salt = nodeCrypto.randomBytes(32)
    const wrapKey = nodeCrypto.pbkdf2Sync(longPwd, salt, 600_000, 32, 'sha256')
    const iv = nodeCrypto.randomBytes(12)
    const cipher = nodeCrypto.createCipheriv('aes-256-gcm', wrapKey, iv)
    const ct = Buffer.concat([cipher.update(dbKey.toString('hex'), 'utf8'), cipher.final()])
    mockStoreData.set('password_hash', await bcrypt.hash(longPwd, 4))
    mockStoreData.set('salt_password', salt.toString('hex'))
    mockStoreData.set('wrapped_db_key_password', [iv.toString('hex'), cipher.getAuthTag().toString('hex'), ct.toString('hex')].join(':'))

    await verifyAndUnlock(longPwd)
    expect(getDbKey().toString('hex')).toBe(dbKey.toString('hex'))

    expect(mockStoreData.get('salt_password')).toBe(salt.toString('hex'))
    settleUnlockedKey()
    // Migrated: the salt changed and the same password still unlocks
    expect(mockStoreData.get('salt_password')).not.toBe(salt.toString('hex'))
    lockApp()
    await verifyAndUnlock(longPwd)
    expect(getDbKey().toString('hex')).toBe(dbKey.toString('hex'))
  })
})

describe('Recovery-key changes require the current password', () => {
  const PWD = 'MyStr0ngP@ssword!'

  it('allows generating right after setup without re-entering the password', async () => {
    await setupPassword(PWD, '', '/tmp/x.db')
    await expect(generateRecoveryKey()).resolves.toMatch(/^[A-Z0-9]{4}(-[A-Z0-9]{4}){6}$/)
  })

  it('requires the password after a normal unlock', async () => {
    await setupPassword(PWD, '', '/tmp/x.db')
    lockApp()
    await verifyAndUnlock(PWD)
    await expect(generateRecoveryKey()).rejects.toThrow('Enter your current password')
    await expect(generateRecoveryKey('wrong-password')).rejects.toThrow('Incorrect password')
    await expect(generateRecoveryKey(PWD)).resolves.toMatch(/^[A-Z0-9]{4}-/)
    await expect(revokeRecoveryKey()).rejects.toThrow('Enter your current password')
    await revokeRecoveryKey(PWD)
    expect(hasRecoveryKey()).toBe(false)
  })

  it('the setup grace covers only the setup step, not the rest of the session (A24-10)', async () => {
    const start = Date.now()
    const now = vi.spyOn(Date, 'now').mockReturnValue(start)
    try {
      await setupPassword(PWD, '', '/tmp/x.db')
      now.mockReturnValue(start + SETUP_GRACE_MS - 1000)
      await expect(generateRecoveryKey()).resolves.toMatch(/^[A-Z0-9]{4}-/)
      now.mockReturnValue(start + SETUP_GRACE_MS + 1000)
      await expect(generateRecoveryKey()).rejects.toThrow('Enter your current password')
      await expect(revokeRecoveryKey()).rejects.toThrow('Enter your current password')
      expect(hasRecoveryKey()).toBe(true)
      await expect(generateRecoveryKey(PWD)).resolves.toMatch(/^[A-Z0-9]{4}-/)
    } finally {
      now.mockRestore()
    }
  })

  it('the recovery grace ends once the new password is set (A24-10)', async () => {
    await setupPassword(PWD, '', '/tmp/x.db')
    const rk = await generateRecoveryKey()
    lockApp()
    await verifyAndUnlockRecovery(rk)
    await resetPasswordAfterRecovery('Another-Pass-1', '')
    await expect(revokeRecoveryKey()).rejects.toThrow('Enter your current password')
    await expect(resetPasswordAfterRecovery('Third-Pass-123', '')).rejects.toThrow('recovery key')
    await expect(generateRecoveryKey('Another-Pass-1')).resolves.toMatch(/^[A-Z0-9]{4}-/)
  })

  it('only allows password reset after a recovery-key unlock', async () => {
    await setupPassword(PWD, '', '/tmp/x.db')
    const rk = await generateRecoveryKey()
    lockApp()
    await verifyAndUnlock(PWD)
    await expect(resetPasswordAfterRecovery('Another-Pass-1', '')).rejects.toThrow('recovery key')
    lockApp()
    await verifyAndUnlockRecovery(rk)
    await resetPasswordAfterRecovery('Another-Pass-1', '')
    lockApp()
    await expect(verifyAndUnlock('Another-Pass-1')).resolves.toHaveProperty('failedAttempts')
  })
})

describe('Portable key envelope (restore on a new computer)', () => {
  const PWD = 'MyStr0ngP@ssword!'

  it('unwraps with the password or the recovery key, and rejects anything else', async () => {
    await setupPassword(PWD, '', '/tmp/x.db')
    const keyHex = getDbKey().toString('hex')
    const rk = await generateRecoveryKey()
    const env = getKeyEnvelope()
    expect(isValidKeyEnvelope(env)).toBe(true)
    lockApp()
    expect((await unwrapKeyEnvelope(env!, PWD)).toString('hex')).toBe(keyHex)
    // Recovery key typed lowercase without dashes still works
    expect((await unwrapKeyEnvelope(env!, rk.replace(/-/g, '').toLowerCase())).toString('hex')).toBe(keyHex)
    await expect(unwrapKeyEnvelope(env!, 'not-the-password')).rejects.toThrow('Incorrect password or recovery key')
  })

  it('adopting a restored key on a fresh install keeps the old recovery key working', async () => {
    await setupPassword(PWD, '', '/tmp/x.db')
    const keyHex = getDbKey().toString('hex')
    const rk = await generateRecoveryKey()
    const env = getKeyEnvelope()!
    const recovered = await unwrapKeyEnvelope(env, PWD)

    // New computer: nothing stored
    lockApp()
    mockStoreData.clear()
    await adoptRestoredDbKey(recovered, env, 'New-Computer-Pass', 'hint', '/tmp/new.db')
    expect(getDbKey().toString('hex')).toBe(keyHex)

    lockApp()
    await verifyAndUnlock('New-Computer-Pass')
    expect(getDbKey().toString('hex')).toBe(keyHex)
    lockApp()
    await verifyAndUnlockRecovery(rk)
    expect(getDbKey().toString('hex')).toBe(keyHex)
  })

  it('rejects malformed envelopes', () => {
    expect(isValidKeyEnvelope(null)).toBe(false)
    expect(isValidKeyEnvelope({ v: 2 })).toBe(false)
    expect(isValidKeyEnvelope({ v: 1, salt_password: 'zz', wrapped_db_key_password: 'x' })).toBe(false)
  })
})

describe('In-memory key copies are wiped when replaced (AUDIT-098)', () => {
  const PWD = 'MyStr0ngP@ssword!'
  const zeroed = (b: Buffer) => b.every(x => x === 0)

  it('zeroes the old key Buffer on every replacement and on lock, and keeps working with the new one', async () => {
    await setupPassword(PWD, '', '/tmp/x.db')
    const keyHex = getDbKey().toString('hex')
    const env = getKeyEnvelope()
    expect(env).not.toBeNull()
    if (!env) return

    // A password change verifies the current key without replacing the live session
    const first = getDbKey()
    await changePassword(PWD, 'Changed-Pass-123', '')
    const second = getDbKey()
    expect(second).toBe(first)
    expect(second.toString('hex')).toBe(keyHex)

    // A full unlock replaces and zeroes the old buffer
    await verifyAndUnlock('Changed-Pass-123')
    expect(zeroed(second)).toBe(true)
    const third = getDbKey()
    expect(third.toString('hex')).toBe(keyHex)

    // Restoring another backup while unlocked swaps in that key
    const recovered = await unwrapKeyEnvelope(env, PWD)
    await adoptRestoredDbKey(recovered, env, 'Restored-Pass-123', '', '/tmp/x.db')
    expect(zeroed(third)).toBe(true)
    const fourth = getDbKey()
    expect(fourth.toString('hex')).toBe(keyHex)
    // The caller's own copy isn't the live one, so it isn't wiped behind their back
    expect(recovered.toString('hex')).toBe(keyHex)

    lockApp()
    expect(zeroed(fourth)).toBe(true)
    expect(() => getDbKey()).toThrow('Database is locked')
  })
})

describe('Failed-attempt notice', () => {
  it('reports wrong attempts since the last unlock, then resets', async () => {
    const PWD = 'MyStr0ngP@ssword!'
    await setupPassword(PWD, '', '/tmp/x.db')
    lockApp()
    await expect(verifyAndUnlock('wrong-password-1')).rejects.toThrow('Incorrect password')
    await expect(verifyAndUnlock('wrong-password-2')).rejects.toThrow('Incorrect password')
    expect(await verifyAndUnlock(PWD)).toEqual({ failedAttempts: 2 })
    lockApp()
    expect(await verifyAndUnlock(PWD)).toEqual({ failedAttempts: 0 })
  })
})

describe('New-password rules', () => {
  it('rejects short and common passwords when setting one', async () => {
    await expect(setupPassword('short-pass', '', '/tmp/x.db')).rejects.toThrow('at least 12')
    await expect(setupPassword('password1234', '', '/tmp/x.db')).rejects.toThrow('too common')
  })
})

describe('Memory-hard scrypt KDF & PBKDF2 backwards compatibility', () => {
  function legacyPbkdf2Wrap(rawKeyHex: string, passphrase: string, salt: Buffer): string {
    const wrapKey = nodeCrypto.pbkdf2Sync(passphrase, salt, 600_000, 32, 'sha256')
    const iv = nodeCrypto.randomBytes(12)
    const cipher = nodeCrypto.createCipheriv('aes-256-gcm', wrapKey, iv)
    const ct = Buffer.concat([cipher.update(rawKeyHex, 'utf8'), cipher.final()])
    return [iv.toString('hex'), cipher.getAuthTag().toString('hex'), ct.toString('hex')].join(':')
  }

  it('wraps new password and recovery keys with memory-hard scrypt (s1:)', async () => {
    const pwd = 'Scrypt-Vault-Password-1!'
    await setupPassword(pwd, '', '/tmp/x.db')
    const rk = await generateRecoveryKey()
    const env = getKeyEnvelope()!
    expect(isScryptWrapped(env.wrapped_db_key_password)).toBe(true)
    expect(isScryptWrapped(env.wrapped_db_key_recovery!)).toBe(true)
    expect(isValidKeyEnvelope(env)).toBe(true)

    const keyHex = getDbKey().toString('hex')
    lockApp()
    expect((await unwrapKeyEnvelope(env, pwd)).toString('hex')).toBe(keyHex)
    expect((await unwrapKeyEnvelope(env, rk)).toString('hex')).toBe(keyHex)
  })

  it('keeps the database locked if the computer sleeps during a legacy credential upgrade', async () => {
    const pwd = 'Legacy-PBKDF2-Pass-123!'
    const salt = nodeCrypto.randomBytes(32)
    const wrapped = legacyPbkdf2Wrap(nodeCrypto.randomBytes(32).toString('hex'), pwd, salt)
    mockStoreData.set('password_hash', await bcrypt.hash(pwd, 4))
    mockStoreData.set('salt_password', salt.toString('hex'))
    mockStoreData.set('wrapped_db_key_password', wrapped)
    const spy = vi.spyOn(bcrypt, 'hash').mockImplementationOnce(async () => {
      expect(() => getDbKey()).toThrow(/locked/)
      lockApp()
      return bcrypt.hashSync(pwd, 4)
    })
    try {
      await expect(verifyAndUnlock(pwd)).rejects.toThrow(/locked/)
    } finally { spy.mockRestore() }
    expect(mockStoreData.get('wrapped_db_key_password')).toBe(wrapped)
    expect(() => getDbKey()).toThrow(/locked/)
  })

  it('unlocks legacy PBKDF2-600k credentials, upgrades password slot to scrypt, and keeps legacy PBKDF2 recovery key working', async () => {
    const pwd = 'Legacy-PBKDF2-Pass-123!'
    const rk = 'ABCD-EFGH-JKMN-PQRS-TUVW-XYZ2-3456'
    const dbKeyHex = nodeCrypto.randomBytes(32).toString('hex')
    const saltPwd = nodeCrypto.randomBytes(32)
    const saltRec = nodeCrypto.randomBytes(32)

    mockStoreData.set('password_hash', await bcrypt.hash(pwd, 4))
    mockStoreData.set('password_hint', 'legacy hint')
    mockStoreData.set('salt_password', saltPwd.toString('hex'))
    mockStoreData.set('wrapped_db_key_password', legacyPbkdf2Wrap(dbKeyHex, pwd, saltPwd))
    mockStoreData.set('recovery_key_hash', await bcrypt.hash(rk, 4))
    mockStoreData.set('salt_recovery', saltRec.toString('hex'))
    mockStoreData.set('wrapped_db_key_recovery', legacyPbkdf2Wrap(dbKeyHex, rk, saltRec))

    expect(isScryptWrapped(mockStoreData.get('wrapped_db_key_password') as string)).toBe(false)

    // Unlocking legacy PBKDF2 password upgrades password slot to scrypt transparently
    await verifyAndUnlock(pwd)
    expect(getDbKey().toString('hex')).toBe(dbKeyHex)
    expect(isScryptWrapped(mockStoreData.get('wrapped_db_key_password') as string)).toBe(false)
    settleUnlockedKey()
    expect(isScryptWrapped(mockStoreData.get('wrapped_db_key_password') as string)).toBe(true)
    // Printed recovery key slot stays legacy PBKDF2 and continues working seamlessly
    expect(isScryptWrapped(mockStoreData.get('wrapped_db_key_recovery') as string)).toBe(false)

    const mixedEnv = getKeyEnvelope()!
    expect(isValidKeyEnvelope(mixedEnv)).toBe(true)
    lockApp()

    // Both upgraded scrypt password and legacy PBKDF2 recovery key unlock locally and from backup envelope
    await verifyAndUnlock(pwd)
    expect(getDbKey().toString('hex')).toBe(dbKeyHex)
    lockApp()
    await verifyAndUnlockRecovery(rk)
    expect(getDbKey().toString('hex')).toBe(dbKeyHex)
    lockApp()
    expect((await unwrapKeyEnvelope(mixedEnv, pwd)).toString('hex')).toBe(dbKeyHex)
    expect((await unwrapKeyEnvelope(mixedEnv, rk)).toString('hex')).toBe(dbKeyHex)
  })

  it('reports a newer pending sign-in without counting the matching password as incorrect', async () => {
    const pwd = 'Newer-pending-sign-in!'
    await setupPassword(pwd, '', '/tmp/x.db')
    lockApp()
    mockStoreData.set('pending_password_hash', mockStoreData.get('password_hash'))
    mockStoreData.set('pending_salt_password', mockStoreData.get('salt_password'))
    mockStoreData.set('pending_wrapped_db_key_password', 's2:future-format')
    mockStoreData.delete('password_hash')
    await expect(verifyAndUnlock(pwd)).rejects.toThrow(NEWER_SIGN_IN)
    expect(mockStoreData.get('failed_attempts') ?? 0).toBe(0)
    expect(() => getDbKey()).toThrow('locked')
  })

  it('tells a format from a newer Pulse apart from a wrong password', async () => {
    const pwd = 'Newer-Format-Pass-123!'
    await setupPassword(pwd, '', '/tmp/x.db')
    const env = getKeyEnvelope()!
    // What this version writes is its own format
    expect(env.v).toBe(1)
    expect(isNewerKeyEnvelope(env)).toBe(false)
    expect(isNewerKeyEnvelope({ v: 1, salt_password: env.salt_password, wrapped_db_key_password: 'aa:bb:cc' })).toBe(false)
    // A later envelope version, or a later slot format, is "newer", not "damaged"
    expect(isNewerKeyEnvelope({ ...env, v: 2 })).toBe(true)
    expect(isNewerKeyEnvelope({ ...env, wrapped_db_key_password: `s2:${env.wrapped_db_key_password.slice(3)}` })).toBe(true)
    expect(isNewerKeyEnvelope({ ...env, wrapped_db_key_recovery: 's10:aa:bb:cc' })).toBe(true)
    expect(isNewerKeyEnvelope(null)).toBe(false)

    // This computer's sign-in rewritten by a newer Pulse: the right password says so, and isn't counted as wrong
    lockApp()
    mockStoreData.set('wrapped_db_key_password', `s2:${(mockStoreData.get('wrapped_db_key_password') as string).slice(3)}`)
    await expect(verifyAndUnlock(pwd)).rejects.toThrow(NEWER_SIGN_IN)
    await expect(verifyAndUnlock('not-the-password')).rejects.toThrow('Incorrect password')
  })
})


