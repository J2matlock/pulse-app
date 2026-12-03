/**
 * ipc-help.ts: what the "How do I…?" help box reads from main, and the help
 * notes written in it. Its template tips (and those notes) are listed by
 * TEMPLATE_TIPS_LIST, registered with the other template channels in
 * ipc-starters.ts.
 */
import { z } from 'zod'
import { IPC } from '../../shared/ipc-channels'
import { helpTipSchema } from '../../shared/starters/helpTips'
import { ok } from './ipc-utils'
import { handlersFor, idArg, schemaArg } from './ipc-define'
import { setupSummary } from '../help-setup'
import { deleteHelpNote, restoreHelpNote, saveHelpNote } from '../template-tips'

const define = handlersFor('ipc-help')

const deletedSchema = z.object({
  tip: helpTipSchema.extend({ id: z.number().int().positive().optional(), own: z.boolean().optional() }),
  templateId: z.string().regex(/^$|^[a-z0-9][a-z0-9-]{0,39}$/),
  position: z.number().int().min(0).max(100_000),
}).strict()

export function registerHelpHandlers(): void {
  define(IPC.HELP_SETUP_SUMMARY, [], () => ok(setupSummary()))
  // The note itself is checked in saveHelpNote, which says what is wrong with it in plain words
  define(IPC.HELP_NOTE_SAVE, [
    schemaArg(z.number().int().positive().nullable(), 'Invalid ID'),
    schemaArg(z.record(z.string(), z.unknown()), 'Invalid help note'),
  ], (id, note) => ok(saveHelpNote(id, note)), { write: true })
  define(IPC.HELP_NOTE_DELETE, [idArg()], id => ok(deleteHelpNote(id)), { write: true })
  define(IPC.HELP_NOTE_RESTORE, [schemaArg(deletedSchema, 'Invalid help note')],
    deleted => ok(restoreHelpNote(deleted)), { write: true })
}
