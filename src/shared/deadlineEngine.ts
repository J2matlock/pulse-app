/**
 * Deadline engine v2 (plans/generalization/W05-deadline-engine.md).
 *
 * Pure: no database, no clock. Main and the window both call evaluate() so
 * every screen, report and export agrees on what's due when. Callers load
 * the record's values (and, for later kinds, meter readings, activity counts,
 * extensions and progress) into a RecordContext; `today` is passed in.
 *
 * Dates are local calendar dates as 'YYYY-MM-DD' strings throughout.
 */
import { z } from 'zod'
import { textLength } from './textLength'
import { addInterval, describeInterval, hasInterval, toRuleInterval, type RuleInterval } from './ruleInterval'
import { addBusinessDays, rollBackToBusinessDay, rollForwardToBusinessDay, DEFAULT_WEEKEND, type WorkCalendar } from './businessDays'
import { toYmd, ymdToDate, dateToYmd, daysBetween, addDays } from './ymd'
import { parseNumberCell } from './numbers'
import { unhandledCase } from './assertNever'
import { LINK_FIELD_SEP, parseLinkValue } from './links'

export { toYmd, ymdToDate, dateToYmd, daysBetween }

/** Every rule kind, in the order the rule editor shows them. The union is derived from it. */
export const RULE_KINDS = ['interval', 'relative', 'calendar', 'meter', 'quota', 'sequence', 'missing'] as const
export type RuleKind = typeof RULE_KINDS[number]

/** What a condition tests: a choice, blank or filled in, a date there or not, or a number compared */
export const CONDITION_OPS = ['is', 'is_not', 'empty', 'not_empty', 'has_date', 'gt', 'gte', 'lt', 'lte', 'eq'] as const
export type ConditionOp = typeof CONDITION_OPS[number]
/** The ops that compare a number ("Rent owed is above 0") */
export const NUMBER_OPS = ['gt', 'gte', 'lt', 'lte', 'eq'] as const satisfies readonly ConditionOp[]

/** One test of "only when…" */
export interface ConditionPart {
  columnId: number
  op: ConditionOp
  values?: string[]
  /** The number a comparison is against */
  number?: number
}

/** "Only while Status is Active" — a rule can hide or pause when this is false; `and` must hold too */
export interface Condition extends ConditionPart {
  whenFalse: 'hide' | 'pause'
  and?: ConditionPart
}

export interface EngineRule {
  id: number
  kind: RuleKind
  interval: RuleInterval
  /** Kind-specific settings; null for interval rules */
  config: unknown | null
  condition: Condition | null
  /** Move a due date that falls on a day off to a working day */
  businessDays: boolean
  /** ...the next one instead of the one before (business_days = 2) */
  rollForward?: boolean
  /** The condition column's name, for "Counted because Needs check is blank"; callers that know it set it */
  conditionColumnName?: string
  /** The same for the second condition's column */
  andColumnName?: string
}

/** Rule kinds that can also count an empty date as missing (the rule editor's tick). Every kind is listed. */
export const MISSING_WHEN_EMPTY_KINDS = {
  interval: true, relative: true, calendar: true, meter: true, quota: true, sequence: true, missing: false,
} satisfies Record<RuleKind, boolean>

export interface RecordContext {
  /** Injected so results are reproducible */
  today: string
  /** Value of the column the rule is on */
  columnDate: string | null
  /** Other columns the rule refers to, by column id */
  values?: Record<number, string | null>
  meterHistory?: Array<{ at: string; value: number }>
  activityCount?: number
  extension?: { newDue: string; reason: string } | null
  progress?: number[]
  /**
   * The rule's own date before its latest change (calendar rules), when
   * known: tells a late completion of an unpaid date from an early one of
   * the next date. Undefined = not known.
   */
  previousDone?: string | null
  /** One-off dates marked Finished (Decision E1): the dates they were finished for */
  finishedFor?: string[]
  /** Business-day calendar */
  holidays?: Set<string>
  weekend?: number[]
  /** The local day the record was added ('YYYY-MM-DD'): when a "due while empty" rule starts counting */
  recordAdded?: string | null
  /**
   * The local day the rule was made. A fixed-date rule never marked done owes
   * only the dates after both this and the day the record was added, so a new
   * rule doesn't fill a list with years of old reminders.
   */
  ruleAdded?: string | null
}

export type DeadlineState = 'none' | 'ok' | 'soon' | 'due' | 'overdue' | 'paused' | 'done'

export interface DeadlineResult {
  /** null = nothing due (no date, condition false, quota not active…) */
  due: string | null
  state: DeadlineState
  daysUntil: number | null
  /** The date is a forecast (meter rules) */
  estimated: boolean
  /** Short status, e.g. a sequence step or "9 of 12 used" */
  label?: string
  /** Sequence rules: the step that's due (0-based; past the last step = repeats) */
  step?: number
  /** Plain-English explanation for tooltips and PDFs */
  detail: string
  extended?: { from: string; reason: string }
  /** Calendar rules before their lead time: the date it's next due, not shown yet (calendar files list it, audit D-33) */
  upcoming?: string
  /** A "due while empty" rule: due because the thing hasn't been entered; only entering it clears it */
  missing?: true
  /** Missing because another column is empty (the date a "from another date" rule counts from), not the rule's own */
  missingColumnId?: number
  /** A limited-number rule: how many are used of how many allowed (letters' "6 of 10") */
  progress?: { used: number; limit: number }
}

// ── Rule settings per kind ──────────────────────────────────────────────────

/** Units "how often" can be read in from a number column on the record */
export const INTERVAL_UNITS = ['days', 'weeks', 'months', 'years'] as const
export type IntervalUnit = typeof INTERVAL_UNITS[number]

/**
 * "Also count it as missing while the date is empty": on a rule that counts
 * from a date (its own, or the date a "from another date" rule counts from),
 * a blank date is due the way a "Due while this is empty" rule is, from the
 * day the record was added (or `missingFromColumnId`) plus `missingAllowDays`.
 * Settings without it behave as before.
 */
const conditionPartObject = z.object({
  columnId: z.number().int().positive(),
  op: z.enum(CONDITION_OPS),
  values: z.array(z.string().check(textLength({ max: 200 }))).max(50).optional(),
  number: z.number().min(-1e12).max(1e12).optional(),
}).strict()
const NEEDS_NUMBER = { message: 'Enter the number to compare with.' }
const hasNumber = (p: { op: ConditionOp; number?: number }) => !(NUMBER_OPS as readonly string[]).includes(p.op) || p.number !== undefined
const conditionPartSchema = conditionPartObject.refine(hasNumber, NEEDS_NUMBER)

/**
 * "Show as missing only when…": a narrower test than the rule's own "only
 * when", for a date some records need and others don't. A blank in the
 * column it tests doesn't count as needing it.
 */
export const missingWhenSchema = conditionPartObject.extend({ and: conditionPartSchema.optional() }).strict().refine(hasNumber, NEEDS_NUMBER)
export type MissingWhen = ConditionPart & { and?: ConditionPart }

const missingWhenEmptyFields = {
  missingWhenEmpty: z.literal(true).optional(),
  missingAllowDays: z.number().int().min(0).max(3650).optional(),
  missingFromColumnId: z.number().int().positive().optional(),
  missingWhen: missingWhenSchema.optional(),
}
export interface MissingWhenEmpty { missingWhenEmpty?: true; missingAllowDays?: number; missingFromColumnId?: number; missingWhen?: MissingWhen }

/**
 * "After the date in this column" with how often read from the record: the
 * number in `everyColumnId`, in `unit`s. The rule's own interval is used when
 * that cell is blank, zero, negative or not a number. Settings may also hold
 * only "count it as missing while empty" (no column to read how often from).
 */
export const intervalConfigSchema = z.object({
  kind: z.literal('interval'),
  everyColumnId: z.number().int().positive().optional(),
  unit: z.enum(INTERVAL_UNITS).optional(),
  ...missingWhenEmptyFields,
}).strict().refine(c => (c.everyColumnId === undefined) === (c.unit === undefined), { message: 'Choose the column and its unit' })
export type IntervalConfig = z.infer<typeof intervalConfigSchema>

const offsetSchema = z.object({
  days: z.number().int().min(0).max(3650).optional(),
  months: z.number().int().min(0).max(600).optional(),
  businessDays: z.number().int().min(0).max(1000).optional(),
}).strict()

export const relativeConfigSchema = z.object({
  kind: z.literal('relative'),
  /** The date this one is worked out from, or 'self' for the rule's own column */
  anchorColumnId: z.union([z.number().int().positive(), z.literal('self')]),
  offset: offsetSchema.extend({ direction: z.enum(['after', 'before']) }),
  /** How many (in the offset's unit) from a number column on the record; the offset's own number where it's blank */
  offsetColumnId: z.number().int().positive().optional(),
  ...missingWhenEmptyFields,
}).strict()
export type RelativeConfig = z.infer<typeof relativeConfigSchema>

export const calendarConfigSchema = z.object({
  kind: z.literal('calendar'),
  /** Months it's due in, 1–12 (quarterly estimates: [1, 4, 6, 9]) */
  months: z.array(z.number().int().min(1).max(12)).min(1).max(12).optional(),
  /** Day of the month, or 'last'; clamped to short months */
  day: z.union([z.number().int().min(1).max(31), z.literal('last')]).optional(),
  /** Take the month and day from this date column instead (an anniversary) */
  fromColumnMonth: z.number().int().positive().optional(),
  /** Only show it this many days ahead */
  lead: z.number().int().min(0).max(366).optional(),
  /** Only with `fromColumnMonth`: that date blank counts as missing */
  ...missingWhenEmptyFields,
}).strict().refine(c => !!c.fromColumnMonth || (!!c.months && c.day !== undefined), { message: 'Choose the months and day, or a date to repeat yearly' })
export type CalendarConfig = z.infer<typeof calendarConfigSchema>

export const meterConfigSchema = z.object({
  kind: z.literal('meter'),
  /** Number column with the current reading (odometer, hours…) */
  readingColumnId: z.number().int().positive(),
  /** Number column with the reading at the last service */
  lastServiceReadingColumnId: z.number().int().positive(),
  /** Due again after this much use */
  every: z.number().positive().max(1e9),
  unit: z.string().trim().check(textLength({ min: 1, max: 20 })),
  /** "…or 6 months, whichever is first", counted from the rule's own date (the last service) */
  timeFallback: offsetSchema.omit({ businessDays: true }).optional(),
  /** Usage per day to assume until there are enough readings */
  typicalPerDay: z.number().positive().max(1e7).optional(),
  /** Each record's own "every": a number column; `every` where it's blank, zero or not a number */
  everyColumnId: z.number().int().positive().optional(),
  /** Each record's own time limit: a number column in `timeUnit`s; `timeFallback` where it's blank */
  timeEveryColumnId: z.number().int().positive().optional(),
  timeUnit: z.enum(INTERVAL_UNITS).optional(),
  /** The current reading blank counts as missing */
  ...missingWhenEmptyFields,
}).strict()
export type MeterConfig = z.infer<typeof meterConfigSchema>

export const quotaConfigSchema = z.object({
  kind: z.literal('quota'),
  /** Kinds of notes that count (activity type keys) */
  activityTypes: z.array(z.string().regex(/^[a-z0-9_]{1,30}$/)).max(20),
  /** Count from a column of the record instead of notes: a summary of linked records ("visits this year") */
  countColumnId: z.number().int().positive().optional(),
  /** How many are allowed: from a number column, or fixed */
  limitColumnId: z.number().int().positive().optional(),
  limit: z.number().int().positive().max(100_000).optional(),
  /** Date columns for the period that counts (an authorization's start and end) */
  startColumnId: z.number().int().positive(),
  endColumnId: z.number().int().positive(),
  /** Warn when this many or fewer are left, or this close to the end */
  warnRemaining: z.number().int().min(0).max(1000).default(2),
  warnDaysBeforeEnd: z.number().int().min(0).max(366).default(14),
  /** The end date blank counts as missing */
  ...missingWhenEmptyFields,
}).strict().refine(c => c.limitColumnId !== undefined || c.limit !== undefined, { message: 'Set how many are allowed' })
  .refine(c => c.activityTypes.length > 0 || c.countColumnId !== undefined, { message: 'Choose what counts' })
export type QuotaConfig = z.infer<typeof quotaConfigSchema>

export const sequenceConfigSchema = z.object({
  kind: z.literal('sequence'),
  /** The date the steps count from, or 'self' for the rule's own column */
  anchorColumnId: z.union([z.number().int().positive(), z.literal('self')]),
  steps: z.array(z.object({
    label: z.string().trim().check(textLength({ min: 1, max: 120 })),
    offset: offsetSchema,
  }).strict()).min(1).max(20),
  /** After the last step, repeat this often (annual reviews forever) */
  repeatLast: offsetSchema.omit({ businessDays: true }).optional(),
  ...missingWhenEmptyFields,
}).strict()
export type SequenceConfig = z.infer<typeof sequenceConfigSchema>

/**
 * "Due while this is empty": a required thing nobody has entered yet is
 * overdue, the way an expired one is. On a date column (or a summary that
 * shows a date) it's due while the column is blank; with `fewerThan`, on a
 * summary count, while fewer than that many are linked (1 = none). It counts
 * from the day the record was added, or from `fromColumnId` when that date is
 * filled in, plus `allowDays`. Entering the thing is the only way to clear it.
 */
export const missingConfigSchema = z.object({
  kind: z.literal('missing'),
  fewerThan: z.number().int().min(1).max(100_000).optional(),
  allowDays: z.number().int().min(0).max(3650).optional(),
  fromColumnId: z.number().int().positive().optional(),
}).strict()
export type MissingConfig = z.infer<typeof missingConfigSchema>

export const conditionSchema = z.object({
  columnId: z.number().int().positive(),
  op: z.enum(CONDITION_OPS),
  values: z.array(z.string().check(textLength({ max: 200 }))).max(50).optional(),
  number: z.number().min(-1e12).max(1e12).optional(),
  whenFalse: z.enum(['hide', 'pause']),
  /** A second test, which must hold too ("…and Notice mailed has a date") */
  and: conditionPartSchema.optional(),
}).strict()
  .refine(p => !(NUMBER_OPS as readonly string[]).includes(p.op) || p.number !== undefined, { message: 'Enter the number to compare with.' })

/** Settings schema per kind. Every kind must be listed. Interval rules may also have none (a fixed interval). */
export const RULE_CONFIG_SCHEMAS: Record<RuleKind, z.ZodTypeAny | null> = {
  interval: intervalConfigSchema,
  relative: relativeConfigSchema,
  calendar: calendarConfigSchema,
  meter: meterConfigSchema,
  quota: quotaConfigSchema,
  sequence: sequenceConfigSchema,
  missing: missingConfigSchema,
}

/** Check a kind's settings; returns the parsed value or a plain-language problem. */
export function parseRuleConfig(kind: RuleKind, raw: unknown): { ok: true; config: unknown | null } | { ok: false; error: string } {
  const schema = RULE_CONFIG_SCHEMAS[kind]
  if (!schema) return { ok: true, config: null }
  // An interval rule with no settings has one interval for every record
  if (kind === 'interval' && (raw === null || raw === undefined || raw === '')) return { ok: true, config: null }
  let data = raw
  if (typeof raw === 'string') { try { data = JSON.parse(raw) } catch { return { ok: false, error: 'The deadline settings could not be read.' } } }
  const r = schema.safeParse(data)
  return r.success ? { ok: true, config: r.data } : { ok: false, error: 'Some of the deadline settings are missing or not allowed.' }
}

function parseJson(raw: string | null | undefined): unknown {
  if (!raw) return null
  try { return JSON.parse(raw) } catch { return null }
}

/** A stored rule (alert_rules row) as the engine sees it; unreadable settings fall back to an interval rule. */
export function engineRuleFrom(row: {
  id?: number | null; interval_days?: number | null; interval_months?: number | null; end_of_month?: number | boolean | null
  kind?: string | null; rule_config?: string | null; rule_condition?: string | null; business_days?: number | null
}): EngineRule {
  const kind = (RULE_KINDS as readonly string[]).includes(row.kind ?? '') ? row.kind as RuleKind : 'interval'
  const cfg = parseRuleConfig(kind, parseJson(row.rule_config))
  const cond = conditionSchema.safeParse(parseJson(row.rule_condition))
  return {
    id: row.id ?? 0,
    kind: cfg.ok ? kind : 'interval',
    interval: toRuleInterval(row),
    config: cfg.ok ? cfg.config : null,
    condition: cond.success ? cond.data : null,
    businessDays: !!row.business_days,
    rollForward: row.business_days === 2,
  }
}

/** Days ahead that count as "soon" when a rule has no thresholds of its own to say */
export const SOON_DAYS = 7

const NONE: DeadlineResult = { due: null, state: 'none', daysUntil: null, estimated: false, detail: '' }

// ── Dates ────────────────────────────────────────────────────────────────────

// One formatter for every call: building one per date costs more than the rest of the math
const DUE_FORMAT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

export function formatDue(ymd: string): string {
  return DUE_FORMAT.format(ymdToDate(ymd))
}

/** Overdue while its date hasn't come: a used-up quota ("All 12 used"). Show the label, not a day count. */
export function isUsedUp(res: { state?: DeadlineState; daysUntil: number | null }): boolean {
  return res.state === 'overdue' && res.daysUntil !== null && res.daysUntil >= 0
}

function stateFor(daysUntil: number): DeadlineState {
  if (daysUntil < 0) return 'overdue'
  if (daysUntil === 0) return 'due'
  return daysUntil <= SOON_DAYS ? 'soon' : 'ok'
}

function result(due: string, today: string, detail: string, extra: Partial<DeadlineResult> = {}): DeadlineResult {
  const daysUntil = daysBetween(today, due)
  return { due, state: stateFor(daysUntil), daysUntil, estimated: false, detail, ...extra }
}

// ── Kinds ────────────────────────────────────────────────────────────────────

function calendarOf(ctx: RecordContext): WorkCalendar {
  return { holidays: ctx.holidays ?? new Set(), weekend: ctx.weekend ?? DEFAULT_WEEKEND }
}

function workingDate(day: string, rule: EngineRule, ctx: RecordContext): string {
  if (!rule.businessDays) return day
  return rule.rollForward ? rollForwardToBusinessDay(day, calendarOf(ctx)) : rollBackToBusinessDay(day, calendarOf(ctx))
}

/** Apply an offset (months, then days, then working days) forwards or backwards. */
export function applyOffset(ymd: string, offset: RelativeConfig['offset'], cal: WorkCalendar): string {
  const sign = offset.direction === 'before' ? -1 : 1
  let d = ymdToDate(ymd)
  if (offset.months) d = sign > 0 ? addInterval(d, { days: 0, months: offset.months, endOfMonth: false }) : subtractMonths(d, offset.months)
  if (offset.days) d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + sign * offset.days)
  let out = dateToYmd(d)
  if (offset.businessDays) out = addBusinessDays(out, sign * offset.businessDays, cal)
  return out
}

/** Calendar-correct months back: Mar 31 − 1 month = Feb 28/29 */
function subtractMonths(d: Date, months: number): Date {
  const total = d.getFullYear() * 12 + d.getMonth() - months
  const y = Math.floor(total / 12)
  const m = total - y * 12
  return new Date(y, m, Math.min(d.getDate(), new Date(y, m + 1, 0).getDate()))
}

function describeOffset(o: RelativeConfig['offset']): string {
  const parts = [
    o.months ? `${o.months} month${o.months === 1 ? '' : 's'}` : '',
    o.days ? `${o.days} day${o.days === 1 ? '' : 's'}` : '',
    o.businessDays ? `${o.businessDays} working day${o.businessDays === 1 ? '' : 's'}` : '',
  ].filter(Boolean)
  return `${parts.join(' and ') || '0 days'} ${o.direction}`
}

/**
 * "90 days after Eligibility date", "60 days before Lease end". The rule's
 * own column, when filled in, is the date it was done. It counts as done for
 * this cycle when it's on or after the cycle's start: the anchor for "after"
 * rules; for "before" rules, one offset ahead of the due date (so "10 working
 * days before the hearing" can be done from 20 working days before it).
 */
/**
 * A relative rule's offset for one record: the number in `offsetColumnId`
 * (whole, above 0) in place of the offset's own amount, in its unit (days,
 * months or working days; days when it has none); else the offset as set.
 */
export function relativeOffset(cfg: RelativeConfig, values: Record<number, string | null> | undefined): RelativeConfig['offset'] {
  if (cfg.offsetColumnId === undefined) return cfg.offset
  const n = toNumber(values?.[cfg.offsetColumnId] ?? null)
  if (n === null || !(n > 0)) return cfg.offset
  const amount = Math.round(n)
  const unit = cfg.offset.businessDays ? 'businessDays' : cfg.offset.months ? 'months' : 'days'
  const max = unit === 'months' ? 600 : unit === 'businessDays' ? 1000 : 3650
  if (amount < 1 || amount > max) return cfg.offset
  return { direction: cfg.offset.direction, [unit]: amount }
}

function evaluateRelative(rule: EngineRule, ctx: RecordContext): DeadlineResult {
  const cfg = rule.config as RelativeConfig
  const anchor = toYmd(cfg.anchorColumnId === 'self' ? ctx.columnDate : ctx.values?.[cfg.anchorColumnId] ?? null)
  if (!anchor) return NONE
  const cal = calendarOf(ctx)
  const offset = relativeOffset(cfg, ctx.values)
  const due = applyOffset(anchor, offset, cal)
  const detail = `Due ${formatDue(due)} (${describeOffset(offset)} ${formatDue(anchor)})`
  if (cfg.anchorColumnId !== 'self') {
    const doneOn = toYmd(ctx.columnDate)
    const cycleStart = offset.direction === 'after' ? anchor : applyOffset(due, offset, cal)
    if (doneOn && doneOn >= cycleStart) {
      return { due, state: 'done', daysUntil: null, estimated: false, detail: `Done ${formatDue(doneOn)} · ${detail}` }
    }
  }
  return result(due, ctx.today, detail)
}

/** The most a record's own "how often" may be: further out than this is a typo, and the rule's own interval is used */
const MAX_RECORD_DAYS = 36_500
const MAX_RECORD_MONTHS = 1_200

/**
 * How often a record is due: from its own number column when the rule reads
 * one and the number is above 0 (whole days or months, rounded; weeks are 7
 * days, years 12 months), otherwise the rule's own interval. The one place
 * this is worked out, so every screen, the Done action and the calendar's
 * inverse agree.
 */
export function recordInterval(rule: Pick<EngineRule, 'kind' | 'interval' | 'config'>, values: Record<number, string | null> | undefined): RuleInterval {
  return recordEvery(rule, values)?.interval ?? rule.interval
}

/** The record's own interval and how it reads ("every 6 weeks"), or null when the rule's own applies */
function recordEvery(rule: Pick<EngineRule, 'kind' | 'interval' | 'config'>, values: Record<number, string | null> | undefined): { interval: RuleInterval; words: string } | null {
  if (rule.kind !== 'interval' || !rule.config) return null
  const c = rule.config as IntervalConfig
  if (c.everyColumnId === undefined || c.unit === undefined) return null
  const n = toNumber(values?.[c.everyColumnId])
  if (n === null || !(n > 0)) return null
  const endOfMonth = rule.interval.endOfMonth
  const count = (amount: number, one: string) => `every ${amount === 1 ? one : `${parseFloat(amount.toFixed(2))} ${one}s`}`
  switch (c.unit) {
    case 'days': case 'weeks': {
      const days = Math.round(c.unit === 'weeks' ? n * 7 : n)
      if (days < 1 || days > MAX_RECORD_DAYS) return null
      return { interval: { days, months: 0, endOfMonth }, words: count(n, c.unit === 'weeks' ? 'week' : 'day') }
    }
    case 'months': case 'years': {
      const months = Math.round(c.unit === 'years' ? n * 12 : n)
      if (months < 1 || months > MAX_RECORD_MONTHS) return null
      return { interval: { days: 0, months, endOfMonth }, words: count(n, c.unit === 'years' ? 'year' : 'month') }
    }
    default:
      unhandledCase(c.unit)
      return null
  }
}

function evaluateInterval(rule: EngineRule, ctx: RecordContext): DeadlineResult {
  const base = toYmd(ctx.columnDate)
  if (!base) return NONE
  const own = recordEvery(rule, ctx.values)
  const interval = own?.interval ?? rule.interval
  // A one-off date marked Finished keeps its date and is done; a new date is a new deadline
  if (!hasInterval(interval) && ctx.finishedFor?.includes(base)) {
    return { due: base, state: 'done', daysUntil: null, estimated: false, detail: `Finished · was due ${formatDue(base)}` }
  }
  const due = dateToYmd(addInterval(ymdToDate(base), interval))
  const how = own ? `${own.words}${interval.endOfMonth ? ', due by the end of that month' : ''}` : describeInterval(interval).toLowerCase()
  const detail = hasInterval(interval)
    ? `Due ${formatDue(due)} (${how}, from ${formatDue(base)})`
    : `Due ${formatDue(due)}`
  return result(due, ctx.today, detail)
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The date in (year, month 1–12) for a day number or 'last', clamped to the month's length. */
export function dayIn(year: number, month: number, day: number | 'last'): string {
  const last = new Date(year, month, 0).getDate()
  return dateToYmd(new Date(year, month - 1, day === 'last' ? last : Math.min(day, last)))
}

/**
 * The first day a fixed-date rule can be owed on a record: the later of the
 * day the record was added and the day the rule was made (either may be
 * unknown), and for an anniversary the day after the date it repeats. Null
 * when neither day is known: then nothing before today is treated as owed.
 */
function owedFrom(ctx: RecordContext, anniversaryOf: string | null): string | null {
  const days = [toYmd(ctx.recordAdded ?? null), toYmd(ctx.ruleAdded ?? null)].filter((d): d is string => d !== null)
  if (days.length === 0) return null
  const start = days.reduce((a, b) => (a > b ? a : b))
  const afterAnniversary = anniversaryOf ? addDays(anniversaryOf, 1) : null
  return afterAnniversary && afterAnniversary > start ? afterAnniversary : start
}

/**
 * "Quarterly on the 15th", "every Mar 31", "on the anniversary of the
 * appointment date". The rule's own column is the date it was last done:
 * the next occurrence after that. Never done: the most recent date that has
 * passed since the record was added (and the rule made), which stays overdue
 * until it's marked done, so an unpaid renewal doesn't vanish the day after
 * it was due; with none passed, the next one from today.
 */
function evaluateCalendar(rule: EngineRule, ctx: RecordContext): DeadlineResult {
  const cfg = rule.config as CalendarConfig
  let months = cfg.months ?? []
  let day: number | 'last' = cfg.day ?? 1
  let anniversaryOf: string | null = null
  if (cfg.fromColumnMonth) {
    const from = toYmd(ctx.values?.[cfg.fromColumnMonth] ?? null)
    if (!from) return NONE
    const [, m, d] = from.split('-').map(Number)
    months = [m!]
    day = d!
    anniversaryOf = from
  }
  if (months.length === 0) return NONE
  const doneOn = toYmd(ctx.columnDate)
  const sorted = [...new Set(months)].sort((a, b) => a - b)
  // The last scheduled date that falls on or before a given day after days off.
  // A Friday completion covers Sunday when rolling back, but a Saturday
  // deadline moved to Monday is still ahead of us on Sunday.
  const through = (day: string): string => {
    if (!rule.businessDays) return day
    return rule.rollForward
      ? rollBackToBusinessDay(day, calendarOf(ctx))
      : addDays(rollForwardToBusinessDay(addDays(day, 1), calendarOf(ctx)), -1)
  }
  // Done a little early counts for that date: irrigation started Apr 22 covers
  // "by Apr 30", an estimate paid Apr 10 covers Apr 15. The grace is the lead
  // time (while it was already showing), or with no lead time half the gap
  // between dates; never more than half the shortest gap, so it can't swallow
  // the next one.
  const gapMonths = Math.min(...sorted.map((m, i) => ((sorted[(i + 1) % sorted.length]! - m + 12) % 12) || 12))
  const halfGap = Math.floor((gapMonths * 28) / 2)
  let early = Math.min(cfg.lead ?? halfGap, halfGap)
  // A late completion of a date still owed counts for that date, not as an
  // early one of the next: April's estimate paid May 20 doesn't cover June
  const owedStart = owedFrom(ctx, anniversaryOf)
  if (doneOn && early > 0 && ctx.previousDone !== undefined) {
    const scheduled = occurrenceOnOrBefore(sorted, day, through(doneOn))
    const owed = scheduled && workingDate(scheduled, rule, ctx)
    const prev = toYmd(ctx.previousDone)
    // Done for the first time: the date before it was owed only if it came after the record
    // was added (and the rule made); dues paid early in a member's first year cover this year's
    const wasOwed = prev ? prev < addDaysYmd(owed ?? doneOn, -early) : owedStart === null || (owed !== null && owed >= owedStart)
    if (owed && owed < doneOn && wasOwed) early = 0
  }
  // Strictly after the last time it was done (plus that grace); never done: on or after today
  const after = through(doneOn ? addDaysYmd(doneOn, early) : addDaysYmd(ctx.today, -1))
  // The first anniversary comes a year after the start, never on the start itself.
  const cutoff = anniversaryOf && anniversaryOf > after ? anniversaryOf : after
  const startYear = Number(cutoff.slice(0, 4))
  let due: string | null = null
  // Never done, and a date has passed since it could first be owed: that one, until it's marked done
  if (!doneOn && owedStart !== null && owedStart < ctx.today) {
    const missed = occurrenceOnOrBefore(sorted, day, after)
    if (missed && (!anniversaryOf || missed > anniversaryOf) && workingDate(missed, rule, ctx) >= owedStart) due = missed
  }
  for (let y = startYear; y <= startYear + 2 && !due; y++) {
    for (const m of sorted) {
      const candidate = dayIn(y, m, day)
      if (candidate > cutoff) { due = candidate; break }
    }
  }
  if (!due) return NONE
  const when = cfg.fromColumnMonth ? 'every year on that date'
    : sorted.length === 12 ? `monthly on the ${day === 'last' ? 'last day' : ordinal(day)}`
    // "last day of Oct", not "Oct (last day)" inside the detail's own brackets
    : day === 'last' ? `last day of ${sorted.map(m => MONTH_NAMES[m - 1]).join(', ')}`
    : `${sorted.map(m => MONTH_NAMES[m - 1]).join(', ')} ${day}`
  const detail = `Due ${formatDue(due)} (${when}${doneOn ? `; last done ${formatDue(doneOn)}` : due < ctx.today ? '; not marked done' : ''})`
  if (cfg.lead !== undefined) {
    const upcoming = workingDate(due, rule, ctx)
    if (daysBetween(ctx.today, upcoming) > cfg.lead) return { ...NONE, detail: `Next: ${formatDue(upcoming)}`, upcoming }
  }
  return result(due, ctx.today, detail)
}

/** The latest date in these months (day `day`) on or before `ymd`. */
export function occurrenceOnOrBefore(months: number[], day: number | 'last', ymd: string): string | null {
  const y = Number(ymd.slice(0, 4))
  for (let year = y; year >= y - 2; year--) {
    for (const m of [...months].reverse()) {
      const d = dayIn(year, m, day)
      if (d <= ymd) return d
    }
  }
  return null
}

const addDaysYmd = addDays

export function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'
  return `${n}${s}`
}

const toNumber = parseNumberCell

/**
 * Usage per day from readings (least squares over the last 180 days). Needs
 * two readings at least 7 days apart; readings that went down (a corrected
 * odometer) are dropped. Null when there isn't enough to go on.
 */
export function meterRate(history: Array<{ at: string; value: number }>, today: string): number | null {
  const pts = history
    .map(h => ({ x: daysBetween(today, toYmd(h.at) ?? today), y: h.value }))
    .filter(p => p.x >= -180 && p.x <= 0 && Number.isFinite(p.y))
    .sort((a, b) => a.x - b.x)
  // Keep a rising series: a lower reading after a higher one replaces the run before it
  const rising: typeof pts = []
  for (const p of pts) {
    while (rising.length && rising[rising.length - 1]!.y > p.y) rising.pop()
    rising.push(p)
  }
  if (rising.length < 2 || rising[rising.length - 1]!.x - rising[0]!.x < 7) return null
  const n = rising.length
  const mx = rising.reduce((a, p) => a + p.x, 0) / n
  const my = rising.reduce((a, p) => a + p.y, 0) / n
  const sxy = rising.reduce((a, p) => a + (p.x - mx) * (p.y - my), 0)
  const sxx = rising.reduce((a, p) => a + (p.x - mx) ** 2, 0)
  const rate = sxx === 0 ? null : sxy / sxx
  return rate !== null && rate > 0 ? rate : null
}

/**
 * "Every 5,000 miles or 6 months, whichever is first": due by the meter
 * (estimated from how fast readings grow) or by the time fallback counted
 * from the last service date, whichever comes first.
 */
/**
 * A meter rule's "every" and time limit for one record: from its own number
 * columns when the rule reads them and they hold a number above 0, else the
 * rule's own (the one place this is worked out, so the list, Done and the
 * reading question agree).
 */
export function meterLimits(cfg: MeterConfig, values: Record<number, string | null> | undefined): { every: number; time: { days?: number; months?: number } | undefined } {
  const ownEvery = cfg.everyColumnId !== undefined ? toNumber(values?.[cfg.everyColumnId] ?? null) : null
  const every = ownEvery !== null && ownEvery > 0 && ownEvery <= 1e9 ? ownEvery : cfg.every
  let time: { days?: number; months?: number } | undefined = cfg.timeFallback
  const ownTime = cfg.timeEveryColumnId !== undefined ? toNumber(values?.[cfg.timeEveryColumnId] ?? null) : null
  if (ownTime !== null && ownTime > 0) {
    const unit = cfg.timeUnit ?? 'months'
    const days = unit === 'days' ? Math.round(ownTime) : unit === 'weeks' ? Math.round(ownTime * 7) : 0
    const months = unit === 'months' ? Math.round(ownTime) : unit === 'years' ? Math.round(ownTime * 12) : 0
    if ((days >= 1 && days <= MAX_RECORD_DAYS) || (months >= 1 && months <= MAX_RECORD_MONTHS)) time = days ? { days } : { months }
  }
  return { every, time }
}

function evaluateMeter(rule: EngineRule, ctx: RecordContext): DeadlineResult {
  const cfg = rule.config as MeterConfig
  const limits = meterLimits(cfg, ctx.values)
  const current = toNumber(ctx.values?.[cfg.readingColumnId])
  const lastService = toNumber(ctx.values?.[cfg.lastServiceReadingColumnId])
  const serviceDate = toYmd(ctx.columnDate)
  const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 1 })

  let byTime: string | null = null
  if (limits.time && serviceDate) {
    const d = addInterval(ymdToDate(serviceDate), { days: limits.time.days ?? 0, months: limits.time.months ?? 0, endOfMonth: false })
    byTime = dateToYmd(d)
  }

  let byMeter: string | null = null
  let left: number | null = null
  if (current !== null && lastService !== null) {
    left = lastService + limits.every - current
    const rate = meterRate([...(ctx.meterHistory ?? []), { at: ctx.today, value: current }], ctx.today) ?? cfg.typicalPerDay ?? null
    if (left <= 0) byMeter = ctx.today
    else if (rate) {
      const d = ymdToDate(ctx.today)
      byMeter = dateToYmd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + Math.ceil(left / rate)))
    }
  }

  const due = byMeter && byTime ? (byMeter <= byTime ? byMeter : byTime) : byMeter ?? byTime
  if (!due) {
    if (left !== null) return { ...NONE, detail: `${fmt(left)} ${cfg.unit} left` }
    return NONE
  }
  const meterPart = left === null ? null : left <= 0 ? `${fmt(-left)} ${cfg.unit} over` : `${fmt(left)} ${cfg.unit} left${byMeter ? ` (about ${formatDue(byMeter)})` : ''}`
  const timePart = byTime ? `by ${formatDue(byTime)}` : null
  const detail = meterPart && timePart ? `${meterPart} or ${timePart}, whichever is first` : meterPart ?? `Due ${timePart!.slice(3)}`
  const estimated = !!byMeter && due === byMeter && left !== null && left > 0
  return result(due, ctx.today, detail, { estimated, label: left !== null ? `${fmt(Math.max(0, left))} ${cfg.unit} left` : undefined })
}

/**
 * "12 sessions until the authorization ends": counts notes of the chosen
 * kinds between the start and end dates. Late when they're all used or the
 * end has passed; soon when few are left or the end is near. Due = the end.
 */
function evaluateQuota(rule: EngineRule, ctx: RecordContext): DeadlineResult {
  const cfg = rule.config as QuotaConfig
  const start = toYmd(ctx.values?.[cfg.startColumnId] ?? null)
  const end = toYmd(ctx.values?.[cfg.endColumnId] ?? null)
  const limit = cfg.limitColumnId !== undefined ? toNumber(ctx.values?.[cfg.limitColumnId] ?? null) : cfg.limit ?? null
  if (!start || !end || limit === null || limit <= 0) return NONE
  // Counted from a summary column (linked records), or from notes the loader counted
  const used = cfg.countColumnId !== undefined ? Math.max(0, Math.trunc(toNumber(ctx.values?.[cfg.countColumnId] ?? null) ?? 0)) : ctx.activityCount ?? 0
  const left = Math.max(0, limit - used)
  const label = `${used} of ${limit} used`
  const progress = { used, limit }
  const daysUntil = daysBetween(ctx.today, end)
  const range = `${formatDue(start)} – ${formatDue(end)}`
  if (used >= limit) {
    // Out of visits: needs action now, whatever the end date. Shown by its label, not a day count
    return { due: end, state: 'overdue', daysUntil: Math.min(daysUntil, 0), estimated: false, label: `All ${limit} used`, detail: `All ${limit} used (${range})`, progress }
  }
  if (daysUntil < 0) return { due: end, state: 'overdue', daysUntil, estimated: false, label, detail: `Ended ${formatDue(end)} with ${left} left`, progress }
  const soon = left <= cfg.warnRemaining || daysUntil <= cfg.warnDaysBeforeEnd
  const state: DeadlineState = daysUntil === 0 ? 'due' : soon ? 'soon' : 'ok'
  return { due: end, state, daysUntil, estimated: false, label, detail: `${left} of ${limit} left until ${formatDue(end)} (${range})`, progress }
}

/** The date a sequence counts from, for this record. */
export function sequenceAnchor(rule: EngineRule, columnDate: string | null, values: Record<number, string | null> | undefined): string | null {
  if (rule.kind !== 'sequence' || !rule.config) return null
  const a = (rule.config as SequenceConfig).anchorColumnId
  return toYmd(a === 'self' ? columnDate : values?.[a] ?? null)
}

/** When step `i` is due (i past the last step = the (i − n + 1)th repeat), or null if there's no such step. */
export function sequenceStepDue(cfg: SequenceConfig, anchor: string, i: number, cal: WorkCalendar): { due: string; label: string } | null {
  const n = cfg.steps.length
  if (i < n) return { due: applyOffset(anchor, { ...cfg.steps[i]!.offset, direction: 'after' }, cal), label: cfg.steps[i]!.label }
  if (!cfg.repeatLast) return null
  const lastOffset = cfg.steps[n - 1]!.offset
  const times = i - n + 1
  const repeatMonths = (cfg.repeatLast.months ?? 0) * times
  const repeatDays = (cfg.repeatLast.days ?? 0) * times
  // A last step of whole months is counted from the anchor in one go, so a
  // Jan 31 anchor isn't clamped to Feb 28 and then stuck on the 28th forever.
  // A last step with days in it already sits on its real day, so count from it.
  const monthsOnly = !lastOffset.days && !lastOffset.businessDays
  const base = monthsOnly ? anchor : applyOffset(anchor, { ...lastOffset, direction: 'after' }, cal)
  const months = monthsOnly ? (lastOffset.months ?? 0) + repeatMonths : repeatMonths
  const d = addInterval(ymdToDate(base), { days: repeatDays, months, endOfMonth: false })
  return { due: dateToYmd(d), label: cfg.steps[n - 1]!.label }
}

/**
 * "45-day IFSP, then 6-month review, then annual": due at the first step
 * not done yet, counted from the anchor date. Done steps come from
 * deadline_progress (only those for the current anchor date).
 */
function evaluateSequence(rule: EngineRule, ctx: RecordContext): DeadlineResult {
  const cfg = rule.config as SequenceConfig
  const anchor = sequenceAnchor(rule, ctx.columnDate, ctx.values)
  if (!anchor) return NONE
  const done = new Set(ctx.progress ?? [])
  const n = cfg.steps.length
  const cal = calendarOf(ctx)
  for (let i = 0; i < n + 200; i++) {
    if (done.has(i)) continue
    const step = sequenceStepDue(cfg, anchor, i, cal)
    if (!step) break
    const label = i < n ? `${step.label} (step ${i + 1} of ${n})` : `${step.label} (repeat ${i - n + 1})`
    return result(step.due, ctx.today, `${label}: due ${formatDue(step.due)}`, { label, step: i })
  }
  return { due: null, state: 'done', daysUntil: null, estimated: false, detail: `All ${n} steps done`, label: `All ${n} steps done` }
}

/** Whether a "due while empty" rule's thing is still missing: a blank value, or a count under its number */
export function isMissing(cfg: MissingConfig, own: string | null | undefined): boolean {
  if (cfg.fewerThan !== undefined) return (toNumber(own ?? null) ?? 0) < cfg.fewerThan
  return (own ?? '').toString().trim() === ''
}

/**
 * "Due while this is empty". Overdue from the day it counts from (the record
 * added, or the date in `fromColumnId`) plus the time allowed; with no time
 * allowed it's overdue at once and shows its label ("Missing") rather than a
 * day count. Gone the moment the thing is entered.
 */
function evaluateMissing(rule: EngineRule, ctx: RecordContext): DeadlineResult {
  const cfg = rule.config as MissingConfig
  if (!isMissing(cfg, ctx.columnDate)) return NONE
  const from = cfg.fromColumnId !== undefined ? toYmd(ctx.values?.[cfg.fromColumnId] ?? null) : null
  const start = from ?? toYmd(ctx.recordAdded ?? null) ?? ctx.today
  const allow = cfg.allowDays ?? 0
  const due = allow > 0 ? addDays(start, allow) : start
  const daysUntil = daysBetween(ctx.today, due)
  const count = cfg.fewerThan !== undefined ? Math.max(0, Math.trunc(toNumber(ctx.columnDate ?? null) ?? 0)) : null
  const what = count === null ? 'Nothing entered yet' : cfg.fewerThan === 1 ? 'None linked yet' : `${count} of ${cfg.fewerThan} needed`
  const when = allow > 0 ? `needed by ${formatDue(due)}` : `counted from ${formatDue(start)}`
  const label = count === null || cfg.fewerThan === 1 ? 'Missing' : `${count} of ${cfg.fewerThan}`
  // Nothing allowed: late from the first day, shown by its label like a used-up quota
  const state: DeadlineState = allow === 0 && daysUntil <= 0 ? 'overdue' : stateFor(daysUntil)
  return { due, state, daysUntil, estimated: false, label, detail: `${what} · ${when}`, missing: true }
}

/**
 * The date a rule counts from, when it can also count it as missing while
 * empty: its own column ('self'), or the column a "from another date",
 * series or yearly rule counts from; for a usage rule the current reading,
 * for a limited number the end date. Null for kinds without such a column.
 * Without settings (the editor asking whether to offer it) a kind that has
 * one says 'self'.
 */
export function missingSource(rule: Pick<EngineRule, 'kind' | 'config'>): number | 'self' | null {
  if (!MISSING_WHEN_EMPTY_KINDS[rule.kind]) return null
  switch (rule.kind) {
    case 'interval': return 'self'
    case 'relative': case 'sequence': return rule.config ? (rule.config as RelativeConfig | SequenceConfig).anchorColumnId : 'self'
    case 'calendar': return (rule.config as CalendarConfig | null)?.fromColumnMonth ?? null
    case 'meter': return rule.config ? (rule.config as MeterConfig).readingColumnId : 'self'
    case 'quota': return rule.config ? (rule.config as QuotaConfig).endColumnId : 'self'
    case 'missing': return null
    default: unhandledCase(rule.kind); return null
  }
}

/**
 * "Also count it as missing while the date is empty", when the rule has it
 * ticked and its kind counts from a date: the column whose blank counts, and
 * the settings a "Due while this is empty" rule would have. Null otherwise.
 */
export function missingWhenEmptyOf(rule: Pick<EngineRule, 'kind' | 'config'>): { source: number | 'self'; config: MissingConfig; when?: MissingWhen } | null {
  const c = rule.config as (MissingWhenEmpty & { kind?: string }) | null
  if (!c?.missingWhenEmpty) return null
  const source = missingSource(rule)
  if (source === null) return null
  return {
    source,
    config: { kind: 'missing', ...(c.missingAllowDays !== undefined ? { allowDays: c.missingAllowDays } : {}), ...(c.missingFromColumnId !== undefined ? { fromColumnId: c.missingFromColumnId } : {}) },
    ...(c.missingWhen ? { when: c.missingWhen } : {}),
  }
}

/**
 * Whether "Show as missing only when…" lets this record's blank count as
 * missing: no such test, or every part of it holds. A blank in a column it
 * tests isn't "needs it" (unlike the rule's own "only when", which keeps
 * tracking a deadline when its column is blank).
 */
export function missingApplies(when: MissingWhen | undefined, values: Record<number, string | null> | undefined): boolean {
  if (!when) return true
  return [when, ...(when.and ? [when.and] : [])].every(p => testPart(p, values) === 'holds')
}

/** Whether the blank the rule counts from makes this record due as missing now (the tick, a blank, and "only when…" for it) */
export function isMissingNow(rule: Pick<EngineRule, 'kind' | 'config'>, columnDate: string | null | undefined, values: Record<number, string | null> | undefined): boolean {
  const whenEmpty = missingWhenEmptyOf(rule)
  if (!whenEmpty) return false
  const from = whenEmpty.source === 'self' ? columnDate : values?.[whenEmpty.source] ?? null
  return isMissing(whenEmpty.config, from) && missingApplies(whenEmpty.when, values)
}

/** Whether a rule counts an empty date as missing (and so needs the day each record was added) */
export function countsEmptyAsMissing(rule: Pick<EngineRule, 'kind' | 'config'>): boolean {
  return rule.kind === 'missing' || missingWhenEmptyOf(rule) !== null
}

/** Whether a rule needs the day each record was added: one that counts a blank as missing, or a fixed-date rule (what it owes starts then) */
export function needsRecordAdded(rule: Pick<EngineRule, 'kind' | 'config'>): boolean {
  return countsEmptyAsMissing(rule) || (rule.kind === 'calendar' && !!rule.config)
}

function evaluateKind(rule: EngineRule, ctx: RecordContext): DeadlineResult {
  // The date it counts from is blank and the rule says that's missing: due exactly as "Due while this is empty"
  const whenEmpty = missingWhenEmptyOf(rule)
  if (whenEmpty) {
    if (isMissingNow(rule, ctx.columnDate, ctx.values)) {
      const res = evaluateMissing({ ...rule, config: whenEmpty.config }, { ...ctx, columnDate: null })
      return whenEmpty.source === 'self' ? res : { ...res, missingColumnId: whenEmpty.source }
    }
  }
  switch (rule.kind) {
    case 'interval': return evaluateInterval(rule, ctx)
    case 'relative': return rule.config ? evaluateRelative(rule, ctx) : evaluateInterval(rule, ctx)
    case 'calendar': return rule.config ? evaluateCalendar(rule, ctx) : evaluateInterval(rule, ctx)
    case 'meter': return rule.config ? evaluateMeter(rule, ctx) : evaluateInterval(rule, ctx)
    case 'quota': return rule.config ? evaluateQuota(rule, ctx) : evaluateInterval(rule, ctx)
    case 'sequence': return rule.config ? evaluateSequence(rule, ctx) : evaluateInterval(rule, ctx)
    // Without its settings it reads as a plain blank-means-missing rule
    case 'missing': return evaluateMissing(rule.config ? rule : { ...rule, config: { kind: 'missing' } }, ctx)
    default:
      // A kind added to RuleKind without a case here fails typecheck.
      // engineRuleFrom() maps unknown stored kinds to 'interval', so this
      // fallback is only for safety.
      unhandledCase(rule.kind)
      return evaluateInterval(rule, ctx)
  }
}

/**
 * The date an extension is tied to: the anchor for relative and sequence
 * rules, the authorization's end date for quotas (their own column holds
 * nothing, so a renewal would otherwise keep the extension forever), the
 * rule's own date for the rest. A different date means a new cycle, and
 * the extension no longer applies.
 */
export function extensionAnchor(rule: EngineRule, columnDate: string | null, values: Record<number, string | null> | undefined): string {
  if ((rule.kind === 'relative' || rule.kind === 'sequence') && rule.config) {
    const a = (rule.config as RelativeConfig | SequenceConfig).anchorColumnId
    return toYmd(a === 'self' ? columnDate : values?.[a] ?? null) ?? ''
  }
  if (rule.kind === 'quota' && rule.config) return toYmd(values?.[(rule.config as QuotaConfig).endColumnId] ?? null) ?? ''
  return toYmd(columnDate) ?? ''
}

export interface StoredExtension { id: number; newDue: string; reason: string; anchor: string | null; step: number | null }

/** The extension that applies to this result (same anchor date and, for sequences, the same step), if any. */
export function matchExtension(exts: StoredExtension[] | undefined, anchor: string, step: number | undefined): StoredExtension | undefined {
  return (exts ?? []).find(e => (e.anchor ?? '') === anchor && (e.step ?? null) === (step ?? null))
}

/** Move a result to an extension's date, keeping where it came from. */
export function applyExtension(res: DeadlineResult, ext: { newDue: string; reason: string }, today: string): DeadlineResult {
  if (!res.due || res.state === 'done' || res.state === 'paused' || res.state === 'none') return res
  const moved = result(ext.newDue, today, `Extended to ${formatDue(ext.newDue)} (was ${formatDue(res.due)}): ${ext.reason}`, { label: res.label, step: res.step, ...(res.missing ? { missing: true as const } : {}), ...(res.missingColumnId !== undefined ? { missingColumnId: res.missingColumnId } : {}) })
  // A used-up quota still needs action now: a later end date doesn't give back visits.
  // Something missing does get the time: that's what extending it is for
  if (res.progress) {
    moved.progress = res.progress
    if (res.progress.used >= res.progress.limit) {
      moved.state = 'overdue'
      moved.daysUntil = Math.min(moved.daysUntil ?? 0, 0)
    }
  }
  return { ...moved, extended: { from: res.due, reason: ext.reason } }
}

type PartResult = 'holds' | 'blank' | 'fails'

/**
 * One test against a record. 'blank' is a test that fails only because its
 * column isn't filled in ("only when Needs check is Yes", "only when Rent
 * owed is above 0" with it blank): such a deadline is still tracked, a hidden
 * expired background check being worse than an extra colour (persona study
 * R4). "Is empty" and "has a date" are about the blank itself, so never 'blank'.
 */
function testPart(p: ConditionPart, values: Record<number, string | null> | undefined): PartResult {
  const stored = (values?.[p.columnId] ?? '').toString()
  // A link column holds its linked records' ids and names: test the names, any one of them for "is"
  const names = stored.includes(LINK_FIELD_SEP) ? parseLinkValue(stored).map(c => c.name) : null
  const raw = (names ? names.join(', ') : stored).trim()
  const norm = (v: string) => v.trim().toLowerCase()
  const matches = (v: string) => names ? names.some(n => norm(n) === norm(v)) : norm(v) === norm(raw)
  const failed = (): PartResult => raw === '' && (p.op === 'is' || p.op === 'not_empty' || (NUMBER_OPS as readonly string[]).includes(p.op)) ? 'blank' : 'fails'
  const ok = (b: boolean): PartResult => b ? 'holds' : failed()
  switch (p.op) {
    case 'empty': return ok(raw === '')
    case 'not_empty': return ok(raw !== '')
    case 'has_date': return ok(toYmd(raw) !== null)
    case 'is': return ok((p.values ?? []).some(matches))
    case 'is_not': return ok(!(p.values ?? []).some(matches))
    case 'gt': case 'gte': case 'lt': case 'lte': case 'eq': {
      const n = toNumber(raw || null)
      const target = p.number ?? 0
      if (n === null) return failed()
      return ok(p.op === 'gt' ? n > target : p.op === 'gte' ? n >= target : p.op === 'lt' ? n < target : p.op === 'lte' ? n <= target : n === target)
    }
    default: unhandledCase(p.op); return 'holds'
  }
}

/** Both tests of a condition: a real mismatch in either wins over a blank one */
function testCondition(cond: Condition | null, values: Record<number, string | null> | undefined): { result: PartResult; blankColumn?: number } {
  if (!cond) return { result: 'holds' }
  const parts: ConditionPart[] = [cond, ...(cond.and ? [cond.and] : [])]
  const results = parts.map(p => testPart(p, values))
  if (results.includes('fails')) return { result: 'fails' }
  const blank = results.indexOf('blank')
  return blank === -1 ? { result: 'holds' } : { result: 'blank', blankColumn: parts[blank]!.columnId }
}

/** Whether a rule's "only when…" condition holds for this record (no condition = always). */
export function conditionHolds(cond: Condition | null, values: Record<number, string | null> | undefined): boolean {
  return testCondition(cond, values).result === 'holds'
}

function describePart(p: ConditionPart): string {
  const list = (p.values ?? []).join(' or ')
  const num = (p.number ?? 0).toLocaleString('en-US')
  switch (p.op) {
    case 'is': return `it's ${list}`
    case 'is_not': return `it isn't ${list}`
    case 'empty': return 'that field is empty'
    case 'not_empty': return 'that field is filled in'
    case 'has_date': return 'that date is entered'
    case 'gt': return `it's above ${num}`
    case 'gte': return `it's at least ${num}`
    case 'lt': return `it's below ${num}`
    case 'lte': return `it's at most ${num}`
    case 'eq': return `it's ${num}`
    default: unhandledCase(p.op); return 'a condition holds'
  }
}

function describeCondition(cond: Condition): string {
  const first = cond.op === 'is_not' && !cond.and ? `not while it's ${(cond.values ?? []).join(' or ')}` : `only while ${describePart(cond)}`
  return cond.and ? `${first} and ${describePart(cond.and)}` : first
}

/**
 * A condition that fails only because a column it tests isn't filled in.
 * Such a deadline is still tracked (persona study R4). A value that's there
 * and doesn't match still hides or pauses.
 */
export function conditionBlank(cond: Condition | null, values: Record<number, string | null> | undefined): boolean {
  return testCondition(cond, values).result === 'blank'
}

/** What's due for one record under one rule. */
export function evaluate(rule: EngineRule, ctx: RecordContext): DeadlineResult {
  if (!conditionHolds(rule.condition, ctx.values)) {
    const tested = testCondition(rule.condition, ctx.values)
    if (tested.result === 'blank') {
      const res = evaluateHeld(rule, ctx)
      if (res.state === 'none' && !res.upcoming) return res
      const name = tested.blankColumn === rule.condition?.columnId ? rule.conditionColumnName : rule.andColumnName
      const why = `Counted because ${name?.trim() || 'the column it depends on'} is blank`
      return { ...res, detail: res.detail ? `${res.detail} · ${why}` : why }
    }
    if (rule.condition!.whenFalse === 'hide') return NONE
    const res = evaluateKind(rule, ctx)
    return { ...res, state: 'paused', daysUntil: null, detail: `Paused (${describeCondition(rule.condition!)})${res.detail ? ` · ${res.detail}` : ''}` }
  }
  return evaluateHeld(rule, ctx)
}

/**
 * A stored "last done" date that hasn't happened yet: a repeating rule
 * (interval with a repeat, or calendar) whose own date is after today. Most
 * likely a due date typed or imported as a done date ("Last done Dec 4, 2026",
 * persona study R4); screens say so instead. The result above is unchanged.
 */
export function lastDoneInFuture(storedYmd: string | null | undefined, rule: Pick<EngineRule, 'kind' | 'interval'>, today: string): boolean {
  const stored = storedYmd ? toYmd(storedYmd) : null
  if (!stored) return false
  const repeating = rule.kind === 'calendar' || (rule.kind === 'interval' && hasInterval(rule.interval))
  return repeating && stored > today
}

/** A rule whose condition holds (or has none): the kind's date, then extensions and days off. */
function evaluateHeld(rule: EngineRule, ctx: RecordContext): DeadlineResult {
  const res = evaluateKind(rule, ctx)
  if (ctx.extension) return applyExtension(res, ctx.extension, ctx.today)
  // A forward roll can make a nominally late date upcoming again. Quotas
  // have their own end date and warnings, independent of the work week.
  if (rule.businessDays && res.due && res.state !== 'done' && rule.kind !== 'quota') {
    const rolled = workingDate(res.due, rule, ctx)
    if (rolled !== res.due) {
      const daysUntil = daysBetween(ctx.today, rolled)
      const missing = rule.kind === 'missing' ? rule.config as MissingConfig | null : missingWhenEmptyOf(rule)?.config
      const state = res.missing && !missing?.allowDays && daysUntil === 0 ? 'overdue' : stateFor(daysUntil)
      return { ...res, due: rolled, daysUntil, state, detail: `Due ${formatDue(rolled)}, the working day ${rule.rollForward ? 'after' : 'before'} ${formatDue(res.due)} · ${res.detail}` }
    }
  }
  return res
}

/** What a caller has loaded for one record under one rule (AUDIT-074). */
export interface RecordSources {
  today: string
  columnDate: string | null
  values?: Record<number, string | null>
  holidays?: Set<string>
  weekend?: number[]
  meterHistory?: Array<{ at: string; value: number }>
  activityCount?: number
  /** Every step checked off on the column; only those done for the current anchor count */
  progress?: Array<{ step: number; anchor: string | null }>
  /** The rule's own date before its latest change; undefined = not known */
  previousDone?: string | null
  finishedFor?: string[]
  /** The local day the record was added */
  recordAdded?: string | null
  /** The local day the rule was made */
  ruleAdded?: string | null
}

/**
 * The one way to turn loaded data into a RecordContext. The dashboard, the
 * grid and the compliance report each built their own and drifted apart
 * (compliance never passed previousDone), so a late calendar completion
 * counted as on time in one place and overdue in another.
 */
export function buildRecordContext(rule: EngineRule, s: RecordSources): RecordContext {
  const anchor = sequenceAnchor(rule, s.columnDate, s.values)
  return {
    today: s.today,
    columnDate: s.columnDate,
    values: s.values,
    holidays: s.holidays,
    weekend: s.weekend,
    meterHistory: s.meterHistory,
    activityCount: s.activityCount,
    progress: s.progress?.filter(p => p.anchor === anchor).map(p => p.step),
    ...(s.previousDone !== undefined ? { previousDone: s.previousDone } : {}),
    ...(s.finishedFor ? { finishedFor: s.finishedFor } : {}),
    ...(s.recordAdded ? { recordAdded: s.recordAdded } : {}),
    ...(s.ruleAdded ? { ruleAdded: s.ruleAdded } : {}),
  }
}

/** A one-off date: "the date is the deadline", no repeat. Done asks Renewed or Finished (Decision E1). */
export function isOneOff(rule: EngineRule): boolean {
  return rule.kind === 'interval' && !hasInterval(rule.interval)
}

/**
 * Rules whose own column holds the day it was done, not a due date: those
 * belong on a Deadline column (Decision E1). Rules counted from their own
 * column ('self') keep a Date column.
 */
export function needsDeadlineColumn(rule: EngineRule): boolean {
  if (!rule.config) return false
  if (rule.kind === 'calendar') return true
  if (rule.kind === 'relative' || rule.kind === 'sequence') return (rule.config as RelativeConfig | SequenceConfig).anchorColumnId !== 'self'
  return false
}

/** What the "current reading?" question needs for a meter rule: the unit, the interval and the readings now (D-31). */
export interface MeterInfo { unit: string; every: number; current: number | null; lastService: number | null }

export function meterInfo(rule: EngineRule, values: Record<number, string | null> | undefined): MeterInfo | null {
  if (rule.kind !== 'meter' || !rule.config) return null
  const c = rule.config as MeterConfig
  return { unit: c.unit, every: meterLimits(c, values).every, current: toNumber(values?.[c.readingColumnId]), lastService: toNumber(values?.[c.lastServiceReadingColumnId]) }
}

/** A reading that's probably a typo: below the last service, or far beyond what the interval allows. */
export function implausibleReading(reading: number, info: MeterInfo): string | null {
  const fmt = (n: number) => `${n.toLocaleString('en-US', { maximumFractionDigits: 1 })} ${info.unit}`
  if (info.lastService !== null && reading < info.lastService) return `That's lower than the reading at the last service (${fmt(info.lastService)}).`
  if (info.current !== null && reading < info.current) return `That's lower than the reading on file (${fmt(info.current)}).`
  const base = info.current ?? info.lastService
  if (base !== null && reading - base > info.every * 10) return `That's ${fmt(reading - base)} more than the reading on file. Is it right?`
  return null
}

/** The column whose history a meter rule needs (its readings), or null. */
export function meterHistoryColumn(rule: EngineRule): number | null {
  return rule.kind === 'meter' && rule.config ? (rule.config as MeterConfig).readingColumnId : null
}

/** Columns besides the rule's own that the loader must fetch for this rule. */
export function referencedColumns(rule: EngineRule): number[] {
  const ids = new Set<number>()
  if (rule.condition) ids.add(rule.condition.columnId)
  if (rule.condition?.and) ids.add(rule.condition.and.columnId)
  if (rule.kind === 'interval' && rule.config) {
    const every = (rule.config as IntervalConfig).everyColumnId
    if (every !== undefined) ids.add(every)
  }
  const whenEmpty = missingWhenEmptyOf(rule)
  if (whenEmpty?.config.fromColumnId) ids.add(whenEmpty.config.fromColumnId)
  if (whenEmpty?.when) {
    ids.add(whenEmpty.when.columnId)
    if (whenEmpty.when.and) ids.add(whenEmpty.when.and.columnId)
  }
  if (rule.kind === 'relative' && rule.config) {
    const a = (rule.config as RelativeConfig).anchorColumnId
    if (a !== 'self') ids.add(a)
    const o = (rule.config as RelativeConfig).offsetColumnId
    if (o) ids.add(o)
  }
  if (rule.kind === 'calendar' && rule.config) {
    const f = (rule.config as CalendarConfig).fromColumnMonth
    if (f) ids.add(f)
  }
  if (rule.kind === 'meter' && rule.config) {
    const m = rule.config as MeterConfig
    ids.add(m.readingColumnId)
    ids.add(m.lastServiceReadingColumnId)
    if (m.everyColumnId) ids.add(m.everyColumnId)
    if (m.timeEveryColumnId) ids.add(m.timeEveryColumnId)
  }
  if (rule.kind === 'sequence' && rule.config) {
    const a = (rule.config as SequenceConfig).anchorColumnId
    if (a !== 'self') ids.add(a)
  }
  if (rule.kind === 'missing' && rule.config) {
    const f = (rule.config as MissingConfig).fromColumnId
    if (f) ids.add(f)
  }
  if (rule.kind === 'quota' && rule.config) {
    const q = rule.config as QuotaConfig
    ids.add(q.startColumnId)
    ids.add(q.endColumnId)
    if (q.limitColumnId) ids.add(q.limitColumnId)
    if (q.countColumnId) ids.add(q.countColumnId)
  }
  return [...ids]
}
