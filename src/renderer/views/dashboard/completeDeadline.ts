import { IPC } from '../../../shared/ipc-channels'
import { safeInvoke, storeInvoke, mustInvoke } from '../../utils/safeInvoke'
import { useUndoStore } from '../../stores/undoStore'
import { useGridStore } from '../../stores/gridStore'
import { localDateString, shortDate, ymdLocalDate } from '../../../shared/dates'
import { addInterval, type RuleInterval } from '../../../shared/ruleInterval'
import type { RuleKind } from '../../../shared/deadlineEngine'
import toast from 'react-hot-toast'
import { friendlyError } from '../../utils/friendlyError'
import { wordNow } from '../../utils/vocab'

export interface DeadlineToComplete {
  rowId: number
  columnId: number
  columnName: string
  clientName: string
  /** The stored date being completed */
  dateValue: string
  /** The column's rule interval; a repeating rule starts its next cycle */
  interval?: RuleInterval
  /** Checklist template to add to the client when this is marked done */
  checklistTemplateId?: number | null
  /** A summary column's date: worked out from linked records, never marked done */
  workedOut?: boolean
  /** How the rule works (W05); other kinds than interval always record today as done */
  ruleKind?: RuleKind
  /** Meter rules: the reading at the service */
  reading?: number
  /** Sequence rules: the step to check off */
  step?: number
  /** "Done on another day…": the day it was really done (YYYY-MM-DD); today when left out */
  doneOn?: string
  /** One-off dates (no repeat): renewed with a new date, or finished (Decision E1) */
  oneOff?: { kind: 'renewed'; newDate: string } | { kind: 'finished' }
}

/** What main did for a plain Done (L-25), for undo */
interface MarkDoneSnap { previous: string | null; newValue: string | null; finishedFor: string | null; sysLogId: number; checklistItemIds: number[]
  /** When main says it's next due (days off and holidays applied) */
  nextDue?: string | null }

/** A date with no repeat: Done asks whether it was renewed or finished */
export function isOneOffDeadline(item: Pick<DeadlineToComplete, 'ruleKind' | 'interval'>): boolean {
  return (!item.ruleKind || item.ruleKind === 'interval') && !(item.interval && (item.interval.days > 0 || item.interval.months > 0))
}

/** Keep the open list in step with a date main changed */
function patchCell(rowId: number, columnId: number, value: string | null): void {
  const key = `col_${columnId}`
  useGridStore.setState(s => ({ rows: s.rows.map(r => r.row_id === rowId ? { ...r, [key]: value } : r) }))
}

/** A calculation or summary can read the date a Done changed: the open list works them out again */
function workOutAgain(): void {
  void useGridStore.getState().refreshWorkedOut()
}

/**
 * A rule that counts from the date entered ("every 6 months") repeats; a plain
 * due date doesn't. Other kinds (relative, calendar, meter…) always keep the
 * done date, which is how they know it's done.
 */
export function startsNextCycle(iv: RuleInterval | undefined, kind?: RuleKind): boolean {
  if (kind && kind !== 'interval') return true
  return !!iv && (iv.days > 0 || iv.months > 0)
}

/**
 * Bulk "Mark done": meter readings are asked one at a time, quotas are renewed
 * on the record, and a step that can't be told isn't marked. Returns what can
 * go ahead, and a plain message naming what can't.
 */
export function skippedForBulkDone<T extends DeadlineToComplete>(items: T[]): { rest: T[]; message: string | null } {
  const worked = items.filter(c => c.workedOut)
  // "Due while this is empty": only filling it in clears it
  const missing = items.filter(c => c.ruleKind === 'missing' && !c.workedOut)
  const reading = items.filter(c => c.ruleKind === 'meter' && !c.workedOut)
  const quota = items.filter(c => c.ruleKind === 'quota' && !c.workedOut)
  const noStep = items.filter(c => c.ruleKind === 'sequence' && c.step === undefined && !c.workedOut)
  const oneOff = items.filter(c => isOneOffDeadline(c) && !c.oneOff && !c.workedOut)
  const rest = items.filter(c => !worked.includes(c) && !missing.includes(c) && !reading.includes(c) && !quota.includes(c) && !noStep.includes(c) && !oneOff.includes(c))
  const names = (xs: T[]) => [...new Set(xs.map(x => x.columnName))].join(', ')
  // The dashboard spans lists, so the workspace word
  const record = wordNow('record', {}, null)
  const parts = [
    worked.length ? `${names(worked)} (worked out from linked ${wordNow('record', { many: true }, null)}; it changes when they do)` : '',
    missing.length ? `${names(missing)} (fill it in on the ${record} to clear it)` : '',
    reading.length ? `${names(reading)} (needs a reading; mark done one at a time)` : '',
    quota.length ? `${names(quota)} (renew on the ${record})` : '',
    noStep.length ? `${names(noStep)} (open the ${record} to choose the step)` : '',
    oneOff.length ? `${names(oneOff)} (say whether it was renewed or finished; one at a time)` : '',
  ].filter(Boolean)
  const n = worked.length + missing.length + reading.length + quota.length + noStep.length + oneOff.length
  return { rest, message: n ? `${n} couldn't be marked done here: ${parts.join('; ')}.` : null }
}

const hasRepeat = (iv: RuleInterval) => iv.days > 0 || iv.months > 0

/** The next due date counted from the day it was done */
function nextDueFrom(day: string, iv: RuleInterval): Date {
  return addInterval(ymdLocalDate(day), iv)
}

function formatDate(d: string | Date): string {
  const date = typeof d === 'string' ? new Date(d.includes('T') ? d : `${d}T00:00:00`) : d
  return shortDate(date)
}

async function addChecklist(rowId: number, templateId: number | null | undefined): Promise<number[]> {
  if (!templateId) return []
  const res = await safeInvoke(IPC.CHECKLIST_APPLY_TEMPLATE, rowId, templateId)
  if (res.ok) return res.data.createdIds
  toast.error("The deadline is done, but we couldn't add the checklist.")
  return []
}

async function removeChecklistItems(ids: number[]): Promise<void> {
  for (const id of ids) await mustInvoke(IPC.CHECKLIST_DELETE_ITEM, id)
}

/**
 * Mark one or more deadlines done and record it on each client's timeline.
 * - Repeating rules ("every 6 months after the last review"): the date becomes
 *   today (or the day it was really done), which starts the next cycle.
 * - One-off dates: renewed with a new date, or finished (the date stays, marked done).
 * - If the column names a checklist, it's added to the client.
 * One undo step covers the whole batch. Returns the deadlines that were completed.
 */
export async function completeDeadlines(
  items: DeadlineToComplete[],
  opts: { onUndone?: () => Promise<void> } = {}
): Promise<DeadlineToComplete[]> {
  const today = localDateString()
  const done: Array<DeadlineToComplete & { sysLogId: number | null; newValue: string | null; checklistIds: number[]; previous?: Record<number, string | null>; isStep?: boolean; snap?: MarkDoneSnap }> = []
  for (const item of items) {
    // Nothing to mark done: main refuses it, and filling the column in is what clears it
    if (item.ruleKind === 'missing') continue
    if (item.ruleKind === 'sequence') {
      if (item.step === undefined) continue
      const res = await safeInvoke(IPC.DEADLINE_STEP_DONE, item.rowId, item.columnId, item.step, item.doneOn ?? null)
      if (!res.ok) { toast.error(friendlyError(res.error)); continue }
      const checklistIds = await addChecklist(item.rowId, item.checklistTemplateId)
      done.push({ ...item, sysLogId: res.data.sysLogId, newValue: item.dateValue, checklistIds, isStep: true })
      continue
    }
    if (item.ruleKind === 'meter') {
      if (item.reading === undefined) continue
      const res = await safeInvoke(IPC.DEADLINE_METER_DONE, item.rowId, item.columnId, item.reading, item.doneOn ?? null)
      if (!res.ok) { toast.error(friendlyError(res.error)); continue }
      const checklistIds = await addChecklist(item.rowId, item.checklistTemplateId)
      done.push({ ...item, sysLogId: res.data.sysLogId, newValue: item.doneOn ?? today, checklistIds, previous: res.data.previous })
      continue
    }
    // Everything else: one step in main (date, note, checklist) — L-25
    const oneOff = isOneOffDeadline(item)
    const choice = oneOff ? item.oneOff : { kind: 'repeat' as const }
    if (!choice) continue
    const res = await safeInvoke(IPC.DEADLINE_MARK_DONE, item.rowId, item.columnId, choice, item.checklistTemplateId ?? null, oneOff ? null : item.doneOn ?? null)
    if (!res.ok) { toast.error(friendlyError(res.error)); continue }
    patchCell(item.rowId, item.columnId, res.data.newValue)
    done.push({ ...item, sysLogId: res.data.sysLogId, newValue: res.data.newValue, checklistIds: [], snap: res.data })
  }
  if (done.length === 0) return []
  workOutAgain()

  const first = done[0]!
  const nextDue = first.oneOff?.kind === 'renewed' ? `; now due ${formatDate(first.oneOff.newDate)}`
    : first.oneOff?.kind === 'finished' ? ' (finished)'
    : first.snap?.nextDue ? `; next due ${formatDate(first.snap.nextDue)}`
    : first.newValue && first.interval && hasRepeat(first.interval) && (!first.ruleKind || first.ruleKind === 'interval') ? `; next due ${formatDate(nextDueFrom(first.newValue, first.interval))}` : ''
  useUndoStore.getState().pushWithToast({
    id: crypto.randomUUID(),
    description: done.length === 1
      ? `Marked "${first.columnName}" done for ${first.clientName}${first.doneOn && first.doneOn !== today ? ` on ${formatDate(first.doneOn)}` : ''}${nextDue}`
      : `Marked ${done.length} deadlines done`,
    timestamp: Date.now(),
    category: 'logged',
    icon: 'check-square',
    contextLabel: done.length === 1 ? first.clientName : undefined,
    contextId: done.length === 1 ? first.rowId : undefined,
    undo: async () => {
      for (const d of done) {
        if (d.isStep) {
          await mustInvoke(IPC.DEADLINE_STEP_UNDO, d.rowId, d.columnId, d.step!)
        } else if (d.previous) {
          // Meter: put back the date and both readings, without new change notes (Undo puts a value back)
          for (const [col, value] of Object.entries(d.previous)) await mustInvoke(IPC.CELL_UPDATE, d.rowId, Number(col), value, { silent: true })
        } else if (d.snap) {
          await storeInvoke(IPC.DEADLINE_MARK_DONE_UNDO, d.rowId, d.columnId, d.snap)
          await mustInvoke(IPC.CASE_LOG_VOID, d.snap.sysLogId, 'Undone action')
          patchCell(d.rowId, d.columnId, d.snap.previous)
        }
        // Replaying Done writes a fresh note, so only its newest note belongs to this Undo.
        if (!d.snap && d.sysLogId != null) await mustInvoke(IPC.CASE_LOG_VOID, d.sysLogId, 'Undone action')
        await removeChecklistItems(d.checklistIds)
      }
      workOutAgain()
      await opts.onUndone?.()
    },
    redo: async () => {
      for (const d of done) {
        if (d.isStep) {
          const res = await mustInvoke(IPC.DEADLINE_STEP_DONE, d.rowId, d.columnId, d.step!, d.doneOn ?? null)
          d.sysLogId = res.data.sysLogId
        } else if (d.previous) {
          // A meter item is only done with a reading (see above)
          if (d.reading !== undefined) {
            const res = await mustInvoke(IPC.DEADLINE_METER_DONE, d.rowId, d.columnId, d.reading, d.doneOn ?? null)
            d.previous = res.data.previous
            d.sysLogId = res.data.sysLogId
          }
        } else if (d.snap) {
          const choice = isOneOffDeadline(d) ? d.oneOff : { kind: 'repeat' as const }
          if (!choice) continue
          const again = await storeInvoke(IPC.DEADLINE_MARK_DONE, d.rowId, d.columnId, choice, d.checklistTemplateId ?? null, isOneOffDeadline(d) ? null : d.doneOn ?? null)
          d.snap = again
          patchCell(d.rowId, d.columnId, again.newValue)
          continue
        }
        d.checklistIds = await addChecklist(d.rowId, d.checklistTemplateId)
      }
      workOutAgain()
      await opts.onUndone?.()
    },
  })
  return done
}
