/**
 * dbOpen.ts — what went wrong when the password was right but the data
 * couldn't be opened, shared by the main process and the lock screen (AUDIT-003).
 */

/**
 * - missing: a workspace already exists but its database is missing or empty
 * - key-switch: the password change was interrupted and another password may open the data
 * - credential-write: the saved sign-in could not be updated
 * - busy, full, read-only, storage: retry once the folder and drive are usable
 * - newer: saved by a newer Pulse than this one
 * - safety-copy: the local copy of the old data could not be written, so no upgrade ran
 * - migration: an update to how the data is stored didn't finish
 * - unreadable: the data file couldn't be read (damaged, leftover recovery files or wrong key)
 */
const KINDS = [
  'missing', 'key-switch', 'credential-write', 'busy', 'full', 'read-only', 'storage',
  'newer', 'safety-copy', 'migration', 'unreadable',
] as const
export type DbOpenFailureKind = typeof KINDS[number]

const PREFIX = 'DB_OPEN_FAILED:'

/** Disk space and version issues need a retry, never permission to replace readable data. */
export function mayRestoreAfterOpenFailure(kind: DbOpenFailureKind): boolean {
  return kind === 'missing' || kind === 'unreadable' || kind === 'migration'
}

/** The IPC error string for an open failure (like READ_ONLY, a code the renderer turns into words) */
export function dbOpenFailedCode(kind: DbOpenFailureKind): string {
  return `${PREFIX}${kind}`
}

/** The kind of open failure an IPC error string stands for, or null for any other error */
export function parseDbOpenFailure(error: string | null | undefined): DbOpenFailureKind | null {
  if (typeof error !== 'string' || !error.startsWith(PREFIX)) return null
  const kind = error.slice(PREFIX.length)
  return (KINDS as readonly string[]).includes(kind) ? kind as DbOpenFailureKind : null
}

/**
 * One paragraph for a form or toast that got an open-failure code (a restore or
 * first-time setup whose data then wouldn't open, F-031). The lock screen has
 * its own fuller page for the same kinds.
 */
export function dbOpenFailureText(kind: DbOpenFailureKind, productName: string): string {
  switch (kind) {
    case 'missing': return `${productName} couldn't find your usual data file or the file was empty. Check that your drive is connected and your whole data folder is in place, then try again. No new workspace was created.`
    case 'key-switch': return `A password change was interrupted. If you just tried your old password, try the new one. If you used the new one, try the old one. Keep your whole data folder and ask for help if neither works.`
    case 'credential-write': return `${productName} couldn't save your sign-in information. Check that the drive has free space and that you can save files in the data folder, then try again.`
    case 'busy': return `Another program may be using your data file. Close any other copies of ${productName}, wait a moment, then try again.`
    case 'full': return `There isn't enough space to open your data. Free up space on the drive that holds your ${productName} data, then try again. Keep your whole data folder, including the backups inside it.`
    case 'read-only': return `${productName} needs permission to read and save files in the data folder. Check that the drive and folder allow changes, then try again. If you need help, ask whoever manages this computer.`
    case 'storage': return `${productName} couldn't reach your data. Check that the drive is connected and that you can open and save files in the data folder, then try again. If this keeps happening, leave the folder in place and ask for help.`
    case 'newer': return `That data was last saved by a newer version of ${productName} than this one. Install the newest version of ${productName}, then sign in again. Nothing has been changed.`
    case 'safety-copy': return `${productName} couldn't save a safety copy, so the update to your data hasn't started. Check that the drive has enough free space and that you can save files in the data folder. Then try again.`
    case 'migration': return `${productName} was updating how the data is stored, and the update didn't finish. Keep your data folder. Restart your computer and sign in again. If it happens again, ask for help before restoring a different backup file.`
    case 'unreadable': return `${productName} couldn't read the data file. It may be damaged, or another program may be using it. Restart your computer and sign in again; if that doesn't help, restore a different backup file.`
  }
}

/**
 * The native error box when Pulse can't start (AUDIT-059). Plain words and a
 * next step; the technical detail goes to the log only.
 */
export function startupFailureText(productName: string): { title: string; message: string } {
  return {
    title: `${productName} couldn't start`,
    message:
      `${productName} couldn't open your data, so it will close now. Your data hasn't been deleted.\n\n` +
      `Restart your computer and open ${productName} again. If this keeps happening, check that the drive ` +
      `${productName} is on still has free space, then contact whoever supports ${productName} for you.`,
  }
}
