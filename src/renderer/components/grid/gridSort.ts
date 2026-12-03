/**
 * How the table sorts a column (audit G-11, G-43): deadlines by when
 * they're due (overdue first, then later, then nothing due, then done or
 * paused), numbers and money as numbers, dates by their ISO value.
 */
import type { Column, GridRow, ParsedAlertRule } from '../../../shared/types'
import { computeDaysUntil, evaluateRuleForRow } from '../../utils/deadlineCalc'
import { useGridStore } from '../../stores/gridStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'

type Cmp = (a: GridRow, b: GridRow) => number

/**
 * Whether the column is sorted descending right now. The table flips a
 * comparator's result for descending, so blanks flip first and stay last
 * either way (bug sweep S3): a Z-A sort shouldn't open on empty cells.
 */
export type IsDesc = () => boolean
const ASC: IsDesc = () => false

/** Blank (null) after every value whichever way it's sorted; null when neither is blank */
const nullsLast = (a: unknown, b: unknown, desc: IsDesc): number | null => {
  if (a == null && b == null) return 0
  const flip = desc() ? -1 : 1
  if (a == null) return flip
  if (b == null) return -flip
  return null
}

/**
 * A cell's value as text, null when blank. Most cells come back as text, but a
 * Files column is a number (a COUNT), so nothing here may assume a string.
 */
export function cellString(v: unknown): string | null {
  if (v == null) return null
  return typeof v === 'string' ? v : String(v)
}

export function numberCompare(columnId: number, desc: IsDesc = ASC): Cmp {
  return (ra, rb) => {
    const parse = (v: unknown) => {
      if (typeof v === 'number') return Number.isFinite(v) ? v : null
      const n = typeof v === 'string' && v.trim() !== '' ? Number(v.replace(/[$,]/g, '')) : NaN
      return isNaN(n) ? null : n
    }
    const a = parse(ra[`col_${columnId}`]), b = parse(rb[`col_${columnId}`])
    return nullsLast(a, b, desc) ?? (a! - b!)
  }
}

export function dateCompare(columnId: number, desc: IsDesc = ASC): Cmp {
  return (ra, rb) => {
    const a = cellString(ra[`col_${columnId}`]) || null, b = cellString(rb[`col_${columnId}`]) || null
    return nullsLast(a, b, desc) ?? (a! < b! ? -1 : a! > b! ? 1 : 0)
  }
}

/** Text A to Z, numbers inside it in order ("Unit 2" before "Unit 10"); an empty cell counts as blank */
export function textCompare(text: (r: GridRow) => string | null, desc: IsDesc = ASC): Cmp {
  return (ra, rb) => {
    const a = cellString(text(ra)) || null, b = cellString(text(rb)) || null
    return nullsLast(a, b, desc) ?? a!.localeCompare(b!, undefined, { numeric: true, sensitivity: 'base' })
  }
}

/** By a worked-out key (an age, days until, a priority's points); null is blank */
export function keyCompare(key: (r: GridRow) => number | string | null, desc: IsDesc = ASC): Cmp {
  return (ra, rb) => {
    const a = key(ra), b = key(rb)
    return nullsLast(a, b, desc) ?? (a! < b! ? -1 : a! > b! ? 1 : 0)
  }
}

/**
 * Remembers each record's sort key, so a sort works it out once per record
 * instead of twice per comparison (AUDIT-010: the deadline engine made a
 * 10,000-record sort take seconds). A record edit makes a new row object, so
 * its key is worked out again. Everything is forgotten when the counts and
 * readings arrive, the days off change, or the day turns over.
 */
export function memoKey<K>(key: (r: GridRow) => K): (r: GridRow) => K {
  let cache = new WeakMap<GridRow, { k: K }>()
  let ctx: unknown, cal: unknown, until = 0
  return (r) => {
    const c = useGridStore.getState().deadlineContext
    const w = useWorkspaceStore.getState().calendar
    const now = Date.now()
    if (c !== ctx || w !== cal || now >= until) {
      cache = new WeakMap()
      ctx = c; cal = w
      const d = new Date(now)
      until = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()
    }
    const hit = cache.get(r)
    if (hit) return hit.k
    const k = key(r)
    cache.set(r, { k })
    return k
  }
}

export function deadlineCompare(columnId: number, rule: ParsedAlertRule, desc: IsDesc = ASC): Cmp {
  const key = memoKey((r: GridRow): [number, number] => {
    const res = evaluateRuleForRow(rule, (r[`col_${columnId}`] as string | null) ?? null, r, columnId)
    if (res.state === 'done' || res.state === 'paused') return [2, 0]
    if (res.daysUntil === null) return [1, 0]
    return [0, res.daysUntil]
  })
  return (ra, rb) => {
    const [ba, da] = key(ra), [bb, db] = key(rb)
    // Nothing due, then done or paused, stay after the dates either way
    return ba !== bb ? (ba - bb) * (desc() ? -1 : 1) : da - db
  }
}

function ruleIdOf(col: Column | undefined): number | undefined {
  if (!col?.config) return undefined
  try { return (JSON.parse(col.config) as { alert_rule_id?: number }).alert_rule_id } catch { return undefined }
}

/**
 * What a "Days until" column counts to (R4). When its date has a deadline
 * rule, the stored date is when it was last done, so count to when it's due,
 * the same as the date's own chip. Done or paused: nothing to count.
 */
export function daysUntilSource(sourceId: number, row: GridRow, rules: readonly ParsedAlertRule[]): number | null {
  const { columns, hiddenColumns } = useGridStore.getState()
  const source = columns.find(c => c.id === sourceId) ?? hiddenColumns.find(c => c.id === sourceId)
  const value = (row[`col_${sourceId}`] as string | null | undefined) || null
  const ruleId = ruleIdOf(source)
  const rule = ruleId !== undefined ? rules.find(r => r.id === ruleId) : undefined
  if (rule) {
    const res = evaluateRuleForRow(rule, value, row, sourceId)
    return res.state === 'done' || res.state === 'paused' ? null : res.daysUntil
  }
  return value ? computeDaysUntil(value) : null
}
