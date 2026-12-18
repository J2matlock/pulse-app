/** Private temporary files beside the destination keep publication to one rename. */
import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, openSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { open, unlink } from 'fs/promises'
import { dirname, join } from 'path'
import { assertExportTarget, fileSessionGuard, logNonFatal } from './ipc/ipc-utils'
import { PRIVATE_FILE_MODE } from './private-files'

function temporaryPath(dest: string): string {
  assertExportTarget(dest)
  return join(dirname(dest), `.pulse-export-${randomUUID()}.tmp`)
}

// Open outside the cleanup block so even a collision never unlinks someone else's file.
// Sync the handle that received the bytes before publishing the finished file.
export function atomicWriteFileSync(dest: string, data: Buffer | string, encoding?: BufferEncoding): void {
  const tmp = temporaryPath(dest)
  const fd = openSync(tmp, 'wx', PRIVATE_FILE_MODE)
  try {
    try {
      writeFileSync(fd, data, encoding)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(tmp, dest)
  } catch (err) {
    try { unlinkSync(tmp) } catch (cleanupErr) { logNonFatal('export', 'remove unfinished export', cleanupErr) }
    throw err
  }
}

export async function atomicWriteFileAsync(dest: string, data: Buffer | string, encoding?: BufferEncoding): Promise<void> {
  const tmp = temporaryPath(dest)
  const stillCurrent = fileSessionGuard()
  const file = await open(tmp, 'wx', PRIVATE_FILE_MODE)
  try {
    try {
      await file.writeFile(data, encoding)
      await file.sync()
    } finally {
      await file.close()
    }
    // A lock or restore may have happened during the write. Publish in the
    // same turn as the check so a stale export cannot replace the chosen file.
    if (!stillCurrent()) throw new Error('Pulse closed your data before it could save the file. Try again.')
    renameSync(tmp, dest)
  } catch (err) {
    try { await unlink(tmp) } catch (cleanupErr) { logNonFatal('export', 'remove unfinished export', cleanupErr) }
    throw err
  }
}
