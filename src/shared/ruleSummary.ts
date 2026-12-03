/**
 * A deadline rule in a few plain words: "Every 6 months", "45 days after
 * Referral date", "Every Mar 31". Used for automatic rule names, header
 * tooltips and the Settings list.
 */
import { engineRuleFrom, missingWhenEmptyOf, ordinal, type Condition, type ConditionOp, type ConditionPart, type RelativeConfig, type CalendarConfig, type MeterConfig, type QuotaConfig, type SequenceConfig, type IntervalConfig, type MissingConfig, type IntervalUnit } from './deadlineEngine'
import { describeInterval, type RuleInterval } from './ruleInterval'
import { unhandledCase } from './assertNever'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']


function amount(o: { days?: number; months?: number; businessDays?: number }): string {
  const parts = [
    o.months ? (o.months % 12 === 0 ? `${o.months / 12} year${o.months === 12 ? '' : 's'}` : `${o.months} month${o.months === 1 ? '' : 's'}`) : '',
    o.days ? `${o.days} day${o.days === 1 ? '' : 's'}` : '',
    o.businessDays ? `${o.businessDays} working day${o.businessDays === 1 ? '' : 's'}` : '',
  ].filter(Boolean)
  return parts.join(' and ') || '0 days'
}

/**
 * The rule's own interval in the unit a record's number is read in, for
 * "(12 when blank)"; in its own words when it doesn't divide evenly ("(30 days when blank)").
 */
export function fallbackWords(unit: IntervalUnit, iv: RuleInterval): string {
  const per: Record<IntervalUnit, number> = { days: 1, weeks: 7, months: 1, years: 12 }
  const have = unit === 'days' || unit === 'weeks' ? iv.days : iv.months
  if (have > 0 && have % per[unit] === 0) return String(have / per[unit])
  return amount({ days: iv.days, months: iv.months })
}

export function ruleSummary(rule: Parameters<typeof engineRuleFrom>[0], columnName: (id: number) => string | undefined = () => undefined): string {
  const r = engineRuleFrom(rule)
  const base = kindSummary(r, columnName)
  // "Also count it as missing while the date is empty"
  const whenEmpty = missingWhenEmptyOf(r)
  if (!whenEmpty) return base
  const c = whenEmpty.config
  const allowed = c.allowDays ? `, ${amount({ days: c.allowDays })} allowed${c.fromColumnId ? ` from ${columnName(c.fromColumnId) ?? 'another date'}` : ''}` : ''
  const which = whenEmpty.source === 'self' ? 'empty' : `${columnName(whenEmpty.source) ?? 'its date'} is empty`
  return `${base}; missing while ${which}${allowed}${whenEmpty.when ? `, ${conditionWords(whenEmpty.when, columnName)}` : ''}`
}

function kindSummary(r: ReturnType<typeof engineRuleFrom>, columnName: (id: number) => string | undefined): string {
  const col = (id: number | 'self') => id === 'self' ? 'this date' : columnName(id) ?? 'another date'
  switch (r.kind) {
    case 'relative': {
      const c = r.config as RelativeConfig
      // Read from each record: "Notice days days before Lease end (60 when blank)"
      if (c.offsetColumnId !== undefined) {
        const unit = c.offset.businessDays ? 'working days' : c.offset.months ? 'months' : 'days'
        const own = c.offset.businessDays ?? c.offset.months ?? c.offset.days ?? 0
        return `${columnName(c.offsetColumnId) ?? 'number'} ${unit} ${c.offset.direction} ${col(c.anchorColumnId)} (${own} when blank)`
      }
      return `${amount(c.offset)} ${c.offset.direction} ${col(c.anchorColumnId)}`
    }
    case 'calendar': {
      const c = r.config as CalendarConfig
      if (c.fromColumnMonth) return `Every year on the ${col(c.fromColumnMonth)} date`
      const months = [...new Set(c.months ?? [])].sort((a, b) => a - b)
      const day = c.day === 'last' ? 'last day' : ordinal(c.day ?? 1)
      if (months.length === 12) return `Monthly on the ${day}`
      if (months.length === 1) return c.day === 'last' ? `Every ${MONTHS[months[0]! - 1]} (last day)` : `Every ${MONTHS[months[0]! - 1]} ${c.day ?? 1}`
      return `${months.map(m => MONTHS[m - 1]).join(', ')} on the ${day}`
    }
    case 'meter': {
      const c = r.config as MeterConfig
      // Read from each record: "Every Service miles mi (5,000 when blank)"
      const every = c.everyColumnId !== undefined
        ? `Every ${columnName(c.everyColumnId) ?? 'number'} ${c.unit} (${c.every.toLocaleString('en-US')} when blank)`
        : `Every ${c.every.toLocaleString('en-US')} ${c.unit}`
      if (c.timeEveryColumnId !== undefined) {
        const fb = c.timeFallback ? amount(c.timeFallback) : 'none'
        return `${every} or ${columnName(c.timeEveryColumnId) ?? 'number'} ${c.timeUnit ?? 'months'} (${fb} when blank)`
      }
      return c.timeFallback ? `${every} or ${amount(c.timeFallback)}` : every
    }
    case 'quota': {
      const c = r.config as QuotaConfig
      return c.limit !== undefined ? `${c.limit} allowed until ${col(c.endColumnId)}` : `A limited number until ${col(c.endColumnId)}`
    }
    case 'sequence': {
      const c = r.config as SequenceConfig
      const names = c.steps.map(s => s.label)
      return names.length <= 3 ? names.join(', then ') : `${names.length} steps: ${names[0]}, ${names[1]}…`
    }
    case 'missing': {
      const c = (r.config ?? { kind: 'missing' }) as MissingConfig
      const what = c.fewerThan !== undefined ? (c.fewerThan === 1 ? 'Due while none are linked' : `Due while fewer than ${c.fewerThan} are linked`) : 'Due while this is empty'
      if (!c.allowDays) return what
      return `${what}, ${amount({ days: c.allowDays })} allowed${c.fromColumnId ? ` from ${col(c.fromColumnId)}` : ''}`
    }
    case 'interval': {
      const c = r.config as IntervalConfig | null
      if (!c || c.everyColumnId === undefined || c.unit === undefined) return describeInterval(r.interval)
      // How often comes from a number on each record: "Every Pump every years (2 when blank)"
      const eom = r.interval.endOfMonth ? ', due by the end of that month' : ''
      return `Every ${columnName(c.everyColumnId) ?? 'number'} ${c.unit} (${fallbackWords(c.unit, r.interval)} when blank)${eom}`
    }
    default:
      // engineRuleFrom() only returns known kinds; a new kind without a case fails typecheck
      unhandledCase(r.kind)
      return describeInterval(r.interval)
  }
}

/** One "only when" test with its column's name: "Rent owed is above 0" */
const PART_WORDS = {
  is: (n, p) => `${n} is ${(p.values ?? []).join(' or ')}`,
  is_not: (n, p) => `${n} isn't ${(p.values ?? []).join(' or ')}`,
  empty: n => `${n} is empty`,
  not_empty: n => `${n} is filled in`,
  has_date: n => `${n} has a date`,
  gt: (n, p) => `${n} is above ${(p.number ?? 0).toLocaleString('en-US')}`,
  gte: (n, p) => `${n} is at least ${(p.number ?? 0).toLocaleString('en-US')}`,
  lt: (n, p) => `${n} is below ${(p.number ?? 0).toLocaleString('en-US')}`,
  lte: (n, p) => `${n} is at most ${(p.number ?? 0).toLocaleString('en-US')}`,
  eq: (n, p) => `${n} is exactly ${(p.number ?? 0).toLocaleString('en-US')}`,
} satisfies Record<ConditionOp, (name: string, p: ConditionPart) => string>

/**
 * A rule's "only when…" in plain words with the columns named ("only when Rent
 * owed is above 0 and Notice mailed has a date"); a stored op this version
 * doesn't know reads as "a condition holds".
 */
export function conditionWords(cond: Pick<Condition, keyof ConditionPart | 'and'>, columnName: (id: number) => string | undefined = () => undefined): string {
  const part = (p: ConditionPart) => {
    const words = (PART_WORDS as Record<string, ((n: string, q: ConditionPart) => string) | undefined>)[p.op]
    return words ? words(columnName(p.columnId) ?? 'another column', p) : 'a condition holds'
  }
  return `only when ${part(cond)}${cond.and ? ` and ${part(cond.and)}` : ''}`
}
