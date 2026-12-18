/** Report builder engine (W10 commit 6): validation, each source, grouping, sums, limits, saved reports. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, seedGrid, setDbWords, createEmptyEncryptedDb, allMigrations, type TestDb } from './helpers'

let t: TestDb
vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }
})

import { reportFields, runReport, validateReportConfig, saveReport, listReports, deleteReport, getReport, ReportError } from '../src/main/report-builder'
import { bucketDate, presetRange, matchReportFilter, valueLabel, formatReportCell, reportFooter, reportPrintSections, isNoValue, defaultFilterField, defaultGroupField, defaultValueField, suggestReportName, describeReport, explainReport, chartableReport } from '../src/shared/reports'
import { up as migration043 } from '../src/main/migrations/043_report_definitions'

let gridId: number
let nameCol: number, makeCol: number, costCol: number, dueCol: number
let rows: number[]
const NOW = new Date(2026, 9, 15, 12, 0, 0) // Oct 15, 2026

const cell = (rowId: number, colId: number, v: string) => t.db.prepare('INSERT OR REPLACE INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, colId, v)
const note = (rowId: number, localTime: string, type: string, extra: Record<string, number> | null = null, minutes: number | null = null) =>
  t.db.prepare("INSERT INTO case_log (row_id, content, log_type, created_at, updated_at, extra_measures, minutes) VALUES (?, 'x', ?, datetime(?, 'utc'), datetime('now'), ?, ?)")
    .run(rowId, type, localTime, extra ? JSON.stringify(extra) : null, minutes)

beforeEach(() => {
  t = createTestDb()
  setDbWords(t.db)
  const g = seedGrid(t.db, { name: 'Vehicles', rowCount: 4, columnCount: 4, columnTypes: ['text', 'dropdown', 'currency', 'date'] })
  gridId = g.gridId; rows = g.rowIds
  ;[nameCol, makeCol, costCol, dueCol] = g.columnIds as [number, number, number, number]
  t.db.prepare("UPDATE columns SET name = 'Make' WHERE id = ?").run(makeCol)
  t.db.prepare("UPDATE columns SET name = 'Cost' WHERE id = ?").run(costCol)
  t.db.prepare("UPDATE columns SET name = 'Inspection' WHERE id = ?").run(dueCol)
  const data: Array<[string, string, string]> = [['Civic', 'Honda', '1,200.50'], ['Accord', 'Honda', '800'], ['F-150', 'Ford', '2000'], ['Prius', 'Toyota', '']]
  data.forEach(([n, m, c], i) => { cell(rows[i]!, nameCol, n); cell(rows[i]!, makeCol, m); if (c) cell(rows[i]!, costCol, c) })
  t.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('workspace_measures', ?)").run(JSON.stringify([
    { key: 'parts', label: 'Parts', kind: 'currency', decimals: 2 },
    { key: 'labor', label: 'Labor', kind: 'hours', decimals: 2 },
  ]))
})
afterEach(() => cleanupTestDb(t))

describe('fields', () => {
  it('lists the source’s own fields and the record’s columns', () => {
    const ids = reportFields(gridId, 'activities').map(f => f.id)
    expect(ids).toEqual(expect.arrayContaining(['act:date', 'act:type', 'act:m:parts', 'act:m:labor', 'rec:created', `col:${costCol}`]))
    expect(reportFields(gridId, 'activities').find(f => f.id === 'act:m:parts')!.kind).toBe('currency')
    expect(reportFields(gridId, 'records').some(f => f.id.startsWith('act:'))).toBe(false)
    expect(reportFields(gridId, 'records').find(f => f.id === `col:${costCol}`)).toMatchObject({ label: 'Cost', kind: 'currency', group: 'Client' })
  })
})

describe('validation', () => {
  it('refuses settings that aren’t valid or name fields the list doesn’t have', () => {
    expect(() => validateReportConfig(gridId, { source: 'everything' })).toThrow(ReportError)
    expect(() => validateReportConfig(gridId, { source: 'records', filters: [{ field: "col:1; DROP TABLE rows", operator: 'equals', value: 'x' }] })).toThrow(/aren't valid/)
    expect(() => validateReportConfig(gridId, { source: 'records', groupBy: [{ field: 'col:99999' }] })).toThrow(/no longer on the caseload\. /)
    expect(() => validateReportConfig(gridId, { source: 'records', values: [{ fn: 'sum', field: `col:${makeCol}` }] })).toThrow(/isn't a number/)
    expect(() => validateReportConfig(gridId, { source: 'records', groupBy: [{ field: `col:${makeCol}`, bucket: 'month' }] })).toThrow(/Only dates/)
    expect(() => validateReportConfig(gridId, { source: 'records', dateRange: { field: `col:${makeCol}`, preset: 'this_month' } })).toThrow(/needs a date/)
    expect(() => validateReportConfig(gridId, { source: 'records', values: Array(7).fill({ fn: 'count' }) })).toThrow(ReportError)
  })

  it('treats filter values as plain text, never SQL', () => {
    cell(rows[3]!, makeCol, "Toyota' OR 1=1 --")
    const r = runReport(gridId, { source: 'records', filters: [{ field: `col:${makeCol}`, operator: 'equals', value: "Toyota' OR 1=1 --" }], columns: [`col:${nameCol}`] }, NOW)
    expect(r.rows).toEqual([{ [`col:${nameCol}`]: 'Prius' }])
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM rows').get()).toEqual({ n: 4 })
  })
})

describe('records', () => {
  it('groups by a column with count, total and average; blanks last', () => {
    const r = runReport(gridId, { source: 'records', groupBy: [{ field: `col:${makeCol}` }], values: [{ fn: 'count' }, { fn: 'sum', field: `col:${costCol}` }, { fn: 'avg', field: `col:${costCol}` }] }, NOW)
    expect(r.columns.map(c => c.label)).toEqual(['Make', 'How many', 'Total Cost', 'Average Cost'])
    expect(r.rows).toEqual([
      { g0: 'Ford', v0: 1, v1: 2000, v2: 2000 },
      { g0: 'Honda', v0: 2, v1: 2000.5, v2: 1000.25 },
      { g0: 'Toyota', v0: 1, v1: null, v2: null },
    ])
    expect(r.totals).toEqual({ v0: 4, v1: 4000.5, v2: 1333.5 })
    expect(r.columns[2]!.kind).toBe('currency')
  })

  it('lists chosen columns with filters and a sort', () => {
    const r = runReport(gridId, { source: 'records', filters: [{ field: `col:${costCol}`, operator: 'gt', value: '900' }], columns: [`col:${nameCol}`, `col:${costCol}`], sort: { field: `col:${costCol}`, dir: 'desc' } }, NOW)
    expect(r.rows).toEqual([{ [`col:${nameCol}`]: 'F-150', [`col:${costCol}`]: 2000 }, { [`col:${nameCol}`]: 'Civic', [`col:${costCol}`]: 1200.5 }])
    expect(r.matched).toBe(2)
  })

  it('prints explicitly chosen column sums for all matches without a duplicate in a detail CSV', async () => {
    const { reportToCsv, buildReportPdf } = await import('../src/main/export-report')
    const amount = `col:${costCol}`
    const name = `col:${nameCol}`
    const config = {
      source: 'records', columns: [name, amount], filters: [{ field: `col:${makeCol}`, operator: 'equals', value: 'Honda' }],
      values: [{ fn: 'count' }, { fn: 'sum', field: amount, label: 'Spent' }, { fn: 'avg', field: amount }],
    }
    const r = runReport(gridId, config, NOW)
    expect(r.columns[1]).toMatchObject({ key: amount, sumKey: 'v1' })
    expect(reportFooter(r)).toEqual(['Total', '$2,000.50'])
    const lines = reportToCsv(r).slice(1).split('\r\n')
    expect(lines).toHaveLength(3)
    expect(lines.slice(1)).toEqual(['Civic,1200.5', 'Accord,800'])
    const pdf = buildReportPdf('Costs', 'Vehicles', r).toString('latin1')
    expect(pdf).toContain('($2,000.50) Tj')
    expect(reportFooter(runReport(gridId, { ...config, columns: [amount] }, NOW))).toEqual(['Total $2,000.50'])
    expect(reportFooter(runReport(gridId, { ...config, columns: [name] }, NOW))).toBeNull()
    expect(reportFooter(runReport(gridId, { ...config, values: [{ fn: 'avg', field: amount }] }, NOW))).toBeNull()
  })

  it('does not mistake an unfilled column for zero, and shows a real zero on one line', () => {
    const amount = `col:${costCol}`
    const config = {
      source: 'records', columns: [`col:${nameCol}`, amount], values: [{ fn: 'sum', field: amount }],
      filters: [{ field: `col:${makeCol}`, operator: 'equals', value: 'Toyota' }],
    }
    expect(reportFooter(runReport(gridId, config, NOW))).toEqual(['Total', '—'])
    cell(rows[3]!, costCol, '0')
    expect(reportFooter(runReport(gridId, config, NOW))).toEqual(['Total', '$0.00'])
    cell(rows[3]!, makeCol, 'Other')
    expect(reportFooter(runReport(gridId, config, NOW))).toBeNull()
  })

  it('keeps fractions of a cent consistent across displayed amounts, groups and totals', () => {
    const amount = `col:${costCol}`
    cell(rows[0]!, costCol, '1.005')
    cell(rows[1]!, costCol, '1.005')
    const config = { source: 'records', filters: [{ field: `col:${makeCol}`, operator: 'equals', value: 'Honda' }], values: [{ fn: 'sum', field: amount }] }
    const lines = runReport(gridId, { ...config, columns: [amount] }, NOW)
    expect(lines.rows.map(r => formatReportCell(r[amount]!, 'currency'))).toEqual(['$1.005', '$1.005'])
    expect(reportFooter(lines)).toEqual(['Total $2.01'])
    const grouped = runReport(gridId, { ...config, groupBy: [{ field: `col:${nameCol}` }] }, NOW)
    expect(grouped.rows.map(row => row.v0)).toEqual([1.005, 1.005])
    expect(grouped.totals.v0).toBe(2.01)
  })

  it('with no grouping or columns gives one line of values', () => {
    expect(runReport(gridId, { source: 'records' }, NOW).rows).toEqual([{ v0: 4 }])
    expect(runReport(gridId, { source: 'records', values: [{ fn: 'max', field: `col:${costCol}` }] }, NOW).rows).toEqual([{ v0: 2000 }])
  })

  it('ignores a filter until its value is filled in', () => {
    const blank = { source: 'records', filters: [{ field: 'rec:created', operator: 'before', value: '' }] }
    expect(runReport(gridId, blank, NOW).matched).toBe(4)
    expect(runReport(gridId, { source: 'records', filters: [{ field: `col:${costCol}`, operator: 'is_empty', value: '' }] }, NOW).matched).toBe(1)
  })

  it('groups a dropdown in its own order, with the choices offered for filters', () => {
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ options: ['Toyota', 'Honda', 'Ford'] }), makeCol)
    const make = reportFields(gridId, 'records').find(f => f.id === `col:${makeCol}`)!
    expect(make.options).toEqual(['Toyota', 'Honda', 'Ford'])
    const r = runReport(gridId, { source: 'records', groupBy: [{ field: `col:${makeCol}` }] }, NOW)
    expect(r.rows.map(x => x.g0)).toEqual(['Toyota', 'Honda', 'Ford'])
  })

  it('marks the name and numbers Pulse works out, and keeps the period on date groups', () => {
    const fields = reportFields(gridId, 'records')
    expect(fields.find(f => f.id === `col:${nameCol}`)!.hint).toBe('name')
    expect(reportFields(gridId, 'deadlines').find(f => f.id === 'dl:overdue')!.hint).toBe('derived')
    const r = runReport(gridId, { source: 'records', groupBy: [{ field: 'rec:created', bucket: 'month' }] }, NOW)
    expect(r.columns[0]).toMatchObject({ kind: 'date', bucket: 'month' })
  })

  it('names the group with nothing in the field after the field, and puts it last (UX D-44)', () => {
    cell(rows[3]!, makeCol, '')
    const r = runReport(gridId, { source: 'records', groupBy: [{ field: `col:${makeCol}` }] }, NOW)
    const groups = r.rows.map(x => x.g0)
    expect(groups.at(-1)).toBe('(no make)')
    expect(groups).not.toContain('(blank)')
  })

  it('starts week groups on the day chosen in Settings (A21a-10)', () => {
    cell(rows[0]!, dueCol, '2026-10-11') // a Sunday
    cell(rows[1]!, dueCol, '2026-10-12') // the Monday after
    const weeks = () => runReport(gridId, { source: 'records', groupBy: [{ field: `col:${dueCol}`, bucket: 'week' }] }, NOW)
      .rows.map(x => x.g0).filter(g => !isNoValue(g ?? null)).sort()
    expect(weeks()).toEqual(['2026-10-11'])
    t.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('week_start', 'monday')").run()
    expect(weeks()).toEqual(['2026-10-05', '2026-10-12'])
  })

  it('leaves out archived records unless asked', () => {
    t.db.prepare('UPDATE rows SET is_active = 0 WHERE id = ?').run(rows[0])
    expect(runReport(gridId, { source: 'records' }, NOW).rows).toEqual([{ v0: 3 }])
    expect(runReport(gridId, { source: 'records', includeArchived: true }, NOW).rows).toEqual([{ v0: 4 }])
  })
})

describe('notes', () => {
  beforeEach(() => {
    t.db.prepare("INSERT OR IGNORE INTO activity_types (key, label, position) VALUES ('repair', 'Repair', 50)").run()
    note(rows[0]!, '2026-09-03 10:00:00', 'repair', { parts: 100.1, labor: 1.5 })
    note(rows[0]!, '2026-09-20 10:00:00', 'repair', { parts: 50 })
    note(rows[2]!, '2026-10-02 10:00:00', 'repair', { parts: 25.25, labor: 2 })
    note(rows[2]!, '2026-10-05 10:00:00', 'note', null, 30)
    note(rows[2]!, '2026-10-06 10:00:00', 'system')
    t.db.prepare("UPDATE case_log SET voided_at = datetime('now') WHERE row_id = ? AND log_type = 'note'").run(rows[2])
  })

  it('totals your own numbers per month, leaving out system and voided entries', () => {
    const r = runReport(gridId, { source: 'activities', groupBy: [{ field: 'act:date', bucket: 'month' }], values: [{ fn: 'count' }, { fn: 'sum', field: 'act:m:parts' }, { fn: 'sum', field: 'act:m:labor' }] }, NOW)
    expect(r.rows).toEqual([{ g0: '2026-09', v0: 2, v1: 150.1, v2: 1.5 }, { g0: '2026-10', v0: 1, v1: 25.25, v2: 2 }])
    expect(r.columns[0]).toMatchObject({ label: 'Date', kind: 'date', bucket: 'month' })
  })

  it('groups by type and a record column together, within a date range', () => {
    const r = runReport(gridId, { source: 'activities', dateRange: { field: 'act:date', from: '2026-09-01', to: '2026-09-30' }, groupBy: [{ field: 'act:type' }, { field: `col:${makeCol}` }] }, NOW)
    expect(r.rows).toEqual([{ g0: 'Repair', g1: 'Honda', v0: 2 }])
    const thisMonth = runReport(gridId, { source: 'activities', dateRange: { field: 'act:date', preset: 'this_month' } }, NOW)
    expect(thisMonth.rows).toEqual([{ v0: 1 }])
  })

  it('dates a late write-up by the day it happened (audit 1.22)', () => {
    t.db.prepare(`INSERT INTO case_log (row_id, content, log_type, occurred_at, created_at, updated_at)
      VALUES (?, 'x', 'repair', datetime('2026-09-29 12:00:00', 'utc'), datetime('2026-10-02 09:00:00', 'utc'), datetime('now'))`).run(rows[0])
    const r = runReport(gridId, { source: 'activities', dateRange: { field: 'act:date', from: '2026-10-01', to: '2026-10-31' } }, NOW)
    expect(r.rows).toEqual([{ v0: 1 }])
    const sept = runReport(gridId, { source: 'activities', dateRange: { field: 'act:date', from: '2026-09-01', to: '2026-09-30' } }, NOW)
    expect(sept.rows).toEqual([{ v0: 3 }])
  })
})

describe('appointments and deadlines', () => {
  const features = (on: Record<string, boolean>) =>
    t.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('workspace_features', ?)").run(JSON.stringify(on))
  beforeEach(() => { features({ appointments: true }) })

  it('a report on what a switched-off feature recorded says so instead of showing it; saving it still works', () => {
    features({ appointments: false, timeTracking: false, mileage: true })
    const appts = { source: 'appointments', values: [{ fn: 'count' }] }
    expect(() => runReport(gridId, appts, NOW)).toThrow(new ReportError('This report uses appointments, turned off in Settings → Words & features.'))
    const minutes = { source: 'activities', values: [{ fn: 'sum', field: 'act:minutes' }] }
    expect(() => runReport(gridId, minutes, NOW)).toThrow(/uses the time on case notes, turned off/)
    expect(runReport(gridId, { source: 'activities', values: [{ fn: 'sum', field: 'act:miles' }] }, NOW).rows).toHaveLength(1)
    expect(saveReport({ name: 'Visits', gridId, config: appts }).id).toBeGreaterThan(0)
    features({ appointments: true, timeTracking: true })
    expect(runReport(gridId, appts, NOW).rows).toEqual([{ v0: 0 }])
    expect(runReport(gridId, minutes, NOW).rows).toHaveLength(1)
  })

  it('counts appointments by status with their length', () => {
    const ins = t.db.prepare('INSERT INTO appointments (row_id, title, start_at, end_at, status) VALUES (?, ?, ?, ?, ?)')
    ins.run(rows[0], 'Oil change', '2026-10-01T09:00', '2026-10-01T10:30', 'done')
    ins.run(rows[1], 'Brakes', '2026-10-02T09:00', '2026-10-02T09:30', 'done')
    ins.run(rows[1], 'Check', '2026-10-20T09:00', null, 'scheduled')
    const r = runReport(gridId, { source: 'appointments', groupBy: [{ field: 'appt:status' }], values: [{ fn: 'count' }, { fn: 'sum', field: 'appt:minutes' }] }, NOW)
    // Statuses in their own order: Scheduled before Done
    expect(r.rows).toEqual([{ g0: 'Scheduled', v0: 1, v1: null }, { g0: 'Done', v0: 2, v1: 120 }])
  })

  it('counts an appointment\'s length in clock minutes, also on a daylight-saving night (A21a-11)', () => {
    const ins = t.db.prepare('INSERT INTO appointments (row_id, title, start_at, end_at, status) VALUES (?, ?, ?, ?, ?)')
    ins.run(rows[0], 'Night shift (US clocks go back)', '2026-11-01T00:30', '2026-11-01T02:30', 'done')
    ins.run(rows[1], 'Night shift (US clocks go forward)', '2026-03-08T01:00', '2026-03-08T04:00', 'done')
    const r = runReport(gridId, { source: 'appointments', groupBy: [{ field: 'appt:title' }], values: [{ fn: 'sum', field: 'appt:minutes' }] }, NOW)
    expect(Object.fromEntries(r.rows.map(x => [x.g0, x.v0]))).toEqual({
      'Night shift (US clocks go back)': 120, 'Night shift (US clocks go forward)': 180,
    })
  })

  it('reports deadlines through the deadline engine', () => {
    const rule = Number(t.db.prepare("INSERT INTO alert_rules (name, thresholds, interval_days) VALUES ('Yearly', '[]', 365)").run().lastInsertRowid)
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ alert_rule_id: rule }), dueCol)
    cell(rows[0]!, dueCol, '2025-09-01') // due 2026-09-01: overdue
    cell(rows[1]!, dueCol, '2026-06-01') // due 2027-06-01: fine
    const r = runReport(gridId, { source: 'deadlines', groupBy: [{ field: 'dl:state' }], values: [{ fn: 'count' }, { fn: 'max', field: 'dl:overdue' }] }, NOW)
    expect(r.rows.find(x => x.g0 === 'Overdue')).toEqual({ g0: 'Overdue', v0: 1, v1: 44 })
    expect(r.matched).toBe(2)
  })

  it('a used-up quota due later is 0 days overdue, not negative (F-022)', () => {
    t.db.prepare("INSERT OR IGNORE INTO activity_types (key, label, position) VALUES ('session', 'Session', 50)").run()
    const start = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position) VALUES (?, 'Start', 'date', 10)").run(gridId).lastInsertRowid)
    const end = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position) VALUES (?, 'End', 'date', 11)").run(gridId).lastInsertRowid)
    const rule = Number(t.db.prepare("INSERT INTO alert_rules (name, thresholds, kind, rule_config) VALUES ('Authorization', '[]', 'quota', ?)")
      .run(JSON.stringify({ kind: 'quota', activityTypes: ['session'], startColumnId: start, endColumnId: end, limit: 1, warnRemaining: 0, warnDaysBeforeEnd: 0 })).lastInsertRowid)
    t.db.prepare("UPDATE columns SET column_type = 'deadline', config = ? WHERE id = ?").run(JSON.stringify({ alert_rule_id: rule }), dueCol)
    cell(rows[0]!, start, '2026-09-01'); cell(rows[0]!, end, '2026-10-20') // ends in 5 days
    note(rows[0]!, '2026-09-10 10:00:00', 'session')
    const r = runReport(gridId, { source: 'deadlines', columns: ['dl:state', 'dl:overdue'], filters: [{ field: 'dl:state', operator: 'equals', value: 'Overdue' }] }, NOW)
    expect(r.rows).toEqual([{ 'dl:state': 'Overdue', 'dl:overdue': 0 }])
  })

  it('offers a date column whose rule was chosen in the app (by id) as a Deadline, and not one whose rule was removed', () => {
    const rule = Number(t.db.prepare("INSERT INTO alert_rules (name, thresholds, interval_days) VALUES ('Yearly', '[]', 365)").run().lastInsertRowid)
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ alert_rule_id: rule }), dueCol)
    const options = () => reportFields(gridId, 'deadlines').find(f => f.id === 'dl:rule')!.options
    expect(options()).toEqual(['Inspection'])
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ alert_rule_name: 'Yearly' }), dueCol)
    expect(options()).toEqual([])
  })

  it('names a Deadline column by what it holds: the day it was last done', () => {
    t.db.prepare("UPDATE columns SET column_type = 'deadline' WHERE id = ?").run(dueCol)
    expect(reportFields(gridId, 'records').find(f => f.id === `col:${dueCol}`)!.label).toBe('Inspection (last done)')
  })
})

describe("deadline states in the screen's words (persona study R7)", () => {
  // An appeal with 30 days to file: green, then Due soon at 30, Urgent at 15, Overdue after
  const thresholds = JSON.stringify([
    { daysBefore: 60, bgClass: 'alert-green', label: 'Coming up' }, { daysBefore: 30, bgClass: 'alert-yellow', label: 'Due soon' },
    { daysBefore: 15, bgClass: 'alert-red', label: 'Urgent' }, { daysBefore: -1, bgClass: 'alert-pulse', label: 'Overdue' },
  ])
  beforeEach(() => {
    const rule = Number(t.db.prepare("INSERT INTO alert_rules (name, thresholds, interval_days) VALUES ('Appeal', ?, 30)").run(thresholds).lastInsertRowid)
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ alert_rule_id: rule }), dueCol)
    cell(rows[0]!, dueCol, '2026-09-30') // due Oct 30: 15 days
    cell(rows[1]!, dueCol, '2026-10-05') // due Nov 4: 20 days
    cell(rows[2]!, dueCol, '2026-12-01') // due Dec 31: 77 days, no colour yet
    cell(rows[3]!, dueCol, '2026-09-01') // due Oct 1: late
  })
  const states = (extra: object = {}) => runReport(gridId, { source: 'deadlines', columns: [`col:${nameCol}`, 'dl:state'], ...extra }, NOW).rows

  it("uses the rule's label for the colour each deadline is in, like the grid", () => {
    expect(states()).toEqual(expect.arrayContaining([
      { [`col:${nameCol}`]: 'Civic', 'dl:state': 'Urgent' },
      { [`col:${nameCol}`]: 'Accord', 'dl:state': 'Due soon' },
      { [`col:${nameCol}`]: 'F-150', 'dl:state': 'On track' },
      { [`col:${nameCol}`]: 'Prius', 'dl:state': 'Overdue' },
    ]))
  })

  it('offers those labels to filter on, most urgent first, and groups in that order', () => {
    expect(reportFields(gridId, 'deadlines').find(f => f.id === 'dl:state')!.options)
      .toEqual(['Overdue', 'Due', 'Urgent', 'Due soon', 'Coming up', 'On track', 'Paused', 'Done', 'Nothing due'])
    const grouped = runReport(gridId, { source: 'deadlines', groupBy: [{ field: 'dl:state' }], values: [{ fn: 'count' }] }, NOW).rows.map(r => r.g0)
    expect(grouped).toEqual(['Overdue', 'Urgent', 'Due soon', 'On track'])
    expect(states({ filters: [{ field: 'dl:state', operator: 'equals', value: 'Urgent' }] })).toEqual([{ [`col:${nameCol}`]: 'Civic', 'dl:state': 'Urgent' }])
  })

  it('a report saved with the old words ("On track") still finds what the engine calls on track', () => {
    // Before: everything not late was "On track"; the saved filter keeps meaning that
    const saved = saveReport({ name: 'Fine for now', gridId, config: { source: 'deadlines', columns: [`col:${nameCol}`], filters: [{ field: 'dl:state', operator: 'equals', value: 'On track' }] } })
    expect(runReport(gridId, getReport(saved.id)!.config, NOW).rows.map(r => r[`col:${nameCol}`]).sort()).toEqual(['Accord', 'Civic', 'F-150'])
    expect(states({ filters: [{ field: 'dl:state', operator: 'not_equals', value: 'On track' }] }).map(r => r[`col:${nameCol}`])).toEqual(['Prius'])
  })

  it('"Overdue" finds every late deadline, also those in a later late colour ("Seriously late") or a rule whose late label is its own', () => {
    // Prius is 14 days late: past the rule's second late threshold
    t.db.prepare('UPDATE alert_rules SET thresholds = ?').run(JSON.stringify([
      { daysBefore: 15, bgClass: 'alert-red', label: 'Urgent' }, { daysBefore: -1, bgClass: 'alert-red', label: 'Overdue' },
      { daysBefore: -10, bgClass: 'alert-pulse', label: 'Seriously late' },
    ]))
    expect(states().find(r => r[`col:${nameCol}`] === 'Prius')!['dl:state']).toBe('Seriously late')
    const overdue = { filters: [{ field: 'dl:state', operator: 'equals', value: 'Overdue' }] }
    expect(states(overdue).map(r => r[`col:${nameCol}`])).toEqual(['Prius'])
    expect(states({ filters: [{ field: 'dl:state', operator: 'equals', value: 'Seriously late' }] }).map(r => r[`col:${nameCol}`])).toEqual(['Prius'])
    expect(states({ filters: [{ field: 'dl:state', operator: 'not_equals', value: 'Overdue' }] }).map(r => r[`col:${nameCol}`]).sort()).toEqual(['Accord', 'Civic', 'F-150'])
    // A rule whose only late label is "Expired"
    t.db.prepare('UPDATE alert_rules SET thresholds = ?').run(JSON.stringify([{ daysBefore: -1, bgClass: 'alert-pulse', label: 'Expired' }]))
    expect(states(overdue).map(r => r[`col:${nameCol}`])).toEqual(['Prius'])
  })

  it('a rule without colours keeps the engine words', () => {
    t.db.prepare("UPDATE alert_rules SET thresholds = '[]'").run()
    expect(states().map(r => r['dl:state']).sort()).toEqual(['On track', 'On track', 'On track', 'Overdue'])
  })

  it('a range can look ahead: the next 7, 30 and 90 days from today', () => {
    expect(presetRange('next_7_days', NOW)).toEqual({ from: '2026-10-15', to: '2026-10-22' })
    expect(presetRange('next_30_days', NOW)).toEqual({ from: '2026-10-15', to: '2026-11-14' })
    expect(presetRange('next_90_days', new Date(2026, 11, 20, 12))).toEqual({ from: '2026-12-20', to: '2027-03-20' })
    const next30 = runReport(gridId, { source: 'deadlines', columns: [`col:${nameCol}`, 'dl:state'], dateRange: { field: 'dl:due', preset: 'next_30_days' } }, NOW)
    expect(next30.rows.map(r => r[`col:${nameCol}`])).toEqual(['Civic', 'Accord'])
    const fields = reportFields(gridId, 'deadlines')
    const config = { source: 'deadlines' as const, filters: [], groupBy: [], values: [], columns: ['dl:rule'], dateRange: { field: 'dl:due', preset: 'next_30_days' as const } }
    expect(explainReport(config, fields, { one: 'deadline', many: 'deadlines' }, 'Vehicles')).toBe('Listing deadlines in Vehicles, in the next 30 days, showing Deadline.')
    expect(describeReport(config, fields, 'Vehicles', 'Deadlines')).toBe('Deadlines in Vehicles · Due date: in the next 30 days')
  })
})

describe('limits', () => {
  it('shows at most 2,000 lines and says so', () => {
    t.db.transaction(() => {
      const ins = t.db.prepare('INSERT INTO rows (grid_id, position) VALUES (?, ?)')
      for (let i = 0; i < 2100; i++) ins.run(gridId, 10 + i)
    })()
    const r = runReport(gridId, { source: 'records', columns: [`col:${nameCol}`] }, NOW)
    expect(r.rows).toHaveLength(2000)
    expect(r.matched).toBe(2104)
    expect(r.truncated).toMatch(/first 2,000 lines/)
    const amount = `col:${costCol}`
    const lateRow = t.db.prepare('SELECT max(id) AS id FROM rows WHERE grid_id = ?').get(gridId) as { id: number }
    cell(lateRow.id, costCol, '100')
    const detail = runReport(gridId, { source: 'records', columns: [`col:${nameCol}`, amount], values: [{ fn: 'sum', field: amount }] }, NOW)
    expect(detail.rows.some(r => r[amount] === 100)).toBe(false)
    expect(reportFooter(detail)).toEqual(['Total for 2,104 matches', '$4,100.50'])
  })
})

describe('helpers', () => {
  it('buckets dates and works out preset ranges', () => {
    expect(bucketDate('2026-10-15', 'week')).toBe('2026-10-11')
    expect(bucketDate('2026-10-11', 'week', 'monday')).toBe('2026-10-05')
    expect(bucketDate('2026-10-12', 'week', 'monday')).toBe('2026-10-12')
    expect(bucketDate('2026-11-01', 'week', 'monday')).toBe('2026-10-26')
    expect(bucketDate('2026-10-15', 'quarter')).toBe('2026 Q4')
    expect(bucketDate('2026-10-15', 'year')).toBe('2026')
    expect(presetRange('last_month', NOW)).toEqual({ from: '2026-09-01', to: '2026-09-30' })
    expect(presetRange('this_quarter', NOW)).toEqual({ from: '2026-10-01', to: '2026-12-31' })
    expect(matchReportFilter('$1,200.50', 'currency', 'gt', '1000')).toBe(true)
    expect(matchReportFilter('2026-10-02', 'date', 'before', '2026-10-03')).toBe(true)
    expect(valueLabel({ fn: 'sum', field: 'x', label: ' Parts total ' }, [])).toBe('Parts total')
  })

  it('spells dates out for people', () => {
    expect(formatReportCell('2026-07-31', 'date')).toBe('Jul 31, 2026')
    expect(formatReportCell('2026-10', 'date', 'month')).toBe('Oct 2026')
    expect(formatReportCell('2026-10-11', 'date', 'week')).toBe('Week of Oct 11, 2026')
    expect(formatReportCell('2026 Q4', 'date', 'quarter')).toBe('Q4 2026')
    expect(formatReportCell('(no due date)', 'date', 'month')).toBe('(no due date)')
    expect(formatReportCell('(no due date)', 'date')).toBe('(no due date)')
    expect(formatReportCell('Honda', 'text')).toBe('Honda')
  })

  it('picks sensible defaults: the stage or a choice to filter and group by, money to add up', () => {
    const fields = [
      { id: 'rec:created', label: 'Date added', kind: 'date' as const, group: 'Job' },
      { id: 'rec:stage_days', label: 'Days in stage', kind: 'number' as const, group: 'Job', hint: 'derived' as const },
      { id: 'col:1', label: 'Job', kind: 'text' as const, group: 'Job', hint: 'name' as const },
      { id: 'col:2', label: 'Stage', kind: 'text' as const, group: 'Job', hint: 'stage' as const, options: ['New', 'Done'] },
      { id: 'col:3', label: 'Hours', kind: 'number' as const, group: 'Job' },
      { id: 'col:4', label: 'Estimate', kind: 'currency' as const, group: 'Job' },
      { id: 'act:type', label: 'Type', kind: 'text' as const, group: 'Note', options: ['Call'] },
    ]
    expect(defaultFilterField(fields)!.id).toBe('col:2')
    expect(defaultGroupField(fields, 'records')!.id).toBe('col:2')
    expect(defaultGroupField(fields, 'activities')!.id).toBe('act:type')
    expect(defaultGroupField(fields, 'records', ['col:2'])!.id).toBe('act:type')
    expect(defaultValueField(fields)!.id).toBe('col:4')
    expect(defaultValueField(fields.filter(f => f.kind !== 'currency'))!.id).toBe('col:3')
  })

  it('explains a report in a sentence', () => {
    const fields = [{ id: 'col:2', label: 'Stage', kind: 'text' as const, group: 'Job' }, { id: 'col:4', label: 'Estimate', kind: 'currency' as const, group: 'Job' },
      { id: 'act:date', label: 'Date', kind: 'date' as const, group: 'Note' }, { id: 'col:1', label: 'Job', kind: 'text' as const, group: 'Job' }]
    expect(explainReport({ source: 'records', filters: [], groupBy: [{ field: 'col:2' }], values: [{ fn: 'count' }, { fn: 'sum', field: 'col:4' }] }, fields, { one: 'Job', many: 'Jobs' }, 'Jobs', 10))
      .toBe('Counting 10 jobs, one line per Stage, showing how many and the total Estimate.')
    expect(explainReport({ source: 'activities', filters: [], groupBy: [{ field: 'act:date', bucket: 'month' }], values: [{ fn: 'count' }], dateRange: { field: 'act:date', preset: 'this_year' } }, fields, { one: 'Note', many: 'Notes' }, 'Customers', 1))
      .toBe('Counting 1 note in Customers, this year, one line per month, showing how many.')
    expect(explainReport({ source: 'records', filters: [{ field: 'col:2', operator: 'equals', value: 'Done' }, { field: 'col:4', operator: 'gt', value: '' }], groupBy: [], values: [], columns: ['col:1', 'col:4'] }, fields, { one: 'Job', many: 'Jobs' }, 'Jobs', null))
      .toBe('Listing jobs where Stage is Done, showing Job and Estimate.')
    // The singular comes from the words, not from cutting off an "s"
    expect(explainReport({ source: 'records', filters: [], groupBy: [], values: [{ fn: 'count' }] }, fields, { one: 'Property', many: 'Properties' }, 'Rentals', 1))
      .toMatch(/^Counting 1 property\b/)
    const grouped = { columns: [{ key: 'g0', label: 'Stage', kind: 'text' as const }, { key: 'v0', label: 'How many', kind: 'number' as const }], rows: [{ g0: 'A', v0: 1 }, { g0: 'B', v0: 2 }], totals: {}, matched: 3, truncated: null }
    expect(chartableReport({ source: 'records', filters: [], groupBy: [{ field: 'col:2' }], values: [] }, grouped)).toBe(true)
    expect(chartableReport({ source: 'records', filters: [], groupBy: [], values: [] }, grouped)).toBe(false)
  })

  it('suggests a name and describes what a report covers', () => {
    const fields = [{ id: 'col:2', label: 'Stage', kind: 'text' as const, group: 'Job' }, { id: 'col:4', label: 'Estimate', kind: 'currency' as const, group: 'Job' }, { id: 'act:date', label: 'Date', kind: 'date' as const, group: 'Note' }]
    expect(suggestReportName({ source: 'records', filters: [], groupBy: [{ field: 'col:2' }], values: [{ fn: 'count' }] }, fields, 'Jobs')).toBe('Jobs by Stage')
    expect(suggestReportName({ source: 'records', filters: [], groupBy: [{ field: 'col:2' }], values: [{ fn: 'sum', field: 'col:4' }] }, fields, 'Jobs')).toBe('Total Estimate by Stage')
    expect(suggestReportName({ source: 'activities', filters: [], groupBy: [{ field: 'act:date', bucket: 'month' }], values: [{ fn: 'count' }], dateRange: { field: 'act:date', preset: 'this_year' } }, fields, 'Notes')).toBe('Notes per month, this year')
    expect(suggestReportName({ source: 'records', filters: [], groupBy: [], values: [{ fn: 'count' }] }, fields, 'Jobs')).toBe('How many jobs')
    expect(describeReport({ source: 'records', filters: [{ field: 'col:2', operator: 'equals', value: 'Done' }, { field: 'col:4', operator: 'gt', value: '' }], groupBy: [], values: [], dateRange: { field: 'act:date', preset: 'this_month' } }, fields, 'Jobs', 'Jobs'))
      .toBe('Jobs · Stage is Done · Date: this month')
    expect(describeReport({ source: 'activities', filters: [], groupBy: [], values: [] }, fields, 'Jobs', 'Notes')).toBe('Notes in Jobs')
  })
})

describe('saved reports', () => {
  it('saves, lists, renames and deletes; the list going away removes them', () => {
    const saved = saveReport({ name: '  Jobs   per month ', gridId, config: { source: 'activities', groupBy: [{ field: 'act:date', bucket: 'month' }] } })
    expect(saved).toMatchObject({ name: 'Jobs per month', grid_id: gridId })
    expect(saved.config.groupBy).toEqual([{ field: 'act:date', bucket: 'month' }])
    expect(() => saveReport({ name: '', gridId, config: { source: 'records' } })).toThrow(/name/)
    expect(() => saveReport({ name: 'Bad', gridId, config: { source: 'records', columns: ['col:99999'] } })).toThrow(ReportError)
    saveReport({ id: saved.id, name: 'Monthly jobs', gridId, config: saved.config })
    expect(listReports(gridId).map(r => r.name)).toEqual(['Monthly jobs'])
    deleteReport(saved.id)
    expect(getReport(saved.id)).toBeUndefined()
    const again = saveReport({ name: 'Again', gridId, config: { source: 'records' } })
    t.db.prepare('DELETE FROM grids WHERE id = ?').run(gridId)
    expect(getReport(again.id)).toBeUndefined()
  })

  it('a list in the Trash takes its reports off the dashboard until it is restored', () => {
    const saved = saveReport({ name: 'Count', gridId, config: { source: 'records' } })
    t.db.prepare('UPDATE grids SET is_active = 0 WHERE id = ?').run(gridId)
    expect(getReport(saved.id)).toBeUndefined()
    expect(() => runReport(gridId, { source: 'records' }, NOW)).toThrow(/no longer available/)
    t.db.prepare('UPDATE grids SET is_active = 1 WHERE id = ?').run(gridId)
    expect(getReport(saved.id)?.name).toBe('Count')
  })
})

describe('migration 043', () => {
  it('creates the table, sets the version and can run twice', () => {
    const e = createEmptyEncryptedDb()
    for (const m of allMigrations.filter(m => m.version < 43)) m.up(e.db)
    migration043(e.db)
    migration043(e.db)
    expect((e.db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get() as { value: string }).value).toBe('43')
    expect(e.db.prepare("SELECT name FROM sqlite_master WHERE name = 'report_definitions'").get()).toBeTruthy()
    cleanupTestDb(e)
  })
})

describe('export', () => {
  it('splits a wide report into readable sections and carries each line number and sum exactly where it belongs', async () => {
    const { reportToCsv, buildReportPdf } = await import('../src/main/export-report')
    const columns = Array.from({ length: 18 }, (_, i) => ({
      key: 'col:' + i, label: i === 0 ? 'Name' : 'Label ' + i, kind: i === 10 ? 'currency' as const : 'text' as const,
      ...(i === 10 ? { sumKey: 'v1' } : {}),
    }))
    const data = { columns, rows: [132.5, 67.5].map(n => ({ 'col:0': 'Same name', 'col:10': n })), totals: { v1: 200 }, matched: 2, truncated: null }
    const parts = reportPrintSections(data)
    expect(parts.map(p => p.part)).toEqual(['Part 1 of 3', 'Part 2 of 3', 'Part 3 of 3'])
    expect(parts.flatMap(p => p.columns.slice(2))).toEqual(columns.slice(1))
    expect(parts.every(p => p.columns.length <= 9)).toBe(true)
    for (const part of parts) {
      expect(part.body.map(row => row.slice(0, 2))).toEqual([['1', 'Same name'], ['2', 'Same name']])
    }
    expect(parts.filter(p => p.footer)).toHaveLength(1)
    expect(parts[1]!.footer).toContain('$200.00')
    const pdf = buildReportPdf('A name with spaces '.repeat(5), 'Vehicles', data).toString('latin1')
    expect(pdf.match(/\(\$200\.00\) Tj/g)).toHaveLength(1)
    expect(pdf).toContain('Part 3 of 3')
    const csv = reportToCsv(data, 'us').slice(1).split('\r\n')
    expect(csv).toHaveLength(3)
    expect(csv[0]!.split(',')).toEqual(columns.map(c => c.label))
    const amountFirst = reportPrintSections({ ...data, columns: [columns[10]!, ...columns.filter((_, i) => i !== 10)] })
    expect(amountFirst.flatMap(part => part.columns.slice(1))).toHaveLength(18)
    expect(amountFirst.filter(part => part.footer)).toHaveLength(1)
  })

  it('writes CSV with numbers kept, formulas guarded and a totals line; PDF is a PDF', async () => {
    const { reportToCsv, buildReportPdf } = await import('../src/main/export-report')
    cell(rows[3]!, makeCol, '=HYPERLINK("x")')
    const r = runReport(gridId, { source: 'records', groupBy: [{ field: `col:${makeCol}` }], values: [{ fn: 'count' }, { fn: 'sum', field: `col:${costCol}` }] }, NOW)
    const csv = reportToCsv(r)
    expect(csv.startsWith('﻿')).toBe(true)
    const lines = csv.slice(1).split('\r\n')
    expect(lines[0]).toBe('Make,How many,Total Cost')
    expect(lines).toContain('Honda,2,2000.5')
    expect(lines.some(l => l.startsWith('"\'=HYPERLINK'))).toBe(true)
    expect(lines[lines.length - 1]).toBe('Total,4,4000.5')
    const pdf = buildReportPdf('Jobs by make', 'Vehicles', r)
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-')
    // A long name wraps onto a second line instead of running past the margin
    const long = 'Total Estimate by Stage and per month, this quarter, for every customer on the list'
    const text = buildReportPdf(long, 'Vehicles', r).toString('latin1')
    expect(text).not.toContain(`(${long}) Tj`)
    expect(text).toContain('(Total Estimate by Stage')
  })

  it('lines the Total up under the numbers in the PDF (persona study R7)', async () => {
    const { buildReportPdf } = await import('../src/main/export-report')
    const r = { columns: [{ key: 'g0', label: 'Kind', kind: 'text' as const }, { key: 'v0', label: 'How many', kind: 'number' as const }],
      rows: [{ g0: 'Visit', v0: 2 }, { g0: 'Call', v0: 1 }], totals: { v0: 3 }, matched: 3, truncated: null }
    const pdf = buildReportPdf('Notes by kind', 'Notes in Students · Date: this month', r).toString('latin1')
    // One digit each, so right-aligned numbers start at the same x
    const xOf = (s: string) => Number(new RegExp(`([\\d.]+) [\\d.]+ Td\\s*\\(${s}\\) Tj`).exec(pdf)?.[1])
    expect(xOf('2')).toBeGreaterThan(0)
    expect(xOf('3')).toBeCloseTo(xOf('2'), 1)
    expect(xOf('1')).toBeCloseTo(xOf('2'), 1)
  })

  it('says in the CSV when lines were left out, as the screen and the PDF do (F-023)', async () => {
    const { reportToCsv } = await import('../src/main/export-report')
    const r = runReport(gridId, { source: 'records', groupBy: [{ field: `col:${makeCol}` }], values: [{ fn: 'count' }] }, NOW)
    expect(reportToCsv(r)).not.toContain('Showing the first')
    const cut = { ...r, truncated: 'Showing the first 2,000 lines. Add a filter or group the report to see everything.' }
    const lines = reportToCsv(cut).slice(1).split('\r\n')
    expect(lines[lines.length - 1]).toBe('"Showing the first 2,000 lines. Add a filter or group the report to see everything.",')
    // A notice starting like a formula is guarded like every other cell
    expect(reportToCsv({ ...r, truncated: '=1+1' }).slice(1).split('\r\n').at(-1)).toBe("'=1+1,")
  })

  it('writes report CSV dates in the date format setting (AUDIT-128)', async () => {
    const { reportToCsv } = await import('../src/main/export-report')
    const [first = 0] = rows
    cell(first, dueCol, '2026-10-06')
    const r = runReport(gridId, { source: 'records', columns: [`col:${nameCol}`, `col:${dueCol}`] }, NOW)
    const us = reportToCsv(r, 'us').slice(1).split('\r\n')
    expect(us.some(l => l.endsWith(',10/06/2026'))).toBe(true)
    t.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('date_format', 'eu')").run()
    expect(reportToCsv(r).slice(1).split('\r\n').some(l => l.endsWith(',06/10/2026'))).toBe(true)
    // Month groups aren't full dates and stay as they are
    const byMonth = runReport(gridId, { source: 'records', groupBy: [{ field: `col:${dueCol}`, bucket: 'month' }], values: [{ fn: 'count' }] }, NOW)
    expect(reportToCsv(byMonth, 'us')).toContain('2026-10')
  })

  it('deleting a report takes it off the dashboard', () => {
    const a = saveReport({ name: 'A', gridId, config: { source: 'records' } })
    const b = saveReport({ name: 'B', gridId, config: { source: 'records' } })
    t.db.prepare("INSERT INTO settings (key, value) VALUES ('dashboard_reports', ?)").run(JSON.stringify([a.id, b.id]))
    deleteReport(a.id)
    expect(JSON.parse((t.db.prepare("SELECT value FROM settings WHERE key = 'dashboard_reports'").get() as { value: string }).value)).toEqual([b.id])
  })
})
