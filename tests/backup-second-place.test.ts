/**
 * A second place for backups (6d), driven through the real backup code
 * against a real production-format encrypted database: choosing the folder
 * makes a first copy that opens; every "Back up now…" is copied there too;
 * only Pulse's own copies are pruned; "Test my backup" counts what's inside
 * without changing anything; the dashboard reminders and snooze; a folder
 * that's gone, read-only or full; a FAT/exFAT stick or synced folder that
 * refuses file modes; accents and apostrophes in the path; and no network.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync, mkdtempSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { createRequire } from 'module'
import type { Database } from 'better-sqlite3-multiple-ciphers'
import { PROD_TEST_KEY_HEX, TEST_KEY_ENVELOPE, createProdFormatDb, readZip, writeZip } from './backupTestUtils'
import { seedGrid } from './helpers'

const state = vi.hoisted(() => ({
  stores: new Map<string, Record<string, unknown>>(),
  home: '',
  dbPath: '',
  dataDir: '',
  /** Make an fs call fail for paths containing this text */
  failCopy: null as null | { code: string; when: string },
  failChmod: null as null | { code: string; when: string },
  /** A copy that takes this long (ms) to write: a slow USB drive or network folder */
  slowCopyMs: 0,
  /** Backups made without the key envelope (an install whose credentials can't be read) */
  noEnvelope: false,
}))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => state.home, getVersion: () => '0.0.0-test', commandLine: { appendSwitch: () => {} } },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
  dialog: { showMessageBoxSync: () => 0 },
}))
vi.mock('electron-store', () => {
  class MockStore {
    _data: Record<string, unknown>
    path = undefined
    constructor(opts?: { name?: string }) {
      const key = opts?.name ?? 'default'
      let data = state.stores.get(key)
      if (!data) { data = {}; state.stores.set(key, data) }
      this._data = data
    }
    get(k: string, def?: unknown): unknown { return this._data[k] ?? def }
    set(k: string, v: unknown): void { this._data[k] = v }
  }
  return { default: MockStore }
})
vi.mock('../src/main/auth', () => ({
  getStoredDbPath: () => state.dbPath,
  getDbKey: () => Buffer.from(PROD_TEST_KEY_HEX, 'hex'),
  // A backup carries the key envelope a new computer needs
  getKeyEnvelope: () => (state.noEnvelope ? null : TEST_KEY_ENVELOPE),
  isValidKeyEnvelope: () => true,
  // The real unwrapping is covered by backup-second-place-new-install.test.ts; here one secret works
  unwrapKeyEnvelope: async (_env: unknown, secret: string) => {
    if (secret !== 'the right password') throw new Error('Incorrect password or recovery key')
    return Buffer.from(PROD_TEST_KEY_HEX, 'hex')
  },
  adoptRestoredDbKey: async () => {},
  hasRecoveryKey: () => true,
}))
vi.mock('../src/main/database', () => ({
  getPortableDataDir: () => state.dataDir,
  setEncryptionKey: (db: { pragma: (s: string) => unknown }, hexKey: string) => { db.pragma(`key='${hexKey}'`) },
  resolveDatabasePath: () => state.dbPath,
  latestSchemaVersion: () => 999,
  getDb: () => { throw new Error('not used') },
  registerCloseHook: () => {},
}))
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
vi.mock('../src/main/vocab', () => ({
  word: (key: string, opts?: { many?: boolean }) => ({ record: opts?.many ? 'records' : 'record', activity: opts?.many ? 'notes' : 'note', list: opts?.many ? 'lists' : 'list' } as Record<string, string>)[key] ?? key,
}))
vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('fs')>('fs')
  const fail = (rule: { code: string; when: string } | null, p: unknown) => {
    if (rule && String(p).includes(rule.when)) throw Object.assign(new Error(`${rule.code}: simulated`), { code: rule.code })
  }
  const copyFileSync = (src: import('fs').PathLike, dest: import('fs').PathLike, mode?: number) => { fail(state.failCopy, dest); return actual.copyFileSync(src, dest, mode) }
  const chmod = (p: import('fs').PathLike, mode: import('fs').Mode) => { fail(state.failChmod, p); return actual.chmodSync(p, mode) }
  const mocked = { ...actual, copyFileSync, chmodSync: chmod }
  return { ...mocked, default: mocked }
})
vi.mock('fs/promises', async () => {
  const actual = await vi.importActual<typeof import('fs/promises')>('fs/promises')
  const copyFile = async (src: import('fs').PathLike, dest: import('fs').PathLike, mode?: number) => {
    if (state.failCopy && String(dest).includes(state.failCopy.when)) throw Object.assign(new Error(`${state.failCopy.code}: simulated`), { code: state.failCopy.code })
    if (state.slowCopyMs) await new Promise(r => setTimeout(r, state.slowCopyMs))
    return actual.copyFile(src, dest, mode)
  }
  const mocked = { ...actual, copyFile }
  return { ...mocked, default: mocked }
})

import { setDatabaseBridge, runManualBackup, runAutoBackup, getSecondPlaceConfig, setSecondPlaceConfig } from '../src/main/backup'
import {
  chooseSecondPlace, copyToSecondPlace, checkSecondPlace, testSecondPlace, secondPlaceReminder, secondPlaceStatus,
  snoozeSecondPlace, forgetSecondPlace, startSecondPlaceCopies, copiesIn, COPY_NAME, copyBeforeClosing, changedSinceLastCopy, noteDatabaseClosed,
} from '../src/main/backup-second-place'
import { clearUserChosenPaths } from '../src/main/ipc/ipc-utils'
import { backupPlanSections } from '../src/main/export-backup-plan'

let db: Database
let place: string
const RIGHT = 'the right password'

beforeEach(() => {
  for (const d of state.stores.values()) for (const k of Object.keys(d)) delete d[k]
  state.home = mkdtempSync(join(tmpdir(), 'pulse-second-place-'))
  state.dataDir = join(state.home, 'data')
  mkdirSync(state.dataDir, { recursive: true })
  state.dbPath = join(state.dataDir, 'pulse.db')
  state.failCopy = null
  state.failChmod = null
  state.slowCopyMs = 0
  state.noEnvelope = false
  db = createProdFormatDb(state.dbPath)
  setDatabaseBridge({ closeDatabase: () => { try { db.close() } catch { /* closed */ } }, getDb: () => db })
  place = join(state.home, 'USB stick', 'Backups')
  mkdirSync(place, { recursive: true })
  clearUserChosenPaths()
  startSecondPlaceCopies()
})
afterEach(() => {
  vi.useRealTimers()
  try { db.close() } catch { /* closed */ }
  try { chmodSync(place, 0o700) } catch { /* gone */ }
  rmSync(state.home, { recursive: true, force: true })
})

const copies = (dir = place) => readdirSync(dir).filter(n => COPY_NAME.test(n))
const status = (o: Partial<{ remindAfterDays: number; remindersOn: boolean; now: number }> = {}) => secondPlaceStatus({ remindAfterDays: 7, remindersOn: true, ...o })

describe('choosing a second place', () => {
  it('makes a first copy there straight away, checks it opens, and says when and where', async () => {
    seedGrid(db, { rowCount: 3, columnCount: 2 })
    const { error, config } = await chooseSecondPlace(place)
    expect(error).toBeNull()
    expect(copies()).toHaveLength(1)
    expect(config.lastCopyPath).toBe(join(place, copies()[0]!))
    const s = status()
    expect(s.dir).toBe(place)
    expect(s.reachable).toBe(true)
    expect(s.lastOffsitePath).toBe(config.lastCopyPath)
    expect(s.reminder).toBeNull()
    // Owner-only where the file system has modes
    if (process.platform !== 'win32') expect(statSync(config.lastCopyPath!).mode & 0o777).toBe(0o600)
    // Encrypted: nothing readable inside
    const raw = readFileSync(config.lastCopyPath!)
    expect(raw.includes(Buffer.from('SQLite format 3'))).toBe(false)
  })

  it('refuses a folder that is not there, and keeps the old choice', async () => {
    await chooseSecondPlace(place)
    const { error } = await chooseSecondPlace(join(state.home, 'nowhere'))
    expect(error).toMatch(/can't find that folder/)
    expect(getSecondPlaceConfig().dir).toBe(place)
  })

  it('works in a folder with accents and an apostrophe', async () => {
    const odd = join(state.home, "Sauvegardes d'Élodie", 'Pulse – copies')
    mkdirSync(odd, { recursive: true })
    expect((await chooseSecondPlace(odd)).error).toBeNull()
    expect(copies(odd)).toHaveLength(1)
    expect((await testSecondPlace(RIGHT)).ok).toBe(true)
  })
})

describe('copies', () => {
  it('preserves someone else’s unfinished file with the old temporary name', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 1, 9, 0, 0))
    const source = await runManualBackup(join(state.home, 'source'))
    const existing = join(place, 'pulse-copy-20261201-090000.pulse-backup.tmp')
    writeFileSync(existing, 'another copy')
    setSecondPlaceConfig({ dir: place })
    const copy = await copyToSecondPlace(source.destPath)
    expect(copy.lastError).toBeNull()
    expect(readFileSync(existing, 'utf8')).toBe('another copy')
    expect(readFileSync(copy.lastCopyPath!).equals(readFileSync(source.destPath))).toBe(true)
  })

  it('copies every "Back up now…" there too, and not twice when it was saved there', async () => {
    await chooseSecondPlace(place)
    const elsewhere = join(state.home, 'Documents')
    mkdirSync(elsewhere)
    await runManualBackup(join(elsewhere, 'my-backup'))
    expect(copies()).toHaveLength(2)
    await runManualBackup(join(place, 'saved-here'))
    expect(copies()).toHaveLength(2)
    expect(existsSync(join(place, 'saved-here.pulse-backup'))).toBe(true)
    expect(getSecondPlaceConfig().lastCopyPath).toBe(join(place, 'saved-here.pulse-backup'))
  })

  it('keeps the newest of its own copies and never touches anything else in the folder', async () => {
    writeFileSync(join(place, 'holiday photos.zip'), 'mine')
    writeFileSync(join(place, 'pulse-copy-by-hand.pulse-backup'), 'mine too')
    setSecondPlaceConfig({ dir: place, keep: 3 })
    const made: string[] = []
    for (let i = 0; i < 5; i++) made.push((await copyToSecondPlace()).lastCopyPath!)
    expect(copies().sort()).toEqual(made.slice(2).map(p => p.slice(place.length + 1)).sort())
    expect(existsSync(join(place, 'holiday photos.zip'))).toBe(true)
    expect(existsSync(join(place, 'pulse-copy-by-hand.pulse-backup'))).toBe(true)
    expect(status().lastPrune).toBeNull()
  })
})

describe('pruning trusts only what Pulse wrote (security sweep M1)', () => {
  it('files with future-dated copy names never push the real copies out, are never deleted, and are reported', async () => {
    setSecondPlaceConfig({ dir: place, keep: 3 })
    const first = (await copyToSecondPlace()).lastCopyPath!
    // Someone else's files, named as if they were Pulse's newest copies: junk, and a real copy under a future name
    for (let i = 0; i < 4; i++) writeFileSync(join(place, `pulse-copy-2099123${i}-235900.pulse-backup`), 'not a backup')
    copyFileSync(first, join(place, 'pulse-copy-20991231-235959.pulse-backup'))
    const made = [first]
    for (let i = 0; i < 4; i++) made.push((await copyToSecondPlace()).lastCopyPath!)
    // The newest three real copies stay, the copy just made among them
    for (const p of made.slice(2)) expect(existsSync(p)).toBe(true)
    for (const p of made.slice(0, 2)) expect(existsSync(p)).toBe(false)
    for (let i = 0; i < 4; i++) expect(existsSync(join(place, `pulse-copy-2099123${i}-235900.pulse-backup`))).toBe(true)
    expect(existsSync(join(place, 'pulse-copy-20991231-235959.pulse-backup'))).toBe(true)
    expect(status().lastPrune).toEqual({ leftAlone: 5, couldNotRemove: 0 })
    // "Test my backup" tests Pulse's newest copy, not the planted one
    const t = await testSecondPlace(RIGHT)
    expect(t.backupPath).toBe(made[made.length - 1])
  })

  it('never removes the copy just made, even with a keep of one', async () => {
    setSecondPlaceConfig({ dir: place, keep: 1 })
    await copyToSecondPlace()
    const last = (await copyToSecondPlace()).lastCopyPath!
    expect(copies()).toEqual([last.slice(place.length + 1)])
  })

  it('never reuses a filename just pruned when 5+ copies finish within the same wall-clock second', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 3, 18, 19, 30, 50))
    setSecondPlaceConfig({ dir: place, keep: 3 })
    const made: string[] = []
    for (let i = 0; i < 5; i++) made.push((await copyToSecondPlace()).lastCopyPath!)
    expect(new Set(made).size).toBe(5)
    for (const p of made.slice(2)) expect(existsSync(p)).toBe(true)
    for (const p of made.slice(0, 2)) expect(existsSync(p)).toBe(false)
  })

  it('leaves an old copy that changed after Pulse wrote it', async () => {
    setSecondPlaceConfig({ dir: place, keep: 2 })
    const first = (await copyToSecondPlace()).lastCopyPath!
    writeFileSync(first, 'replaced by someone')
    await copyToSecondPlace()
    await copyToSecondPlace()
    expect(readFileSync(first, 'utf8')).toBe('replaced by someone')
    expect(status().lastPrune?.leftAlone).toBe(1)
  })

  it('adopts copies made before it kept a list only when they open with this install\'s key', async () => {
    setSecondPlaceConfig({ dir: place, keep: 2 })
    const a = (await copyToSecondPlace()).lastCopyPath!
    const b = (await copyToSecondPlace()).lastCopyPath!
    writeFileSync(join(place, 'pulse-copy-20260101-090000.pulse-backup'), 'junk with an old name')
    // As an install from before the list: nothing recorded
    setSecondPlaceConfig({ ownCopies: null, lastPrune: null })
    const c = (await copyToSecondPlace()).lastCopyPath!
    expect(existsSync(a)).toBe(false)
    expect(existsSync(b)).toBe(true)
    expect(existsSync(c)).toBe(true)
    expect(existsSync(join(place, 'pulse-copy-20260101-090000.pulse-backup'))).toBe(true)
    expect(status().lastPrune?.leftAlone).toBe(1)
  })
})

describe('copies, continued', () => {
  it('makes the daily copy once a day, and waits after a failure', async () => {
    setSecondPlaceConfig({ dir: place })
    const now = Date.now()
    expect(await checkSecondPlace(now)).toBe(true)
    expect(copies()).toHaveLength(1)
    expect(await checkSecondPlace(now + 60_000)).toBe(false)
    expect(copies()).toHaveLength(1)
    setSecondPlaceConfig({ lastCopyISO: new Date(now - 25 * 3600_000).toISOString(), lastError: 'The backup drive is full.', lastAttemptISO: new Date(now - 30 * 60_000).toISOString() })
    expect(await checkSecondPlace(now)).toBe(false)
    setSecondPlaceConfig({ lastAttemptISO: new Date(now - 3 * 3600_000).toISOString() })
    expect(await checkSecondPlace(now)).toBe(true)
  })
})

describe('a clock that was ahead, then put right', () => {
  const YEAR = 365 * 86_400_000

  it('the daily copy and the lock copy still happen when the last copy is dated a year ahead', async () => {
    const now = Date.now()
    setSecondPlaceConfig({ dir: place, lastCopyISO: new Date(now + YEAR).toISOString() })
    expect(changedSinceLastCopy()).toBe(true)
    expect(await checkSecondPlace(now)).toBe(true)
    expect(copies()).toHaveLength(1)
  })

  it('a failed attempt dated ahead of now does not hold back the retry', async () => {
    const now = Date.now()
    setSecondPlaceConfig({ dir: place, lastCopyISO: null, lastError: 'The backup drive is full.', lastAttemptISO: new Date(now + YEAR).toISOString() })
    expect(await checkSecondPlace(now)).toBe(true)
  })

  it('copies dated ahead of now never push out the new ones, and are not taken for the newest', async () => {
    setSecondPlaceConfig({ dir: place, keep: 3 })
    // Copies Pulse made while the clock was a year ahead
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(Date.now() + YEAR))
    const ahead: string[] = []
    for (let i = 0; i < 3; i++) ahead.push((await copyToSecondPlace()).lastCopyPath!)
    vi.useRealTimers()
    const made: string[] = []
    for (let i = 0; i < 3; i++) made.push((await copyToSecondPlace()).lastCopyPath!)
    for (const p of made) expect(existsSync(p)).toBe(true)
    for (const p of ahead) expect(existsSync(p)).toBe(false)
    const listed = copiesIn(place)
    expect(listed[listed.length - 1]).toBe(made[made.length - 1])
  })

  it('the reminder says stale when the last copy outside this computer is dated ahead of now', () => {
    const now = Date.parse('2026-11-27T12:00:00Z')
    const cfg = { ...getSecondPlaceConfig(), dir: place }
    const o = { reachable: true, lastOffsiteISO: '2027-11-27T12:00:00Z', remindAfterDays: 7, remindersOn: true, now }
    expect(secondPlaceReminder(cfg, o)).toBe('stale')
    expect(secondPlaceReminder({ ...cfg, dir: null }, { ...o, cloudBackupOn: true })).toBe('stale')
    // A snooze set a year ahead no longer hides it
    expect(secondPlaceReminder({ ...cfg, snoozeUntilISO: '2027-11-27T12:00:00Z' }, o)).toBe('stale')
  })
})

describe('when the second place is a problem', () => {
  it('a folder that has gone (a USB drive unplugged) is recorded, shown, and not created', async () => {
    await chooseSecondPlace(place)
    rmSync(join(state.home, 'USB stick'), { recursive: true, force: true })
    const after = await copyToSecondPlace()
    expect(after.lastError).toMatch(/can't find that folder.*plugged in/)
    expect(existsSync(place)).toBe(false)
    const s = status()
    expect(s.reachable).toBe(false)
    expect(s.reminder).toBe('unreachable')
  })

  it('a read-only folder is refused in plain words', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    await chooseSecondPlace(place)
    chmodSync(place, 0o500)
    const after = await copyToSecondPlace()
    expect(after.lastError).toMatch(/isn't allowed to save in the backup folder/)
    expect(status().reminder).toBe('failed')
  })

  it('a full drive leaves no half-written copy behind', async () => {
    await chooseSecondPlace(place)
    const elsewhere = join(state.home, 'Documents')
    mkdirSync(elsewhere)
    state.failCopy = { code: 'ENOSPC', when: 'USB stick' }
    await runManualBackup(join(elsewhere, 'my-backup'))
    expect(getSecondPlaceConfig().lastError).toMatch(/drive is full/)
    expect(readdirSync(place).filter(n => n.endsWith('.tmp'))).toEqual([])
    expect(copies()).toHaveLength(1)
  })

  it('a FAT/exFAT stick or synced folder that refuses file modes still gets its copy', async () => {
    state.failChmod = { code: 'EPERM', when: 'USB stick' }
    const { error } = await chooseSecondPlace(place)
    expect(error).toBeNull()
    expect(copies()).toHaveLength(1)
    expect((await testSecondPlace(RIGHT)).ok).toBe(true)
  })
})

describe('only the portable kind goes to the second place', () => {
  it('every copy there is a .pulse-backup carrying the key envelope; the automatic .db backups never go there', async () => {
    await chooseSecondPlace(place)
    await runAutoBackup()
    await copyToSecondPlace()
    const elsewhere = join(state.home, 'Documents')
    mkdirSync(elsewhere)
    await runManualBackup(join(elsewhere, 'by-hand'))
    const files = readdirSync(place)
    expect(files.length).toBe(3)
    expect(files.every(f => f.endsWith('.pulse-backup'))).toBe(true)
    expect(files.some(f => f.endsWith('.db'))).toBe(false)
    for (const f of files) expect([...(await readZip(join(place, f))).keys()]).toContain('key-envelope.json')
  })

  it('refuses a .db file and a backup without the key envelope', async () => {
    await chooseSecondPlace(place)
    await runAutoBackup()
    const auto = readdirSync(join(state.dataDir, 'backups')).find(f => f.startsWith('pulse-auto-'))!
    const refused = await copyToSecondPlace(join(state.dataDir, 'backups', auto))
    expect(refused.lastError).toMatch(/Only backups another computer can open/)
    state.noEnvelope = true
    const none = await copyToSecondPlace()
    expect(none.lastError).toMatch(/sign-in details.*another computer/)
    expect(copies()).toHaveLength(1)
  })

  it('does not replace a good copy with a locally readable archive whose credentials are damaged', async () => {
    setSecondPlaceConfig({ dir: place, keep: 1 })
    const first = await copyToSecondPlace()
    const damaged = join(state.home, 'damaged.pulse-backup')
    const entries = await readZip(first.lastCopyPath!)
    entries.set('key-envelope.json', Buffer.from(JSON.stringify({ ...TEST_KEY_ENVELOPE, wrapped_db_key_password: 'truncated' })))
    await writeZip(damaged, Object.fromEntries(entries))
    const result = await copyToSecondPlace(damaged)
    expect(result.lastError).toMatch(/doesn't carry what another computer needs/)
    expect(result.lastCopyPath).toBe(first.lastCopyPath)
    expect(copiesIn(place)).toEqual([first.lastCopyPath])
  })
})

describe('a copy when Pulse locks or quits', () => {
  it('copies only when something changed since the last copy', async () => {
    await chooseSecondPlace(place)
    // A moment later than the copy, so the database file is plainly older
    setSecondPlaceConfig({ lastCopyISO: new Date(Date.now() + 5000).toISOString() })
    expect(changedSinceLastCopy()).toBe(false)
    expect(await copyBeforeClosing(5000)).toBe('none')
    expect(copies()).toHaveLength(1)
    setSecondPlaceConfig({ lastCopyISO: new Date(Date.now() - 60_000).toISOString() })
    db.prepare("INSERT INTO grids (name) VALUES ('Changed')").run()
    expect(changedSinceLastCopy()).toBe(true)
    await new Promise(r => setTimeout(r, 1100))
    expect(await copyBeforeClosing(5000)).toBe('copied')
    expect(copies()).toHaveLength(2)
  })

  it('a missing folder (a USB drive unplugged) answers at once, and the dashboard says so next time', async () => {
    await chooseSecondPlace(place)
    setSecondPlaceConfig({ lastCopyISO: null })
    const started = Date.now()
    rmSync(join(state.home, 'USB stick'), { recursive: true, force: true })
    expect(await copyBeforeClosing(2000)).toBe('failed')
    expect(Date.now() - started).toBeLessThan(2000)
    expect(status().reminder).toBe('unreachable')
  })

  it('gives up after the time limit when the copy is slow', async () => {
    await chooseSecondPlace(place)
    const elsewhere = join(state.home, 'Documents')
    mkdirSync(elsewhere)
    const { destPath } = await runManualBackup(join(elsewhere, 'source'))
    state.slowCopyMs = 1500
    const started = Date.now()
    const outcome = await Promise.race([copyToSecondPlace(destPath).then(() => 'done'), new Promise(r => setTimeout(() => r('timeout'), 300))])
    expect(outcome).toBe('timeout')
    setSecondPlaceConfig({ lastCopyISO: null })
    // While that copy is still writing, a lock waits at most its limit
    expect(await copyBeforeClosing(300)).toBe('timeout')
    expect(Date.now() - started).toBeLessThan(1400)
    expect(getSecondPlaceConfig().lastError).toMatch(/didn't finish before Pulse closed/)
    // Let the slow copies finish before the folder is cleaned up
    await new Promise(r => setTimeout(r, 4000))
  })
})

describe('a lock while a copy is being made (security sweep L1)', () => {
  it('abandons the copy: nothing unchecked is left looking like a good copy, and it says why', async () => {
    await chooseSecondPlace(place)
    const before = copies()
    const elsewhere = join(state.home, 'Documents')
    mkdirSync(elsewhere)
    const { destPath } = await runManualBackup(join(elsewhere, 'source'))
    expect(copies()).toHaveLength(before.length + 1)
    state.slowCopyMs = 400
    const copying = copyToSecondPlace(destPath)
    // The computer goes to sleep: the database closes while the copy is writing
    await new Promise(r => setTimeout(r, 100))
    noteDatabaseClosed()
    const after = await copying
    expect(after.lastError).toMatch(/stopped because Pulse locked or closed/)
    expect(copies()).toHaveLength(before.length + 1)
    expect(readdirSync(place).filter(n => n.endsWith('.tmp'))).toEqual([])
  })
})

describe('"Test my backup"', () => {
  it('finds a mixed-case manual backup with or without its saved path', async () => {
    setSecondPlaceConfig({ dir: place })
    const path = join(place, 'Saved.PULSE-Backup')
    await runManualBackup(path)
    expect(getSecondPlaceConfig().lastCopyPath).toBe(path)
    setSecondPlaceConfig({ lastCopyPath: null })
    expect(await testSecondPlace(RIGHT)).toMatchObject({ ok: true, backupPath: path })
  })

  it('tests the latest manual backup saved straight into the second place', async () => {
    await chooseSecondPlace(place)
    seedGrid(db, { rowCount: 3, columnCount: 2 })
    const { destPath } = await runManualBackup(join(place, 'saved-here'))
    expect(await testSecondPlace(RIGHT)).toMatchObject({ ok: true, backupPath: destPath, contents: { records: 3 } })
  })

  it.each(['locked', 'forgotten'])('discards an unfinished test if the workspace was %s', async change => {
    await chooseSecondPlace(place)
    const result = testSecondPlace(RIGHT)
    if (change === 'locked') noteDatabaseClosed()
    else forgetSecondPlace()
    expect(await result).toMatchObject({ ok: false, backupPath: null, contents: null })
    expect(getSecondPlaceConfig().lastTest).toBeNull()
  })

  it('opens the newest copy and counts what is in it, changing nothing', async () => {
    const { gridId, rowIds } = seedGrid(db, { rowCount: 4, columnCount: 2 })
    db.prepare("INSERT INTO case_log (row_id, content) VALUES (?, 'A note')").run(rowIds[0])
    db.prepare("INSERT INTO case_log (row_id, content, voided_at) VALUES (?, 'Voided', datetime('now'))").run(rowIds[0])
    db.prepare("INSERT INTO rows (grid_id, position, deleted_at) VALUES (?, 99, datetime('now'))").run(gridId)
    const file = Number(db.prepare("INSERT INTO attachments (row_id, file_name, mime_type, size_bytes, sha256) VALUES (?, 'a.pdf', 'application/pdf', 3, 'x')").run(rowIds[0]).lastInsertRowid)
    db.prepare('INSERT INTO attachment_blobs (attachment_id, data) VALUES (?, ?)').run(file, Buffer.from('abc'))
    await chooseSecondPlace(place)
    const before = readdirSync(place)
    const result = await testSecondPlace(RIGHT)
    expect(result).toMatchObject({ ok: true, error: null, contents: { lists: 1, records: 4, notes: 1, files: 1 } })
    expect(result.backupPath).toBe(join(place, copies()[0]!))
    expect(readdirSync(place)).toEqual(before)
    expect(getSecondPlaceConfig().lastTest?.ok).toBe(true)
  })

  it('needs the password or recovery key, says what it proved, and says plainly when the secret is wrong', async () => {
    await chooseSecondPlace(place)
    const wrong = await testSecondPlace('not it')
    expect(wrong.ok).toBe(false)
    expect(wrong.error).toMatch(/doesn't open this backup.*old one, or your recovery key/)
    expect((await testSecondPlace(RIGHT)).ok).toBe(true)
  })

  it('says so when there is nothing to test, or the newest copy is damaged', async () => {
    setSecondPlaceConfig({ dir: place })
    expect((await testSecondPlace(RIGHT)).error).toMatch(/no backup in your second place yet/)
    writeFileSync(join(place, 'pulse-copy-20990101-000000.pulse-backup'), 'not a zip')
    const bad = await testSecondPlace(RIGHT)
    expect(bad.ok).toBe(false)
    expect(bad.error).toMatch(/didn't open/)
  })
})

describe('the dashboard reminder', () => {
  const base = getSecondPlaceConfig
  it('says what is wrong, in order: none, unreachable, failed, stale', () => {
    const cfg = { ...base(), dir: null }
    const now = Date.parse('2026-11-27T12:00:00Z')
    const o = { reachable: true, lastOffsiteISO: null, remindAfterDays: 7, remindersOn: true, now }
    expect(secondPlaceReminder(cfg, o)).toBe('none')
    expect(secondPlaceReminder({ ...cfg, dir: place }, { ...o, reachable: false })).toBe('unreachable')
    expect(secondPlaceReminder({ ...cfg, dir: place, lastError: 'Full' }, o)).toBe('failed')
    expect(secondPlaceReminder({ ...cfg, dir: place }, o)).toBe('stale')
    expect(secondPlaceReminder({ ...cfg, dir: place }, { ...o, lastOffsiteISO: '2026-11-25T12:00:00Z' })).toBeNull()
    expect(secondPlaceReminder({ ...cfg, dir: place }, { ...o, lastOffsiteISO: '2026-11-19T12:00:00Z' })).toBe('stale')
    expect(secondPlaceReminder({ ...cfg, dir: place }, { ...o, lastOffsiteISO: '2026-11-19T12:00:00Z', remindAfterDays: 14 })).toBeNull()
    // Cloud Backup without a local second-place folder satisfies the offsite check when fresh
    expect(secondPlaceReminder(cfg, { ...o, cloudBackupOn: true, lastOffsiteISO: '2026-11-25T12:00:00Z' })).toBeNull()
    expect(secondPlaceReminder(cfg, { ...o, cloudBackupOn: true, lastOffsiteISO: '2026-11-19T12:00:00Z' })).toBe('stale')
    expect(secondPlaceReminder(cfg, { ...o, cloudBackupOn: false, lastOffsiteISO: '2026-11-25T12:00:00Z' })).toBe('none')
  })

  it('a failed Google Drive upload shows at once, with or without a folder, whatever the reminder switch', () => {
    const cfg = { ...base(), dir: null }
    const now = Date.parse('2026-11-27T12:00:00Z')
    const fresh = '2026-11-27T08:00:00Z'
    const cloudError = 'Google Drive sign-in expired. Click "Sign in to Google Drive" to reconnect.'
    for (const remindersOn of [true, false]) {
      const o = { reachable: true, lastOffsiteISO: fresh, remindAfterDays: 7, remindersOn, now, cloudBackupOn: true }
      expect(secondPlaceReminder(cfg, { ...o, cloudError })).toBe('failed')
      expect(secondPlaceReminder({ ...cfg, dir: place }, { ...o, cloudError })).toBe('failed')
      expect(secondPlaceReminder(cfg, { ...o, cloudError: null })).toBeNull()
      // Turned off: an old error isn't news
      expect(secondPlaceReminder(cfg, { ...o, cloudBackupOn: false, cloudError })).toBe('none')
    }
  })

  it('can be snoozed, but not switched off while there is no copy outside this computer', () => {
    const now = Date.parse('2026-11-27T12:00:00Z')
    const cfg = { ...base(), dir: null }
    const o = { reachable: true, lastOffsiteISO: null, remindAfterDays: 7, remindersOn: false, now }
    // Reminders switched off: still there with no second place and no outside copy
    expect(secondPlaceReminder(cfg, o)).toBe('none')
    expect(secondPlaceReminder({ ...cfg, dir: place }, o)).toBe('stale')
    // With an old outside copy, the switch is honoured
    expect(secondPlaceReminder({ ...cfg, dir: place }, { ...o, lastOffsiteISO: '2026-10-01T12:00:00Z' })).toBeNull()
    // Snoozed for three days, then back
    const snoozed = snoozeSecondPlace(new Date(now))
    expect(secondPlaceReminder(snoozed, { ...o, now: now + 2 * 86_400_000 })).toBeNull()
    expect(secondPlaceReminder(snoozed, { ...o, now: now + 4 * 86_400_000 })).toBe('none')
  })

  it('comes back after "Stop copying to this folder"', async () => {
    await chooseSecondPlace(place)
    expect(status().reminder).toBeNull()
    forgetSecondPlace()
    expect(status().reminder).toBe('none')
    expect(copiesIn(place)).toHaveLength(1)
  })
})

describe('the backup plan page', () => {
  it('says where the copies go, how often, the recovery key boxes and the new-computer steps, with no records', () => {
    const text = backupPlanSections({ secondPlace: place, localFolder: '/data/backups', lastOffsiteISO: '2026-11-27T12:00:00Z', scheduledHours: 24, hasRecoveryKey: true, remindAfterDays: 7 })
    const all = JSON.stringify(text)
    expect(all).toContain(place)
    expect(all).toContain('once a day')
    expect(all).toContain('Scheduled backups: every day.')
    expect(all).toContain('Restore from a backup')
    expect(text.find(s => s.heading === 'Where the recovery key is kept')?.boxes).toHaveLength(3)
    expect(all).toMatch(/never shows the recovery key again/)
    expect(all).toMatch(/only be as safe as the password.*Use a long password.*recovery key on paper somewhere other than next to the computer/)
    const none = JSON.stringify(backupPlanSections({ secondPlace: null, localFolder: '/data/backups', lastOffsiteISO: null, scheduledHours: null, hasRecoveryKey: false, remindAfterDays: 7 }))
    expect(none).toContain('Mega, Dropbox, Google Drive or OneDrive')
    expect(none).toContain('make one in Settings > Security')
  })
})

describe('no network', () => {
  it('nothing in the backup code can reach the network', () => {
    for (const f of ['backup.ts', 'backup-second-place.ts', 'export-backup-plan.ts', 'ipc/ipc-backup-place.ts']) {
      const src = readFileSync(join(__dirname, '..', 'src', 'main', f), 'utf8')
      expect(src, f).not.toMatch(/from ['"](node:)?(https?|net|tls|dgram|http2)['"]|require\(['"](https?|net)['"]\)|\bfetch\(|\bnet\.request\b|XMLHttpRequest|WebSocket/)
    }
  })

  it('copying and testing make no request', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const req = createRequire(import.meta.url)
    const http = req('http') as typeof import('http'), https = req('https') as typeof import('https')
    const h1 = vi.spyOn(http, 'request'), h2 = vi.spyOn(https, 'request')
    await chooseSecondPlace(place)
    await testSecondPlace(RIGHT)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(h1).not.toHaveBeenCalled()
    expect(h2).not.toHaveBeenCalled()
  })

  it("the window still can't connect anywhere (connect-src 'self')", () => {
    const html = readFileSync(join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8')
    expect(html).toMatch(/connect-src 'self'/)
  })
})

describe('scheduled backups in a folder outside Pulse\'s own (security sweep M1)', () => {
  it('never replaces an existing file even if its name matches the current second', async () => {
    const { setScheduledConfig, runScheduledBackupNow } = await import('../src/main/backup')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 1, 9, 0, 0))
    const existing = join(place, 'pulse-scheduled-20261201-090000.pulse-backup')
    writeFileSync(existing, 'someone else’s backup')
    setScheduledConfig({ enabled: true, intervalHours: 24, destinationDir: place, lastRunISO: null })
    const one = await runScheduledBackupNow()
    const two = await runScheduledBackupNow()
    expect(one.ran && two.ran).toBe(true)
    expect(new Set([existing, one.destPath, two.destPath]).size).toBe(3)
    expect(readFileSync(existing, 'utf8')).toBe('someone else’s backup')
    expect(existsSync(one.destPath!)).toBe(true)
    expect(existsSync(two.destPath!)).toBe(true)
  })

  it('files named like scheduled backups never make Pulse delete the one it just made', async () => {
    const { setScheduledConfig, runScheduledBackupNow, getScheduledConfig } = await import('../src/main/backup')
    const shared = join(state.home, 'Shared drive', 'Pulse')
    mkdirSync(shared, { recursive: true })
    for (let i = 0; i < 10; i++) writeFileSync(join(shared, `pulse-scheduled-2099010${i}-120000.pulse-backup`), 'planted')
    setScheduledConfig({ enabled: true, intervalHours: 24, destinationDir: shared, lastRunISO: null })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 1, 9, 0, 0))
    const one = await runScheduledBackupNow()
    vi.setSystemTime(new Date(2026, 10, 2, 9, 0, 0))
    const two = await runScheduledBackupNow()
    vi.useRealTimers()
    expect(one.ran && two.ran).toBe(true)
    expect(existsSync(one.destPath!)).toBe(true)
    expect(existsSync(two.destPath!)).toBe(true)
    expect(readdirSync(shared).filter(n => n.startsWith('pulse-scheduled-2099'))).toHaveLength(10)
    expect(getScheduledConfig().lastPrune).toEqual({ removed: 0, leftAlone: 10, couldNotRemove: 0 })
  })
})
