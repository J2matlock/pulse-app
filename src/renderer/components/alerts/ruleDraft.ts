/**
 * The rule editor's form state for the W05 kinds, and turning it into the
 * stored `rule_config` / `rule_condition` (checked with the engine's zod
 * schemas, so the editor can never save settings the engine would ignore).
 */
import {
  parseRuleConfig, conditionSchema, NUMBER_OPS,
  type RuleKind, type Condition, type ConditionOp, type ConditionPart, type RelativeConfig, type CalendarConfig, type MeterConfig, type QuotaConfig, type SequenceConfig,
  type IntervalConfig, type IntervalUnit, type MissingConfig, type MissingWhenEmpty, type MissingWhen,
  missingSource,
} from '../../../shared/deadlineEngine'
import { wordNow } from '../../utils/vocab'
import { unhandledCase } from '../../../shared/assertNever'

export type OffsetUnit = 'days' | 'months' | 'businessDays'
export type Anchor = number | 'self' | null

export interface StepDraft { label: string; amount: string; unit: OffsetUnit }

export interface RuleDraft {
  kind: RuleKind
  /** "After the date in this column": how often comes from a number column on each record */
  ivFromColumn: boolean
  ivColumn: number | null
  ivUnit: IntervalUnit
  relAnchor: Anchor
  relAmount: string
  relUnit: OffsetUnit
  relDirection: 'after' | 'before'
  /** How many from a number column on each record (the amount above where it's blank) */
  relFromColumn: number | null
  calMode: 'fixed' | 'anniversary'
  calMonths: number[]
  calDay: string
  calFromColumn: number | null
  calLead: string
  meterReading: number | null
  meterLast: number | null
  meterEvery: string
  meterUnit: string
  meterFallbackAmount: string
  meterFallbackUnit: 'days' | 'months'
  meterTypical: string
  /** Each record's own "every" and time limit, from number columns */
  meterEveryColumn: number | null
  meterTimeColumn: number | null
  meterTimeUnit: IntervalUnit
  quotaTypes: string[]
  /** What's counted: notes of the chosen kinds, or a summary column (linked records) */
  quotaCountFrom: 'notes' | 'column'
  quotaCountColumn: number | null
  quotaLimitMode: 'fixed' | 'column'
  quotaLimit: string
  quotaLimitColumn: number | null
  quotaStart: number | null
  quotaEnd: number | null
  quotaWarnRemaining: string
  quotaWarnDays: string
  seqAnchor: Anchor
  seqSteps: StepDraft[]
  seqRepeat: boolean
  seqRepeatAmount: string
  seqRepeatUnit: 'days' | 'months'
  /** "Due while this is empty": on a count, while fewer than misFewer are linked */
  misCount: boolean
  misFewer: string
  misAllow: string
  misFrom: number | null
  /** "Also count it as missing while the date is empty", with its own time allowed and the date that counts from */
  emptyMissing: boolean
  emptyAllow: string
  emptyFrom: number | null
  /** "Show as missing only when…": its own test (and a second), narrower than "Only when…" */
  emptyWhenOn: boolean
  emptyWhenColumn: number | null
  emptyWhenOp: ConditionOp
  emptyWhenValues: string
  emptyWhenNumber: string
  emptyWhen2On: boolean
  emptyWhen2Column: number | null
  emptyWhen2Op: ConditionOp
  emptyWhen2Values: string
  emptyWhen2Number: string
  condOn: boolean
  condColumn: number | null
  condOp: ConditionOp
  condValues: string
  condNumber: string
  condWhenFalse: Condition['whenFalse']
  /** "And also…": a second test that must hold too */
  cond2On: boolean
  cond2Column: number | null
  cond2Op: ConditionOp
  cond2Values: string
  cond2Number: string
}

export const EMPTY_DRAFT: RuleDraft = {
  kind: 'interval',
  ivFromColumn: false, ivColumn: null, ivUnit: 'months',
  relAnchor: null, relAmount: '30', relUnit: 'days', relDirection: 'after', relFromColumn: null,
  calMode: 'fixed', calMonths: [], calDay: '15', calFromColumn: null, calLead: '30',
  meterReading: null, meterLast: null, meterEvery: '5000', meterUnit: 'mi', meterFallbackAmount: '', meterFallbackUnit: 'months', meterTypical: '', meterEveryColumn: null, meterTimeColumn: null, meterTimeUnit: 'months',
  quotaTypes: [], quotaCountFrom: 'notes', quotaCountColumn: null, quotaLimitMode: 'fixed', quotaLimit: '12', quotaLimitColumn: null, quotaStart: null, quotaEnd: null, quotaWarnRemaining: '2', quotaWarnDays: '14',
  seqAnchor: 'self', seqSteps: [{ label: '', amount: '30', unit: 'days' }], seqRepeat: false, seqRepeatAmount: '12', seqRepeatUnit: 'months',
  misCount: false, misFewer: '1', misAllow: '', misFrom: null,
  emptyMissing: false, emptyAllow: '', emptyFrom: null,
  emptyWhenOn: false, emptyWhenColumn: null, emptyWhenOp: 'is', emptyWhenValues: '', emptyWhenNumber: '0',
  emptyWhen2On: false, emptyWhen2Column: null, emptyWhen2Op: 'is', emptyWhen2Values: '', emptyWhen2Number: '0',
  condOn: false, condColumn: null, condOp: 'is', condValues: '', condNumber: '0', condWhenFalse: 'pause',
  cond2On: false, cond2Column: null, cond2Op: 'is', cond2Values: '', cond2Number: '0',
}

type Offset = { days?: number; months?: number; businessDays?: number }

function toOffset(amount: string, unit: OffsetUnit): Offset {
  const n = Math.max(0, parseInt(amount, 10) || 0)
  return n === 0 ? {} : { [unit]: n }
}

function fromOffset(o: Offset | undefined): { amount: string; unit: OffsetUnit } {
  if (o?.businessDays) return { amount: String(o.businessDays), unit: 'businessDays' }
  if (o?.months) return { amount: String(o.months), unit: 'months' }
  return { amount: String(o?.days ?? 0), unit: 'days' }
}

const num = (s: string): number | undefined => {
  const n = Number(s.replace(/,/g, '').trim())
  return s.trim() !== '' && Number.isFinite(n) ? n : undefined
}

function parseJson(raw: string | null | undefined): unknown {
  if (!raw) return null
  try { return JSON.parse(raw) } catch { return null }
}

/** Form state from a stored rule (unreadable settings start from the defaults). */
export function draftFromRule(rule?: { kind?: RuleKind | null; rule_config?: string | null; rule_condition?: string | null }): RuleDraft {
  const d: RuleDraft = { ...EMPTY_DRAFT, seqSteps: [...EMPTY_DRAFT.seqSteps] }
  const kind = rule?.kind ?? 'interval'
  const parsed = parseRuleConfig(kind, parseJson(rule?.rule_config))
  d.kind = parsed.ok ? kind : 'interval'
  const cfg = parsed.ok ? parsed.config : null
  const whenEmpty = cfg as MissingWhenEmpty | null
  if (whenEmpty?.missingWhenEmpty) {
    Object.assign(d, { emptyMissing: true, emptyAllow: whenEmpty.missingAllowDays ? String(whenEmpty.missingAllowDays) : '', emptyFrom: whenEmpty.missingFromColumnId ?? null })
    const w = whenEmpty.missingWhen
    if (w) Object.assign(d, { emptyWhenOn: true, emptyWhenColumn: w.columnId, emptyWhenOp: w.op, emptyWhenValues: (w.values ?? []).join(', '), emptyWhenNumber: String(w.number ?? 0) })
    if (w?.and) Object.assign(d, { emptyWhen2On: true, emptyWhen2Column: w.and.columnId, emptyWhen2Op: w.and.op, emptyWhen2Values: (w.and.values ?? []).join(', '), emptyWhen2Number: String(w.and.number ?? 0) })
  }
  if (cfg && d.kind === 'interval') {
    const c = cfg as IntervalConfig
    if (c.everyColumnId !== undefined && c.unit !== undefined) Object.assign(d, { ivFromColumn: true, ivColumn: c.everyColumnId, ivUnit: c.unit })
  } else if (cfg && d.kind === 'relative') {
    const c = cfg as RelativeConfig
    const o = fromOffset(c.offset)
    Object.assign(d, { relAnchor: c.anchorColumnId, relAmount: o.amount, relUnit: o.unit, relDirection: c.offset.direction, relFromColumn: c.offsetColumnId ?? null })
  } else if (cfg && d.kind === 'calendar') {
    const c = cfg as CalendarConfig
    Object.assign(d, {
      calMode: c.fromColumnMonth ? 'anniversary' : 'fixed', calMonths: c.months ?? [], calDay: c.day !== undefined ? String(c.day) : '15',
      calFromColumn: c.fromColumnMonth ?? null, calLead: c.lead !== undefined ? String(c.lead) : '',
    })
  } else if (cfg && d.kind === 'meter') {
    const c = cfg as MeterConfig
    const fb = c.timeFallback?.months ? { a: String(c.timeFallback.months), u: 'months' as const } : c.timeFallback?.days ? { a: String(c.timeFallback.days), u: 'days' as const } : { a: '', u: 'months' as const }
    Object.assign(d, {
      meterReading: c.readingColumnId, meterLast: c.lastServiceReadingColumnId, meterEvery: String(c.every), meterUnit: c.unit,
      meterFallbackAmount: fb.a, meterFallbackUnit: fb.u, meterTypical: c.typicalPerDay !== undefined ? String(c.typicalPerDay) : '',
      meterEveryColumn: c.everyColumnId ?? null, meterTimeColumn: c.timeEveryColumnId ?? null, meterTimeUnit: c.timeUnit ?? 'months',
    })
  } else if (cfg && d.kind === 'quota') {
    const c = cfg as QuotaConfig
    Object.assign(d, {
      quotaTypes: c.activityTypes, quotaCountFrom: c.countColumnId !== undefined ? 'column' : 'notes', quotaCountColumn: c.countColumnId ?? null,
      quotaLimitMode: c.limitColumnId ? 'column' : 'fixed', quotaLimit: c.limit !== undefined ? String(c.limit) : '',
      quotaLimitColumn: c.limitColumnId ?? null, quotaStart: c.startColumnId, quotaEnd: c.endColumnId,
      quotaWarnRemaining: String(c.warnRemaining), quotaWarnDays: String(c.warnDaysBeforeEnd),
    })
  } else if (cfg && d.kind === 'sequence') {
    const c = cfg as SequenceConfig
    const rp = c.repeatLast?.months ? { a: String(c.repeatLast.months), u: 'months' as const } : c.repeatLast?.days ? { a: String(c.repeatLast.days), u: 'days' as const } : null
    Object.assign(d, {
      seqAnchor: c.anchorColumnId, seqSteps: c.steps.map(s => ({ label: s.label, ...fromOffset(s.offset) })),
      seqRepeat: !!rp, seqRepeatAmount: rp?.a ?? '12', seqRepeatUnit: rp?.u ?? 'months',
    })
  } else if (cfg && d.kind === 'missing') {
    const c = cfg as MissingConfig
    Object.assign(d, {
      misCount: c.fewerThan !== undefined, misFewer: String(c.fewerThan ?? 1),
      misAllow: c.allowDays ? String(c.allowDays) : '', misFrom: c.fromColumnId ?? null,
    })
  }
  const cond = conditionSchema.safeParse(parseJson(rule?.rule_condition))
  if (cond.success) {
    Object.assign(d, { condOn: true, condColumn: cond.data.columnId, condOp: cond.data.op, condValues: (cond.data.values ?? []).join(', '), condNumber: String(cond.data.number ?? 0), condWhenFalse: cond.data.whenFalse })
    const and = cond.data.and
    if (and) Object.assign(d, { cond2On: true, cond2Column: and.columnId, cond2Op: and.op, cond2Values: (and.values ?? []).join(', '), cond2Number: String(and.number ?? 0) })
  }
  return d
}

type Built<T> = { ok: true; value: T } | { ok: false; error: string }

/** The kind's settings as stored, or what's still missing in plain words. */
export function draftToConfig(d: RuleDraft): Built<object | null> {
  let raw: object | null = null
  switch (d.kind) {
    case 'interval':
      if (!d.ivFromColumn) { raw = { kind: 'interval' }; break }
      if (d.ivColumn === null) return { ok: false, error: 'Choose the number column that says how often.' }
      raw = { kind: 'interval', everyColumnId: d.ivColumn, unit: d.ivUnit }
      break
    case 'relative':
      if (d.relAnchor === null) return { ok: false, error: 'Choose the date this deadline is worked out from.' }
      raw = { kind: 'relative', anchorColumnId: d.relAnchor, offset: { ...toOffset(d.relAmount, d.relUnit), direction: d.relDirection }, ...(d.relFromColumn !== null ? { offsetColumnId: d.relFromColumn } : {}) }
      break
    case 'calendar': {
      const lead = num(d.calLead)
      if (d.calMode === 'anniversary') {
        if (d.calFromColumn === null) return { ok: false, error: 'Choose the date to repeat every year.' }
        raw = { kind: 'calendar', fromColumnMonth: d.calFromColumn, ...(lead !== undefined ? { lead } : {}) }
      } else {
        if (d.calMonths.length === 0) return { ok: false, error: 'Choose at least one month.' }
        const day = d.calDay === 'last' ? 'last' : num(d.calDay)
        if (day === undefined) return { ok: false, error: 'Enter the day of the month.' }
        raw = { kind: 'calendar', months: [...d.calMonths].sort((a, b) => a - b), day, ...(lead !== undefined ? { lead } : {}) }
      }
      break
    }
    case 'meter': {
      if (d.meterReading === null || d.meterLast === null) return { ok: false, error: 'Choose the columns for the current reading and the reading at the last service.' }
      if (d.meterReading === d.meterLast) return { ok: false, error: 'The current reading and the last-service reading need different columns.' }
      const every = num(d.meterEvery)
      if (!every || every <= 0) return { ok: false, error: 'Enter how much use between services.' }
      const fb = num(d.meterFallbackAmount)
      const typical = num(d.meterTypical)
      raw = {
        kind: 'meter', readingColumnId: d.meterReading, lastServiceReadingColumnId: d.meterLast, every, unit: d.meterUnit.trim() || 'units',
        ...(fb ? { timeFallback: { [d.meterFallbackUnit]: Math.round(fb) } } : {}),
        ...(typical ? { typicalPerDay: typical } : {}),
        ...(d.meterEveryColumn !== null ? { everyColumnId: d.meterEveryColumn } : {}),
        ...(d.meterTimeColumn !== null ? { timeEveryColumnId: d.meterTimeColumn, timeUnit: d.meterTimeUnit } : {}),
      }
      break
    }
    case 'quota': {
      if (d.quotaCountFrom === 'column' && d.quotaCountColumn === null) return { ok: false, error: 'Choose the summary column that counts them.' }
      if (d.quotaCountFrom === 'notes' && d.quotaTypes.length === 0) return { ok: false, error: `Choose which kinds of ${wordNow('activity', { many: true })} count.` }
      if (d.quotaStart === null || d.quotaEnd === null) return { ok: false, error: 'Choose the start and end date columns.' }
      const limit = num(d.quotaLimit)
      if (d.quotaLimitMode === 'column' ? d.quotaLimitColumn === null : !limit) return { ok: false, error: 'Set how many are allowed.' }
      raw = {
        kind: 'quota', activityTypes: d.quotaCountFrom === 'column' ? [] : d.quotaTypes, startColumnId: d.quotaStart, endColumnId: d.quotaEnd,
        ...(d.quotaCountFrom === 'column' && d.quotaCountColumn !== null ? { countColumnId: d.quotaCountColumn } : {}),
        ...(d.quotaLimitMode === 'column' ? { limitColumnId: d.quotaLimitColumn } : { limit: Math.round(limit!) }),
        warnRemaining: Math.max(0, Math.round(num(d.quotaWarnRemaining) ?? 0)), warnDaysBeforeEnd: Math.max(0, Math.round(num(d.quotaWarnDays) ?? 0)),
      }
      break
    }
    case 'sequence': {
      if (d.seqAnchor === null) return { ok: false, error: 'Choose the date the steps count from.' }
      if (d.seqSteps.some(s => !s.label.trim())) return { ok: false, error: 'Give every step a name.' }
      const rp = num(d.seqRepeatAmount)
      raw = {
        kind: 'sequence', anchorColumnId: d.seqAnchor,
        steps: d.seqSteps.map(s => ({ label: s.label.trim(), offset: toOffset(s.amount, s.unit) })),
        ...(d.seqRepeat && rp ? { repeatLast: { [d.seqRepeatUnit]: Math.round(rp) } } : {}),
      }
      break
    }
    case 'missing': {
      const fewer = num(d.misFewer)
      if (d.misCount && (!fewer || fewer < 1)) return { ok: false, error: 'Enter how many are needed (1 or more).' }
      const allow = num(d.misAllow)
      if (allow !== undefined && allow < 0) return { ok: false, error: 'The days allowed can\'t be below 0.' }
      raw = {
        kind: 'missing',
        ...(d.misCount ? { fewerThan: Math.round(fewer!) } : {}),
        ...(allow ? { allowDays: Math.round(allow) } : {}),
        ...(allow && d.misFrom !== null ? { fromColumnId: d.misFrom } : {}),
      }
      break
    }
    default:
      // A kind added to RuleKind without a case fails typecheck. A kind this
      // version doesn't know (a rule from a newer backup) keeps no settings,
      // as before; saving it is refused by the main process.
      unhandledCase(d.kind)
  }
  const empty = emptyMissingOf(d, raw)
  if (!empty.ok) return empty
  if (raw) raw = { ...raw, ...empty.value }
  // A plain interval rule with nothing else set keeps no settings, as before
  if (d.kind === 'interval' && raw && Object.keys(raw).length === 1) raw = null
  const checked = parseRuleConfig(d.kind, raw)
  return checked.ok ? { ok: true, value: checked.config as object | null } : { ok: false, error: checked.error }
}

/**
 * Whether the tick "Also count it as missing while the date is empty" can be
 * offered for these settings: the kind counts from a date (an anniversary
 * only when it's set to repeat a date).
 */
export function offersEmptyMissing(d: Pick<RuleDraft, 'kind' | 'calMode'>): boolean {
  if (d.kind === 'calendar') return d.calMode === 'anniversary'
  return missingSource({ kind: d.kind, config: null }) !== null
}

/** The tick's settings to add to the kind's, or what's wrong with them */
function emptyMissingOf(d: RuleDraft, raw: object | null): Built<MissingWhenEmpty> {
  if (!d.emptyMissing || !raw || !offersEmptyMissing(d)) return { ok: true, value: {} }
  const allow = num(d.emptyAllow)
  if (allow !== undefined && allow < 0) return { ok: false, error: 'The days allowed can\'t be below 0.' }
  let when: MissingWhen | null = null
  if (d.emptyWhenOn) {
    const what = '"Show as missing only when…"'
    const first = partOf(d.emptyWhenColumn, d.emptyWhenOp, d.emptyWhenValues, d.emptyWhenNumber, what)
    if (!first.ok) return first
    const second = d.emptyWhen2On ? partOf(d.emptyWhen2Column, d.emptyWhen2Op, d.emptyWhen2Values, d.emptyWhen2Number, what) : null
    if (second && !second.ok) return second
    when = { ...first.value, ...(second?.ok ? { and: second.value } : {}) }
  }
  return {
    ok: true,
    value: {
      missingWhenEmpty: true,
      ...(allow ? { missingAllowDays: Math.round(allow) } : {}),
      ...(allow && d.emptyFrom !== null ? { missingFromColumnId: d.emptyFrom } : {}),
      ...(when ? { missingWhen: when } : {}),
    },
  }
}

/** One test of "Only when…" from its boxes, or what's missing */
function partOf(columnId: number | null, op: ConditionOp, valuesText: string, numberText: string, what = '"Only when…"'): Built<ConditionPart> {
  if (columnId === null) return { ok: false, error: `Choose the column for ${what}.` }
  const needsValues = op === 'is' || op === 'is_not'
  const values = valuesText.split(',').map(v => v.trim()).filter(Boolean)
  if (needsValues && values.length === 0) return { ok: false, error: `Enter the value for ${what}.` }
  const isNumber = (NUMBER_OPS as readonly string[]).includes(op)
  const n = num(numberText)
  if (isNumber && n === undefined) return { ok: false, error: `Enter the number for ${what}.` }
  return { ok: true, value: { columnId, op, ...(needsValues ? { values } : {}), ...(isNumber ? { number: n } : {}) } }
}

/** The "only when…" condition as stored (null when it's off). */
export function draftToCondition(d: RuleDraft): Built<Condition | null> {
  if (!d.condOn) return { ok: true, value: null }
  const first = partOf(d.condColumn, d.condOp, d.condValues, d.condNumber)
  if (!first.ok) return first
  const second = d.cond2On ? partOf(d.cond2Column, d.cond2Op, d.cond2Values, d.cond2Number) : null
  if (second && !second.ok) return second
  const r = conditionSchema.safeParse({ ...first.value, whenFalse: d.condWhenFalse, ...(second?.ok ? { and: second.value } : {}) })
  return r.success ? { ok: true, value: r.data } : { ok: false, error: 'The "Only when…" setting isn\'t complete.' }
}
