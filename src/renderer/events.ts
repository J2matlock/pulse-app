// Typed event bus — replaces raw window.dispatchEvent(new CustomEvent(...))
// All renderer-side custom events go through this singleton.

import type { FormFrom } from './utils/formPreset'

type PulseEvents = {
  'checklist:changed': { rowId: number }
  'manualcontacts:changed': { rowId: number }
  'linkedproviders:changed': { rowId: number }
  'deadline:changed': undefined
  'followup:changed': undefined
  'urgentchecklist:changed': undefined
  'toggle-find-replace': undefined
  /** Open Find and replace on the list (from the More menu, UX-B-15) */
  'open-find-replace': undefined
  'sample-data:changed': undefined
  /** A template file was applied (its lists, words, or who it was made for may have changed) */
  'template:applied': undefined
  /** Records were archived or reactivated (Undo and Redo included), so what's due changed */
  'records:archive-changed': undefined
  /** Records went to the Trash; without ids (a whole list), every recent record is checked */
  'records:trashed': { rowIds?: number[] }
  'contact-req:changed': undefined
  'note-tracking:changed': undefined
  /** Open a form to fill in (W08): a new record, or this one */
  'form:fill': { formId: number; gridId: number; rowId?: number; /** A new record started from this one's page: its links are filled in ahead of time */ from?: FormFrom }
  /** A form was saved, undone or redone: pages showing the records it touched or linked read them again */
  'form:saved': { rowIds: number[] }
  /** The app is about to lock: save anything pending while the database is still open */
  'app:locking': undefined
  /** The app locked: stores holding records, notes or contacts drop them (they reload on unlock) */
  'app:locked': undefined
  /** A cell was saved with a new value (not by undo) */
  'cell:changed': { rowId: number; columnId: number; from: string | null; to: string | null }
  /** A cell was saved (Undo and Redo included) */
  'cell:saved': { rowId: number; columnId: number; value: string | null }
  /** Open a column's deadline rule picker (from a "Choose a rule" cell) */
  'column:choose-rule': { columnId: number }
  /** Open "How it's worked out" for a summary or calculated column (from its cell's menu) */
  'column:worked-out': { columnId: number }
  /** Change a column's width from its menu, for keyboard users (AUDIT-150) */
  'column:resize': { columnId: number; change: 'wider' | 'narrower' | 'fit' }
  /** Open the spreadsheet import for the open list */
  'grid:open-import': undefined
  /** Open "Add column" for the open list (from the empty list screen) */
  'grid:add-column': undefined
  /** Put focus in the list: the lit cell, else the first one on screen ("Skip to the list") */
  'grid:focus-cell': undefined
  /** Open the command palette (Ctrl+F on a screen without its own search) */
  'palette:open': undefined
  /** Open What's New (from Help or Settings → About) */
  'whats-new:open': undefined
  /** The calendar day changed while the app was open: days-until and "due today" need working out again */
  'day:changed': { date: string }
  /** Show first-run setup again (no lists left), at one of its starting points */
  'setup:open': { step: 'start' | 'template-file' | 'sheet-name' | 'blank' }
  /** Open the deadline card for a grid cell (Done, Done on…, Extend…); anchor: the cell, else it's looked up */
  'deadline:open-card': { rowId: number; columnId: number; anchor?: HTMLElement | null }
  /** The second place for backups changed (chosen, copied to, tested, snoozed): the dashboard and Settings read it again */
  'backup-place:changed': undefined
  /** Records moved along their board by themselves, or such a move was undone: the dashboard line reads them again (6b-3) */
  'auto-moves:changed': undefined
  /** Open Link setup dialog for the active list (from Help quick actions) */
  'grid:open-link-setup': undefined
  /** Open the deadline rule editor for a column (from Help quick actions) */
  'grid:open-rule-editor': { columnId: number }
  /** Open the Forms dialog for the active list (from Help quick actions) */
  'grid:open-forms': { newForm?: boolean }
}

type PendingGridAction =
  | { kind: 'link-setup'; at: number }
  | { kind: 'rule-editor'; columnId: number; at: number }
  /** fresh: the list was made just for this import, so closing without importing removes it */
  | { kind: 'open-import'; gridId: number; fresh?: boolean; at: number }

let pendingGridAction: PendingGridAction | null = null

export function queueGridAction(action: { kind: 'link-setup' } | { kind: 'rule-editor'; columnId: number } | { kind: 'open-import'; gridId: number; fresh?: boolean }): void {
  pendingGridAction = { ...action, at: Date.now() }
}

export function consumePendingGridAction(activeGridId?: number | null): PendingGridAction | null {
  const act = pendingGridAction
  if (!act) return null
  if (Date.now() - act.at > 5000) {
    pendingGridAction = null
    return null
  }
  if (act.kind === 'open-import' && activeGridId !== undefined && activeGridId !== act.gridId) {
    return null
  }
  pendingGridAction = null
  return act
}

class TypedEventBus {
  private emitter = new EventTarget()

  emit<K extends keyof PulseEvents>(
    ...args: PulseEvents[K] extends undefined
      ? [event: K]
      : [event: K, data: PulseEvents[K]]
  ): void {
    const [event, data] = args
    this.emitter.dispatchEvent(new CustomEvent(event, { detail: data }))
  }

  on<K extends keyof PulseEvents>(
    event: K,
    handler: (data: PulseEvents[K]) => void,
  ): () => void {
    const listener = (e: Event) => handler((e as CustomEvent).detail)
    this.emitter.addEventListener(event, listener)
    return () => this.emitter.removeEventListener(event, listener)
  }
}

export const pulseEvents = new TypedEventBus()
