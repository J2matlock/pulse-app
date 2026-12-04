/**
 * Changing a column's type (audit 3.12 / G-19). Values that fit the new type
 * are rewritten in its form ("10/6/2026" becomes 2026-10-06, "$1,200" becomes
 * 1200); values that don't are kept as they are, never deleted. Choice
 * columns get their choices from the values already there.
 */
import { getDb } from './database'
import { word } from './vocab'
import { setCellWithHistory } from './cell-write'
import { keepSamplesUntouched } from './sample-marks'
import { parseDate, looksLikeBirthColumn, analyzeDateOrder, type ParseDateOptions } from '../shared/parseDate'
import { readNumber, usesDecimalComma } from './import'
import { CHANGEABLE_TYPES } from '../shared/columnTypes'
import { cellText } from '../shared/cellText'
import { canNameRecords, takesDeadlineRule } from '../shared/types'
import { NOT_TRASHED_ROW } from '../shared/liveRecords'

export class ColumnTypeError extends Error {}

// Types whose stored value isn't the text they show
const STORED_FORM_TYPES = new Set(['tag', 'checkbox', 'link'])

const STATUS_COLORS = ['#22c55e', '#3b82f6', '#eab308', '#f97316', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899']

/**
 * How a column's values are read as dates and numbers, as Import reads a
 * column of a file (F-027): the date order from the whole column (one
 * 25/03/2026 makes 04/05/2026 day first), Settings → Date format deciding only
 * what the column doesn't; a birthday column's two-digit years never in the
 * future ("DOB" 3/15/40 is 1940); a decimal comma when some value can only be
 * read that way ("12,5") and all can.
 */
export interface ValueReading {
  order: 'mdy' | 'dmy'
  options: ParseDateOptions
  decimalComma: boolean
  /** Some dates only day-first reads and some only month-first: one either order reads is a guess */
  mixedDates: boolean
}

/** An amount without its currency sign, spaces or accounting brackets: "(1.234,50 €)" is "-1.234,50" */
function bareAmount(v: string): string {
  let t = v.replace(/[$€£¥\s]/g, '')
  const paren = /^\((.*)\)$/.exec(t)
  if (paren) t = `-${paren[1]!}`
  // ".5" and "-,5" have a whole part of nothing
  return t.replace(/^([-+]?)([.,]\d)/, '$10$2')
}

export function valueReading(name: string, values: string[]): ValueReading {
  const dates = analyzeDateOrder(values, savedDateOrder())
  return {
    order: dates.order,
    options: { birth: looksLikeBirthColumn(name) },
    decimalComma: usesDecimalComma(values.map(bareAmount)),
    mixedDates: dates.dayFirst > 0 && dates.monthFirst > 0,
  }
}

/**
 * The value in the new type's form, or null when it doesn't fit. A value in
 * the old type's stored form is read as the text it shows first, so tags
 * become "urgent, new" (not ["urgent","new"]) and a checkbox "Yes" or "No".
 * Dates and numbers are read as `reading` says (valueReading); without one,
 * month first and with a decimal point.
 */
export function convertValue(value: string, to: string, from?: string, reading: Partial<ValueReading> = {}): string | null {
  const shown = from && from !== to && STORED_FORM_TYPES.has(from) ? cellText(from, value) : value
  const v = shown.trim()
  if (!v) return ''
  switch (to) {
    case 'number':
    case 'currency': {
      const n = readNumber(bareAmount(v), reading.decimalComma ?? false)
      return n === null || !Number.isFinite(Number(n)) ? null : String(Number(n))
    }
    case 'date': {
      const order = reading.order ?? 'mdy'
      const ymd = parseDate(v, order, reading.options ?? {})
      // Read one way by this column's day-first dates and another by its month-first ones: not guessed
      if (ymd !== null && reading.mixedDates && parseDate(v, order === 'mdy' ? 'dmy' : 'mdy', reading.options ?? {}) !== ymd) return null
      return ymd
    }
    case 'checkbox': {
      const l = v.toLowerCase()
      if (['true', 'yes', 'y', '1', 'x', '✓'].includes(l)) return 'true'
      if (['false', 'no', 'n', '0'].includes(l)) return 'false'
      return null
    }
    case 'email': return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null
    case 'url': return /^(https?:\/\/)?[^\s.]+\.[^\s]+$/i.test(v) ? v : null
    case 'phone': return v.replace(/\D/g, '').length >= 7 ? v : null
    case 'tag': {
      try { const a = JSON.parse(v) as unknown; if (Array.isArray(a)) return JSON.stringify(a.map(String)) } catch { /* split it */ }
      return JSON.stringify(v.split(',').map(s => s.trim()).filter(Boolean))
    }
    default: return v
  }
}

/** Day first with Settings → Date format DD/MM/YYYY, so 06/10/2026 is 6 October; month first otherwise */
function savedDateOrder(): 'mdy' | 'dmy' {
  const v = (getDb().prepare("SELECT value FROM settings WHERE key = 'date_format'").get() as { value: string } | undefined)?.value
  return v === 'eu' ? 'dmy' : 'mdy'
}

interface Col { id: number; grid_id: number; name: string; column_type: string; config: string | null; is_name_column: number }

function load(columnId: number, to: string): { col: Col; cells: Array<{ row_id: number; value: string; live: number }> } {
  const db = getDb()
  const col = db.prepare('SELECT id, grid_id, name, column_type, config, is_name_column FROM columns WHERE id = ?').get(columnId) as Col | undefined
  if (!col) throw new ColumnTypeError('That column no longer exists.')
  if (col.is_name_column === 1 && !canNameRecords(to)) throw new ColumnTypeError(`This column names the ${word('record', { many: true }, col.grid_id)}, so it can't become that type. Choose another name column first.`)
  if (!CHANGEABLE_TYPES.has(col.column_type)) throw new ColumnTypeError("This kind of column can't be changed to another type.")
  if (!CHANGEABLE_TYPES.has(to)) throw new ColumnTypeError("A column can't be changed to that type. Add a new column instead.")
  // Records in the Trash are converted too (so a restore still fits), but not counted or offered as choices
  const cells = db.prepare(`SELECT c.row_id, c.value, (${NOT_TRASHED_ROW}) AS live FROM cells c JOIN rows r ON r.id = c.row_id
    WHERE c.column_id = ? AND c.value IS NOT NULL AND TRIM(c.value) != '' ORDER BY r.position, r.id`).all(columnId) as Array<{ row_id: number; value: string; live: number }>
  return { col, cells }
}

export interface TypePreview { total: number; clean: number; examples: string[] }

/** How many filled-in values fit the new type, and a few that don't */
export function previewTypeChange(columnId: number, to: string): TypePreview {
  const { col, cells: all } = load(columnId, to)
  const cells = all.filter(c => c.live === 1)
  const reading = valueReading(col.name, cells.map(c => c.value))
  const bad = cells.filter(c => convertValue(c.value, to, col.column_type, reading) === null)
  return { total: cells.length, clean: cells.length - bad.length, examples: [...new Set(bad.map(c => c.value))].slice(0, 5) }
}

export interface TypeChangeSnapshot { previousType: string; previousConfig: string | null; changed: Array<{ rowId: number; old: string }> }

export function changeColumnType(columnId: number, to: string): TypeChangeSnapshot {
  const db = getDb()
  const { col, cells } = load(columnId, to)
  if (col.column_type === to) return { previousType: to, previousConfig: col.config, changed: [] }
  const reading = valueReading(col.name, cells.filter(c => c.live === 1).map(c => c.value))
  // Converted values aren't edits to the list's sample entries
  return db.transaction((): TypeChangeSnapshot => keepSamplesUntouched(db, col.grid_id, () => {
    const changed: TypeChangeSnapshot['changed'] = []
    const after: string[] = []
    for (const c of cells) {
      const v = convertValue(c.value, to, col.column_type, reading)
      if (v !== null && v !== c.value) { setCellWithHistory(c.row_id, columnId, v); changed.push({ rowId: c.row_id, old: c.value }) }
      if (c.live === 1) after.push(v ?? c.value)
    }
    let cfg: Record<string, unknown> = {}
    try { cfg = JSON.parse(col.config || '{}') as Record<string, unknown> } catch { cfg = {} }
    if (to === 'dropdown' || to === 'status') {
      // The values already there become the choices, after any it had
      const had = Array.isArray(cfg.options) ? (cfg.options as Array<string | { label?: string }>).map(o => typeof o === 'string' ? o : o?.label ?? '').filter(Boolean) : []
      const values = [...had, ...new Set(after.map(v => v.trim()))].filter((v, i, a) => v && a.indexOf(v) === i).slice(0, 200)
      cfg.options = to === 'status' ? values.map((label, i) => ({ label, color: STATUS_COLORS[i % STATUS_COLORS.length] })) : values
    }
    // A type that can't take a deadline rule lets go of it, or Missing info and the rule's own
    // screens would still count the column as a deadline (Undo puts the settings back)
    if (!takesDeadlineRule(to)) { delete cfg.alert_rule_id; delete cfg.alert_rule_name }
    db.prepare('UPDATE columns SET column_type = ?, config = ? WHERE id = ?').run(to, JSON.stringify(cfg), columnId)
    return { previousType: col.column_type, previousConfig: col.config, changed }
  }))()
}

/** Undo: the old type and settings, and every value as it was */
export function undoColumnTypeChange(columnId: number, snap: TypeChangeSnapshot): void {
  const db = getDb()
  if (!CHANGEABLE_TYPES.has(snap.previousType)) throw new ColumnTypeError("That change can't be undone.")
  const gridId = (db.prepare('SELECT grid_id FROM columns WHERE id = ?').get(columnId) as { grid_id: number } | undefined)?.grid_id ?? 0
  db.transaction(() => keepSamplesUntouched(db, gridId, () => {
    db.prepare('UPDATE columns SET column_type = ?, config = ? WHERE id = ?').run(snap.previousType, snap.previousConfig, columnId)
    for (const c of snap.changed) setCellWithHistory(c.rowId, columnId, c.old)
  }))()
}
