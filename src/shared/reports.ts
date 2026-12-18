/**
 * Saved reports (generalization W10 §6): what each row of the report is
 * (records, notes, appointments or deadlines), filters, an optional date
 * range, up to two groupings and up to six values. Fields are named by id
 * ("col:12", "act:date") and checked against what the list actually has.
 */
import { z } from 'zod'
import { textLength } from './textLength'
import { toYmd } from './ymd'
import { parseNumberCell } from './numbers'
import { unhandledCase } from './assertNever'
import { yearStartMonth, ourYearOf, ourQuarterOf, ourYearBounds, ourQuarterBounds, ourYearLabel, ourQuarterLabel, monthName } from './dates'

export const REPORT_SOURCES = ['records', 'activities', 'appointments', 'deadlines'] as const
export type ReportSource = typeof REPORT_SOURCES[number]

export type ReportFieldKind = 'text' | 'number' | 'currency' | 'date'

export interface ReportField {
  id: string
  label: string
  kind: ReportFieldKind
  /** Where it comes from, for grouping the picker ("Record", "Note"…) */
  group: string
  /** The choices a status, dropdown, checkbox or type field can hold, in their own order */
  options?: string[]
  /** The record's name, its stage, or a number Pulse works out (not worth adding up) */
  hint?: 'name' | 'stage' | 'derived'
}

export const DATE_BUCKETS = ['day', 'week', 'month', 'quarter', 'year'] as const
export type DateBucket = typeof DATE_BUCKETS[number]
export const DATE_PRESETS = ['this_month', 'last_month', 'this_quarter', 'this_year', 'last_year', 'next_7_days', 'next_30_days', 'next_90_days', 'next_n_days', 'due_n_days', 'last_n_days', 'year_to_date'] as const
export type DatePreset = typeof DATE_PRESETS[number]
/** Ranges that look ahead from today: only for dates something is due on (persona study R7) */
export const FORWARD_PRESETS = ['next_7_days', 'next_30_days', 'next_90_days', 'next_n_days', 'due_n_days'] as const satisfies readonly DatePreset[]
/** The ranges that take a number of days the person types */
export const DAYS_PRESETS = ['next_n_days', 'due_n_days', 'last_n_days'] as const satisfies readonly DatePreset[]
/** How many days "next N days" and "last N days" may take */
export const RANGE_DAYS = { min: 1, max: 730, default: 30 } as const
/** Whether a preset takes a typed number of days */
export function takesDays(preset: DatePreset | undefined): boolean { return (DAYS_PRESETS as readonly string[]).includes(preset ?? '') }
/** The number of days a range uses (a saved range without one reads as the default) */
export function rangeDays(range: { days?: number } | undefined): number {
  const n = range?.days
  return typeof n === 'number' && Number.isInteger(n) && n >= RANGE_DAYS.min && n <= RANGE_DAYS.max ? n : RANGE_DAYS.default
}
/** The date fields that say when something is due or will happen: a deadline's due date, an appointment's day */
export const DUE_DATE_FIELDS: readonly string[] = ['dl:due', 'appt:date']
/** Whether a range can look ahead on this field */
export function forwardPresetFits(fieldId: string): boolean { return DUE_DATE_FIELDS.includes(fieldId) }
export const VALUE_FNS = ['count', 'sum', 'avg', 'min', 'max'] as const
export type ValueFn = typeof VALUE_FNS[number]

export const REPORT_OPERATORS = ['contains', 'not_contains', 'equals', 'not_equals', 'starts_with', 'is_empty', 'is_not_empty', 'gt', 'lt', 'before', 'after'] as const
export type ReportOperator = (typeof REPORT_OPERATORS)[number]

export const REPORT_LIMITS = { sourceRows: 50_000, outputRows: 2_000, timeoutMs: 5_000, filters: 20, groupBy: 2, values: 6, columns: 30, lists: 20 } as const

/** Whether every filter must hold ("all", the default) or any one of them ("any") */
export const FILTER_MATCHES = ['all', 'any'] as const
export type FilterMatch = typeof FILTER_MATCHES[number]

const fieldId = z.string().regex(/^[a-z_]+(:[a-z0-9_]+){0,2}$/).check(textLength({ max: 80 }))
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const filterSchema = z.object({ field: fieldId, operator: z.enum(REPORT_OPERATORS), value: z.string().check(textLength({ max: 500 })) })
/** A number grouping's ranges: the top of each range, in order ([30, 60] = 30 or less, 31 to 60, 61 or more) */
export const RANGE_LIMITS = { count: 10, min: -1_000_000, max: 1_000_000 } as const
const rangesSchema = z.array(z.number().int().min(RANGE_LIMITS.min).max(RANGE_LIMITS.max)).min(1).max(RANGE_LIMITS.count)
  .refine(r => r.every((v, i) => i === 0 || v > r[i - 1]!), { message: 'Give the ranges from smallest to largest.' })

export const reportConfigSchema = z.object({
  source: z.enum(REPORT_SOURCES),
  includeArchived: z.boolean().optional(),
  filters: z.array(filterSchema).max(REPORT_LIMITS.filters).default([]),
  dateRange: z.object({
    field: fieldId,
    from: ymd.optional(),
    to: ymd.optional(),
    preset: z.enum(DATE_PRESETS).optional(),
    /** "next N days" / "last N days": how many */
    days: z.number().int().min(RANGE_DAYS.min).max(RANGE_DAYS.max).optional(),
  }).optional(),
  groupBy: z.array(z.object({ field: fieldId, bucket: z.enum(DATE_BUCKETS).optional(), ranges: rangesSchema.optional() })).max(REPORT_LIMITS.groupBy).default([]),
  values: z.array(z.object({ fn: z.enum(VALUE_FNS), field: fieldId.optional(), label: z.string().check(textLength({ max: 60 })).optional() })).max(REPORT_LIMITS.values).default([]),
  columns: z.array(fieldId).max(REPORT_LIMITS.columns).optional(),
  sort: z.object({ field: z.string().check(textLength({ max: 80 })), dir: z.enum(['asc', 'desc']) }).optional(),
  /** One line on the question it answers ("Which estimates still need a call back?") */
  about: z.string().check(textLength({ max: 200 })).optional(),
  /** Deadlines from these lists too (besides the report's own), with the list as a field */
  lists: z.array(z.number().int().positive()).max(REPORT_LIMITS.lists).optional(),
  /** "any": a line counts when one filter holds; left out (or "all"): every filter must */
  match: z.enum(FILTER_MATCHES).optional(),
  /** "…and any of these": a second group of filters, at least one of which must hold too */
  anyOf: z.array(filterSchema).max(REPORT_LIMITS.filters).optional(),
})
export type ReportConfig = z.infer<typeof reportConfigSchema>

export interface SavedReport {
  id: number
  name: string
  grid_id: number
  config: ReportConfig
  created_at: string
  updated_at: string
}

export interface ReportColumn {
  key: string
  label: string
  kind: ReportFieldKind
  /** Dates grouped by month, week…: the cells hold "2026-10", "2026 Q4" and so on */
  bucket?: DateBucket
  /** Explicit sum of this displayed detail field, keyed into ReportResult.totals. */
  sumKey?: string
}

export type ReportCell = string | number | null

/** A link on a report's list, and whether its columns can be shown (one record per line) or why not */
export interface ReportLinkNote {
  linkColumnId: number
  linkName: string
  otherListName: string
  offered: boolean
  why?: string
}

export interface ReportResult {
  columns: ReportColumn[]
  rows: Array<Record<string, ReportCell>>
  /** Each value over everything that matched (for a totals line) */
  totals: Record<string, ReportCell>
  /** How many source items matched the filters */
  matched: number
  /** Stopped at a limit; the note says which */
  truncated: string | null
}

export const SOURCE_LABELS: Record<ReportSource, string> = {
  records: '{record:many}',
  activities: '{activity:many}',
  appointments: '{appointment:many}',
  deadlines: 'deadlines',
}

/** One line of each source, for "Counting 1 …" */
export const SOURCE_LABELS_ONE: Record<ReportSource, string> = {
  records: '{record}',
  activities: '{activity}',
  appointments: '{appointment}',
  deadlines: 'deadline',
}

export const FN_LABELS: Record<ValueFn, string> = { count: 'How many', sum: 'Total', avg: 'Average', min: 'Lowest', max: 'Highest' }

export function valueKey(i: number): string { return `v${i}` }

/** The column heading for a value, e.g. "Total Parts" */
export function valueLabel(v: ReportConfig['values'][number], fields: ReportField[]): string {
  if (v.label?.trim()) return v.label.trim()
  if (v.fn === 'count') return FN_LABELS.count
  const f = fields.find(x => x.id === v.field)
  return `${FN_LABELS[v.fn]} ${f?.label ?? ''}`.trim()
}

const pad = (n: number) => String(n).padStart(2, '0')

/**
 * A date's group label for a bucket; weeks start on the day chosen in Settings
 * (Sunday by default, A21a-10). Years and quarters are the workspace's
 * (`yearStart`, Settings → "Our year starts in"): with January they're the
 * calendar's ("2026", "2026 Q4"); with another month the key names the year
 * by the calendar year it starts in and the month ("2026 FY07", "2026 FY07 Q1"),
 * so it sorts in order and reads as "Jul 2026 – Jun 2027" (formatReportCell).
 */
export function bucketDate(ymdValue: string, bucket: DateBucket = 'day', weekStart: 'sunday' | 'monday' = 'sunday', yearStart = 1): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymdValue)
  if (!m || !toYmd(ymdValue)) return ymdValue
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const start = yearStartMonth(yearStart)
  switch (bucket) {
    case 'year': return start === 1 ? String(y) : `${ourYearOf(y, mo, start)} FY${pad(start)}`
    case 'quarter': {
      if (start === 1) return `${y} Q${Math.ceil(mo / 3)}`
      const q = ourQuarterOf(y, mo, start)
      return `${q.year} FY${pad(start)} Q${q.quarter}`
    }
    case 'month': return `${y}-${pad(mo)}`
    case 'week': {
      const dt = new Date(y, mo - 1, d)
      dt.setDate(dt.getDate() - (weekStart === 'monday' ? (dt.getDay() + 6) % 7 : dt.getDay()))
      return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`
    }
    case 'day': return `${y}-${pad(mo)}-${pad(d)}`
    default:
      // A bucket added without a case fails typecheck; saved reports are checked against DATE_BUCKETS
      unhandledCase(bucket)
      return `${y}-${pad(mo)}-${pad(d)}`
  }
}

/**
 * First and last day of a preset range, relative to today; `days` is for the
 * next / last N days. Years and quarters are the workspace's (`yearStart`,
 * 1 = January, the calendar's).
 */
export function presetRange(preset: DatePreset, today: Date = new Date(), days: number = RANGE_DAYS.default, yearStart = 1): { from: string; to: string } {
  const y = today.getFullYear(), m = today.getMonth()
  const day = (dt: Date) => `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`
  const start = yearStartMonth(yearStart)
  switch (preset) {
    case 'last_month': return { from: day(new Date(y, m - 1, 1)), to: day(new Date(y, m, 0)) }
    case 'this_quarter': return ourQuarterBounds(day(today), start)
    case 'this_year': return ourYearBounds(day(today), start)
    case 'last_year': return ourYearBounds(day(today), start, -1)
    // From the first day of the year through today
    case 'year_to_date': return { from: ourYearBounds(day(today), start).from, to: day(today) }
    case 'this_month': return { from: day(new Date(y, m, 1)), to: day(new Date(y, m + 1, 0)) }
    // From today through the Nth day after it, like the dashboard's Next 7 / 30 days
    case 'next_7_days': return { from: day(today), to: day(new Date(y, m, today.getDate() + 7)) }
    case 'next_30_days': return { from: day(today), to: day(new Date(y, m, today.getDate() + 30)) }
    case 'next_90_days': return { from: day(today), to: day(new Date(y, m, today.getDate() + 90)) }
    case 'next_n_days': return { from: day(today), to: day(new Date(y, m, today.getDate() + days)) }
    // Everything already overdue, and what's due in the next N days
    case 'due_n_days': return { from: '0000-01-01', to: day(new Date(y, m, today.getDate() + days)) }
    // From the Nth day before today through today, the mirror of the next N days
    case 'last_n_days': return { from: day(new Date(y, m, today.getDate() - days)), to: day(today) }
    default:
      // A preset added without a case fails typecheck; saved reports are checked against DATE_PRESETS
      unhandledCase(preset)
      return { from: day(new Date(y, m, 1)), to: day(new Date(y, m + 1, 0)) }
  }
}

export function toNumber(v: ReportCell): number | null {
  if (v === null || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  return parseNumberCell(String(v))
}

/** Operators that compare against a value (the rest stand alone) */
export function filterNeedsValue(operator: ReportOperator): boolean {
  return operator !== 'is_empty' && operator !== 'is_not_empty'
}

/** A filter still waiting for its value doesn't narrow anything yet */
export function isFilterActive(f: { operator: ReportOperator; value?: string }): boolean {
  return !filterNeedsValue(f.operator) || (typeof f.value === 'string' && f.value.trim() !== '')
}

/** A line passes the filters: all of them, or (match "any") at least one; no filters pass everything */
export function passesFilters(match: FilterMatch | undefined, results: boolean[], anyOf: boolean[] = []): boolean {
  if (anyOf.length > 0 && !anyOf.some(Boolean)) return false
  if (results.length === 0) return true
  return match === 'any' ? results.some(Boolean) : results.every(Boolean)
}

/** A number's group among a grouping's ranges: "30 or less", "31 to 60", "61 or more" */
export function rangeGroupLabel(n: number, ranges: readonly number[]): string {
  const labels = rangeGroupLabels(ranges)
  const i = ranges.findIndex(top => n <= top)
  return labels[i === -1 ? ranges.length : i]!
}

/** Every range's label, smallest first (the order the lines go in) */
export function rangeGroupLabels(ranges: readonly number[]): string[] {
  const fmt = (n: number) => n.toLocaleString('en-US')
  return [
    `${fmt(ranges[0]!)} or less`,
    ...ranges.slice(1).map((top, i) => `${fmt(ranges[i]! + 1)} to ${fmt(top)}`),
    `${fmt(ranges[ranges.length - 1]! + 1)} or more`,
  ]
}

/** Whether one value passes one filter (case-insensitive text; numbers and dates compared as such) */
export function matchReportFilter(raw: ReportCell, kind: ReportFieldKind, operator: ReportOperator, value: string): boolean {
  const text = raw === null ? '' : String(raw)
  const a = text.toLowerCase(), b = value.trim().toLowerCase()
  switch (operator) {
    case 'is_empty': return text.trim() === ''
    case 'is_not_empty': return text.trim() !== ''
    case 'equals':
      if (kind === 'number' || kind === 'currency') { const n = toNumber(raw), m = toNumber(value); return n !== null && m !== null ? n === m : a === b }
      return a === b
    case 'not_equals': return !matchReportFilter(raw, kind, 'equals', value)
    case 'contains': return a.includes(b)
    case 'not_contains': return !a.includes(b)
    case 'starts_with': return a.startsWith(b)
    case 'gt': case 'lt': {
      const n = toNumber(raw), m = toNumber(value)
      if (n === null || m === null) return false
      return operator === 'gt' ? n > m : n < m
    }
    case 'before': case 'after': {
      const d = toYmd(text)
      if (!d || toYmd(b) !== b) return false
      return operator === 'before' ? d < b : d > b
    }
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2026-07-31" → "Jul 31, 2026"; anything else unchanged */
export function formatYmd(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v)
  return m && toYmd(v) ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : v
}

/** The group for records with nothing in that field: "(no status)", not "(blank)" (UX D-44) */
export function noValueLabel(fieldLabel: string): string {
  return `(no ${fieldLabel.toLowerCase()})`
}
const NO_VALUE = /^\(no [^()]*\)$/
/** Whether a report cell is the "(no …)" group or empty: these sort last */
export function isNoValue(v: ReportCell): boolean {
  return v === null || v === '' || (typeof v === 'string' && NO_VALUE.test(v))
}

/** One footer for the screen, print and PDF. Detail CSVs stay one line per match
 * so a spreadsheet summing a column doesn't also count the displayed total. */
export function reportFooter(result: ReportResult): string[] | null {
  const { columns, rows, totals, matched, truncated } = result
  if (!rows.length || !columns.some(c => c.sumKey || (rows.length > 1 && Object.hasOwn(totals, c.key)))) return null
  const label = truncated ? `Total for ${matched.toLocaleString('en-US')} ${matched === 1 ? 'match' : 'matches'}` : 'Total'
  return columns.map((column, index) => {
    const key = column.sumKey ?? column.key
    if (!Object.hasOwn(totals, key)) return index === 0 ? label : ''
    const value = formatReportCell(totals[key] ?? null, column.kind, column.bucket)
    // With only a money column there is nowhere else for a label.
    return index === 0 ? `${label} ${value}` : value
  })
}

/** Give paper-sized pages the same columns, lines and totals in Print and Save as PDF.
 * Keep a repeated name when there is one, and number the same lines throughout the
 * report. Adjacent rows can have identical names. Never repeat a money column. */
export function reportPrintSections(result: ReportResult) {
  const maxFields = 8
  const { columns, rows } = result
  const first = columns[0]
  const split = columns.length > maxFields
  const repeat = split && first?.kind === 'text' ? [first] : []
  const remaining = columns.slice(repeat.length)
  const count = Math.max(1, Math.ceil(remaining.length / (maxFields - repeat.length)))
  const size = Math.ceil(remaining.length / count)
  const line: ReportColumn = { key: 'print:line', label: 'Line', kind: 'number' }
  return Array.from({ length: count }, (_, index) => {
    const fields = [...repeat, ...remaining.slice(index * size, (index + 1) * size)]
    const footer = reportFooter({ ...result, columns: fields })
    return {
      part: split ? `Part ${index + 1} of ${count}` : '',
      columns: split ? [line, ...fields] : fields,
      body: rows.map((row, i) => {
        const cells = fields.map(c => formatReportCell(row[c.key] ?? null, c.kind, c.bucket))
        return split ? [String(i + 1), ...cells] : cells
      }),
      footer: split && footer ? ['', ...footer] : footer,
    }
  })
}

// Keep entered fractions visible in detail lines. Two $1.005 entries add up
// to $2.01, but rounding each to $1.01 makes the printed total look wrong.
const reportMoney = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 8 })
const reportNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 8 })

/** A value as people read it. Dates and date groups are spelled out ("Oct 2026", "Week of Oct 4, 2026"); the CSV keeps the raw values */
export function formatReportCell(v: ReportCell, kind: ReportFieldKind, bucket?: DateBucket): string {
  if (v === null || v === '') return '—'
  if (typeof v === 'number') {
    return (kind === 'currency' ? reportMoney : reportNumber).format(v)
  }
  if (kind !== 'date' || isNoValue(v)) return v
  switch (bucket) {
    case 'month': { const m = /^(\d{4})-(\d{2})$/.exec(v); return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : v }
    case 'quarter': {
      const ours = /^(\d{4}) FY(\d{2}) Q([1-4])$/.exec(v)
      if (ours) return ourQuarterLabel(Number(ours[1]), Number(ours[3]), yearStartMonth(ours[2]))
      const m = /^(\d{4}) (Q\d)$/.exec(v); return m ? `${m[2]} ${m[1]}` : v
    }
    case 'week': return /^\d{4}-\d{2}-\d{2}$/.test(v) ? `Week of ${formatYmd(v)}` : v
    case 'year': { const ours = /^(\d{4}) FY(\d{2})$/.exec(v); return ours ? ourYearLabel(Number(ours[1]), yearStartMonth(ours[2])) : v }
    case 'day': case undefined: return formatYmd(v.slice(0, 10))
    default:
      unhandledCase(bucket)
      return formatYmd(v.slice(0, 10))
  }
}

/** Which operators make sense for a field (fields with a fixed set of choices: is / isn't) */
export function operatorsFor(kind: ReportFieldKind, hasOptions = false): ReportOperator[] {
  if (hasOptions) return ['equals', 'not_equals', 'is_empty', 'is_not_empty']
  if (kind === 'date') return ['before', 'after', 'equals', 'is_empty', 'is_not_empty']
  if (kind === 'number' || kind === 'currency') return ['equals', 'not_equals', 'gt', 'lt', 'is_empty', 'is_not_empty']
  return ['contains', 'not_contains', 'equals', 'not_equals', 'starts_with', 'is_empty', 'is_not_empty']
}

export const OPERATOR_LABELS: Record<ReportOperator, string> = {
  contains: 'contains', not_contains: "doesn't contain", equals: 'is', not_equals: "isn't", starts_with: 'starts with',
  is_empty: 'is empty', is_not_empty: 'is filled in', gt: 'is more than', lt: 'is less than', before: 'is before', after: 'is after',
}

// ── Deadline states in the screen's words (persona study R7) ─────────────

/**
 * Most urgent first: the labels Pulse's rules and the engine use. A report grouped
 * by state reads top-down; labels a rule made up follow, alphabetically.
 */
export const DEADLINE_STATE_ORDER: readonly string[] = [
  'Overdue', 'Due today', 'Due', 'Urgent', 'Due soon', 'Approaching', 'Coming up', 'Upcoming', 'On track', 'Paused', 'Done', 'Nothing due',
]

/** Labels in DEADLINE_STATE_ORDER's order, the rest after them alphabetically, each once */
export function orderStateLabels(labels: Iterable<string>): string[] {
  const set = [...new Set([...labels].map(l => l.trim()).filter(Boolean))]
  const known = DEADLINE_STATE_ORDER.filter(l => set.includes(l))
  const rest = set.filter(l => !DEADLINE_STATE_ORDER.includes(l)).sort((a, b) => a.localeCompare(b, 'en-US'))
  return [...known, ...rest]
}

/** A rule's colour thresholds as stored (JSON), the readable ones only */
export function parseThresholds(raw: string | null | undefined): Array<{ daysBefore: number; label: string }> {
  if (!raw) return []
  try {
    const list = JSON.parse(raw) as unknown
    if (!Array.isArray(list)) return []
    return list.flatMap((t: unknown) => {
      const o = t as { daysBefore?: unknown; label?: unknown }
      return typeof o?.daysBefore === 'number' && typeof o.label === 'string' && o.label.trim() ? [{ daysBefore: o.daysBefore, label: o.label.trim() }] : []
    })
  } catch { return [] }
}

/**
 * The label a deadline's colour carries on the grid and the dashboard: the
 * tightest threshold it's inside (the same match as getMatchingThreshold), or
 * null when the rule has none that applies.
 */
export function thresholdLabel(daysUntil: number, thresholds: Array<{ daysBefore: number; label: string }>): string | null {
  const sorted = [...thresholds].sort((a, b) => a.daysBefore - b.daysBefore)
  return sorted.find(t => daysUntil <= t.daysBefore)?.label ?? null
}

// ── Sensible defaults for the builder ─────────────────────────────────────

/** What a new filter starts on: the stage, then a field with choices, then the name, never a date */
export function defaultFilterField(fields: ReportField[]): ReportField | undefined {
  return fields.find(f => f.hint === 'stage') ?? fields.find(f => f.options?.length) ?? fields.find(f => f.hint === 'name')
    ?? fields.find(f => f.kind === 'text') ?? fields[0]
}

/** What a new grouping starts on: the source's own kind (note type, status, deadline), the stage, a field with choices; dates last */
export function defaultGroupField(fields: ReportField[], source: ReportSource, taken: string[] = []): ReportField | undefined {
  const free = fields.filter(f => !taken.includes(f.id))
  const own: Partial<Record<ReportSource, string>> = { activities: 'act:type', appointments: 'appt:status', deadlines: 'dl:rule' }
  return free.find(f => f.id === own[source]) ?? free.find(f => f.hint === 'stage') ?? free.find(f => f.options?.length)
    ?? free.find(f => f.kind === 'text' && f.hint !== 'name') ?? free.find(f => f.kind === 'date') ?? free[0]
}

/** What a new total starts on: money first, then a real number; never a number Pulse works out (days in stage) */
export function defaultValueField(fields: ReportField[]): ReportField | undefined {
  const real = fields.filter(f => f.hint !== 'derived')
  return real.find(f => f.kind === 'currency') ?? real.find(f => f.kind === 'number')
}

const PRESET_WORDS: Record<DatePreset, string> = {
  this_month: 'this month', last_month: 'last month', this_quarter: 'this quarter', this_year: 'this year', last_year: 'last year',
  next_7_days: 'in the next 7 days', next_30_days: 'in the next 30 days', next_90_days: 'in the next 90 days',
  next_n_days: 'in the next {n} days', last_n_days: 'in the last {n} days', year_to_date: 'so far this year',
  due_n_days: 'overdue or in the next {n} days',
}
/** The presets that follow "Our year starts in" */
const YEAR_PRESETS: readonly DatePreset[] = ['this_quarter', 'this_year', 'last_year', 'year_to_date']
/** Whether a preset is counted in the workspace's year */
export function followsYearStart(preset: DatePreset | undefined): boolean { return YEAR_PRESETS.includes(preset ?? 'this_month') }
/** How a year-based range reads when the year doesn't start in January: "this year (starting in July)" */
function yearPresetWords(preset: DatePreset, start: number): string {
  const month = monthName(start)
  switch (preset) {
    case 'this_quarter': return 'this quarter of your year'
    case 'this_year': return `this year (starting in ${month})`
    case 'last_year': return `last year (starting in ${month})`
    case 'year_to_date': return `so far this year (since ${month} 1)`
    default: return PRESET_WORDS[preset]
  }
}
/** A preset range in words, with its number of days: "in the next 60 days"; years follow `yearStart` (1 = January) */
export function presetWords(range: { preset?: DatePreset; days?: number }, yearStart = 1): string {
  if (!range.preset) return ''
  const start = yearStartMonth(yearStart)
  if (start !== 1 && followsYearStart(range.preset)) return yearPresetWords(range.preset, start)
  const n = rangeDays(range)
  const template = PRESET_WORDS[range.preset] ?? String(range.preset).replace(/_/g, ' ')
  return template.replace('{n} days', n === 1 ? 'day' : `${n} days`)
}
const BUCKET_WORDS: Record<DateBucket, string> = { day: 'per day', week: 'per week', month: 'per month', quarter: 'per quarter', year: 'per year' }
/** A year or quarter group in words when the year doesn't start in January: "year, starting in July", "quarter of your year"; null otherwise */
export function ourBucketWord(bucket: DateBucket, yearStart: number): string | null {
  const start = yearStartMonth(yearStart)
  if (start === 1) return null
  return bucket === 'year' ? `year, starting in ${monthName(start)}` : bucket === 'quarter' ? 'quarter of your year' : null
}

/** A name for a report from its settings: "Jobs by Stage", "Notes per month", "Total Estimate by Stage" */
export function suggestReportName(config: ReportConfig, fields: ReportField[], sourceWord: string, yearStart = 1): string {
  const label = (id: string) => fields.find(f => f.id === id)?.label ?? ''
  const what = config.values.length === 1 && config.values[0]!.fn !== 'count' ? valueLabel(config.values[0]!, fields) : sourceWord
  const groups = config.groupBy.map(g => {
    if (!g.bucket) return `by ${label(g.field)}`
    const ours = ourBucketWord(g.bucket, yearStart)
    return ours ? `per ${ours}` : BUCKET_WORDS[g.bucket]
  })
  let name = groups.length ? `${what} ${groups.join(' and ').replace(/ and by /g, ' and ')}` : config.columns?.length ? `${sourceWord} list` : `How many ${sourceWord.toLowerCase()}`
  if (config.dateRange?.preset) name += `, ${presetWords(config.dateRange, yearStart)}`
  return (name.charAt(0).toUpperCase() + name.slice(1)).slice(0, 100)
}

/** The preview and the two printable versions must cover both groups. */
function filterDescriptions(config: ReportConfig, fields: ReportField[]) {
  const describe = (filter: ReportConfig['filters'][number]) => {
    const field = fields.find(item => item.id === filter.field)
    const value = field?.kind === 'date' ? formatYmd(filter.value) : filter.value
    return `${field?.label ?? filter.field} ${OPERATOR_LABELS[filter.operator]}${filterNeedsValue(filter.operator) ? ` ${value}` : ''}`
  }
  return {
    conds: config.filters.filter(isFilterActive).map(describe),
    anyConds: (config.anyOf ?? []).filter(isFilterActive).map(describe),
  }
}

/** One line saying what a report covers, for the PDF: "Jobs · Stage is Done · Date added: this month" */
export function describeReport(config: ReportConfig, fields: ReportField[], listName: string, sourceWord: string, yearStart = 1): string {
  const label = (id: string) => fields.find(f => f.id === id)?.label ?? id
  const parts = [config.source === 'records' ? listName : `${sourceWord} in ${listName}`]
  const { conds, anyConds } = filterDescriptions(config, fields)
  // "Any of" reads as one part, so the dots between parts still mean "and"
  if (config.match === 'any' && conds.length > 1) parts.push(`any of: ${conds.join('; ')}`)
  else parts.push(...conds)
  if (anyConds.length) parts.push(anyConds.length > 1 ? `(${orList(anyConds)})` : anyConds[0]!)
  if (config.dateRange) {
    const r = config.dateRange
    const when = r.preset ? presetWords(r, yearStart) : [r.from && `from ${formatYmd(r.from)}`, r.to && `to ${formatYmd(r.to)}`].filter(Boolean).join(' ') || 'any time'
    parts.push(`${label(r.field)}: ${when}`)
  }
  // A year or quarter group says whose year it is
  const ourGroups = [...new Set(config.groupBy.flatMap(g => {
    const w = g.bucket ? ourBucketWord(g.bucket, yearStart) : null
    return w ? [w] : []
  }))]
  if (ourGroups.length) parts.push(`by ${ourGroups.join(' and ')}`)
  if (config.includeArchived) parts.push('including archived')
  return parts.join(' · ')
}

const VALUE_WORDS: Record<ValueFn, string> = { count: 'how many', sum: 'the total', avg: 'the average', min: 'the lowest', max: 'the highest' }
const BUCKET_NOUNS: Record<DateBucket, string> = { day: 'day', week: 'week', month: 'month', quarter: 'quarter', year: 'year' }

function andList(xs: string[]): string {
  return xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`
}

function orList(xs: string[]): string {
  return xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}`
}

/** The lists a report covers, in words: "Jobs", "Jobs, Estimates and Invoices" */
export function reportListNames(names: string[]): string {
  return andList(names.filter(Boolean))
}

/**
 * The report in a sentence, for people who don't think in "group by":
 * "Counting 10 jobs, one line per Stage, showing how many and the total Estimate."
 */
export function explainReport(config: ReportConfig, fields: ReportField[], sourceWord: { one: string; many: string }, listName: string, matched: number | null = null, yearStart = 1): string {
  const label = (id: string) => fields.find(f => f.id === id)?.label ?? id
  // Both forms come from the words: "1 property", "1 child", not a guess at the plural
  const src = sourceWord.many.toLowerCase()
  const what = matched === null ? src : `${matched.toLocaleString('en-US')} ${matched === 1 ? sourceWord.one.toLowerCase() : src}`
  const listing = config.groupBy.length === 0 && !!config.columns?.length
  let s = `${listing ? 'Listing' : 'Counting'} ${what}${config.source === 'records' ? '' : ` in ${listName}`}`
  const { conds, anyConds } = filterDescriptions(config, fields)
  if (conds.length) s += ` where ${config.match === 'any' && conds.length > 1 ? `${orList(conds)} (any of these)` : conds.join(' and ')}`
  if (anyConds.length) s += `${conds.length ? ', and' : ' where'} ${anyConds.length > 1 ? `${orList(anyConds)} (any of these)` : anyConds[0]}`
  if (config.includeArchived) s += ', including archived'
  // A note's or appointment's own date goes without saying; any other date is named
  const obvious = (id: string) => id === 'act:date' || id === 'appt:date' || id === 'dl:due'
  if (config.dateRange) {
    const r = config.dateRange
    const when = r.preset ? presetWords(r, yearStart) : [r.from && `from ${formatYmd(r.from)}`, r.to && `to ${formatYmd(r.to)}`].filter(Boolean).join(' ')
    const sameAsGroup = config.groupBy.some(g => g.field === r.field)
    if (when) s += obvious(r.field) || sameAsGroup ? `, ${when}` : `, with ${label(r.field)} ${when}`
  }
  if (config.groupBy.length) {
    // "year of Visit date (starting in July)": whose year it is goes last
    const start = yearStartMonth(yearStart)
    const whose = (b: DateBucket) => start === 1 ? '' : b === 'year' ? ` (starting in ${monthName(start)})` : b === 'quarter' ? ' (of your year)' : ''
    s += `, one line per ${andList(config.groupBy.map(g => g.bucket ? `${BUCKET_NOUNS[g.bucket]}${obvious(g.field) ? '' : ` of ${label(g.field)}`}${whose(g.bucket)}` : g.ranges ? `range of ${label(g.field)}` : label(g.field)))}`
  } else if (listing) {
    s += `, showing ${andList(config.columns!.map(label))}`
    const sums = config.columns!.filter(id => config.values.some(value => value.fn === 'sum' && value.field === id))
    if (sums.length) s += `, with ${sums.length === 1 ? 'a total' : 'totals'} for ${andList(sums.map(label))}`
    return `${s}.`
  }
  const values = config.values.length ? config.values : [{ fn: 'count' as const }]
  s += `, showing ${andList(values.map(v => v.fn === 'count' ? VALUE_WORDS.count : `${VALUE_WORDS[v.fn]} ${label(v.field ?? '')}`))}`
  return `${s}.`
}

/** A grouped report with one grouping and a number to show can also be drawn as bars */
export function chartableReport(config: ReportConfig, result: ReportResult): boolean {
  return config.groupBy.length === 1 && result.rows.length >= 2 && result.rows.length <= 40
    && result.columns.some(c => /^v\d+$/.test(c.key) && (c.kind === 'number' || c.kind === 'currency'))
}
