/**
 * The day the computer dies (6d): a copy from the second place is taken to a
 * fresh install (a new data folder, no stored keys) and opened with the
 * password, and again with the recovery key. "Test my backup" proves the
 * same thing with nothing from this install. Real auth.ts, backup.ts and
 * SQLCipher; only Electron, electron-store and the database module's paths
 * are stand-ins.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readdirSync, rmSync, copyFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const state = vi.hoisted(() => {
  // auth.ts creates its data dir at import time, so this must exist before imports run
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs'), os = require('os'), path = require('path')
  return { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-sp-newinstall-')) as string, stores: new Map<string, Map<string, unknown>>() }
})

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => state.dir, getVersion: () => '9.9.9' },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
  dialog: { showMessageBoxSync: () => 0 },
  clipboard: { clear: () => {} },
}))
vi.mock('electron-store', () => ({
  default: class {
    private data: Map<string, unknown>
    path = undefined
    constructor(opts?: { name?: string }) {
      const name = opts?.name ?? 'config'
      if (!state.stores.has(name)) state.stores.set(name, new Map())
      this.data = state.stores.get(name)!
    }
    get(k: string, d?: unknown) { return this.data.has(k) ? this.data.get(k) : d }
    set(k: string | Record<string, unknown>, v?: unknown) {
      if (typeof k === 'object') for (const [key, val] of Object.entries(k)) this.data.set(key, val)
      else this.data.set(k, v)
    }
    get store() { return Object.fromEntries(this.data) }
    has(k: string) { return this.data.has(k) }
    delete(k: string) { this.data.delete(k) }
    clear() { this.data.clear() }
    set store(v: Record<string, unknown>) { this.clear(); this.set(v) }
  },
}))
vi.mock('../src/main/database', () => ({
  getPortableDataDir: () => state.dir,
  resolveDatabasePath: () => join(state.dir, 'pulse.db'),
  latestSchemaVersion: () => LATEST_SCHEMA,
  setEncryptionKey: (db: { pragma: (s: string) => unknown }, hex: string) => {
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('Invalid database key format')
    db.pragma(`key='${hex}'`)
  },
  registerCloseHook: () => {},
}))
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

// eslint-disable-next-line @typescript-eslint/no-require-imports
const BetterSqlite3 = require('better-sqlite3-multiple-ciphers')
import { setupPassword, generateRecoveryKey, getDbKey, lockApp, isPasswordSetup } from '../src/main/auth'
import { allMigrations, seedGrid } from './helpers'
import { createProdFormatDb } from './backupTestUtils'
import { restoreBackupOnNewInstall, setSecondPlaceConfig, runAutoBackup } from '../src/main/backup'
import { copyToSecondPlace, testSecondPlace, COPY_NAME } from '../src/main/backup-second-place'

const LATEST_SCHEMA = allMigrations[allMigrations.length - 1]?.version ?? 0
const PWD = 'Long-Old-Computer-Pass-1'

function openWithKey(path: string, hex: string) {
  const db = new BetterSqlite3(path)
  db.pragma(`cipher='sqlcipher'`)
  db.pragma(`key='${hex}'`)
  return db
}

/** The old computer: a password, a recovery key, a record, and a copy in the second place (a "USB stick" folder) */
async function oldComputerWithCopy(): Promise<{ copy: string; recoveryKey: string; keyHex: string }> {
  const dbPath = join(state.dir, 'pulse.db')
  await setupPassword(PWD, '', dbPath)
  const recoveryKey = await generateRecoveryKey()
  const keyHex = getDbKey().toString('hex')
  const db = createProdFormatDb(dbPath, { hexKey: keyHex })
  const { rowIds, columnIds } = seedGrid(db, { rowCount: 1, columnCount: 1 })
  db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowIds[0], columnIds[0], 'Ada Byron')
  db.pragma('wal_checkpoint(TRUNCATE)')
  db.close()
  const usb = join(state.dir, 'usb', 'Backups')
  mkdirSync(usb, { recursive: true })
  setSecondPlaceConfig({ dir: usb })
  // An automatic backup too: it must not be what reaches the second place
  await runAutoBackup()
  const after = await copyToSecondPlace()
  expect(after.lastError).toBeNull()
  const files = readdirSync(usb)
  expect(files).toHaveLength(1)
  expect(files[0]).toMatch(COPY_NAME)
  return { copy: join(usb, files[0]!), recoveryKey, keyHex }
}

/** The new computer: nothing of the old one but the copy */
function freshInstall(copy: string): string {
  lockApp()
  for (const m of state.stores.values()) m.clear()
  const carried = join(tmpdir(), `carried-${Date.now()}-${Math.random().toString(36).slice(2)}.pulse-backup`)
  copyFileSync(copy, carried)
  state.dir = mkdtempSync(join(tmpdir(), 'pulse-sp-newinstall-'))
  expect(isPasswordSetup()).toBe(false)
  return carried
}

function namesIn(dbPath: string, hex: string): string[] {
  const db = openWithKey(dbPath, hex)
  try { return (db.prepare('SELECT value FROM cells').all() as Array<{ value: string }>).map(r => r.value) } finally { db.close() }
}

beforeEach(() => {
  lockApp()
  for (const m of state.stores.values()) m.clear()
  state.dir = mkdtempSync(join(tmpdir(), 'pulse-sp-newinstall-'))
})

describe('a copy from the second place on a new computer', { timeout: 120_000 }, () => {
  it('opens with the password', async () => {
    const { copy, keyHex } = await oldComputerWithCopy()
    const carried = freshInstall(copy)
    await restoreBackupOnNewInstall({ backupPath: carried, secret: PWD, newPassword: 'New-Computer-Pass-22', hint: '' })
    expect(getDbKey().toString('hex')).toBe(keyHex)
    expect(namesIn(join(state.dir, 'pulse.db'), keyHex)).toContain('Ada Byron')
    rmSync(carried, { force: true })
  })

  it('opens with the recovery key', async () => {
    const { copy, recoveryKey, keyHex } = await oldComputerWithCopy()
    const carried = freshInstall(copy)
    await restoreBackupOnNewInstall({ backupPath: carried, secret: recoveryKey, newPassword: 'New-Computer-Pass-22', hint: '' })
    expect(namesIn(join(state.dir, 'pulse.db'), keyHex)).toContain('Ada Byron')
    rmSync(carried, { force: true })
  })

  it('"Test my backup" proves the same, with the password or the recovery key and nothing from this install', async () => {
    const { recoveryKey } = await oldComputerWithCopy()
    const withPassword = await testSecondPlace(PWD)
    expect(withPassword).toMatchObject({ ok: true, error: null, contents: { lists: 1, records: 1 } })
    const withKey = await testSecondPlace(recoveryKey)
    expect(withKey.ok).toBe(true)
    // Locked, with this install's key gone from memory, it still opens: the test doesn't use it
    lockApp()
    expect(() => getDbKey()).toThrow()
    expect((await testSecondPlace(PWD)).ok).toBe(true)
    const wrong = await testSecondPlace('Not-The-Password')
    expect(wrong.ok).toBe(false)
    expect(wrong.error).toMatch(/doesn't open this backup/)
  })
})
