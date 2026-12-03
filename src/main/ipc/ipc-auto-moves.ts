/**
 * ipc-auto-moves.ts — records that move along their board by themselves (PLAN 6b-3).
 */
import { BrowserWindow } from 'electron'
import { z } from 'zod'
import { IPC } from '../../shared/ipc-channels'
import { ok, fail, notifyCaseLogChanged } from './ipc-utils'
import { handlersFor, idArg, idListArg, onWriteDone, schemaArg } from './ipc-define'
import { invalidateColumnCache } from './ipc-cell'
import { StageError } from '../stages'
import { runAutoMovesNow, recentAutoMoves, markAutoMovesSeen, undoAutoMoves, setColumnAutoMoves, startAutoMoves, scheduleAutoMoves, type AutoMovesRun } from '../auto-moves'
import { autoMovesSchema } from '../../shared/autoMoves'

const define = handlersFor('ipc-auto-moves')

/** Tell the windows, so the list, the board and the dashboard show where records are now */
function announce(run: AutoMovesRun): void {
  for (const rowId of run.rowIds) notifyCaseLogChanged(rowId)
  BrowserWindow.getAllWindows().forEach(win => {
    if (!win.isDestroyed()) win.webContents.send(IPC.AUTO_MOVES_HAPPENED, run)
  })
}

export function registerAutoMoveHandlers(): void {
  startAutoMoves(announce)
  // A moment after any change is saved: a date, a figure or a link may have moved something
  onWriteDone(channel => { if (!channel.startsWith('auto-moves:')) scheduleAutoMoves() })

  define(IPC.AUTO_MOVES_RUN, [], () => ok(runAutoMovesNow()), { write: true })

  define(IPC.AUTO_MOVES_RECENT, [], () => ok(recentAutoMoves()))

  define(IPC.AUTO_MOVES_SEEN, [idArg()], (upToId) => { markAutoMovesSeen(upToId); return ok(true as const) }, { write: true })

  define(IPC.AUTO_MOVES_UNDO, [idListArg('Invalid request', 'Invalid request', { min: 1, max: 2000 })], (ids) => {
    const res = undoAutoMoves(ids)
    for (const rowId of new Set(res.undone)) notifyCaseLogChanged(rowId)
    return ok(res)
  }, { write: true })

  define(IPC.AUTO_MOVES_SET_FOR_COLUMN, [idArg(), schemaArg(autoMovesSchema, 'Invalid request')], (columnId, moves) => {
    try {
      const changed = setColumnAutoMoves(columnId, moves as z.infer<typeof autoMovesSchema>)
      for (const id of changed) invalidateColumnCache(id)
      return ok(changed)
    } catch (err) {
      if (err instanceof StageError) return fail(err.message)
      throw err
    }
  }, { write: true })
}
