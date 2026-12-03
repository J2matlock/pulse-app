/**
 * Tables of linked records in letters ({{table: … }}): what the letter
 * editor's table dialog needs (letter-table.ts does the work).
 */
import { z } from 'zod'
import { IPC } from '../../shared/ipc-channels'
import { ok } from './ipc-utils'
import { handlersFor, idArg, schemaArg, textArg } from './ipc-define'
import { previewTable, tableContext } from '../letter-table'
import { localDateString } from '../../shared/dates'
import { TABLE_MAX_LENGTH } from '../../shared/letterTable'

const define = handlersFor('ipc-letter-table')

export function registerLetterTableHandlers(): void {
  define(IPC.LETTER_TABLE_OPTIONS, [idArg()], (gridId) => ok(tableContext(gridId).scope))

  define(IPC.LETTER_TABLE_PREVIEW, [
    idArg(),
    textArg('Invalid placeholder', { min: 1, max: TABLE_MAX_LENGTH + 20 }),
    schemaArg(z.number().int().positive().nullable(), 'Invalid ID'),
  ], (gridId, placeholder, rowId) => {
    const key = placeholder.trim().replace(/^\{\{\s*/, '').replace(/\s*\}\}$/, '')
    return ok(previewTable(gridId, key, rowId, localDateString()))
  })
}
