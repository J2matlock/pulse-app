/**
 * "Save my setup" → apply on another install → "Save my setup" again: the
 * two files say the same thing, and what was applied points at the right
 * columns by name. Built from the made-up library fixture.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

let testDb: TestDb
vi.mock('electron', () => ({ app: { getPath: () => tmpdir(), isPackaged: false, getVersion: () => '0.0.0' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => testDb.db, cachedStmt: (_k: string, sql: string) => testDb.db.prepare(sql) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { applyStarter, exportWorkspaceStarter } from '../src/main/starters'
import { saveReport, listReports } from '../src/main/report-builder'
import { listForms } from '../src/main/forms'
import { parseStarter, type Starter } from '../src/shared/starters/schema'
import { templateSource } from './templateFixtures'

let dir: string
beforeEach(() => { testDb = createTestDb(); dir = mkdtempSync(join(tmpdir(), 'pulse-round-trip-')) })
afterEach(() => { cleanupTestDb(testDb); rmSync(dir, { recursive: true, force: true }) })

const fileSource = (data: unknown) => { const filePath = join(dir, `s-${Math.random().toString(36).slice(2)}.pulse`); writeFileSync(filePath, JSON.stringify(data)); return { filePath } }
const gridId = (name: string) => (testDb.db.prepare('SELECT id FROM grids WHERE name = ?').get(name) as { id: number }).id
const colId = (grid: string, name: string) => (testDb.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(gridId(grid), name) as { id: number }).id
const colName = (id: number) => (testDb.db.prepare('SELECT name FROM columns WHERE id = ?').get(id) as { name: string } | undefined)?.name

const all = (s: Starter) => ({ lists: s.lists!.map(l => l.key), applyWords: true, applyFeatures: true, sampleData: false })
/** What may differ between two saves of the same setup: the date it was saved on */
const comparable = (s: Starter) => ({ ...s, description: '' })

/** The library fixture applied, plus a report whose "…and any of these" names two columns */
function libraryWorkspace(): void {
  const res = applyStarter(templateSource('library'), { lists: ['books', 'members', 'desk-log'], applyWords: true, applyFeatures: true, sampleData: false })
  expect(res.warnings).toEqual([])
  saveReport({ name: 'Missing details', gridId: gridId('Members'), config: {
    source: 'records', filters: [{ field: `col:${colId('Members', 'Membership')}`, operator: 'is_not_empty', value: '' }],
    groupBy: [], values: [{ fn: 'count' }], columns: [`col:${colId('Members', 'Name')}`],
    anyOf: [{ field: `col:${colId('Members', 'Phone')}`, operator: 'is_empty', value: '' }, { field: `col:${colId('Members', 'Email')}`, operator: 'is_empty', value: '' }],
  } })
}

describe('a setup saved, applied elsewhere and saved again', () => {
  it('comes out the same, and points at the same columns by name', () => {
    libraryWorkspace()
    const first = exportWorkspaceStarter()
    expect(parseStarter(first)).toMatchObject({ ok: true })

    // Every report's column references are names, never this database's ids
    const missing = first.reports!.find(r => r.name === 'Missing details')!
    expect(missing.config).toMatchObject({
      filters: [{ field: 'col:Membership' }], columns: ['col:Name'],
      anyOf: [{ field: 'col:Phone', operator: 'is_empty' }, { field: 'col:Email', operator: 'is_empty' }],
    })
    expect(JSON.stringify(first.reports)).not.toMatch(/"(col|lnk):\d/)

    // Another install
    cleanupTestDb(testDb); testDb = createTestDb()
    const res = applyStarter(fileSource(first), all(first))
    expect(res.warnings).toEqual([])
    const second = exportWorkspaceStarter()
    expect(comparable(second)).toEqual(comparable(first))

    // Reports by name
    const applied = listReports(gridId('Members')).find(r => r.name === 'Missing details')!
    const cfg = applied.config as { anyOf: Array<{ field: string }>; filters: Array<{ field: string }> }
    expect(cfg.anyOf.map(f => colName(Number(f.field.slice(4))))).toEqual(['Phone', 'Email'])
    expect(cfg.filters.map(f => colName(Number(f.field.slice(4))))).toEqual(['Membership'])

    // Forms: their questions and "also" targets
    const [form] = listForms(gridId('Desk log'))
    const asked = form!.fields.flatMap(f => f.kind === 'column' ? [colName(f.columnId)] : [])
    expect(asked).toContain('Book')
    const alsoTargets = form!.fields.flatMap(f => f.kind === 'column' && f.also ? [`${colName(f.also.linkColumnId)} → ${colName(f.also.columnId)}`] : [])
    expect(alsoTargets).toEqual(['Book → Due back', 'Book → Fines owed', 'Book → Shelf'])

    // Rules: each deadline column carries its rule, by name
    const ruled = testDb.db.prepare(`SELECT c.name AS col, r.name AS rule FROM columns c JOIN alert_rules r ON r.id = json_extract(c.config, '$.alert_rule_id')
      WHERE c.grid_id = ? ORDER BY c.position`).all(gridId('Members')) as Array<{ col: string; rule: string }>
    expect(ruled.length).toBeGreaterThan(0)
    const firstRuled = first.lists!.find(l => l.name === 'Members')!.columns
      .flatMap(c => { try { const n = (JSON.parse(c.config ?? '{}') as { alert_rule_name?: string }).alert_rule_name; return n ? [{ col: c.name, rule: n }] : [] } catch { return [] } })
    expect(ruled).toEqual(firstRuled)

    // Links: same labels between the same lists
    expect(first.lists!.some(l => l.links?.length)).toBe(true)
    const links = testDb.db.prepare('SELECT f.name AS from_list, t.name AS to_list, label_forward, label_backward FROM link_types lt JOIN grids f ON f.id = lt.from_grid_id JOIN grids t ON t.id = lt.to_grid_id ORDER BY lt.id').all()
    expect(links).toEqual(first.lists!.flatMap(l => (l.links ?? []).map(k => ({
      from_list: l.name, to_list: first.lists!.find(x => x.key === k.to)!.name, label_forward: k.label_forward, label_backward: k.label_backward,
    }))))
  })
})

describe('a report in a template file', () => {
  const file = (report: Record<string, unknown>, extraColumn?: string) => ({
    pulse_template: '2.0', type: 'workspace', id: 'shop', name: 'Shop', description: 'Members', icon: 'users',
    lists: [{ key: 'members', name: 'Members', kind: 'person', columns: [
      { name: 'Name', column_type: 'text', position: 0, is_name_column: 1 },
      { name: 'Phone', column_type: 'phone', position: 1 },
      ...(extraColumn ? [{ name: extraColumn, column_type: 'number', position: 2 }] : []),
    ] }],
    reports: [{ name: 'Check', list: 'members', config: { source: 'records', filters: [], groupBy: [], values: [{ fn: 'count' }], ...report } }],
  })
  const opts = { lists: ['members'], applyWords: false, applyFeatures: false, sampleData: false }

  it('that holds a number from another computer is refused with a warning, not pointed at whatever column has that id here', () => {
    const res = applyStarter(fileSource(file({ anyOf: [{ field: 'col:2', operator: 'is_empty', value: '' }] })), opts)
    expect(res.warnings).toEqual(['The report "Check" wasn\'t added. It names a column "2" that isn\'t in the list.'])
    expect(listReports(res.gridIds.members!).map(r => r.name)).not.toContain('Check')
  })

  it('finds a column whose name is a number by its name', () => {
    const res = applyStarter(fileSource(file({ anyOf: [{ field: 'col:2024', operator: 'is_empty', value: '' }] }, '2024')), opts)
    expect(res.warnings).toEqual([])
    const r = listReports(res.gridIds.members!).find(x => x.name === 'Check')!
    expect((r.config as { anyOf: Array<{ field: string }> }).anyOf.map(f => colName(Number(f.field.slice(4))))).toEqual(['2024'])
  })

  it('leaves what a filter compares against alone', () => {
    const res = applyStarter(fileSource(file({ filters: [{ field: 'col:Phone', operator: 'contains', value: 'col:Name' }] })), opts)
    expect(res.warnings).toEqual([])
    const r = listReports(res.gridIds.members!).find(x => x.name === 'Check')!
    expect((r.config as { filters: Array<{ value: string }> }).filters[0]!.value).toBe('col:Name')
  })
})
