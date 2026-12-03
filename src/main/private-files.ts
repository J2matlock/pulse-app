/**
 * private-files.ts — owner-only modes for everything Pulse keeps in its data
 * folder outside the encrypted database: the credential file (password hash,
 * salts, wrapped keys), prefs, backup settings and status.
 *
 * electron-store's `conf` writes its JSON files with mode 0o666 by default and
 * chmods them explicitly (so the umask doesn't help), which made the credential
 * file world-readable and world-writable after the first write: another local
 * account could read the wrapped keys or empty the file and lock the owner out.
 */
import { chmodSync, existsSync, mkdirSync } from 'fs'
import { execFileSync } from 'child_process'
import { resolve } from 'path'

export const PRIVATE_FILE_MODE = 0o600
export const PRIVATE_DIR_MODE = 0o700

const tightenedWinDirs = new Set<string>()
let userSid: string | null | undefined

/** The SID in `whoami /user /fo csv /nh` output (`"pc\name","S-1-5-21-…"`), or null */
export function parseWhoamiSid(output: string): string | null {
  const fields = [...output.matchAll(/"([^"]*)"/g)].map(m => m[1] ?? '')
  const sid = fields[fields.length - 1] ?? ''
  return /^S-1-\d+(-\d+)+$/.test(sid) ? sid : null
}

/**
 * icacls arguments that leave the folder to SYSTEM, Administrators and the
 * signed-in person, named by SID (`*S-1-…`, icacls's numeric form): a bare user
 * name can resolve to a same-named local account on a domain PC and lock the
 * person out. Null (change nothing, keep inheritance) when the SID isn't known.
 */
export function privateDirAclArgs(dir: string, sid: string | null): string[] | null {
  if (!sid) return null
  return [dir, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', `*${sid}:(OI)(CI)F`]
}

/** The signed-in person's SID, read once from their own process token via whoami */
function currentUserSid(): string | null {
  if (userSid !== undefined) return userSid
  try {
    userSid = parseWhoamiSid(execFileSync('whoami', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }))
  } catch {
    userSid = null
  }
  return userSid
}

/** Create the folder owner-only, and tighten one an older version created with default modes. */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE })
  if (process.platform === 'win32') {
    if (process.env.VITEST) return
    const resolved = resolve(dir).toLowerCase()
    if (tightenedWinDirs.has(resolved)) return
    tightenedWinDirs.add(resolved)
    const args = privateDirAclArgs(dir, currentUserSid())
    if (!args) return
    try {
      execFileSync('icacls', args, { windowsHide: true, stdio: 'ignore' })
    } catch {
      // Best-effort on non-NTFS drives (e.g. FAT32/exFAT USB drives)
    }
    return
  }
  // Fails harmlessly on file systems without modes (FAT/exFAT USB drives)
  try { chmodSync(dir, PRIVATE_DIR_MODE) } catch { /* no POSIX modes here */ }
}

/** Make an existing file owner-only. No-op on Windows or when the file isn't there. */
export function makeFilePrivate(path: string | undefined): void {
  if (!path || process.platform === 'win32') return
  try { if (existsSync(path)) chmodSync(path, PRIVATE_FILE_MODE) } catch { /* no POSIX modes here */ }
}

/** Options for every electron-store in Pulse: write its file owner-only. */
export function privateStoreOptions(name: string, cwd: string): { name: string; cwd: string; configFileMode: number } {
  return { name, cwd, configFileMode: PRIVATE_FILE_MODE }
}

/**
 * Tighten a just-opened store's file, in case an older version left it with
 * default modes (conf only rewrites the file when something changes).
 */
export function tightenStore<S extends { readonly path?: string }>(store: S): S {
  makeFilePrivate(store.path)
  return store
}
