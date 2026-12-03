/**
 * Usage rules read from each record (second round, feature 2): "every 5,000
 * miles or 6 months" with each part from a number column, the rule's own
 * numbers where the record's are blank.
 */
import { describe, it, expect } from 'vitest'
import { evaluate, engineRuleFrom, referencedColumns, meterInfo, parseRuleConfig, meterLimits, type MeterConfig } from '../src/shared/deadlineEngine'
import { ruleSummary } from '../src/shared/ruleSummary'
import { portableRuleFields, resolveRuleFields } from '../src/main/rule-columns'

const READ = 1, LAST = 2, EVERY = 3, MONTHS = 4
const cfg = { kind: 'meter', readingColumnId: READ, lastServiceReadingColumnId: LAST, every: 5000, unit: 'mi', timeFallback: { months: 6 }, everyColumnId: EVERY, timeEveryColumnId: MONTHS, timeUnit: 'months' }
const rule = engineRuleFrom({ id: 1, kind: 'meter', rule_config: JSON.stringify(cfg) })
const run = (every: string | null, months: string | null, current = '10000') =>
  evaluate(rule, { today: '2026-03-01', columnDate: '2026-01-01', values: { [READ]: current, [LAST]: '9000', [EVERY]: every, [MONTHS]: months } })

describe('a usage rule read from each record', () => {
  it('takes the record\'s own use and time limit', () => {
    // 3,000 mi: 2,000 left; 2 months from Jan 1 = Mar 1, which comes first
    expect(run('3000', '2')).toMatchObject({ due: '2026-03-01', label: '2,000 mi left' })
    expect(run('3000', '12').label).toBe('2,000 mi left')
    expect(run('3000', '12').due).toBe('2027-01-01')
    // Used up by the record's own number: due today
    expect(run('1000', '12').due).toBe('2026-03-01')
  })

  it('falls back to the rule\'s own numbers where the record\'s are blank, zero, negative or not numbers', () => {
    for (const bad of [null, '', '0', '-5', 'soon']) {
      const res = run(bad, bad)
      expect(res.label, String(bad)).toBe('4,000 mi left')
      expect(res.due, String(bad)).toBe('2026-07-01')
    }
    expect(meterLimits(cfg as MeterConfig, {})).toEqual({ every: 5000, time: { months: 6 } })
    expect(meterLimits({ ...cfg, timeUnit: 'weeks' } as MeterConfig, { [MONTHS]: '3' }).time).toEqual({ days: 21 })
  })

  it('reads the columns, tells the reading question the record\'s own interval, and says so in a line', () => {
    expect(referencedColumns(rule).sort()).toEqual([READ, LAST, EVERY, MONTHS])
    expect(meterInfo(rule, { [READ]: '1', [LAST]: '0', [EVERY]: '3000' })!.every).toBe(3000)
    const names: Record<number, string> = { [EVERY]: 'Service miles', [MONTHS]: 'Service months' }
    expect(ruleSummary({ kind: 'meter', rule_config: JSON.stringify(cfg) }, id => names[id])).toBe('Every Service miles mi (5,000 when blank) or Service months months (6 months when blank)')
    // Older rules without them read as before
    const { everyColumnId: _e, timeEveryColumnId: _t, timeUnit: _u, ...plain } = cfg
    expect(parseRuleConfig('meter', plain).ok).toBe(true)
    expect(ruleSummary({ kind: 'meter', rule_config: JSON.stringify(plain) })).toBe('Every 5,000 mi or 6 months')
  })

  it('template files name both columns, and they come back as ids', () => {
    const names: Record<number, string> = { [READ]: 'Odometer', [LAST]: 'At last service', [EVERY]: 'Service miles', [MONTHS]: 'Service months' }
    const fields = portableRuleFields({ kind: 'meter', rule_config: JSON.stringify(cfg) }, id => names[id])
    const file = JSON.parse(fields.rule_config!)
    expect(file.everyColumnId).toEqual({ column: 'Service miles' })
    expect(file.timeEveryColumnId).toEqual({ column: 'Service months' })
    const ids: Record<string, number> = { odometer: 11, 'at last service': 12, 'service miles': 13, 'service months': 14 }
    const back = resolveRuleFields({ name: 'PM', thresholds: '[]', ...fields }, n => ids[n.toLowerCase()])
    expect(back.missing).toEqual([])
    expect(JSON.parse(back.fields.rule_config!)).toMatchObject({ everyColumnId: 13, timeEveryColumnId: 14, timeUnit: 'months' })
  })
})
