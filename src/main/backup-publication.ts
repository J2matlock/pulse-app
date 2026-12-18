/** Publish an already flushed archive when Pulse supplied the filename ending. */
import { closeSync, fstatSync, linkSync, lstatSync, openSync, renameSync, unlinkSync } from 'fs'
import { logNonFatal } from './ipc/ipc-utils'
import { PRIVATE_FILE_MODE } from './private-files'

// The Save dialog can authorize a replacement only at the exact name it returned.
// Use one operation to claim the added name and make the finished bytes visible.
export function publishNewBackup(temporary: string, finalPath: string): void {
  try {
    try {
      linkSync(temporary, finalPath)
    } catch (err) {
      // FAT and some network drives cannot create hard links. Reserve the name
      // exclusively on those drives without making an extra copy of a large ZIP.
      const code = (err as NodeJS.ErrnoException).code
      if (!code || !['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EINVAL'].includes(code)) throw err
      reserveAndRename(temporary, finalPath)
      return
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    throw Object.assign(new Error('A file with that name and the .pulse-backup ending already exists. Choose another name.'), { code: 'PULSE_BACKUP_EXISTS' })
  }
  // The finished backup is usable even if a scanner has the temporary name open.
  try { unlinkSync(temporary) } catch (err) { logNonFatal('backup', 'remove temporary link', err) }
}

function reserveAndRename(temporary: string, finalPath: string): void {
  const fd = openSync(finalPath, 'wx', PRIVATE_FILE_MODE)
  const reserved = (() => {
    try { return fstatSync(fd, { bigint: true }) }
    finally { closeSync(fd) }
  })()
  try {
    renameSync(temporary, finalPath)
  } catch (err) {
    // Leave alone anything that has replaced or written to the reservation.
    try {
      const current = lstatSync(finalPath, { bigint: true, throwIfNoEntry: false })
      if (current?.dev === reserved.dev && current.ino === reserved.ino && current.size === 0n) unlinkSync(finalPath)
    } catch (cleanupErr) { logNonFatal('backup', 'remove empty backup reservation', cleanupErr) }
    throw err
  }
}
