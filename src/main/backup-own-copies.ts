/**
 * backup-own-copies.ts — which backups in a person's folder Pulse made, so
 * pruning only ever removes those.
 *
 * The second place (a Dropbox, OneDrive or network folder) and a scheduled
 * backup folder can be written by other people, other computers and other
 * programs. Choosing what to delete by file name let ten files named
 * pulse-copy-2099… push every real copy out (security sweep M1). So Pulse
 * keeps its own list of the copies it wrote there: the name, when Pulse wrote
 * it, its size and a SHA-256 of the whole file. Pruning:
 *   - counts and removes only files on that list, oldest by Pulse's own time;
 *   - never removes the copy just made;
 *   - removes a file only if it is still byte-for-byte the one Pulse wrote
 *     (size and hash); a file that changed is dropped from the list and left;
 *   - leaves every other file alone, whatever its name, and says how many.
 * A folder Pulse has no list for yet (copies made before this list existed,
 * or a folder chosen again) has its name-matching files adopted only when
 * `confirm` says they are Pulse's (they open with this install's key) and
 * their own made-at time is not in the future.
 */
import { createReadStream, readdirSync, statSync, unlinkSync } from 'fs'
import { createHash } from 'crypto'
import { join, resolve } from 'path'
import { logger } from './logger'

export interface OwnCopy {
  name: string
  /** When Pulse wrote it (ISO) */
  madeAt: string
  size: number
  sha256: string
}

/** The copies Pulse wrote in one folder; null: no list yet for any folder */
export interface OwnCopies { dir: string; copies: OwnCopy[] }

/** What the last prune did, for Settings: files it didn't remove and why */
export interface PruneReport {
  removed: number
  /** Files named like Pulse's copies that Pulse didn't make here (or that changed since), left in place */
  leftAlone: number
  /** Pulse's own old copies it tried to remove and couldn't */
  couldNotRemove: number
}

/** How far ahead of now a copy's own time may be before it's treated as not Pulse's (a clock a little off) */
export const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000

const warnedFuture = new Set<string>()

/**
 * A stored "last done" time (last backup, last copy, last upload) in ms, or
 * null when there is none or it can't be believed. A time more than a day
 * ahead of now was written while the computer's clock was set ahead and has
 * since been put right. Every "has a day passed?" check would wait until that
 * wrong date came round, so every backup layer and every "backup is old"
 * warning would stop. Treated as "never" instead: the next check backs up
 * now, which also overwrites the wrong time.
 */
export function trustedPastMs(iso: string | null | undefined, now = Date.now()): number | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (isNaN(ms)) return null
  if (ms > now + FUTURE_SLACK_MS) {
    if (!warnedFuture.has(iso)) {
      warnedFuture.add(iso)
      logger.warn('backup', 'A stored backup time is in the future (the clock was ahead); treating it as never', { stored: iso })
    }
    return null
  }
  return ms
}

/** Whether `ms` (a copy's own time) is too far ahead of now to rank it as the newest */
export function isFromTheFuture(ms: number, now = Date.now()): boolean {
  return ms > now + FUTURE_SLACK_MS
}

export function fileSha256(path: string): Promise<string> {
  return new Promise<string>((res, rej) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk: string | Buffer) => hash.update(chunk))
    stream.on('end', () => res(hash.digest('hex')))
    stream.on('error', (err) => { stream.destroy(); rej(err) })
  })
}

/** The entry for a copy Pulse just wrote at `path` (named `name` in its folder) */
export async function describeOwnCopy(path: string, name: string, madeAt = new Date()): Promise<OwnCopy> {
  return { name, madeAt: madeAt.toISOString(), size: statSync(path).size, sha256: await fileSha256(path) }
}

const normPath = (p: string): string => {
  const r = resolve(p)
  return process.platform === 'win32' ? r.toLowerCase() : r
}

/** The list for `dir`, or null when what's stored is for another folder or is missing */
export function ownCopiesFor(stored: OwnCopies | null | undefined, dir: string): OwnCopy[] | null {
  if (!stored || typeof stored !== 'object' || !Array.isArray(stored.copies) || typeof stored.dir !== 'string') return null
  if (normPath(stored.dir) !== normPath(dir)) return null
  return stored.copies.filter((c): c is OwnCopy =>
    !!c && typeof c.name === 'string' && typeof c.madeAt === 'string' && !isNaN(Date.parse(c.madeAt)) &&
    typeof c.size === 'number' && typeof c.sha256 === 'string')
}

/** Still the file Pulse wrote: same size, same bytes */
async function unchanged(path: string, c: OwnCopy): Promise<boolean> {
  try {
    if (statSync(path).size !== c.size) return false
    return (await fileSha256(path)) === c.sha256
  } catch { return false }
}

export interface PruneOptions {
  dir: string
  /** Names that Pulse gives its copies in this folder */
  nameRe: RegExp
  /** What Pulse has recorded for this folder (null: nothing yet) */
  recorded: OwnCopy[] | null
  /** The copy just written, already described; always kept */
  justMade: OwnCopy
  keep: number
  /** For a folder with no list yet: this file's own made-at time if it is Pulse's (opens with this install's key), else null */
  confirm: (path: string) => Promise<string | null>
  now?: number
}

/**
 * Keep the newest `keep` of Pulse's own copies in `dir` (the one just made
 * among them) and remove the rest. Returns the list to store and what
 * happened. Never throws for a single file; anything it can't confirm stays.
 */
export async function pruneOwnCopies(opts: PruneOptions): Promise<{ copies: OwnCopy[]; report: PruneReport }> {
  const { dir, nameRe, justMade, keep } = opts
  const now = opts.now ?? Date.now()
  let names: string[] = []
  try { names = readdirSync(dir) } catch { names = [] }
  const present = new Set(names)
  const report: PruneReport = { removed: 0, leftAlone: 0, couldNotRemove: 0 }

  let list: OwnCopy[]
  if (opts.recorded) {
    list = opts.recorded.filter(c => c.name !== justMade.name && present.has(c.name))
  } else {
    // First prune in this folder: adopt the copies Pulse can show it made
    list = []
    for (const n of names) {
      if (n === justMade.name || !nameRe.test(n)) continue
      const path = join(dir, n)
      let madeAt: string | null = null
      try { madeAt = await opts.confirm(path) } catch { madeAt = null }
      if (!madeAt || isNaN(Date.parse(madeAt)) || Date.parse(madeAt) > now + FUTURE_SLACK_MS) continue
      try { list.push(await describeOwnCopy(path, n, new Date(madeAt))) } catch { /* gone, or unreadable: not adopted */ }
    }
  }
  const listed = new Set([justMade.name, ...list.map(c => c.name)])
  report.leftAlone = names.filter(n => nameRe.test(n) && !listed.has(n)).length

  // Newest first by Pulse's own time; the one just made is kept whatever the clock says.
  // Copies dated ahead of now (made while the clock was ahead) rank after every
  // current one, or they would fill every kept place and push out each new copy
  const ahead = (c: OwnCopy): number => Number(isFromTheFuture(Date.parse(c.madeAt), now))
  list.sort((a, b) => ahead(a) - ahead(b) || Date.parse(b.madeAt) - Date.parse(a.madeAt))
  const kept = list.slice(0, Math.max(0, Math.max(1, keep) - 1))
  const stillThere: OwnCopy[] = []
  for (const old of list.slice(kept.length)) {
    const path = join(dir, old.name)
    if (!(await unchanged(path, old))) {
      // Someone replaced or changed it: not Pulse's file any more, so it stays, unlisted
      report.leftAlone++
      continue
    }
    try { unlinkSync(path); report.removed++ } catch (err) {
      report.couldNotRemove++
      stillThere.push(old)
      logger.warn('backup', 'Could not remove an old copy', err)
    }
  }
  if (report.leftAlone) logger.warn('backup', `Left ${report.leftAlone} file(s) named like Pulse's copies alone: Pulse didn't make them here`)
  return { copies: [justMade, ...kept, ...stillThere], report }
}
