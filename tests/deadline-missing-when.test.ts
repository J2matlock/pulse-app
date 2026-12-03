/**
 * "Show as missing only when…" (missingWhen beside missingWhenEmpty): a blank
 * date counts as missing only on the records the test picks out, and a blank
 * in the column it tests never does.
 */
import { describe, it, expect } from 'vitest'
import { evaluate, engineRuleFrom, referencedColumns, parseRuleConfig, isMissingNow } from '../src/shared/deadlineEngine'
import { portableRuleFields, resolveRuleFields, refersToColumns } from '../src/main/rule-columns'
import { ruleSummary } from '../src/shared/ruleSummary'

const KIND = 7
const rule = (when: object, extra: object = {}) => engineRuleFrom({
  id: 1, kind: 'interval', rule_config: JSON.stringify({ kind: 'interval', missingWhenEmpty: true, missingWhen: when, ...extra }),
})
const yearlyReport = rule({ columnId: KIND, op: 'is', values: ['Yearly report'] })
const at = (values: Record<number, string | null>, columnDate: string | null = null) => evaluate(yearlyReport, { today: '2026-11-28', columnDate, values, recordAdded: '2026-11-01' })

describe('show as missing only when', () => {
  it('flags a blank only where the test holds', () => {
    expect(at({ [KIND]: 'Yearly report' })).toMatchObject({ missing: true, state: 'overdue' })
    expect(at({ [KIND]: 'yearly report ' }).missing).toBe(true)
    expect(at({ [KIND]: 'Insurance' }).state).toBe('none')
  })

  it('a blank in the deciding column does not count as needing it', () => {
    expect(at({ [KIND]: null }).state).toBe('none')
    expect(at({}).state).toBe('none')
  })

  it('a filled-in date works as usual, whatever the test says', () => {
    expect(at({ [KIND]: 'Insurance' }, '2026-12-10')).toMatchObject({ due: '2026-12-10', state: 'ok' })
    expect(at({ [KIND]: 'Yearly report' }, '2026-11-20')).toMatchObject({ due: '2026-11-20', state: 'overdue' })
    expect(at({ [KIND]: 'Yearly report' }, '2026-11-20').missing).toBeUndefined()
  })

  it('the second test must hold too', () => {
    const both = rule({ columnId: KIND, op: 'is', values: ['Permit'], and: { columnId: 8, op: 'gt', number: 0 } })
    const ctx = (v: Record<number, string | null>) => ({ today: '2026-11-28', columnDate: null, values: v, recordAdded: '2026-11-01' })
    expect(evaluate(both, ctx({ [KIND]: 'Permit', 8: '2' })).missing).toBe(true)
    expect(evaluate(both, ctx({ [KIND]: 'Permit', 8: '0' })).state).toBe('none')
    expect(evaluate(both, ctx({ [KIND]: 'Permit', 8: null })).state).toBe('none')
    expect(referencedColumns(both).sort()).toEqual([7, 8])
  })

  it('is read by the loaders (the column it tests is fetched) and by Done', () => {
    expect(referencedColumns(yearlyReport)).toEqual([KIND])
    expect(isMissingNow(yearlyReport, null, { [KIND]: 'Yearly report' })).toBe(true)
    expect(isMissingNow(yearlyReport, null, { [KIND]: 'Insurance' })).toBe(false)
  })

  it('the rule\'s own "only when" still applies first', () => {
    const r = { ...yearlyReport, condition: { columnId: 9, op: 'is' as const, values: ['Active'], whenFalse: 'hide' as const } }
    expect(evaluate(r, { today: '2026-11-28', columnDate: null, values: { [KIND]: 'Yearly report', 9: 'Closed' }, recordAdded: '2026-11-01' }).state).toBe('none')
  })

  it('stored settings that are wrong fall back to a plain rule, never throw', () => {
    expect(parseRuleConfig('interval', { kind: 'interval', missingWhenEmpty: true, missingWhen: { columnId: 7, op: 'gt' } }).ok).toBe(false)
    expect(engineRuleFrom({ id: 1, kind: 'interval', rule_config: '{"kind":"interval","missingWhenEmpty":true,"missingWhen":{"columnId":"x"}}' }).config).toBeNull()
  })

  it('says it in the rule summary', () => {
    expect(ruleSummary({ kind: 'interval', rule_config: JSON.stringify({ kind: 'interval', missingWhenEmpty: true, missingWhen: { columnId: KIND, op: 'is', values: ['Yearly report'] } }) }, id => id === KIND ? 'Kind' : undefined))
      .toMatch(/missing while empty, only when Kind is Yearly report$/)
  })
})

describe('usage and limited-number rules can count a blank as missing too', () => {
  const ctx = (values: Record<number, string | null>) => ({ today: '2026-11-28', columnDate: null, values, recordAdded: '2026-11-01' })
  it('a usage rule: a blank current reading', () => {
    const meter = engineRuleFrom({ id: 1, kind: 'meter', rule_config: JSON.stringify({ kind: 'meter', readingColumnId: 4, lastServiceReadingColumnId: 5, every: 5000, unit: 'mi', missingWhenEmpty: true, missingAllowDays: 7 }) })
    expect(evaluate(meter, ctx({ 4: null, 5: '1000' }))).toMatchObject({ missing: true, missingColumnId: 4, due: '2026-11-08', state: 'overdue' })
    // Entered: worked out from the readings as before
    expect(evaluate(meter, ctx({ 4: '5900', 5: '1000' })).missing).toBeUndefined()
    // Without the tick, as before: nothing
    const plain = engineRuleFrom({ id: 1, kind: 'meter', rule_config: JSON.stringify({ kind: 'meter', readingColumnId: 4, lastServiceReadingColumnId: 5, every: 5000, unit: 'mi' }) })
    expect(evaluate(plain, ctx({ 4: null, 5: '1000' })).state).toBe('none')
  })
  it('a limited number: a blank end date', () => {
    const quota = engineRuleFrom({ id: 1, kind: 'quota', rule_config: JSON.stringify({ kind: 'quota', activityTypes: ['visit'], limit: 12, startColumnId: 6, endColumnId: 7, missingWhenEmpty: true, missingWhen: { columnId: 8, op: 'is', values: ['Yes'] } }) })
    expect(evaluate(quota, ctx({ 6: '2026-01-01', 7: null, 8: 'Yes' }))).toMatchObject({ missing: true, missingColumnId: 7 })
    expect(evaluate(quota, ctx({ 6: '2026-01-01', 7: null, 8: 'No' })).state).toBe('none')
  })
})

describe('in a template file', () => {
  const names: Record<number, string> = { [KIND]: 'Kind', 8: 'Count' }
  const stored = { kind: 'interval', rule_config: JSON.stringify({ kind: 'interval', missingWhenEmpty: true, missingWhen: { columnId: KIND, op: 'is', values: ['Yearly report'], and: { columnId: 8, op: 'gt', number: 0 } } }) }

  it('names the columns it tests, and reads them back', () => {
    const out = portableRuleFields(stored, id => names[id])
    expect(JSON.parse(out.rule_config!)).toEqual({ kind: 'interval', missingWhenEmpty: true, missingWhen: { columnId: { column: 'Kind' }, op: 'is', values: ['Yearly report'], and: { columnId: { column: 'Count' }, op: 'gt', number: 0 } } })
    expect(refersToColumns({ rule_config: out.rule_config })).toBe(true)
    const ids: Record<string, number> = { kind: 41, count: 42 }
    const back = resolveRuleFields({ name: 'R', thresholds: '[]', ...out }, n => ids[n.toLowerCase()])
    expect(back.missing).toEqual([])
    expect(JSON.parse(back.fields.rule_config!).missingWhen).toEqual({ columnId: 41, op: 'is', values: ['Yearly report'], and: { columnId: 42, op: 'gt', number: 0 } })
  })

  it('a column the list lacks: a plain rule and a warning, as for any other column', () => {
    const out = portableRuleFields(stored, id => names[id])
    const back = resolveRuleFields({ name: 'R', thresholds: '[]', ...out }, n => (n === 'Kind' ? 41 : undefined))
    expect(back.missing).toEqual(['Count'])
    expect(back.fields.kind).toBe('interval')
    expect(back.fields.rule_config).toBeNull()
  })
})
