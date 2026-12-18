/**
 * Reports, second round: "and any of these" beside the filters every line
 * must match, "overdue and the next N days", and a number split into ranges
 * (fed by a calculated "days late" with today in it).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'
import { tmpdir } from 'os'

let t: TestDb
vi.mock('electron', () => ({ app: { getPath: () => tmpdir(), isPackaged: false, getVersion: () => '0.0.0' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { runReport, validateReportConfig, ReportError, reportFields } from '../src/main/report-builder'
import { presetRange, presetWords, passesFilters, rangeGroupLabel, rangeGroupLabels, reportConfigSchema, describeReport, explainReport, type ReportConfig } from '../src/shared/reports'
import { parseFormula } from '../src/shared/formula'
import { localDateString } from '../src/shared/dates'
import { addDays } from '../src/shared/ymd'

const NOW = new Date(2026, 9, 15, 12, 0, 0)
const cell = (rowId: number, colId: number, v: string) => t.db.prepare('INSERT OR REPLACE INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, colId, v)
const run = (gridId: number, config: Partial<ReportConfig>, now = NOW) => runReport(gridId, { source: 'records', filters: [], groupBy: [], values: [{ fn: 'count' }], ...config }, now)

beforeEach(() => { t = createTestDb() })
afterEach(() => cleanupTestDb(t))

describe('all of these, and any of those', () => {
  it('a line must pass every filter and at least one of the second group', () => {
    expect(passesFilters(undefined, [true, true], [false, true])).toBe(true)
    expect(passesFilters(undefined, [true, true], [false, false])).toBe(false)
    expect(passesFilters(undefined, [true, false], [true])).toBe(false)
    expect(passesFilters('any', [false, true], [true])).toBe(true)
    // None in the second group: as before
    expect(passesFilters(undefined, [true], [])).toBe(true)
  })

  it('active drivers missing any of these papers', () => {
    const g = seedGrid(t.db, { name: 'Drivers', rowCount: 4, columnCount: 4, columnTypes: ['text', 'dropdown', 'date', 'date'] })
    const [, status, medical, license] = g.columnIds as [number, number, number, number]
    const [a, b, c, d] = g.rowIds as [number, number, number, number]
    cell(a, status, 'Active'); cell(a, medical, '2026-01-01')
    cell(b, status, 'Active'); cell(b, medical, '2026-01-01'); cell(b, license, '2026-01-01')
    cell(c, status, 'Left')
    cell(d, status, 'Active'); cell(d, license, '2026-01-01')
    const config = {
      filters: [{ field: `col:${status}`, operator: 'equals' as const, value: 'Active' }],
      anyOf: [{ field: `col:${medical}`, operator: 'is_empty' as const, value: '' }, { field: `col:${license}`, operator: 'is_empty' as const, value: '' }],
    }
    expect(run(g.gridId, config).matched).toBe(2)
    // A saved report with one group works as it always did
    expect(run(g.gridId, { filters: config.filters }).matched).toBe(3)
    expect(run(g.gridId, { anyOf: config.anyOf }).matched).toBe(3)
    // A field that isn't on the list any more is refused like any filter
    expect(() => validateReportConfig(g.gridId, { source: 'records', anyOf: [{ field: 'col:99999', operator: 'is_empty', value: '' }] })).toThrow(ReportError)
    // An empty second group isn't kept
    expect(validateReportConfig(g.gridId, { source: 'records', anyOf: [] }).config.anyOf).toBeUndefined()
    const fields = reportFields(g.gridId, 'records')
    const printable = (settings: Partial<ReportConfig>) => describeReport(reportConfigSchema.parse({ source: 'records', ...settings }), fields, 'Drivers', 'Drivers')
    expect(printable(config)).toBe('Drivers · Column 2 is Active · (Column 3 is empty or Column 4 is empty)')
    expect(printable({ anyOf: config.anyOf })).toBe('Drivers · (Column 3 is empty or Column 4 is empty)')
    expect(printable({ anyOf: [...config.anyOf.slice(0, 1), { field: `col:${status}`, operator: 'equals', value: '' }] }))
      .toBe('Drivers · Column 3 is empty')
    expect(explainReport(reportConfigSchema.parse({ source: 'records', ...config }), fields, { one: 'driver', many: 'drivers' }, 'Drivers'))
      .toMatch(/where Column 2 is Active, and Column 3 is empty or Column 4 is empty \(any of these\)/)
  })
})

describe('calendar days in reports', () => {
  it('excludes retained impossible dates from filters and ranges while keeping them visible in groups', () => {
    const g = seedGrid(t.db, { rowCount: 2, columnCount: 2, columnTypes: ['text', 'date'] })
    const due = g.columnIds[1]!
    const field = `col:${due}`
    cell(g.rowIds[0]!, due, '2026-02-30')
    cell(g.rowIds[1]!, due, '2026-02-28')
    expect(run(g.gridId, { filters: [{ field, operator: 'before', value: '2026-03-01' }] }).matched).toBe(1)
    expect(run(g.gridId, { dateRange: { field, from: '2026-01-01', to: '2026-12-31' } }).matched).toBe(1)
    expect(run(g.gridId, { groupBy: [{ field, bucket: 'month' }] }).rows.map(r => r.g0)).toEqual(['2026-02', '2026-02-30'])
  })
})

describe('overdue and the next N days', () => {
  it('includes an already exhausted allowance even when its end date is beyond the window', () => {
    const g = seedGrid(t.db, { name: 'Lessons', rowCount: 2, columnTypes: ['text', 'date', 'date', 'deadline', 'number'] })
    const [, start, end, due, count] = g.columnIds as [number, number, number, number, number]
    const rule = Number(t.db.prepare("INSERT INTO alert_rules (name, thresholds, kind, rule_config) VALUES ('Sessions', '[]', 'quota', ?)")
      .run(JSON.stringify({ kind: 'quota', activityTypes: [], countColumnId: count, startColumnId: start, endColumnId: end, limit: 3, warnRemaining: 1, warnDaysBeforeEnd: 7 })).lastInsertRowid)
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ alert_rule_id: rule }), due)
    for (const r of g.rowIds) { cell(r, start, '2026-09-01'); cell(r, end, '2026-12-31') }
    cell(g.rowIds[0]!, count, '3')
    const report = run(g.gridId, { source: 'deadlines', columns: ['dl:due', 'dl:state'], dateRange: { field: 'dl:due', preset: 'due_n_days', days: 7 } })
    expect(report.rows).toEqual([{ 'dl:due': '2026-12-31', 'dl:state': 'Overdue' }])
  })

  it('runs from anything already late to N days ahead, on due dates only', () => {
    expect(presetRange('due_n_days', NOW, 60)).toEqual({ from: '0000-01-01', to: '2026-12-14' })
    expect(presetWords({ preset: 'due_n_days', days: 60 })).toBe('overdue or in the next 60 days')
    const g = seedGrid(t.db, { name: 'Jobs', rowCount: 3, columnCount: 2, columnTypes: ['text', 'date'] })
    const [, due] = g.columnIds as [number, number]
    const rule = Number(t.db.prepare("INSERT INTO alert_rules (name, thresholds) VALUES ('Due', '[]')").run().lastInsertRowid)
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ alert_rule_id: rule }), due)
    const today = localDateString()
    const [a, b, c] = g.rowIds as [number, number, number]
    cell(a, due, addDays(today, -40)); cell(b, due, addDays(today, 10)); cell(c, due, addDays(today, 90))
    const res = runReport(g.gridId, { source: 'deadlines', dateRange: { field: 'dl:due', preset: 'due_n_days', days: 30 } }, new Date())
    expect(res.matched).toBe(2)
    expect(runReport(g.gridId, { source: 'deadlines', dateRange: { field: 'dl:due', preset: 'next_n_days', days: 30 } }, new Date()).matched).toBe(1)
  })

  it('counts what is still open before today: a "due while empty" gap, not a deadline already done', () => {
    const g = seedGrid(t.db, { name: 'Subs', rowCount: 3, columnCount: 4, columnTypes: ['text', 'date', 'date', 'date'] })
    const [, referral, review, comp] = g.columnIds as [number, number, number, number]
    const today = localDateString()
    // "Review 45 days after the referral": done once its own date is filled in
    const rel = Number(t.db.prepare("INSERT INTO alert_rules (name, thresholds, kind, rule_config) VALUES ('Review', '[]', 'relative', ?)")
      .run(JSON.stringify({ kind: 'relative', anchorColumnId: referral, offset: { days: 45, direction: 'after' } })).lastInsertRowid)
    const missing = Number(t.db.prepare("INSERT INTO alert_rules (name, thresholds, kind, rule_config) VALUES ('Comp', '[]', 'missing', '{\"kind\":\"missing\"}')").run().lastInsertRowid)
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ alert_rule_id: rel }), review)
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ alert_rule_id: missing }), comp)
    t.db.prepare("UPDATE rows SET created_at = datetime('now', '-30 days')").run()
    const [a, b, c] = g.rowIds as [number, number, number]
    for (const r of [a, b, c]) cell(r, referral, addDays(today, -100))
    cell(a, review, addDays(today, -60))                 // review done: not overdue
    cell(b, comp, addDays(today, -5))                    // comp entered: nothing due
    // Left: b's review (late), c's review (late), a's and c's missing comp
    const res = runReport(g.gridId, { source: 'deadlines', dateRange: { field: 'dl:due', preset: 'due_n_days', days: 30 } }, new Date())
    expect(res.matched).toBe(4)
    // Every one of them, done included, has a due date in that range: the done one is what's left out
    const all = runReport(g.gridId, { source: 'deadlines', dateRange: { field: 'dl:due', from: '0000-01-01', to: addDays(today, 30) } }, new Date())
    expect(all.matched).toBe(5)
  })
})

describe('a number split into ranges', () => {
  it('labels and orders the ranges, and refuses ranges out of order or on a non-number', () => {
    expect(rangeGroupLabels([30, 60])).toEqual(['30 or less', '31 to 60', '61 or more'])
    expect(rangeGroupLabel(0, [30, 60])).toBe('30 or less')
    expect(rangeGroupLabel(31, [30, 60])).toBe('31 to 60')
    expect(rangeGroupLabel(60.5, [30, 60])).toBe('61 or more')
    expect(reportConfigSchema.safeParse({ source: 'records', groupBy: [{ field: 'col:1', ranges: [60, 30] }] }).success).toBe(false)
  })

  it('groups a calculated "days late" with today in it, worst last', () => {
    const g = seedGrid(t.db, { name: 'Units', rowCount: 4, columnCount: 2, columnTypes: ['text', 'date'] })
    const [name, due] = g.columnIds as [number, number]
    const p = parseFormula('today - [Due]', [{ id: due, name: 'Due', kind: 'date' }])
    if (!p.ok) throw new Error(p.error)
    const late = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Days late', 'formula', 5, ?)")
      .run(g.gridId, JSON.stringify({ formula: { expr: p.canonical, result: 'number', decimals: 0 } })).lastInsertRowid)
    t.db.prepare("UPDATE columns SET name = 'Due' WHERE id = ?").run(due)
    const today = localDateString()
    g.rowIds.forEach((r, i) => cell(r, due, addDays(today, -[5, 20, 45, 75][i]!)))
    const res = run(g.gridId, { groupBy: [{ field: `col:${late}`, ranges: [30, 60] }] }, new Date())
    expect(res.rows.map(r => [r.g0, r.v0])).toEqual([['30 or less', 2], ['31 to 60', 1], ['61 or more', 1]])
    expect(() => validateReportConfig(g.gridId, { source: 'records', groupBy: [{ field: `col:${name}`, ranges: [30] }] })).toThrow(/Only numbers/)
  })
})
