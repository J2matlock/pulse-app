/**
 * Backup & Restore Tests — every test drives the real backup.ts functions
 * (runAutoBackup, runManualBackup, checkAndRunScheduled, restoreFromDb,
 * restoreFromPulseBackup, verifyBackup, getBackupInfo, ...) against real
 * SQLCipher databases in temp folders. Only Electron, electron-store, the auth
 * module (DB path + key) and the database module (data folder) are mocked.
 *
 * The live database handed to backup.ts through setDatabaseBridge is the test
 * database itself, so the snapshot paths (checkpoint + copy for auto-backups,
 * VACUUM INTO for .pulse-backup files) run for real.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { copyFileSync, existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, statSync, utimesSync, symlinkSync, chmodSync } from 'fs'
import { join, basename, dirname } from 'path'
import { createHash } from 'crypto'
import yazl from 'yazl'
import type { Database } from 'better-sqlite3-multiple-ciphers'
import {
  createTestDb,
  cleanupTestDb,
  openEncryptedDb,
  seedGrid,
  TEST_PASSWORD,
  type TestDb,
} from './helpers'
import { PROD_TEST_KEY_HEX, TEST_KEY_ENVELOPE, createProdFormatDb, writeZip, writeZipWithRawNames, readZip, countRows } from './backupTestUtils'
import { allMigrations } from './helpers'

let t: TestDb
let backupDir: string

const storeState = vi.hoisted(() => ({ stores: new Map<string, Record<string, unknown>>() }))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => '/tmp/pulse-test-backup',
    getVersion: () => '0.0.0-test',
    commandLine: { appendSwitch: () => {} },
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString(),
  },
  dialog: { showMessageBoxSync: () => 0 },
}))

// In-memory electron-store. Methods live on the prototype so a test can make the
// store throw (simulating a corrupt status file).
vi.mock('electron-store', () => {
  class MockStore {
    _data: Record<string, unknown>
    constructor(opts?: { name?: string }) {
      const key = opts?.name ?? 'default'
      let data = storeState.stores.get(key)
      if (!data) { data = {}; storeState.stores.set(key, data) }
      this._data = data
    }
    get(k: string, def?: unknown): unknown { return this._data[k] ?? def }
    set(k: string, v: unknown): void { this._data[k] = v }
  }
  return { default: MockStore }
})

// The DB path follows the current test; the DB key is a fixed production-format key
vi.mock('../src/main/auth', () => ({
  getStoredDbPath: () => _currentDbPath,
  getDbKey: () => Buffer.from(PROD_TEST_KEY_HEX, 'hex'),
  getKeyEnvelope: () => TEST_KEY_ENVELOPE,
  isValidKeyEnvelope: (v: { v?: number }) => v?.v === 1,
  unwrapKeyEnvelope: async () => { throw new Error('Incorrect password or recovery key') },
  adoptRestoredDbKey: async () => {},
}))

// Same as database.ts setEncryptionKey (importing database.ts here would create a
// require cycle with backup.ts)
vi.mock('../src/main/database', () => ({
  getPortableDataDir: () => _currentTmpDir,
  setEncryptionKey: (db: { pragma: (s: string) => unknown }, hexKey: string) => {
    if (!/^[0-9a-f]{64}$/.test(hexKey)) throw new Error('Invalid database key format')
    db.pragma(`key='${hexKey}'`)
  },
}))

vi.mock('../src/main/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))

let _currentDbPath: string
let _currentTmpDir: string

import {
  pruneBackups,
  selectAutoBackupsToKeep,
  assertPathWithin,
  verifyBackup,
  restoreFromDb,
  restoreFromPulseBackup,
  runAutoBackup,
  runManualBackup,
  checkAndRunScheduled,
  setDatabaseBridge,
  getScheduledConfig,
  setScheduledConfig,
  getBackupInfo,
  recordAutoBackupSuccess,
  cleanCrashLeftovers,
  cleanBackupLeftovers,
  getBackupHealth,
  recordOffsiteBackup,
  runAutoBackupOnLock,
  runScheduledBackupNow,
  restoreDone,
  whileRestoring,
  backupBeforeUpdate,
  LOCKED_DURING_RESTORE,
  stopBackupsForErase,
  runPreMigrationBackup,
  finishMigrationBackup,
  describeBackupError,
  type DatabaseBridge,
} from '../src/main/backup'

const LATEST_SCHEMA = allMigrations[allMigrations.length - 1]?.version ?? 0

function useLiveDbBridge(): void {
  setDatabaseBridge({
    closeDatabase: () => { try { t.db.close() } catch { /* already closed */ } },
    getDb: () => t.db,
  })
}

beforeEach(() => {
  for (const data of storeState.stores.values()) for (const k of Object.keys(data)) delete data[k]
  t = createTestDb()
  backupDir = join(t.tmpDir, 'backups')
  mkdirSync(backupDir, { recursive: true })
  _currentDbPath = t.dbPath
  _currentTmpDir = t.tmpDir
  useLiveDbBridge()
})

afterEach(() => {
  vi.useRealTimers()
  cleanupTestDb(t)
})

function openTestDb(path: string, key = TEST_PASSWORD): Database {
  return openEncryptedDb(path, key)
}

const autoFiles = (): string[] => readdirSync(backupDir).filter(f => f.startsWith('pulse-auto-') && f.endsWith('.db'))

/** A production-format, fully migrated database outside the live test DB, closed and ready to verify */
function makeProdFormatBackupDb(name: string, rowCount = 3, hexKey = PROD_TEST_KEY_HEX): string {
  const p = join(t.tmpDir, name)
  const db = createProdFormatDb(p, { hexKey })
  seedGrid(db, { rowCount, columnCount: 2 })
  db.pragma('wal_checkpoint(TRUNCATE)')
  db.close()
  return p
}

const sha256 = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')

// ── Layer 1: auto-backup ─────────────────────────────────────────────────────

describe('runAutoBackup', () => {
  it('writes a timestamped pulse-auto file that opens with the key and holds every row', async () => {
    const { gridId } = seedGrid(t.db, { rowCount: 5, columnCount: 3 })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 1, 22, 12, 0, 0))

    await runAutoBackup()

    expect(autoFiles()).toEqual(['pulse-auto-20260222-120000.db'])
    const db2 = openTestDb(join(backupDir, 'pulse-auto-20260222-120000.db'))
    expect(countRows(db2, 'rows', 'grid_id = ?', gridId)).toBe(5)
    db2.close()
  })

  it('includes changes still sitting in the WAL (it checkpoints before copying)', async () => {
    const { gridId } = seedGrid(t.db, { rowCount: 2, columnCount: 1 })
    t.db.prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, 50, datetime('now'), datetime('now'))").run(gridId)
    expect(existsSync(t.dbPath + '-wal')).toBe(true)

    await runAutoBackup()

    const [file] = autoFiles()
    const db2 = openTestDb(join(backupDir, file ?? 'missing'))
    expect(countRows(db2, 'rows', 'grid_id = ?', gridId)).toBe(3)
    db2.close()
  })

  it('writes an encrypted file (no SQLite header, no plaintext values)', async () => {
    const { rowIds, columnIds } = seedGrid(t.db, { rowCount: 1, columnCount: 1 })
    t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowIds[0], columnIds[0], 'PLAINTEXT_MARKER_VALUE')

    await runAutoBackup()

    const raw = readFileSync(join(backupDir, autoFiles()[0] ?? 'missing'))
    expect(raw.subarray(0, 16).toString('latin1')).not.toContain('SQLite format 3')
    expect(raw.toString('latin1')).not.toContain('PLAINTEXT_MARKER_VALUE')
  })

  it('prunes old auto-backups with the tiered rule and records success', async () => {
    const old = Array.from({ length: 20 }, (_, i) => `pulse-auto-202601${String(i + 1).padStart(2, '0')}-080000.db`)
    for (const f of old) writeFileSync(join(backupDir, f), 'old copy')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 1, 22, 12, 0, 0))

    await runAutoBackup()

    const expected = selectAutoBackupsToKeep([...old, 'pulse-auto-20260222-120000.db'])
    expect(new Set(autoFiles())).toEqual(expected)
    expect(autoFiles()).toContain('pulse-auto-20260222-120000.db')
    const info = getBackupInfo()
    expect(info.lastAutoBackupFailed).toBe(false)
    expect(info.layer1.newest).toBe(join(backupDir, 'pulse-auto-20260222-120000.db'))
  })

  it('does nothing when there is no database file yet', async () => {
    _currentDbPath = join(t.tmpDir, 'not-created-yet.db')
    await runAutoBackup()
    expect(autoFiles()).toEqual([])
  })

  it('keeps the last good backup if another reader prevents a complete checkpoint', async () => {
    const { gridId } = seedGrid(t.db, { rowCount: 3, columnCount: 1 })
    vi.useFakeTimers({ toFake: ['Date'] })
    await runAutoBackup()
    const last = join(backupDir, autoFiles()[0]!)
    const before = readFileSync(last)
    t.db.pragma('busy_timeout = 0')
    const reader = openTestDb(t.dbPath)
    try {
      reader.exec('BEGIN')
      reader.prepare('SELECT COUNT(*) FROM rows').get()
      t.db.prepare('INSERT INTO rows (grid_id, position) VALUES (?, 99)').run(gridId)
      await expect(runAutoBackup()).rejects.toMatchObject({ code: 'WAL_BUSY' })
      expect(getBackupInfo().lastAutoBackupFailed).toBe(true)
      expect(autoFiles()).toEqual([basename(last)])
      expect(readFileSync(last).equals(before)).toBe(true)
    } finally { reader.close() }
  })

  it('does not publish a pre-migration copy when the checkpoint leaves pages behind', () => {
    const pragma = vi.fn((sql: string) => sql.includes('wal_checkpoint')
      ? [{ busy: 0, log: 12, checkpointed: 8 }] : t.db.pragma(sql))
    expect(() => runPreMigrationBackup(55, 56, t.dbPath, {
      pragma, exec: sql => t.db.exec(sql), prepare: sql => t.db.prepare(sql),
    })).toThrow(/latest changes/)
    expect(pragma).toHaveBeenCalledWith('locking_mode=NORMAL')
    expect(readdirSync(backupDir)).toEqual([])
  })

  it('fails cleanly when the WAL checkpoint throws: no partial file, failure recorded, lock released', async () => {
    seedGrid(t.db, { rowCount: 5, columnCount: 3 })
    const calls: string[] = []
    const throwingDb: DatabaseBridge = {
      pragma: (sql: string) => {
        calls.push(sql)
        if (sql.includes('wal_checkpoint')) throw new Error('checkpoint failed: database is locked')
        return t.db.pragma(sql)
      },
      exec: (sql: string) => t.db.exec(sql),
    }
    setDatabaseBridge({ closeDatabase: () => {}, getDb: () => throwingDb })

    await expect(runAutoBackup()).rejects.toThrow('checkpoint failed')

    expect(autoFiles()).toEqual([])
    expect(readdirSync(backupDir).filter(f => f.startsWith('pulse-snapshot-'))).toEqual([])
    const info = getBackupInfo()
    expect(info.lastAutoBackupFailed).toBe(true)
    expect(info.lastAutoBackupError).toMatch(/couldn't be saved/)
    // The exclusive lock taken for the snapshot is always released
    expect(calls.slice(calls.indexOf('wal_checkpoint(TRUNCATE)'))).toEqual(['wal_checkpoint(TRUNCATE)', 'locking_mode=NORMAL', 'journal_mode'])
    // ...so the live database still accepts writes
    expect(() => t.db.prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (1, 99, datetime('now'), datetime('now'))").run()).not.toThrow()
  })

  it('copies the closed database file when getDb throws and no non-empty WAL remains (L1 idle lock)', async () => {
    const { gridId } = seedGrid(t.db, { rowCount: 4, columnCount: 2 })
    t.db.close()
    setDatabaseBridge({
      closeDatabase: () => {},
      getDb: () => { throw new Error('Database is not open') },
    })

    // No -wal file after clean close
    await runAutoBackup()
    let files = autoFiles()
    expect(files).toHaveLength(1)
    const db2 = openTestDb(join(backupDir, files[0]!))
    expect(countRows(db2, 'rows', 'grid_id = ?', gridId)).toBe(4)
    db2.close()

    // A 0-byte -wal file is also safe to copy
    writeFileSync(t.dbPath + '-wal', Buffer.alloc(0))
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 1, 22, 12, 0, 5))
    await runAutoBackup()
    files = autoFiles()
    expect(files).toHaveLength(2)
  })

  it('refuses with WAL_BUSY when the database is closed with a non-empty WAL file', async () => {
    seedGrid(t.db, { rowCount: 2, columnCount: 1 })
    t.db.close()
    setDatabaseBridge({
      closeDatabase: () => {},
      getDb: () => { throw new Error('Database is not open') },
    })
    writeFileSync(t.dbPath + '-wal', Buffer.from('uncommitted-wal-bytes'))

    await expect(runAutoBackup()).rejects.toMatchObject({ code: 'WAL_BUSY' })
    expect(autoFiles()).toEqual([])
    expect(readdirSync(backupDir).filter(f => f.startsWith('pulse-snapshot-'))).toEqual([])
  })
})

// ── Layer 3: manual backup (.pulse-backup) ───────────────────────────────────

describe('runManualBackup', () => {
  it('reports a snapshot read error without replacing the destination or leaving a partial archive', async () => {
    const dest = join(t.tmpDir, 'kept.pulse-backup')
    writeFileSync(dest, 'old backup')
    const addFile = yazl.ZipFile.prototype.addFile
    const missing = vi.spyOn(yazl.ZipFile.prototype, 'addFile').mockImplementationOnce(function (this: yazl.ZipFile, path, name) {
      addFile.call(this, path + '.missing', name)
    })
    try {
      await expect(runManualBackup(dest)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { missing.mockRestore() }
    expect(readFileSync(dest, 'utf8')).toBe('old backup')
    expect(readdirSync(t.tmpDir).filter(f => f.endsWith('.pulse-backup.tmp'))).toEqual([])
    expect(readdirSync(backupDir)).toEqual([])
  })

  it('keeps simultaneous backup snapshots separate', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    seedGrid(t.db, { rowCount: 3, columnCount: 1 })
    const backups = ['first', 'second'].map(name => runManualBackup(join(t.tmpDir, name)))
    expect(readdirSync(backupDir).filter(f => f.startsWith('pulse-snapshot-'))).toHaveLength(2)
    const results = await Promise.all(backups)
    expect(results.every(r => existsSync(r.destPath))).toBe(true)
  })

  it('writes a .pulse-backup holding the database and matching metadata', async () => {
    const { gridId } = seedGrid(t.db, { rowCount: 10, columnCount: 2 })
    const dest = join(t.tmpDir, 'usb', 'my-backup')

    const { destPath, sizeBytes } = await runManualBackup(dest)

    expect(destPath).toBe(dest + '.pulse-backup')
    expect(sizeBytes).toBeGreaterThan(0)
    const entries = await readZip(destPath)
    expect([...entries.keys()].sort()).toEqual(['backup-meta.json', 'key-envelope.json', 'test.db'])
    const meta = JSON.parse(entries.get('backup-meta.json')?.toString('utf8') ?? '{}')
    expect(meta).toMatchObject({ backupType: 'manual', appVersion: '0.0.0-test', dbFilename: 'test.db', has_key_envelope: true })
    const dbData = entries.get('test.db') ?? Buffer.alloc(0)
    expect(createHash('sha256').update(dbData).digest('hex')).toBe(meta.dbSha256)

    const extracted = join(t.tmpDir, 'extracted.db')
    writeFileSync(extracted, dbData)
    const db2 = openTestDb(extracted)
    expect(countRows(db2, 'rows', 'grid_id = ?', gridId)).toBe(10)
    expect(Number((db2.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get() as { value: string }).value)).toBe(LATEST_SCHEMA)
    db2.close()
    // The VACUUM INTO snapshot is cleaned up
    expect(readdirSync(dirname(destPath)).filter(f => f.startsWith('pulse-snapshot-'))).toEqual([])
  })

  it('throws a clear error when the database file is missing', async () => {
    _currentDbPath = join(t.tmpDir, 'gone.db')
    await expect(runManualBackup(join(t.tmpDir, 'out'))).rejects.toThrow('Database file not found')
  })
})

describe('Manual Backup into folders with apostrophes and accents (AUDIT-002)', () => {
  it("backs up into a folder named like O'Brien (José) & co and the snapshot opens with the same key", async () => {
    const { gridId } = seedGrid(t.db, { rowCount: 3, columnCount: 1 })
    const oddDir = join(t.tmpDir, "Test O'Brien (José) & co, #1+")
    mkdirSync(oddDir, { recursive: true })

    const result = await runManualBackup(join(oddDir, 'backup'))
    expect(existsSync(result.destPath)).toBe(true)
    // The temporary snapshot is cleaned up after zipping
    expect(readdirSync(oddDir).filter(f => f.endsWith('.db'))).toEqual([])

    const entries = await readZip(result.destPath)
    const dbEntry = [...entries.keys()].find(k => k.endsWith('.db'))
    expect(dbEntry).toBeDefined()
    const extracted = join(oddDir, 'extracted.db')
    writeFileSync(extracted, entries.get(dbEntry as string) as Buffer)
    const db2 = openTestDb(extracted)
    const count = (db2.prepare('SELECT COUNT(*) as c FROM rows WHERE grid_id = ?').get(gridId) as { c: number }).c
    expect(count).toBe(3)
    db2.close()
  })
})

// ── Restore round trips through the real functions ───────────────────────────

describe('Restore', () => {
  it('does not swap files underneath a connection that failed to close', async () => {
    const { gridId } = seedGrid(t.db, { rowCount: 2, columnCount: 1 })
    const { destPath } = await runManualBackup(join(t.tmpDir, 'before'))
    t.db.prepare('DELETE FROM rows WHERE grid_id = ?').run(gridId)
    setDatabaseBridge({ getDb: () => t.db, closeDatabase: () => { throw new Error('close failed') } })
    await expect(restoreFromPulseBackup(destPath)).rejects.toThrow('close failed')
    expect(t.db.open).toBe(true)
    t.db.close()
    const stillHere = openTestDb(t.dbPath)
    try { expect(countRows(stillHere, 'rows', 'grid_id = ?', gridId)).toBe(0) } finally { stillHere.close() }
  })

  it('create 10 records → backup → delete 5 → restore → all 10 back, with a safety copy of the 5', async () => {
    const { gridId, columnIds, rowIds } = seedGrid(t.db, { rowCount: 10, columnCount: 1 })
    const ins = t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)')
    rowIds.forEach((id, i) => ins.run(id, columnIds[0], `Test Person ${i}`))
    const { destPath } = await runManualBackup(join(t.tmpDir, 'out', 'before'))

    for (const id of rowIds.slice(0, 5)) t.db.prepare('DELETE FROM rows WHERE id = ?').run(id)
    expect(countRows(t.db, 'rows', 'grid_id = ?', gridId)).toBe(5)

    const safetyPath = await restoreFromPulseBackup(destPath)

    expect(basename(safetyPath)).toMatch(/^pulse-pre-restore-\d{8}-\d{6}\.db$/)
    expect(t.db.open).toBe(false) // restore closes the live database first
    const db3 = openTestDb(t.dbPath)
    expect(countRows(db3, 'rows', 'grid_id = ?', gridId)).toBe(10)
    expect(countRows(db3, 'cells', 'column_id = ?', columnIds[0])).toBe(10)
    db3.close()
    const dbSafety = openTestDb(safetyPath)
    expect(countRows(dbSafety, 'rows', 'grid_id = ?', gridId)).toBe(5)
    dbSafety.close()
    expect(readdirSync(backupDir).filter(f => f.startsWith('restore-tmp-'))).toEqual([])
  })

  it('stops before touching anything when the latest changes cannot leave the WAL (A24-08)', async () => {
    const { gridId } = seedGrid(t.db, { rowCount: 3, columnCount: 1 })
    const { destPath } = await runManualBackup(join(t.tmpDir, 'out', 'wal-busy'))
    // A second reader holding an old snapshot keeps the checkpoint from finishing
    // (with no busy wait, so the test doesn't sit out the timeout)
    t.db.pragma('busy_timeout = 0')
    const reader = openTestDb(t.dbPath)
    try {
      reader.prepare('BEGIN').run()
      reader.prepare('SELECT COUNT(*) FROM rows').get()
      t.db.prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, 99, datetime('now'), datetime('now'))").run(gridId)
      const walBefore = statSync(t.dbPath + '-wal').size
      expect(walBefore).toBeGreaterThan(0)

      const err = await restoreFromPulseBackup(destPath).catch((e: unknown) => e)
      expect((err as { code?: string }).code).toBe('WAL_BUSY')
      copyFileSync(t.dbPath, join(t.tmpDir, 'plain.db'))
      const errDb = await restoreFromDb(join(t.tmpDir, 'plain.db')).catch((e: unknown) => e)
      expect((errDb as { code?: string }).code).toBe('WAL_BUSY')

      // The live database is still open, the WAL kept, no safety copy written
      expect(t.db.open).toBe(true)
      expect(existsSync(t.dbPath + '-wal')).toBe(true)
      expect(readdirSync(backupDir).filter(f => f.startsWith('pulse-pre-restore-'))).toEqual([])
    } finally {
      try { reader.prepare('ROLLBACK').run() } catch { /* not in a transaction */ }
      reader.close()
    }
    expect(countRows(t.db, 'rows', 'grid_id = ?', gridId)).toBe(4)
  })

  it('a damaged .pulse-backup is refused and the current database is untouched', async () => {
    const { gridId } = seedGrid(t.db, { rowCount: 5, columnCount: 1 })
    const corrupt = join(t.tmpDir, 'corrupt.pulse-backup')
    writeFileSync(corrupt, Buffer.alloc(1024, 0xFF))

    await expect(restoreFromPulseBackup(corrupt)).rejects.toThrow()

    const db2 = openTestDb(t.dbPath)
    expect(countRows(db2, 'rows', 'grid_id = ?', gridId)).toBe(5)
    db2.close()
    expect(readdirSync(backupDir).filter(f => f.startsWith('restore-tmp-'))).toEqual([])
  })

  it('a .pulse-backup whose database does not match its recorded hash is refused', async () => {
    const { gridId } = seedGrid(t.db, { rowCount: 2, columnCount: 1 })
    const other = makeProdFormatBackupDb('tampered.db', 9)
    const zip = join(t.tmpDir, 'tampered.pulse-backup')
    await writeZip(zip, { 'test.db': { file: other }, 'backup-meta.json': JSON.stringify({ dbSha256: 'b'.repeat(64) }) })

    await expect(restoreFromPulseBackup(zip)).rejects.toThrow(/hash mismatch/)

    const db2 = openTestDb(t.dbPath)
    expect(countRows(db2, 'rows', 'grid_id = ?', gridId)).toBe(2)
    db2.close()
  })

  it('a .pulse-backup without a database is refused', async () => {
    const { gridId } = seedGrid(t.db, { rowCount: 2, columnCount: 1 })
    const zip = join(t.tmpDir, 'no-db.pulse-backup')
    await writeZip(zip, { 'readme.txt': 'This is not a database' })

    await expect(restoreFromPulseBackup(zip)).rejects.toThrow('No database file found in backup archive')

    const db2 = openTestDb(t.dbPath)
    expect(countRows(db2, 'rows', 'grid_id = ?', gridId)).toBe(2)
    db2.close()
  })

  it.each([
    ['../evil.db'],
    ['..\\evil.db'],
    ['C:evil.db'],
    ['/abs/evil.db'],
  ])('refuses an archive whose database entry is named %s, writing nothing outside', async (name) => {
    const { gridId } = seedGrid(t.db, { rowCount: 2, columnCount: 1 })
    const evil = makeProdFormatBackupDb('evil-source.db', 7)
    const zip = join(t.tmpDir, 'traversal.pulse-backup')
    await writeZipWithRawNames(zip, [{ name, file: evil }])

    // yauzl refuses such names outright; backup.ts's own entry filter is the second line of defense
    await expect(restoreFromPulseBackup(zip)).rejects.toThrow(/invalid relative path|invalid characters|absolute path|No database file found/)
    expect((await verifyBackup(zip)).valid).toBe(false)

    expect(existsSync(join(t.tmpDir, 'evil.db'))).toBe(false)
    expect(existsSync(join(backupDir, 'evil.db'))).toBe(false)
    expect(readdirSync(backupDir).filter(f => f.startsWith('restore-tmp-'))).toEqual([])
    const db2 = openTestDb(t.dbPath)
    expect(countRows(db2, 'rows', 'grid_id = ?', gridId)).toBe(2)
    db2.close()
  })

  it('ignores a database entry inside a folder in the archive', async () => {
    const { gridId } = seedGrid(t.db, { rowCount: 2, columnCount: 1 })
    const nested = makeProdFormatBackupDb('nested-source.db', 7)
    const zip = join(t.tmpDir, 'nested.pulse-backup')
    await writeZip(zip, { 'nested/pulse.db': { file: nested } })

    await expect(restoreFromPulseBackup(zip)).rejects.toThrow('No database file found in backup archive')
    expect(await verifyBackup(zip)).toMatchObject({ valid: false, error: 'No database file found in archive' })
    const db2 = openTestDb(t.dbPath)
    expect(countRows(db2, 'rows', 'grid_id = ?', gridId)).toBe(2)
    db2.close()
  })

  it('assertPathWithin rejects a path that resolves outside its folder', () => {
    const parentDir = join(backupDir, 'extract')
    expect(() => assertPathWithin(join(parentDir, '..', '..', 'etc', 'passwd'), parentDir)).toThrow('Path traversal detected')
    expect(() => assertPathWithin(join(parentDir, 'safe-file.db'), parentDir)).not.toThrow()
  })
})

describe('restoreFromDb', () => {
  it('leaves an unrelated temporary file next to the live database alone', async () => {
    seedGrid(t.db, { rowCount: 2, columnCount: 1 })
    await runAutoBackup()
    writeFileSync(t.dbPath + '.tmp', 'keep this')
    await restoreFromDb(join(backupDir, autoFiles()[0]!))
    expect(readFileSync(t.dbPath + '.tmp', 'utf8')).toBe('keep this')
  })

  it.each(['20200101-120000', '20261218-120000'])('preserves the chosen safety copy %s despite retention and clock collisions', async stamp => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 18, 12))
    const source = join(backupDir, `pulse-pre-restore-${stamp}.db`)
    const { gridId } = seedGrid(t.db, { rowCount: 2, columnCount: 1 })
    t.db.pragma('wal_checkpoint(TRUNCATE)')
    copyFileSync(t.dbPath, source)
    t.db.prepare('DELETE FROM rows WHERE grid_id = ?').run(gridId)
    for (const day of ['01', '02', '03']) writeFileSync(join(backupDir, `pulse-pre-restore-202601${day}-120000.db`), 'old')
    const safety = await restoreFromDb(source)
    expect(safety).not.toBe(source)
    expect(readdirSync(backupDir).filter(f => f.startsWith('pulse-pre-restore-'))).toHaveLength(3)
    for (const file of [source, t.dbPath, safety]) {
      const db = openTestDb(file)
      try {
        expect(db.prepare('SELECT COUNT(*) AS n FROM rows WHERE grid_id = ?').get(gridId)).toEqual({ n: file === safety ? 0 : 2 })
      } finally { db.close() }
    }
  })

  it('restores database to exact state at backup time', async () => {
    // Seed 10 clients with cell data
    const { gridId, columnIds, rowIds } = seedGrid(t.db, { rowCount: 10, columnCount: 2 })
    const colId = columnIds[0]
    const ins = t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)')
    for (let i = 0; i < 10; i++) {
      ins.run(rowIds[i], colId, `Client-${i}`)
    }
    t.db.close()

    // Create backup
    const backupPath = join(backupDir, 'restore-db-test.db')
    copyFileSync(t.dbPath, backupPath)

    // Modify: delete 7 clients, add 3 new ones
    const db2 = openTestDb(t.dbPath)
    for (let i = 0; i < 7; i++) {
      db2.prepare('DELETE FROM rows WHERE id = ?').run(rowIds[i])
    }
    for (let i = 0; i < 3; i++) {
      db2.prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, ?, datetime('now'), datetime('now'))").run(gridId, 100 + i)
    }
    const countAfterMod = (db2.prepare('SELECT COUNT(*) as c FROM rows WHERE grid_id = ?').get(gridId) as { c: number }).c
    expect(countAfterMod).toBe(6) // 10 - 7 + 3
    db2.close()

    // Call the real restoreFromDb — it creates a safety backup, removes WAL/SHM, and overwrites
    // Re-set bridge since db2 was closed; bridge just needs to not throw on close
    setDatabaseBridge({
      closeDatabase: () => {},
      getDb: () => { throw new Error('DB closed') },
    })
    const safetyPath = await restoreFromDb(backupPath)
    expect(existsSync(safetyPath)).toBe(true)

    // Verify: all 10 original clients are back
    const db3 = openTestDb(t.dbPath)
    const countAfterRestore = (db3.prepare('SELECT COUNT(*) as c FROM rows WHERE grid_id = ?').get(gridId) as { c: number }).c
    expect(countAfterRestore).toBe(10)

    // Verify cell data survived
    const cells = db3.prepare('SELECT value FROM cells WHERE column_id = ? ORDER BY value').all(colId) as { value: string }[]
    expect(cells.map(c => c.value)).toEqual(
      Array.from({ length: 10 }, (_, i) => `Client-${i}`).sort()
    )
    db3.close()
  })

  it('keeps only the newest three safety copies made before restores (S4)', async () => {
    t.db.close()
    const backupPath = join(backupDir, 'prune-test.db')
    copyFileSync(t.dbPath, backupPath)
    setDatabaseBridge({ closeDatabase: () => {}, getDb: () => { throw new Error('DB closed') } })
    const first = await restoreFromDb(backupPath)
    const dir = join(first, '..')
    for (const day of ['01', '02', '03', '04']) writeFileSync(join(dir, `pulse-pre-restore-2020-01-${day}_10-00-00.db`), 'old')
    writeFileSync(join(dir, 'pulse-auto-2020-01-01_10-00-00.db'), 'auto')
    const latest = await restoreFromDb(backupPath)
    const left = readdirSync(dir).filter(f => f.startsWith('pulse-pre-restore-'))
    expect(left).toHaveLength(3)
    expect(left).toContain(basename(latest))
    expect(left).not.toContain('pulse-pre-restore-2020-01-01_10-00-00.db')
    // Other backups are left alone
    expect(existsSync(join(dir, 'pulse-auto-2020-01-01_10-00-00.db'))).toBe(true)
  })

  it('safety backup created before restore is a valid DB with modified state', async () => {
    const { gridId } = seedGrid(t.db, { rowCount: 5, columnCount: 1 })
    t.db.close()

    // Backup original state
    const backupPath = join(backupDir, 'original.db')
    copyFileSync(t.dbPath, backupPath)

    // Modify: add 3 more rows
    const db2 = openTestDb(t.dbPath)
    for (let i = 0; i < 3; i++) {
      db2.prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, ?, datetime('now'), datetime('now'))").run(gridId, 100 + i)
    }
    db2.close()

    // Call the real restoreFromDb — creates safety backup of modified state, then overwrites
    setDatabaseBridge({
      closeDatabase: () => {},
      getDb: () => { throw new Error('DB closed') },
    })
    const safetyPath = await restoreFromDb(backupPath)

    // Safety backup should have the modified state (8 rows)
    const dbSafety = openTestDb(safetyPath)
    const safetyCount = (dbSafety.prepare('SELECT COUNT(*) as c FROM rows WHERE grid_id = ?').get(gridId) as { c: number }).c
    expect(safetyCount).toBe(8)
    dbSafety.close()

    // Restored DB should have original state (5 rows)
    const db3 = openTestDb(t.dbPath)
    const restoredCount = (db3.prepare('SELECT COUNT(*) as c FROM rows WHERE grid_id = ?').get(gridId) as { c: number }).c
    expect(restoredCount).toBe(5)
    db3.close()
  })

  it('throws if backup file does not exist', async () => {
    t.db.close()
    const fakePath = join(backupDir, 'nonexistent.db')
    expect(existsSync(fakePath)).toBe(false)

    // Call the real restoreFromDb — it should throw 'Backup file not found'
    await expect(restoreFromDb(fakePath)).rejects.toThrow('Backup file not found')
  })

  it.each(['-wal', '-journal'])('refuses to replace a closed workspace with a nonempty %s', async suffix => {
    const { destPath } = await runManualBackup(join(t.tmpDir, 'out', 'closed'))
    t.db.close()
    setDatabaseBridge({ closeDatabase: () => {}, getDb: () => { throw new Error('DB closed') } })
    const raw = join(backupDir, 'previous.db')
    copyFileSync(t.dbPath, raw)
    writeFileSync(t.dbPath + suffix, 'recent changes')
    await expect(restoreFromDb(raw)).rejects.toMatchObject({ code: 'WAL_BUSY' })
    await expect(restoreFromPulseBackup(destPath)).rejects.toMatchObject({ code: 'WAL_BUSY' })
    expect(readFileSync(t.dbPath + suffix, 'utf8')).toBe('recent changes')
    expect(readdirSync(backupDir)).toEqual(['previous.db'])
  })

  it('does not install a raw backup that needs its own journal', async () => {
    const source = join(backupDir, 'unfinished.db')
    writeFileSync(source, 'older checkpoint')
    writeFileSync(source + '-wal', 'newer edits')
    await expect(restoreFromDb(source)).rejects.toMatchObject({ code: 'WAL_BUSY' })
    expect(t.db.open).toBe(true)
    expect(readdirSync(backupDir).sort()).toEqual(['unfinished.db', 'unfinished.db-wal'])
  })

  it('removes an empty WAL and stale SHM before overwriting to prevent journal replay', async () => {
    seedGrid(t.db, { rowCount: 3, columnCount: 1 })
    // Force WAL file creation by writing data
    t.db.prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (1, 99, datetime('now'), datetime('now'))").run()
    // WAL checkpoint to ensure WAL file exists
    t.db.pragma('wal_checkpoint(PASSIVE)')
    t.db.close()

    const backupPath = join(backupDir, 'backup-for-wal-test.db')
    copyFileSync(t.dbPath, backupPath)

    // Create fake WAL/SHM to simulate leftover journal
    writeFileSync(t.dbPath + '-wal', Buffer.alloc(0))
    writeFileSync(t.dbPath + '-shm', Buffer.alloc(1024))

    expect(existsSync(t.dbPath + '-wal')).toBe(true)
    expect(existsSync(t.dbPath + '-shm')).toBe(true)

    // Call the real restoreFromDb — it removes WAL/SHM before overwriting
    setDatabaseBridge({
      closeDatabase: () => {},
      getDb: () => { throw new Error('DB closed') },
    })
    await restoreFromDb(backupPath)

    expect(existsSync(t.dbPath + '-wal')).toBe(false)
    expect(existsSync(t.dbPath + '-shm')).toBe(false)

    // DB should still be openable and valid
    const db2 = openTestDb(t.dbPath)
    const count = (db2.prepare('SELECT COUNT(*) as c FROM rows').get() as { c: number }).c
    expect(count).toBeGreaterThanOrEqual(3)
    db2.close()
  })
})

// ── Verify (uses production-format databases: real key, real SQLCipher settings) ──

describe('verifyBackup', () => {
  it('isolates archive checks started in the same millisecond', async () => {
    const { withBackupDbFile } = await import('../src/main/backup')
    vi.useFakeTimers({ toFake: ['Date'] })
    const first = join(t.tmpDir, 'first.pulse-backup')
    const second = join(t.tmpDir, 'second.pulse-backup')
    await writeZip(first, { 'pulse.db': 'first' })
    await writeZip(second, { 'pulse.db': 'second' })
    const previews = await Promise.all([first, second].map(path =>
      withBackupDbFile(path, file => ({ file, content: readFileSync(file, 'utf8') }))))
    expect(previews[0]!.file).not.toBe(previews[1]!.file)
    expect(previews.map(p => p.content)).toEqual(['first', 'second'])
    expect(readdirSync(backupDir)).toEqual([])
  })

  it('a valid .db backup reports the app schema version and table count', async () => {
    const p = makeProdFormatBackupDb('verify-valid.db', 5)
    const result = await verifyBackup(p)
    expect(result).toMatchObject({ valid: true, schemaVersion: LATEST_SCHEMA })
    expect(result.tableCount).toBeGreaterThan(10)
  })

  it('a corrupt file is reported invalid with a reason', async () => {
    const corruptPath = join(backupDir, 'verify-corrupt.db')
    writeFileSync(corruptPath, Buffer.alloc(2048, 0xDE))
    const result = await verifyBackup(corruptPath)
    expect(result.valid).toBe(false)
    expect(result.error).toBeTruthy()
  })

  it('a missing file reports file not found', async () => {
    const result = await verifyBackup(join(backupDir, 'does-not-exist-at-all.db'))
    expect(result).toEqual({ valid: false, error: 'File not found' })
  })

  it('a database encrypted with a different key is invalid (and not "another Pulse" without a key envelope)', async () => {
    const p = makeProdFormatBackupDb('verify-wrong-key.db', 1, 'f'.repeat(64))
    const result = await verifyBackup(p)
    expect(result.valid).toBe(false)
    expect(result.otherPulse).toBe(false)
  })

  it('a .pulse-backup from another Pulse (other key, key envelope inside) is flagged as such', async () => {
    const p = makeProdFormatBackupDb('other.db', 1, 'e'.repeat(64))
    const zip = join(t.tmpDir, 'other.pulse-backup')
    await writeZip(zip, { 'pulse.db': { file: p }, 'key-envelope.json': '{}' })
    const result = await verifyBackup(zip)
    expect(result.valid).toBe(false)
    expect(result.otherPulse).toBe(true)
  })

  it('a valid .pulse-backup verifies: hash checked, database opened', async () => {
    const p = makeProdFormatBackupDb('zip-src.db', 4)
    const zip = join(t.tmpDir, 'verify.pulse-backup')
    await writeZip(zip, {
      'pulse.db': { file: p },
      'backup-meta.json': JSON.stringify({ backupType: 'manual', dbFilename: 'pulse.db', dbSha256: sha256(p) }),
    })
    const result = await verifyBackup(zip)
    expect(result).toMatchObject({ valid: true, schemaVersion: LATEST_SCHEMA })
    expect(readdirSync(backupDir).filter(f => f.startsWith('verify-tmp-'))).toEqual([])
  })

  it('a .pulse-backup whose database does not match its recorded hash is reported corrupt', async () => {
    const p = makeProdFormatBackupDb('zip-bad-hash.db', 2)
    const zip = join(t.tmpDir, 'bad-hash.pulse-backup')
    await writeZip(zip, {
      'pulse.db': { file: p },
      'backup-meta.json': JSON.stringify({ dbSha256: 'a'.repeat(64) }),
    })
    const result = await verifyBackup(zip)
    expect(result.valid).toBe(false)
    expect(result.error).toMatch(/hash mismatch/)
  })

  it('a .pulse-backup without a database entry is invalid', async () => {
    const zip = join(backupDir, 'verify-no-db.pulse-backup')
    await writeZip(zip, { 'notes.txt': 'Not a database', 'backup-meta.json': JSON.stringify({ backupType: 'manual' }) })
    expect(await verifyBackup(zip)).toEqual({ valid: false, error: 'No database file found in archive' })
  })
})

// ── Layer 2: scheduled backups ───────────────────────────────────────────────

describe('Scheduled backups', () => {
  const scheduledFiles = (dir: string): string[] => existsSync(dir) ? readdirSync(dir).filter(f => f.startsWith('pulse-scheduled-')) : []

  it('default config has correct values', () => {
    const config = getScheduledConfig()
    expect(config.enabled).toBe(false)
    expect(config.intervalHours).toBe(24)
    expect(config.destinationDir).toBe(backupDir)
    expect(config.lastRunISO).toBeNull()
  })

  it('set and get round-trip preserves all fields', () => {
    setScheduledConfig({ enabled: true, intervalHours: 168, destinationDir: '/my/backup/folder', lastRunISO: '2026-03-01T10:00:00.000Z' })
    expect(getScheduledConfig()).toEqual({ enabled: true, intervalHours: 168, destinationDir: '/my/backup/folder', lastRunISO: '2026-03-01T10:00:00.000Z' })
  })

  it('does not run before the interval has passed', async () => {
    const dest = join(t.tmpDir, 'scheduled')
    const lastRunISO = new Date(Date.now() - 23 * 3600_000).toISOString()
    setScheduledConfig({ enabled: true, intervalHours: 24, destinationDir: dest, lastRunISO })
    await checkAndRunScheduled()
    expect(scheduledFiles(dest)).toEqual([])
    expect(getScheduledConfig().lastRunISO).toBe(lastRunISO)
  })

  it('runs once the interval has passed, and records the run', async () => {
    seedGrid(t.db, { rowCount: 3, columnCount: 1 })
    const dest = join(t.tmpDir, 'scheduled')
    const lastRunISO = new Date(Date.now() - 25 * 3600_000).toISOString()
    setScheduledConfig({ enabled: true, intervalHours: 24, destinationDir: dest, lastRunISO })
    await checkAndRunScheduled()
    const files = scheduledFiles(dest)
    expect(files).toHaveLength(1)
    expect(files[0]).toMatch(/^pulse-scheduled-\d{8}-\d{6}\.pulse-backup$/)
    const cfg = getScheduledConfig()
    expect(Date.parse(cfg.lastRunISO ?? '')).toBeGreaterThan(Date.parse(lastRunISO))
    expect(cfg.lastError).toBeNull()
    const entries = await readZip(join(dest, files[0] ?? 'missing'))
    expect(entries.has('test.db')).toBe(true)
  })

  it('runs straight away when it has never run', async () => {
    const dest = join(t.tmpDir, 'scheduled-first')
    setScheduledConfig({ enabled: true, intervalHours: 24, destinationDir: dest, lastRunISO: null })
    await checkAndRunScheduled()
    expect(scheduledFiles(dest)).toHaveLength(1)
  })

  it('writes one backup at a time: "Run now" and a tick during a run share it', async () => {
    seedGrid(t.db, { rowCount: 3, columnCount: 1 })
    const dest = join(t.tmpDir, 'scheduled-once')
    setScheduledConfig({ enabled: true, intervalHours: 24, destinationDir: dest, lastRunISO: null })
    const [a, b] = await Promise.all([runScheduledBackupNow(), runScheduledBackupNow(), checkAndRunScheduled()])
    expect(a.ran).toBe(true)
    expect(b).toEqual(a)
    expect(scheduledFiles(dest)).toHaveLength(1)
    // Finished: the next one is a new backup again
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 2000)
    expect((await runScheduledBackupNow()).ran).toBe(true)
    expect(scheduledFiles(dest)).toHaveLength(2)
  })

  it('never runs while turned off', async () => {
    const dest = join(t.tmpDir, 'scheduled-off')
    setScheduledConfig({ enabled: false, intervalHours: 24, destinationDir: dest, lastRunISO: null })
    await checkAndRunScheduled()
    expect(scheduledFiles(dest)).toEqual([])
    expect(getScheduledConfig().lastRunISO).toBeNull()
  })
})

// ── Backup info ──────────────────────────────────────────────────────────────

describe('getBackupInfo', () => {
  it('returns count and newest/oldest across several auto-backups', () => {
    const names = ['pulse-auto-20260301-080000.db', 'pulse-auto-20260301-120000.db', 'pulse-auto-20260301-160000.db', 'pulse-auto-20260301-200000.db']
    for (const name of names) writeFileSync(join(backupDir, name), 'x')
    const info = getBackupInfo()
    expect(info.layer1.count).toBe(4)
    expect(info.layer1.dir).toBe(backupDir)
    expect(info.layer1.newest).toBe(join(backupDir, 'pulse-auto-20260301-200000.db'))
    expect(info.layer1.oldest).toBe(join(backupDir, 'pulse-auto-20260301-080000.db'))
    expect(info.lastAutoBackup).toBe(info.layer1.newest)
  })

  it('returns empty info when no backups exist', () => {
    const info = getBackupInfo()
    expect(info.layer1.count).toBe(0)
    expect(info.layer1.newest).toBeNull()
    expect(info.layer1.oldest).toBeNull()
    expect(info.lastAutoBackup).toBeNull()
    expect(info.lastAutoBackupFailed).toBe(false)
    expect(info.lastAutoBackupError).toBeNull()
  })

  it('ignores files that are not auto-backups', () => {
    writeFileSync(join(backupDir, 'pulse-auto-20260301-100000.db'), 'x')
    writeFileSync(join(backupDir, 'pulse-auto-20260301-110000.db'), 'x')
    writeFileSync(join(backupDir, 'pulse-scheduled-20260301.pulse-backup'), Buffer.alloc(64))
    writeFileSync(join(backupDir, 'random-file.txt'), 'not a backup')
    writeFileSync(join(backupDir, 'pulse-pre-migration-v1-to-v2-20260301-090000.db'), Buffer.alloc(64))
    const info = getBackupInfo()
    expect(info.layer1.count).toBe(2)
    expect(info.layer1.newest).toBe(join(backupDir, 'pulse-auto-20260301-110000.db'))
    expect(info.layer1.oldest).toBe(join(backupDir, 'pulse-auto-20260301-100000.db'))
  })

  it('reports lastAutoBackupFailed: true when status store throws', async () => {
    t.db.close()

    // Seed a valid auto-backup so layer1 data is populated
    copyFileSync(t.dbPath, join(backupDir, 'pulse-auto-20260301-120000.db'))

    // First, record a success so the store's singleton is initialized
    recordAutoBackupSuccess()

    // Import the mock Store the same way backup.ts does (ESM import)
    // so we get the same prototype reference
    const { default: Store } = await import('electron-store')
    const origGet = Store.prototype.get
    Store.prototype.get = () => { throw new Error('store corrupted') }

    try {
      const info = getBackupInfo()
      expect(info.lastAutoBackupFailed).toBe(true)
      expect(info.lastAutoBackupError).toBe('store corrupted')
    } finally {
      Store.prototype.get = origGet
    }
  })
})

describe('pruneBackups', () => {
  it('keeps only the newest N files with the prefix and suffix, leaving other files alone', () => {
    for (let i = 0; i < 7; i++) writeFileSync(join(backupDir, `pulse-scheduled-20260222-12000${i}.pulse-backup`), 'x')
    writeFileSync(join(backupDir, 'pulse-auto-20200101-000000.db'), 'x')
    pruneBackups(backupDir, 'pulse-scheduled-', '.pulse-backup', 5)
    const remaining = readdirSync(backupDir).filter(f => f.startsWith('pulse-scheduled-')).sort()
    expect(remaining).toEqual([2, 3, 4, 5, 6].map(i => `pulse-scheduled-20260222-12000${i}.pulse-backup`))
    expect(existsSync(join(backupDir, 'pulse-auto-20200101-000000.db'))).toBe(true)
  })
})

describe('pruneBackups by time (A24-13)', () => {
  it('pre-migration copies are pruned by their time stamp, not by the version text', () => {
    const names = [
      'pulse-pre-migration-v9-to-v10-20250101-100000.db',
      'pulse-pre-migration-v10-to-v11-20250201-100000.db',
      'pulse-pre-migration-v20-to-v21-20250301-100000.db',
      'pulse-pre-migration-v30-to-v31-20250401-100000.db',
      'pulse-pre-migration-v40-to-v41-20250501-100000.db',
      'pulse-pre-migration-v46-to-v47-20250601-100000.db',
      'pulse-pre-migration-v47-to-v48-20260101-100000.db',
    ]
    for (const n of names) writeFileSync(join(backupDir, n), 'x')
    pruneBackups(backupDir, 'pulse-pre-migration-', '.db', 5)
    const left = readdirSync(backupDir).filter(f => f.startsWith('pulse-pre-migration-')).sort()
    expect(left).toEqual(names.slice(2).sort())
  })
})

describe('Auto-backup tiered retention', () => {
  it('keeps backups from earlier days even after many quits in one day', () => {
    const files = [
      // Good copies from last week and last month
      'pulse-auto-20260901-090000.db',
      'pulse-auto-20260920-090000.db',
      'pulse-auto-20260925-090000.db',
      // A bad day: ten open/close cycles
      ...Array.from({ length: 10 }, (_, i) => `pulse-auto-20260930-1${String(i).padStart(1, '0')}0000.db`),
    ]
    const keep = selectAutoBackupsToKeep(files)
    expect(keep.has('pulse-auto-20260925-090000.db')).toBe(true)
    expect(keep.has('pulse-auto-20260920-090000.db')).toBe(true)
    expect(keep.has('pulse-auto-20260901-090000.db')).toBe(true)
    expect(keep.has('pulse-auto-20260930-190000.db')).toBe(true) // newest
    expect(keep.has('pulse-auto-20260930-100000.db')).toBe(false) // oldest of the bad day
  })

  it('caps the total at 16 files', () => {
    const files: string[] = []
    for (let d = 1; d <= 60; d++) {
      const dt = new Date(Date.UTC(2026, 0, d))
      const ymd = dt.toISOString().slice(0, 10).replace(/-/g, '')
      files.push(`pulse-auto-${ymd}-080000.db`, `pulse-auto-${ymd}-170000.db`)
    }
    expect(selectAutoBackupsToKeep(files).size).toBeLessThanOrEqual(16)
  })
})

describe('crash leftovers in Pulse\'s own folders (A24-12)', () => {
  it('cleans only the current portable folder, even before the saved database path refreshes', () => {
    const previous = join(t.tmpDir, 'previous')
    _currentDbPath = join(previous, 'pulse.db')
    mkdirSync(join(previous, 'backups'), { recursive: true })
    const local = join(backupDir, 'pulse.db.tmp')
    const other = join(previous, 'backups', 'pulse.db.tmp')
    for (const p of [local, other]) {
      writeFileSync(p, 'old')
      utimesSync(p, 1, 1)
    }
    expect(cleanCrashLeftovers()).toBe(1)
    expect(existsSync(local)).toBe(false)
    expect(existsSync(other)).toBe(true)
  })

  it('removes extracted and half-copied databases over an hour old, and nothing newer or unrelated', () => {
    const now = Date.now()
    const old = (now - 2 * 60 * 60 * 1000) / 1000
    const age = (p: string) => { utimesSync(p, old, old); return p }
    const file = (dir: string, name: string, aged = true) => { const p = join(dir, name); writeFileSync(p, 'x'); return aged ? age(p) : p }
    const folder = (dir: string, name: string, aged = true) => {
      const p = join(dir, name); mkdirSync(p); writeFileSync(join(p, 'pulse.db'), 'secret'); return aged ? age(p) : p
    }
    const gone = [
      folder(backupDir, 'preview-tmp-1700000000000'), folder(backupDir, 'verify-tmp-1700000000001'),
      folder(backupDir, 'restore-tmp-1700000000002'), folder(t.tmpDir, 'restore-tmp-1700000000003'),
      file(t.tmpDir, 'pulse.db.tmp'), file(backupDir, 'pulse-pre-restore-20260101-100000.db.tmp'),
      file(backupDir, 'pulse-snapshot-1700000000000.db'), file(backupDir, 'pulse-manual.pulse-backup.tmp'),
    ]
    const kept = [
      folder(backupDir, 'restore-tmp-1800000000000', false), file(t.tmpDir, 'other.db.tmp', false),
      file(backupDir, 'pulse-auto-20260101-100000.db'), file(backupDir, 'pulse-pre-restore-20260101-100000.db'),
      file(backupDir, 'notes.tmp'), file(t.tmpDir, 'restore-tmp-1700000000009'), folder(t.tmpDir, 'pulse-files'),
    ]
    // A link named like a leftover is not followed or removed
    const outside = folder(t.tmpDir, 'outside')
    symlinkSync(outside, join(backupDir, 'verify-tmp-1700000000005'))

    expect(cleanCrashLeftovers(now)).toBe(gone.length)
    for (const p of gone) expect(existsSync(p)).toBe(false)
    for (const p of kept) expect(existsSync(p)).toBe(true)
    expect(existsSync(join(outside, 'pulse.db'))).toBe(true)
    expect(cleanCrashLeftovers(now)).toBe(0)
  })
})

describe('backup leftovers in the destination (P-006)', () => {
  const old = (Date.now() - 2 * 60 * 60 * 1000) / 1000
  const file = (dir: string, name: string, aged: boolean) => { const p = join(dir, name); writeFileSync(p, 'x'); if (aged) utimesSync(p, old, old); return p }

  it('removes snapshot copies and half-written archives over an hour old, and nothing else', () => {
    const dest = join(t.tmpDir, 'usb')
    mkdirSync(dest)
    const gone = [file(dest, 'pulse-snapshot-1700000000000.db', true), file(dest, 'pulse-scheduled-2026.pulse-backup.tmp', true)]
    const kept = [file(dest, 'pulse-snapshot-1800000000000.db', false), file(dest, 'pulse-scheduled-2027.pulse-backup.tmp', false),
      file(dest, 'pulse-scheduled-2026.pulse-backup', true), file(dest, 'my-snapshot.db', true), file(dest, 'notes.tmp', true),
      file(dest, 'pulse.db.tmp', true)]
    mkdirSync(join(dest, 'restore-tmp-1700000000000'))
    expect(cleanBackupLeftovers(dest)).toBe(2)
    for (const p of gone) expect(existsSync(p)).toBe(false)
    for (const p of kept) expect(existsSync(p)).toBe(true)
    expect(existsSync(join(dest, 'restore-tmp-1700000000000'))).toBe(true)
    expect(cleanBackupLeftovers(join(t.tmpDir, 'missing'))).toBe(0)
  })

  it('a scheduled run clears old leftovers in the destination and in Pulse\'s folder, and writes no snapshot there', async () => {
    seedGrid(t.db, { rowCount: 2, columnCount: 1 })
    const dest = join(t.tmpDir, 'usb-scheduled')
    mkdirSync(dest)
    const leftovers = [file(dest, 'pulse-snapshot-1700000000000.db', true), file(dest, 'pulse-scheduled-old.pulse-backup.tmp', true),
      file(backupDir, 'pulse-snapshot-1700000000001.db', true)]
    setScheduledConfig({ enabled: true, intervalHours: 24, destinationDir: dest, lastRunISO: null })
    await checkAndRunScheduled()
    for (const p of leftovers) expect(existsSync(p)).toBe(false)
    expect(readdirSync(dest)).toEqual([expect.stringMatching(/^pulse-scheduled-\d{8}-\d{6}\.pulse-backup$/)])
    expect(readdirSync(backupDir).filter(f => f.startsWith('pulse-snapshot-'))).toEqual([])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('takes the snapshot in Pulse\'s own backup folder, not the destination', async () => {
    const dest = join(t.tmpDir, 'usb-readonly-own')
    mkdirSync(dest)
    // Pulse's folder can't be written: the backup fails although the destination is fine
    chmodSync(backupDir, 0o500)
    try {
      setScheduledConfig({ enabled: true, intervalHours: 24, destinationDir: dest, lastRunISO: null })
      await checkAndRunScheduled()
      expect(getScheduledConfig().lastError).toBeTruthy()
      expect(readdirSync(dest)).toEqual([])
    } finally {
      chmodSync(backupDir, 0o700)
    }
  })
})

describe('size limits on what is read from a backup file (security sweep L3)', () => {
  afterEach(async () => { (await import('../src/main/backup')).setMaxBackupBytesForTests(null) })

  it('refuses a database entry bigger than the limit before writing any of it out', async () => {
    const { setMaxBackupBytesForTests, withBackupDbFile, getBackupDir } = await import('../src/main/backup')
    // Zeros compress to almost nothing: a small file that would unpack far bigger
    const bomb = join(t.tmpDir, 'bomb.pulse-backup')
    await writeZip(bomb, { 'pulse.db': Buffer.alloc(4 * 1024 * 1024), 'backup-meta.json': '{}' })
    expect(statSync(bomb).size).toBeLessThan(64 * 1024)
    setMaxBackupBytesForTests(1024 * 1024)
    const res = await verifyBackup(bomb)
    expect(res.valid).toBe(false)
    expect(res.error).toMatch(/larger than/)
    await expect(withBackupDbFile(bomb, () => 'opened')).rejects.toThrow(/larger than/)
    await expect(restoreFromPulseBackup(bomb)).rejects.toThrow(/larger than/)
    // Nothing unpacked was left behind
    const dir = getBackupDir()
    expect(existsSync(dir) ? readdirSync(dir).filter(n => /-tmp-/.test(n)) : []).toEqual([])
  })

  it('refuses a metadata entry over 64 KB instead of reading it into memory', async () => {
    const { getBackupMadeInfo } = await import('../src/main/backup')
    const big = join(t.tmpDir, 'big-meta.pulse-backup')
    await writeZip(big, { 'pulse.db': 'x', 'backup-meta.json': JSON.stringify({ created: new Date().toISOString(), pad: ' '.repeat(100 * 1024) }) })
    expect(await getBackupMadeInfo(big)).toEqual({ madeAt: null, appVersion: null })
    expect((await verifyBackup(big)).valid).toBe(false)
  })
})

describe('backup files are owner-only (security sweep L4)', () => {
  it('leaves unrelated temporary files alone and removes the new temp on a failed rename', async () => {
    const folder = join(t.tmpDir, 'Documents')
    const path = join(folder, 'my-backup.pulse-backup')
    mkdirSync(path, { recursive: true })
    writeFileSync(path + '.tmp', 'unrelated')
    await expect(runManualBackup(path)).rejects.toThrow()
    expect(readFileSync(path + '.tmp', 'utf8')).toBe('unrelated')
    expect(readdirSync(folder).sort()).toEqual([basename(path), basename(path) + '.tmp'])
  })

  it('"Back up now…" writes the .pulse-backup with mode 0600 where the file system has modes', async () => {
    if (process.platform === 'win32') return
    const out = join(t.tmpDir, 'Documents')
    mkdirSync(out, { recursive: true })
    const { destPath } = await runManualBackup(join(out, 'my-backup'))
    expect(statSync(destPath).mode & 0o777).toBe(0o600)
  })
})

describe('a full data drive, and how much room backups take', () => {
  const DATA_DRIVE = /drive that holds your Pulse data is full/

  it('a full disk during the snapshot names the data drive, not the backup folder', async () => {
    const full = Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' })
    setDatabaseBridge({
      closeDatabase: () => {},
      getDb: () => ({ pragma: (sql: string) => t.db.pragma(sql), exec: (sql: string) => t.db.exec(sql), prepare: () => ({ run: () => { throw full } }) }) as unknown as DatabaseBridge,
    })
    const err = await runManualBackup(join(t.tmpDir, 'usb', 'my-backup')).catch((e: unknown) => e)
    expect(describeBackupError(err)).toMatch(DATA_DRIVE)
    expect(describeBackupError(err)).not.toMatch(/choose a different folder/)
    expect(describeBackupError({ code: 'SQLITE_FULL' })).toMatch(DATA_DRIVE)
    // A full USB stick is still the backup drive
    expect(describeBackupError({ code: 'ENOSPC' })).toMatch(/backup drive is full/)
  })

  it('an auto-backup that fills the disk records the data drive as the reason', async () => {
    setDatabaseBridge({
      closeDatabase: () => {},
      getDb: () => ({
        pragma: (sql: string) => { if (sql.includes('wal_checkpoint')) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }); return t.db.pragma(sql) },
        exec: (sql: string) => t.db.exec(sql),
      }),
    })
    await expect(runAutoBackup()).rejects.toBeTruthy()
    expect(getBackupInfo().lastAutoBackupError).toMatch(DATA_DRIVE)
  })

  it('getBackupInfo adds up everything in Pulse\'s backups folder', () => {
    writeFileSync(join(backupDir, 'pulse-auto-20260301-080000.db'), Buffer.alloc(3000))
    writeFileSync(join(backupDir, 'pulse-pre-restore-20260301-090000.db'), Buffer.alloc(2000))
    writeFileSync(join(backupDir, 'pulse-scheduled-20260301-100000.pulse-backup'), Buffer.alloc(1000))
    const info = getBackupInfo()
    expect(info.backupFolderBytes).toBe(6000)
    expect(info.backupDriveFreeBytes).toBeGreaterThan(0)
  })
})

describe('safety copies survive a clock that went back a little', () => {
  /** A local YYYYMMDD-HHmmss stamp, as Pulse names its copies */
  function stampAt(d: Date): string {
    const p = (n: number): string => String(n).padStart(2, '0')
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  }
  /** Three copies made a few hours "later" than now: the clock was put back, or the person flew west */
  function writeLaterCopies(prefix: string, suffix: string, count: number): string[] {
    const names = Array.from({ length: count }, (_, i) => i + 2).map(h => `${prefix}${stampAt(new Date(Date.now() + h * 60 * 60 * 1000))}${suffix}`)
    for (const n of names) writeFileSync(join(backupDir, n), 'made before the clock went back')
    return names
  }

  it('restoreFromDb keeps the safety copy it just made, so the copy it names exists', async () => {
    t.db.close()
    const backupPath = join(backupDir, 'clock-back.db')
    copyFileSync(t.dbPath, backupPath)
    setDatabaseBridge({ closeDatabase: () => {}, getDb: () => { throw new Error('DB closed') } })
    writeLaterCopies('pulse-pre-restore-', '.db', 3)
    const safetyPath = await restoreFromDb(backupPath)
    expect(existsSync(safetyPath)).toBe(true)
    expect(readdirSync(backupDir).filter(f => f.startsWith('pulse-pre-restore-') && f.endsWith('.db'))).toHaveLength(3)
  })

  it('restoreFromPulseBackup keeps the safety copy it just made', async () => {
    seedGrid(t.db, { rowCount: 2, columnCount: 1 })
    const { destPath } = await runManualBackup(join(t.tmpDir, 'out', 'clock-back'))
    writeLaterCopies('pulse-pre-restore-', '.db', 3)
    const safetyPath = await restoreFromPulseBackup(destPath)
    expect(existsSync(safetyPath)).toBe(true)
  })

  it('a backup before a template update keeps the copy it just made', async () => {
    writeLaterCopies('pulse-before-update-', '.pulse-backup', 5)
    const dest = await backupBeforeUpdate()
    expect(existsSync(dest)).toBe(true)
    expect(readdirSync(backupDir).filter(f => f.startsWith('pulse-before-update-'))).toHaveLength(5)
  })

  it('a copy before a schema upgrade keeps the copy it just made', () => {
    writeLaterCopies('pulse-pre-migration-v1-to-v2-', '.db', 5)
    runPreMigrationBackup(55, 56, t.dbPath, t.db)
    const made = readdirSync(backupDir).filter(f => f.startsWith('pulse-pre-migration-v55-to-v56-'))
    expect(made).toHaveLength(1)
    expect(readdirSync(backupDir).filter(f => f.startsWith('pulse-pre-migration-'))).toHaveLength(5)
  })

  it('keeps the original across partial upgrades and bounds copies even after many retries', () => {
    runPreMigrationBackup(30, 56, t.dbPath, t.db)
    const copies = (): string[] => readdirSync(backupDir).filter(f => f.startsWith('pulse-pre-migration-'))
    const original = join(backupDir, copies()[0]!)
    const bytes = readFileSync(original)
    for (let retry = 0; retry < 8; retry++) {
      t.db.prepare('UPDATE app_meta SET value = ? WHERE key = ?').run(String(40 + retry), 'schema_version')
      runPreMigrationBackup(40 + retry, 56, t.dbPath, t.db)
      expect(readFileSync(original).equals(bytes)).toBe(true)
      expect(copies()).toHaveLength(2)
      expect(copies().some(f => f.startsWith(`pulse-pre-migration-v${40 + retry}-to-v56-`))).toBe(true)
    }
    finishMigrationBackup(t.dbPath)
    expect(copies().some(f => /-(pending|retry)\.db$/.test(f))).toBe(false)
    expect(copies().some(f => readFileSync(join(backupDir, f)).equals(bytes))).toBe(true)
    runPreMigrationBackup(56, 57, t.dbPath, t.db)
    expect(copies()).toHaveLength(3)
    expect(copies().find(f => f.endsWith('-pending.db'))).toMatch(/^pulse-pre-migration-v56-to-v57-/)
  })
})

describe('restoreDone: a lock waits for a restore', () => {
  it('resolves at once with no restore, and only after a running one ends (even a failed one)', async () => {
    await restoreDone()
    let finish!: (v: string) => void
    const running = whileRestoring(() => new Promise<string>((_r, rej) => { finish = () => rej(new Error('damaged')) }))
    let waited = false
    const lock = restoreDone().then(() => { waited = true })
    await new Promise(r => setTimeout(r, 10))
    expect(waited).toBe(false)
    finish('x')
    await expect(running).rejects.toThrow('damaged')
    await lock
    expect(waited).toBe(true)
  })
})

describe('"Erase everything" while a backup is being written', () => {
  it('the backup is stopped before its file is put in place, and records nothing in the erased settings', async () => {
    seedGrid(t.db, { rowCount: 5, columnCount: 2 })
    const dest = join(t.tmpDir, 'scheduled-erase')
    setScheduledConfig({ enabled: true, intervalHours: 24, destinationDir: dest, lastRunISO: null })
    const running = runScheduledBackupNow()
    await stopBackupsForErase(10_000)
    const result = await running
    expect(result.ran).toBe(false)
    const written = existsSync(dest) ? readdirSync(dest).filter(f => f.startsWith('pulse-scheduled-')) : []
    expect(written).toEqual([])
    expect(getScheduledConfig().lastError ?? null).toBeNull()
    expect(getScheduledConfig().lastRunISO).toBeNull()
    // Backups made after the erase are kept as usual
    const { destPath } = await runManualBackup(join(t.tmpDir, 'out', 'after-erase'))
    expect(existsSync(destPath)).toBe(true)
  })
})

describe('one restore at a time', () => {
  it('a second restore is refused while one runs, and a lock still waits for the first', async () => {
    let finish!: () => void
    const first = whileRestoring(() => new Promise<void>(r => { finish = r }))
    let secondRan = false
    await expect(whileRestoring(async () => { secondRan = true })).rejects.toThrow('A restore is already under way')
    expect(secondRan).toBe(false)
    let waited = false
    const lock = restoreDone().then(() => { waited = true })
    await new Promise(r => setTimeout(r, 10))
    expect(waited).toBe(false)
    finish()
    await first
    await lock
    expect(waited).toBe(true)
    // Once it ended, the next restore runs
    await expect(whileRestoring(async () => 'ran')).resolves.toBe('ran')
  })
})

describe('a restore that never finishes', () => {
  it('holds a lock only up to the time limit, then changes nothing when it carries on', async () => {
    seedGrid(t.db, { rowCount: 3, columnCount: 1 })
    const { destPath } = await runManualBackup(join(t.tmpDir, 'out', 'stalled'))
    t.db.pragma('wal_checkpoint(TRUNCATE)')
    const before = readFileSync(t.dbPath)
    let release!: () => void
    const stalled = new Promise<void>(r => { release = r })
    // The backup's drive stops answering before the restore reads it
    const restoring = whileRestoring(async () => { await stalled; return restoreFromPulseBackup(destPath) })
    const outcome = restoring.then(() => 'restored', (e: unknown) => (e as Error).message)

    const started = Date.now()
    await restoreDone(30)
    expect(Date.now() - started).toBeLessThan(1000)
    // The lock went ahead; later locks don't wait again for the same stalled restore
    const again = Date.now()
    await restoreDone(5_000)
    expect(Date.now() - again).toBeLessThan(500)

    release()
    expect(await outcome).toBe(LOCKED_DURING_RESTORE)
    expect(readFileSync(t.dbPath).equals(before)).toBe(true)
    // It counts as over, so the next restore isn't refused
    await expect(whileRestoring(async () => 'ran')).resolves.toBe('ran')
  })
})

describe('a clock that was ahead, then put right', () => {
  const NOW = new Date(2026, 1, 22, 12, 0, 0)
  const DAY = 24 * 60 * 60 * 1000
  // A year ahead, each in its own day and week, so they could fill every newest, day and week place
  const futureNames = Array.from({ length: 16 }, (_, i) => `pulse-auto-2027${String(Math.floor(i / 2) + 1).padStart(2, '0')}${i % 2 ? '15' : '01'}-090000.db`)

  it('selectAutoBackupsToKeep keeps the current copy when future-dated names would fill every place', () => {
    const current = 'pulse-auto-20260222-120000.db'
    const keep = selectAutoBackupsToKeep([...futureNames, current], NOW.getTime())
    expect(keep.has(current)).toBe(true)
    expect(keep.size).toBeLessThanOrEqual(16)
  })

  it('a copy dated less than a day ahead still ranks as the newest (a clock a little off)', () => {
    const sameDay = Array.from({ length: 6 }, (_, i) => `pulse-auto-20260222-0${i}0000.db`)
    const keep = selectAutoBackupsToKeep(['pulse-auto-20260222-180000.db', ...sameDay], NOW.getTime())
    expect(keep.has('pulse-auto-20260222-180000.db')).toBe(true)
    expect(keep.has('pulse-auto-20260222-000000.db')).toBe(false)
  })

  it('runAutoBackup never prunes the backup it just wrote', async () => {
    for (const f of futureNames) writeFileSync(join(backupDir, f), 'made while the clock was a year ahead')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)

    await runAutoBackup()

    expect(autoFiles()).toContain('pulse-auto-20260222-120000.db')
    expect(autoFiles().length).toBeLessThanOrEqual(16)
  })

  it('pruneBackups ranks future-dated names as the oldest', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const future = Array.from({ length: 5 }, (_, i) => `pulse-scheduled-2027010${i + 1}-100000.pulse-backup`)
    const current = ['pulse-scheduled-20260220-100000.pulse-backup', 'pulse-scheduled-20260221-100000.pulse-backup']
    for (const f of [...future, ...current]) writeFileSync(join(backupDir, f), 'x')
    pruneBackups(backupDir, 'pulse-scheduled-', '.pulse-backup', 5)
    const left = readdirSync(backupDir).filter(f => f.startsWith('pulse-scheduled-'))
    expect(left).toEqual(expect.arrayContaining(current))
    expect(left).toHaveLength(5)
  })

  it('a scheduled backup whose last run is dated a year ahead runs now', async () => {
    const dest = join(t.tmpDir, 'scheduled-clock')
    const ahead = new Date(Date.now() + 365 * DAY).toISOString()
    setScheduledConfig({ enabled: true, intervalHours: 24, destinationDir: dest, lastRunISO: ahead })
    await checkAndRunScheduled()
    expect(readdirSync(dest).filter(f => f.startsWith('pulse-scheduled-'))).toHaveLength(1)
    expect(Date.parse(getScheduledConfig().lastRunISO ?? '')).toBeLessThan(Date.parse(ahead))
  })

  it('an off-computer backup dated ahead of now is reported as none, so the reminder shows', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2027, 1, 22, 12, 0, 0))
    recordOffsiteBackup('/usb/pulse.pulse-backup')
    vi.setSystemTime(NOW)
    expect(getBackupHealth().lastOffsiteISO).toBeNull()
  })

  it('the lock-time auto-backup is not held back by a last success dated ahead of now', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2027, 1, 22, 12, 0, 0))
    recordAutoBackupSuccess()
    vi.setSystemTime(NOW)
    runAutoBackupOnLock()
    await vi.waitFor(() => expect(autoFiles()).toContain('pulse-auto-20260222-120000.db'))
  })
})
