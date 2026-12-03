/**
 * A fixed-date rule (calendar kind) that was never marked done stays overdue
 * from the date it missed, as long as that date came after the record was
 * added and the rule was made; before, the reminder rolled on to next year's
 * date the day after it passed (audits: septic C1, boat storage C3, fire S13).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { evaluate, engineRuleFrom } from '../src/shared/deadlineEngine'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'

let t: TestDb
vi.mock('../src/main/database', () => ({ getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }))

import { loadDeadlines } from '../src/main/deadlines'

const calendar = (config: object) => engineRuleFrom({ id: 1, kind: 'calendar', rule_config: JSON.stringify({ kind: 'calendar', ...config }) })
const yearly = calendar({ months: [3], day: 1, lead: 60 })

describe('a fixed date never marked done', () => {
  it('stays overdue from the date it missed, once the record was there', () => {
    const ctx = { columnDate: null, recordAdded: '2026-01-05', ruleAdded: '2025-06-01' }
    expect(evaluate(yearly, { ...ctx, today: '2027-01-10' })).toMatchObject({ due: '2026-03-01', state: 'overdue' })
    expect(evaluate(yearly, { ...ctx, today: '2026-03-02' })).toMatchObject({ due: '2026-03-01', state: 'overdue', daysUntil: -1 })
    expect(evaluate(yearly, { ...ctx, today: '2026-03-02' }).detail).toContain('not marked done')
    // Only the most recent missed date: one reminder, not one per year
    expect(evaluate(yearly, { ...ctx, today: '2028-03-05' }).due).toBe('2028-03-01')
    // On the day itself and before: as before
    expect(evaluate(yearly, { ...ctx, today: '2026-03-01' })).toMatchObject({ due: '2026-03-01', state: 'due' })
    expect(evaluate(yearly, { ...ctx, today: '2026-02-01' })).toMatchObject({ due: '2026-03-01', state: 'ok' })
  })

  it('owes nothing from before the record was added or the rule was made', () => {
    // Added after this year's date: next year's, shown from its lead time
    expect(evaluate(yearly, { today: '2026-03-10', columnDate: null, recordAdded: '2026-03-05', ruleAdded: '2020-01-01' }))
      .toMatchObject({ due: null, upcoming: '2027-03-01' })
    // A rule made today on an old list: nothing back-dated
    expect(evaluate(yearly, { today: '2026-11-28', columnDate: null, recordAdded: '2019-04-01', ruleAdded: '2026-11-28' }).due).toBeNull()
    // Added on the day itself counts: it was owed that day
    expect(evaluate(yearly, { today: '2026-03-10', columnDate: null, recordAdded: '2026-03-01' }).due).toBe('2026-03-01')
  })

  it('keeps the old behaviour when neither day is known', () => {
    expect(evaluate(yearly, { today: '2026-03-02', columnDate: null })).toMatchObject({ due: null, upcoming: '2027-03-01' })
  })

  it('clears once marked done, late or on time', () => {
    const ctx = { recordAdded: '2026-01-05', ruleAdded: '2026-01-05', previousDone: null }
    // Done late on Mar 5 (never done before): next year's
    expect(evaluate(yearly, { ...ctx, today: '2026-03-06', columnDate: '2026-03-05' })).toMatchObject({ due: null, upcoming: '2027-03-01' })
  })

  it('counts a first-ever completion before the date as this year\'s when last year\'s was never owed', () => {
    const dues = calendar({ months: [1], day: 31, lead: 45 })
    // Member added in December, pays Jan 10: this January is covered
    const first = { today: '2026-01-11', columnDate: '2026-01-10', previousDone: null, recordAdded: '2025-12-01', ruleAdded: '2025-01-01' }
    expect(evaluate(dues, first)).toMatchObject({ due: null, upcoming: '2027-01-31' })
    // A member here last January who never paid: Jan 10 pays last year's, this year's is still due
    expect(evaluate(dues, { ...first, recordAdded: '2024-06-01', ruleAdded: '2024-06-01' }).due).toBe('2026-01-31')
  })

  it('works for every month too', () => {
    const monthly = calendar({ months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], day: 15 })
    expect(evaluate(monthly, { today: '2026-06-20', columnDate: null, recordAdded: '2026-01-01' })).toMatchObject({ due: '2026-06-15', state: 'overdue' })
  })

  it('on an anniversary, never owes the date itself', () => {
    const anniversary = calendar({ fromColumnMonth: 9 })
    // Added before the hire date; ten days after it: next year's, not the hire date
    expect(evaluate(anniversary, { today: '2026-06-10', columnDate: null, values: { 9: '2026-06-01' }, recordAdded: '2026-05-01' }).due).toBe('2027-06-01')
    // A year on and not done: overdue
    expect(evaluate(anniversary, { today: '2027-06-10', columnDate: null, values: { 9: '2026-06-01' }, recordAdded: '2026-05-01' }))
      .toMatchObject({ due: '2027-06-01', state: 'overdue' })
  })

  it('a hidden rule stays hidden', () => {
    const hidden = { ...yearly, condition: { columnId: 7, op: 'is' as const, values: ['Yes'], whenFalse: 'hide' as const } }
    expect(evaluate(hidden, { today: '2026-03-10', columnDate: null, values: { 7: 'No' }, recordAdded: '2026-01-01' }).state).toBe('none')
  })
})

describe('in the loader', () => {
  let gridId: number, rowIds: number[], col: number
  beforeEach(() => {
    t = createTestDb()
    const g = seedGrid(t.db, { columnTypes: ['text'], rowCount: 2 })
    ;({ gridId, rowIds } = g)
    const rule = Number(t.db.prepare("INSERT INTO alert_rules (name, thresholds, kind, rule_config, created_at) VALUES ('Yearly report', '[]', 'calendar', ?, '2025-01-01 12:00:00')")
      .run(JSON.stringify({ kind: 'calendar', months: [3], day: 1, lead: 60 })).lastInsertRowid)
    col = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Report filed', 'deadline', 5, ?)")
      .run(gridId, JSON.stringify({ alert_rule_id: rule })).lastInsertRowid)
    t.db.prepare("UPDATE rows SET created_at = '2025-06-01 12:00:00' WHERE id = ?").run(rowIds[0])
    t.db.prepare("UPDATE rows SET created_at = '2026-04-01 12:00:00' WHERE id = ?").run(rowIds[1])
  })
  afterEach(() => cleanupTestDb(t))

  it('reads the day each record was added and the rule was made', () => {
    const items = loadDeadlines({ today: '2026-04-10', gridId, includeUpcoming: true }).filter(d => d.column_id === col)
    expect(items.map(d => [d.row_id, d.due, d.state])).toEqual([[rowIds[0], '2026-03-01', 'overdue'], [rowIds[1], '2027-03-01', 'ok']])
  })

  it('a rule made after the date owes nothing for it', () => {
    t.db.prepare("UPDATE alert_rules SET created_at = '2026-03-15 12:00:00'").run()
    expect(loadDeadlines({ today: '2026-04-10', gridId }).filter(d => d.column_id === col)).toEqual([])
  })

  it('archived records are not listed', () => {
    t.db.prepare("UPDATE rows SET is_active = 0 WHERE id = ?").run(rowIds[0])
    expect(loadDeadlines({ today: '2026-04-10', gridId }).filter(d => d.column_id === col)).toEqual([])
  })
})
