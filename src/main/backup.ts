/**
 * backup.ts — Three-layer backup system.
 *
 * Layer 1: Silent auto-backup on close (rolling 5 copies, internal .db files)
 * Layer 2: Scheduled backup (configurable interval, user-chosen destination, .pulse-backup)
 * Layer 3: Manual "Pack & Go" (.pulse-backup — same format as Layer 2)
 *
 * User-facing backups (Layers 2 & 3) always produce .pulse-backup zip archives
 * containing the database plus metadata. Internal backups (Layer 1 & pre-migration)
 * stay as raw .db copies for speed.
 */

import { accessSync, constants, copyFileSync, mkdirSync, readdirSync, unlinkSync, existsSync, statSync, statfsSync, lstatSync, rmSync, chmodSync, renameSync, openSync, closeSync, fsyncSync, createReadStream, createWriteStream } from 'fs'
import { join, dirname, basename, resolve, sep } from 'path'
import { createHash, randomUUID } from 'crypto'
import { pipeline } from 'stream/promises'
import yazl from 'yazl'
const yauzl = require('yauzl') as typeof import('yauzl')
import { app } from 'electron'
import { logger } from './logger'
import { fileSessionGuard, logNonFatal } from './ipc/ipc-utils'
import { publishNewBackup } from './backup-publication'
import Store from 'electron-store'
import { PRIVATE_FILE_MODE, ensurePrivateDir, makeFilePrivate, privateStoreOptions, tightenStore } from './private-files'
import { getStoredDbPath, getDbKey, getKeyEnvelope, isValidKeyEnvelope, unwrapKeyEnvelope, adoptRestoredDbKey, restoreSlotTag, hasPendingKeySwitch, type KeyEnvelope } from './auth'
import { hasPasswordSlotShape, isNewerKeyEnvelope } from './key-format'
import { signInGuard } from './lockers'
import { checkNewPassword, checkPasswordHint } from '../shared/passwordPolicy'
import { MS_PER_DAY } from '../shared/constants'
import { isPulseBackupPath, withPulseBackupExtension } from '../shared/fileName'
import { LIMIT_MB_RANGE, formatBytes } from '../shared/attachments'
import { getPortableDataDir, setEncryptionKey, resolveDatabasePath, latestSchemaVersion } from './database'
import { liveGrid, notTrashedRow } from '../shared/liveRecords'
import { applyCipherSettings } from './cipher-settings'
import { storageOpenFailure } from './open-storage'
import type { BackupContents, SecondPlaceTestResult } from '../shared/backupPlace'
import { describeOwnCopy, ownCopiesFor, pruneOwnCopies, trustedPastMs, FUTURE_SLACK_MS, type OwnCopies, type PruneReport } from './backup-own-copies'
export type { BackupContents, SecondPlaceTestResult } from '../shared/backupPlace'
const BetterSqlite3 = require('better-sqlite3-multiple-ciphers') as typeof import('better-sqlite3-multiple-ciphers')

// ── Bridge to database.ts (avoids circular require that breaks in bundled builds) ──
// database.ts calls setDatabaseBridge() at startup to provide its functions.

/** Minimal subset of the better-sqlite3 Database interface used by backup routines. */
export interface DatabaseBridge {
  pragma(sql: string): unknown
  exec(sql: string): void
  prepare(sql: string): { run(...params: unknown[]): unknown; get(...params: unknown[]): unknown }
}

let _closeDatabase: (() => void) | null = null
let _getDb: (() => DatabaseBridge) | null = null

export function setDatabaseBridge(fns: {
  closeDatabase: () => void
  getDb: () => DatabaseBridge
}): void {
  _closeDatabase = fns.closeDatabase
  _getDb = fns.getDb
}

function closeDatabaseIfOpen(): void {
  // A failed close may leave a live writer. Never swap files underneath it.
  _closeDatabase?.()
}

/** A failed flush must leave the last good copy in place. */
function publishDbCopy(tmp: string, dest: string): void {
  const fd = openSync(tmp, 'r+')
  try { fsyncSync(fd) } finally { closeSync(fd) }
  renameSync(tmp, dest)
}

function atomicCopyFileSync(src: string, dest: string): void {
  const tmp = join(dirname(dest), `pulse-${randomUUID()}.db.tmp`)
  copyFileSync(src, tmp, constants.COPYFILE_EXCL)
  try {
    publishDbCopy(tmp, dest)
  } catch (err) {
    try { unlinkSync(tmp) } catch (cleanupErr) { logNonFatal('backup', 'remove failed database copy', cleanupErr) }
    throw err
  }
}

/**
 * Validate that a resolved path stays within the expected parent directory.
 * Prevents path traversal attacks from ZIP entry names.
 */
export function assertPathWithin(child: string, parent: string): void {
  const resolvedChild = resolve(child)
  const resolvedParent = resolve(parent)
  if (!resolvedChild.startsWith(resolvedParent + sep) && resolvedChild !== resolvedParent) {
    throw new Error(`Path traversal detected: ${child} is outside ${parent}`)
  }
}


// ── yauzl helpers (promisified wrappers for callback-based API) ──────────────

interface ZipEntry {
  entryName: string
  uncompressedSize: number
}

interface OpenZipResult {
  entries: ZipEntry[]
  /** Extract a single entry to a file on disk (streaming). */
  extractEntry(entryName: string, destPath: string): Promise<void>
  /** Read a small entry fully into a Buffer (for metadata JSON). */
  readEntry(entryName: string): Promise<Buffer>
  close(): void
}

/** Largest metadata entry (backup-meta.json, key-envelope.json) Pulse reads; real ones are under 2 KB */
const MAX_META_ENTRY_BYTES = 64 * 1024

/** How big an entry may be: the database up to the backup limit, anything else (metadata) 64 KB */
function entryLimit(name: string): number {
  return name.endsWith('.db') ? maxBackupBytes() : MAX_META_ENTRY_BYTES
}

/** Stop a read stream that goes past `limit` bytes, whatever the entry claimed */
function capStream(stream: NodeJS.ReadableStream & { destroy?: (err?: Error) => void }, limit: number, fail: (err: Error) => void): void {
  let seen = 0
  stream.on('data', (chunk: Buffer) => {
    seen += chunk.length
    if (seen > limit) {
      const err = Object.assign(new Error(tooBigToRestore()), { code: 'PULSE_TOO_BIG' })
      stream.destroy?.(err)
      fail(err)
    }
  })
}

function openZip(zipPath: string): Promise<OpenZipResult> {
  return new Promise<OpenZipResult>((resolveP, rejectP) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: false }, (err, zipfile) => {
      if (err || !zipfile) { rejectP(err ?? new Error('Failed to open zip')); return }

      const entries: ZipEntry[] = []
      const entryMap = new Map<string, import('yauzl').Entry>()

      zipfile.on('entry', (entry: import('yauzl').Entry) => {
        // Size limits before anything is read (security sweep L3): a hostile or
        // damaged backup with a huge database or metadata entry is refused here,
        // so checking, previewing or testing it can't fill the disk or memory
        const limit = entryLimit(entry.fileName)
        if (entry.uncompressedSize > limit) {
          zipfile.close()
          rejectP(Object.assign(new Error(tooBigToRestore()), { code: 'PULSE_TOO_BIG' }))
          return
        }
        entries.push({ entryName: entry.fileName, uncompressedSize: entry.uncompressedSize })
        entryMap.set(entry.fileName, entry)
        zipfile.readEntry()
      })

      zipfile.on('error', rejectP)

      zipfile.on('end', () => {
        resolveP({
          entries,
          extractEntry(entryName: string, destPath: string): Promise<void> {
            return new Promise<void>((res, rej) => {
              const entry = entryMap.get(entryName)
              if (!entry) { rej(new Error(`Entry not found: ${entryName}`)); return }
              zipfile.openReadStream(entry, (streamErr, readStream) => {
                if (streamErr || !readStream) { rej(streamErr ?? new Error('No stream')); return }
                const ws = createWriteStream(destPath, { mode: PRIVATE_FILE_MODE })
                capStream(readStream, entryLimit(entryName), rej)
                readStream.pipe(ws)
                ws.on('finish', res)
                ws.on('error', rej)
                readStream.on('error', (e: Error) => { ws.destroy(); rej(e) })
              })
            })
          },
          readEntry(entryName: string): Promise<Buffer> {
            return new Promise<Buffer>((res, rej) => {
              const entry = entryMap.get(entryName)
              if (!entry) { rej(new Error(`Entry not found: ${entryName}`)); return }
              zipfile.openReadStream(entry, (streamErr, readStream) => {
                if (streamErr || !readStream) { rej(streamErr ?? new Error('No stream')); return }
                const chunks: Buffer[] = []
                capStream(readStream, Math.min(entryLimit(entryName), MAX_META_ENTRY_BYTES), rej)
                readStream.on('data', (chunk: Buffer) => chunks.push(chunk))
                readStream.on('end', () => res(Buffer.concat(chunks)))
                readStream.on('error', rej)
              })
            })
          },
          close() { zipfile.close() }
        })
      })

      zipfile.readEntry()
    })
  })
}

const MAX_AUTO_BACKUPS = 5
const MAX_SCHEDULED_BACKUPS = 10
const KEY_ENVELOPE_ENTRY = 'key-envelope.json'
/**
 * Largest database a backup may hold. Files live inside the database and their
 * allowance goes up to LIMIT_MB_RANGE.max, so the limit is that plus room for
 * everything else. Making and restoring use the same number, so Pulse never
 * writes a backup it would later refuse to restore.
 */
export const MAX_BACKUP_BYTES = (LIMIT_MB_RANGE.max + 512) * 1024 * 1024
let _maxBackupBytesOverride: number | null = null
/** Tests only: pretend the limit is this many bytes (null puts it back). */
export function setMaxBackupBytesForTests(n: number | null): void { _maxBackupBytesOverride = n }
/** The largest backup Pulse makes or restores (Google Drive downloads use it too) */
export function maxBackupBytes(): number { return _maxBackupBytesOverride ?? MAX_BACKUP_BYTES }
function tooBigToRestore(): string { return `This backup is larger than ${formatBytes(maxBackupBytes())}, so Pulse won't restore it.` }

/** A .db entry at the archive root (no directories, no traversal, no drive letters). */
function isSafeDbEntryName(name: string): boolean {
  return name.endsWith('.db') && !name.includes('..') && !name.includes('/') && !name.includes('\\') && !/^[A-Za-z]:/.test(name)
}

/**
 * Open an encrypted DB read-only with an explicit key and read its app schema
 * version. Throws if the key is wrong or the file isn't a Pulse database.
 */
function readEncryptedDbInfo(dbFile: string, hexKey: string): { schemaVersion: number; tableCount: number } {
  let db: InstanceType<typeof BetterSqlite3> | null = null
  try {
    db = new BetterSqlite3(dbFile, { readonly: true })
    applyCipherSettings(db)
    setEncryptionKey(db, hexKey)
    const tableCount = (db.prepare("SELECT count(*) as n FROM sqlite_master WHERE type='table'").get() as { n: number }).n
    // The first pages can decrypt while later ones are cut off or damaged; read every page
    // before calling it usable, or a restore would put a broken database in place (A24-04)
    const check = db.pragma('quick_check', { simple: true })
    if (check !== 'ok') throw Object.assign(new Error('The backup database is malformed'), { code: 'SQLITE_CORRUPT' })
    // app_meta.schema_version is the app's migration level; PRAGMA schema_version is SQLite's schema cookie
    const row = db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get() as { value: string } | undefined
    // Restorable backups always have a migration level. Only a brand new
    // database may start without it. Don't let NaN bypass the upgrade guard.
    const schemaVersion = Number(row?.value)
    if (!row || !/^\d+$/.test(row.value) || !Number.isSafeInteger(schemaVersion) || schemaVersion < 1) {
      throw Object.assign(new Error('The backup database version is malformed'), { code: 'SQLITE_CORRUPT' })
    }
    return { schemaVersion, tableCount }
  } finally {
    try { db?.close() } catch (err) { logNonFatal('backup', 'close encrypted DB after inspection', err) }
  }
}

/**
 * Flush WAL into the main DB file so a copyFileSync produces a self-consistent backup.
 * Safe to call even if the DB is closed — silently no-ops.
 */
function checkpointWal(): void {
  try {
    const database = _getDb?.()
    if (database) database.pragma('wal_checkpoint(TRUNCATE)')
  } catch (err) { logger.warn('backup', 'WAL checkpoint failed (DB may not be open)', err) }
}

/** SQLite can report a busy reader without throwing. The file alone may
 * still lack committed edits in that case, so never publish that copy. */
function checkpointForCopy(database: DatabaseBridge): void {
  const rows = database.pragma('wal_checkpoint(TRUNCATE)')
  const row = (Array.isArray(rows) ? rows[0] : rows) as { busy?: unknown; log?: unknown; checkpointed?: unknown } | undefined
  if (!row || row.busy !== 0 || typeof row.log !== 'number' || row.log !== row.checkpointed) {
    throw Object.assign(new Error('Could not save the latest changes into the database file'), { code: 'WAL_BUSY' })
  }
}

/**
 * Before a restore: move every commit out of the WAL into the main file, and
 * refuse the restore if that didn't finish (A24-08). The safety copy is taken
 * from the main file and the WAL is deleted afterwards, so an incomplete
 * checkpoint (a reader still open, a busy lock) would lose the latest changes.
 * A closed database may still have a journal after a crash.
 */
function flushWalBeforeRestore(dbPath: string): void {
  let database: DatabaseBridge | null = null
  try { database = _getDb?.() ?? null } catch { database = null }
  if (!database) return requireStandaloneDatabase(dbPath)
  try {
    checkpointForCopy(database)
  } catch (err) {
    logger.warn('backup', 'WAL checkpoint before restore failed', err)
    throw Object.assign(new Error('Could not save the latest changes into the database file before the restore', { cause: err }), { code: 'WAL_BUSY' })
  }
}

const COMPANIONS = ['-wal', '-shm', '-journal'] as const

function databaseFileSize(path: string): number | undefined {
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (entry && !entry.isFile()) throw new Error('Pulse could not safely move the files in its data folder.')
  return entry?.size
}

/** Without SQLite to checkpoint, a nonempty journal may hold the only copy of recent edits. */
function requireStandaloneDatabase(dbPath: string): void {
  if (databaseFileSize(dbPath + '-wal') || databaseFileSize(dbPath + '-journal')) {
    throw Object.assign(new Error('The database closed with changes not yet in its file'), { code: 'WAL_BUSY' })
  }
}

function removeStaleCompanions(dbPath: string): void {
  requireStandaloneDatabase(dbPath)
  for (const suffix of COMPANIONS) {
    if (databaseFileSize(dbPath + suffix) !== undefined) unlinkSync(dbPath + suffix)
  }
}

/**
 * Compute SHA-256 of a file using streaming to avoid blocking on large files.
 */
function streamHash(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk: string | Buffer) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', (err) => { stream.destroy(); reject(err) })
  })
}

/**
 * A full disk while writing into Pulse's own backup folder, which sits next to
 * the data: the drive that holds the data is full, whatever folder the backup
 * was meant for, so "choose a different folder" can't help.
 */
function dataDriveFull(err: unknown): unknown {
  const code = (err as { code?: string } | null)?.code
  if (code === 'ENOSPC' || code === 'SQLITE_FULL') return Object.assign(new Error("The drive that holds Pulse's data is full"), { code: 'PULSE_DATA_DRIVE_FULL', cause: err })
  return err
}

/**
 * Create an atomic point-in-time snapshot of the database.
 * Returns the path to the temp snapshot file, which the caller must clean up.
 *
 * Options:
 * - compact: true (default) — uses VACUUM INTO, produces a defragmented copy
 *   but blocks the DB for the duration. Best for manual backups.
 * - compact: false — uses WAL checkpoint + file copy. Much faster and
 *   non-blocking for large databases. Best for auto-backup on close.
 *
 * Falls back to checkpoint+copy if the database bridge is unavailable.
 */
function createAtomicDbSnapshot(dbPath: string, snapshotDir: string, opts?: { compact?: boolean; closedOk?: boolean }): string {
  const compact = opts?.compact ?? true
  const tmpDbPath = join(snapshotDir, `pulse-snapshot-${Date.now()}-${randomUUID()}.db`)

  let database: DatabaseBridge | null = null
  try { database = _getDb?.() ?? null } catch (err) {
    if (!opts?.closedOk) throw err
    // Closed (just locked): SQLite folds the write-ahead log into the file when
    // the last connection closes, so the file alone is the whole database. If a
    // log with changes is still there, the file isn't complete: no copy.
    requireStandaloneDatabase(dbPath)
    copyFileSync(dbPath, tmpDbPath)
    return tmpDbPath
  }
  if (!compact && database) {
    // Fast path: checkpoint WAL to flush all data to main file, then copy.
    // Use exclusive lock to prevent any writes between checkpoint and copy,
    // ensuring the backup is a consistent point-in-time snapshot.
    let released = false
    const releaseExclusive = (): void => {
      if (released) return
      released = true
      database.pragma('locking_mode=NORMAL')
      // A no-op read is required to actually release the EXCLUSIVE lock
      database.pragma('journal_mode')
    }
    try {
      database.pragma('locking_mode=EXCLUSIVE')
      checkpointForCopy(database)
      // On Windows, release EXCLUSIVE lock before copyFileSync so LockFileEx byte-range locks (>1 GiB) are cleared
      if (process.platform === 'win32') releaseExclusive()
      copyFileSync(dbPath, tmpDbPath)
    } finally {
      // Always release the exclusive lock, even if checkpoint or copy fails
      releaseExclusive()
    }
    return tmpDbPath
  }

  if (database) {
    // VACUUM INTO is atomic — no window for interleaved writes. The path is a
    // bound parameter, so any folder name works (O'Brien, José, "Smith & Co")
    // and nothing in it can be read as SQL.
    database.prepare('VACUUM INTO ?').run(tmpDbPath)
  } else {
    // Fallback: checkpoint WAL then copy (less safe but works without DB bridge).
    // No exclusive lock possible without a DB handle — best-effort only.
    checkpointWal()
    requireStandaloneDatabase(dbPath)
    copyFileSync(dbPath, tmpDbPath)
  }

  return tmpDbPath
}

/**
 * Create a .pulse-backup zip archive containing the database and metadata.
 * Used by both scheduled (Layer 2) and manual (Layer 3) backups.
 * Uses VACUUM INTO for an atomic snapshot so no writes can interleave between
 * checkpoint and copy. The temp snapshot is cleaned up after zipping.
 * Async: uses streaming hash to avoid blocking the main thread on large DBs.
 */
async function createPulseBackup(dbPath: string, destPath: string, backupType: string): Promise<number> {
  const run = writePulseBackupFile(dbPath, destPath, backupType, eraseCount)
  backupsWriting.add(run)
  try { return await run } finally { backupsWriting.delete(run) }
}

/** .pulse-backup files being written now, so "Erase everything" can wait for them */
const backupsWriting = new Set<Promise<number>>()
/** Goes up at each "Erase everything": a backup started before it is never put in place after it */
let eraseCount = 0
export const ERASED_DURING_BACKUP = 'Pulse was erased while this backup was being written, so it was not kept.'

/**
 * "Erase everything" calls this first: every backup being written stops
 * before its file is put in place (it would open with the old password), and
 * this waits for them, up to `limitMs`.
 */
export async function stopBackupsForErase(limitMs: number): Promise<void> {
  eraseCount++
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    Promise.allSettled([...backupsWriting]),
    new Promise<void>(r => { timer = setTimeout(r, limitMs) }),
  ])
  clearTimeout(timer)
}

// A local copy still opens with this install's key even when its envelope
// is damaged. Never count it as portable or rotate away a good copy for it.
function hasPortableCredentials(value: unknown): value is KeyEnvelope {
  if (!isValidKeyEnvelope(value) || isNewerKeyEnvelope(value) || !hasPasswordSlotShape(value.wrapped_db_key_password)) return false
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_META_ENTRY_BYTES) return false
  if (value.wrapped_db_key_recovery === undefined && value.salt_recovery === undefined && value.recovery_key_hash === undefined) return true
  return !!value.salt_recovery && !!value.recovery_key_hash && !!value.wrapped_db_key_recovery &&
    hasPasswordSlotShape(value.wrapped_db_key_recovery)
}

async function writePulseBackupFile(dbPath: string, destPath: string, backupType: string, erasedAtStart: number): Promise<number> {
  const finalPath = withPulseBackupExtension(destPath)
  const stillCurrent = backupType === 'manual' ? fileSessionGuard() : null
  mkdirSync(dirname(finalPath), { recursive: true, mode: 0o700 })

  // Password/recovery-wrapped DB key so this backup can be opened on another
  // computer (see KeyEnvelope in auth.ts). Without it, the backup only works
  // on the machine that made it. Read in the same synchronous stretch as the
  // snapshot: a re-encrypt (P-001) finishing during the awaits below would
  // otherwise pair the old-key snapshot with the new key's envelope.
  const envelope = getKeyEnvelope()
  if (!envelope || !hasPortableCredentials(envelope)) {
    const reason = backupType === 'pre-restore'
      ? "Pulse couldn't save a copy of your current data that you can open after the restore. Nothing was replaced."
      : "Pulse couldn't read the sign-in details needed to open this backup on another computer. No new backup was saved. Automatic local copies need this installation of Pulse."
    throw Object.assign(new Error(reason), { code: 'PULSE_BACKUP_CREDENTIALS' })
  }

  // Create an atomic snapshot via VACUUM INTO so the zip contains a
  // consistent point-in-time copy (no interleaved writes possible). It goes in
  // Pulse's own backup folder, not the person's destination, so a crash never
  // leaves a full copy of the data in a USB or network folder (P-006)
  const snapshotDir = getBackupDir()
  mkdirSync(snapshotDir, { recursive: true, mode: 0o700 })
  let tmpDbPath: string
  try { tmpDbPath = createAtomicDbSnapshot(dbPath, snapshotDir) } catch (err) { throw dataDriveFull(err) }

  try {
    const snapshotBytes = statSync(tmpDbPath).size
    // A little room under the limit: the zip around the data adds a few bytes
    if (snapshotBytes > maxBackupBytes() * 0.98) {
      throw Object.assign(
        new Error(`Your data is ${formatBytes(snapshotBytes)}, which is more than a backup can hold (${formatBytes(maxBackupBytes())}). Remove files you no longer need and empty the files trash, then try again.`),
        { code: 'PULSE_TOO_BIG' },
      )
    }
    // Compute SHA-256 with streaming to avoid blocking on large DBs
    const dbHash = await streamHash(tmpDbPath)

    const storedDocsDir = join(getPortableDataDir(), 'pulse-files', 'documents')
    const hasStoredDocs = existsSync(storedDocsDir) && readdirSync(storedDocsDir).length > 0

    const meta = {
      created: new Date().toISOString(),
      appVersion: app.getVersion(),
      backupType,
      dbFilename: basename(dbPath),
      dbSha256: dbHash,
      has_stored_documents: hasStoredDocs,
      has_key_envelope: true
    }

    // Streaming zip: never loads the entire DB into memory
    const zipfile = new yazl.ZipFile()
    zipfile.addFile(tmpDbPath, basename(dbPath))
    zipfile.addBuffer(Buffer.from(JSON.stringify(meta, null, 2)), 'backup-meta.json')
    zipfile.addBuffer(Buffer.from(JSON.stringify(envelope)), KEY_ENVELOPE_ENTRY)
    zipfile.end()

    // Atomic write: stream to temp file then rename
    const tmpZipPath = join(dirname(finalPath), `pulse-${randomUUID()}.pulse-backup.tmp`)
    const stream = createWriteStream(tmpZipPath, { flags: 'wx', mode: PRIVATE_FILE_MODE, flush: true })
    // yazl reports snapshot read failures on the ZipFile itself, outside
    // the pipeline. Fail the write too, so the old archive stays in place.
    zipfile.on('error', (err: Error) => stream.destroy(err))
    let created = false
    stream.once('open', () => { created = true })
    try {
      await pipeline(zipfile.outputStream, stream)
      if (eraseCount !== erasedAtStart) throw new Error(ERASED_DURING_BACKUP)
      makeFilePrivate(tmpZipPath)
      if (stillCurrent && !stillCurrent()) throw new Error('Pulse closed your data before it could save the backup.')
      if (finalPath === destPath) renameSync(tmpZipPath, finalPath)
      else publishNewBackup(tmpZipPath, finalPath)
    } catch (err) {
      if (created) {
        try { unlinkSync(tmpZipPath) } catch (cleanupErr) { logNonFatal('backup', 'remove failed backup', cleanupErr) }
      }
      throw err
    }

    return statSync(finalPath).size
  } finally {
    // Always clean up the temporary snapshot file
    try { if (existsSync(tmpDbPath)) unlinkSync(tmpDbPath) } catch (err) { logNonFatal('backup', 'cleanup snapshot temp file', err) }
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// Shared helpers
// ──────────────────────────────────────────────────────────────────────────────

export function getBackupDir(): string {
  // The stored absolute path may refer to another drive until the first unlock.
  return join(getPortableDataDir(), 'backups')
}

const CRASH_LEFTOVER_AGE_MS = 60 * 60 * 1000
const CRASH_LEFTOVER_DIR = /^(preview|verify|restore)-tmp-\d+(?:-[0-9a-f-]{36})?$/
const CRASH_LEFTOVER_FILE = /^(pulse-snapshot-\d+(?:-[0-9a-f-]{36})?\.db|.+\.db\.tmp|.+\.pulse-backup\.tmp)$/

/** Remove the leftovers in one folder that match, over an hour old; returns how many went */
function removeLeftovers(dir: string, fileRe: RegExp, dirRe: RegExp | null, now: number): number {
  let names: string[]
  try {
    if (!lstatSync(dir).isDirectory()) return 0
    names = readdirSync(dir)
  } catch { return 0 }
  let removed = 0
  for (const name of names) {
    const isDir = !!dirRe?.test(name)
    if (!isDir && !fileRe.test(name)) continue
    const p = join(dir, name)
    try {
      const st = lstatSync(p)
      if (isDir ? !st.isDirectory() : !st.isFile()) continue
      if (now - st.mtimeMs < CRASH_LEFTOVER_AGE_MS) continue
      rmSync(p, { recursive: isDir, force: true })
      removed++
    } catch (err) { logNonFatal('backup', 'remove a crash leftover', err) }
  }
  return removed
}

/**
 * Remove what a crash or power cut in the middle of a backup, restore or backup
 * check left in Pulse's own folders (the data folder and its backups folder):
 * the extracted-database folders (`preview-tmp-*`, `verify-tmp-*`,
 * `restore-tmp-*`), half-copied files (`*.db.tmp`, `*.pulse-backup.tmp`) and
 * snapshot copies (A24-12). Only things over an hour old go, so nothing still
 * being written is touched; the person's own backup folder is left alone
 * (`cleanBackupLeftovers` handles that). Returns how many were removed.
 */
export function cleanCrashLeftovers(now = Date.now()): number {
  const dirs = new Set<string>()
  try { dirs.add(resolve(getPortableDataDir())) } catch (err) { logNonFatal('backup', 'find the data folder for leftovers', err) }
  try { dirs.add(resolve(getBackupDir())) } catch (err) { logNonFatal('backup', 'find the backups folder for leftovers', err) }
  let removed = 0
  for (const dir of dirs) removed += removeLeftovers(dir, CRASH_LEFTOVER_FILE, CRASH_LEFTOVER_DIR, now)
  if (removed) logger.info('backup', `Removed ${removed} item(s) left by an interrupted backup or restore`)
  return removed
}

/** Only names a .pulse-backup run itself writes */
const BACKUP_LEFTOVER_FILE = /^(pulse-snapshot-\d+(?:-[0-9a-f-]{36})?\.db|.+\.pulse-backup\.tmp)$/

/**
 * Remove what an interrupted .pulse-backup run left in a backup destination
 * (P-006): snapshot copies (`pulse-snapshot-<time>[-<id>].db`, written there by
 * older versions) and half-written archives (`*.pulse-backup.tmp`) more than
 * an hour old. Nothing else in the person's folder is touched, nor anything
 * newer (a backup still being written). Returns how many were removed.
 */
export function cleanBackupLeftovers(dir: string, now = Date.now()): number {
  const removed = removeLeftovers(dir, BACKUP_LEFTOVER_FILE, null, now)
  if (removed) logger.info('backup', `Removed ${removed} file(s) left by an interrupted backup`)
  return removed
}

function nowTimestamp(now = new Date()): string {
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    '-',
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0')
  ].join('')
}

// A second restore in one second (or a clock change) must never overwrite
// either the file being restored or a previously moved-aside database.
function unusedCopyPath(dir: string, prefix: string, extension: string): string {
  return freeCopyPath(join(dir, prefix + nowTimestamp()), extension)
}

function freeCopyPath(base: string, extension: string): string {
  let path = base + extension
  const taken = (): boolean => !!lstatSync(path, { throwIfNoEntry: false }) ||
    (extension.endsWith('.db') && COMPANIONS.some(s => lstatSync(path + s, { throwIfNoEntry: false })))
  for (let n = 1; taken(); n++) path = `${base}-${n}${extension}`
  return path
}

// ──────────────────────────────────────────────────────────────────────────────
// Layer 1 — Auto-backup on close (rolling 5)
// ──────────────────────────────────────────────────────────────────────────────

export async function runAutoBackup(): Promise<void> {
  const dbPath = getStoredDbPath()
  if (!dbPath || !existsSync(dbPath)) return

  const backupDir = getBackupDir()
  mkdirSync(backupDir, { recursive: true, mode: 0o700 })

  const destPath = join(backupDir, `pulse-auto-${nowTimestamp()}.db`)
  assertPathWithin(destPath, backupDir)
  try {
    // Use checkpoint+copy (compact: false) for auto-backup — fast and non-blocking.
    // VACUUM INTO rewrites the entire DB which blocks during large databases.
    const tmpSnapshotPath = createAtomicDbSnapshot(dbPath, backupDir, { compact: false, closedOk: true })
    try {
      // Both paths are in backupDir. Never overwrite a previous copy in
      // place, even if a second backup within the same second fails.
      publishDbCopy(tmpSnapshotPath, destPath)
    } catch (err) {
      try { unlinkSync(tmpSnapshotPath) } catch (err2) { logNonFatal('backup', 'cleanup failed snapshot', err2) }
      throw err
    }
    if (process.platform !== 'win32') {
      try { chmodSync(destPath, 0o600) } catch (err) { logNonFatal('backup', 'chmod auto-backup file', err) }
    }
    recordAutoBackupSuccess()
  } catch (caught) {
    // Auto-backups are written next to the data, so a full disk is the data's drive
    const err = dataDriveFull(caught)
    // Settings shows this word for word, so it's the plain-language reason, not ENOSPC and a path
    recordAutoBackupFailure(describeBackupError(err))
    throw err
  }

  pruneAutoBackups(backupDir, basename(destPath))
}

const AUTO_KEEP_DAILY = 7
const AUTO_KEEP_WEEKLY = 4

/**
 * The YYYYMMDD-HHmmss stamp a backup name may carry, or '' for none. A stamp
 * more than a day ahead of now (written while the clock was ahead, since put
 * right) comes back with a leading '!' so it sorts before every real stamp:
 * as the oldest, never the newest, or a few such files would fill every kept
 * place and each new backup would be pruned the moment it was written.
 */
function rankStamp(name: string, now: number): string {
  const stamp = /(\d{8}-\d{6})/.exec(name)?.[1] ?? ''
  return stamp && stamp > nowTimestamp(new Date(now + FUTURE_SLACK_MS)) ? `!${stamp}` : stamp
}

/**
 * Which auto-backups to keep: the newest few, plus the newest from each of the
 * last 7 days that had one, plus the newest from each of the last 4 weeks.
 * A plain "last 5" rotated out every good copy if the user closed the app five
 * times after a bad bulk edit. Worst case: 5 + 7 + 4 = 16 files. Copies dated
 * ahead of now rank after every current one (see rankStamp).
 */
export function selectAutoBackupsToKeep(filenames: string[], now = Date.now()): Set<string> {
  const parsed = filenames
    .map(f => {
      const m = f.match(/^pulse-auto-(\d{4})(\d{2})(\d{2})-\d{6}\.db$/)
      if (!m) return null
      const dayNumber = Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / MS_PER_DAY)
      return { f, rank: rankStamp(f, now), day: `${m[1]}${m[2]}${m[3]}`, week: Math.floor((dayNumber + 3) / 7) } // +3: weeks start Monday
    })
    .filter((x): x is { f: string; rank: string; day: string; week: number } => x !== null)
    .sort((a, b) => b.rank.localeCompare(a.rank) || (a.f < b.f ? 1 : -1)) // newest first (timestamped names sort chronologically)

  const keep = new Set(parsed.slice(0, MAX_AUTO_BACKUPS).map(p => p.f))
  const days = new Set<string>()
  const weeks = new Set<number>()
  for (const p of parsed) {
    if (!days.has(p.day) && days.size < AUTO_KEEP_DAILY) { days.add(p.day); keep.add(p.f) }
    if (!weeks.has(p.week) && weeks.size < AUTO_KEEP_WEEKLY) { weeks.add(p.week); keep.add(p.f) }
  }
  return keep
}

/** `justMade`, the backup just written, is never removed */
function pruneAutoBackups(dir: string, justMade: string): void {
  const files = readdirSync(dir).filter(f => f.startsWith('pulse-auto-') && f.endsWith('.db'))
  const keep = selectAutoBackupsToKeep(files)
  for (const f of files) {
    if (keep.has(f) || f === justMade) continue
    try { unlinkSync(join(dir, f)) } catch (err) { logger.warn('backup', `Could not prune old backup ${f}`, err) }
  }
}

/** Pulse's name for a scheduled backup */
const SCHEDULED_NAME = /^pulse-scheduled-\d{8}-\d{6}(?:-\d+)?\.pulse-backup$/

/**
 * Only for Pulse's own folders (the data folder is owner-only); `except`, the
 * copy just made, is never removed. Every caller that prunes right after
 * writing a copy passes it: names carry local time, so after the clock went
 * back (less than a day, which rankStamp still trusts) the new copy can sort
 * as the oldest and would be the one removed.
 */
export function pruneBackups(dir: string, prefix: string, suffix: string, keep: number, except?: string, source?: string): void {
  // Oldest first by the YYYYMMDD-HHmmss stamp in the name, wherever it sits: in
  // "pulse-pre-migration-v9-to-v10-<stamp>.db" the versions come first, and as
  // text "v47" sorts before "v9" (A24-13). Names without a stamp go first, then
  // stamps ahead of now (the clock was ahead when they were made)
  const now = Date.now()
  const stamp = (f: string): string => rankStamp(f, now)
  const all = readdirSync(dir).filter(f => f.startsWith(prefix) && f.endsWith(suffix))
  const files = all.filter(f => f !== except && f !== source)
    .sort((a, b) => stamp(a).localeCompare(stamp(b)) || (a < b ? -1 : a > b ? 1 : 0))

  for (const oldest of files.slice(0, Math.max(0, all.length - keep))) {
    try { unlinkSync(join(dir, oldest)) } catch (err) {
      logger.warn('backup', `Could not prune old backup ${oldest}`, err)
    }
  }
}

export function listAutoBackups(): string[] {
  const backupDir = getBackupDir()
  if (!existsSync(backupDir)) return []
  return readdirSync(backupDir)
    .filter(f => f.startsWith('pulse-auto-') && f.endsWith('.db'))
    .sort()
    .reverse()
    .map(f => join(backupDir, f))
}

export interface AutoBackupEntry {
  path: string
  filename: string
  timestamp: Date
  sizeBytes: number
}

export function listAutoBackupsRich(): AutoBackupEntry[] {
  const backupDir = getBackupDir()
  if (!existsSync(backupDir)) return []
  return readdirSync(backupDir)
    .filter(f => f.startsWith('pulse-auto-') && f.endsWith('.db'))
    .sort()
    .reverse()
    .map(filename => {
      const path = join(backupDir, filename)
      const sizeBytes = statSync(path).size
      // Parse timestamp from "pulse-auto-YYYYMMDD-HHmmss.db"
      const m = filename.match(/pulse-auto-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.db$/)
      const timestamp = m
        ? new Date(
            parseInt(m[1] ?? '0'), parseInt(m[2] ?? '1') - 1, parseInt(m[3] ?? '1'),
            parseInt(m[4] ?? '0'), parseInt(m[5] ?? '0'), parseInt(m[6] ?? '0')
          )
        : new Date(statSync(path).mtime)
      return { path, filename, timestamp, sizeBytes }
    })
}

/**
 * Run `fn` against the database file inside a backup. A .pulse-backup is a zip,
 * so its database is extracted to a private temp folder first and removed after.
 */
export async function withBackupDbFile<T>(backupPath: string, fn: (dbFile: string) => T): Promise<T> {
  if (!isPulseBackupPath(backupPath)) return fn(backupPath)
  if (statSync(backupPath).size > maxBackupBytes()) throw new Error(tooBigToRestore())
  const tmpDir = join(getBackupDir(), `preview-tmp-${Date.now()}-${randomUUID()}`)
  mkdirSync(tmpDir, { recursive: true, mode: 0o700 })
  let zip: OpenZipResult | null = null
  try {
    zip = await openZip(backupPath)
    const dbEntry = zip.entries.find(e => isSafeDbEntryName(e.entryName))
    if (!dbEntry) throw new Error('No database file found in archive')
    const dbFile = join(tmpDir, dbEntry.entryName)
    assertPathWithin(dbFile, tmpDir)
    await zip.extractEntry(dbEntry.entryName, dbFile)
    return fn(dbFile)
  } finally {
    zip?.close()
    try { rmSync(tmpDir, { recursive: true, force: true }) } catch (err) { logNonFatal('backup', 'cleanup preview temp dir', err) }
  }
}

export interface VerifyResult {
  valid: boolean
  error?: string
  /** A .pulse-backup carries the key envelope a new computer needs (with the password or recovery key) */
  hasKeyEnvelope?: boolean
  /** The archive opens but not with this install's key, and it carries its own key envelope */
  otherPulse?: boolean
  schemaVersion?: number
  tableCount?: number
}

/** `hexKey`: the key to check it with (default: this install's, read now) */
export async function verifyBackup(backupPath: string, hexKey?: string): Promise<VerifyResult> {
  if (!existsSync(backupPath)) return { valid: false, error: 'File not found' }

  // For .pulse-backup files, extract DB to temp dir first
  let dbToCheck = backupPath
  let tmpDir: string | null = null
  let hasEnvelope = false
  let portable = false

  if (isPulseBackupPath(backupPath)) {
    let zip: OpenZipResult | null = null
    try {
      const compressedSize = statSync(backupPath).size
      if (compressedSize > maxBackupBytes()) {
        return { valid: false, error: tooBigToRestore() }
      }
      zip = await openZip(backupPath)
      const dbEntry = zip.entries.find(e => isSafeDbEntryName(e.entryName))
      if (!dbEntry) return { valid: false, error: 'No database file found in archive' }
      hasEnvelope = zip.entries.some(e => e.entryName === KEY_ENVELOPE_ENTRY)
      if (hasEnvelope) {
        try { portable = hasPortableCredentials(JSON.parse((await zip.readEntry(KEY_ENVELOPE_ENTRY)).toString('utf8'))) }
        catch { /* The database may still be usable on this install. */ }
      }
      tmpDir = join(getBackupDir(), `verify-tmp-${Date.now()}-${randomUUID()}`)
      mkdirSync(tmpDir, { recursive: true, mode: 0o700 })
      dbToCheck = join(tmpDir, dbEntry.entryName)
      // Validate extracted path stays within tmpDir
      try { assertPathWithin(dbToCheck, tmpDir) } catch (err) {
        logger.warn('backup', 'Path traversal detected in backup archive', err)
        if (tmpDir) { try { rmSync(tmpDir, { recursive: true, force: true }) } catch (cleanErr: unknown) {
          logger.warn('backup', 'Could not remove verify temp dir after traversal check', cleanErr)
        } }
        return { valid: false, error: 'Path traversal detected in archive' }
      }
      await zip.extractEntry(dbEntry.entryName, dbToCheck)
      if (!existsSync(dbToCheck)) return { valid: false, error: 'Extraction failed' }

      // Verify SHA-256 hash if metadata includes one (streaming to avoid blocking)
      const metaEntryInfo = zip.entries.find(e => e.entryName === 'backup-meta.json')
      if (metaEntryInfo) {
        try {
          const metaBuf = await zip.readEntry('backup-meta.json')
          const meta = JSON.parse(metaBuf.toString('utf8'))
          if (meta.dbSha256) {
            const actualHash = await streamHash(dbToCheck)
            if (actualHash !== meta.dbSha256) {
              if (tmpDir) { try { rmSync(tmpDir, { recursive: true, force: true }) } catch (cleanErr: unknown) {
                logger.warn('backup', 'Could not remove verify temp dir after hash mismatch', cleanErr)
              } }
              return { valid: false, error: 'Database file hash mismatch — backup may be corrupted' }
            }
          }
        } catch (err) {
          logger.warn('backup', 'Could not parse backup-meta.json — skipping hash check', err)
        }
      }
    } catch (err) {
      if (tmpDir) { try { rmSync(tmpDir, { recursive: true, force: true }) } catch (cleanErr: unknown) {
        logger.warn('backup', 'Could not remove verify temp dir after archive error', cleanErr)
      } }
      return { valid: false, error: err instanceof Error ? err.message : 'Archive read failed' }
    } finally {
      zip?.close()
    }
  }

  try {
    const { schemaVersion, tableCount } = readEncryptedDbInfo(dbToCheck, hexKey ?? getDbKey().toString('hex'))
    return { valid: true, schemaVersion, tableCount, hasKeyEnvelope: portable }
  } catch (err) {
    // This install's key doesn't open it. With a key envelope inside, it was made
    // by another Pulse (another computer, or before a reinstall) and can still be
    // restored with that Pulse's password or recovery key. A file that opens but
    // is damaged isn't another Pulse's.
    const damaged = (err as { code?: unknown } | null)?.code === 'SQLITE_CORRUPT'
    return { valid: false, error: err instanceof Error ? err.message : 'Could not open backup database', otherPulse: hasEnvelope && !damaged }
  } finally {
    if (tmpDir) {
      try { rmSync(tmpDir, { recursive: true, force: true }) } catch (err) {
        logger.warn('backup', 'Could not remove verify temp dir', err)
      }
    }
  }
}

/**
 * A backup in a person's folder is one this Pulse made: it opens with this
 * install's key and carries the key envelope. Its own made-at time, or null.
 * Used before adopting copies into the list pruning works from (M1).
 */
export async function ownBackupMadeAt(backupPath: string, hexKey: string): Promise<string | null> {
  const check = await verifyBackup(backupPath, hexKey)
  if (!check.valid || check.hasKeyEnvelope !== true) return null
  return (await getBackupMadeInfo(backupPath)).madeAt
}

/**
 * When a backup was made and by which Pulse, for the restore preview. Read from
 * backup-meta.json in a .pulse-backup, or from the timestamp in a local
 * backup's file name.
 */
export async function getBackupMadeInfo(backupPath: string): Promise<{ madeAt: string | null; appVersion: string | null }> {
  if (isPulseBackupPath(backupPath)) {
    let zip: OpenZipResult | null = null
    try {
      zip = await openZip(backupPath)
      if (!zip.entries.some(e => e.entryName === 'backup-meta.json')) return { madeAt: null, appVersion: null }
      const meta = JSON.parse((await zip.readEntry('backup-meta.json')).toString('utf8')) as { created?: unknown; appVersion?: unknown }
      const madeAt = typeof meta.created === 'string' && !isNaN(Date.parse(meta.created)) ? meta.created : null
      const appVersion = typeof meta.appVersion === 'string' && /^[\w.+-]{1,40}$/.test(meta.appVersion) ? meta.appVersion : null
      return { madeAt, appVersion }
    } catch (err) {
      logNonFatal('backup', 'read backup-meta.json for preview', err)
      return { madeAt: null, appVersion: null }
    } finally {
      zip?.close()
    }
  }
  const m = basename(backupPath).match(/(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.db$/)
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
    return { madeAt: d.toISOString(), appVersion: null }
  }
  try { return { madeAt: statSync(backupPath).mtime.toISOString(), appVersion: null } } catch { return { madeAt: null, appVersion: null } }
}

// ──────────────────────────────────────────────────────────────────────────────
// Layer 2 — Scheduled backup (interval-based, user destination, rolling 10)
// ──────────────────────────────────────────────────────────────────────────────

// ── Scheduled backup config persistence ──────────────────────────────────────

interface ScheduledConfigStore {
  scheduledBackup: PersistentScheduledConfig
  secondPlace: SecondPlaceConfig
}

let _configStore: Store<ScheduledConfigStore> | null = null

function getConfigStore(): Store<ScheduledConfigStore> {
  if (!_configStore) {
    const cwd = getPortableDataDir()
    _configStore = tightenStore(new Store<ScheduledConfigStore>(privateStoreOptions('pulse-backup-config', cwd)))
  }
  return _configStore
}

export interface PersistentScheduledConfig {
  enabled: boolean
  intervalHours: number
  destinationDir: string
  /** Last backup that worked */
  lastRunISO: string | null
  /** Why the most recent attempt failed; cleared when one works */
  lastError?: string | null
  lastAttemptISO?: string | null
  /** The scheduled backups Pulse wrote in a folder outside its own: the only ones pruning may remove there (M1) */
  ownCopies?: OwnCopies | null
  /** What the last prune there left alone or couldn't remove */
  lastPrune?: PruneReport | null
}

export function getScheduledConfig(): PersistentScheduledConfig {
  const store = getConfigStore()
  return store.get('scheduledBackup', {
    enabled: false,
    intervalHours: 24,
    destinationDir: getBackupDir(),
    lastRunISO: null
  }) as PersistentScheduledConfig
}

export function setScheduledConfig(config: PersistentScheduledConfig): void {
  const store = getConfigStore()
  store.set('scheduledBackup', config)
}

/**
 * The scheduled backup being written, if any. A large database on a slow
 * folder takes minutes, and lastRunISO is written only at the end, so a tick
 * on unlock or "Run now" in that time would start a second one: twice the
 * disk work, and two runs in the same second would write one .tmp file.
 */
let scheduledRunning: Promise<string> | null = null

/** One scheduled backup at a time: a call while one is writing gets that one */
function performScheduledOnce(config: PersistentScheduledConfig): Promise<string> {
  if (!scheduledRunning) {
    scheduledRunning = performScheduledBackup(config).finally(() => { scheduledRunning = null })
  }
  return scheduledRunning
}

export async function checkAndRunScheduled(): Promise<void> {
  const config = getScheduledConfig()
  if (!config.enabled) return
  // Already writing one (a tick on unlock while a long run goes on): that one counts
  if (scheduledRunning) return

  const dbPath = getStoredDbPath()
  if (!dbPath || !existsSync(dbPath)) return

  // Check if interval has elapsed (a last run dated ahead of now counts as never)
  const lastRun = trustedPastMs(config.lastRunISO)
  if (lastRun !== null) {
    const elapsedMs = Date.now() - lastRun
    const intervalMs = config.intervalHours * 60 * 60 * 1000
    if (elapsedMs < intervalMs) return
  }

  try {
    const destPath = await performScheduledOnce(config)
    logger.info('backup', `Scheduled backup saved: ${destPath}`)
  } catch (err) {
    logger.error('backup', 'Scheduled backup failed', err)
    recordScheduledFailure(err)
  }
}

/** Remember a failed scheduled run so Settings, the checkup and the status bar can say so. */
function recordScheduledFailure(err: unknown): void {
  // Stopped by "Erase everything": nothing about the erased data is written back into its cleared settings
  if (err instanceof Error && err.message === ERASED_DURING_BACKUP) return
  try {
    setScheduledConfig({ ...getScheduledConfig(), lastError: describeBackupError(err), lastAttemptISO: new Date().toISOString() })
  } catch (storeErr) { logNonFatal('backup', 'record scheduled backup failure', storeErr) }
}

/**
 * Write one scheduled backup to the configured folder and record the run.
 * Throws on failure; callers decide whether to log or report it.
 */
async function performScheduledBackup(config: PersistentScheduledConfig): Promise<string> {
  const dbPath = getStoredDbPath()
  if (!dbPath || !existsSync(dbPath)) throw new Error('Database file not found')
  const destDir = config.destinationDir || getBackupDir()
  mkdirSync(destDir, { recursive: true, mode: 0o700 })
  // Leftovers from an earlier run cut short, here and in Pulse's own folder (P-006)
  cleanBackupLeftovers(destDir)
  if (resolve(destDir) !== resolve(getBackupDir())) cleanBackupLeftovers(getBackupDir())
  const madeAt = new Date()
  const destPath = unusedCopyPath(destDir, 'pulse-scheduled-', '.pulse-backup')
  await createPulseBackup(dbPath, destPath, 'scheduled')
  let pruned: Pick<PersistentScheduledConfig, 'ownCopies' | 'lastPrune'> = {}
  if (isOutsideDataFolder(destDir)) {
    // A folder other people or programs may write to: remove only what Pulse wrote there (M1)
    try {
      const keyHex = getDbKey().toString('hex')
      const justMade = await describeOwnCopy(destPath, basename(destPath), madeAt)
      const { copies, report } = await pruneOwnCopies({
        dir: destDir, nameRe: SCHEDULED_NAME, recorded: ownCopiesFor(getScheduledConfig().ownCopies, destDir), justMade,
        keep: MAX_SCHEDULED_BACKUPS, confirm: (p) => ownBackupMadeAt(p, keyHex),
      })
      pruned = { ownCopies: { dir: destDir, copies }, lastPrune: report }
    } catch (err) { logNonFatal('backup', 'prune scheduled backups', err) }
  } else {
    pruneBackups(destDir, 'pulse-scheduled-', '.pulse-backup', MAX_SCHEDULED_BACKUPS, basename(destPath))
  }
  // Re-read so a settings change saved while the backup was writing isn't undone
  const nowISO = new Date().toISOString()
  setScheduledConfig({ ...getScheduledConfig(), ...pruned, lastRunISO: nowISO, lastAttemptISO: nowISO, lastError: null })
  if (isOutsideDataFolder(destDir)) recordOffsiteBackup(destPath)
  await afterPulseBackup(destPath)
  return destPath
}

// ── A second place for backups (6d): each new backup is copied there too ─────

let _afterPulseBackup: ((path: string) => Promise<void>) | null = null

/** backup-second-place.ts hands its copier in at startup (it imports this file, so it can't be imported here) */
export function setAfterPulseBackup(fn: ((path: string) => Promise<void>) | null): void { _afterPulseBackup = fn }

/** How long locking and quitting wait for a copy to the second place */
export const LOCK_COPY_MS = 5000
export const QUIT_COPY_MS = 8000

let _beforeClosing: ((limitMs: number) => Promise<unknown>) | null = null

/** backup-second-place.ts hands in its copy-before-closing at startup, like setAfterPulseBackup */
export function setBeforeClosing(fn: ((limitMs: number) => Promise<unknown>) | null): void { _beforeClosing = fn }

/**
 * When Pulse locks or quits, while the database is still open: a copy to the
 * second place if anything changed, waited for at most `limitMs` (the copier
 * enforces the limit); never throws.
 */
export async function copyBeforeClosingIfSet(limitMs: number): Promise<void> {
  try { await _beforeClosing?.(limitMs) } catch (err) { logNonFatal('backup', 'copy to the second place before closing', err) }
}

async function afterPulseBackup(path: string): Promise<void> {
  // A copy that fails is recorded by the copier and shown on the dashboard; the backup itself worked
  try { await _afterPulseBackup?.(path) } catch (err) { logNonFatal('backup', 'copy to the second place', err) }
}

/** A .pulse-backup (database, metadata and key envelope) written to `destPath`, nothing else recorded */
export async function writePulseBackup(destPath: string, backupType: string): Promise<number> {
  const dbPath = getStoredDbPath()
  if (!dbPath || !existsSync(dbPath)) throw new Error('Database file not found')
  return createPulseBackup(dbPath, destPath, backupType)
}

/** What is inside a database file, counted read-only with `hexKey`: lists, records (not in the Trash), notes (not voided), files */
function countContents(dbFile: string, hexKey: string): BackupContents {
  let db: InstanceType<typeof BetterSqlite3> | null = null
  try {
    db = new BetterSqlite3(dbFile, { readonly: true })
    applyCipherSettings(db)
    setEncryptionKey(db, hexKey)
    const n = (sql: string) => (db!.prepare(sql).get() as { n: number }).n
    const has = (table: string) => !!db!.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
    return {
      lists: n(`SELECT COUNT(*) AS n FROM grids g WHERE ${liveGrid('g')}`),
      records: n(`SELECT COUNT(*) AS n FROM rows r JOIN grids g ON g.id = r.grid_id WHERE ${notTrashedRow('r')} AND ${liveGrid('g')}`),
      notes: n('SELECT COUNT(*) AS n FROM case_log WHERE voided_at IS NULL'),
      files: has('attachments') ? n('SELECT COUNT(*) AS n FROM attachments WHERE deleted_at IS NULL') : 0,
    }
  } finally {
    try { db?.close() } catch (err) { logNonFatal('backup', 'close backup after counting', err) }
  }
}

/** What is inside a backup, opened with this install's key. Nothing is restored. Throws if it can't be opened. */
export async function countBackupContents(backupPath: string): Promise<BackupContents> {
  return withBackupDbFile(backupPath, (dbFile) => countContents(dbFile, getDbKey().toString('hex')))
}

/** Why opening a backup the way a new computer does failed, in plain words */
export class BackupOpenError extends Error {}

/**
 * Open a .pulse-backup exactly the way a new computer does (6d, "Test my
 * backup"): its own key envelope unwrapped with `secret` (the password or
 * the recovery key, nothing from this install), the database checked
 * against its hash and opened with the key that came out, and what's inside
 * counted. Nothing is restored; the extracted copy is removed.
 */
export async function openBackupWithSecret(backupPath: string, secret: string): Promise<BackupContents> {
  if (!isPulseBackupPath(backupPath)) throw new BackupOpenError("This isn't a backup another computer can open: only .pulse-backup files carry what it needs.")
  if (statSync(backupPath).size > maxBackupBytes()) throw new BackupOpenError(tooBigToRestore())
  const tmpDir = join(getBackupDir(), `verify-tmp-${Date.now()}-${randomUUID()}`)
  mkdirSync(tmpDir, { recursive: true, mode: 0o700 })
  let zip: OpenZipResult | null = null
  let dbKey: Buffer | null = null
  try {
    try { zip = await openZip(backupPath) } catch { throw new BackupOpenError("This backup didn't open. It may be damaged.") }
    const dbEntry = zip.entries.find(e => isSafeDbEntryName(e.entryName))
    if (!dbEntry) throw new BackupOpenError("This backup didn't open. It may be damaged.")
    if (!zip.entries.some(e => e.entryName === KEY_ENVELOPE_ENTRY)) throw new BackupOpenError("This backup doesn't carry what another computer needs to open it. Make a new one with \"Back up now\".")
    let envelope: unknown
    try { envelope = JSON.parse((await zip.readEntry(KEY_ENVELOPE_ENTRY)).toString('utf8')) } catch { envelope = null }
    if (isNewerKeyEnvelope(envelope)) throw new BackupOpenError(NEWER_BACKUP)
    if (!isValidKeyEnvelope(envelope)) throw new BackupOpenError("This backup's key information is damaged. Make a new one with \"Back up now\".")
    try { dbKey = await unwrapKeyEnvelope(envelope, secret) } catch {
      throw new BackupOpenError("That password or recovery key doesn't open this backup. If you changed your password after it was made, try the old one, or your recovery key.")
    }
    const extracted = join(tmpDir, dbEntry.entryName)
    assertPathWithin(extracted, tmpDir)
    await zip.extractEntry(dbEntry.entryName, extracted)
    if (zip.entries.some(e => e.entryName === 'backup-meta.json')) {
      let meta: { dbSha256?: string } = {}
      try { meta = JSON.parse((await zip.readEntry('backup-meta.json')).toString('utf8')) as { dbSha256?: string } } catch { meta = {} }
      if (meta.dbSha256 && (await streamHash(extracted)) !== meta.dbSha256) throw new BackupOpenError("This backup is damaged: its data doesn't match its checksum. Make a new one with \"Back up now\".")
    }
    const hex = dbKey.toString('hex')
    try {
      const { schemaVersion } = readEncryptedDbInfo(extracted, hex)
      if (schemaVersion > latestSchemaVersion()) throw new BackupOpenError(NEWER_BACKUP)
      return countContents(extracted, hex)
    } catch (err) {
      if (err instanceof BackupOpenError) throw err
      throw new BackupOpenError("This backup didn't open. It may be damaged. Make a new one with \"Back up now\".")
    }
  } finally {
    if (dbKey) dbKey.fill(0)
    zip?.close()
    try { rmSync(tmpDir, { recursive: true, force: true }) } catch (err) { logNonFatal('backup', 'cleanup backup test temp dir', err) }
  }
}

/** Where the second place is and what happened there; kept with the backup settings, outside the database */
export interface SecondPlaceConfig {
  dir: string | null
  /** How many copies to keep there */
  keep: number
  lastCopyISO: string | null
  lastCopyPath: string | null
  /** Why the last copy didn't work; cleared when one does */
  lastError: string | null
  lastAttemptISO: string | null
  /** The dashboard line stays away until then */
  snoozeUntilISO: string | null
  lastTest: SecondPlaceTestResult | null
  /** The copies Pulse wrote there: the only ones pruning may remove (security sweep M1) */
  ownCopies: OwnCopies | null
  /** What the last prune left alone or couldn't remove */
  lastPrune: PruneReport | null
}

export const SECOND_PLACE_KEEP = 10
const SECOND_PLACE_DEFAULTS: SecondPlaceConfig = {
  dir: null, keep: SECOND_PLACE_KEEP, lastCopyISO: null, lastCopyPath: null, lastError: null, lastAttemptISO: null, snoozeUntilISO: null, lastTest: null,
  ownCopies: null, lastPrune: null,
}

export function getSecondPlaceConfig(): SecondPlaceConfig {
  const stored = getConfigStore().get('secondPlace', SECOND_PLACE_DEFAULTS) as Partial<SecondPlaceConfig> | undefined
  return { ...SECOND_PLACE_DEFAULTS, ...(stored && typeof stored === 'object' ? stored : {}) }
}

export function setSecondPlaceConfig(patch: Partial<SecondPlaceConfig>): SecondPlaceConfig {
  const next = { ...getSecondPlaceConfig(), ...patch }
  getConfigStore().set('secondPlace', next)
  return next
}

/**
 * Plain-language reason a backup couldn't be written, for people who don't
 * know what EACCES means.
 */
export function describeBackupError(err: unknown): string {
  const code = (err as { code?: string } | null)?.code
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'The backup folder can\'t be found. If it\'s on a USB drive or network folder, check that it\'s connected.'
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'Pulse isn\'t allowed to save in the backup folder. Choose a different folder.'
  if (code === 'PULSE_DATA_DRIVE_FULL' || code === 'SQLITE_FULL') return "The drive that holds your Pulse data is full, so the backup couldn't be made. Free up space on that drive, then try again. Settings → Backup shows how much room Pulse's own backups use."
  if (code === 'ENOSPC') return 'The backup drive is full. Free up space or choose a different folder.'
  if ((code === 'PULSE_TOO_BIG' || code === 'PULSE_BACKUP_CREDENTIALS' || code === 'PULSE_BACKUP_EXISTS') && err instanceof Error) return err.message
  if (err instanceof Error && err.message === 'Database file not found') return 'Pulse couldn\'t find your data file to back up.'
  return 'The backup couldn\'t be saved. Try again, or choose a different folder.'
}

/** "Run now" in Settings: back up to the scheduled folder straight away. */
export async function runScheduledBackupNow(): Promise<{ ran: boolean; destPath?: string; lastRunISO?: string | null; error?: string }> {
  try {
    const destPath = await performScheduledOnce(getScheduledConfig())
    logger.info('backup', `Scheduled backup (run now) saved: ${destPath}`)
    return { ran: true, destPath, lastRunISO: getScheduledConfig().lastRunISO }
  } catch (err) {
    logger.error('backup', 'Scheduled backup (run now) failed', err)
    recordScheduledFailure(err)
    return { ran: false, error: describeBackupError(err) }
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// Layer 3 — Manual Pack & Go (compressed zip → .pulse-backup)
// ──────────────────────────────────────────────────────────────────────────────

export interface ManualBackupResult {
  destPath: string
  sizeBytes: number
}

export async function runManualBackup(destPath: string): Promise<ManualBackupResult> {
  const dbPath = getStoredDbPath()
  if (!dbPath || !existsSync(dbPath)) {
    throw new Error('Database file not found')
  }

  const finalPath = withPulseBackupExtension(destPath)
  const sizeBytes = await createPulseBackup(dbPath, destPath, 'manual')
  if (isOutsideDataFolder(dirname(finalPath))) recordOffsiteBackup(finalPath)
  await afterPulseBackup(finalPath)

  return { destPath: finalPath, sizeBytes }
}

// ──────────────────────────────────────────────────────────────────────────────
// Pre-migration safety backup
// ──────────────────────────────────────────────────────────────────────────────

const MAX_PRE_MIGRATION_BACKUPS = 5

// The name is the marker, so a stop immediately after the atomic rename can't
// leave an unmarked original. A later attempt may start at a higher version.
const ACTIVE_MIGRATION_COPY = /^pulse-pre-migration-v\d+-to-v\d+-\d{8}-\d{6}(?:-\d+)?-(pending|retry)\.db$/

/** After a successful upgrade both copies can age out normally again. */
export function finishMigrationBackup(dbPath: string): void {
  const dir = join(dirname(dbPath), 'backups')
  try {
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return
    for (const name of readdirSync(dir).filter(f => ACTIVE_MIGRATION_COPY.test(f))) {
      const base = join(dir, name.replace(/-(pending|retry)\.db$/, ''))
      renameSync(join(dir, name), freeCopyPath(base, '.db'))
    }
  } catch (err) { logNonFatal('backup', 'release migration safety copies', err) }
}

/** Safety copies made before a restore: the newest few are kept, since each is a whole database (files included) */
const MAX_PRE_RESTORE_COPIES = 3

/** `justMade`, the safety copy this restore just wrote, is never removed */
function prunePreRestoreCopies(dir: string, justMade: string, source: string): void {
  try {
    pruneBackups(dir, 'pulse-pre-restore-', '.db', MAX_PRE_RESTORE_COPIES, basename(justMade), basename(source))
    pruneBackups(dir, 'pulse-pre-restore-', '.pulse-backup', MAX_PRE_RESTORE_COPIES, basename(justMade), basename(source))
  } catch (err) { logNonFatal('backup', 'prune pre-restore copies', err) }
}

/** Backups made before a template update: the newest few are kept */
const MAX_BEFORE_UPDATE_COPIES = 5

/**
 * A full backup in Pulse's own backup folder before a newer template file
 * updates the setup (6c). It carries the key envelope like any .pulse-backup,
 * so it restores with the password or recovery key. Returns where it is.
 */
export async function backupBeforeUpdate(): Promise<string> {
  const dbPath = getStoredDbPath()
  if (!dbPath || !existsSync(dbPath)) throw new Error('Database file not found')
  const dir = getBackupDir()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const dest = unusedCopyPath(dir, 'pulse-before-update-', '.pulse-backup')
  await createPulseBackup(dbPath, dest, 'before-update')
  try { pruneBackups(dir, 'pulse-before-update-', '.pulse-backup', MAX_BEFORE_UPDATE_COPIES, basename(dest)) } catch (err) { logNonFatal('backup', 'prune before-update copies', err) }
  return dest
}

/**
 * Called by runMigrations() before applying any pending schema upgrades.
 * Checkpoints the WAL so the DB file is self-consistent, then copies it.
 * If the migration fails, the user can restore from this file.
 */
export function runPreMigrationBackup(
  fromVersion: number,
  toVersion: number,
  dbPath: string,
  database: DatabaseBridge
): void {
  // Only upgrades of existing workspaces get here. A missing source is a failure.
  if (!existsSync(dbPath)) throw new Error('The data file is missing.')

  try {
    const backupDir = join(dirname(dbPath), 'backups')
    mkdirSync(backupDir, { recursive: true, mode: 0o700 })

    // Flush WAL into the main DB file so the copy is self-consistent.
    // Use exclusive lock to prevent writes between checkpoint and copy.
    const active = readdirSync(backupDir).filter(f => ACTIVE_MIGRATION_COPY.test(f))
    const original = active.find(f => f.endsWith('-pending.db'))
    const destPath = unusedCopyPath(backupDir, `pulse-pre-migration-v${fromVersion}-to-v${toVersion}-`, original ? '-retry.db' : '-pending.db')
    let released = false
    const releaseExclusive = (): void => {
      if (released) return
      released = true
      database.pragma('locking_mode=NORMAL')
      // A no-op read is required to actually release the EXCLUSIVE lock
      database.pragma('journal_mode')
    }
    try {
      database.pragma('locking_mode=EXCLUSIVE')
      checkpointForCopy(database)
      // On Windows, release EXCLUSIVE lock before atomicCopyFileSync so LockFileEx byte-range locks (>1 GiB) are cleared
      if (process.platform === 'win32') releaseExclusive()
      atomicCopyFileSync(dbPath, destPath)
    } finally {
      releaseExclusive()
    }
    if (process.platform !== 'win32') {
      try { chmodSync(destPath, 0o600) } catch (err) { logNonFatal('backup', 'chmod pre-migration backup file', err) }
    }

    // Retire a previous retry only once its replacement is safely on disk.
    for (const prior of active) {
      if (!prior.endsWith('-retry.db')) continue
      try { unlinkSync(join(backupDir, prior)) } catch (err) { logNonFatal('backup', 'remove old migration retry copy', err) }
    }
    pruneBackups(backupDir, 'pulse-pre-migration-', '.db', MAX_PRE_MIGRATION_BACKUPS, basename(destPath), original)

    logger.info('backup', `Pre-migration backup saved: ${destPath}`)
  } catch (err) {
    // Earlier migrations may commit before a later one fails. Only a full
    // copy can put the workspace back at its original version.
    logger.error('backup', 'Pre-migration backup failed. Upgrade paused.', err)
    throw err
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// Restore
// ──────────────────────────────────────────────────────────────────────────────

let restoreRunning: Promise<unknown> | null = null
/** A lock stopped waiting for the restore under way (it took too long): the restore must change nothing more */
let restoreGivenUp = false

export const RESTORE_UNDER_WAY = 'A restore is already under way. Wait for it to finish, then try again.'
/** How long a lock or a quit waits for a restore before it goes ahead anyway */
export const RESTORE_WAIT_MS = 60_000

/**
 * Run a restore from Settings or the lock screen. A lock asked for meanwhile (the idle timer,
 * Ctrl+L, sleep, the tray) waits for it through restoreDone(): a restore
 * closes the database and reopens it with the key at the end, so a lock in
 * between left nothing to open it with, rolled the restore back and said the
 * previous data couldn't be put back; and a restore of another Pulse's backup
 * set the key again behind the lock screen. One restore at a time: a second
 * would close and replace the database under the first, and its end would let
 * a lock through while the first still ran.
 */
export async function whileRestoring<T>(fn: () => Promise<T>): Promise<T> {
  if (restoreRunning) throw new Error(RESTORE_UNDER_WAY)
  restoreGivenUp = false
  const run = fn()
  restoreRunning = run
  try { return await run } finally { if (restoreRunning === run) restoreRunning = null }
}

/**
 * Resolves once no restore is running (at once when none is), or after
 * `limitMs`: a backup on a drive that stopped answering mustn't keep the key
 * in memory through sleep. The lock then goes ahead, and the restore, when it
 * carries on, stops before it replaces anything (stopIfLockWentAhead) or, past
 * that point, finds the key gone and asks the person to sign in. Later locks
 * don't wait again for the same restore.
 */
export async function restoreDone(limitMs = RESTORE_WAIT_MS): Promise<void> {
  const deadline = Date.now() + limitMs
  while (restoreRunning && !restoreGivenUp) {
    const run = restoreRunning
    const left = deadline - Date.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = left <= 0 || await Promise.race([
      run.then(() => false, () => false),
      new Promise<boolean>(r => { timer = setTimeout(() => r(true), left) }),
    ])
    clearTimeout(timer)
    if (timedOut && restoreRunning === run) {
      restoreGivenUp = true
      logger.warn('backup', 'A restore took too long, so Pulse went ahead without waiting for it; it will change nothing more')
    }
  }
}

/** A restore calls this before each step that changes the data: a lock or quit that stopped waiting means stop here */
function stopIfLockWentAhead(): void {
  if (restoreGivenUp) throw new Error(LOCKED_DURING_RESTORE)
}

/**
 * Restore from a .db file (Layer 1 or Layer 2 backup).
 * Creates a safety backup of the current DB first, then overwrites.
 * Returns the safety backup path.
 */
export async function restoreFromDb(backupDbPath: string): Promise<string> {
  const dbPath = getStoredDbPath()
  if (!dbPath) throw new Error('No active database path found')
  if (!existsSync(backupDbPath)) throw new Error('Backup file not found')
  // From here on it runs without a pause, so this is the only point a lock can have gone ahead
  stopIfLockWentAhead()

  // Checkpoint WAL so the safety copy captures all recent changes; stop if it can't
  flushWalBeforeRestore(dbPath)
  // A raw file with its own live journal may have verified successfully
  // through SQLite, but copying only that file would omit its latest edits.
  requireStandaloneDatabase(backupDbPath)

  // Safety backup before restore
  const safetyDir = getBackupDir()
  mkdirSync(safetyDir, { recursive: true, mode: 0o700 })
  const safetyPath = unusedCopyPath(safetyDir, 'pulse-pre-restore-', '.db')
  if (existsSync(dbPath)) {
    atomicCopyFileSync(dbPath, safetyPath)
  }

  // Close DB before overwriting to avoid file-lock issues (especially on Windows)
  closeDatabaseIfOpen()

  // Atomic publication leaves the original in place on failure. Never write
  // the safety copy over it if a journal appeared after the checkpoint.
  removeStaleCompanions(dbPath)
  atomicCopyFileSync(backupDbPath, dbPath)

  prunePreRestoreCopies(safetyDir, safetyPath, backupDbPath)
  return safetyPath
}

/**
 * Restore from a .pulse-backup zip file (Layer 3).
 * Uses yauzl for streaming extraction — no shell commands, no injection risk.
 * Returns the safety backup path.
 */
export async function restoreFromPulseBackup(backupZipPath: string): Promise<string> {
  if (!existsSync(backupZipPath)) throw new Error('Backup file not found')

  // Reject oversized compressed files before opening (zip bomb pre-check)
  const compressedSize = statSync(backupZipPath).size
  if (compressedSize > maxBackupBytes()) {
    throw new Error(tooBigToRestore())
  }

  const dbPath = getStoredDbPath()
  if (!dbPath) throw new Error('No active database path found')
  stopIfLockWentAhead()

  // Checkpoint WAL so the safety copy captures all recent changes; stop if it can't
  flushWalBeforeRestore(dbPath)

  // Safety backup before touching anything
  const safetyDir = getBackupDir()
  mkdirSync(safetyDir, { recursive: true, mode: 0o700 })
  const safetyPath = unusedCopyPath(safetyDir, 'pulse-pre-restore-', '.db')
  if (existsSync(dbPath)) {
    atomicCopyFileSync(dbPath, safetyPath)
  }

  // Close DB before overwriting to avoid file-lock issues (especially on Windows)
  closeDatabaseIfOpen()

  const tmpDir = join(safetyDir, `restore-tmp-${Date.now()}-${randomUUID()}`)
  mkdirSync(tmpDir, { recursive: true, mode: 0o700 })

  let zip: OpenZipResult | null = null
  try {
    zip = await openZip(backupZipPath)

    // Zip bomb protection: validate total uncompressed size before extracting anything
    const totalUncompressed = zip.entries.reduce((sum, e) => sum + e.uncompressedSize, 0)
    if (totalUncompressed > maxBackupBytes()) {
      throw new Error(tooBigToRestore())
    }

    // Find the .db entry — reject any entry with path traversal components
    const dbEntry = zip.entries.find(e => isSafeDbEntryName(e.entryName))
    if (!dbEntry) throw new Error('No database file found in backup archive')

    // Extract to isolated tmpDir only — no shell, no path traversal
    const extractedPath = join(tmpDir, dbEntry.entryName)

    // Validate extracted path stays within tmpDir (defense against path traversal)
    assertPathWithin(extractedPath, tmpDir)

    await zip.extractEntry(dbEntry.entryName, extractedPath)
    if (!existsSync(extractedPath)) throw new Error('Extraction failed — file missing after extract')

    // A damaged archive can still unzip without error, so check the recorded hash
    // here too (not only in verifyBackup) before it replaces the current data
    if (zip.entries.some(e => e.entryName === 'backup-meta.json')) {
      let meta: { dbSha256?: unknown } | null = null
      try { meta = JSON.parse((await zip.readEntry('backup-meta.json')).toString('utf8')) as { dbSha256?: unknown } } catch (err) {
        logger.warn('backup', 'Could not read backup-meta.json — skipping hash check', err)
      }
      if (typeof meta?.dbSha256 === 'string' && (await streamHash(extractedPath)) !== meta.dbSha256) {
        throw new Error('Database file hash mismatch — backup may be corrupted')
      }
    }

    // Reading the backup may have taken long enough for a lock to go ahead (restoreDone)
    stopIfLockWentAhead()
    // Remove stale WAL/SHM BEFORE overwriting, then atomic copy
    removeStaleCompanions(dbPath)
    atomicCopyFileSync(extractedPath, dbPath)
  } finally {
    zip?.close()
    // Always remove temp dir — even on error, to avoid unencrypted DB data residue
    try { rmSync(tmpDir, { recursive: true, force: true }) } catch (err) { logNonFatal('backup', 'cleanup restore temp dir', err) }
  }

  prunePreRestoreCopies(safetyDir, safetyPath, backupZipPath)
  return safetyPath
}

// ──────────────────────────────────────────────────────────────────────────────
// Backup info
// ──────────────────────────────────────────────────────────────────────────────

export interface BackupInfo {
  layer1: { count: number; newest: string | null; oldest: string | null; dir: string }
  /** Everything in Pulse's own backups folder (auto, scheduled there, before-restore, before-update), in bytes */
  backupFolderBytes: number
  /** Free space on the drive that holds that folder, in bytes; null when it can't be read */
  backupDriveFreeBytes: number | null
  lastAutoBackup: string | null
  lastAutoBackupFailed: boolean
  lastAutoBackupError: string | null
}

// ── Auto-backup status tracking ──────────────────────────────────────────────
// Persists failure state in electron-store so the renderer can warn on next launch.

interface BackupStatusStore {
  backupStatus: { failed: boolean; error: string | null; timestamp: string | null }
  /** Last backup saved outside the Pulse data folder (manual, Move, scheduled elsewhere, or the second place) */
  lastOffsiteISO: string | null
  /** Where that backup was saved */
  lastOffsitePath: string | null
  /** When Pulse started keeping track, so a new user isn't nagged on day one */
  trackingSinceISO: string | null
}

let _statusStore: Store<BackupStatusStore> | null = null

function getStatusStore(): Store<BackupStatusStore> {
  if (!_statusStore) {
    const cwd = getPortableDataDir()
    _statusStore = tightenStore(new Store<BackupStatusStore>(privateStoreOptions('pulse-backup-status', cwd)))
  }
  return _statusStore
}

/** True when `dir` is outside the folder that holds the database, i.e. a copy that survives losing it */
export function isOutsideDataFolder(dir: string): boolean {
  const roots = [getPortableDataDir(), getStoredDbPath() ? dirname(getStoredDbPath()!) : null].filter((r): r is string => !!r)
  const norm = (p: string): string => { const r = resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r }
  const target = norm(dir)
  return !roots.some(root => {
    const r = norm(root)
    return target === r || target.startsWith(r + sep)
  })
}

export function recordOffsiteBackup(path?: string): void {
  try {
    const store = getStatusStore()
    store.set('lastOffsiteISO', new Date().toISOString())
    store.set('lastOffsitePath', path ?? null)
  } catch (err) { logNonFatal('backup', 'record off-computer backup', err) }
}

export interface BackupHealth {
  lastOffsiteISO: string | null
  lastOffsitePath: string | null
  trackingSinceISO: string
  scheduled: {
    enabled: boolean
    intervalHours: number
    lastRunISO: string | null
    lastError: string | null
    /** On, failing, and at least two runs have been missed */
    overdue: boolean
  }
}

/** Everything the window needs to warn about backups that aren't happening. */
export function getBackupHealth(): BackupHealth {
  const store = getStatusStore()
  let trackingSinceISO = store.get('trackingSinceISO', null)
  if (!trackingSinceISO || trustedPastMs(trackingSinceISO) === null) {
    trackingSinceISO = new Date().toISOString()
    try { store.set('trackingSinceISO', trackingSinceISO) } catch (err) { logNonFatal('backup', 'record backup tracking start', err) }
  }
  const cfg = getScheduledConfig()
  const lastError = cfg.lastError ?? null
  const sinceMs = trustedPastMs(cfg.lastRunISO) ?? Date.parse(trackingSinceISO)
  const overdue = cfg.enabled && !!lastError && Date.now() - sinceMs > 2 * cfg.intervalHours * 60 * 60 * 1000
  // An off-computer backup dated ahead of now can't be believed: reported as none, so the reminder shows
  const lastOffsiteISO = store.get('lastOffsiteISO', null)
  return {
    lastOffsiteISO: trustedPastMs(lastOffsiteISO) === null ? null : lastOffsiteISO,
    lastOffsitePath: store.get('lastOffsitePath', null),
    trackingSinceISO,
    scheduled: { enabled: cfg.enabled, intervalHours: cfg.intervalHours, lastRunISO: cfg.lastRunISO, lastError, overdue },
  }
}

const LOCK_BACKUP_MIN_GAP_MS = 60 * 60 * 1000

/**
 * Auto-backup when Pulse locks (auto-lock, sleep, Ctrl+L), not only on quit:
 * many people never quit, the laptop just sleeps. At most once an hour.
 * Must run while the database is still open.
 */
export function runAutoBackupOnLock(): void {
  try {
    const last = getStatusStore().get('backupStatus', { failed: false, error: null, timestamp: null })
    const lastMs = trustedPastMs(last.timestamp)
    if (!last.failed && lastMs !== null && Date.now() - lastMs < LOCK_BACKUP_MIN_GAP_MS) return
  } catch (err) { logNonFatal('backup', 'read auto-backup status before lock backup', err) }
  // runAutoBackup's work is synchronous, so it finishes before the caller closes the database
  runAutoBackup().catch(err => logNonFatal('backup', 'auto-backup on lock', err))
}

export function recordAutoBackupSuccess(): void {
  try { getStatusStore().set('backupStatus', { failed: false, error: null, timestamp: new Date().toISOString() }) } catch (err) { logNonFatal('backup', 'record backup success to status store', err) }
}

export function recordAutoBackupFailure(error: string): void {
  try { getStatusStore().set('backupStatus', { failed: true, error, timestamp: new Date().toISOString() }) } catch (err) { logNonFatal('backup', 'record backup failure to status store', err) }
}

function getAutoBackupStatus(): { failed: boolean; error: string | null } {
  try {
    const status = getStatusStore().get('backupStatus', { failed: false, error: null, timestamp: null })
    return { failed: status.failed, error: status.error }
  } catch (err) {
    logger.error('backup', 'getAutoBackupStatus crashed', err)
    return { failed: true, error: err instanceof Error ? err.message : String(err) }
  }
}

/** How much room Pulse's own backups take, and what is left on their drive: every copy is a whole database, files included */
export function backupFolderUsage(dir = getBackupDir()): { bytes: number; freeBytes: number | null } {
  let bytes = 0
  try {
    for (const name of readdirSync(dir)) {
      try { const st = lstatSync(join(dir, name)); if (st.isFile()) bytes += st.size } catch { /* gone meanwhile */ }
    }
  } catch { /* no folder yet */ }
  let freeBytes: number | null = null
  try { const fsInfo = statfsSync(dir); freeBytes = fsInfo.bavail * fsInfo.bsize } catch { freeBytes = null }
  return { bytes, freeBytes }
}

export function getBackupInfo(): BackupInfo {
  const autoBackups = listAutoBackups()
  const status = getAutoBackupStatus()
  const usage = backupFolderUsage()
  return {
    layer1: {
      count: autoBackups.length,
      newest: autoBackups[0] || null,
      oldest: autoBackups[autoBackups.length - 1] || null,
      dir: getBackupDir()
    },
    backupFolderBytes: usage.bytes,
    backupDriveFreeBytes: usage.freeBytes,
    lastAutoBackup: autoBackups[0] || null,
    lastAutoBackupFailed: status.failed,
    lastAutoBackupError: status.error
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// New computer / lost credentials
// ──────────────────────────────────────────────────────────────────────────────

// Take the database out of service first and put it back last. If any part
// fails, reverse the completed moves before returning control to the caller.
function moveDatabaseFiles(from: string, to: string, puttingBack = false): void {
  const parts = ['', ...COMPANIONS]
  if (parts.some(s => databaseFileSize(to + s) !== undefined)) {
    throw new Error('Pulse found other files where it needed to put the data back.')
  }
  const moved: string[] = []
  try {
    for (const suffix of puttingBack ? parts.reverse() : parts) {
      if (databaseFileSize(from + suffix) === undefined) continue
      renameSync(from + suffix, to + suffix)
      moved.push(suffix)
    }
  } catch (err) {
    // If the drive itself has become unavailable, leave the main file
    // offline rather than make it possible to open it without its journal.
    try {
      for (const suffix of moved.reverse()) renameSync(to + suffix, from + suffix)
    } catch (rollbackErr) {
      logger.error('backup', 'Could not undo a partial database move', rollbackErr)
    }
    throw err
  }
}

/**
 * If a database file already exists where a NEW one is about to be created,
 * move it and any journals aside instead of letting a fresh key clobber it.
 * The orphan can still be recovered later with a backup's key envelope.
 * Returns the new base path, even for a companion without its main file,
 * or null if there was nothing to move.
 */
export function moveAsideExistingDatabase(dbPath: string, prefix = 'pulse-orphaned-'): string | null {
  if (databaseFileSize(dbPath) === undefined && !COMPANIONS.some(s => databaseFileSize(dbPath + s) !== undefined)) return null
  const dest = unusedCopyPath(dirname(dbPath), prefix, '.db')
  moveDatabaseFiles(dbPath, dest)
  return dest
}

/**
 * A restore that brings its own sign-in (another Pulse's backup, or one
 * restored on the lock screen) moves the previous database aside under this
 * name until the new sign-in is written. Still there at a sign-in, it means
 * the restore was cut short in between (Pulse killed, power lost).
 */
const MOVED_FOR_RESTORE = 'pulse-moved-for-restore-'
const PREVIOUS_SLOT = MOVED_FOR_RESTORE + 'slot-'

function previousSlotFile(dbPath: string): string | null {
  const tag = restoreSlotTag()
  return tag ? join(dirname(dbPath), PREVIOUS_SLOT + tag + '.db') : null
}

/** The move itself is the durable record of the restore in progress. New
 * credentials commit it by changing the sign-in salt. On interruption the
 * previous salt still names exactly the files that need to go back. */
function beginRestoreMove(dbPath: string): string | null {
  if (databaseFileSize(dbPath) === undefined && !COMPANIONS.some(s => databaseFileSize(dbPath + s) !== undefined)) return null
  const previous = previousSlotFile(dbPath)
  if (!previous) return moveAsideExistingDatabase(dbPath, PREVIOUS_SLOT + 'unknown-')
  if (databaseFileSize(previous) !== undefined) {
    // A second explicit restore may be the only way past a damaged original.
    // Keep that original under its slot name. If we stop again before publishing
    // the new sign-in, neither tentative replacement can pass for the original.
    return moveAsideExistingDatabase(dbPath, PREVIOUS_SLOT + 'retry-')
  }
  // A stop while reversing a move can leave only companions at the old
  // destination. Keep those bytes, and never mix them into another file.
  moveAsideExistingDatabase(previous, PREVIOUS_SLOT + 'retry-')
  moveDatabaseFiles(dbPath, previous)
  return previous
}

function legacyRestoreNames(dir: string): string[] {
  return readdirSync(dir).filter(f => f.startsWith(MOVED_FOR_RESTORE) && !f.startsWith(PREVIOUS_SLOT) && f.endsWith('.db'))
    .sort((a, b) => b.slice(0, -3).localeCompare(a.slice(0, -3), 'en', { numeric: true }))
}

/** A stop during the copy can leave no live file at all. Opening that path
 * normally would create an empty database and hide the interrupted restore. */
export function recoverMissingDatabase(hexKey: string): boolean {
  const dbPath = resolveDatabasePath()
  // During re-encryption only the live file can decide between key slots.
  if (hasPendingKeySwitch()) return false
  const previous = previousSlotFile(dbPath)
  if (previous && databaseFileSize(previous) !== undefined) {
    // The incoming backup can use the very same key as the previous data.
    // Resolve this before opening it or running migrations.
    requireStandaloneDatabase(dbPath)
    if (!putBackMovedFile(dbPath, previous, hexKey)) throw new Error('The previous database could not be opened after an interrupted restore.')
    return true
  }
  if (databaseFileSize(dbPath)) return false
  // A kill between moving the main file and its WAL leaves an ambiguous
  // pair. Never discard the log or silently open an older checkpoint.
  requireStandaloneDatabase(dbPath)
  if (!legacyRestoreNames(dirname(dbPath)).length) return false
  if (!putBackDatabaseARestoreMovedAside(hexKey)) throw new Error('The previous database could not be opened after an interrupted restore.')
  return true
}

/**
 * The password was right but the data didn't open: if a restore was cut short
 * after putting the backup in place and before writing its sign-in, the
 * database it moved aside opens with this key. Put that back (the backup's
 * file is kept beside it, moved aside) so the sign-in opens the data it
 * belongs to, as if the restore hadn't started. Returns whether it did.
 */
export function putBackDatabaseARestoreMovedAside(hexKey: string): boolean {
  const dbPath = resolveDatabasePath()
  if (!databaseFileSize(dbPath)) requireStandaloneDatabase(dbPath)
  if (hasPendingKeySwitch()) return false
  const dir = dirname(dbPath)
  // Older releases had only a timestamp. Don't keep searching further back
  // if the most recent candidate cannot be opened with this key.
  const name = legacyRestoreNames(dir)[0]
  return name ? putBackMovedFile(dbPath, join(dir, name), hexKey) : false
}

function putBackMovedFile(dbPath: string, moved: string, hexKey: string): boolean {
  if (!databaseFileSize(moved)) return false
  for (const suffix of COMPANIONS) databaseFileSize(moved + suffix)
  // Even read-only inspection may create WAL files with the main file's
  // permissions. Don't create read-only journals that would block retry.
  accessSync(moved, constants.R_OK | constants.W_OK)
  try { readEncryptedDbInfo(moved, hexKey) } catch (err) {
    // A temporarily inaccessible copy might hold the most recent work.
    if (storageOpenFailure(err)) throw err
    return false
  }
  const aside = moveAsideExistingDatabase(dbPath)
  try {
    moveDatabaseFiles(moved, dbPath, true)
  } catch (err) {
    if (aside) moveDatabaseFiles(aside, dbPath, true)
    throw err
  }
  logger.warn('backup', `A restore was cut short before its sign-in was written; the data from before it is back in place${aside ? ` (the restored file is at ${aside})` : ''}`)
  return true
}

export const LOCKED_DURING_RESTORE = 'Pulse locked before the restore finished, so nothing was changed. Sign in and try the restore again.'
export const NEWER_BACKUP ='This backup was made by a newer version of Pulse. Update Pulse on this computer first, then restore it.'

interface StagedBackupRestore {
  tmpDir: string
  extractedPath: string
  dbKey: Buffer
  envelope: KeyEnvelope
  schemaVersion: number
  /** Opened with the recovery key, not the password */
  recoveryUsed: boolean
}

/**
 * Non-destructive validation and staging for restoring a .pulse-backup:
 * checks file path/size/newPassword, unwraps `key-envelope.json` with `secret`,
 * extracts the DB to `tmpDir`, verifies SHA-256, checks `readEncryptedDbInfo`,
 * and checks `schemaVersion <= latestSchemaVersion()`.
 */
async function stageBackupForNewInstall(opts: {
  backupPath: string
  secret: string
  newPassword: string
  hint: string
}): Promise<StagedBackupRestore> {
  const { backupPath, secret, newPassword } = opts
  if (!isPulseBackupPath(backupPath)) throw new Error('Choose a .pulse-backup file')
  if (!existsSync(backupPath)) throw new Error('Backup file not found')
  if (statSync(backupPath).size > maxBackupBytes()) throw new Error(tooBigToRestore())
  const pwCheck = checkNewPassword(newPassword ?? '')
  if (!pwCheck.ok) throw new Error(pwCheck.message ?? 'Choose a stronger password')
  const problem = checkPasswordHint(newPassword, opts.hint) ?? checkPasswordHint(secret, opts.hint)
  if (problem) throw new Error(problem)

  const dataDir = getPortableDataDir()
  ensurePrivateDir(dataDir)
  const tmpDir = join(dataDir, `restore-tmp-${Date.now()}-${randomUUID()}`)
  mkdirSync(tmpDir, { recursive: true, mode: 0o700 })

  let zip: OpenZipResult | null = null
  let dbKey: Buffer | null = null
  try {
    zip = await openZip(backupPath)
    const totalUncompressed = zip.entries.reduce((sum, e) => sum + e.uncompressedSize, 0)
    if (totalUncompressed > maxBackupBytes()) throw new Error(tooBigToRestore())

    const dbEntry = zip.entries.find(e => isSafeDbEntryName(e.entryName))
    if (!dbEntry) throw new Error('This file doesn\'t contain a Pulse database')
    if (!zip.entries.some(e => e.entryName === KEY_ENVELOPE_ENTRY)) {
      throw new Error('This backup was made by an older version of Pulse and can only be restored on the computer that created it.')
    }
    let envelope: unknown
    try { envelope = JSON.parse((await zip.readEntry(KEY_ENVELOPE_ENTRY)).toString('utf8')) } catch { envelope = null }
    if (isNewerKeyEnvelope(envelope)) throw new Error(NEWER_BACKUP)
    if (!isValidKeyEnvelope(envelope)) throw new Error('The backup\'s key information is damaged')

    let recoveryUsed = false
    dbKey = await unwrapKeyEnvelope(envelope, secret, (slot) => { recoveryUsed = slot === 'recovery' })

    const extractedPath = join(tmpDir, dbEntry.entryName)
    assertPathWithin(extractedPath, tmpDir)
    await zip.extractEntry(dbEntry.entryName, extractedPath)

    if (zip.entries.some(e => e.entryName === 'backup-meta.json')) {
      try {
        const meta = JSON.parse((await zip.readEntry('backup-meta.json')).toString('utf8')) as { dbSha256?: string }
        if (meta.dbSha256 && (await streamHash(extractedPath)) !== meta.dbSha256) {
          throw new Error('Database file hash mismatch — backup may be corrupted')
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes('hash mismatch')) throw err
        logger.warn('backup', 'Could not read backup-meta.json — skipping hash check', err)
      }
    }

    // Prove the key opens this exact database before touching anything on disk
    const info = readEncryptedDbInfo(extractedPath, dbKey.toString('hex'))
    // Before anything is moved or the password changes: this Pulse can't open a newer one's data
    if (info.schemaVersion > latestSchemaVersion()) throw new Error(NEWER_BACKUP)

    return { tmpDir, extractedPath, dbKey, envelope, schemaVersion: info.schemaVersion, recoveryUsed }
  } catch (err) {
    if (dbKey) dbKey.fill(0)
    try { rmSync(tmpDir, { recursive: true, force: true }) } catch (cleanupErr) { logNonFatal('backup', 'cleanup restore temp dir', cleanupErr) }
    throw err
  } finally {
    zip?.close()
  }
}

async function commitStagedBackup(staged: StagedBackupRestore, opts: {
  newPassword: string
  hint: string
  /** The safety copy of the data being replaced: the moved-aside original is removed only while this file is on disk */
  dropOrphanIfSaved?: string
  /** Runs just before the new sign-in is written; throwing puts the previous database back */
  beforeCommit?: () => void
}): Promise<string | null> {
  const dbPath = resolveDatabasePath()
  // Keep the previous database at its normal path during password preparation.
  // From publication to the credential write there must be no await, even if
  // the backup uses the same database key as the workspace it will replace.
  const swap: { orphaned: string | null; installed: boolean } = { orphaned: null, installed: false }
  const install = (): void => {
    opts.beforeCommit?.()
    swap.orphaned = beginRestoreMove(dbPath)
    if (swap.orphaned) logger.warn('backup', `Existing database moved aside before restore: ${swap.orphaned}`)
    atomicCopyFileSync(staged.extractedPath, dbPath)
    swap.installed = true
    if (process.platform !== 'win32') {
      try { chmodSync(dbPath, 0o600) } catch (err) { logNonFatal('backup', 'chmod restored DB', err) }
    }
  }
  try {
    await adoptRestoredDbKey(staged.dbKey, staged.envelope, opts.newPassword, opts.hint, dbPath, { beforeCommit: install, recoveryUsed: staged.recoveryUsed })
  } catch (err) {
    const { orphaned, installed } = swap
    // Put the database that was there back, so a failed restore changes nothing on disk
    if (orphaned) {
      try {
        if (installed) unlinkSync(dbPath)
        moveDatabaseFiles(orphaned, dbPath, true)
      } catch (rollbackErr) { logger.error('backup', `Could not put the previous database back; it is at ${orphaned}`, rollbackErr) }
    } else if (installed) {
      // First install: don't leave a working database without its sign-in.
      try { unlinkSync(dbPath) } catch (cleanupErr) { logNonFatal('backup', 'remove incomplete restore', cleanupErr) }
    }
    throw err
  }
  const { orphaned } = swap
  if (!orphaned) return null
  // Check, then delete: the original goes only while its safety copy is still there
  if (opts.dropOrphanIfSaved && savedCopyExists(opts.dropOrphanIfSaved)) {
    try {
      removeStaleCompanions(orphaned)
      unlinkSync(orphaned)
      return null
    } catch (err) { logNonFatal('backup', 'remove orphaned database after pre-restore safety backup', err) }
  } else if (opts.dropOrphanIfSaved) logger.warn('backup', 'The safety copy is missing, so the previous database is kept')
  // The restore is finished: kept under the usual name, so it's never taken for one a cut-short restore left
  try { return moveAsideExistingDatabase(orphaned) ?? orphaned } catch (err) {
    logNonFatal('backup', 'rename the previous database after a restore', err)
    return orphaned
  }
}

function savedCopyExists(path: string): boolean {
  try { return statSync(path).size > 0 } catch { return false }
}

/**
 * Restore a .pulse-backup on a computer that has no usable Pulse credentials
 * (fresh install, or the data folder was copied from another machine).
 * The backup's key envelope is unlocked with the old password or recovery key,
 * the database is verified, installed, and re-protected with `newPassword`.
 */
export async function restoreBackupOnNewInstall(opts: {
  backupPath: string
  secret: string
  newPassword: string
  hint: string
}): Promise<{ schemaVersion: number }> {
  const signIn = signInGuard()
  const check = (): void => {
    signIn()
    stopIfLockWentAhead()
  }
  const staged = await stageBackupForNewInstall(opts)
  try {
    check()
    await commitStagedBackup(staged, { newPassword: opts.newPassword, hint: opts.hint, beforeCommit: check })
    logger.info('backup', 'Backup restored on new install', { schemaVersion: staged.schemaVersion })
    return { schemaVersion: staged.schemaVersion }
  } finally {
    staged.dbKey.fill(0)
    // Extracted DB is encrypted, but don't leave copies lying around
    try { rmSync(staged.tmpDir, { recursive: true, force: true }) } catch (err) { logNonFatal('backup', 'cleanup restore temp dir', err) }
  }
}

/**
 * Settings → Backup → Restore, for a backup made by another Pulse (another
 * computer, or this one before a reinstall). This install's key can't open it,
 * so it is unlocked with the password or recovery key it was made with, and
 * protected with `newPassword` from now on.
 *
 * The current data is first saved as a .pulse-backup carrying the current key
 * envelope, so it can be brought back the same way with the current password.
 * The caller must reopen the database afterwards, whether this succeeds or not.
 */
export async function restoreOtherPulseBackup(opts: {
  backupPath: string
  secret: string
  newPassword: string
  hint: string
}): Promise<{ safetyPath: string; schemaVersion: number }> {
  const dbPath = getStoredDbPath()
  if (!dbPath || !existsSync(dbPath)) throw new Error('No active database path found')
  // Validate and stage before creating pre-restore safety backup, pruning, or closing DB
  const staged = await stageBackupForNewInstall(opts)
  try {
    stopIfLockWentAhead()
    const safetyDir = getBackupDir()
    mkdirSync(safetyDir, { recursive: true, mode: 0o700 })
    const safetyPath = unusedCopyPath(safetyDir, 'pulse-pre-restore-', '.pulse-backup')
    // The snapshot is synchronous, but compressing and saving it may take
    // seconds. Don't replace a workspace that received edits in that gap.
    const changes = _getDb?.().prepare('SELECT total_changes() AS n')
    const readChanges = (): number | undefined => (changes?.get() as { n: number } | undefined)?.n
    const before = readChanges()
    await createPulseBackup(dbPath, safetyPath, 'pre-restore')
    // Locked while the backup was read or the safety copy written (a lock that didn't
    // wait, or one that stopped waiting): replacing the data now would set a key again
    // behind the lock screen, so nothing is changed
    const stillUnlocked = (): void => {
      stopIfLockWentAhead()
      try { getDbKey() } catch { throw new Error(LOCKED_DURING_RESTORE) }
    }
    stillUnlocked()
    if (before !== readChanges()) {
      throw new Error('Your data changed while Pulse was saving a copy. Nothing was replaced. Please try the restore again.')
    }
    closeDatabaseIfOpen()
    const keptOriginal = await commitStagedBackup(staged, {
      newPassword: opts.newPassword, hint: opts.hint, dropOrphanIfSaved: safetyPath,
      // The new sign-in takes about a second to prepare: check again just before it is written
      beforeCommit: stillUnlocked,
    })
    prunePreRestoreCopies(safetyDir, safetyPath, opts.backupPath)
    logger.info('backup', 'Backup from another Pulse restored', { schemaVersion: staged.schemaVersion })
    // Name a file that is there: the safety copy, or the original when that copy went missing
    return { safetyPath: keptOriginal ?? safetyPath, schemaVersion: staged.schemaVersion }
  } finally {
    staged.dbKey.fill(0)
    try { rmSync(staged.tmpDir, { recursive: true, force: true }) } catch (err) { logNonFatal('backup', 'cleanup restore temp dir', err) }
  }
}
