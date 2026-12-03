/**
 * Deadline rules, more: "days before or after" read from a number column on
 * the record, "only when" comparing a number, and two "only when" tests that
 * must both hold. Engine, inverse, summaries, drafts and template files.
 */
import { describe, it, expect } from 'vitest'
import { evaluate, engineRuleFrom, referencedColumns, conditionHolds, conditionBlank, conditionSchema, relativeOffset, type RelativeConfig, type Condition } from '../src/shared/deadlineEngine'
import { storedDateForDue } from '../src/shared/deadlineInverse'
import { ruleSummary } from '../src/shared/ruleSummary'
import { portableRuleFields, resolveRuleFields } from '../src/main/rule-columns'
import { draftFromRule, draftToCondition, draftToConfig } from '../src/renderer/components/alerts/ruleDraft'

const LEASE = 3, NOTICE = 4, OWED = 5, STATUS = 6, MAILED = 7
const relative = engineRuleFrom({ id: 1, kind: 'relative', rule_config: JSON.stringify({ kind: 'relative', anchorColumnId: LEASE, offset: { days: 60, direction: 'before' }, offsetColumnId: NOTICE }) })

describe('days before or after, from a number on the record', () => {
  it('takes the record\'s own number of days, the rule\'s where it is blank, zero or not a number', () => {
    const due = (notice: string | null) => evaluate(relative, { today: '2026-01-01', columnDate: null, values: { [LEASE]: '2026-12-31', [NOTICE]: notice } }).due
    expect(due('30')).toBe('2026-12-01')
    expect(due('90')).toBe('2026-10-02')
    for (const bad of [null, '', '0', '-5', 'soon']) expect(due(bad), String(bad)).toBe('2026-11-01')
    expect(relativeOffset(relative.config as RelativeConfig, { [NOTICE]: '2.6' })).toEqual({ direction: 'before', days: 3 })
    // Months and working days keep their unit
    expect(relativeOffset({ kind: 'relative', anchorColumnId: 'self', offset: { months: 1, direction: 'after' }, offsetColumnId: NOTICE }, { [NOTICE]: '3' })).toEqual({ direction: 'after', months: 3 })
    expect(referencedColumns(relative).sort()).toEqual([LEASE, NOTICE])
  })

  it('the calendar\'s inverse uses the same number, and the summary says so', () => {
    const self = engineRuleFrom({ id: 2, kind: 'relative', rule_config: JSON.stringify({ kind: 'relative', anchorColumnId: 'self', offset: { days: 10, direction: 'after' }, offsetColumnId: NOTICE }) })
    const res = storedDateForDue(self, '2026-03-31', { today: '2026-03-01', values: { [NOTICE]: '30' } })
    expect(res).toMatchObject({ ok: true, value: '2026-03-01' })
    expect(ruleSummary({ kind: 'relative', rule_config: JSON.stringify(relative.config) }, id => ({ [LEASE]: 'Lease end', [NOTICE]: 'Notice days' } as Record<number, string>)[id])).toBe('Notice days days before Lease end (60 when blank)')
  })
})

describe('"only when" comparing a number', () => {
  const cond = (op: string, number: number, whenFalse: 'hide' | 'pause' = 'hide'): Condition => conditionSchema.parse({ columnId: OWED, op, number, whenFalse })
  it('compares, reads money as typed, and a blank still counts (fail safe)', () => {
    expect(conditionHolds(cond('gt', 0), { [OWED]: '$1,250.00' })).toBe(true)
    expect(conditionHolds(cond('gt', 0), { [OWED]: '0' })).toBe(false)
    expect(conditionHolds(cond('gte', 0), { [OWED]: '0' })).toBe(true)
    expect(conditionHolds(cond('lt', 10), { [OWED]: '-3' })).toBe(true)
    expect(conditionHolds(cond('lte', 10), { [OWED]: '10' })).toBe(true)
    expect(conditionHolds(cond('eq', 2), { [OWED]: '2.0' })).toBe(true)
    expect(conditionBlank(cond('gt', 0), { [OWED]: '' })).toBe(true)
    expect(conditionBlank(cond('gt', 0), { [OWED]: 'n/a' })).toBe(false)
    expect(conditionSchema.safeParse({ columnId: OWED, op: 'gt', whenFalse: 'hide' }).success).toBe(false)
  })

  it('works on a worked-out value the rule reads like any other column', () => {
    const rule = engineRuleFrom({ id: 3, interval_days: 30, rule_condition: JSON.stringify(cond('gt', 0)) })
    rule.conditionColumnName = 'Rent owed'
    expect(evaluate(rule, { today: '2026-01-10', columnDate: '2026-01-01', values: { [OWED]: '0' } }).state).toBe('none')
    expect(evaluate(rule, { today: '2026-01-10', columnDate: '2026-01-01', values: { [OWED]: '75' } }).due).toBe('2026-01-31')
    expect(evaluate(rule, { today: '2026-01-10', columnDate: '2026-01-01', values: { [OWED]: null } }).detail).toMatch(/Counted because Rent owed is blank/)
  })
})

describe('two "only when" tests', () => {
  const both = conditionSchema.parse({ columnId: STATUS, op: 'is', values: ['Past due'], whenFalse: 'pause', and: { columnId: OWED, op: 'gt', number: 0 } })
  it('both must hold; a real mismatch in either pauses; a blank one is counted and named', () => {
    const rule = { ...engineRuleFrom({ id: 4, interval_days: 5, rule_condition: JSON.stringify(both) }), conditionColumnName: 'Unit', andColumnName: 'Rent owed' }
    const run = (status: string | null, owed: string | null) => evaluate(rule, { today: '2026-01-02', columnDate: '2026-01-01', values: { [STATUS]: status, [OWED]: owed } })
    expect(run('Past due', '40').state).toBe('soon')
    expect(run('Past due', '0').state).toBe('paused')
    expect(run('Current', '40').state).toBe('paused')
    expect(run('Past due', null).detail).toMatch(/Counted because Rent owed is blank/)
    // A blank in one and a real mismatch in the other: the mismatch wins
    expect(run('Current', null).state).toBe('paused')
    expect(referencedColumns(rule).sort()).toEqual([OWED, STATUS])
  })

  it('"has a date" and "is empty" on a date are about the blank itself, so a blank never counts', () => {
    const mailed = conditionSchema.parse({ columnId: STATUS, op: 'is', values: ['Clean'], whenFalse: 'hide', and: { columnId: MAILED, op: 'has_date' } })
    expect(conditionHolds(mailed, { [STATUS]: 'Clean', [MAILED]: '2026-01-05' })).toBe(true)
    expect(conditionHolds(mailed, { [STATUS]: 'Clean', [MAILED]: null })).toBe(false)
    expect(conditionBlank(mailed, { [STATUS]: 'Clean', [MAILED]: null })).toBe(false)
    expect(conditionHolds(mailed, { [STATUS]: 'Clean', [MAILED]: 'soon' })).toBe(false)
  })

  it('a stored rule with one condition reads as before', () => {
    const one = { columnId: STATUS, op: 'not_empty', whenFalse: 'pause' }
    expect(conditionSchema.parse(one)).toEqual(one)
    expect(conditionBlank(conditionSchema.parse(one), { [STATUS]: '' })).toBe(true)
  })

  it('the editor round-trips both tests and the number, and template files name both columns', () => {
    const stored = { kind: 'relative' as const, rule_config: JSON.stringify(relative.config), rule_condition: JSON.stringify(both) }
    const d = draftFromRule(stored)
    expect(d).toMatchObject({ cond2On: true, cond2Column: OWED, cond2Op: 'gt', cond2Number: '0', relFromColumn: NOTICE })
    expect(draftToCondition(d)).toEqual({ ok: true, value: both })
    expect(draftToConfig(d)).toEqual({ ok: true, value: relative.config })
    const names: Record<number, string> = { [LEASE]: 'Lease end', [NOTICE]: 'Notice days', [STATUS]: 'Unit', [OWED]: 'Rent owed' }
    const file = portableRuleFields(stored, id => names[id])
    expect(JSON.parse(file.rule_condition!)).toEqual({ ...both, columnId: { column: 'Unit' }, and: { columnId: { column: 'Rent owed' }, op: 'gt', number: 0 } })
    expect(JSON.parse(file.rule_config!).offsetColumnId).toEqual({ column: 'Notice days' })
    const ids: Record<string, number> = { 'lease end': 13, 'notice days': 14, unit: 16, 'rent owed': 15 }
    const back = resolveRuleFields({ name: 'Notice', thresholds: '[]', ...file }, n => ids[n.toLowerCase()])
    expect(back.missing).toEqual([])
    expect(JSON.parse(back.fields.rule_condition!)).toEqual({ ...both, columnId: 16, and: { columnId: 15, op: 'gt', number: 0 } })
    // The second column gone from the file's list: the condition can't be kept whole, so it's left out
    const gone = resolveRuleFields({ name: 'Notice', thresholds: '[]', ...file }, n => n.toLowerCase() === 'rent owed' ? undefined : ids[n.toLowerCase()])
    expect(gone.missing).toContain('Rent owed')
    expect(gone.fields.rule_condition).toBeNull()
  })
})
