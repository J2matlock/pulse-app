/**
 * database.ts — SQLCipher connection, migrations, and query helpers.
 *
 * Uses better-sqlite3-multiple-ciphers (synchronous API, SQLCipher 4 compatible).
 * All DB access happens here — the renderer NEVER touches SQLite directly.
 */

import BetterSqlite3 from 'better-sqlite3-multiple-ciphers'
import type { Database as BetterSqlite3DB } from 'better-sqlite3-multiple-ciphers'
import { logger } from './logger'
import { join } from 'path'
import { accessSync, chmodSync, constants, statSync } from 'fs'
import Store from 'electron-store'
import { ensurePrivateDir, privateStoreOptions, tightenStore } from './private-files'
import { getDbKey, setStoredDbPath, isPasswordSetup } from './auth'
import { clearContactsStmtCache } from './contacts'
import { logNonFatal } from './ipc/ipc-utils'
import { detectCloudSyncService, detectUnsafeWindowsFolder } from '../shared/cloudSync'
import type { DbOpenFailureKind } from '../shared/dbOpen'
import { storageOpenFailure } from './open-storage'
import { finishMigrationBackup, runPreMigrationBackup, setDatabaseBridge } from './backup'
import { applyCipherSettings } from './cipher-settings'
import { MIGRATIONS, applyMigration } from './migration-list'
import { rowsPurgedHooks, purgeRecordLeftovers, pruneAfterPurge, scheduleReclaimFreePages } from './purge-hooks'
import { linkColumnSpecs, linkSelectSql, linkSpecKey, type LinkColumnSpec } from '../shared/links'
import { fileCountColumnIds } from '../shared/attachments'
import { LIVE_ROW, NOT_TRASHED_ROW } from '../shared/liveRecords'
import { gridWorkedOut, workedOutKey, clearWorkedOutCache } from './worked-out'

/**
 * Validate and set the SQLCipher encryption key on a database connection.
 * Validates hex format before interpolation (defense-in-depth).
 */
export function setEncryptionKey(database: BetterSqlite3DB, hexKey: string): void {
  if (!/^[0-9a-f]{64}$/.test(hexKey)) throw new Error('Invalid database key format')
  database.pragma(`key='${hexKey}'`)
}

/**
 * Re-encrypt an open database with a new key (P-001), so an old password, a
 * revoked recovery key or an old backup's key envelope no longer opens it.
 * SQLite3 Multiple Ciphers documents rekey as unsupported in WAL mode, so the
 * WAL is folded in and the journal goes to DELETE first: the rekey is then one
 * rollback-journal transaction (a crash part way leaves a hot journal that the
 * old key rolls back), and WAL comes back on afterwards.
 */
export function rekeyDatabase(newHexKey: string, database: BetterSqlite3DB = getDb()): void {
  if (!/^[0-9a-f]{64}$/.test(newHexKey)) throw new Error('Invalid database key format')
  database.pragma('wal_checkpoint(TRUNCATE)')
  database.pragma('journal_mode = DELETE')
  try {
    // Validated hex above, as in setEncryptionKey: pragma() takes no parameters
    database.pragma(`rekey='${newHexKey}'`)
  } finally {
    database.pragma('journal_mode = WAL')
  }
}

/**
 * Whether `hexKey` opens the database file, on a connection of its own that is
 * closed again. Opening with the right key also rolls back a hot journal left
 * by a rekey that was cut short; a wrong key leaves the file as it was.
 * A storage failure throws so callers can't mistake it for a rejected key.
 */
export function databaseOpensWithKey(hexKey: string, dbPath: string = resolveDatabasePath()): boolean {
  try {
    withOwnerOnlyUmask(() => openWithKey(dbPath, hexKey)).close()
    return true
  } catch (err) {
    const failure = asOpenError(err, 'unreadable')
    if (failure.kind !== 'unreadable' && failure.kind !== 'missing') throw failure
    logNonFatal('database', 'probe database key', err)
    return false
  }
}

/** Re-encrypt the database file from one key to another on a connection of its own (rekey rollback, P-001). */
export function rekeyDatabaseFile(fromHexKey: string, toHexKey: string, dbPath: string = resolveDatabasePath()): void {
  const database = withOwnerOnlyUmask(() => openWithKey(dbPath, fromHexKey))
  try {
    rekeyDatabase(toHexKey, database)
  } finally {
    database.close()
  }
}

let db: BetterSqlite3DB | null = null
let cleanupTimer: ReturnType<typeof setTimeout> | null = null

// ── Prepared statement cache ─────────────────────────────────────────────────
// Avoids re-compiling SQL on every call. Invalidated when the DB connection changes.
const stmtCache = new Map<string, import('better-sqlite3-multiple-ciphers').Statement>()
const STMT_CACHE_MAX = 128
const CELL_HISTORY_MAX_PER_CELL = 50
const TRASH_PURGE_DAYS = 30
const DEFERRED_CLEANUP_DELAY_MS = 15_000

export function cachedStmt(key: string, sql: string): import('better-sqlite3-multiple-ciphers').Statement {
  const existing = stmtCache.get(key)
  if (existing) {
    // Collision assertion: same key must always map to same SQL
    if (existing.source !== sql) {
      throw new Error(`Stmt cache collision: key="${key}"`)
    }
    // Move to end (most recently used) — Map insertion order trick for LRU
    stmtCache.delete(key)
    stmtCache.set(key, existing)
    return existing
  }
  const stmt = getDb().prepare(sql)
  if (stmtCache.size >= STMT_CACHE_MAX) {
    // Evict least recently used (first in Map)
    const firstKey = stmtCache.keys().next().value
    if (firstKey !== undefined) stmtCache.delete(firstKey)
  }
  stmtCache.set(key, stmt)
  return stmt
}

function clearStmtCache(): void {
  stmtCache.clear()
}

// Close hooks — allow other modules to register cleanup without circular imports.
// E.g. ipc-cell.ts registers its column metadata cache clear here.
const _closeHooks: Array<() => void> = []
export function registerCloseHook(fn: () => void): void { _closeHooks.push(fn) }

/** Invalidate cached prepared statements (e.g. after column create/delete).
 *  Clears the entire cache because pivot query keys embed column IDs
 *  and column schema changes are rare enough that full rebuild is cheap. */
export function invalidateGridStmtCache(): void {
  stmtCache.clear()
}

// Provide database functions to backup.ts (avoids circular require that breaks in bundled builds)
setDatabaseBridge({
  closeDatabase: () => closeDatabase(),
  getDb: () => {
    if (!db || !db.open) throw new Error('Database is not open')
    return db
  }
})

// Lives in data-dir.ts so the logger can use it without an import cycle
export { getPortableDataDir } from './data-dir'
import { getPortableDataDir } from './data-dir'

/**
 * Determine the database file path.
 * Packaged builds: <exeDir>/PulseData/pulse.db (portable, no installer)
 * Dev builds: <userData>/pulse.db (standard Electron location)
 */
export function resolveDatabasePath(): string {
  const dataDir = getPortableDataDir()
  ensurePrivateDir(dataDir)
  return join(dataDir, 'pulse.db')
}

/** Warn if the DB is in a cloud sync folder (corrupts SQLite) */
export function checkCloudSyncPath(dbPath: string): string | null {
  return detectCloudSyncService(dbPath) ?? detectUnsafeWindowsFolder(dbPath)
}

/**
 * Open the database with SQLCipher encryption.
 * Must be called after the user has unlocked (liveDbKey is set).
 */
function openEncryptedDatabase(dbPath: string, allowCreate: boolean): BetterSqlite3DB {
  const keyBuf = getDbKey()  // throws if locked
  const rawDbKey = keyBuf.toString('hex')
  return withOwnerOnlyUmask(() => openWithKey(dbPath, rawDbKey, allowCreate))
}

/**
 * Run `fn` with an owner-only umask, so every file SQLite creates (DB, WAL, SHM,
 * journal) gets owner-only permissions.
 * IMPORTANT: `fn` must be synchronous — umask is process-global, so any async
 * work between set/restore would affect unrelated file operations.
 */
function withOwnerOnlyUmask<T>(fn: () => T): T {
  const prevUmask = process.platform !== 'win32' ? process.umask(0o077) : null
  // Put the umask back however this ends: a throw from the constructor or any
  // pragma would otherwise leave the whole process creating owner-only files (A22-10)
  try {
    return fn()
  } finally {
    if (prevUmask !== null) process.umask(prevUmask)
  }
}

/** The body of openEncryptedDatabase, run while the owner-only umask is in force. */
function openWithKey(dbPath: string, rawDbKey: string, allowCreate = false): BetterSqlite3DB {
  // A portable folder copied without the database must never start rotating
  // empty backups over real ones. Only an unfinished first setup can create it.
  const isNewFile = !statSync(dbPath, { throwIfNoEntry: false })?.size
  if (isNewFile && !allowCreate) throw new DatabaseOpenError('missing', 'The data file is missing or empty.')
  // SQLite can silently open a read-only file and even start a transaction
  // in its writable WAL. Check the main file before trying any key.
  if (!isNewFile) accessSync(dbPath, constants.R_OK | constants.W_OK)
  const database = new BetterSqlite3(dbPath, { fileMustExist: !allowCreate }) as BetterSqlite3DB
  // Restrict DB file to owner read/write only on Unix — the file contains encrypted
  // sensitive data and should not be readable by other users on a shared system.
  if (isNewFile && process.platform !== 'win32') {
    try { chmodSync(dbPath, 0o600) } catch (err) { logNonFatal('database', 'chmod new DB file', err) }
  }

  try {
    configureDatabase(database, rawDbKey)
    return database
  } catch (err) {
    // No user data has been written. Never unlink a file or its journal on
    // a failed probe, even when the main file looked empty before opening.
    try { database.close() } catch (closeErr) { logNonFatal('database', 'close after open failure', closeErr) }
    throw err
  }
}

function configureDatabase(database: BetterSqlite3DB, rawDbKey: string): void {
  // SQLCipher 4 settings, before the key: set after it they don't apply (cipher-settings.ts)
  applyCipherSettings(database)
  try {
    setEncryptionKey(database, rawDbKey)
  } catch (cause) {
    // Keep the key-bearing statement out of the log, but retain the error code.
    throw new DatabaseOpenError('unreadable', 'Failed to set database encryption key', { cause })
  }

  // Preserve SQLite's reason. A busy file can fail here with the right key.
  database.pragma('schema_version')
  database.pragma('foreign_keys = ON')
  // Deleted content is overwritten with zeros, freed pages included (A22-12).
  // The bundled driver already defaults to ON; stated here so a driver update
  // can't quietly turn it off. Freed pages go back via scheduleReclaimFreePages.
  database.pragma('secure_delete = ON')
  // The cipher encrypts the database, its write-ahead log and journals, but not
  // SQLite's temporary files (temp tables, sorts bigger than the cache, VACUUM's
  // working copy), which the driver writes to the system temp folder by default.
  // In memory, nothing readable reaches the disk that way.
  database.pragma('temp_store = MEMORY')
  database.pragma('journal_mode = WAL')
  database.pragma('synchronous = NORMAL')
  database.pragma('cache_size = -32000')  // 32MB page cache for large caseloads
  database.pragma('busy_timeout = 5000')   // retry for 5s before SQLITE_BUSY
  // An existing WAL can also be readable while another writer has the lock.
  database.exec('BEGIN IMMEDIATE; ROLLBACK')
}

/**
 * initDatabase is called once at app startup, AFTER the password system
 * has been initialized. If no password is set yet, we skip opening the DB
 * (the lock screen will handle setup).
 */
export async function initDatabase(): Promise<void> {
  if (!isPasswordSetup()) {
    // First launch — DB will be opened after password setup
    return
  }

  // If the app auto-opens (no lock screen required on first launch after setup),
  // we'd open here. But since every launch requires password, we open in auth flow.
  // This function is a no-op until auth completes.
}

/**
 * Prune cell_history to keep at most 50 entries per (row_id, column_id) pair.
 * Deliberately NOT age-based: case work can need a multi-year audit trail of who
 * changed what, and users can still compact explicitly (CELL_HISTORY_COMPACT).
 * Runs deferred after unlock so it never blocks startup.
 */
function pruneOldCellHistory(): void {
  try {
    if (!db || !db.open) return
    const result = db.prepare(`
      DELETE FROM cell_history WHERE id NOT IN (
        SELECT id FROM (
          SELECT id, ROW_NUMBER() OVER (PARTITION BY row_id, column_id ORDER BY changed_at DESC) as rn
          FROM cell_history
        ) WHERE rn <= ?
      )
    `).run(CELL_HISTORY_MAX_PER_CELL)
    logger.info('database', 'Cell history pruned', { deleted: result.changes })
  } catch (err) {
    logger.info('database', 'Cell history pruning skipped', err)
  }
}

/** Auto-purge soft-deleted rows older than 30 days. Runs on DB open. */
function purgeExpiredTrash(): void {
  try {
    if (!db || !db.open) return
    // Files in the trash go after the same time as records (W09 §3)
    try {
      const files = db.prepare(`DELETE FROM attachments WHERE deleted_at IS NOT NULL AND deleted_at < datetime('now', '-' || ? || ' days')`).run(TRASH_PURGE_DAYS).changes
      if (files) { logger.info('database', `Purged ${files} files from the trash`); scheduleReclaimFreePages(db) }
    } catch (err) { logNonFatal('database', 'attachment purge', err) }
    // Lists, columns and records in the Trash (audit 5.2), in one transaction, with
    // what the foreign keys don't reach, like Delete forever and Empty the Trash (Q-030)
    const age = `datetime('now', '-' || ? || ' days')`
    const purged = db.transaction(() => {
      const d = db!
      const ids = (d.prepare(`SELECT id FROM rows WHERE (deleted_at IS NOT NULL AND deleted_at < ${age})
        OR grid_id IN (SELECT id FROM grids WHERE is_active = 0 AND deleted_at IS NOT NULL AND deleted_at < ${age})`).all(TRASH_PURGE_DAYS, TRASH_PURGE_DAYS) as Array<{ id: number }>).map(r => r.id)
      for (const hook of rowsPurgedHooks) hook(ids)
      purgeRecordLeftovers(d, ids)
      const lists = d.prepare(`DELETE FROM grids WHERE is_active = 0 AND deleted_at IS NOT NULL AND deleted_at < ${age}`).run(TRASH_PURGE_DAYS).changes
      const cols = d.prepare(`DELETE FROM deleted_columns WHERE deleted_at < ${age}`).run(TRASH_PURGE_DAYS).changes
      const rows = d.prepare(`DELETE FROM rows WHERE deleted_at IS NOT NULL AND deleted_at < ${age}`).run(TRASH_PURGE_DAYS).changes
      pruneAfterPurge(d, ids)
      return { lists, cols, rows }
    })()
    if (purged.lists || purged.cols) logger.info('database', `Purged ${purged.lists} lists and ${purged.cols} columns from the trash`)
    if (purged.rows) logger.info('database', `Purged ${purged.rows} expired trash rows`)
  } catch (err) {
    logger.info('database', 'Trash purge skipped', err)
  }
}

/**
 * The database couldn't be opened even though the key is right. The message is
 * technical (for the log); `kind` is what the lock screen explains (AUDIT-003).
 */
export class DatabaseOpenError extends Error {
  readonly kind: DbOpenFailureKind
  constructor(kind: DbOpenFailureKind, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'DatabaseOpenError'
    // A storage error during the first read or an upgrade is a reason to
    // retry. Never let a more general wrapper grant permission to restore.
    this.kind = kind === 'unreadable' || kind === 'migration'
      ? storageOpenFailure(options?.cause ?? message) ?? kind
      : kind
  }
}

function asOpenError(err: unknown, kind: DbOpenFailureKind): DatabaseOpenError {
  if (err instanceof DatabaseOpenError) return err
  return new DatabaseOpenError(kind, err instanceof Error ? err.message : String(err), { cause: err })
}

/**
 * Called by the auth system after successful password verification.
 * Opens the database and runs pending migrations.
 * Throws DatabaseOpenError when the file can't be read or upgraded.
 */
export function openDatabase({ allowCreate = false }: { allowCreate?: boolean } = {}): void {
  // A second unlock (or a reopen) must never leak the connection that is still open (AUDIT-020)
  if (db && db.open) closeDatabase()
  if (cleanupTimer) { clearTimeout(cleanupTimer); cleanupTimer = null }
  let dbPath: string
  try {
    dbPath = resolveDatabasePath()
    db = openEncryptedDatabase(dbPath, allowCreate)
  } catch (err) {
    throw asOpenError(err, 'unreadable')
  }
  try {
    runMigrations()
    // Backups follow a moved portable folder. Wait until the database has
    // opened and upgraded before writing to the sign-in file.
    try { setStoredDbPath(dbPath) } catch (err) { throw asOpenError(err, 'credential-write') }
  } catch (err) {
    logger.error('database', 'Open failed — closing database', err)
    try { db.close() } catch (err) { logNonFatal('database', 'close DB after open failure', err) }
    db = null
    throw asOpenError(err, 'migration')
  }
  // Remove leftover system alert rules from earlier app versions (migration cleanup)
  try { db.prepare('DELETE FROM alert_rules WHERE is_system = 1').run() } catch (err) { logNonFatal('database', 'delete system alert rules', err) }
  // Defer non-critical cleanup so unlock is not blocked on large databases
  cleanupTimer = setTimeout(() => {
    cleanupTimer = null
    pruneOldCellHistory()
    purgeExpiredTrash()
    // Reclaim freed pages so the DB file doesn't grow monotonically
    try { if (db && db.open) db.pragma('incremental_vacuum(200)') } catch (err) { logNonFatal('database', 'incremental vacuum', err) }
  }, DEFERRED_CLEANUP_DELAY_MS)
}

/**
 * Close the database — called on lock or quit.
 */
export function closeDatabase(): void {
  if (cleanupTimer) { clearTimeout(cleanupTimer); cleanupTimer = null }
  clearStmtCache()
  clearContactsStmtCache()
  clearWorkedOutCache()
  for (const cb of _closeHooks) { try { cb() } catch { /* best effort */ } }
  if (db && db.open) {
    try { db.pragma('optimize') } catch (err) { logNonFatal('database', 'pragma optimize on close', err) }
    db.close()
  }
  db = null
}

/** Get the live database connection — throws if locked */
export function getDb(): BetterSqlite3DB {
  if (!db || !db.open) {
    throw new Error('Database is not open. Please unlock the app first.')
  }
  return db
}

// ── Migration system ──────────────────────────────────────────────────────────
// The list and the rules every migration must follow live in migration-list.ts.

const migrations = MIGRATIONS

/** The newest schema this Pulse knows; a database above it was made by a newer Pulse */
export function latestSchemaVersion(): number {
  return migrations[migrations.length - 1]!.version
}

// ── Migration failure tracking ────────────────────────────────────────────────
// Persists in electron-store so the renderer can warn on next launch.
interface MigrationStatusStore {
  migrationFailedAt: { version: number; error: string; timestamp: string } | null
}

let _migrationStatusStore: Store<MigrationStatusStore> | null = null

function getMigrationStatusStore(): Store<MigrationStatusStore> {
  if (!_migrationStatusStore) {
    _migrationStatusStore = tightenStore(new Store<MigrationStatusStore>(privateStoreOptions('pulse-migration-status', getPortableDataDir())))
  }
  return _migrationStatusStore
}

function clearMigrationFailure(): void {
  try { getMigrationStatusStore().set('migrationFailedAt', null) } catch (err) { logNonFatal('database', 'clear migration failure flag', err) }
}

/** Check if a migration failure was recorded. Used by the renderer to warn the user. */
export function getMigrationFailure(): { version: number; error: string; timestamp: string } | null {
  try {
    return getMigrationStatusStore().get('migrationFailedAt', null) as { version: number; error: string; timestamp: string } | null
  } catch (err) { logNonFatal('database', 'read migration failure status', err); return null }
}

/** Clear a previously recorded migration failure (after user acknowledges). */
export function clearMigrationFailureFlag(): void {
  clearMigrationFailure()
}

function runMigrations(): void {
  const database = getDb()

  // Ensure app_meta exists (migration 1 creates it, but we need it before running migrations)
  database.exec(`
    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `)

  const currentVersion = getSchemaVersion()
  const latestVersion = migrations[migrations.length - 1]!.version

  // Guard against opening a database created by a newer app version.
  // Running old migrations against a newer schema could corrupt data.
  if (currentVersion > latestVersion) {
    throw new DatabaseOpenError('newer',
      `This database was created by a newer version of Pulse (schema version ${currentVersion}, ` +
      `but this app only supports up to version ${latestVersion}). ` +
      `Please update the app to open this database.`
    )
  }

  if (currentVersion > 0 && currentVersion < latestVersion) {
    // Snapshot the DB before touching it — user can restore if a migration goes wrong.
    // Skip on fresh install (version 0) since there's no existing data to protect.
    try {
      runPreMigrationBackup(currentVersion, latestVersion, resolveDatabasePath(), database)
    } catch (cause) {
      throw new DatabaseOpenError('safety-copy', 'Could not make a safety copy before the data update.', { cause })
    }
  }

  for (const migration of migrations) {
    if (migration.version > currentVersion) {
      try {
        // In a transaction, unless it's noTransaction (VACUUM; can't be rolled back)
        // or a rebuild (foreign keys off around it, checked before commit)
        applyMigration(database, migration)
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        logger.error('database', `Migration ${migration.version} failed: ${errMsg}`)

        // Record the failure so the app can warn the user on next launch.
        // Recovery path: restore from the pre-migration backup created above,
        // which is stored in the backups directory as pulse-pre-migration-vN-to-vM-*.db.
        try {
          getMigrationStatusStore().set('migrationFailedAt', {
            version: migration.version,
            error: errMsg,
            timestamp: new Date().toISOString()
          })
        } catch (err) { logNonFatal('database', 'record migration failure status', err) }

        // Do NOT continue with subsequent migrations — later migrations may
        // depend on schema changes from this one and would likely fail or
        // corrupt data.
        throw new DatabaseOpenError('migration',
          `Migration to version ${migration.version} failed: ${errMsg}. ` +
          `Restore from the pre-migration backup in the backups directory.`,
          { cause: err }
        )
      }
    }
  }

  // Only a successful open can release the original pre-upgrade safety copy.
  finishMigrationBackup(resolveDatabasePath())
  clearMigrationFailure()

  // Clear prepared statement cache after migrations — schema may have changed
  clearStmtCache()
}

function getSchemaVersion(): number {
  const database = getDb()
  const row = database
    .prepare("SELECT value FROM app_meta WHERE key = 'schema_version'")
    .get() as { value: string } | undefined
  if (!row) return 0
  // parseInt('x') is NaN, and every comparison with NaN is false: no migration
  // would run and the newer-version check would pass (A22-11)
  const version = Number(row.value)
  if (!Number.isInteger(version) || version < 0) {
    throw new DatabaseOpenError('unreadable', `Unreadable schema version in app_meta: ${JSON.stringify(row.value).slice(0, 40)}`)
  }
  return version
}

// ── Grid query helpers ────────────────────────────────────────────────────────

/** Shared SELECT columns for row queries */
const ROW_BASE_COLUMNS = `
      r.id AS row_id,
      r.position,
      r.is_active,
      r.is_starred,
      r.acuity_level_id,
      r.deleted_at,
      r.created_at,
      r.updated_at`

/** Validate and build pivot CASE expressions for column values */
function buildColumnCases(columnIds: number[]): { safeIds: number[]; cases: string } {
  const safeIds = columnIds.map(id => {
    const n = Math.trunc(Number(id))
    if (!Number.isFinite(n) || n <= 0) throw new Error(`Invalid column ID: ${id}`)
    return n
  })
  const cases = safeIds
    .map(id => `MAX(CASE WHEN c.column_id = ${id} THEN c.value END) AS col_${id}`)
    .join(',\n    ')
  return { safeIds, cases }
}

/** Pivot cases for cell columns plus subqueries for link columns, file counts and worked-out columns */
function columnSelects(columnIds: number[], links: LinkColumnSpec[], fileCounts: number[] = [], workedOut: WorkedOutSelect[] = []): { safeIds: number[]; select: string } {
  const skip = new Set([...links.map(l => l.columnId), ...fileCounts, ...workedOut.map(w => w.columnId)])
  const { safeIds, cases } = buildColumnCases(columnIds.filter(id => !skip.has(Math.trunc(Number(id)))))
  // How many files each record has (W09), counted here so the grid stays one query
  const counts = fileCounts.map(id => `(SELECT COUNT(*) FROM attachments a WHERE a.row_id = r.id AND a.deleted_at IS NULL) AS col_${Math.trunc(id)}`).join(',\n      ')
  // Summaries and calculations (worked-out.ts): expressions in this same statement
  const worked = workedOut.map(w => `${w.sql} AS col_${Math.trunc(w.columnId)}`).join(',\n      ')
  const select = [cases, linkSelectSql(links), counts, worked].filter(Boolean).join(',\n      ')
  return { safeIds, select: select || 'NULL AS no_columns' }
}

type WorkedOutSelect = { columnId: number; sql: string }

/**
 * Build the pivot query for loading an entire grid in one shot.
 * NEVER use N+1 queries. One query returns one wide row per client.
 */
export function buildGridQuery(columnIds: number[], includeArchived = false, links: LinkColumnSpec[] = [], fileCounts: number[] = [], workedOut: WorkedOutSelect[] = []): string {
  const { select: cases } = columnSelects(columnIds, links, fileCounts, workedOut)

  const activeFilter = includeArchived
    ? `AND ${NOT_TRASHED_ROW}`
    : `AND ${LIVE_ROW}`

  return `
    SELECT
${ROW_BASE_COLUMNS},
      ${cases}
    FROM rows r
    LEFT JOIN cells c ON c.row_id = r.id
    WHERE r.grid_id = ? ${activeFilter}
    GROUP BY r.id
    ORDER BY r.position
  `
}

/**
 * Load a single row for the profile view.
 * Returns the row with all its cell values (pivot pattern, not N+1).
 */
export function getRow(gridId: number, rowId: number): Record<string, unknown> | null {
  const columns = cachedStmt('getRow_cols', 'SELECT id, grid_id, name, column_type, config FROM columns WHERE grid_id = ? ORDER BY position')
    .all(gridId) as Array<{ id: number; grid_id: number; name: string; column_type: string; config: string | null }>
  if (columns.length === 0) return null

  const links = linkColumnSpecs(columns)
  const fileCounts = fileCountColumnIds(columns)
  const workedOut = gridWorkedOut(getDb(), columns, gridId)
  const { safeIds, select: cases } = columnSelects(columns.map(c => c.id), links, fileCounts, workedOut)

  const query = `
    SELECT
${ROW_BASE_COLUMNS},
      ${cases}
    FROM rows r
    LEFT JOIN cells c ON c.row_id = r.id
    WHERE r.grid_id = ? AND r.id = ? AND ${NOT_TRASHED_ROW}
    GROUP BY r.id
  `
  // Cache keyed by grid + column IDs (different grids with same column count have different queries)
  const cacheKey = `getRow_${gridId}_${safeIds.join('|')}_${linkSpecKey(links)}_${fileCounts.join('|')}_${workedOutKey(workedOut)}`
  const row = cachedStmt(cacheKey, query).get(gridId, rowId) as Record<string, unknown> | undefined
  return row ?? null
}

/**
 * Cell upsert — inserts or updates a single cell value.
 */
export function upsertCell(rowId: number, columnId: number, value: string | null): void {
  cachedStmt('upsertCell', `
    INSERT INTO cells (row_id, column_id, value, updated_at)
    VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(row_id, column_id)
    DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(rowId, columnId, value)
}
