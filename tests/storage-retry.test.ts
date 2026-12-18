/** Unlock through the real IPC, key slots, file moves and encrypted databases. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, copyFileSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import BetterSqlite3, { type Database } from 'better-sqlite3-multiple-ciphers'
import { IPC } from '../src/shared/ipc-channels'
import { applyCipherSettings } from '../src/main/cipher-settings'

const h = vi.hoisted(() => ({
  dir: '',
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  start: vi.fn(),
}))
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => h.dir, getVersion: () => '0.0.0' },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => h.handlers.set(channel, handler) },
  clipboard: { clear: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false },
  dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) },
}))
vi.mock('../src/main/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('../src/main/index', () => ({ startScheduledBackup: h.start, stopScheduledBackup: vi.fn() }))

const password = 'Practice-Password-1234'
const event = { senderFrame: { parent: null, url: 'app://bundle/index.html' } }
const invoke = (channel: string, ...args: unknown[]) => h.handlers.get(channel)!(event, ...args)
const unlock = () => invoke(IPC.AUTH_VERIFY_PASSWORD, password)
const file = (name: string) => join(h.dir, name)
const live = 'pulse.db'
const older = 'pulse-moved-for-restore-20261217-101500.db'
const newest = 'pulse-moved-for-restore-20261218-101500.db'
const snapshot = (...names: string[]) => [...names, 'pulse-secure.json', 'pulse-secure.backup.json'].map(name => readFileSync(file(name)))
let auth: typeof import('../src/main/auth')
let db: typeof import('../src/main/database')

beforeEach(async () => {
  vi.resetModules()
  h.start.mockClear()
  h.dir = mkdtempSync(join(tmpdir(), 'pulse-storage-'))
  vi.stubEnv('PULSE_DATA_DIR', h.dir)
  auth = await import('../src/main/auth')
  db = await import('../src/main/database')
  const { registerAuthHandlers } = await import('../src/main/ipc/ipc-auth')
  registerAuthHandlers()
  await auth.setupPassword(password, '', file(live))
  db.openDatabase({ allowCreate: true })
  auth.settleUnlockedKey()
  db.getDb().prepare("INSERT INTO grids (name) VALUES ('Older list')").run()
  db.closeDatabase()
  copyFileSync(file(live), file(older))
  db.openDatabase()
  db.getDb().prepare("UPDATE grids SET name = 'Latest work'").run()
})

afterEach(() => {
  vi.restoreAllMocks()
  db.closeDatabase()
  auth.lockApp()
  vi.unstubAllEnvs()
  rmSync(h.dir, { recursive: true, force: true })
})

function lock() {
  db.closeDatabase()
  auth.lockApp()
}

/** Fail just one read. A mistaken fallback would be able to read the older file. */
function failRead(path: string, code: string, read = 1) {
  const pragma = BetterSqlite3.prototype.pragma
  vi.spyOn(BetterSqlite3.prototype, 'pragma').mockImplementation(function (this: Database, sql, options) {
    if (this.name === path && (sql === 'schema_version' || sql === 'quick_check') && --read === 0) {
      throw Object.assign(new Error('injected read failure'), { code })
    }
    return pragma.call(this, sql, options)
  })
}

async function expectRetry(kind: string) {
  expect(await unlock()).toEqual({ ok: false, error: 'DB_OPEN_FAILED:' + kind })
  expect(auth.isUnlocked()).toBe(false)
  expect(() => db.getDb()).toThrow()
  expect(h.start).not.toHaveBeenCalled()
  const restore = await invoke(IPC.AUTH_RESTORE_FROM_BACKUP, file('unused.pulse-backup'), password, 'Another-Password-123', '')
  expect(restore).toMatchObject({ ok: false, error: expect.stringMatching(/already set up/) })
  expect(readdirSync(h.dir).some(name => name.startsWith('pulse-orphaned-'))).toBe(false)
}

async function expectCurrentWork() {
  const result = await unlock()
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true })
  expect(db.getDb().prepare('SELECT name FROM grids').all()).toEqual([{ name: 'Latest work' }])
}

describe('interrupted restore and temporary storage failures', () => {
  it('restores the original before opening a same-key backup if credential publication was interrupted', async () => {
    // The incoming backup can be read by today's key. Its database must not
    // be mistaken for the original just because the schema probe succeeds.
    const previous = 'pulse-moved-for-restore-slot-' + auth.restoreSlotTag() + '.db'
    lock()
    renameSync(file(live), file(previous))
    copyFileSync(file(older), file(live))
    await expectCurrentWork()
    expect(readdirSync(h.dir)).not.toContain(previous)
    const orphan = readdirSync(h.dir).find(name => /^pulse-orphaned-.*\.db$/.test(name))
    expect(readFileSync(file(orphan!))).toEqual(readFileSync(file(older)))
    expect(readdirSync(h.dir)).toContain(older)
  })

  it('allows a fresh restore after an interrupted attempt moved damaged data aside', async () => {
    const { writePulseBackup } = await import('../src/main/backup')
    const { rememberUserChosenPaths } = await import('../src/main/ipc/ipc-utils')
    const archive = file('practice.pulse-backup')
    await writePulseBackup(archive, 'manual')
    lock()

    // The replacement reached pulse.db, but the original was already
    // damaged and the sign-in still identifies the interrupted attempt.
    const previous = file('pulse-moved-for-restore-slot-' + auth.restoreSlotTag() + '.db')
    const damaged = readFileSync(file(older)).subarray(0, 51)
    writeFileSync(previous, damaged)
    expect(await unlock()).toEqual({ ok: false, error: 'DB_OPEN_FAILED:unreadable' })
    expect(auth.isUnlocked()).toBe(false)

    rememberUserChosenPaths([archive])
    const next = 'New-Practice-Password-678'
    expect(await invoke(IPC.AUTH_RESTORE_FROM_BACKUP, archive, password, next, '')).toMatchObject({ ok: true })
    lock()
    expect(await invoke(IPC.AUTH_VERIFY_PASSWORD, next)).toMatchObject({ ok: true })
    expect(db.getDb().prepare('SELECT name FROM grids').all()).toEqual([{ name: 'Latest work' }])
    expect(readFileSync(previous)).toEqual(damaged)
  }, 30_000)

  it('keeps a detached log separate when a retry needs its old slot filename', async () => {
    const { writePulseBackup } = await import('../src/main/backup')
    const { rememberUserChosenPaths } = await import('../src/main/ipc/ipc-utils')
    const archive = file('practice.pulse-backup')
    const log = readFileSync(file(live + '-wal'))
    expect(log.length).toBeGreaterThan(0)
    await writePulseBackup(archive, 'manual')
    lock()

    // No legacy copy is eligible. Only the log remains under the slot
    // filename, and the current main file can't be opened.
    const previous = 'pulse-moved-for-restore-slot-' + auth.restoreSlotTag() + '.db'
    const damaged = readFileSync(file(older)).subarray(0, 51)
    renameSync(file(older), file('practice-copy.db'))
    writeFileSync(file(previous + '-wal'), log)
    writeFileSync(file(live), damaged)
    expect(await unlock()).toEqual({ ok: false, error: 'DB_OPEN_FAILED:unreadable' })
    rememberUserChosenPaths([archive])
    expect(await invoke(IPC.AUTH_RESTORE_FROM_BACKUP, archive, password, 'New-Practice-Password-678', '')).toMatchObject({ ok: true })
    expect(db.getDb().prepare('SELECT name FROM grids').all()).toEqual([{ name: 'Latest work' }])
    lock()
    const files = readdirSync(h.dir)
    const detached = files.find(name => name.startsWith('pulse-moved-for-restore-slot-retry-') && name.endsWith('.db-wal'))
    expect(detached).toBeDefined()
    expect(readFileSync(file(detached!))).toEqual(log)
    expect(files).not.toContain(detached!.slice(0, -4))
    expect(files).not.toContain(previous + '-wal')
    const orphan = files.find(name => /^pulse-orphaned-.*\.db$/.test(name))
    expect(readFileSync(file(orphan!))).toEqual(damaged)
  }, 30_000)

  it('cannot roll back a completed restore from an old slot after the new sign-in is published', async () => {
    const previous = 'pulse-moved-for-restore-slot-' + auth.restoreSlotTag() + '.db'
    copyFileSync(file(older), file(previous))
    const next = 'Another-good-password-987'
    await auth.changePassword(password, next, '')
    lock()
    expect(await invoke(IPC.AUTH_VERIFY_PASSWORD, next)).toMatchObject({ ok: true })
    expect(db.getDb().prepare('SELECT name FROM grids').all()).toEqual([{ name: 'Latest work' }])
    expect(readdirSync(h.dir)).toContain(previous)
  })

  it('keeps both slots and the latest file when an old password fits only a stale moved copy', async () => {
    const key = Buffer.alloc(32, 27)
    const next = 'Changed-Practice-Password-987'
    await auth.beginKeySwitch(key, next, '')
    db.rekeyDatabase(key.toString('hex'))
    lock()
    const original = snapshot(live, older)
    await expectRetry('key-switch')
    expect(snapshot(live, older)).toEqual(original)
    expect(auth.hasPendingKeySwitch()).toBe(true)
    expect(await invoke(IPC.AUTH_VERIFY_PASSWORD, next)).toMatchObject({ ok: true })
    expect(db.getDb().prepare('SELECT name FROM grids').all()).toEqual([{ name: 'Latest work' }])
    expect(auth.hasPendingKeySwitch()).toBe(false)
  })

  it('refuses to replace current work with a readable same-key copy after one busy read', async () => {
    lock()
    const original = snapshot(live, older)
    failRead(file(live), 'SQLITE_BUSY')
    await expectRetry('busy')
    expect(snapshot(live, older)).toEqual(original)
    await expectCurrentWork()
  })

  it('waits for a real writer even when the schema can still be read', async () => {
    const hex = auth.getDbKey().toString('hex')
    lock()
    const original = snapshot(live, older)
    const writer = new BetterSqlite3(file(live))
    try {
      applyCipherSettings(writer)
      db.setEncryptionKey(writer, hex)
      writer.exec('BEGIN IMMEDIATE')
      await expectRetry('busy')
      expect(snapshot(live, older)).toEqual(original)
    } finally { writer.close() }
    await expectCurrentWork()
  }, 30_000)

  it('preserves both credential slots when probing the pending key fails', async () => {
    const next = Buffer.alloc(32, 27)
    await auth.beginKeySwitch(next, password, '')
    db.rekeyDatabase(next.toString('hex'))
    lock()
    const original = snapshot(live, older)
    // The first key fits only the older copy. The second key fits today's data.
    failRead(file(live), 'SQLITE_IOERR_READ', 2)
    await expectRetry('storage')
    expect(snapshot(live, older)).toEqual(original)
    expect(auth.hasPendingKeySwitch()).toBe(true)
    await expectCurrentWork()
    expect(auth.hasPendingKeySwitch()).toBe(false)
  })

  it('waits for the newest moved copy when the live file is absent', async () => {
    lock()
    renameSync(file(live), file(newest))
    const original = snapshot(newest, older)
    failRead(file(newest), 'SQLITE_LOCKED')
    await expectRetry('busy')
    expect(snapshot(newest, older)).toEqual(original)
    expect(readdirSync(h.dir)).not.toContain(live)
    await expectCurrentWork()
  })

  it('keeps both slots if the probe after a failed re-encryption hits a storage fault', async () => {
    const { changePasswordAndReencrypt } = await import('../src/main/key-switch')
    failRead(file(live), 'SQLITE_IOERR')
    const result = await changePasswordAndReencrypt(password, 'A-new-password-99', '', {
      rekey: () => { throw new Error('failed to re-encrypt') },
    })
    expect(result).toBe('locked')
    expect(auth.isUnlocked()).toBe(false)
    expect(auth.hasPendingKeySwitch()).toBe(true)
    await expectCurrentWork()
    expect(auth.hasPendingKeySwitch()).toBe(false)
  })

  it('requires a writable workspace even when SQLite can fall back to reading the file', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    lock()
    const original = snapshot(live, older)
    chmodSync(file(live), 0o400)
    try {
      await expectRetry('read-only')
      expect(snapshot(live, older)).toEqual(original)
    } finally { chmodSync(file(live), 0o600) }
    await expectCurrentWork()
  })

  it('leaves a read-only moved file in place until it can be opened for work', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    lock()
    renameSync(file(live), file(newest))
    const original = snapshot(newest, older)
    chmodSync(file(newest), 0o400)
    try {
      await expectRetry('read-only')
      expect(snapshot(newest, older)).toEqual(original)
      expect(readdirSync(h.dir)).not.toContain(live)
    } finally { chmodSync(file(newest), 0o600) }
    await expectCurrentWork()
  })
})
