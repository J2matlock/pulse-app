/**
 * Disaster-recovery round trip: a .pulse-backup made on one computer must open
 * on a fresh install using only the old password or recovery key.
 * Uses the real auth.ts + backup.ts with a real SQLCipher database.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, existsSync, rmSync, readdirSync, writeFileSync, copyFileSync, readFileSync, mkdirSync, renameSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const state = vi.hoisted(() => {
  // auth.ts creates its data dir at import time, so this must exist before imports run
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs'), os = require('os'), path = require('path')
  return { failMoveFrom: '', failReplacement: false, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-newinstall-')) as string, stores: new Map<string, Map<string, unknown>>() }
})

vi.mock('fs', async importOriginal => {
  const fs = await importOriginal<typeof import('fs')>()
  return {
    ...fs,
    renameSync(from: string, to: string) {
      if (from === state.failMoveFrom) throw new Error('File in use')
      fs.renameSync(from, to)
    },
  }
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
    set store(v: Record<string, unknown>) {
      if (state.failReplacement) throw new Error('ENOSPC')
      this.clear()
      this.set(v)
    }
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
}))

vi.mock('../src/main/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))

// eslint-disable-next-line @typescript-eslint/no-require-imports
const BetterSqlite3 = require('better-sqlite3-multiple-ciphers')
import { setupPassword, generateRecoveryKey, getDbKey, lockApp, isPasswordSetup, verifyAndUnlock, changePassword, recoveryKeyWasUsed } from '../src/main/auth'
import { allMigrations, seedGrid } from './helpers'
import { createProdFormatDb, PROD_TEST_KEY_HEX, readZip, writeZip } from './backupTestUtils'
import { seedWorkspace } from './seedWorkspace'
import bcrypt from 'bcryptjs'
import { runManualBackup, restoreBackupOnNewInstall, moveAsideExistingDatabase, withBackupDbFile, runScheduledBackupNow, setScheduledConfig, getScheduledConfig, describeBackupError, getBackupHealth, checkAndRunScheduled, runAutoBackupOnLock, setMaxBackupBytesForTests, MAX_BACKUP_BYTES, verifyBackup, restoreOtherPulseBackup, getBackupMadeInfo, LOCKED_DURING_RESTORE, openBackupWithSecret, recoverMissingDatabase, putBackDatabaseARestoreMovedAside } from '../src/main/backup'

function openWithKey(path: string, hex: string) {
  const db = new BetterSqlite3(path)
  db.pragma(`cipher='sqlcipher'`)
  db.pragma(`key='${hex}'`)
  db.pragma('kdf_iter=256000')
  db.pragma('cipher_page_size=4096')
  db.pragma('cipher_hmac_algorithm=HMAC_SHA512')
  db.pragma('cipher_kdf_algorithm=PBKDF2_HMAC_SHA512')
  return db
}

const PWD = 'Old-Computer-Pass-1'

const LATEST_SCHEMA = allMigrations[allMigrations.length - 1]?.version ?? 0

/** A real, fully migrated Pulse database (not a toy schema) holding one record named `person` */
function makeRealDb(dbPath: string, keyHex: string, person: string, schemaVersion?: string): void {
  const db = createProdFormatDb(dbPath, { hexKey: keyHex })
  const { rowIds, columnIds } = seedGrid(db, { rowCount: 1, columnCount: 2 })
  db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowIds[0], columnIds[0], person)
  if (schemaVersion) db.prepare("UPDATE app_meta SET value = ? WHERE key = 'schema_version'").run(schemaVersion)
  db.pragma('wal_checkpoint(TRUNCATE)')
  db.close()
}

/** The record names in the seeded list */
function personNames(db: { prepare: (sql: string) => { all: () => unknown[] } }): string[] {
  return (db.prepare(`SELECT c.value FROM cells c JOIN rows r ON r.id = c.row_id JOIN grids g ON g.id = r.grid_id
    WHERE g.name = 'Test Caseload' ORDER BY c.id`).all() as Array<{ value: string }>).map(r => r.value)
}

async function makeBackupOnOldComputer(schemaVersion?: string): Promise<{ backupPath: string; keyHex: string; recoveryKey: string }> {
  const dbPath = join(state.dir, 'pulse.db')
  await setupPassword(PWD, 'old hint', dbPath)
  const recoveryKey = await generateRecoveryKey()
  const keyHex = getDbKey().toString('hex')
  makeRealDb(dbPath, keyHex, 'Jane Doe', schemaVersion)
  const { destPath } = await runManualBackup(join(state.dir, 'usb', 'caseload'))
  return { backupPath: destPath, keyHex, recoveryKey }
}

function wipeToFreshInstall(): void {
  lockApp()
  for (const m of state.stores.values()) m.clear()
  for (const f of readdirSync(state.dir)) {
    if (f !== 'usb') rmSync(join(state.dir, f), { recursive: true, force: true })
  }
}

beforeEach(() => {
  state.failMoveFrom = ''
  lockApp()
  for (const m of state.stores.values()) m.clear()
  state.dir = mkdtempSync(join(tmpdir(), 'pulse-newinstall-'))
})

afterEach(() => {
  lockApp()
  // A full run would otherwise keep dozens of encrypted workspaces until teardown.
  rmSync(state.dir, { recursive: true, force: true })
})

describe('Moving a workspace during restore', () => {
  it.each(['-wal', '-shm', '-journal'])('reverses every prior move if the %s file is held', suffix => {
    const path = join(state.dir, 'pulse.db')
    const files = ['', '-wal', '-shm', '-journal']
    for (const part of files) writeFileSync(path + part, 'content' + part)
    state.failMoveFrom = path + suffix
    expect(() => moveAsideExistingDatabase(path, 'pulse-moved-for-restore-')).toThrow('File in use')
    for (const part of files) expect(readFileSync(path + part, 'utf8')).toBe('content' + part)
    expect(readdirSync(state.dir).filter(n => n.startsWith('pulse-moved-for-restore-'))).toEqual([])
  })

  it.each(['-wal', '-journal'])('leaves an ambiguous %s beside a missing database untouched', suffix => {
    const path = join(state.dir, 'pulse.db')
    const moved = join(state.dir, 'pulse-moved-for-restore-20261203-101500.db')
    makeRealDb(moved, PROD_TEST_KEY_HEX, 'At the checkpoint')
    writeFileSync(path + suffix, 'recent changes')
    expect(() => recoverMissingDatabase(PROD_TEST_KEY_HEX)).toThrow(/changes/)
    expect(existsSync(path)).toBe(false)
    expect(existsSync(moved)).toBe(true)
    expect(readFileSync(path + suffix, 'utf8')).toBe('recent changes')
  })

  it('keeps an unattached journal separate when a person explicitly restores a backup', async () => {
    const { backupPath } = await makeBackupOnOldComputer()
    wipeToFreshInstall()
    const path = join(state.dir, 'pulse.db')
    writeFileSync(path + '-wal', 'recent changes')
    await restoreBackupOnNewInstall({ backupPath, secret: PWD, newPassword: 'New-Computer-Pass', hint: '' })
    const orphan = readdirSync(state.dir).find(n => /^pulse-orphaned-.*\.db-wal$/.test(n))!
    expect(readFileSync(join(state.dir, orphan), 'utf8')).toBe('recent changes')
    expect(existsSync(path + '-wal')).toBe(false)
    const db = openWithKey(path, getDbKey().toString('hex'))
    try { expect(personNames(db)).toEqual(['Jane Doe']) } finally { db.close() }
  }, 30_000)

  it('reverses a failed put-back and recovers the last edit from the moved WAL on retry', () => {
    const path = join(state.dir, 'pulse.db')
    const moved = join(state.dir, 'pulse-moved-for-restore-20261203-101500.db')
    const source = join(state.dir, 'source.db')
    const db = createProdFormatDb(source)
    try {
      const { rowIds, columnIds } = seedGrid(db, { rowCount: 1, columnCount: 1 })
      db.pragma('wal_checkpoint(TRUNCATE)')
      db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowIds[0], columnIds[0], 'Newest edit')
      for (const suffix of ['', '-wal']) copyFileSync(source + suffix, moved + suffix)
    } finally { db.close() }
    writeFileSync(path, 'partial restore')
    writeFileSync(path + '-wal', 'different journal')
    state.failMoveFrom = moved
    expect(() => putBackDatabaseARestoreMovedAside(PROD_TEST_KEY_HEX)).toThrow('File in use')
    expect(readFileSync(path, 'utf8')).toBe('partial restore')
    expect(readFileSync(path + '-wal', 'utf8')).toBe('different journal')
    expect(existsSync(moved + '-wal')).toBe(true)
    state.failMoveFrom = ''
    expect(putBackDatabaseARestoreMovedAside(PROD_TEST_KEY_HEX)).toBe(true)
    const restored = openWithKey(path, PROD_TEST_KEY_HEX)
    try { expect(personNames(restored)).toEqual(['Newest edit']) } finally { restored.close() }
    const orphan = readdirSync(state.dir).find(n => n.startsWith('pulse-orphaned-') && n.endsWith('.db'))!
    expect(readFileSync(join(state.dir, orphan + '-wal'), 'utf8')).toBe('different journal')
  })
})

describe('Restore on a new computer', { timeout: 60_000 }, () => {
  it('keeps the last portable backup and reports a failed run if saved credentials are lost', async () => {
    const { backupPath } = await makeBackupOnOldComputer()
    const before = readFileSync(backupPath)
    const secure = state.stores.get('pulse-secure')!
    secure.set('wrapped_db_key_recovery', 's1:truncated')
    await expect(runManualBackup(backupPath)).rejects.toThrow(/sign-in details.*another computer/)
    expect(readFileSync(backupPath).equals(before)).toBe(true)

    secure.delete('wrapped_db_key_password')
    const destinationDir = join(state.dir, 'usb')
    setScheduledConfig({ enabled: true, intervalHours: 24, destinationDir, lastRunISO: null })
    const run = await runScheduledBackupNow()
    expect(run.ran).toBe(false)
    expect(run.error).toMatch(/Automatic local copies need this installation/)
    expect(getScheduledConfig()).toMatchObject({ lastRunISO: null, lastError: run.error })
    expect(readdirSync(destinationDir)).toEqual(['caseload.pulse-backup'])

    wipeToFreshInstall()
    await restoreBackupOnNewInstall({ backupPath, secret: PWD, newPassword: 'New-Computer-Pass', hint: '' })
    const db = openWithKey(join(state.dir, 'pulse.db'), getDbKey().toString('hex'))
    try { expect(personNames(db)).toEqual(['Jane Doe']) } finally { db.close() }
  })

  it('cancels a lock-screen restore if the computer sleeps during verification', async () => {
    const { backupPath } = await makeBackupOnOldComputer()
    wipeToFreshInstall()
    const restoring = restoreBackupOnNewInstall({ backupPath, secret: PWD, newPassword: 'New-Computer-Pass', hint: '' })
    lockApp()
    await expect(restoring).rejects.toThrow(/locked/)
    expect(isPasswordSetup()).toBe(false)
    expect(existsSync(join(state.dir, 'pulse.db'))).toBe(false)
    expect(() => getDbKey()).toThrow(/locked/)
  })
  it('never publishes the database if a fresh install locks during the final password change', async () => {
    const { backupPath } = await makeBackupOnOldComputer()
    wipeToFreshInstall()
    const spy = vi.spyOn(bcrypt, 'hash').mockImplementationOnce(async () => {
      expect(existsSync(join(state.dir, 'pulse.db'))).toBe(false)
      lockApp()
      return bcrypt.hashSync('unused', 4)
    })
    try {
      await expect(restoreBackupOnNewInstall({ backupPath, secret: PWD, newPassword: 'New-Computer-Pass', hint: '' }))
        .rejects.toThrow(/locked/)
    } finally { spy.mockRestore() }
    expect(isPasswordSetup()).toBe(false)
    expect(existsSync(join(state.dir, 'pulse.db'))).toBe(false)
    expect(() => getDbKey()).toThrow(/locked/)
  })

  it('opens a backup with the recovery key and re-protects it with a new password', async () => {
    const { backupPath, keyHex, recoveryKey } = await makeBackupOnOldComputer()
    wipeToFreshInstall()
    expect(isPasswordSetup()).toBe(false)
    await expect(restoreBackupOnNewInstall({ backupPath, secret: recoveryKey, newPassword: 'New-Computer-Pass', hint: recoveryKey.toLowerCase() }))
      .rejects.toThrow(/hint/)

    await restoreBackupOnNewInstall({ backupPath, secret: recoveryKey, newPassword: 'New-Computer-Pass', hint: '' })

    await expect(generateRecoveryKey()).rejects.toThrow(/current password/)
    expect(getDbKey().toString('hex')).toBe(keyHex)
    const db = openWithKey(join(state.dir, 'pulse.db'), keyHex)
    expect(personNames(db)).toEqual(['Jane Doe'])
    db.close()

    lockApp()
    await verifyAndUnlock('New-Computer-Pass')
    expect(getDbKey().toString('hex')).toBe(keyHex)
  })

  it('a recovery key typed to restore counts as used, so Settings suggests a new one; the password does not', async () => {
    const { backupPath, recoveryKey } = await makeBackupOnOldComputer()
    wipeToFreshInstall()
    await restoreBackupOnNewInstall({ backupPath, secret: recoveryKey, newPassword: 'New-Computer-Pass', hint: '' })
    expect(recoveryKeyWasUsed()).toBe(true)

    wipeToFreshInstall()
    await restoreBackupOnNewInstall({ backupPath, secret: PWD, newPassword: 'New-Computer-Pass', hint: '' })
    expect(recoveryKeyWasUsed()).toBe(false)
  })

  it('opens a backup with the old password after its extension was capitalized', async () => {
    const { backupPath: original, keyHex } = await makeBackupOnOldComputer()
    const backupPath = join(state.dir, 'usb', 'Transfer.PULSE-BACKUP')
    renameSync(original, backupPath)
    wipeToFreshInstall()
    await restoreBackupOnNewInstall({ backupPath, secret: PWD, newPassword: 'New-Computer-Pass', hint: '' })
    expect(getDbKey().toString('hex')).toBe(keyHex)
  })

  it('rejects a wrong secret without touching disk state', async () => {
    const { backupPath } = await makeBackupOnOldComputer()
    wipeToFreshInstall()
    await expect(
      restoreBackupOnNewInstall({ backupPath, secret: 'not it', newPassword: 'New-Computer-Pass', hint: '' })
    ).rejects.toThrow('Incorrect password or recovery key')
    expect(existsSync(join(state.dir, 'pulse.db'))).toBe(false)
    expect(isPasswordSetup()).toBe(false)
    expect(readdirSync(state.dir).filter(f => f.startsWith('restore-tmp-'))).toEqual([])
  })

  it('a backup made before a password change still restores with the OLD password (the key is re-wrapped, not changed)', async () => {
    const { backupPath, keyHex } = await makeBackupOnOldComputer()
    await changePassword(PWD, 'Changed-Password-22', '')
    expect(getDbKey().toString('hex')).toBe(keyHex)
    wipeToFreshInstall()

    await expect(restoreBackupOnNewInstall({ backupPath, secret: 'Changed-Password-22', newPassword: 'New-Computer-Pass', hint: '' }))
      .rejects.toThrow('Incorrect password or recovery key')
    expect(existsSync(join(state.dir, 'pulse.db'))).toBe(false)

    await restoreBackupOnNewInstall({ backupPath, secret: PWD, newPassword: 'New-Computer-Pass', hint: '' })
    expect(getDbKey().toString('hex')).toBe(keyHex)
    const db = openWithKey(join(state.dir, 'pulse.db'), keyHex)
    expect(personNames(db)).toEqual(['Jane Doe'])
    db.close()
  })

  it('a backup made after a password change restores with the NEW password, not the old one', async () => {
    const { keyHex } = await makeBackupOnOldComputer()
    await changePassword(PWD, 'Changed-Password-22', '')
    const { destPath: backupPath } = await runManualBackup(join(state.dir, 'usb', 'after-change'))
    wipeToFreshInstall()

    await expect(restoreBackupOnNewInstall({ backupPath, secret: PWD, newPassword: 'New-Computer-Pass', hint: '' }))
      .rejects.toThrow('Incorrect password or recovery key')
    await restoreBackupOnNewInstall({ backupPath, secret: 'Changed-Password-22', newPassword: 'New-Computer-Pass', hint: '' })
    expect(getDbKey().toString('hex')).toBe(keyHex)
  })

  it('moves an existing database aside instead of overwriting it', () => {
    const dbPath = join(state.dir, 'pulse.db')
    writeFileSync(dbPath, 'not empty')
    const moved = moveAsideExistingDatabase(dbPath)
    expect(moved).toMatch(/pulse-orphaned-.*\.db$/)
    expect(existsSync(dbPath)).toBe(false)
    expect(existsSync(moved!)).toBe(true)
  })

  it('can read the database inside a .pulse-backup for previews, then cleans up', async () => {
    const { backupPath, keyHex } = await makeBackupOnOldComputer()
    const count = await withBackupDbFile(backupPath, (dbFile) => {
      const db = openWithKey(dbFile, keyHex)
      try { return personNames(db).length } finally { db.close() }
    })
    expect(count).toBe(1)
    expect(readdirSync(join(state.dir, 'backups')).filter(f => f.startsWith('preview-tmp-'))).toEqual([])
  })
})

describe('Scheduled backup "Run now"', { timeout: 60_000 }, () => {
  it('writes a backup to the chosen folder, records the run, and that backup restores', async () => {
    const { keyHex, recoveryKey } = await makeBackupOnOldComputer()
    const dest = join(state.dir, 'usb', 'scheduled')
    setScheduledConfig({ enabled: true, intervalHours: 24, destinationDir: dest, lastRunISO: null })

    const res = await runScheduledBackupNow()
    expect(res.ran).toBe(true)
    expect(res.destPath).toMatch(/pulse-scheduled-.*\.pulse-backup$/)
    expect(existsSync(res.destPath!)).toBe(true)
    expect(getScheduledConfig().lastRunISO).toBe(res.lastRunISO)
    expect(getScheduledConfig().destinationDir).toBe(dest)

    // A backup made by "Run now" must restore on a new computer too
    const backupPath = res.destPath!
    wipeToFreshInstall()
    await restoreBackupOnNewInstall({ backupPath, secret: recoveryKey, newPassword: 'New-Computer-Pass', hint: '' })
    const db = openWithKey(join(state.dir, 'pulse.db'), keyHex)
    expect(personNames(db)).toEqual(['Jane Doe'])
    db.close()
  })

  it('reports a plain reason when the folder is unavailable, and keeps the last run', async () => {
    await makeBackupOnOldComputer()
    const blocker = join(state.dir, 'not-a-folder')
    writeFileSync(blocker, 'x')
    setScheduledConfig({ enabled: true, intervalHours: 24, destinationDir: join(blocker, 'backups'), lastRunISO: '2026-01-01T00:00:00.000Z' })
    const res = await runScheduledBackupNow()
    expect(res.ran).toBe(false)
    expect(res.error).toMatch(/can't be found|isn't allowed|couldn't be saved/)
    expect(res.error).not.toMatch(/ENOTDIR|EEXIST/)
    expect(getScheduledConfig().lastRunISO).toBe('2026-01-01T00:00:00.000Z')
  })
})

describe('Knowing whether backups are happening', { timeout: 60_000 }, () => {
  it('counts a backup saved outside the Pulse folder as a copy somewhere else', async () => {
    await makeBackupOnOldComputer() // saved under the data folder: doesn't count
    expect(getBackupHealth().lastOffsiteISO).toBeNull()
    const usb = mkdtempSync(join(tmpdir(), 'pulse-usb-'))
    try {
      await runManualBackup(join(usb, 'caseload'))
      expect(getBackupHealth().lastOffsiteISO).not.toBeNull()
    } finally { rmSync(usb, { recursive: true, force: true }) }
  })

  it('records why scheduled backups fail and flags them after two missed runs', async () => {
    await makeBackupOnOldComputer()
    const blocker = join(state.dir, 'not-a-folder')
    writeFileSync(blocker, 'x')
    const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000).toISOString()
    setScheduledConfig({ enabled: true, intervalHours: 24, destinationDir: join(blocker, 'b'), lastRunISO: threeDaysAgo })
    await checkAndRunScheduled()
    const cfg = getScheduledConfig()
    expect(cfg.lastError).toBeTruthy()
    expect(cfg.lastAttemptISO).toBeTruthy()
    expect(cfg.lastRunISO).toBe(threeDaysAgo)
    expect(getBackupHealth().scheduled.overdue).toBe(true)

    // Fixing the folder clears the warning
    setScheduledConfig({ ...getScheduledConfig(), destinationDir: join(state.dir, 'usb', 'ok') })
    await checkAndRunScheduled()
    expect(getScheduledConfig().lastError).toBeNull()
    expect(getBackupHealth().scheduled.overdue).toBe(false)
  })

  it('makes an auto-backup on lock, at most once an hour', async () => {
    await makeBackupOnOldComputer()
    const autoFiles = () => (existsSync(join(state.dir, 'backups')) ? readdirSync(join(state.dir, 'backups')).filter(f => f.startsWith('pulse-auto-')) : [])
    expect(autoFiles()).toHaveLength(0)
    runAutoBackupOnLock()
    expect(autoFiles()).toHaveLength(1)
    runAutoBackupOnLock()
    expect(autoFiles()).toHaveLength(1)
  })
})

describe('Backup size limit', { timeout: 60_000 }, () => {
  afterEach(() => setMaxBackupBytesForTests(null))

  it('allows backups far bigger than the old 200 MB limit', () => {
    expect(MAX_BACKUP_BYTES).toBeGreaterThan(4000 * 1024 * 1024)
  })

  it('refuses to write a backup that restore would reject, and says why', async () => {
    const { backupPath } = await makeBackupOnOldComputer()
    setMaxBackupBytesForTests(1024)
    const dest = join(state.dir, 'usb', 'too-big')
    await expect(runManualBackup(dest)).rejects.toThrow(/more than a backup can hold/)
    expect(existsSync(dest + '.pulse-backup')).toBe(false)
    // And restore applies the same limit
    wipeToFreshInstall()
    await expect(restoreBackupOnNewInstall({ backupPath, secret: PWD, newPassword: 'New-Computer-Pass', hint: '' }))
      .rejects.toThrow(/larger than/)
  })
})

describe('Restoring another Pulse\'s backup from Settings', { timeout: 60_000 }, () => {
  const NEW_PWD = 'New-Computer-Pass-1'

  /** The new computer is already set up, with its own data, when the old backup is picked */
  async function setUpNewComputerWithData(): Promise<string> {
    const dbPath = join(state.dir, 'pulse.db')
    await setupPassword(NEW_PWD, '', dbPath)
    const keyHex = getDbKey().toString('hex')
    makeRealDb(dbPath, keyHex, 'Sam New')
    return keyHex
  }

  it('recognises a backup from another Pulse instead of calling it invalid', async () => {
    const { backupPath } = await makeBackupOnOldComputer()
    wipeToFreshInstall()
    await setUpNewComputerWithData()
    const res = await verifyBackup(backupPath)
    expect(res.valid).toBe(false)
    expect(res.otherPulse).toBe(true)
  })

  it('restores it with the old password, keeps the current data as a safety copy, and both still open', async () => {
    const { backupPath, keyHex: oldKey } = await makeBackupOnOldComputer()
    wipeToFreshInstall()
    const newKey = await setUpNewComputerWithData()

    const { safetyPath } = await restoreOtherPulseBackup({ backupPath, secret: PWD, newPassword: 'Chosen-After-Restore-1', hint: '' })
    expect(getDbKey().toString('hex')).toBe(oldKey)
    const db = openWithKey(join(state.dir, 'pulse.db'), oldKey)
    expect(personNames(db)).toEqual(['Jane Doe'])
    db.close()
    lockApp()
    await verifyAndUnlock('Chosen-After-Restore-1')
    expect(getDbKey().toString('hex')).toBe(oldKey)

    // The safety copy is a normal backup that opens with the password the user had before
    expect(safetyPath).toMatch(/pulse-pre-restore-.*\.pulse-backup$/)
    const safetyCount = await withBackupDbFile(safetyPath, (dbFile) => {
      const s = openWithKey(dbFile, newKey)
      try { return personNames(s).filter(n => n === 'Sam New').length } finally { s.close() }
    })
    expect(safetyCount).toBe(1)
    const usbCopy = join(state.dir, 'usb', 'safety.pulse-backup')
    copyFileSync(safetyPath, usbCopy)
    wipeToFreshInstall()
    await restoreBackupOnNewInstall({ backupPath: usbCopy, secret: NEW_PWD, newPassword: 'Third-Password-123', hint: '' })
    expect(getDbKey().toString('hex')).toBe(newKey)
  })

  it('a recovery key typed to restore another Pulse\'s backup counts as used', async () => {
    const { backupPath, recoveryKey } = await makeBackupOnOldComputer()
    wipeToFreshInstall()
    await setUpNewComputerWithData()
    await restoreOtherPulseBackup({ backupPath, secret: recoveryKey, newPassword: 'Chosen-After-Restore-1', hint: '' })
    expect(recoveryKeyWasUsed()).toBe(true)
  })

  it('keeps the safety copy it just made when older copies are dated a few hours ahead (the clock went back)', async () => {
    const { backupPath } = await makeBackupOnOldComputer()
    wipeToFreshInstall()
    const newKey = await setUpNewComputerWithData()
    const dir = join(state.dir, 'backups')
    mkdirSync(dir, { recursive: true })
    const p = (n: number): string => String(n).padStart(2, '0')
    for (const h of [2, 3, 4]) {
      const d = new Date(Date.now() + h * 60 * 60 * 1000)
      const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
      writeFileSync(join(dir, `pulse-pre-restore-${stamp}.pulse-backup`), 'made before the clock went back')
    }

    const { safetyPath } = await restoreOtherPulseBackup({ backupPath, secret: PWD, newPassword: 'Chosen-After-Restore-1', hint: '' })
    // The copy the success message names is there, and it still opens with the password used before
    expect(existsSync(safetyPath)).toBe(true)
    const names = await withBackupDbFile(safetyPath, (dbFile) => {
      const s = openWithKey(dbFile, newKey)
      try { return personNames(s) } finally { s.close() }
    })
    expect(names).toEqual(['Sam New'])
  })

  it('refuses a damaged migration level before replacing data or credentials', async () => {
    const { backupPath, keyHex } = await makeBackupOnOldComputer('42broken')
    expect(await verifyBackup(backupPath, keyHex)).toMatchObject({ valid: false, otherPulse: false })
    wipeToFreshInstall()
    const key = await setUpNewComputerWithData()
    await expect(restoreOtherPulseBackup({ backupPath, secret: PWD, newPassword: 'Chosen-After-Restore-1', hint: '' }))
      .rejects.toThrow(/malformed/)
    expect(getDbKey().toString('hex')).toBe(key)
    expect(existsSync(join(state.dir, 'backups'))).toBe(false)
  })

  it.each(['missing', 'malformed'])('refuses replacement when the password slot for the safety copy is %s', async (problem) => {
    const { backupPath } = await makeBackupOnOldComputer()
    wipeToFreshInstall()
    const key = await setUpNewComputerWithData()
    const dbPath = join(state.dir, 'pulse.db')
    const before = readFileSync(dbPath)
    const store = state.stores.get('pulse-secure')!
    if (problem === 'missing') store.delete('wrapped_db_key_password')
    else store.set('wrapped_db_key_password', 's1:truncated')
    await expect(restoreOtherPulseBackup({ backupPath, secret: PWD, newPassword: 'Chosen-After-Restore-1', hint: '' }))
      .rejects.toThrow(/Nothing was replaced/)
    expect(getDbKey().toString('hex')).toBe(key)
    expect(readFileSync(dbPath).equals(before)).toBe(true)
  })

  it('keeps the old sign-in and data if the final credential file write fails', async () => {
    const { backupPath } = await makeBackupOnOldComputer()
    wipeToFreshInstall()
    const key = await setUpNewComputerWithData()
    state.failReplacement = true
    try {
      await expect(restoreOtherPulseBackup({ backupPath, secret: PWD, newPassword: 'Chosen-After-Restore-1', hint: '' }))
        .rejects.toThrow(/ENOSPC/)
    } finally { state.failReplacement = false }
    lockApp()
    await verifyAndUnlock(NEW_PWD)
    expect(getDbKey().toString('hex')).toBe(key)
    const db = openWithKey(join(state.dir, 'pulse.db'), key)
    try { expect(personNames(db)).toEqual(['Sam New']) } finally { db.close() }
  })

  it.each(['absent', 'empty'])('recovers an interrupted restore when the live file is %s', async stateOfFile => {
    const key = await setUpNewComputerWithData()
    const dbPath = join(state.dir, 'pulse.db')
    const moved = join(state.dir, 'pulse-moved-for-restore-20261203-101500.db')
    renameSync(dbPath, moved)
    if (stateOfFile === 'empty') writeFileSync(dbPath, '')
    expect(recoverMissingDatabase(key)).toBe(true)
    const db = openWithKey(dbPath, key)
    try { expect(personNames(db)).toEqual(['Sam New']) } finally { db.close() }
    expect(existsSync(moved)).toBe(false)
  })

  it('a backup whose key format comes from a newer Pulse says so, not "damaged" or "wrong password"', async () => {
    const { backupPath } = await makeBackupOnOldComputer()
    const env = JSON.parse((await readZip(backupPath)).get('key-envelope.json')!.toString('utf8')) as Record<string, unknown>
    const newer = join(state.dir, 'usb', 'from-a-newer-pulse.pulse-backup')
    await writeZip(newer, { 'pulse.db': 'not read', 'key-envelope.json': JSON.stringify({ ...env, v: 2 }) })
    wipeToFreshInstall()
    await expect(restoreBackupOnNewInstall({ backupPath: newer, secret: PWD, newPassword: 'Chosen-After-Restore-1', hint: '' }))
      .rejects.toThrow('made by a newer version of Pulse')
    await expect(openBackupWithSecret(newer, PWD)).rejects.toThrow('made by a newer version of Pulse')
  })

  it('refuses a backup from a newer Pulse before changing the data or the password (S4)', async () => {
    const { backupPath } = await makeBackupOnOldComputer(String(LATEST_SCHEMA + 1))
    await expect(openBackupWithSecret(backupPath, PWD)).rejects.toThrow('made by a newer version of Pulse')
    wipeToFreshInstall()
    const newKey = await setUpNewComputerWithData()
    await expect(restoreOtherPulseBackup({ backupPath, secret: PWD, newPassword: 'Chosen-After-Restore-1', hint: '' }))
      .rejects.toThrow('made by a newer version of Pulse')
    expect(getDbKey().toString('hex')).toBe(newKey)
    const db = openWithKey(join(state.dir, 'pulse.db'), newKey)
    expect(personNames(db)).toEqual(['Sam New'])
    db.close()
    expect(readdirSync(state.dir).filter(f => /^pulse-(orphaned|moved-for-restore)-/.test(f))).toEqual([])
    lockApp()
    await verifyAndUnlock(NEW_PWD)
  })

  it('changes nothing, and sets no key behind the lock screen, when Pulse locks during the safety copy', async () => {
    const { backupPath } = await makeBackupOnOldComputer()
    wipeToFreshInstall()
    const newKey = await setUpNewComputerWithData()
    const restoring = restoreOtherPulseBackup({ backupPath, secret: PWD, newPassword: 'Chosen-After-Restore-1', hint: '' })
    // A lock that didn't wait for the restore
    lockApp()
    await expect(restoring).rejects.toThrow(LOCKED_DURING_RESTORE)
    expect(() => getDbKey()).toThrow()
    const db = openWithKey(join(state.dir, 'pulse.db'), newKey)
    expect(personNames(db)).toEqual(['Sam New'])
    db.close()
    expect(readdirSync(state.dir).filter(f => /^pulse-(orphaned|moved-for-restore)-/.test(f))).toEqual([])
    await verifyAndUnlock(NEW_PWD)
    expect(getDbKey().toString('hex')).toBe(newKey)
  })

  it('never moves the previous data or sets a key when Pulse locks while the new sign-in is prepared', async () => {
    const { backupPath } = await makeBackupOnOldComputer()
    wipeToFreshInstall()
    const newKey = await setUpNewComputerWithData()
    const before = readFileSync(join(state.dir, 'pulse.db'))
    const spy = vi.spyOn(bcrypt, 'hash').mockImplementationOnce(async () => {
      expect(readFileSync(join(state.dir, 'pulse.db'))).toEqual(before)
      expect(readdirSync(state.dir).some(f => f.startsWith('pulse-moved-for-restore-'))).toBe(false)
      lockApp()
      return bcrypt.hashSync('unused', 4)
    })
    try {
      await expect(restoreOtherPulseBackup({ backupPath, secret: PWD, newPassword: 'Chosen-After-Restore-1', hint: '' }))
        .rejects.toThrow(LOCKED_DURING_RESTORE)
      expect(spy).toHaveBeenCalledOnce()
    } finally { spy.mockRestore() }
    expect(() => getDbKey()).toThrow()
    const db = openWithKey(join(state.dir, 'pulse.db'), newKey)
    expect(personNames(db)).toEqual(['Sam New'])
    db.close()
    expect(readdirSync(state.dir).filter(f => /^pulse-(orphaned|moved-for-restore)-/.test(f))).toEqual([])
    await verifyAndUnlock(NEW_PWD)
    expect(getDbKey().toString('hex')).toBe(newKey)
  })

  it('a restore cut short before its sign-in was written: the next sign-in puts the previous data back', async () => {
    const { backupPath } = await makeBackupOnOldComputer()
    wipeToFreshInstall()
    const newKey = await setUpNewComputerWithData()
    // What a kill between putting the backup in place and writing its sign-in leaves:
    // the backup's database in place, the previous one moved aside, the sign-in unchanged
    const dbPath = join(state.dir, 'pulse.db')
    const moved = join(state.dir, 'pulse-moved-for-restore-20261203-101500.db')
    renameSync(dbPath, moved)
    await withBackupDbFile(backupPath, (dbFile) => { copyFileSync(dbFile, dbPath) })
    lockApp()

    await verifyAndUnlock(NEW_PWD)
    const wrongKey = openWithKey(dbPath, newKey)
    try { expect(() => wrongKey.prepare('SELECT 1 FROM app_meta').get()).toThrow() } finally { wrongKey.close() }
    expect(putBackDatabaseARestoreMovedAside(newKey)).toBe(true)
    const db = openWithKey(dbPath, newKey)
    expect(personNames(db)).toEqual(['Sam New'])
    db.close()
    expect(existsSync(moved)).toBe(false)
    // The backup's file is kept, not deleted
    expect(readdirSync(state.dir).filter(f => f.startsWith('pulse-orphaned-'))).toHaveLength(1)
    // Nothing to put back the next time
    expect(putBackDatabaseARestoreMovedAside(newKey)).toBe(false)
  })

  it('a finished restore leaves no file that looks cut short', async () => {
    const { backupPath } = await makeBackupOnOldComputer()
    // The data already here is moved aside and kept under the usual name
    await restoreBackupOnNewInstall({ backupPath, secret: PWD, newPassword: 'Chosen-After-Restore-1', hint: '' })
    expect(readdirSync(state.dir).filter(f => f.startsWith('pulse-moved-for-restore-'))).toEqual([])
    expect(readdirSync(state.dir).filter(f => /^pulse-orphaned-.*\.db$/.test(f))).toHaveLength(1)
  })

  it('changes nothing when the password is wrong', async () => {
    const { backupPath } = await makeBackupOnOldComputer()
    wipeToFreshInstall()
    const newKey = await setUpNewComputerWithData()
    await expect(restoreOtherPulseBackup({ backupPath, secret: 'wrong', newPassword: 'Chosen-After-Restore-1', hint: '' }))
      .rejects.toThrow('Incorrect password or recovery key')
    expect(getDbKey().toString('hex')).toBe(newKey)
    const db = openWithKey(join(state.dir, 'pulse.db'), newKey)
    expect(personNames(db)).toEqual(['Sam New'])
    db.close()
    expect(readdirSync(state.dir).filter(f => /^pulse-(orphaned|moved-for-restore)-/.test(f))).toEqual([])
    lockApp()
    await verifyAndUnlock(NEW_PWD)
  })
})

describe('getBackupMadeInfo', () => {
  it('reads when a .pulse-backup was made and by which Pulse', async () => {
    const before = Date.now()
    const { backupPath } = await makeBackupOnOldComputer()
    const info = await getBackupMadeInfo(backupPath)
    expect(info.appVersion).toBe('9.9.9')
    expect(Date.parse(info.madeAt!)).toBeGreaterThanOrEqual(before - 1000)
  })

  it('reads the time from a local backup\'s file name', async () => {
    const p = join(state.dir, 'pulse-auto-20260102-030405.db')
    writeFileSync(p, 'x')
    const info = await getBackupMadeInfo(p)
    const d = new Date(info.madeAt!)
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2026, 0, 2, 3, 4])
  })
})

describe('describeBackupError', () => {
  it('turns system error codes into plain words', () => {
    const e = (code: string) => Object.assign(new Error('x'), { code })
    expect(describeBackupError(e('ENOENT'))).toMatch(/USB drive or network folder/)
    expect(describeBackupError(e('EACCES'))).toMatch(/isn't allowed/)
    expect(describeBackupError(e('ENOSPC'))).toMatch(/full/)
    expect(describeBackupError(new Error('weird'))).toMatch(/couldn't be saved/)
  })
})

// ── Plan 1.4: a whole workspace survives the move to a new computer ─────────
describe('A full workspace restored on a new computer (plan 1.4)', { timeout: 60_000 }, () => {
  /** Every row of every table in rowid order, BLOBs as hex: equal dumps mean identical data */
  function dumpAll(db: { prepare: (sql: string) => { all: (...a: unknown[]) => unknown[]; get: (...a: unknown[]) => unknown } }): Record<string, unknown[]> {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>).map(t => t.name)
    return Object.fromEntries(tables.map(t => [t, (db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all() as Array<Record<string, unknown>>)
      .map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Buffer.isBuffer(v) ? `x'${v.toString('hex')}'` : v])))]))
  }

  async function seededBackupOnOldComputer(): Promise<{ backupPath: string; keyHex: string; recoveryKey: string; dump: Record<string, unknown[]>; blobs: Map<number, Buffer> }> {
    const dbPath = join(state.dir, 'pulse.db')
    await setupPassword(PWD, 'old hint', dbPath)
    const recoveryKey = await generateRecoveryKey()
    const keyHex = getDbKey().toString('hex')
    const db = createProdFormatDb(dbPath, { hexKey: keyHex })
    const seed = seedWorkspace(db, { records: 30, customColumns: 8, today: '2026-10-11' })
    const dump = dumpAll(db)
    db.pragma('wal_checkpoint(TRUNCATE)')
    db.close()
    const { destPath } = await runManualBackup(join(state.dir, 'usb', 'workspace'))
    return { backupPath: destPath, keyHex, recoveryKey, dump, blobs: seed.attachmentBytes }
  }

  it.each(['password', 'recovery key'] as const)('with the old %s: every table identical, attachment bytes included', async (how) => {
    const { backupPath, keyHex, recoveryKey, dump, blobs } = await seededBackupOnOldComputer()
    expect(blobs.size).toBeGreaterThan(0)
    wipeToFreshInstall()

    await restoreBackupOnNewInstall({ backupPath, secret: how === 'password' ? PWD : recoveryKey, newPassword: 'New-Computer-Pass', hint: '' })
    lockApp()
    await verifyAndUnlock('New-Computer-Pass')
    const db = openWithKey(join(state.dir, 'pulse.db'), getDbKey().toString('hex'))
    try {
      expect(getDbKey().toString('hex')).toBe(keyHex)
      expect(dumpAll(db)).toEqual(dump)
      for (const [id, bytes] of blobs) {
        const row = db.prepare('SELECT data FROM attachment_blobs WHERE attachment_id = ?').get(id) as { data: Buffer }
        expect(Buffer.compare(row.data, bytes)).toBe(0)
      }
      expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
    } finally { db.close() }
  })

  it('a wrong password changes nothing on a computer that already has data', async () => {
    const { backupPath } = await seededBackupOnOldComputer()
    wipeToFreshInstall()
    const dbPath = join(state.dir, 'pulse.db')
    await setupPassword('New-Computer-Pass-1', '', dbPath)
    makeRealDb(dbPath, getDbKey().toString('hex'), 'Sam New')
    const before = readFileSync(dbPath)

    await expect(restoreOtherPulseBackup({ backupPath, secret: 'Not-The-Password-9', newPassword: 'Chosen-After-Restore-1', hint: '' }))
      .rejects.toThrow('Incorrect password or recovery key')
    expect(Buffer.compare(readFileSync(dbPath), before)).toBe(0)
  })

  it('when rebuilding the sign-in data fails, the current password still opens the current data (A24-02)', async () => {
    const { backupPath } = await seededBackupOnOldComputer()
    wipeToFreshInstall()
    const dbPath = join(state.dir, 'pulse.db')
    await setupPassword('New-Computer-Pass-1', '', dbPath)
    const newKey = getDbKey().toString('hex')
    makeRealDb(dbPath, newKey, 'Sam New')

    // e.g. the keyring locks or the disk fills while the new password is being protected
    const spy = vi.spyOn(bcrypt, 'hash').mockImplementationOnce(async () => { throw new Error('ENOSPC: no space left on device') })
    try {
      await expect(restoreOtherPulseBackup({ backupPath, secret: PWD, newPassword: 'Chosen-After-Restore-1', hint: '' })).rejects.toThrow(/ENOSPC/)
    } finally { spy.mockRestore() }

    expect(isPasswordSetup()).toBe(true)
    lockApp()
    await verifyAndUnlock('New-Computer-Pass-1')
    expect(getDbKey().toString('hex')).toBe(newKey)
    const db = openWithKey(dbPath, newKey)
    expect(personNames(db)).toEqual(['Sam New'])
    db.close()
  })
})
