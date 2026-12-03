/**
 * Summary and calculated columns in template files (tests/fixtures/templates/worked-out-columns.pulse):
 * applied by name once the links exist, then read the same way by the grid, deadline rules,
 * a letter, a report and an export; "Save my setup" writes them back by name; a file that
 * names something it doesn't have is refused by the app and by check_starter.py.
 */
import { describe, it, expect, beforeEach, afterEach, vi, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'child_process'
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
import { buildGridQuery } from '../src/main/database'
import { gridWorkedOut } from '../src/main/worked-out'
import { loadDeadlines } from '../src/main/deadlines'
import { resolvePlaceholders } from '../src/main/placeholders'
import { runReport } from '../src/main/report-builder'
import { loadGridData, formatCellValue } from '../src/main/export-shared'
import { actsAs } from '../src/shared/workedOut'
import { localDateString } from '../src/shared/dates'
import { addDays } from '../src/shared/ymd'
import { readFileSync } from 'fs'
import type { Column, GridRow } from '../src/shared/types'

const FIXTURE = join(__dirname, 'fixtures', 'templates', 'worked-out-columns.pulse')
const file = () => JSON.parse(readFileSync(FIXTURE, 'utf8')) as { lists: Array<{ key: string; columns: Array<{ name: string; config?: string }> }> }
const ALL = { lists: ['members', 'visits', 'charges', 'cards'], applyWords: false, applyFeatures: false, sampleData: true }

let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'pulse-worked-out-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { testDb = createTestDb() })
afterEach(() => { cleanupTestDb(testDb) })

const write = (data: unknown) => { const p = join(dir, `f-${Math.random().toString(36).slice(2)}.pulse`); writeFileSync(p, JSON.stringify(data)); return p }

function members(gridId: number): { cols: Column[]; byName: (row: string) => Record<string, string | null> } {
  const db = testDb.db
  const cols = db.prepare('SELECT * FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Column[]
  const rows = db.prepare(buildGridQuery(cols.map(c => c.id), false, [], [], gridWorkedOut(db, cols, gridId))).all(gridId) as GridRow[]
  return {
    cols,
    byName: (name: string) => {
      const r = rows.find(x => x.display_name === name || cols.some(c => c.is_name_column && x[`col_${c.id}`] === name))!
      return Object.fromEntries(cols.map(c => [c.name, (r[`col_${c.id}`] as string | null) ?? null]))
    },
  }
}

describe('a template file with summary and calculated columns', () => {
  it('passes both checkers', () => {
    expect(parseStarter(file()).ok).toBe(true)
    const out = execFileSync('python3', ['-I', join(__dirname, '../scripts/starters/check_starter.py'), FIXTURE], { encoding: 'utf8' })
    expect(out).toContain('no errors')
  })

  it('applies with every name resolved, and the values follow everywhere they are read', () => {
    const res = applyStarter({ filePath: FIXTURE }, ALL)
    expect(res.warnings).toEqual([])
    const gridId = res.gridIds.members!
    const m = members(gridId)
    const today = localDateString()
    expect(m.byName('Ann')).toMatchObject({
      'Visits this year': '2', 'Visits left': '22', Unpaid: '40.00', 'Covered through': addDays(today, 20), Bill: '37.50', 'Days on plan': '365',
    })
    expect(m.byName('Ben')).toMatchObject({ 'Visits this year': '0', 'Visits left': '12', Unpaid: '0.00', 'Covered through': null, Bill: null, 'Days on plan': null })

    // Deadline rules: one on the summary date, a limited number counting from the summary
    const ann = (testDb.db.prepare("SELECT id FROM rows WHERE grid_id = ? AND display_name = 'Ann'").get(gridId) as { id: number }).id
    const dl = loadDeadlines({ gridId, includeDone: true })
    const covered = dl.find(d => d.row_id === ann && d.column_name === 'Covered through')!
    expect(covered).toMatchObject({ due: addDays(today, 20), worked_out: true, state: 'ok' })
    expect(dl.find(d => d.row_id === ann && d.column_name === 'Visit allowance')).toMatchObject({ label: '2 of 24 used' })

    // A letter, a report, an export
    const letter = resolvePlaceholders('{{name}}: unpaid {{field:Unpaid}}, {{field:Visits left}} left, bill {{field:Bill}}, covered through {{field:Covered through}}.', ann, gridId)
    expect(letter.unknown).toEqual([])
    expect(letter.text).toMatch(/^Ann: unpaid \$40\.00, 22 left, bill \$37\.50, covered through \w{3} \d{1,2}, \d{4}\.$/)
    const unpaid = m.cols.find(c => c.name === 'Unpaid')!
    const report = runReport(gridId, { source: 'records', filters: [{ field: `col:${unpaid.id}`, operator: 'gt', value: '0' }], groupBy: [], values: [{ fn: 'sum', field: `col:${unpaid.id}` }] })
    expect(report.matched).toBe(1)
    expect(Object.values(report.totals)).toContain(40)
    const { columns, rows } = loadGridData(gridId)
    const bill = columns.find(c => c.name === 'Bill')!
    const annRow = rows.find(r => r.row_id === ann)!
    expect(formatCellValue(annRow[`col_${bill.id}`] as string, actsAs(bill), 'us')).toBe('$37.50')
  })

  it('"Save my setup as a template file" writes them back by name, and the file applies again', () => {
    applyStarter({ filePath: FIXTURE }, ALL)
    const saved = exportWorkspaceStarter()
    const lists = saved.lists!
    const cfg = (list: string, col: string) => JSON.parse(lists.find(l => l.name === list)!.columns.find(c => c.name === col)!.config!) as Record<string, unknown>
    expect(cfg('Members', 'Covered through').summary).toEqual({ link: 'Cards', show: 'earliest', column: 'Expires', where: { column: 'Status', op: 'is', values: ['Active'] } })
    expect(cfg('Members', 'Visits this year').summary).toEqual({ link: 'Visits', show: 'count', within: { column: 'Visit date', period: 'this_year' } })
    expect(cfg('Members', 'Bill').formula).toEqual({ text: '([This reading] - [Last reading]) * [Rate]', result: 'currency', decimals: 2 })
    expect(parseStarter(saved).ok).toBe(true)
    // Into a fresh workspace: the same values come out
    cleanupTestDb(testDb)
    testDb = createTestDb()
    const again = applyStarter({ filePath: write(saved) }, { ...ALL, sampleData: false })
    expect(again.warnings).toEqual([])
    const cols = testDb.db.prepare("SELECT name, config FROM columns WHERE grid_id = ? AND column_type IN ('summary', 'formula')").all(again.gridIds[lists[0]!.key]!) as Array<{ name: string; config: string }>
    expect(cols.map(c => [c.name, Object.keys(JSON.parse(c.config)).filter(k => k === 'summary' || k === 'formula')])).toEqual([
      ['Visits this year', ['summary']], ['Visits left', ['formula']], ['Unpaid', ['summary']], ['Covered through', ['summary']], ['Bill', ['formula']], ['Days on plan', ['formula']],
    ])
  })

  it('a file naming a link or column it does not have is refused, by the app and by check_starter.py', () => {
    const bad = file()
    const unpaid = bad.lists[0]!.columns.find(c => c.name === 'Unpaid')!
    unpaid.config = JSON.stringify({ summary: { link: 'Charges', show: 'total', column: 'Price' } })
    expect(parseStarter(bad)).toEqual({ ok: false, error: 'This template file has a problem: “Unpaid” on Members uses a column “Price” that Charges doesn\'t have.' })
    const bill = file()
    bill.lists[0]!.columns.find(c => c.name === 'Bill')!.config = JSON.stringify({ formula: { text: '[This reading] * [Price]', result: 'number', decimals: 0 } })
    expect(parseStarter(bill)).toEqual({ ok: false, error: 'This template file has a problem: “Bill” on Members: We don\'t know a column called “Price”.' })
    let out = ''
    try { execFileSync('python3', ['-I', join(__dirname, '../scripts/starters/check_starter.py'), write(bill)], { encoding: 'utf8' }) } catch (err) { out = String((err as { stdout?: string }).stdout) }
    expect(out).toContain('formula names "Price"')
  })

  it('a form in a file shows a summary or calculation, never requires it, and never passes an answer into one', () => {
    const data = file() as unknown as { lists: Array<{ key: string; forms?: unknown[] }> }
    data.lists.find(l => l.key === 'members')!.forms = [{ name: 'Check in', fields: [{ kind: 'column', column: 'Name' }, { kind: 'column', column: 'Bill', required: true }] }]
    data.lists.find(l => l.key === 'charges')!.forms = [{ name: 'Take a payment', fields: [
      { kind: 'column', column: 'Charge' }, { kind: 'column', column: 'Member' },
      { kind: 'column', column: 'Amount', also: { link: 'Member', column: 'Unpaid', how: 'add' } },
    ] }]
    let out = ''
    try { execFileSync('python3', ['-I', join(__dirname, '../scripts/starters/check_starter.py'), write(data)], { encoding: 'utf8' }) } catch (err) { out = String((err as { stdout?: string }).stdout) }
    expect(out).toContain('"Bill" is worked out by Pulse, so the form only shows it')
    expect(out).toContain('"Unpaid" is worked out by Pulse, so a form can\'t update it')
    // The app still adds both forms, the worked-out question shown only, and says what it left out
    const res = applyStarter({ filePath: write(data) }, ALL)
    expect(res.warnings).toEqual([expect.stringMatching(/^The form "Take a payment" in Charges won't also update "Unpaid": .*can't update it\.$/)])
    const forms = testDb.db.prepare('SELECT name, fields FROM forms ORDER BY name').all() as Array<{ name: string; fields: string }>
    expect(forms.map(f => f.name)).toEqual(['Check in', 'Take a payment'])
    const bill = (JSON.parse(forms[0]!.fields) as Array<{ required?: boolean; columnId?: number }>)[1]!
    expect(bill.required).toBeUndefined()
    expect((JSON.parse(forms[1]!.fields) as Array<{ also?: unknown }>).some(f => f.also)).toBe(false)
  })

  it('a summary of a link the file does not carry arrives needing to be set up, with a warning', () => {
    const lonely = file()
    const data = { ...lonely, lists: [lonely.lists[0]!] }
    for (const c of data.lists[0]!.columns) {
      if (c.config?.includes('"link"')) c.config = JSON.stringify({ summary: {} })
    }
    // Settings that can't be read are refused; with none at all, the column comes in to be set up
    expect(parseStarter(data).ok).toBe(false)
    for (const c of data.lists[0]!.columns) if (c.config?.includes('"summary"')) c.config = '{}'
    expect(parseStarter(data).ok).toBe(true)
    const res = applyStarter({ filePath: write(data) }, { ...ALL, lists: ['members'], sampleData: false })
    expect(res.warnings.filter(w => w.includes('needs setting up again'))).toHaveLength(3)
  })
})
