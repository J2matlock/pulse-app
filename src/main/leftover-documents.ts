/**
 * leftover-documents.ts — files attached as documents in Pulse 1.x.
 *
 * Pulse 1.1.6 up to the last 1.x release kept attached documents as plain
 * copies under <data folder>/pulse-files/documents/<record id>_<name>/. The
 * feature was removed (migration 031 dropped its table), but nothing removed
 * the files, so on a computer that used it they are still there, readable by
 * anyone with the disk and not encrypted like everything else (security
 * sweep M2). Nothing here deletes them on its own: Settings → Security says
 * they are there, where, and offers to show or remove them, and "Erase
 * everything" removes them with the rest.
 */
import { lstatSync, readdirSync, rmSync, existsSync } from 'fs'
import { join } from 'path'
import { getPortableDataDir } from './database'

/** The folder 1.x wrote */
export function legacyFilesDir(dataDir = getPortableDataDir()): string {
  return join(dataDir, 'pulse-files')
}

export function leftoverDocumentsDir(dataDir = getPortableDataDir()): string {
  return join(legacyFilesDir(dataDir), 'documents')
}

/** Counting stops here: past it the notice just says "more than" */
const COUNT_LIMIT = 10_000

/** Files under `dir`, not following links, up to COUNT_LIMIT */
function countFiles(dir: string, limit = COUNT_LIMIT): number {
  let n = 0
  const walk = (d: string, depth: number): void => {
    if (n >= limit || depth > 8) return
    let names: string[] = []
    try { names = readdirSync(d) } catch { return }
    for (const name of names) {
      if (n >= limit) return
      const p = join(d, name)
      let st
      try { st = lstatSync(p) } catch { continue }
      if (st.isDirectory()) walk(p, depth + 1)
      else n++
    }
  }
  walk(dir, 0)
  return n
}

export interface LeftoverDocuments {
  /** Where they are */
  dir: string
  /** How many files (at most COUNT_LIMIT) */
  count: number
  /** There may be more than `count` */
  more: boolean
}

/** The old documents folder when it holds any files, else null */
export function findLeftoverDocuments(dataDir = getPortableDataDir()): LeftoverDocuments | null {
  const dir = leftoverDocumentsDir(dataDir)
  if (!existsSync(dir)) return null
  const count = countFiles(dir)
  return count > 0 ? { dir, count, more: count >= COUNT_LIMIT } : null
}

/**
 * Remove the old documents for good (they can't be brought back), and the
 * pulse-files folder too once nothing else is in it. Throws if they couldn't
 * all be removed.
 */
export function removeLeftoverDocuments(dataDir = getPortableDataDir()): void {
  rmSync(leftoverDocumentsDir(dataDir), { recursive: true, force: true })
  const parent = legacyFilesDir(dataDir)
  try { if (readdirSync(parent).length === 0) rmSync(parent, { recursive: true, force: true }) } catch { /* already gone */ }
  if (existsSync(leftoverDocumentsDir(dataDir))) throw new Error('Some of the old documents could not be removed')
}
