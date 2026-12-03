/**
 * "Our year starts in" in main: a report's year groups and "this year"
 * range, its CSV, a summary's "this year", and template files (applied only
 * to a new workspace still on January; written by Save my setup; never
 * touched by an update).
 */
import { describe, it, expect, beforeEach, afterEach, vi, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'

let t: TestDb
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false, getVersion: () => '0.0.0', getName: () => 'Pulse Test', on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } }, ipcMain: { handle: () => {}, on: () => {} }, dialog: {}, shell: {},
  safeStorage: { isEncryptionAvailable: () => false },
}))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql), registerCloseHook: () => {} }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { runReport } from '../src/main/report-builder'
import { reportToCsv } from '../src/main/export-report'
import { recordColumnValues } from '../src/main/worked-out'
import { applyStarter, previewStarter, exportWorkspaceStarter, loadStarter } from '../src/main/starters'
import { applyStarterUpdate } from '../src/main/starter-update'
import type { ReportConfig } from '../src/shared/reports'

const NOW = new Date(2027, 1, 10, 12, 0, 0) // Feb 10, 2027
const setYear = (m: number) => t.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('year_start', ?)").run(String(m))
const yearSetting = () => (t.db.prepare("SELECT value FROM settings WHERE key = 'year_start'").get() as { value: string } | undefined)?.value

let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'pulse-our-year-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { t = createTestDb() })
afterEach(() => { cleanupTestDb(t) })

describe('a report', () => {
  function paidList(): { gridId: number; paid: number } {
    const g = seedGrid(t.db, { columnTypes: ['text', 'date'], columnCount: 2, rowCount: 4 })
    const paid = g.columnIds[1]!
    const put = t.db.prepare('INSERT OR REPLACE INTO cells (row_id, column_id, value) VALUES (?, ?, ?)')
    ;['2026-06-30', '2026-07-01', '2027-01-15', '2027-06-30'].forEach((d, i) => put.run(g.rowIds[i], paid, d))
    return { gridId: g.gridId, paid }
  }
  const byYear = (gridId: number, paid: number, extra: Partial<ReportConfig> = {}) =>
    runReport(gridId, { source: 'records', filters: [], groupBy: [{ field: `col:${paid}`, bucket: 'year' }], values: [{ fn: 'count' }], ...extra }, NOW)

  it('groups by calendar year with January, and by the July year once it is chosen', () => {
    const { gridId, paid } = paidList()
    expect(byYear(gridId, paid).rows.map(r => [r.g0, r.v0])).toEqual([['2026', 2], ['2027', 2]])
    setYear(7)
    const r = byYear(gridId, paid)
    expect(r.rows.map(x => [x.g0, x.v0])).toEqual([['2025 FY07', 1], ['2026 FY07', 3]])
    // The CSV says the years as the screen does
    expect(reportToCsv(r)).toContain('Jul 2026 – Jun 2027')
    expect(reportToCsv(r)).not.toContain('FY07')
    // "This year" is Jul 2026 – Jun 2027 on Feb 10, 2027
    expect(byYear(gridId, paid, { groupBy: [], dateRange: { field: `col:${paid}`, preset: 'this_year' } }).matched).toBe(3)
    expect(byYear(gridId, paid, { groupBy: [], dateRange: { field: `col:${paid}`, preset: 'year_to_date' } }).matched).toBe(2)
  })

  it('a summary counts "this year" from the same month', () => {
    const ins = (sql: string, ...a: unknown[]) => Number(t.db.prepare(sql).run(...a).lastInsertRowid)
    const people = ins("INSERT INTO grids (name) VALUES ('People')"), visits = ins("INSERT INTO grids (name) VALUES ('Visits')")
    const on = ins("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'On', 'date', 0, '{}')", visits)
    const link = ins("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward, cardinality) VALUES (?, ?, 'Who', 'Visits', 'many_to_one')", visits, people)
    const count = ins("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Visits this year', 'summary', 0, ?)", people,
      JSON.stringify({ summary: { link_type_id: link, direction: 'backward', show: 'count', within: { column_id: on, period: 'this_year' } } }))
    const who = ins("INSERT INTO rows (grid_id, position) VALUES (?, 0)", people)
    for (const d of ['2026-06-30', '2026-08-01', '2027-02-01']) {
      const v = ins("INSERT INTO rows (grid_id, position) VALUES (?, 0)", visits)
      t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(v, on, d)
      t.db.prepare('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)').run(link, v, who)
    }
    expect(recordColumnValues(t.db, who, [count], '2027-02-10')[count]).toBe('1')
    setYear(7)
    expect(recordColumnValues(t.db, who, [count], '2027-02-10')[count]).toBe('2')
  })
})

describe('a template file that says when its year starts', () => {
  const file = (yearStartsIn: number | undefined, version?: number) => {
    const data = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'templates', 'puppet-workshop-v1.pulse'), 'utf8')) as Record<string, unknown>
    if (yearStartsIn === undefined) delete data.yearStartsIn; else data.yearStartsIn = yearStartsIn
    if (version !== undefined) data.version = version
    const filePath = join(dir, `f-${Math.random().toString(36).slice(2)}.pulse`)
    writeFileSync(filePath, JSON.stringify(data))
    return { filePath }
  }
  const OPTS = { lists: ['puppets', 'puppeteers'], applyWords: false, applyFeatures: false, sampleData: false }

  it('sets it in a new workspace, and Save my setup writes it back', () => {
    expect(previewStarter(file(10)).yearStart).toEqual({ file: 10, here: 1, willSet: true })
    expect(applyStarter(file(10), OPTS).yearStart).toBe(10)
    expect(yearSetting()).toBe('10')
    expect(exportWorkspaceStarter().yearStartsIn).toBe(10)
  })

  it('leaves it alone where there are lists already, or another month was chosen, and the dialog says so', () => {
    seedGrid(t.db, { columnTypes: ['text'], columnCount: 1, rowCount: 1 })
    expect(previewStarter(file(10)).yearStart).toEqual({ file: 10, here: 1, willSet: false })
    expect(applyStarter(file(10), OPTS).yearStart).toBeUndefined()
    expect(yearSetting()).toBeUndefined()
    expect(exportWorkspaceStarter().yearStartsIn).toBeUndefined()
  })

  it("isn't mentioned when it agrees or the file doesn't say, and an update never changes it", () => {
    setYear(7)
    expect(previewStarter(file(7)).yearStart).toBeUndefined()
    expect(previewStarter(file(undefined)).yearStart).toBeUndefined()
    t.db.prepare("DELETE FROM settings WHERE key = 'year_start'").run()
    applyStarter(file(undefined, 1), OPTS)
    applyStarterUpdate(loadStarter(file(4, 2)), { take: [] })
    expect(yearSetting()).toBeUndefined()
  })
})
