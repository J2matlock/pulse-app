/**
 * Worked-out columns: "Summary of linked records" (column type `summary`)
 * and "Calculated" (`formula`). Neither holds a value of its own: main works
 * the value out on every read, inside the same SQL that loads the list
 * (src/main/worked-out.ts), so the list, the record page, reports, letters,
 * exports and deadline rules all read one answer.
 *
 * Their settings live in the column's JSON config, under `summary` or
 * `formula`. This file holds those settings' shapes, the plain words that
 * describe them, and what each one "acts as" (a number, money or a date) so
 * sorting, filters, colours, totals and exports treat it like that type.
 */
import { z } from 'zod'
import type { ColumnType } from './columnTraits'
import { unhandledCase } from './assertNever'
import { textLength } from './textLength'
import { formatDue } from './deadlineEngine'
import { FORMULA_MAX_LENGTH, type FormulaColumn } from './formula'
import { columnTypeLabel } from './columnTypes'
import { ourYearBounds } from './dates'

/** What a summary shows, in the order the editor offers them */
export const SUMMARY_SHOWS = ['count', 'total', 'earliest', 'latest', 'last_value', 'next_due'] as const
export type SummaryShow = typeof SUMMARY_SHOWS[number]

/** Which dates count, worked out from today each time the list loads */
export const SUMMARY_PERIODS = ['this_month', 'this_year', 'last_days', 'next_days', 'between'] as const
export type SummaryPeriod = typeof SUMMARY_PERIODS[number]

/**
 * A second date limit on a summary's linked records ("…and its Starts on is
 * today or earlier"): on or before today, on or after today, or one of the
 * periods above that count from today
 */
export const SUMMARY_LIMITS = ['to_today', 'from_today', 'this_month', 'this_year', 'last_days', 'next_days'] as const
export type SummaryLimit = typeof SUMMARY_LIMITS[number]

export const FORMULA_RESULTS = ['number', 'currency'] as const
export type FormulaResult = typeof FORMULA_RESULTS[number]
export const FORMULA_MAX_DECIMALS = 4

/** What a "most recent" value acts as, set when it's saved from the column it shows */
export const SUMMARY_VALUE_AS = ['number', 'currency', 'date', 'text'] as const

const id = z.number().int().positive()

const whereSchema = z.object({
  column_id: id,
  op: z.enum(['is', 'is_not']),
  values: z.array(z.string().check(textLength({ max: 200 }))).min(1).max(50),
}).strict()

export const summaryConfigSchema = z.object({
  /** The link summed up; not used when counting the record's own notes */
  link_type_id: id.optional(),
  direction: z.enum(['forward', 'backward']).optional(),
  /** Count this record's own notes of these kinds (activity type keys) instead of linked records */
  notes: z.object({ types: z.array(z.string().regex(/^[a-z0-9_]{1,30}$/)).min(1).max(20) }).strict().optional(),
  show: z.enum(SUMMARY_SHOWS),
  /** The column on the linked list that's added up, whose earliest/latest date is shown, or whose most recent value is */
  column_id: id.optional(),
  /** "The most recent": the linked record with the latest date in this column (on the linked list) */
  by_column_id: id.optional(),
  /** Only linked records whose dropdown, status or checkbox is (not) one of these */
  where: whereSchema.optional(),
  /** ...and also this one: both must hold ("of this coverage, and not Replaced") */
  and: whereSchema.optional(),
  /** Only linked records (or notes) whose date falls in this period */
  within: z.object({
    /** The linked list's date; notes use the day they happened */
    column_id: id.optional(),
    period: z.enum(SUMMARY_PERIODS),
    days: z.number().int().min(1).max(3650).optional(),
    /** 'between': from and to these date columns on the record itself; a blank or missing end is open */
    from_column_id: id.optional(),
    to_column_id: id.optional(),
  }).strict().optional(),
  /** ...and also a second date of the linked records, in its own limit ("and already started") */
  and_within: z.object({
    column_id: id,
    period: z.enum(SUMMARY_LIMITS),
    days: z.number().int().min(1).max(3650).optional(),
  }).strict().optional(),
  /** A total of a money column shows as money (set when it's saved) */
  money: z.boolean().optional(),
  /** A most recent value: what it acts as (set when it's saved) */
  value_as: z.enum(SUMMARY_VALUE_AS).optional(),
  /** "Also count archived ones": archived linked records count too (so archiving a paid charge doesn't change a balance); the Trash still takes one out */
  archived: z.boolean().optional(),
}).strict()
  .refine(c => c.notes ? c.show === 'count' : c.link_type_id !== undefined && c.direction !== undefined, { message: 'Choose the link to sum up.' })
  .refine(c => c.show === 'count' || c.column_id !== undefined, { message: 'Choose the column to use.' })
  .refine(c => c.show !== 'last_value' || c.by_column_id !== undefined, { message: 'Choose the date that says which is the most recent.' })
  .refine(c => !c.within || !!c.notes || c.within.column_id !== undefined, { message: 'Choose the date for the period.' })
  .refine(c => !c.within || (c.within.period !== 'last_days' && c.within.period !== 'next_days') || c.within.days !== undefined, { message: 'Choose how many days.' })
  .refine(c => !c.within || c.within.period !== 'between' || c.within.from_column_id !== undefined || c.within.to_column_id !== undefined, { message: 'Choose the dates the period runs between.' })
  .refine(c => !c.and_within || !c.notes, { message: 'A second date limit is for linked records.' })
  .refine(c => !c.and_within || (c.and_within.period !== 'last_days' && c.and_within.period !== 'next_days') || c.and_within.days !== undefined, { message: 'Choose how many days.' })
  .refine(c => !c.and_within || c.and_within.column_id !== c.within?.column_id, { message: 'Choose a different date for the second limit.' })
  .refine(c => !c.archived || (!c.notes && c.show !== 'next_due'), { message: 'Archived ones can only count toward linked records, not a next due date.' })
export type SummaryConfig = z.infer<typeof summaryConfigSchema>

export const formulaConfigSchema = z.object({
  /** Canonical text, columns as [#id] */
  expr: z.string().check(textLength({ min: 1, max: FORMULA_MAX_LENGTH * 2 })),
  result: z.enum(FORMULA_RESULTS),
  decimals: z.number().int().min(0).max(FORMULA_MAX_DECIMALS),
  /** "Treat a blank as 0": a blank number it uses counts as 0 instead of making it blank */
  blank_zero: z.boolean().optional(),
}).strict()
export type FormulaConfig = z.infer<typeof formulaConfigSchema>

/** The two kinds of worked-out column */
export function isWorkedOutType(type: string): type is 'summary' | 'formula' {
  return type === 'summary' || type === 'formula'
}

function configObject(config: string | Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (config && typeof config === 'object') return config
  try {
    const v = JSON.parse(config || '{}') as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  } catch { return {} }
}

/** A summary column's settings, or null when they're missing or unreadable (the cell then shows nothing) */
export function summaryConfigOf(col: { column_type: string; config: string | Record<string, unknown> | null }): SummaryConfig | null {
  if (col.column_type !== 'summary') return null
  const r = summaryConfigSchema.safeParse(configObject(col.config).summary)
  return r.success ? r.data : null
}

/** A calculated column's settings, or null when they're missing or unreadable */
export function formulaConfigOf(col: { column_type: string; config: string | Record<string, unknown> | null }): FormulaConfig | null {
  if (col.column_type !== 'formula') return null
  const r = formulaConfigSchema.safeParse(configObject(col.config).formula)
  return r.success ? r.data : null
}

/**
 * The type a worked-out column behaves as wherever values are read (sorting,
 * filters, colour rules, report fields, exports): a count or a total is a
 * number (or money), the earliest or latest date is a date. Other types are
 * themselves. Settings that can't be read act as a number, which shows
 * nothing for a blank value.
 */
export function actsAs(col: { column_type: ColumnType | string; config: string | Record<string, unknown> | null }): ColumnType {
  const type = col.column_type
  if (type === 'summary') {
    const cfg = summaryConfigOf(col)
    if (!cfg) return 'number'
    switch (cfg.show) {
      case 'count': return 'number'
      case 'total': return cfg.money ? 'currency' : 'number'
      case 'earliest': case 'latest': return 'date'
      // The soonest due date of a deadline column on the linked records, worked out by the deadline engine
      case 'next_due': return 'date'
      case 'last_value': return cfg.value_as === 'text' ? 'text' : cfg.value_as ?? 'text'
      default: unhandledCase(cfg.show); return 'number'
    }
  }
  if (type === 'formula') return formulaConfigOf(col)?.result === 'currency' ? 'currency' : 'number'
  return type as ColumnType
}

/** How many decimals a worked-out number shows (a count none, money two) */
export function workedOutDecimals(col: { column_type: string; config: string | Record<string, unknown> | null }): number | null {
  if (col.column_type === 'formula') return formulaConfigOf(col)?.decimals ?? 2
  if (col.column_type === 'summary') return summaryConfigOf(col)?.show === 'total' && summaryConfigOf(col)?.money ? 2 : null
  return null
}

const MONEY = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/**
 * What a worked-out cell says, as plain text: "$1,234.50", "12.5", "3",
 * "Mar 4, 2026". '' for nothing (a blank input, a division by zero, a broken
 * setting). Used by the cell, copying, exports and letters alike.
 */
export function workedOutText(col: { column_type: string; config: string | Record<string, unknown> | null }, value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return ''
  const as = actsAs(col)
  if (as === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(value) ? formatDue(value) : ''
  // A most recent value of a text or choice column: as it was typed
  if (as !== 'number' && as !== 'currency') return value
  const n = Number(value)
  if (!Number.isFinite(n)) return ''
  if (as === 'currency') return `${n < 0 ? '-' : ''}$${MONEY.format(Math.abs(n))}`
  const decimals = workedOutDecimals(col)
  return decimals === null
    ? n.toLocaleString('en-US', { maximumFractionDigits: 6 })
    : n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

/** "the last 30 days", "this year" */
export function periodWords(period: SummaryPeriod, days?: number): string {
  switch (period) {
    case 'this_month': return 'this month'
    case 'this_year': return 'this year'
    case 'last_days': return `the last ${days ?? 30} day${days === 1 ? '' : 's'}`
    case 'next_days': return `the next ${days ?? 30} day${days === 1 ? '' : 's'}`
    case 'between': return 'the period between this record\'s dates'
    default: unhandledCase(period); return 'any time'
  }
}

/** The first and last day of a period, 'YYYY-MM-DD', for a given today (local); "this year" is the workspace's (`yearStart`, 1 = January) */
export function periodBounds(period: SummaryPeriod, today: string, days?: number, yearStart = 1): { from: string; to: string } {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number]
  const ymd = (dt: Date): string => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
  const n = Math.max(1, days ?? 30)
  switch (period) {
    case 'this_month': return { from: ymd(new Date(y, m - 1, 1)), to: ymd(new Date(y, m, 0)) }
    case 'this_year': return ourYearBounds(today, yearStart)
    case 'last_days': return { from: ymd(new Date(y, m - 1, d - (n - 1))), to: today }
    case 'next_days': return { from: today, to: ymd(new Date(y, m - 1, d + (n - 1))) }
    // Its ends are the record's own dates, read in the query itself
    case 'between': return { from: '0000-01-01', to: '9999-12-31' }
    default: unhandledCase(period); return { from: '0000-01-01', to: '9999-12-31' }
  }
}

/** A second date limit's first and last day for a given today; an open end is the far past or future */
export function limitBounds(limit: SummaryLimit, today: string, days?: number, yearStart = 1): { from: string; to: string } {
  switch (limit) {
    case 'to_today': return { from: '0000-01-01', to: today }
    case 'from_today': return { from: today, to: '9999-12-31' }
    case 'this_month': case 'this_year': case 'last_days': case 'next_days': return periodBounds(limit, today, days, yearStart)
    default: unhandledCase(limit); return { from: '0000-01-01', to: '9999-12-31' }
  }
}

/** A second date limit in words, after the date's name: "is today or earlier", "is in the last 30 days" */
export function limitWords(limit: SummaryLimit, days?: number): string {
  switch (limit) {
    case 'to_today': return 'is today or earlier'
    case 'from_today': return 'is today or later'
    case 'this_month': case 'this_year': case 'last_days': case 'next_days': return `is in ${periodWords(limit, days)}`
    default: unhandledCase(limit); return 'is any day'
  }
}

/** Names a summary's description needs, looked up by whoever has them */
export interface SummaryNames {
  link: string | null
  column: string | null
  whereColumn: string | null
  withinColumn: string | null
  /** The second condition's column */
  andColumn?: string | null
  /** "The most recent" by this date */
  byColumn?: string | null
  /** A period between the record's own dates */
  fromColumn?: string | null
  toColumn?: string | null
  /** Counting notes: the kinds, in words ("Lesson or Ride") */
  noteKinds?: string | null
  /** The second date limit's column */
  andWithinColumn?: string | null
}

/**
 * How a summary is worked out, in a sentence: "The earliest “Expires” of the
 * linked Policies, counting only those where Status is Active." Shown on
 * hover, in the cell menu and in the editor. `records` is the word for the
 * linked records ("policies").
 */
export function describeSummary(cfg: SummaryConfig, names: SummaryNames, records: string): string {
  const link = names.link ? `“${names.link}”` : 'a link that was removed'
  const col = names.column ? `“${names.column}”` : 'a column that was removed'
  let what: string
  const by = names.byColumn ? `“${names.byColumn}”` : 'a date that was removed'
  switch (cfg.show) {
    case 'count': what = cfg.notes ? `How many ${names.noteKinds ? `“${names.noteKinds}” ` : ''}${records} this one has` : `How many ${records} are linked through ${link}`; break
    case 'last_value': what = `${col} of the most recent of the ${records} linked through ${link} (the one with the latest ${by})`; break
    case 'total': what = `The total of ${col} on the ${records} linked through ${link}`; break
    case 'earliest': what = `The earliest ${col} of the ${records} linked through ${link}`; break
    case 'latest': what = `The latest ${col} of the ${records} linked through ${link}`; break
    case 'next_due': what = `The next ${col} due among the ${records} linked through ${link}`; break
    default: unhandledCase(cfg.show); what = `A summary of ${link}`
  }
  const only: string[] = []
  const choice = (w: NonNullable<SummaryConfig['where']>, name: string | null | undefined) => {
    const wc = name ? `“${name}”` : 'a column that was removed'
    const vals = w.values.map(v => v === 'true' ? 'ticked' : v).join(' or ')
    only.push(w.values.length === 1 && w.values[0] === 'true'
      ? `${wc} is ${w.op === 'is' ? '' : 'not '}ticked`
      : `${wc} is ${w.op === 'is' ? '' : 'not '}${vals}`)
  }
  if (cfg.where) choice(cfg.where, names.whereColumn)
  if (cfg.and) choice(cfg.and, names.andColumn)
  if (cfg.within) {
    const dc = cfg.notes ? 'the day it happened' : names.withinColumn ? `“${names.withinColumn}”` : 'a date that was removed'
    if (cfg.within.period === 'between') {
      const end = (id: number | undefined, name: string | null | undefined) => id === undefined ? null : name ? `“${name}”` : 'a date that was removed'
      const from = end(cfg.within.from_column_id, names.fromColumn), to = end(cfg.within.to_column_id, names.toColumn)
      only.push(from && to ? `${dc} is from this one's ${from} to its ${to}` : from ? `${dc} is on or after this one's ${from}` : `${dc} is on or before this one's ${to}`)
    } else only.push(`${dc} is in ${periodWords(cfg.within.period, cfg.within.days)}`)
  }
  if (cfg.and_within) {
    const dc = names.andWithinColumn ? `“${names.andWithinColumn}”` : 'a date that was removed'
    only.push(`${dc} ${limitWords(cfg.and_within.period, cfg.and_within.days)}`)
  }
  if (cfg.notes) return `${what}${only.length ? `, counting only those where ${only.join(' and ')}` : ''}.`
  return `${what}${only.length ? `, counting only those where ${only.join(' and ')}` : ''}. ${cfg.archived ? `Archived ${records} count too; those in the Trash don't.` : `Archived ${records} and those in the Trash don't count.`}`
}

/** "Worked out: Reading − Last reading × Rate, to 2 decimals" */
export function describeFormula(text: string, cfg: FormulaConfig): string {
  const shown = cfg.result === 'currency' ? 'as money' : cfg.decimals === 0 ? 'as a whole number' : `to ${cfg.decimals} decimal${cfg.decimals === 1 ? '' : 's'}`
  return cfg.blank_zero
    ? `Worked out from ${text}, ${shown}. A blank number counts as 0; it's blank only when a date it uses is blank, or when it would divide by zero.`
    : `Worked out from ${text}, ${shown}. It's blank when something it uses is blank, or when it would divide by zero.`
}

/** What a column is in a calculation or a summary: a number, a date, or neither */
export function formulaInputKind(col: { column_type: string; config: string | Record<string, unknown> | null }): 'number' | 'date' | null {
  const as = actsAs(col)
  if (as === 'date' || col.column_type === 'deadline') return col.column_type === 'date' || col.column_type === 'deadline' || col.column_type === 'summary' ? 'date' : null
  if (as === 'number' || as === 'currency') return ['number', 'currency', 'summary', 'formula', 'file_count'].includes(col.column_type) ? 'number' : null
  return null
}

/** A list's columns as a calculation sees them (parseFormula's selfId keeps a column from using itself) */
export function formulaColumns(columns: ReadonlyArray<{ id: number; name: string; column_type: string; config: string | null }>): FormulaColumn[] {
  return columns.map(c => {
    const kind = formulaInputKind(c)
    return kind ? { id: c.id, name: c.name, kind } : { id: c.id, name: c.name, kind: null, typeLabel: `a ${columnTypeLabel(c.column_type).toLowerCase()} column` }
  })
}
