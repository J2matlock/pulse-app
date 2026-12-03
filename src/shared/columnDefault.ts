/**
 * A column's description ("What this column is for") and the value new
 * records start with ("Start new … with", columns.default_value). Both are
 * stored on the column and carried by template files; this is what they may
 * be and what a default comes to on a new record, for main (adding a record,
 * the discard-if-empty check) and the window (the editor, the form, the
 * grid's own untouched check) alike.
 */
import { z } from 'zod'
import { textLength } from './textLength'
import { COLUMN_TRAITS, isColumnType } from './columnTraits'
import { columnOptionLabels } from './stages'
import { parseNumberCell } from './numbers'

/** The longest description: a sentence or two, shown as a tooltip and under fields */
export const DESCRIPTION_MAX = 500
/** The longest default (a text default is typed in; others are a choice, a number or "today") */
export const DEFAULT_MAX = 200

/** A date column's default that means the day the record is added */
export const TODAY_DEFAULT = 'today'

export const descriptionSchema = z.string('Invalid description').check(textLength({ max: DESCRIPTION_MAX }, `Keep the description under ${DESCRIPTION_MAX} characters.`))
export const defaultSchema = z.string('Invalid starting value').check(textLength({ max: DEFAULT_MAX }, `Keep the starting value under ${DEFAULT_MAX} characters.`))

/**
 * Whether new records can start with a value in this column: one people type
 * into and that keeps its value in the record. Not a summary or calculation
 * (worked out), a link, a file count, an age, a days-until or an auto number,
 * and not tags or a deadline (they have no plain value to start with).
 */
export function takesDefault(type: string): boolean {
  if (!isColumnType(type)) return false
  const t = COLUMN_TRAITS[type]
  return t.typed && t.storesCells && !t.readOnly && t.formFillable && type !== 'tag'
}

const YMD = /^\d{4}-\d{2}-\d{2}$/
const realDate = (s: string): boolean => {
  if (!YMD.test(s)) return false
  const [y, m, d] = s.split('-').map(Number) as [number, number, number]
  const dt = new Date(y, m - 1, d)
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d
}

type Col = { column_type: string; config: string | null; default_value: string | null }

/**
 * What a new record starts with in this column, `today` being the day it's
 * added; null when the column has no default, or its default isn't a good
 * value for the column as it is now (a choice since removed, a number that
 * isn't one). Never throws on stored data.
 */
export function startingValue(col: Col, today: string): string | null {
  const v = (col.default_value ?? '').trim()
  if (!v || !takesDefault(col.column_type)) return null
  switch (col.column_type) {
    case 'date': return v.toLowerCase() === TODAY_DEFAULT ? today : realDate(v) ? v : null
    case 'checkbox': return v === 'true' || v === '1' ? 'true' : null
    case 'dropdown': case 'status': return columnOptionLabels(col).includes(v) ? v : null
    case 'number': case 'currency': return parseNumberCell(v) === null ? null : v
    default: return v
  }
}

/** Why a default can't be saved for this column, in a sentence; null when it can */
export function defaultProblem(col: Col & { name: string }, value: string): string | null {
  const v = value.trim()
  if (!v) return null
  if (!takesDefault(col.column_type)) return `“${col.name}” is worked out or filled in by Pulse, so it can't start with a value.`
  switch (col.column_type) {
    case 'date': return v.toLowerCase() === TODAY_DEFAULT || realDate(v) ? null : 'Choose today, or leave it blank.'
    case 'checkbox': return v === 'true' || v === 'false' ? null : 'Choose ticked or not ticked.'
    case 'dropdown': case 'status': return columnOptionLabels(col).includes(v) ? null : `“${v}” isn't one of the choices.`
    case 'number': case 'currency': return parseNumberCell(v) === null ? `“${v}” isn't a number.` : null
    default: return null
  }
}

/** A value equal to what the record started with: it doesn't make a new record "used" */
export function isStartingValue(col: Col, value: string | null | undefined, addedOn: string): boolean {
  const start = startingValue(col, addedOn)
  return start !== null && (value ?? '').trim() === start
}
