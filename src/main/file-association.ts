import { existsSync } from 'fs'
import { extname, resolve } from 'path'
import { execFileSync } from 'child_process'
import { PRODUCT_NAME } from '../shared/constants'
import { assertSafePath, rememberUserChosenPaths } from './ipc/ipc-utils'

// ── Pending import state ─────────────────────────────────────────────────────

let pendingPulseImport: string | null = null

/**
 * Scan argv for a .pulse file path.
 * The OS passes the file path as the last non-flag argument when launching
 * the app via file association.
 */
export function extractPulseFileFromArgv(argv: string[]): string | null {
  for (let i = argv.length - 1; i >= 0; i--) {
    const arg = argv[i]!
    if (arg.startsWith('-')) continue
    if (extname(arg).toLowerCase() === '.pulse') return arg
  }
  return null
}

/**
 * Validate and store a file path as a pending .pulse import.
 * Returns true if the path was accepted.
 *
 * `fromOs` (the default): the operating system handed Pulse the file (a
 * double-click, "Open with", the command line), which is the person's own
 * choice, so it counts as user-chosen like a pick in Pulse's dialogs. A path
 * the window sends (a file dropped on it) is checked as it is and remembers
 * nothing, so it can't vouch for itself.
 */
export function handleFileOpen(filePath: string, baseDir?: string, opts: { fromOs?: boolean } = {}): boolean {
  if (!filePath || filePath.includes('\0')) return false
  const resolved = baseDir ? resolve(baseDir, filePath) : resolve(filePath)
  if (extname(resolved).toLowerCase() !== '.pulse') return false
  if (!existsSync(resolved)) return false
  try {
    if (opts.fromOs !== false) rememberUserChosenPaths([resolved])
    assertSafePath(resolved)
  } catch {
    return false
  }
  pendingPulseImport = resolved
  return true
}

/** Renderer calls this to check for a pending file-open request. */
export function getPendingImport(): string | null {
  return pendingPulseImport
}

/** Renderer calls this after handling the import preview. */
export function clearPendingImport(): void {
  pendingPulseImport = null
}

// ── Windows portable: registry-based file type association ───────────────────

function pulseExePath(): string {
  return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath
}

export function registerPulseFileType(): void {
  if (process.platform !== 'win32') return
  const exePath = pulseExePath()
  // Use execFileSync with argument arrays — no shell interpolation, no injection risk
  execFileSync('reg', ['add', 'HKCU\\Software\\Classes\\.pulse', '/ve', '/d', 'PulseTemplate', '/f'], { windowsHide: true })
  execFileSync('reg', ['add', 'HKCU\\Software\\Classes\\PulseTemplate', '/ve', '/d', `${PRODUCT_NAME} Template`, '/f'], { windowsHide: true })
  execFileSync('reg', ['add', 'HKCU\\Software\\Classes\\PulseTemplate\\DefaultIcon', '/ve', '/d', `${exePath},0`, '/f'], { windowsHide: true })
  execFileSync('reg', ['add', 'HKCU\\Software\\Classes\\PulseTemplate\\shell\\open\\command', '/ve', '/d', `"${exePath}" "%1"`, '/f'], { windowsHide: true })
}

export function unregisterPulseFileType(): void {
  if (process.platform !== 'win32') return
  try {
    execFileSync('reg', ['delete', 'HKCU\\Software\\Classes\\.pulse', '/f'], { windowsHide: true, stdio: 'ignore' })
    execFileSync('reg', ['delete', 'HKCU\\Software\\Classes\\PulseTemplate', '/f'], { windowsHide: true, stdio: 'ignore' })
  } catch {
    // Keys may not exist — that's fine
  }
}

function hasPulseProgId(): boolean {
  if (process.platform !== 'win32') return false
  try {
    const result = execFileSync('reg', ['query', 'HKCU\\Software\\Classes\\.pulse', '/ve'], { encoding: 'utf8', windowsHide: true })
    return result.includes('PulseTemplate')
  } catch {
    return false
  }
}

function commandMatchesCurrentExe(): boolean {
  try {
    const cmd = execFileSync('reg', ['query', 'HKCU\\Software\\Classes\\PulseTemplate\\shell\\open\\command', '/ve'], { encoding: 'utf8', windowsHide: true })
    return cmd.toLowerCase().includes(pulseExePath().toLowerCase())
  } catch {
    return false
  }
}

export function isPulseFileTypeRegistered(): boolean {
  return hasPulseProgId() && commandMatchesCurrentExe()
}

export function hasStalePulseFileTypeRegistration(): boolean {
  return hasPulseProgId() && !commandMatchesCurrentExe()
}
