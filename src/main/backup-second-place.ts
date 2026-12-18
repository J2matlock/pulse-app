/**
 * backup-second-place.ts — a second place for backups (6d): a folder on a
 * USB drive, or a folder a cloud service already keeps in sync on this
 * computer. For this Pulse itself sends nothing anywhere; it only writes files
 * into a folder, and whatever syncs that folder does the rest.
 *
 * Every copy is a .pulse-backup: the encrypted database, a little metadata
 * and the key envelope (the database key wrapped by the password and the
 * recovery key), so it opens on another computer with either of those and
 * with nothing else. The automatic .db backups Pulse keeps in its own folder
 * carry no key envelope (they open only on this install), so they are never
 * copied here: a copy is either a .pulse-backup just made by "Back up now…"
 * or a scheduled backup, or a new one written here. A copy without the key
 * envelope is refused. Copies are named pulse-copy-<date>-<time>.pulse-backup,
 * but a name proves nothing in a folder others can write to: pruning removes
 * only copies on Pulse's own list of what it wrote there, still byte-for-byte
 * as written, and never the one just made (backup-own-copies.ts). Anything
 * else stays, and Settings says how many such files were left alone.
 *
 * When: right after choosing the folder; after every scheduled backup and
 * "Back up now…"; "Back up now" on the panel or the dashboard line; once a
 * day while Pulse is open; and when Pulse locks or quits, if anything changed
 * since the last copy there, within a short time limit (copyBeforeClosing):
 * a slow or missing folder never holds up locking or quitting, it's recorded
 * and the dashboard says so next time. Each copy is checked (it must open)
 * before it counts.
 *
 * File modes: a copy is made owner-only (0600) where the file system has
 * modes. A FAT or exFAT USB stick has none, and a sync service keeps its own
 * permissions: that's fine, the copy is encrypted either way, so a failed
 * chmod is ignored rather than failing the copy. The person's folder itself
 * is never chmodded (it may be the root of their Dropbox).
 */
import { randomUUID } from 'crypto'
import { constants, existsSync, readdirSync, statSync, unlinkSync } from 'fs'
import { copyFile, open, rename, stat, unlink } from 'fs/promises'
import { basename, dirname, join, resolve } from 'path'
import { logger } from './logger'
import { makeFilePrivate } from './private-files'
import { assertSafePath } from './ipc/ipc-utils'
import {
  BackupOpenError, cleanBackupLeftovers, describeBackupError, getBackupHealth, getBackupMadeInfo, getSecondPlaceConfig, openBackupWithSecret, ownBackupMadeAt,
  recordOffsiteBackup, setAfterPulseBackup, setBeforeClosing, setSecondPlaceConfig, verifyBackup, writePulseBackup,
  type SecondPlaceConfig, type SecondPlaceTestResult,
} from './backup'
import { MS_PER_DAY } from '../shared/constants'
import { isPulseBackupPath } from '../shared/fileName'
import { describeOwnCopy, isFromTheFuture, ownCopiesFor, pruneOwnCopies, trustedPastMs } from './backup-own-copies'
import type { SecondPlaceReminder, SecondPlaceStatus } from '../shared/backupPlace'
import { getDbKey, getStoredDbPath } from './auth'
import { getCloudBackupStatus } from './cloud-backup'

/** pulse-copy-20261127-140312.pulse-backup: the only files Pulse ever removes from the second place */
export const COPY_NAME = /^pulse-copy-(\d{8}-\d{6})\.pulse-backup$/
/** A day's copy is due after this long */
const DAILY_MS = 20 * 60 * 60 * 1000
/** After a failed copy, wait this long before the timer tries again (a full drive shouldn't get a new copy every 15 minutes) */
const RETRY_AFTER_MS = 2 * 60 * 60 * 1000
/** "Remind me later" on the dashboard line */
export const SNOOZE_DAYS = 3

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function parseStampMs(name: string): number {
  const m = COPY_NAME.exec(name)
  if (!m) return 0
  const s = m[1]!
  return new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(9, 11), +s.slice(11, 13), +s.slice(13, 15)).getTime()
}

/** A copy's own error, already in plain words */
class PlaceError extends Error {}

/** How long a folder may take to answer before Pulse calls it unreachable */
const FOLDER_ANSWER_MS = 3000

/** Resolves with `fallback` if `p` takes longer than `ms` (the work itself carries on) */
function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([p, new Promise<T>(res => { timer = setTimeout(() => res(fallback), ms) })]).finally(() => clearTimeout(timer))
}

const SLOW_FOLDER = "Pulse's second place for backups didn't answer in time. If it's on a USB drive or a network folder, check that it's connected."

/**
 * Why Pulse can't use this folder now, in plain words, or null when it can:
 * it must be allowed (assertSafePath), be there (a USB drive that's plugged
 * in), be a folder, and take a file. A folder that doesn't answer within a
 * few seconds counts as unreachable, so a hung drive never holds Pulse up.
 */
export async function placeProblem(dir: string, ms = FOLDER_ANSWER_MS): Promise<string | null> {
  try { assertSafePath(dir) } catch { return "Pulse can't use that folder. Choose a different one." }
  const check = async (): Promise<string | null> => {
    let isDir = false
    try { isDir = (await stat(dir)).isDirectory() } catch { return "Pulse can't find that folder. If it's on a USB drive, check that the drive is plugged in." }
    if (!isDir) return "That isn't a folder. Choose a folder."
    const probe = join(dir, `.pulse-write-test-${randomUUID()}.tmp`)
    try {
      const file = await open(probe, 'wx', 0o600)
      try {
        try { await file.writeFile('pulse') } finally { await file.close() }
      } finally { await unlink(probe) }
    } catch (err) {
      return describeBackupError(err)
    }
    return null
  }
  return within(check(), ms, SLOW_FOLDER)
}

/** The copies Pulse recorded writing in the folder that are still there, oldest first by Pulse's own time */
export function copiesIn(dir: string, cfg: SecondPlaceConfig = getSecondPlaceConfig()): string[] {
  const recorded = ownCopiesFor(cfg.ownCopies, dir) ?? []
  // Copies dated ahead of now (the clock was ahead) count as the oldest, not the newest
  const ahead = (c: { madeAt: string }): number => Number(isFromTheFuture(Date.parse(c.madeAt)))
  return [...recorded]
    .sort((a, b) => ahead(b) - ahead(a) || Date.parse(a.madeAt) - Date.parse(b.madeAt))
    .map(c => join(dir, c.name))
    .filter(p => existsSync(p))
}

/** After a copy is made: keep the newest of Pulse's own copies there, remove older ones, leave everything else */
async function pruneAfterCopy(dir: string, dest: string, madeAt: Date, keyHex: string, keep: number): Promise<void> {
  try {
    const justMade = await describeOwnCopy(dest, basename(dest), madeAt)
    const { copies, report } = await pruneOwnCopies({
      dir, nameRe: COPY_NAME, recorded: ownCopiesFor(getSecondPlaceConfig().ownCopies, dir), justMade, keep,
      confirm: (p) => ownBackupMadeAt(p, keyHex),
    })
    setSecondPlaceConfig({ ownCopies: { dir, copies }, lastPrune: report })
  } catch (err) {
    // The copy itself worked and was checked; only the tidying up didn't happen
    logger.warn('backup', 'Could not tidy old copies in the second place', err)
    setSecondPlaceConfig({ lastPrune: { removed: 0, leftAlone: 0, couldNotRemove: 1 } })
  }
}

/** Copy a file so a cut-off copy never looks like a whole one: write a temp file, flush it, then rename (all without blocking Pulse) */
async function copyWhole(from: string, to: string): Promise<void> {
  const tmp = join(dirname(to), `pulse-${randomUUID()}.pulse-backup.tmp`)
  // The destination may be a shared folder. Never write through an
  // existing temporary file or remove a file this copy didn't create.
  await copyFile(from, tmp, constants.COPYFILE_EXCL)
  try {
    const fh = await open(tmp, 'r+')
    try { await fh.sync() } finally { await fh.close() }
    await rename(tmp, to)
  } catch (err) {
    try { await unlink(tmp) } catch { /* not there, or left for the next tidy-up */ }
    throw err
  }
}

let running: Promise<SecondPlaceConfig> | null = null

/** How many times the database has closed (a lock or a quit); index.ts registers noteDatabaseClosed as a close hook */
let closedCount = 0
export function noteDatabaseClosed(): void { closedCount++ }

const STOPPED_BY_LOCK = "The copy to your second place was stopped because Pulse locked or closed. Pulse makes it again the next time it's open, or use \"Back up now\"."

const normPath = (p: string): string => {
  const r = resolve(p)
  return process.platform === 'win32' ? r.toLowerCase() : r
}

/**
 * Put a backup in the second place: `from`, a .pulse-backup just made
 * elsewhere, is copied; with nothing given a new one is made there. The
 * copy must open before it counts. Never throws: a failure is recorded (and
 * shown on the dashboard) and the config returned.
 */
export function copyToSecondPlace(from?: string): Promise<SecondPlaceConfig> {
  // One at a time: the timer, a lock and a button can all ask at once
  if (running) return running.then(() => copyToSecondPlace(from))
  running = (async (): Promise<SecondPlaceConfig> => {
    const cfg = getSecondPlaceConfig()
    if (!cfg.dir) return cfg
    const dir = cfg.dir
    const own = ownCopiesFor(cfg.ownCopies, dir) ?? []
    const startMs = Date.now()
    const prevLatestMs = own.reduce((m, c) => {
      const ms = Date.parse(c.madeAt)
      return ms <= startMs + 60_000 && ms > m ? ms : m
    }, 0)
    const attemptAt = new Date(prevLatestMs >= startMs ? prevLatestMs + 1 : startMs)
    const attempt = attemptAt.toISOString()
    let dest: string | null = null
    // A lock or quit while this runs: the key is gone, so the copy is abandoned
    // (removed if it wasn't checked yet) rather than finished with a key kept in memory
    const closedAtStart = closedCount
    const lockedSince = () => closedCount !== closedAtStart
    let checked = false
    try {
      // Only the portable kind goes there: never the automatic .db copies, which open on this install only
      if (from && !isPulseBackupPath(from)) throw new PlaceError("Only backups another computer can open (.pulse-backup files) go to the second place.")
      // Read now: a lock may wipe it from memory before the copy is checked
      const keyHex = getDbKey().toString('hex')
      const problem = await placeProblem(dir)
      if (problem) throw new PlaceError(problem)
      cleanBackupLeftovers(dir)
      if (from && normPath(dirname(from)) === normPath(dir)) {
        dest = from // "Back up now…" saved it straight into the second place
      } else {
        // Rapid copies in the same second advance past both files on disk and Pulse's
        // own recorded copies so a new copy never reuses a name just pruned in the same second
        const nameNowMs = Date.now()
        let maxOwnStampMs = 0
        for (const c of own) {
          const ms = parseStampMs(c.name)
          if (ms <= nameNowMs + 60_000 && ms > maxOwnStampMs) maxOwnStampMs = ms
        }
        let t = maxOwnStampMs > 0 ? Math.max(nameNowMs, maxOwnStampMs + 1000) : nameNowMs
        dest = join(dir, `pulse-copy-${stamp(new Date(t))}.pulse-backup`)
        while (existsSync(dest)) { t += 1000; dest = join(dir, `pulse-copy-${stamp(new Date(t))}.pulse-backup`) }
        if (from) await copyWhole(from, dest)
        else await writePulseBackup(dest, 'second-place')
        makeFilePrivate(dest)
      }
      if (lockedSince()) throw new PlaceError(STOPPED_BY_LOCK)
      const check = await verifyBackup(dest, keyHex)
      if (lockedSince()) throw new PlaceError(STOPPED_BY_LOCK)
      // It must open, and carry the key envelope: without it a new computer couldn't open it
      if (!check.valid || check.hasKeyEnvelope !== true) {
        if (dest !== from) { try { unlinkSync(dest) } catch { /* nothing to remove */ } }
        throw new PlaceError(check.valid
          ? "That backup doesn't carry what another computer needs to open it, so it wasn't kept in your second place. Use \"Back up now\" to make one that does."
          : "The copy in your second place didn't open when Pulse checked it, so it was removed. Try again, or choose a different folder.")
      }
      checked = true
      // A copy Pulse named itself; one "Back up now…" saved straight there under the person's name isn't pruned
      if (dest !== from) await pruneAfterCopy(dir, dest, attemptAt, keyHex, cfg.keep)
      recordOffsiteBackup(dest)
      logger.info('backup', 'Copied a backup to the second place')
      return setSecondPlaceConfig({ lastCopyISO: attempt, lastCopyPath: dest, lastError: null, lastAttemptISO: attempt })
    } catch (err) {
      logger.warn('backup', 'Copy to the second place failed', err)
      const stopped = lockedSince()
      // Never leave an unchecked copy that looks like a good one
      if (stopped && !checked && dest && dest !== from) { try { unlinkSync(dest) } catch { /* never written */ } }
      const reason = stopped ? STOPPED_BY_LOCK : err instanceof PlaceError ? err.message : describeBackupError(err)
      return setSecondPlaceConfig({ lastError: reason, lastAttemptISO: attempt })
    }
  })().finally(() => { running = null })
  return running
}

/**
 * The once-a-day copy, while Pulse is open (and when it locks, before the
 * database closes). Nothing when there's no second place, a copy was made
 * in the last day, or a failed one was tried in the last two hours.
 */
export async function checkSecondPlace(now = Date.now()): Promise<boolean> {
  const cfg = getSecondPlaceConfig()
  if (!cfg.dir) return false
  // A time dated ahead of now (the clock was ahead, since put right) counts as never
  const lastCopy = trustedPastMs(cfg.lastCopyISO, now)
  if (lastCopy !== null && now - lastCopy < DAILY_MS) return false
  const lastAttempt = trustedPastMs(cfg.lastAttemptISO, now)
  if (cfg.lastError && lastAttempt !== null && now - lastAttempt < RETRY_AFTER_MS) return false
  const after = await copyToSecondPlace()
  return after.lastError === null
}

/** Choose the folder (already allowed by the caller) and make the first copy there straight away */
export async function chooseSecondPlace(dir: string): Promise<{ error: string | null; config: SecondPlaceConfig }> {
  const problem = await placeProblem(dir)
  if (problem) return { error: problem, config: getSecondPlaceConfig() }
  setSecondPlaceConfig({ dir, lastError: null, lastAttemptISO: null, lastCopyISO: null, lastCopyPath: null, lastTest: null, snoozeUntilISO: null, lastPrune: null })
  const config = await copyToSecondPlace()
  return { error: config.lastError, config }
}

/** Stop copying to a second place (the copies already there stay) */
export function forgetSecondPlace(): SecondPlaceConfig {
  return setSecondPlaceConfig({ dir: null, lastError: null, lastAttemptISO: null, lastCopyISO: null, lastCopyPath: null, lastTest: null, lastPrune: null })
}

export function snoozeSecondPlace(now = new Date()): SecondPlaceConfig {
  return setSecondPlaceConfig({ snoozeUntilISO: new Date(now.getTime() + SNOOZE_DAYS * MS_PER_DAY).toISOString() })
}

/**
 * A manual backup saved directly here is recorded as the last successful
 * copy but isn't on the list of files Pulse owns and prunes. Test that
 * exact file first, then fall back to older copies if it has disappeared.
 */
export function newestBackupIn(dir: string, cfg: SecondPlaceConfig = getSecondPlaceConfig()): string | null {
  if (cfg.lastCopyPath && normPath(dirname(cfg.lastCopyPath)) === normPath(dir) && existsSync(cfg.lastCopyPath)) return cfg.lastCopyPath
  const ours = copiesIn(dir, cfg)
  if (ours.length) return ours[ours.length - 1]!
  let names: string[] = []
  try { names = readdirSync(dir) } catch { return null }
  const others = names.filter(isPulseBackupPath).map(n => join(dir, n))
    .map(p => { try { return { p, t: statSync(p).mtimeMs } } catch { return null } })
    .filter((x): x is { p: string; t: number } => x !== null)
    .sort((a, b) => a.t - b.t)
  return others.length ? others[others.length - 1]!.p : null
}

/**
 * "Test my backup": the newest backup in the second place is opened exactly
 * the way a new computer opens it, with nothing from this install: its own
 * key envelope unwrapped with `secret` (the Pulse password or the recovery
 * key), its data checked against its checksum, opened with the key that came
 * out, and what's inside counted. Nothing is restored and nothing here changes.
 */
export async function testSecondPlace(secret: string): Promise<SecondPlaceTestResult> {
  const cfg = getSecondPlaceConfig()
  const started = closedCount
  const atISO = new Date().toISOString()
  const changed = (): boolean => {
    if (started !== closedCount) return true
    const now = getSecondPlaceConfig()
    return now.dir !== cfg.dir || now.lastCopyISO !== cfg.lastCopyISO || now.lastCopyPath !== cfg.lastCopyPath
  }
  const cancelled = (): SecondPlaceTestResult => ({
    ok: false, backupPath: null, madeAt: null, contents: null, atISO,
    error: 'Pulse closed your data or the backup changed during the test. Please test the backup again.',
  })
  const done = (r: Omit<SecondPlaceTestResult, 'atISO'>): SecondPlaceTestResult => {
    if (changed()) return cancelled()
    const result = { ...r, atISO }
    setSecondPlaceConfig({ lastTest: result })
    return result
  }
  if (!cfg.dir) return done({ ok: false, backupPath: null, madeAt: null, contents: null, error: 'Choose a second place for backups first.' })
  const problem = await placeProblem(cfg.dir)
  if (changed()) return cancelled()
  if (problem) return done({ ok: false, backupPath: null, madeAt: null, contents: null, error: problem })
  const path = newestBackupIn(cfg.dir, cfg)
  if (!path) return done({ ok: false, backupPath: null, madeAt: null, contents: null, error: 'There is no backup in your second place yet. Use "Back up now" first.' })
  const { madeAt } = await getBackupMadeInfo(path)
  if (changed()) return cancelled()
  try {
    const contents = await openBackupWithSecret(path, secret)
    return done({ ok: true, backupPath: path, madeAt, contents, error: null })
  } catch (err) {
    if (!(err instanceof BackupOpenError)) logger.warn('backup', 'Testing a backup failed', err)
    return done({ ok: false, backupPath: path, madeAt, contents: null, error: err instanceof BackupOpenError ? err.message : "This backup didn't open. It may be damaged. Make a new one with \"Back up now\", then test again." })
  }
}

/** Something was saved since the last copy in the second place (the database or its write-ahead log is newer) */
export function changedSinceLastCopy(): boolean {
  const cfg = getSecondPlaceConfig()
  const since = trustedPastMs(cfg.lastCopyISO)
  if (since === null) return true
  const dbPath = getStoredDbPath()
  if (!dbPath) return false
  for (const f of [dbPath, `${dbPath}-wal`]) {
    try { if (statSync(f).mtimeMs > since) return true } catch { /* no such file */ }
  }
  return false
}

/**
 * When Pulse locks or quits: a copy to the second place if anything changed
 * since the last one, waited for at most `limitMs`. Call it while the
 * database is still open, before the auto-backup's checkpoint. If the folder
 * is slow or missing, Pulse goes on locking or quitting and the dashboard
 * says so next time. Returns what happened.
 */
export async function copyBeforeClosing(limitMs: number): Promise<'none' | 'copied' | 'failed' | 'timeout'> {
  try {
    if (!getSecondPlaceConfig().dir || !changedSinceLastCopy()) return 'none'
    const copy = copyToSecondPlace().then(c => (c.lastError ? 'failed' as const : 'copied' as const))
    const outcome = await within<'copied' | 'failed' | 'timeout'>(copy, limitMs, 'timeout')
    if (outcome === 'timeout') {
      setSecondPlaceConfig({ lastError: "The copy to your second place didn't finish before Pulse closed. If the folder is on a USB drive or a network folder, check that it's connected, then use \"Back up now\".", lastAttemptISO: new Date().toISOString() })
      logger.warn('backup', 'Copy to the second place cut short by locking or quitting')
    }
    return outcome
  } catch (err) {
    logger.warn('backup', 'Copy to the second place before closing failed', err)
    return 'failed'
  }
}

/**
 * What the dashboard should say, if anything: no second place, the folder
 * isn't there (a USB drive not plugged in), the last copy failed, or the
 * last copy outside this computer is older than `remindAfterDays`. A snooze
 * quiets it for a few days. With no outside copy at all it can only be
 * snoozed; once there is one, the reminder switch can quiet "stale" for good.
 */
export function secondPlaceReminder(cfg: SecondPlaceConfig, opts: { reachable: boolean; lastOffsiteISO: string | null; remindAfterDays: number; remindersOn: boolean; cloudBackupOn?: boolean; cloudError?: string | null; now?: number }): SecondPlaceReminder | null {
  const now = opts.now ?? Date.now()
  // A snooze runs SNOOZE_DAYS at most; one set further ahead came from a clock that was ahead
  const snoozeMs = cfg.snoozeUntilISO ? Date.parse(cfg.snoozeUntilISO) : NaN
  if (snoozeMs > now && snoozeMs <= now + (SNOOZE_DAYS + 1) * MS_PER_DAY) return null
  // An off-computer backup dated ahead of now counts as none
  const lastOffsite = trustedPastMs(opts.lastOffsiteISO, now)
  // A failed Google Drive upload is said at once, like a failed copy to the folder, whatever the reminder switch
  const cloudFailed = !!opts.cloudBackupOn && !!opts.cloudError
  if (!cfg.dir) {
    // Cloud Backup (Google Drive) satisfies the offsite check without needing a local folder
    if (!opts.cloudBackupOn) return 'none'
    if (cloudFailed) return 'failed'
    if (lastOffsite === null) return 'stale'
    if (opts.remindersOn && now - lastOffsite >= opts.remindAfterDays * MS_PER_DAY) return 'stale'
    return null
  }
  if (!opts.reachable) return 'unreachable'
  if (cfg.lastError || cloudFailed) return 'failed'
  if (lastOffsite === null) return 'stale'
  if (opts.remindersOn && now - lastOffsite >= opts.remindAfterDays * MS_PER_DAY) return 'stale'
  return null
}

/** Everything Settings and the dashboard show about the second place */
export function secondPlaceStatus(opts: { remindAfterDays: number; remindersOn: boolean; now?: number }): SecondPlaceStatus {
  const cfg = getSecondPlaceConfig()
  const health = getBackupHealth()
  let reachable = false
  if (cfg.dir) { try { reachable = statSync(cfg.dir).isDirectory() } catch { reachable = false } }
  let cloudBackupOn = false
  let cloudError: string | null = null
  try {
    const cloud = getCloudBackupStatus()
    cloudBackupOn = cloud.provider !== 'none'
    cloudError = cloudBackupOn ? cloud.lastError : null
  } catch { cloudBackupOn = false }
  return {
    dir: cfg.dir,
    reachable,
    keep: cfg.keep,
    lastCopyISO: cfg.lastCopyISO,
    lastCopyPath: cfg.lastCopyPath,
    lastError: cfg.lastError,
    cloudError,
    lastOffsiteISO: health.lastOffsiteISO,
    lastOffsitePath: health.lastOffsitePath,
    remindAfterDays: opts.remindAfterDays,
    snoozeUntilISO: cfg.snoozeUntilISO,
    lastTest: cfg.lastTest,
    lastPrune: cfg.lastPrune && (cfg.lastPrune.leftAlone > 0 || cfg.lastPrune.couldNotRemove > 0)
      ? { leftAlone: cfg.lastPrune.leftAlone, couldNotRemove: cfg.lastPrune.couldNotRemove } : null,
    reminder: secondPlaceReminder(cfg, { reachable, lastOffsiteISO: health.lastOffsiteISO, remindAfterDays: opts.remindAfterDays, remindersOn: opts.remindersOn, cloudBackupOn, cloudError, now: opts.now }),
  }
}

/** Called once at startup: every new scheduled backup and "Back up now…" is copied to the second place too */
export function startSecondPlaceCopies(): void {
  setAfterPulseBackup(async (path) => { if (getSecondPlaceConfig().dir) await copyToSecondPlace(path) })
  setBeforeClosing(copyBeforeClosing)
}
