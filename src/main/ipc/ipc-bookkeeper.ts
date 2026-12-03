/**
 * "Export for your bookkeeper…" (bookkeeper-export.ts): the dialog's
 * options, the preview, the file through the save dialog, and saved matches.
 */
import { IPC } from '../../shared/ipc-channels'
import { ok, fail, assertSafePath, pickSavePath } from './ipc-utils'
import { handlersFor, idArg, schemaArg, textArg } from './ipc-define'
import {
  BookkeeperError, bookkeeperBytes, bookkeeperOptions, buildBookkeeperFile, deletePreset, previewOf, savePreset,
} from '../bookkeeper-export'
import { atomicWriteFileAsync } from '../export-shared'
import { listFileBase } from './ipc-export'
import { getDb } from '../database'
import { localDateString } from '../../shared/dates'
import { bookkeeperPresetSchema, bookkeeperSpecSchema, PRESET_NAME_MAX, type BookkeeperDestination } from '../../shared/bookkeeper'

const define = handlersFor('ipc-bookkeeper')

/** Short file-name words for each destination */
const FILE_WORD: Record<BookkeeperDestination, string> = {
  qbo_bank_3: 'quickbooks-bank', qbo_bank_4: 'quickbooks-bank', qbo_invoices: 'quickbooks-invoices', plain: 'for-accountant',
}

function domain<T>(run: () => T): T | ReturnType<typeof fail> {
  try { return run() } catch (err) { if (err instanceof BookkeeperError) return fail(err.message); throw err }
}

export function registerBookkeeperHandlers(): void {
  define(IPC.BOOKKEEPER_OPTIONS, [idArg()], (gridId) => domain(() => ok(bookkeeperOptions(gridId))))

  define(IPC.BOOKKEEPER_PREVIEW, [idArg(), schemaArg(bookkeeperSpecSchema, 'Invalid export settings')], (gridId, spec) =>
    ok(previewOf(buildBookkeeperFile(gridId, spec))))

  define(IPC.BOOKKEEPER_EXPORT, [idArg(), schemaArg(bookkeeperSpecSchema, 'Invalid export settings')], async (gridId, spec) => {
    const file = buildBookkeeperFile(gridId, spec)
    if (file.refusals.length) return fail(file.refusals[0]!)
    const grid = getDb().prepare('SELECT name FROM grids WHERE id = ?').get(gridId) as { name: string } | undefined
    const base = listFileBase(grid?.name ?? '') || 'list'
    const filePath = await pickSavePath({
      title: 'Save the file for your bookkeeper',
      defaultPath: `${base}-${FILE_WORD[spec.destination]}-${localDateString()}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    })
    if (!filePath) return ok(null)
    assertSafePath(filePath)
    await atomicWriteFileAsync(filePath, bookkeeperBytes(file))
    return ok({ filePath, count: file.count })
  })

  define(IPC.BOOKKEEPER_PRESET_SAVE, [idArg(), schemaArg(bookkeeperPresetSchema, 'Invalid export settings')], (gridId, preset) =>
    domain(() => ok(savePreset(gridId, preset))), { write: true })

  define(IPC.BOOKKEEPER_PRESET_DELETE, [idArg(), textArg('Invalid name', { min: 1, max: PRESET_NAME_MAX })], (gridId, name) =>
    ok(deletePreset(gridId, name)), { write: true })
}
