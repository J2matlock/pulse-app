/**
 * ipc-links.ts — link types and record links (generalization W04 §6).
 */
import { BrowserWindow } from 'electron'
import { z } from 'zod'
import { IPC } from '../../shared/ipc-channels'
import { CARDINALITIES, type LinkChange, type LinkTypeInput } from '../../shared/links'
import { ok, fail, validId, notifyCaseLogChanged } from './ipc-utils'
import { handlersFor, idArg, textArg } from './ipc-define'
import { gridForRead, gridUnavailable } from './grid-read'
import { LinkError, listLinkTypes, saveLinkType, deleteLinkType, countLinks, getLinksForRow, addLink, removeLink, searchLinkTargets, linkValuesForGrid, createLinkedRecord, getLinkType, setupLink, linksThatWontFit, linkCountsForGrid, putBackLinks } from '../links'
import { replayStore } from './replay'
import { carryChanged } from '../carry-hooks'
import { withoutCarrySync } from '../form-carry'
import { restoreRecord, trashRecord } from '../record-trash'
import { getDb, invalidateGridStmtCache } from '../database'
import { followRenames, type Renamed } from '../rename-follow'

function action<T>(fn: () => T) {
  try { return ok(fn()) } catch (err) {
    if (err instanceof LinkError) return fail(err.message)
    throw err
  }
}

function announce(change: LinkChange): void {
  if (change.rowIds.length === 0) return
  BrowserWindow.getAllWindows().forEach(w => { if (!w.isDestroyed()) w.webContents.send(IPC.RECORD_LINKS_CHANGED, change.rowIds) })
  if (change.sysLogIds.length) for (const id of change.rowIds) notifyCaseLogChanged(id)
}

const replays = replayStore<{ change: LinkChange; createdId?: number }>()

function keepChange(change: LinkChange, createdId?: number): void {
  if (!change.added && !change.removed.length) return
  change.undoToken = replays.keep({ change, createdId })
  announce(change)
}

/** Remove only the links from this step and refuse to displace newer ones.
 * A prior link can belong to a record now in the Trash. putBackLinks restores
 * that relationship without bringing the record itself out of the Trash. */
function replayLink(token: string, direction: 'undo' | 'redo'): LinkChange {
  const redo = direction === 'redo'
  const stale = 'These links have changed. Check them before trying again.'
  const result = replays.run(token, direction, ({ change, createdId }) => {
    const added = change.added ? [change.added] : []
    if (createdId && redo && !restoreRecord(createdId)) throw new LinkError(stale)
    withoutCarrySync(() => {
      for (const r of redo ? change.removed : added) {
        if (!removeLink(r.typeId, r.fromRowId, r.toRowId, { quiet: true }).removed.length) throw new LinkError(stale)
      }
      const put = redo ? added : change.removed
      if (putBackLinks(put) !== put.length) throw new LinkError(stale)
    })
    carryChanged(change.rowIds, { kind: 'link' })
    if (createdId && !redo && !trashRecord(createdId)) throw new LinkError(stale)
    const notes = getDb().prepare(redo
      ? "UPDATE case_log SET voided_at = NULL, voided_reason = NULL WHERE id = ? AND voided_reason = 'Undone action'"
      : "UPDATE case_log SET voided_at = datetime('now'), voided_reason = 'Undone action' WHERE id = ? AND voided_at IS NULL")
    for (const id of change.sysLogIds) notes.run(id)
    return change
  })
  if (!result) throw new LinkError("That link change can't be replayed any more.")
  return result
}

function validInput(v: unknown): LinkTypeInput | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (o.id !== undefined && !validId(o.id)) return null
  if (!validId(o.from_grid_id) || !validId(o.to_grid_id)) return null
  if (typeof o.label_forward !== 'string' || typeof o.label_backward !== 'string') return null
  if (!CARDINALITIES.includes(o.cardinality as never)) return null
  return {
    ...(o.id !== undefined ? { id: o.id as number } : {}),
    from_grid_id: o.from_grid_id as number, to_grid_id: o.to_grid_id as number,
    label_forward: o.label_forward, label_backward: o.label_backward, cardinality: o.cardinality as LinkTypeInput['cardinality'],
  }
}

/** A letter's placeholder can't hold { or }: a link named with them could never be filled in */
const BRACES = /[{}]/
const BRACES_IN_LINK_NAME = "A link's name can't have { or } in it, because letters use them around placeholders. Try ( ) instead."

const define = handlersFor('ipc-links')
const silentArg = z.object({ silent: z.boolean().optional() }, 'Invalid options').optional()

export function registerLinkHandlers(): void {
  define(IPC.LINK_TYPE_GET_ALL, [idArg().nullish()], (gridId) => ok(listLinkTypes(gridId ?? undefined)))

  define(IPC.LINK_TYPE_SAVE, [z.unknown()], (input) => {
    const v = validInput(input)
    if (!v) return fail('Invalid link settings')
    // Letters that name the link by either of its names follow a new name (rename-follow.ts)
    const current = v.id !== undefined ? getLinkType(v.id) : undefined
    // A name it already has keeps working; a new one can't have { or }
    const fresh = [v.label_forward, v.label_backward].filter((l, i) => l.trim() !== (i === 0 ? current?.label_forward : current?.label_backward))
    if (fresh.some(l => BRACES.test(l))) return fail(BRACES_IN_LINK_NAME)
    const renamed: Renamed[] = []
    if (current) {
      const forward = v.label_forward.trim(), backward = v.label_backward.trim()
      if (forward && forward !== current.label_forward) renamed.push({ kind: 'link', linkTypeId: current.id, side: 'forward', from: current.label_forward, to: forward })
      if (backward && backward !== current.label_backward) renamed.push({ kind: 'link', linkTypeId: current.id, side: 'backward', from: current.label_backward, to: backward })
    }
    return action(() => followRenames(renamed, () => saveLinkType(v)))
  }, { write: true })

  define(IPC.LINK_SETUP, [z.unknown(), z.unknown()], (input, opts) => {
    const v = validInput(input)
    if (!v || v.id !== undefined) return fail('Invalid link settings')
    if (BRACES.test(v.label_forward) || BRACES.test(v.label_backward)) return fail(BRACES_IN_LINK_NAME)
    const o = (opts && typeof opts === 'object' ? opts : {}) as Record<string, unknown>
    const res = action(() => setupLink(v, { showOnOther: o.showOnOther === true, logChanges: o.logChanges !== false }))
    if (res.ok) invalidateGridStmtCache()
    return res
  }, { write: true })

  define(IPC.LINK_TYPE_COUNT, [idArg()], (id) => ok(countLinks(id)))

  define(IPC.LINK_TYPE_DELETE, [idArg()], (id) => {
    const res = action(() => deleteLinkType(id))
    if (res.ok) invalidateGridStmtCache()
    return res
  }, { write: true })

  define(IPC.RECORD_LINKS_GET, [idArg()], (rowId) => ok(getLinksForRow(rowId)))

  define(IPC.RECORD_LINK_REPLAY, [
    textArg('Invalid request', { min: 36, max: 36 }), z.enum(['undo', 'redo'], 'Invalid request'),
  ], (token, direction) => {
    const res = action(() => replayLink(token, direction))
    if (!res.ok) return res
    announce(res.data)
    return ok(true)
  }, { write: true })

  for (const [channel, fn] of [[IPC.RECORD_LINK_ADD, addLink], [IPC.RECORD_LINK_REMOVE, removeLink]] as const) {
    define(channel, [idArg(), idArg(), idArg(), silentArg], (typeId, fromRowId, toRowId, opts) => {
      const res = action(() => fn(typeId, fromRowId, toRowId, { quiet: opts?.silent === true }))
      if (res.ok) keepChange(res.data)
      return res
    }, { write: true })
  }

  // Both ids are checked before the direction (the second argument), so direction and name stay in the body
  define(IPC.RECORD_LINK_CREATE, [idArg(), z.unknown(), idArg(), z.unknown(), silentArg], (typeId, direction, rowId, name, opts) => {
    if (direction !== 'forward' && direction !== 'backward') return fail('Invalid direction')
    if (typeof name !== 'string' || name.length > 500) return fail('Invalid name')
    const type = getLinkType(typeId)
    if (!type) return fail('That link no longer exists.')
    const res = action(() => createLinkedRecord(typeId, direction, rowId, name, { quiet: opts?.silent === true }))
    if (res.ok) keepChange(res.data.change, res.data.rowId)
    return res
  }, { write: true })

  define(IPC.RECORD_LINKS_MOVE_CHECK, [idArg(), idArg()], (rowId, targetGridId) => ok(linksThatWontFit(rowId, targetGridId)))

  define(IPC.LINK_COUNTS_FOR_GRID, [idArg()], (gridId) => ok(linkCountsForGrid(gridId)))

  define(IPC.GRID_LINK_VALUES, [idArg()], (gridId) => gridForRead(gridId) ? ok(linkValuesForGrid(gridId)) : gridUnavailable())

  define(IPC.RECORD_LINK_SEARCH, [
    idArg(), z.enum(['forward', 'backward'], 'Invalid direction'), textArg('Invalid search', { max: 200 }),
  ], (typeId, direction, query) => action(() => searchLinkTargets(typeId, direction, query)))
}
