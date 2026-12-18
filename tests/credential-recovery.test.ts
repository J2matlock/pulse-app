/** Real electron-store, password / recovery slots and an encrypted practice database. */
import { describe, expect, it, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import BetterSqlite3 from 'better-sqlite3-multiple-ciphers'
import { applyCipherSettings } from '../src/main/cipher-settings'

const state = vi.hoisted(() => ({ dir: '', failSnapshot: false, failRetire: false, shortWrite: 0, failPublish: false }))
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => state.dir, getVersion: () => '0.0.0' },
  safeStorage: { isEncryptionAvailable: () => false },
  clipboard: { clear: () => {} },
}))
vi.mock('../src/main/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('fs', async importOriginal => {
  const fs = await importOriginal<typeof import('fs')>()
  return {
    ...fs,
    writeFileSync(...args: Parameters<typeof fs.writeFileSync>) {
      const [fd, bytes] = args
      if (state.shortWrite > 0 && typeof fd === 'number' && Buffer.isBuffer(bytes) && --state.shortWrite === 0) {
        // Simulate a device reporting a successful, partial write.
        return fs.writeFileSync(fd, bytes.subarray(0, Math.floor(bytes.length / 2)))
      }
      return fs.writeFileSync(...args)
    },
    renameSync(from: string, to: string) {
      if (state.failPublish && to.endsWith('pulse-secure.json')) throw new Error('Cannot publish')
      if (state.failRetire && from.endsWith('pulse-secure.backup.json')) throw new Error('Could not retire existing credentials')
      if (state.failSnapshot && to.endsWith('pulse-secure.backup.json')) throw new Error('Storage unavailable')
      return fs.renameSync(from, to)
    },
  }
})

const password = 'Invented-sign-in-1234'
const primary = 'pulse-secure.json'
const backup = 'pulse-secure.backup.json'
const path = (name: string) => join(state.dir, name)
let original: Buffer
let encrypted: Buffer
let recovery: string
const folders: string[] = []

async function start() {
  vi.resetModules()
  return import('../src/main/auth')
}
function newFolder() {
  state.dir = mkdtempSync(join(tmpdir(), 'pulse-recover-slot-'))
  vi.stubEnv('PULSE_DATA_DIR', state.dir)
  folders.push(state.dir)
}
function open(key: Buffer) {
  const db = new BetterSqlite3(path('pulse.db'))
  applyCipherSettings(db)
  db.pragma(`key='${key.toString('hex')}'`)
  return db
}

beforeAll(async () => {
  newFolder()
  const auth = await start()
  expect(auth.isPasswordSetup()).toBe(false)
  expect(auth.areCredentialsUnreadable()).toBe(false)
  await auth.setupPassword(password, '', path('pulse.db'))
  recovery = await auth.generateRecoveryKey(password)
  const db = open(auth.getDbKey())
  try { db.exec("CREATE TABLE saved(t TEXT); INSERT INTO saved VALUES('Practice file')") } finally { db.close() }
  auth.settleUnlockedKey()
  auth.lockApp()
  original = readFileSync(path(primary))
  encrypted = readFileSync(path('pulse.db'))
  expect(readFileSync(path(backup))).toEqual(original)
  if (process.platform !== 'win32') expect(statSync(path(backup)).mode & 0o777).toBe(0o600)
})
beforeEach(() => {
  newFolder()
  writeFileSync(path('pulse.db'), encrypted)
  writeFileSync(path(backup), original)
})
afterEach(() => { state.failSnapshot = false; state.failRetire = false; state.shortWrite = 0; state.failPublish = false })
afterAll(() => {
  vi.unstubAllEnvs()
  for (const dir of folders) rmSync(dir, { recursive: true, force: true })
})

describe('the local credential snapshot', () => {
  it.each([null, '{}', '{"partial":'])('preserves existing work when the main sign-in is %j', async damaged => {
    if (damaged !== null) writeFileSync(path(primary), damaged)
    const auth = await start()
    expect(auth.isPasswordSetup()).toBe(true)
    expect(auth.isUnlocked()).toBe(false)
    expect(auth.areCredentialsUnreadable()).toBe(false)
    if (damaged !== null) {
      const saved = readdirSync(state.dir).find(n => n.startsWith('pulse-secure.corrupt-'))
      expect(readFileSync(path(saved!), 'utf8')).toBe(damaged)
    }
    expect(readFileSync(path(backup))).toEqual(original)
    await expect(auth.verifyAndUnlock('Wrong-password-1234')).rejects.toThrow()
    expect(auth.isUnlocked()).toBe(false)
    if (damaged === '{}') await auth.verifyAndUnlockRecovery(recovery)
    else await auth.verifyAndUnlock(password)
    const db = open(auth.getDbKey())
    try { expect(db.prepare('SELECT t FROM saved').get()).toEqual({ t: 'Practice file' }) } finally { db.close(); auth.lockApp() }
  })

  it.each([null, '{}', '{"partial":'])('requires recovery if the local copy is %j too', async damaged => {
    if (damaged === null) unlinkSync(path(backup))
    else writeFileSync(path(backup), damaged)
    const auth = await start()
    expect(auth.isPasswordSetup()).toBe(false)
    expect(auth.areCredentialsUnreadable()).toBe(true)
    expect(readFileSync(path('pulse.db'))).toEqual(encrypted)
    if (damaged !== null) expect(readFileSync(path(backup), 'utf8')).toBe(damaged)
  })

  it('ignores a leftover snapshot without a workspace', async () => {
    unlinkSync(path('pulse.db'))
    const auth = await start()
    expect(auth.isPasswordSetup()).toBe(false)
    expect(auth.areCredentialsUnreadable()).toBe(false)
  })

  it('never revives a backup without a database even if the primary is broken JSON', async () => {
    unlinkSync(path('pulse.db'))
    writeFileSync(path(primary), '{"broken"')
    const auth = await start()
    expect(auth.isPasswordSetup()).toBe(false)
    expect(auth.areCredentialsUnreadable()).toBe(false)
    expect(readFileSync(path(backup))).toEqual(original)
  })

  it.each(['pulse.db-wal', 'pulse.db-journal', 'pulse-moved-for-restore-20261218-000000.db'])('recognizes an interrupted workspace from %s', async sidecar => {
    unlinkSync(path('pulse.db'))
    unlinkSync(path(backup))
    writeFileSync(path(sidecar), 'an existing workspace')
    const auth = await start()
    expect(auth.areCredentialsUnreadable()).toBe(true)
    expect(auth.workspaceCreationPending()).toBe(false)
    expect(readFileSync(path(sidecar), 'utf8')).toBe('an existing workspace')
  })

  it.each([{ password_hash: 'partial' }, { salt_password: 'ab'.repeat(32) }, { wrapped_db_key_password: 42 },
    { pending_password_hash: true }, { salt_recovery: 5 }, { db_path: 'a different folder' }])('preserves a partial primary without reviving an older sign-in (%j)', async partial => {
    writeFileSync(path(primary), JSON.stringify(partial))
    const auth = await start()
    expect(auth.areCredentialsUnreadable()).toBe(true)
    expect(readFileSync(path(primary), 'utf8')).toBe(JSON.stringify(partial))
    expect(readFileSync(path(backup))).toEqual(original)
  })

  it.each(['password_hash', 'salt_password', 'wrapped_db_key_password', 'salt_recovery'])('a fallback missing %s cannot become primary', async field => {
    const values = JSON.parse(original.toString())
    delete values[field]
    writeFileSync(path(backup), JSON.stringify(values))
    const auth = await start()
    expect(auth.isPasswordSetup()).toBe(false)
    expect(auth.areCredentialsUnreadable()).toBe(true)
  })

  it('keeps the recovery option available when the password slot is incomplete', async () => {
    const values = JSON.parse(original.toString())
    delete values.password_hash
    writeFileSync(path(primary), JSON.stringify(values))
    const auth = await start()
    expect(auth.isPasswordSetup()).toBe(true)
    expect(auth.areCredentialsUnreadable()).toBe(false)
    expect(auth.hasRecoveryKey()).toBe(true)
    await expect(auth.verifyAndUnlock(password)).rejects.toThrow(/Use your recovery key/)
    await auth.verifyAndUnlockRecovery(recovery)
    const db = open(auth.getDbKey())
    try {
      expect(db.prepare('SELECT t FROM saved').get()).toEqual({ t: 'Practice file' })
      auth.settleUnlockedKey()
      await auth.resetPasswordAfterRecovery('Restored-sign-in-789', '')
    } finally { db.close(); auth.lockApp() }
    expect(readFileSync(path(backup))).toEqual(readFileSync(path(primary)))
    await auth.verifyAndUnlock('Restored-sign-in-789')
    auth.lockApp()
  })

  it('refreshes an absent fallback only once the key has opened the database', async () => {
    writeFileSync(path(primary), original)
    unlinkSync(path(backup))
    const auth = await start()
    await auth.verifyAndUnlock(password)
    expect(readdirSync(state.dir)).not.toContain(backup)
    const db = open(auth.getDbKey())
    try {
      expect(db.prepare('SELECT t FROM saved').get()).toEqual({ t: 'Practice file' })
      auth.settleUnlockedKey()
      expect(readFileSync(path(backup))).toEqual(readFileSync(path(primary)))
    } finally { db.close(); auth.lockApp() }
  })

  it.each(['short', 'publish'])('does not begin re-encryption if the pending slot is not durable (%s)', async failure => {
    writeFileSync(path(primary), original)
    const auth = await start()
    await auth.verifyAndUnlock(password)
    if (failure === 'short') state.shortWrite = 1
    else state.failPublish = true
    await expect(auth.beginKeySwitch(Buffer.alloc(32, 1), 'New-sign-in-9876', '')).rejects.toThrow(/complete sign-in|Cannot publish/)
    expect(auth.hasPendingKeySwitch()).toBe(false)
    expect(readFileSync(path(primary))).toEqual(original)
    expect(readFileSync(path(backup))).toEqual(original)
    expect(readdirSync(state.dir).some(n => n.startsWith('pulse-secure.snapshot-'))).toBe(false)
    auth.lockApp()
    state.failPublish = false
    const next = await start()
    await next.verifyAndUnlock(password)
    const db = open(next.getDbKey())
    try { expect(db.prepare('SELECT t FROM saved').get()).toEqual({ t: 'Practice file' }) } finally { db.close(); next.lockApp() }
  })

  it('keeps every key intact on a short metadata write', async () => {
    writeFileSync(path(primary), original)
    const auth = await start()
    state.shortWrite = 1
    expect(() => auth.setStoredDbPath(path('pulse.db'))).toThrow(/complete sign-in/)
    expect(readFileSync(path(primary))).toEqual(original)
    expect(readFileSync(path(backup))).toEqual(original)
  })

  it('does not publish an incomplete backup or revive the revoked recovery key', async () => {
    writeFileSync(path(primary), original)
    const auth = await start()
    await auth.verifyAndUnlock(password)
    state.shortWrite = 2
    await auth.revokeRecoveryKey(password)
    expect(readFileSync(path(primary), 'utf8')).not.toContain('recovery_key_hash')
    expect(readdirSync(state.dir)).not.toContain(backup)
    expect(readdirSync(state.dir).some(n => n.startsWith('pulse-secure.snapshot-'))).toBe(false)
    auth.lockApp()
    const next = await start()
    await expect(next.verifyAndUnlockRecovery(recovery)).rejects.toThrow()
    await next.verifyAndUnlock(password)
    next.settleUnlockedKey()
    expect(readFileSync(path(primary))).toEqual(readFileSync(path(backup)))
    next.lockApp()
  })

  it('a blocked fallback retirement refuses to change the current sign-in', async () => {
    writeFileSync(path(primary), original)
    const auth = await start()
    await auth.verifyAndUnlock(password)
    state.failRetire = true
    await expect(auth.revokeRecoveryKey(password)).rejects.toThrow('Could not retire')
    auth.lockApp()
    expect(readFileSync(path(primary))).toEqual(original)
    expect(readFileSync(path(backup))).toEqual(original)
    await auth.verifyAndUnlockRecovery(recovery)
    auth.lockApp()
  })

  it('does not fall back to an older sign-in after a failed snapshot replacement', async () => {
    writeFileSync(path(primary), original)
    const auth = await start()
    await auth.verifyAndUnlock(password)
    state.failSnapshot = true
    await auth.changePassword(password, 'Current-sign-in-9876', '')
    auth.lockApp()
    const files = readdirSync(state.dir)
    expect(files).not.toContain(backup)
    expect(files.some(n => n.startsWith('pulse-secure.snapshot-'))).toBe(false)
    expect(readFileSync(path(files.find(n => n.startsWith('pulse-secure.corrupt-'))!))).toEqual(original)
    unlinkSync(path(primary))
    const next = await start()
    expect(next.isPasswordSetup()).toBe(false)
    expect(next.areCredentialsUnreadable()).toBe(true)
  })
})
