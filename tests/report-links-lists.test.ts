/**
 * Reports (app features 2026-11, feature 4): any number of days, filters that
 * match any, columns one link away, deadlines over several lists, in saved
 * reports, exports and template files.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, seedGrid, setDbWords, type TestDb } from './helpers'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

let t: TestDb
vi.mock('electron', () => ({ app: { getPath: () => tmpdir(), isPackaged: false, getVersion: () => '0.0.0' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { reportFields, reportLinkNotes, reportListName, runReport, saveReport, getReport, validateReportConfig, ReportError } from '../src/main/report-builder'
import { reportToCsv } from '../src/main/export-report'
import { saveLinkType } from '../src/main/links'
import { presetRange, rangeDays, presetWords, passesFilters, explainReport, describeReport, suggestReportName, reportConfigSchema, type ReportConfig } from '../src/shared/reports'
import { localDateString } from '../src/shared/dates'
import { addDays } from '../src/shared/ymd'

const NOW = new Date(2026, 9, 15, 12, 0, 0) // Oct 15, 2026
const cell = (rowId: number, colId: number, v: string) => t.db.prepare('INSERT OR REPLACE INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, colId, v)
const run = (gridId: number, config: Partial<ReportConfig>, now = NOW) => runReport(gridId, { source: 'records', filters: [], groupBy: [], values: [{ fn: 'count' }], ...config }, now)

describe('a number of days the person types', () => {
  it('next N days and last N days count today, and a saved range without a number reads as 30', () => {
    expect(presetRange('next_n_days', NOW, 60)).toEqual({ from: '2026-10-15', to: '2026-12-14' })
    expect(presetRange('last_n_days', NOW, 60)).toEqual({ from: '2026-08-16', to: '2026-10-15' })
    expect(presetRange('next_n_days', NOW, 1)).toEqual({ from: '2026-10-15', to: '2026-10-16' })
    // Across a daylight-saving change and a year end, by calendar days
    expect(presetRange('next_n_days', new Date(2026, 10, 25, 12), 45).to).toBe('2027-01-09')
    expect(rangeDays({})).toBe(30)
    expect(rangeDays({ days: 0 })).toBe(30)
    expect(rangeDays({ days: 731 })).toBe(30)
    expect(rangeDays({ days: 730 })).toBe(730)
    // The old presets are unchanged
    expect(presetRange('next_7_days', NOW)).toEqual({ from: '2026-10-15', to: '2026-10-22' })
    expect(presetWords({ preset: 'next_n_days', days: 60 })).toBe('in the next 60 days')
    expect(presetWords({ preset: 'last_n_days', days: 1 })).toBe('in the last day')
    expect(presetWords({ preset: 'next_30_days' })).toBe('in the next 30 days')
  })

  it('the file format takes 1 to 730 days, and nothing else', () => {
    const range = (days: unknown) => reportConfigSchema.safeParse({ source: 'records', dateRange: { field: 'rec:created', preset: 'last_n_days', days } }).success
    expect(range(1)).toBe(true)
    expect(range(730)).toBe(true)
    for (const bad of [0, 731, 1.5, '60', -3]) expect(range(bad)).toBe(false)
  })

  it('a filter on any of several things: all by default, any when asked', () => {
    expect(passesFilters(undefined, [true, false])).toBe(false)
    expect(passesFilters('all', [true, true])).toBe(true)
    expect(passesFilters('any', [false, true])).toBe(true)
    expect(passesFilters('any', [false, false])).toBe(false)
    expect(passesFilters('any', [])).toBe(true)
  })
})

describe('in a report', () => {
  let jobs: number, customers: number, crews: number
  let jobName: number, jobDue: number, jobCost: number, customerLink: number, crewLink: number
  let custName: number, town: number, since: number, crewName: number
  let jobRows: number[], custRows: number[]
  beforeEach(() => {
    t = createTestDb()
    setDbWords(t.db)
    const j = seedGrid(t.db, { name: 'Jobs', rowCount: 4, columnCount: 3, columnTypes: ['text', 'date', 'currency'] })
    const c = seedGrid(t.db, { name: 'Customers', rowCount: 3, columnCount: 3, columnTypes: ['text', 'dropdown', 'date'] })
    const w = seedGrid(t.db, { name: 'Crews', rowCount: 1, columnCount: 1, columnTypes: ['text'] })
    jobs = j.gridId; customers = c.gridId; crews = w.gridId
    jobRows = j.rowIds; custRows = c.rowIds
    ;[jobName, jobDue, jobCost] = j.columnIds as [number, number, number]
    ;[custName, town, since] = c.columnIds as [number, number, number]
    ;[crewName] = w.columnIds as [number]
    t.db.prepare("UPDATE columns SET name = 'Job' WHERE id = ?").run(jobName)
    t.db.prepare("UPDATE columns SET name = 'Cost' WHERE id = ?").run(jobCost)
    t.db.prepare("UPDATE columns SET name = 'Town', config = ? WHERE id = ?").run(JSON.stringify({ options: ['Alder', 'Birch'] }), town)
    t.db.prepare("UPDATE columns SET name = 'Since' WHERE id = ?").run(since)
    // A job has one customer; a customer has many jobs. A job has many crews.
    const lt = saveLinkType({ from_grid_id: jobs, to_grid_id: customers, label_forward: 'Customer', label_backward: 'Jobs', cardinality: 'many_to_one' })
    const crewType = saveLinkType({ from_grid_id: jobs, to_grid_id: crews, label_forward: 'Crew', label_backward: 'Jobs', cardinality: 'many_to_many' })
    const linkCol = (grid: number, name: string, typeId: number, direction: string) => Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, ?, 'link', 9, ?)")
      .run(grid, name, JSON.stringify({ link_type_id: typeId, direction })).lastInsertRowid)
    customerLink = linkCol(jobs, 'Customer', lt.id, 'forward')
    linkCol(customers, 'Jobs', lt.id, 'backward')
    crewLink = linkCol(jobs, 'Crew', crewType.id, 'forward')
    ;['Roof', 'Porch', 'Fence', 'Shed'].forEach((n, i) => { cell(jobRows[i]!, jobName, n); cell(jobRows[i]!, jobCost, String((i + 1) * 100)) })
    ;['Ada', 'Ben', 'Cy'].forEach((n, i) => cell(custRows[i]!, custName, n))
    cell(custRows[0]!, town, 'Alder'); cell(custRows[1]!, town, 'Birch'); cell(custRows[2]!, town, 'Alder')
    cell(custRows[0]!, since, '2020-05-01')
    const link = t.db.prepare('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)')
    link.run(lt.id, jobRows[0], custRows[0]); link.run(lt.id, jobRows[1], custRows[1]); link.run(lt.id, jobRows[2], custRows[2])
    link.run(crewType.id, jobRows[0], w.rowIds[0])
    cell(w.rowIds[0]!, crewName, 'Team A')
  })
  afterEach(() => cleanupTestDb(t))

  it('shows and filters tag labels from the list and a linked record, including in exported results', () => {
    const tags = (id: number) => Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position) VALUES (?, 'Tags', 'tag', 8)")
      .run(id).lastInsertRowid)
    const jobTags = tags(jobs)
    const customerTags = tags(customers)
    const own = `col:${jobTags}`
    const linked = `lnk:${customerLink}:${customerTags}`
    cell(jobRows[0]!, jobTags, '["Roof","Repair"]')
    cell(jobRows[1]!, jobTags, 'Roof,Repair')
    cell(custRows[0]!, customerTags, '["Permit","Insurance"]')
    cell(custRows[1]!, customerTags, '[]')
    cell(custRows[2]!, customerTags, '["=sum(1)"]')
    const listed = run(jobs, { columns: [own, linked] })
    expect(listed.rows.map(row => [row[own], row[linked]])).toEqual([
      ['Roof, Repair', 'Permit, Insurance'], ['Roof, Repair', null], [null, '=sum(1)'], [null, null],
    ])
    expect(run(jobs, { filters: [{ field: linked, operator: 'equals', value: 'Permit, Insurance' }] }).matched).toBe(1)
    expect(run(jobs, { filters: [{ field: linked, operator: 'is_empty', value: '' }] }).matched).toBe(2)
    expect(run(jobs, { groupBy: [{ field: own }] }).rows).toContainEqual({ g0: 'Roof, Repair', v0: 2 })
    const csv = reportToCsv(listed, 'iso')
    expect(csv).toContain('"Roof, Repair","Permit, Insurance"')
    expect(csv).toContain("'=sum(1)")
  })

  it('calculates today on the report day for both the record and its linked record', () => {
    const formula = (gridId: number, colId: number) => Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Days elapsed', 'formula', 8, ?)")
      .run(gridId, JSON.stringify({ formula: { expr: `today - [#${colId}]`, result: 'number', decimals: 0 } })).lastInsertRowid)
    cell(jobRows[0]!, jobDue, '2024-02-28')
    cell(custRows[0]!, since, '2024-02-27')
    const own = `col:${formula(jobs, jobDue)}`
    const linked = `lnk:${customerLink}:${formula(customers, since)}`
    expect(run(jobs, { columns: [own, linked] }, new Date(2024, 2, 1, 12)).rows[0]).toEqual({ [own]: 2, [linked]: 3 })
  })

  it('offers the columns of a record one link away when each line has at most one, and says why not otherwise', () => {
    const ids = reportFields(jobs, 'records').map(f => f.id)
    expect(ids).toEqual(expect.arrayContaining([`lnk:${customerLink}:${town}`, `lnk:${customerLink}:${custName}`, `lnk:${customerLink}:${since}`]))
    expect(reportFields(jobs, 'records').find(f => f.id === `lnk:${customerLink}:${town}`)).toMatchObject({ label: 'Customer: Town', kind: 'text', group: 'Linked Customer', options: ['Alder', 'Birch'] })
    // Many crews per job, and many jobs per customer: not offered
    expect(ids.some(id => id.startsWith(`lnk:${crewLink}:`))).toBe(false)
    expect(reportFields(customers, 'records').some(f => f.id.startsWith('lnk:'))).toBe(false)
    // The other list's own links aren't followed
    expect(ids.some(id => /^lnk:\d+:\d+$/.test(id) && reportFields(customers, 'records').find(f => f.id === `col:${id.split(':')[2]}`)?.label === 'Jobs')).toBe(false)
    expect(reportLinkNotes(jobs)).toEqual([
      { linkColumnId: customerLink, linkName: 'Customer', otherListName: 'Customers', offered: true },
      { linkColumnId: crewLink, linkName: 'Crew', otherListName: 'Crews', offered: false, why: expect.stringMatching(/can have several in "Crew"/) },
    ])
  })

  it('shows, filters by, groups by and adds up across the link; a line with no linked record has none', () => {
    const townField = `lnk:${customerLink}:${town}`
    const listed = run(jobs, { columns: [`col:${jobName}`, townField] })
    expect(listed.columns.map(c => c.label)).toEqual(['Job', 'Customer: Town'])
    expect(listed.rows.map(r => [r[`col:${jobName}`], r[townField]])).toEqual([['Roof', 'Alder'], ['Porch', 'Birch'], ['Fence', 'Alder'], ['Shed', null]])
    expect(run(jobs, { filters: [{ field: townField, operator: 'equals', value: 'Alder' }] }).matched).toBe(2)
    const grouped = run(jobs, { groupBy: [{ field: townField }], values: [{ fn: 'count' }, { fn: 'sum', field: `col:${jobCost}` }] })
    expect(grouped.rows).toEqual([{ g0: 'Alder', v0: 2, v1: 400 }, { g0: 'Birch', v0: 1, v1: 200 }, { g0: '(no customer: town)', v0: 1, v1: 400 }])
    // A linked date can take a date range too
    expect(run(jobs, { dateRange: { field: `lnk:${customerLink}:${since}`, from: '2020-01-01', to: '2020-12-31' } }).matched).toBe(1)
    // The CSV carries the linked column under its name
    expect(reportToCsv(listed, 'mdy').split('\n')[0]).toContain('Customer: Town')
  })

  it('a linked record in the Trash shows nothing; a deleted link column or column makes the report say so', () => {
    t.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(custRows[0])
    const townField = `lnk:${customerLink}:${town}`
    expect(run(jobs, { columns: [townField] }).rows[0]![townField]).toBeNull()
    // Archived is still the linked record
    t.db.prepare("UPDATE rows SET is_active = 0, deleted_at = NULL, archived_at = datetime('now') WHERE id = ?").run(custRows[1])
    expect(run(jobs, { columns: [townField] }).rows[1]![townField]).toBe('Birch')
    t.db.prepare('DELETE FROM columns WHERE id = ?').run(town)
    expect(() => run(jobs, { columns: [townField] })).toThrow(ReportError)
  })

  it('a summary or calculation on the linked list shows its worked-out value, as the number it works out to', () => {
    const lt = (t.db.prepare("SELECT id FROM link_types WHERE label_forward = 'Customer'").get() as { id: number }).id
    const addCol = (name: string, type: string, config: object) => Number(t.db.prepare('INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, ?, ?, 20, ?)')
      .run(customers, name, type, JSON.stringify(config)).lastInsertRowid)
    const jobCount = addCol('Job count', 'summary', { summary: { link_type_id: lt, direction: 'backward', show: 'count' } })
    const doubled = addCol('Doubled', 'formula', { formula: { expr: `[#${jobCount}] * 2`, result: 'number', decimals: 0 } })
    // Ada has two jobs
    t.db.prepare('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)').run(lt, jobRows[3], custRows[0])
    const countField = `lnk:${customerLink}:${jobCount}`, doubledField = `lnk:${customerLink}:${doubled}`
    const fields = reportFields(jobs, 'records')
    expect(fields.find(f => f.id === countField)).toMatchObject({ label: 'Customer: Job count', kind: 'number' })
    expect(fields.find(f => f.id === doubledField)).toMatchObject({ label: 'Customer: Doubled', kind: 'number' })
    const listed = run(jobs, { columns: [`col:${jobName}`, countField, doubledField] })
    expect(listed.rows.map(r => [r[`col:${jobName}`], r[countField], r[doubledField]])).toEqual([['Roof', 2, 4], ['Porch', 1, 2], ['Fence', 1, 2], ['Shed', 2, 4]])
    expect(run(jobs, { filters: [{ field: countField, operator: 'gt', value: '1' }] }).matched).toBe(2)
    // A linked job in the Trash isn't counted
    t.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(jobRows[3])
    expect(run(jobs, { columns: [countField] }).rows[0]![countField]).toBe(1)
  })

  it('a link that comes to hold several records stops being offered', () => {
    t.db.prepare("UPDATE link_types SET cardinality = 'many_to_many'").run()
    expect(() => validateReportConfig(jobs, { source: 'records', columns: [`lnk:${customerLink}:${town}`] })).toThrow(/no longer on the/)
  })

  it('"match any" counts a line when one filter holds, and is said in words', () => {
    const config = {
      filters: [{ field: `col:${jobCost}`, operator: 'gt' as const, value: '350' }, { field: `lnk:${customerLink}:${town}`, operator: 'equals' as const, value: 'Birch' }],
    }
    expect(run(jobs, config).matched).toBe(0)
    expect(run(jobs, { ...config, match: 'any' }).matched).toBe(2)
    const { config: valid, fields } = validateReportConfig(jobs, { source: 'records', groupBy: [], values: [{ fn: 'count' }], ...config, match: 'any' })
    expect(explainReport(valid, fields, { one: 'Job', many: 'Jobs' }, 'Jobs', 2)).toBe('Counting 2 jobs where Cost is more than 350 or Customer: Town is Birch (any of these), showing how many.')
    expect(describeReport(valid, fields, 'Jobs', 'Jobs')).toBe('Jobs · any of: Cost is more than 350; Customer: Town is Birch')
    // "all" is stored as nothing, so a saved report without it is the same
    expect(validateReportConfig(jobs, { source: 'records', match: 'all' }).config.match).toBeUndefined()
    const saved = saveReport({ name: 'Either', gridId: jobs, config: { source: 'records', groupBy: [], values: [{ fn: 'count' }], ...config, match: 'any' } })
    expect(getReport(saved.id)!.config.match).toBe('any')
  })

  describe('deadlines over several lists', () => {
    let ruleId: number
    beforeEach(() => {
      ruleId = Number(t.db.prepare("INSERT INTO alert_rules (name, thresholds) VALUES ('Due', '[]')").run().lastInsertRowid)
      t.db.prepare("UPDATE columns SET name = 'Due', config = ? WHERE id = ?").run(JSON.stringify({ alert_rule_id: ruleId }), jobDue)
      t.db.prepare("UPDATE columns SET name = 'Renew', column_type = 'date', config = ? WHERE id = ?").run(JSON.stringify({ alert_rule_id: ruleId }), since)
      const today = localDateString()
      cell(jobRows[0]!, jobDue, addDays(today, 10)); cell(jobRows[1]!, jobDue, addDays(today, 70))
      cell(custRows[0]!, since, addDays(today, 20)); cell(custRows[1]!, since, addDays(today, -5))
    })

    it('counts every chosen list\'s deadlines, with the list and record as fields, in the next N days', () => {
      const config = { source: 'deadlines' as const, lists: [customers], columns: ['dl:list', 'dl:record', 'dl:rule', 'dl:due'], dateRange: { field: 'dl:due', preset: 'next_n_days' as const, days: 60 }, sort: { field: 'dl:due', dir: 'asc' as const } }
      const res = run(jobs, config, new Date())
      expect(res.rows.map(r => [r['dl:list'], r['dl:record'], r['dl:rule']])).toEqual([['Jobs', expect.any(String), 'Due'], ['Customers', expect.any(String), 'Renew']])
      expect(reportFields(jobs, 'deadlines', [customers]).map(f => f.id)).toEqual(['dl:list', 'dl:record', 'dl:rule', 'dl:state', 'dl:due', 'dl:overdue'])
      expect(reportFields(jobs, 'deadlines', [customers]).find(f => f.id === 'dl:rule')!.options).toEqual(['Due', 'Renew'])
      expect(run(jobs, { ...config, dateRange: undefined, groupBy: [{ field: 'dl:list' }], columns: undefined }, new Date()).rows).toEqual([{ g0: 'Jobs', v0: 2 }, { g0: 'Customers', v0: 2 }])
      expect(reportListName(jobs, config)).toBe('Jobs and Customers')
      const { config: valid, fields } = validateReportConfig(jobs, config)
      expect(explainReport(valid, fields, { one: 'Deadline', many: 'Deadlines' }, reportListName(jobs, valid), 2)).toBe('Listing 2 deadlines in Jobs and Customers, in the next 60 days, showing Caseload, Client, Deadline and Due date.')
      expect(suggestReportName(valid, fields, 'Deadlines')).toBe('Deadlines list, in the next 60 days')
    })

    it('a deadline on a summary date of another list is counted with the rest', () => {
      const lt = (t.db.prepare("SELECT id FROM link_types WHERE label_forward = 'Customer'").get() as { id: number }).id
      t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Next job', 'summary', 20, ?)")
        .run(customers, JSON.stringify({ summary: { link_type_id: lt, direction: 'backward', show: 'earliest', column_id: jobDue }, alert_rule_id: ruleId }))
      const config = { source: 'deadlines' as const, lists: [customers], columns: ['dl:list', 'dl:rule', 'dl:due'], dateRange: { field: 'dl:due', preset: 'next_n_days' as const, days: 60 }, sort: { field: 'dl:due', dir: 'asc' as const } }
      const res = run(jobs, config, new Date())
      // Ada's earliest job is due in 10 days, Ben's in 70 (outside the 60)
      expect(res.rows.map(r => [r['dl:list'], r['dl:rule'], r['dl:due']])).toEqual([['Jobs', 'Due', addDays(localDateString(), 10)], ['Customers', 'Next job', addDays(localDateString(), 10)], ['Customers', 'Renew', addDays(localDateString(), 20)]])
      expect(reportFields(jobs, 'deadlines', [customers]).find(f => f.id === 'dl:rule')!.options).toEqual(['Due', 'Renew', 'Next job'])
    })

    it('includes archived deadlines only on request with one or several lists, always excluding Trash', () => {
      t.db.prepare('UPDATE rows SET is_active = 0 WHERE id = ?').run(jobRows[0])
      t.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(jobRows[1])
      for (const lists of [[], [customers]]) {
        const config = { source: 'deadlines' as const, lists }
        const others = lists.length ? 2 : 0
        expect(run(jobs, config).matched).toBe(others)
        expect(run(jobs, { ...config, includeArchived: true }).matched).toBe(others + 1)
      }
    })

    it('a list in the Trash, or the report\'s own list named again, is left out; only deadlines take other lists', () => {
      t.db.prepare('UPDATE grids SET is_active = 0 WHERE id = ?').run(customers)
      const { config } = validateReportConfig(jobs, { source: 'deadlines', lists: [customers, jobs] })
      expect(config.lists).toBeUndefined()
      expect(reportFields(jobs, 'deadlines').some(f => f.id === 'dl:list')).toBe(false)
      expect(validateReportConfig(jobs, { source: 'records', lists: [crews] }).fields.some(f => f.id === 'dl:list')).toBe(false)
    })
  })
})

describe('in a template file', () => {
  let dir: string
  beforeEach(() => { t = createTestDb(); dir = mkdtempSync(join(tmpdir(), 'pulse-report-links-')) })
  afterEach(() => { cleanupTestDb(t); rmSync(dir, { recursive: true, force: true }) })

  it('names links, columns one link away and lists, and keeps "any" and the number of days', async () => {
    const file = {
      pulse_template: '2.0', type: 'workspace', id: 'shop', name: 'Shop', description: 'Jobs and customers', icon: 'wrench',
      lists: [
        { key: 'jobs', name: 'Jobs', kind: 'job', columns: [{ name: 'Job', column_type: 'text', position: 0, is_name_column: 1 }, { name: 'Due', column_type: 'date', position: 1 }],
          links: [{ to: 'customers', label_forward: 'Customer', label_backward: 'Jobs', cardinality: 'many_to_one' }] },
        { key: 'customers', name: 'Customers', kind: 'person', columns: [{ name: 'Name', column_type: 'text', position: 0, is_name_column: 1 }, { name: 'Town: area', column_type: 'text', position: 1 }] },
      ],
      reports: [
        { name: 'Jobs by town', list: 'jobs', config: { source: 'records', filters: [{ field: 'col:Job', operator: 'is_empty', value: '' }, { field: 'lnk:Customer:Town: area', operator: 'is_empty', value: '' }], match: 'any', groupBy: [{ field: 'lnk:customer:town: area' }], values: [{ fn: 'count' }] } },
        { name: 'Everything due', list: 'jobs', config: { source: 'deadlines', lists: ['customers', 'not-added'], filters: [], groupBy: [], values: [{ fn: 'count' }], columns: ['dl:list', 'dl:record', 'dl:due'], dateRange: { field: 'dl:due', preset: 'next_n_days', days: 60 } } },
        { name: 'Broken', list: 'jobs', config: { source: 'records', columns: ['lnk:Customer:Postcode'] } },
      ],
    }
    const filePath = join(dir, 'shop.pulse'); writeFileSync(filePath, JSON.stringify(file))
    const { applyStarter } = await import('../src/main/starters')
    const res = applyStarter({ filePath }, { lists: ['jobs', 'customers'], applyWords: false, applyFeatures: false, sampleData: false })
    expect(res.warnings).toEqual([expect.stringMatching(/"Broken" wasn't added\. It names a linked column "Customer:Postcode"/)])
    const col = (grid: number, name: string) => (t.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(grid, name) as { id: number }).id
    const jobsId = res.gridIds.jobs!, custId = res.gridIds.customers!
    const byTown = getReportByName('Jobs by town')
    expect(byTown.config).toMatchObject({ match: 'any', groupBy: [{ field: `lnk:${col(jobsId, 'Customer')}:${col(custId, 'Town: area')}` }] })
    const due = getReportByName('Everything due')
    expect(due.config).toMatchObject({ lists: [custId], dateRange: { preset: 'next_n_days', days: 60 } })
  })
})

function getReportByName(name: string) {
  const id = (t.db.prepare('SELECT id FROM report_definitions WHERE name = ?').get(name) as { id: number }).id
  return getReport(id)!
}
