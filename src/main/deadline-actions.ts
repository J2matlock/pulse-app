/**
 * Marking deadlines done where it takes more than setting a date
 * (plans/generalization/W05-deadline-engine.md §7). Each change is recorded
 * in field history and on the record's timeline, like any edit.
 */
import { getDb } from './database'
import { engineRuleFrom, isMissingNow, isOneOff, recordInterval, ymdToDate, dateToYmd, formatDue, sequenceAnchor, extensionAnchor, referencedColumns, type MeterConfig, type SequenceConfig } from '../shared/deadlineEngine'
import { loadDeadlines } from './deadlines'
import { recordColumnValues } from './worked-out'
import { toYmd } from '../shared/ymd'
import { localDateString } from '../shared/dates'
import { setCellWithHistory } from './cell-write'
import { applyChecklistTemplate } from './checklist-apply'
import { addInterval } from '../shared/ruleInterval'
import { checkOccurredOn } from './note-date-updates'
import { columnAffectsDisplayName, refreshDisplayNames } from './display-names'
import { rematerializeForRecord } from './appointments'
import { logger } from './logger'
import { NOT_TRASHED_ROW } from '../shared/liveRecords'

/** "Done on another day…": a past day, or today when none is given */
function doneDay(doneOn: string | null | undefined): string {
  const day = checkOccurredOn(doneOn)
  if (day && typeof day === 'object') throw new DeadlineActionError(day.error)
  return day ?? localDateString()
}

/** A problem the person can fix; the message is shown as is. */
export class DeadlineActionError extends Error {}

/** What a cell edit does after a date changes: the record's name when the date is part of it (inside the write's transaction) */
function refreshNameFor(rowId: number, columnIds: number[]): void {
  const row = getDb().prepare('SELECT grid_id FROM rows WHERE id = ?').get(rowId) as { grid_id: number } | undefined
  if (row && columnIds.some(id => columnAffectsDisplayName(row.grid_id, id))) refreshDisplayNames(row.grid_id, [rowId])
}

/** ...and, once it's saved, a repeating appointment series that ends on that date (as CELL_UPDATE does) */
function extendSeriesFor(rowId: number): void {
  try { rematerializeForRecord(rowId) } catch (err) { logger.warn('deadline-actions', 'appointment series not extended', err) }
}

export interface MeterDoneResult {
  /** Column id → value before, for undo */
  previous: Record<number, string | null>
  sysLogId: number
}

/**
 * "Oil change done at 45,210 mi": the rule's date becomes today (or the day
 * it was really done), and the
 * last-service reading (and the current reading, if it was lower) becomes
 * the reading given.
 */
export function markMeterDone(rowId: number, columnId: number, reading: number, doneOn?: string | null): MeterDoneResult {
  const db = getDb()
  const col = db.prepare(`
    SELECT col.name, r.grid_id AS row_grid, col.grid_id AS col_grid, ar.id, ar.kind, ar.rule_config, ar.rule_condition, ar.business_days,
           ar.interval_days, ar.interval_months, ar.end_of_month
    FROM columns col JOIN rows r ON r.id = ? AND ${NOT_TRASHED_ROW}
    JOIN alert_rules ar ON ar.id = CAST(json_extract(col.config, '$.alert_rule_id') AS INTEGER)
    WHERE col.id = ?
  `).get(rowId, columnId) as ({ name: string; row_grid: number; col_grid: number } & Parameters<typeof engineRuleFrom>[0]) | undefined
  if (!col || col.row_grid !== col.col_grid) throw new DeadlineActionError('That deadline no longer exists.')
  const rule = engineRuleFrom(col)
  if (rule.kind !== 'meter' || !rule.config) throw new DeadlineActionError("That deadline doesn't use a reading.")
  const cfg = rule.config as MeterConfig
  if (!Number.isFinite(reading) || reading < 0 || reading > 1e10) throw new DeadlineActionError('Enter the reading as a number.')

  const today = doneDay(doneOn)
  const text = String(reading)
  const res = db.transaction(() => {
    const previous: Record<number, string | null> = {}
    previous[columnId] = setCellWithHistory(rowId, columnId, today)
    previous[cfg.lastServiceReadingColumnId] = setCellWithHistory(rowId, cfg.lastServiceReadingColumnId, text)
    const currentRow = db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, cfg.readingColumnId) as { value: string | null } | undefined
    const current = Number((currentRow?.value ?? '').replace(/,/g, ''))
    if (cfg.readingColumnId !== cfg.lastServiceReadingColumnId && (!currentRow?.value || !Number.isFinite(current) || current < reading)) {
      previous[cfg.readingColumnId] = setCellWithHistory(rowId, cfg.readingColumnId, text)
    }
    db.prepare("UPDATE rows SET updated_at = datetime('now') WHERE id = ?").run(rowId)
    refreshNameFor(rowId, Object.keys(previous).map(Number))
    const content = `${col.name} done ${formatDue(today)} at ${reading.toLocaleString('en-US')} ${cfg.unit}`
    // Tagged as a completion, so the dashboard's Completed list counts it (L-22)
    const sysLogId = Number(db.prepare("INSERT INTO case_log (row_id, content, log_type, source_action_id, created_at, updated_at) VALUES (?, ?, 'system', ?, datetime('now'), datetime('now'))")
      .run(rowId, content, `deadline_done:${columnId}`).lastInsertRowid)
    return { previous, sysLogId }
  })()
  extendSeriesFor(rowId)
  return res
}

/** How a deadline was done: a repeating one starts again today; a one-off was renewed or finished (Decision E1). */
export type DoneChoice = { kind: 'repeat' } | { kind: 'renewed'; newDate: string } | { kind: 'finished' }

export interface MarkDoneResult {
  /** The cell before and after, for undo */
  previous: string | null
  newValue: string | null
  /** The date a one-off was marked Finished for */
  finishedFor: string | null
  sysLogId: number
  checklistItemIds: number[]
  /** A repeating date: when it's next due, as the lists show it (days off and all) */
  nextDue?: string | null
}

/**
 * When a deadline is due now, worked out by the engine the way the grid and
 * dashboard do it (days off, holidays, conditions): a bare `addInterval` put a
 * business-day rule's "next due" on a Sunday the grid showed as Friday (F-025).
 */
function nextDueNow(rowId: number, columnId: number, fallback: () => string): string {
  const item = loadDeadlines({ rowIds: [rowId], includeDone: true, includePaused: true }).find(d => d.column_id === columnId)
  return item?.due ?? fallback()
}

/**
 * Mark a deadline done in one step (L-25): the date, the timeline note and
 * the column's checklist, all in one transaction. Meter readings, sequence
 * steps and quotas have their own actions.
 */
export function markDone(rowId: number, columnId: number, choice: DoneChoice, checklistTemplateId: number | null = null, doneOn?: string | null): MarkDoneResult {
  const { name, rule } = ruleFor(rowId, columnId)
  if (rule.kind === 'meter' || rule.kind === 'sequence' || rule.kind === 'quota') throw new DeadlineActionError('That deadline is marked done another way.')
  if (rule.kind === 'missing') throw new DeadlineActionError('This is due until it is entered: fill it in to clear it.')
  // "Also count it as missing while the date is empty", and it is: the same
  if (isMissingNow(rule, cellValue(rowId, columnId), recordValues(rowId, rule))) {
    throw new DeadlineActionError('This is due until it is entered: fill it in to clear it.')
  }
  const oneOff = isOneOff(rule)
  if (oneOff && choice.kind === 'repeat') throw new DeadlineActionError('Say whether it was renewed or finished.')
  if (!oneOff && choice.kind !== 'repeat') throw new DeadlineActionError("That deadline repeats; it's marked done with today's date.")
  const db = getDb()
  // "Done on another day…": the day it was done (a past day), else today
  const today = doneDay(doneOn)
  const current = cellValue(rowId, columnId)
  const res = db.transaction((): MarkDoneResult => {
    let previous = current, newValue = current, finishedFor: string | null = null, nextDue: string | null = null, content: string
    if (choice.kind === 'repeat') {
      previous = setCellWithHistory(rowId, columnId, today)
      newValue = today
      if (rule.kind === 'interval') nextDue = nextDueNow(rowId, columnId, () => dateToYmd(addInterval(ymdToDate(today), recordInterval(rule, recordValues(rowId, rule)))))
      content = nextDue ? `${name} done ${formatDue(today)}; next due ${formatDue(nextDue)}` : `${name} done ${formatDue(today)}`
    } else if (choice.kind === 'renewed') {
      const next = toYmd(choice.newDate)
      if (!next || next !== choice.newDate) throw new DeadlineActionError('Choose the new date.')
      previous = setCellWithHistory(rowId, columnId, next)
      newValue = next
      content = `${name} renewed: now due ${formatDue(next)}${toYmd(current) ? ` (was ${formatDue(toYmd(current)!)})` : ''}`
    } else {
      const base = toYmd(current)
      if (!base) throw new DeadlineActionError("There's no date to mark finished.")
      db.prepare("INSERT OR REPLACE INTO deadline_done (row_id, column_id, done_for, done_at) VALUES (?, ?, ?, datetime('now'))").run(rowId, columnId, base)
      finishedFor = base
      content = `${name} finished (was due ${formatDue(base)})`
    }
    db.prepare("UPDATE rows SET updated_at = datetime('now') WHERE id = ?").run(rowId)
    if (newValue !== previous) refreshNameFor(rowId, [columnId])
    const sysLogId = Number(db.prepare("INSERT INTO case_log (row_id, content, log_type, source_action_id, created_at, updated_at) VALUES (?, ?, 'system', ?, datetime('now'), datetime('now'))")
      .run(rowId, content, `deadline_done:${columnId}`).lastInsertRowid)
    const checklistItemIds = checklistTemplateId && db.prepare('SELECT 1 FROM checklist_templates WHERE id = ?').get(checklistTemplateId)
      ? applyChecklistTemplate(rowId, checklistTemplateId) : []
    return { previous, newValue, finishedFor, sysLogId, checklistItemIds, nextDue }
  })()
  if (res.newValue !== res.previous) extendSeriesFor(rowId)
  return res
}

/** Undo of markDone (its note is voided by the caller, like other undos): the date back, the flag and checklist items gone. */
export function undoMarkDone(rowId: number, columnId: number, snap: Pick<MarkDoneResult, 'previous' | 'newValue' | 'finishedFor' | 'checklistItemIds'>): void {
  const db = getDb()
  const pair = db.prepare(`SELECT 1 FROM rows r JOIN columns c ON c.grid_id = r.grid_id WHERE r.id = ? AND ${NOT_TRASHED_ROW} AND c.id = ?`).get(rowId, columnId)
  // Said, not skipped: a silent return let Undo report success with the date still changed
  if (!pair) throw new DeadlineActionError("That can't be undone any more.")
  db.transaction(() => {
    if (snap.finishedFor) db.prepare('DELETE FROM deadline_done WHERE row_id = ? AND column_id = ? AND done_for = ?').run(rowId, columnId, snap.finishedFor)
    else if (snap.previous !== snap.newValue && cellValue(rowId, columnId) === snap.newValue) {
      setCellWithHistory(rowId, columnId, snap.previous)
      refreshNameFor(rowId, [columnId])
    }
    const del = db.prepare('DELETE FROM checklist_items WHERE id = ? AND row_id = ?')
    for (const id of snap.checklistItemIds) del.run(id, rowId)
  })()
  if (!snap.finishedFor && snap.previous !== snap.newValue) extendSeriesFor(rowId)
}

/** A deadline column's rule and record, checked to belong together. */
function ruleFor(rowId: number, columnId: number) {
  const db = getDb()
  const col = db.prepare(`
    SELECT col.name, r.grid_id AS row_grid, col.grid_id AS col_grid, ar.id, ar.kind, ar.rule_config, ar.rule_condition, ar.business_days,
           ar.interval_days, ar.interval_months, ar.end_of_month
    FROM columns col JOIN rows r ON r.id = ? AND ${NOT_TRASHED_ROW}
    JOIN alert_rules ar ON ar.id = CAST(json_extract(col.config, '$.alert_rule_id') AS INTEGER)
    WHERE col.id = ?
  `).get(rowId, columnId) as ({ name: string; row_grid: number; col_grid: number } & Parameters<typeof engineRuleFrom>[0]) | undefined
  if (!col || col.row_grid !== col.col_grid) throw new DeadlineActionError('That deadline no longer exists.')
  return { name: col.name, rule: engineRuleFrom(col) }
}

function cellValue(rowId: number, columnId: number): string | null {
  return (getDb().prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, columnId) as { value: string | null } | undefined)?.value ?? null
}

/** The other columns a rule reads, for one record */
function recordValues(rowId: number, rule: ReturnType<typeof engineRuleFrom>): Record<number, string | null> {
  // A summary or calculation it reads (how often, what counts, "only when") is worked out as the list shows it
  return recordColumnValues(getDb(), rowId, referencedColumns(rule))
}

/** "IFSP meeting done (step 2 of 4)": checks off a step for the current anchor date. */
export function markStepDone(rowId: number, columnId: number, step: number, doneOn?: string | null): { sysLogId: number } {
  const { name, rule } = ruleFor(rowId, columnId)
  if (rule.kind !== 'sequence' || !rule.config) throw new DeadlineActionError("That deadline doesn't have steps.")
  const cfg = rule.config as SequenceConfig
  if (!Number.isInteger(step) || step < 0 || step > cfg.steps.length + 200) throw new DeadlineActionError('That step does not exist.')
  const anchorCol = cfg.anchorColumnId === 'self' ? columnId : cfg.anchorColumnId
  const anchor = sequenceAnchor(rule, cellValue(rowId, columnId), { [anchorCol]: cellValue(rowId, anchorCol) })
  if (!anchor) throw new DeadlineActionError('Enter the date the steps count from first.')
  const day = doneDay(doneOn)
  const db = getDb()
  return db.transaction(() => {
    db.prepare('INSERT OR REPLACE INTO deadline_progress (row_id, column_id, step, done_at, anchor_value) VALUES (?, ?, ?, ?, ?)')
      .run(rowId, columnId, step, day, anchor)
    const n = cfg.steps.length
    const on = day === localDateString() ? '' : ` on ${formatDue(day)}`
    const label = step < n ? `${cfg.steps[step]!.label} done${on} (step ${step + 1} of ${n})` : `${cfg.steps[n - 1]!.label} done${on} (repeat ${step - n + 1})`
    const sysLogId = Number(db.prepare("INSERT INTO case_log (row_id, content, log_type, source_action_id, created_at, updated_at) VALUES (?, ?, 'system', ?, datetime('now'), datetime('now'))")
      .run(rowId, `${name}: ${label}`, `deadline_done:${columnId}`).lastInsertRowid)
    db.prepare("UPDATE rows SET updated_at = datetime('now') WHERE id = ?").run(rowId)
    return { sysLogId }
  })()
}

/** Undo a step (the timeline entry is voided by the caller's undo). */
export function undoStep(rowId: number, columnId: number, step: number): void {
  getDb().prepare('DELETE FROM deadline_progress WHERE row_id = ? AND column_id = ? AND step = ?').run(rowId, columnId, step)
}

/**
 * A corrected start date (a typo, not a new referral): the steps done for
 * the old date count for the new one (D-37). Returns how many moved.
 */
export function reanchorProgress(rowId: number, columnId: number, from: string, to: string): number {
  const f = toYmd(from), t = toYmd(to)
  if (!f || !t) throw new DeadlineActionError('Choose the dates.')
  return getDb().prepare('UPDATE deadline_progress SET anchor_value = ? WHERE row_id = ? AND column_id = ? AND anchor_value = ?').run(t, rowId, columnId, f).changes
}

/**
 * Give a deadline a new date with a reason ("waiting on the doctor's report").
 * It's tied to the date it extends, so a new cycle doesn't inherit it, and
 * replaces any extension already in effect for the same deadline.
 */
export function extendDeadline(rowId: number, columnId: number, newDue: string, reason: string): { id: number; sysLogId: number; replacedIds: number[] } {
  const { name, rule } = ruleFor(rowId, columnId)
  const due = toYmd(newDue)
  if (!due || due !== newDue) throw new DeadlineActionError('Choose the new date.')
  const why = reason.replace(/\s+/g, ' ').trim()
  if (!why) throw new DeadlineActionError('Say why it is being extended.')
  if (why.length > 500) throw new DeadlineActionError('Keep the reason under 500 characters.')
  // What's due now, without any extension, worked out the same way the lists do
  const current = loadDeadlines({ rowIds: [rowId], includePaused: true }).find(d => d.column_id === columnId)
  const original = current?.extended?.from ?? current?.due
  if (!current || !original) throw new DeadlineActionError('There is nothing due to extend.')
  if (due === original) throw new DeadlineActionError('That is already the due date.')
  // As the loader matches it: a summary date (and what the rule reads) worked out, not a cell
  const values = recordValues(rowId, rule)
  const anchor = extensionAnchor(rule, recordColumnValues(getDb(), rowId, [columnId])[columnId] ?? null, values)
  const db = getDb()
  return db.transaction(() => {
    // The extension this one replaces, so Undo can put it back
    const replacedIds = (db.prepare('SELECT id FROM deadline_extensions WHERE row_id = ? AND column_id = ? AND revoked_at IS NULL AND COALESCE(step, -1) = COALESCE(?, -1)')
      .all(rowId, columnId, current.step ?? null) as Array<{ id: number }>).map(e => e.id)
    db.prepare("UPDATE deadline_extensions SET revoked_at = datetime('now') WHERE row_id = ? AND column_id = ? AND revoked_at IS NULL AND COALESCE(step, -1) = COALESCE(?, -1)")
      .run(rowId, columnId, current.step ?? null)
    const id = Number(db.prepare('INSERT INTO deadline_extensions (row_id, column_id, step, original_due, new_due, reason, anchor_value) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(rowId, columnId, current.step ?? null, original, due, why, anchor).lastInsertRowid)
    const sysLogId = Number(db.prepare("INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, ?, 'system', datetime('now'), datetime('now'))")
      .run(rowId, `${name} extended to ${formatDue(due)} (was ${formatDue(original)}): ${why}`).lastInsertRowid)
    return { id, sysLogId, replacedIds }
  })()
}

/** Remove an extension; the deadline goes back to its own date. */
export function revokeExtension(extensionId: number): { rowId: number; sysLogId: number } {
  const db = getDb()
  const ext = db.prepare(`SELECT e.row_id, e.original_due, col.name FROM deadline_extensions e JOIN columns col ON col.id = e.column_id
    WHERE e.id = ? AND e.revoked_at IS NULL`).get(extensionId) as { row_id: number; original_due: string; name: string } | undefined
  if (!ext) throw new DeadlineActionError('That extension was already removed.')
  return db.transaction(() => {
    db.prepare("UPDATE deadline_extensions SET revoked_at = datetime('now') WHERE id = ?").run(extensionId)
    const sysLogId = Number(db.prepare("INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, ?, 'system', datetime('now'), datetime('now'))")
      .run(ext.row_id, `${ext.name} extension removed (due ${formatDue(ext.original_due)} again)`).lastInsertRowid)
    return { rowId: ext.row_id, sysLogId }
  })()
}

/** Undo support: turn an extension on or off without a timeline entry (the undo voids the original entry). */
export function setExtensionActive(extensionId: number, active: boolean): void {
  getDb().prepare(`UPDATE deadline_extensions SET revoked_at = ${active ? 'NULL' : "datetime('now')"} WHERE id = ?`).run(extensionId)
}
