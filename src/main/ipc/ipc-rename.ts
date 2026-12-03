/**
 * ipc-rename.ts: renames that follow (rename-follow.ts). After a rename that
 * changed or left something, its notice goes to every window; "Fix them"
 * comes back with the notice's token.
 */
import { BrowserWindow } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import { ok } from './ipc-utils'
import { handlersFor, textArg } from './ipc-define'
import { fixLeftBehind, setRenameNoticeSink } from '../rename-follow'

const define = handlersFor('ipc-rename')

export function registerRenameHandlers(): void {
  setRenameNoticeSink(notice => {
    BrowserWindow.getAllWindows().forEach(w => { if (!w.isDestroyed()) w.webContents.send(IPC.RENAME_FOLLOWED, notice) })
  })
  define(IPC.RENAME_FIX, [textArg('Invalid ID', { min: 1, max: 100 })], (token) => ok({ fixed: fixLeftBehind(token) }), { write: true })
}
