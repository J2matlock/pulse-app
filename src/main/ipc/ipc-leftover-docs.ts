/**
 * ipc-leftover-docs.ts — the documents Pulse 1.x left on disk, unencrypted
 * (leftover-documents.ts): how many and where, show the folder, remove them.
 * The window never names a path; main works out the folder itself.
 */
import { shell } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import { ok, fail, logNonFatal } from './ipc-utils'
import { handlersFor } from './ipc-define'
import { findLeftoverDocuments, removeLeftoverDocuments } from '../leftover-documents'
import { logger } from '../logger'

const define = handlersFor('ipc-leftover-docs')

export function registerLeftoverDocsHandlers(): void {
  define(IPC.LEFTOVER_DOCS_STATUS, [], () => ok(findLeftoverDocuments()))

  define(IPC.LEFTOVER_DOCS_SHOW, [], async () => {
    const found = findLeftoverDocuments()
    if (!found) return fail("Those files aren't there any more.")
    const error = await shell.openPath(found.dir)
    if (error) {
      logNonFatal('ipc-leftover-docs', 'open the old documents folder', error)
      return fail("Pulse couldn't open the folder. You'll find it at the place shown.")
    }
    return ok(true)
  })

  define(IPC.LEFTOVER_DOCS_REMOVE, [], () => {
    try {
      removeLeftoverDocuments()
    } catch (err) {
      logNonFatal('ipc-leftover-docs', 'remove the old documents', err)
      return fail("Pulse couldn't remove all of the old files. Close any program that has one open, then try again.")
    }
    logger.info('ipc-leftover-docs', 'Removed the documents left by Pulse 1.x')
    return ok(true)
  }, { write: true })
}
