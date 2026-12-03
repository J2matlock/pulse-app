/**
 * "Save my setup as a template file…" writes the workspace's saved reports,
 * by column, link and list names, with the newer options (a typed number of
 * days, "any" filters, columns one link away, other lists' deadlines), pinned
 * state and summary and calculated columns; applying the saved file brings
 * them back the same. Fixture: tests/fixtures/templates/worked-out-columns.pulse.
 */
import { describe, it, expect, beforeEach, afterEach, vi, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp', getName: () => 'Pulse Test', getVersion: () => '0.0.0-test', on: () => {} },
  ipcMain: { handle: () => {}, on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: {}, shell: {},
  safeStorage: { isEncryptionAvailable: () => false },
}))

let testDb: TestDb
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => testDb.db, cachedStmt: (_k: string, sql: string) => testDb.db.prepare(sql) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { parseStarter } from '../src/shared/starters/schema'
import { applyStarter, exportWorkspaceStarter } from '../src/main/starters'
import { saveReport, listReports } from '../src/main/report-builder'

const FIXTURE = join(__dirname, 'fixtures', 'templates', 'worked-out-columns.pulse')
const LISTS = ['members', 'visits', 'charges', 'cards']

let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'pulse-save-reports-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { testDb = createTestDb() })
afterEach(() => { cleanupTestDb(testDb) })

const write = (data: unknown) => { const p = join(dir, `f-${Math.random().toString(36).slice(2)}.pulse`); writeFileSync(p, JSON.stringify(data)); return p }
const grid = (name: string) => (testDb.db.prepare('SELECT id FROM grids WHERE name = ? AND is_active = 1').get(name) as { id: number }).id
const col = (list: string, name: string) => (testDb.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(grid(list), name) as { id: number }).id
const report = (list: string, name: string) => listReports(grid(list)).find(r => r.name === name)
const pinned = () => JSON.parse((testDb.db.prepare("SELECT value FROM settings WHERE key = 'dashboard_reports'").get() as { value: string } | undefined)?.value ?? '[]') as number[]

/** The reports someone made, on the fixture's lists */
function makeReports(): void {
  saveReport({ name: 'Recent visits with their totals', gridId: grid('Visits'), config: {
    source: 'records', match: 'any',
    filters: [{ field: `col:${col('Visits', 'Visit')}`, operator: 'is_not_empty', value: '' }, { field: `lnk:${col('Visits', 'Member')}:${col('Members', 'Unpaid')}`, operator: 'gt', value: '0' }],
    dateRange: { field: `col:${col('Visits', 'Visit date')}`, preset: 'last_n_days', days: 45 },
    columns: [`col:${col('Visits', 'Visit')}`, `lnk:${col('Visits', 'Member')}:${col('Members', 'Visits this year')}`, `lnk:${col('Visits', 'Member')}:${col('Members', 'Bill')}`],
    sort: { field: `col:${col('Visits', 'Visit date')}`, dir: 'desc' },
    about: 'Visits in the last 45 days, with what each member has used and owes.',
  } })
  const all = saveReport({ name: 'Every deadline', gridId: grid('Members'), config: {
    source: 'deadlines', filters: [], groupBy: [{ field: 'dl:list' }], values: [{ fn: 'count' }], lists: [grid('Cards')],
  } })
  saveReport({ name: 'Bills by plan end', gridId: grid('Members'), config: {
    source: 'records', filters: [], groupBy: [{ field: `col:${col('Members', 'Plan ends')}`, bucket: 'month' }], values: [{ fn: 'sum', field: `col:${col('Members', 'Bill')}` }],
  } })
  testDb.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('dashboard_reports', ?)").run(JSON.stringify([all.id]))
}

describe('Save my setup: saved reports', () => {
  it('are written by names, with their options and pinned state, and come back the same in a fresh workspace', () => {
    applyStarter({ filePath: FIXTURE }, { lists: LISTS, applyWords: false, applyFeatures: false, sampleData: false })
    makeReports()

    const out = exportWorkspaceStarter()
    expect(parseStarter(out)).toMatchObject({ ok: true })
    const byName = new Map((out.reports ?? []).map(r => [r.name, r]))
    expect(byName.get('Recent visits with their totals')).toEqual({
      name: 'Recent visits with their totals', list: 'visits', description: 'Visits in the last 45 days, with what each member has used and owes.',
      config: expect.objectContaining({
        match: 'any',
        filters: [{ field: 'col:Visit', operator: 'is_not_empty', value: '' }, { field: 'lnk:Member:Unpaid', operator: 'gt', value: '0' }],
        dateRange: { field: 'col:Visit date', preset: 'last_n_days', days: 45 },
        columns: ['col:Visit', 'lnk:Member:Visits this year', 'lnk:Member:Bill'],
        sort: { field: 'col:Visit date', dir: 'desc' },
      }),
    })
    expect(byName.get('Every deadline')).toMatchObject({ list: 'members', pinned: true, config: { source: 'deadlines', lists: ['cards'] } })
    expect(byName.get('Bills by plan end')!.config).toMatchObject({ values: [{ fn: 'sum', field: 'col:Bill' }] })
    // The fixture's own report, on a summary column, travels too
    expect(byName.get('What members owe')!.config).toMatchObject({ values: [{ fn: 'sum', field: 'col:Unpaid' }] })
    const before = new Map([...byName.keys()].map(n => [n, out.reports!.find(r => r.name === n)!.config]))

    // A fresh workspace from the saved file has them, by its own ids, pinned where they were
    cleanupTestDb(testDb); testDb = createTestDb()
    const res = applyStarter({ filePath: write(out) }, { lists: LISTS, applyWords: false, applyFeatures: true, sampleData: false })
    expect(res.warnings).toEqual([])
    const visits = report('Visits', 'Recent visits with their totals')!
    expect(visits.config).toMatchObject({
      match: 'any', dateRange: { field: `col:${col('Visits', 'Visit date')}`, preset: 'last_n_days', days: 45 },
      columns: [`col:${col('Visits', 'Visit')}`, `lnk:${col('Visits', 'Member')}:${col('Members', 'Visits this year')}`, `lnk:${col('Visits', 'Member')}:${col('Members', 'Bill')}`],
      about: 'Visits in the last 45 days, with what each member has used and owes.',
    })
    const every = report('Members', 'Every deadline')!
    expect(every.config.lists).toEqual([grid('Cards')])
    expect(pinned()).toEqual([every.id])
    // Saved again, the second file says the same as the first
    const again = new Map((exportWorkspaceStarter().reports ?? []).map(r => [r.name, r.config]))
    for (const [name, cfg] of before) expect(again.get(name)).toEqual(cfg)
  })

  it("leaves out a report that uses a list the file doesn't carry, and keeps the rest", () => {
    applyStarter({ filePath: FIXTURE }, { lists: LISTS, applyWords: false, applyFeatures: false, sampleData: false })
    makeReports()
    // Cards goes to the Trash: the Members report keeps its own deadlines, Cards is dropped from its lists
    testDb.db.prepare("UPDATE grids SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(grid('Cards'))
    // A report reading a column of a list that isn't carried can't be added again, so it stays behind
    testDb.db.prepare('UPDATE report_definitions SET config = ? WHERE name = ?')
      .run(JSON.stringify({ source: 'records', filters: [], groupBy: [], values: [{ fn: 'count' }], columns: ['col:999999'] }), 'Bills by plan end')
    const out = exportWorkspaceStarter()
    const names = (out.reports ?? []).map(r => r.name)
    expect(names).not.toContain('Bills by plan end')
    expect(names).toContain('Recent visits with their totals')
    const every = out.reports!.find(r => r.name === 'Every deadline')!
    expect(every.config.lists).toBeUndefined()
  })
})
