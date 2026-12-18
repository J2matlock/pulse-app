/**
 * ipc-file-assoc.ts — FILE_ASSOC_* IPC handlers
 * .pulse file association: pending import, register/unregister, status check.
 */

import { BrowserWindow } from 'electron'
import { z } from 'zod'
import { IPC } from '../../shared/ipc-channels'
import { ok, fail } from './ipc-utils'
import { handlersFor, schemaArg, textArg } from './ipc-define'
import { getDb } from '../database'
import { getPendingImport, pendingImportId, clearPendingImport, handleFileOpen, registerPulseFileType, unregisterPulseFileType, isPulseFileTypeRegistered } from '../file-association'
import { parsePulseFile, readPulseKind } from '../templates'
import { loadStarter, StarterError } from '../starters'
import { summarizeStarter } from '../../shared/starters/schema'
import { registerStarterFile } from './ipc-starters'

const define = handlersFor('ipc-file-assoc')

function isDatabaseOpen(): boolean {
  try {
    const d = getDb()
    return !!d && (d as { open?: boolean }).open !== false
  } catch {
    return false
  }
}

export function registerFileAssocHandlers(): void {
  define(IPC.FILE_ASSOC_GET_PENDING, [], async () => {
    if (!isDatabaseOpen()) return ok(null)
    const filePath = getPendingImport()
    const db = getDb()
    const requestId = pendingImportId(db)
    if (!filePath || !requestId) return ok(null)
    // A lock or a second double-click can happen while a file is read. Leave
    // the pending path for the next request, even when the old read failed.
    const current = () => db.open && getDb() === db && pendingImportId(db) === requestId
    try {
      // A workspace template opens in the template dialog, not the single-list import
      const kind = await readPulseKind(filePath)
      if (!current()) return ok(null)
      if (kind === 'workspace') {
        const starter = loadStarter({ filePath })
        return ok({ requestId, filePath: '', preview: null, workspace: { source: { fileToken: registerStarterFile(filePath, starter) }, summary: summarizeStarter(starter) } })
      }
      const { preview } = await parsePulseFile(filePath)
      return current() ? ok({ requestId, filePath, preview }) : ok(null)
    } catch (err) {
      if (!current()) return ok(null)
      clearPendingImport()
      return fail(err instanceof StarterError ? err.message : "We couldn't open that template file.")
    }
  })

  define(IPC.FILE_ASSOC_CLEAR_PENDING, [schemaArg(z.uuid(), 'Open the template file again.')], requestId => {
    // A newer association may have arrived before the window heard about it.
    if (!isDatabaseOpen() || pendingImportId(getDb()) !== requestId) return ok(false)
    clearPendingImport()
    return ok(true)
  })

  // Accept a .pulse file dragged onto the window: the path comes from the window, so it
  // must pass assertSafePath on its own (it isn't remembered as the person's choice)
  define(IPC.FILE_ASSOC_OPEN_DROPPED, [
    textArg('Invalid file path', { min: 1, max: 1024 }),
  ], (filePath) => {
    if (!handleFileOpen(filePath, undefined, { fromOs: false })) {
      return fail("We couldn't open that file. Drop a Pulse setup file whose name ends in .pulse.")
    }
    const dbOpen = isDatabaseOpen()
    if (dbOpen) {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send(IPC.FILE_ASSOC_PENDING_ARRIVED)
      }
    }
    return ok({ staged: true as const, dbOpen })
  })

  // Not gated: an OS setting outside the database (see enforceWritable)
  define(IPC.FILE_ASSOC_REGISTER, [z.boolean('Invalid setting').default(true)], (register) => {
    if (process.platform !== 'win32') return fail('Opening .pulse files with a double-click can only be set up on Windows.')
    if (register) registerPulseFileType()
    else unregisterPulseFileType()
    return ok(true)
  })

  define(IPC.FILE_ASSOC_IS_REGISTERED, [], () => {
    if (process.platform !== 'win32') return ok(false)
    return ok(isPulseFileTypeRegistered())
  })
}
