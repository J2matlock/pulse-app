/**
 * Where an amount a form added on or took off (form-carry.ts) hears that the
 * record that carried it changed: a cell written, a link added or taken away,
 * records moved to the Trash or back. A module with no imports, so the low
 * level writers (cell-write.ts, links.ts, ipc-row.ts) can call it without
 * importing forms; form-carry.ts registers the listener.
 */

export type CarryReason =
  | { kind: 'edit'; columnId: number; previous?: string | null }
  | { kind: 'link' }
  | { kind: 'trash' }
  | { kind: 'restore' }

type Listener = (rowIds: number[], reason: CarryReason) => void

const listeners: Listener[] = []

/** form-carry.ts listens here */
export function onCarryChange(fn: Listener): void {
  if (!listeners.includes(fn)) listeners.push(fn)
}

/** Records changed in a way that may move what a form carried; called inside the change's transaction */
export function carryChanged(rowIds: number[], reason: CarryReason): void {
  if (rowIds.length === 0) return
  for (const fn of listeners) fn(rowIds, reason)
}
