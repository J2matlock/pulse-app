/**
 * The second round of rules, summaries, calculations, reports and letters in
 * a template file (tests/fixtures/templates/second-round-rules.pulse): both
 * checkers pass it, it applies by name with no warnings, every value and
 * deadline comes out as the engine says, and "Save my setup as a template
 * file…" writes it all back by name.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'fs'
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
import { runReport, listReports } from '../src/main/report-builder'
import type { Column, GridRow } from '../src/shared/types'

const FIXTURE = join(__dirname, 'fixtures', 'templates', 'second-round-rules.pulse')
const ALL = { lists: ['subs', 'policies'], applyWords: false, applyFeatures: false, sampleData: true }

beforeEach(() => { testDb = createTestDb() })
afterEach(() => { cleanupTestDb(testDb) })

function crews(gridId: number) {
  const db = testDb.db
  const cols = db.prepare('SELECT * FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Column[]
  const rows = db.prepare(buildGridQuery(cols.map(c => c.id), false, [], [], gridWorkedOut(db, cols, gridId))).all(gridId) as GridRow[]
  const nameCol = cols.find(x => x.is_name_column === 1)!
  const find = (name: string) => rows.find(r => r.display_name === name || r[`col_${nameCol.id}`] === name)!
  const idOf = (name: string) => find(name).row_id
  const of = (name: string) => { const r = find(name); return Object.fromEntries(cols.map(c => [c.name, (r[`col_${c.id}`] as string | null) ?? null])) }
  return { cols, idOf, of }
}

describe('a template file with the second round', () => {
  it('passes both checkers', () => {
    expect(parseStarter(JSON.parse(readFileSync(FIXTURE, 'utf8'))).ok).toBe(true)
    const out = execFileSync('python3', ['-I', join(__dirname, '../scripts/starters/check_starter.py'), FIXTURE], { encoding: 'utf8' })
    expect(out).toContain('no errors')
  })

  it('applies with every name found, and the list, deadlines, letter and reports agree', () => {
    const res = applyStarter({ filePath: FIXTURE }, ALL)
    expect(res.warnings).toEqual([])
    const gridId = res.gridIds.subs!
    const c = crews(gridId)
    expect(c.of('Ace Roofing')).toMatchObject({ 'Policies held': '1', 'Checks in plan': '2', 'Last amount': '1100.00', 'Lessons taken': '2', 'Total owed': '120.00', 'Days past lease': '-20' })
    expect(c.of('Birch Plumbing')).toMatchObject({ 'Policies held': '0', 'Total owed': '25.00', 'Days past lease': null })

    const ace = c.idOf('Ace Roofing'), birch = c.idOf('Birch Plumbing')
    const dl = loadDeadlines({ gridId })
    const item = (row: number, col: string) => dl.find(d => d.row_id === row && d.column_name === col)
    // Due while empty: 14 days from Hired, then overdue; filled in, nothing
    expect(item(ace, 'Comp policy')).toMatchObject({ rule_kind: 'missing', state: 'overdue', daysUntil: -26 })
    expect(item(birch, 'Comp policy')).toBeUndefined()
    expect(item(birch, 'Policies held')).toMatchObject({ rule_kind: 'missing', state: 'overdue' })
    expect(item(ace, 'Policies held')).toBeUndefined()
    // 30 notice days (the record's own) before the lease end, only while Active and owing
    expect(item(ace, 'Notice')).toMatchObject({ rule_kind: 'relative', daysUntil: -10 })
    expect(item(birch, 'Notice')).toBeUndefined()
    // The record's own service interval
    expect(item(ace, 'Service')?.label).toBe('1,000 mi left')

    const letter = resolvePlaceholders('{{used:Package}} used, {{left:Package}} left, owed {{field:Total owed}}, last {{field:Last amount}}', ace, gridId)
    expect(letter.unknown).toEqual([])
    expect(letter.text).toBe('2 of 10 used, 8 left, owed $120.00, last $1,100.00')

    const reports = listReports(gridId)
    const run = (name: string) => runReport(gridId, reports.find(r => r.name === name)!.config)
    expect(run('Missing papers').matched).toBe(2)
    expect(run('Due soon or late').matched).toBeGreaterThanOrEqual(3)
    expect(run('Days past the lease').rows.map(r => r.g0)[0]).toBe('30 or less')

    const stage = JSON.parse((testDb.db.prepare("SELECT config FROM columns WHERE grid_id = ? AND name = 'Stage'").get(gridId) as { config: string }).config)
    expect(stage.stage.options.find((o: { value: string }) => o.value === 'Active').onEnter).toMatchObject({ restamp: true })
  })

  it('"Save my setup as a template file" writes it all back by name, and that file applies again', () => {
    applyStarter({ filePath: FIXTURE }, ALL)
    const saved = exportWorkspaceStarter()
    const list = saved.lists!.find(l => l.name === 'Crews')!
    const cfg = (name: string) => JSON.parse(list.columns.find(x => x.name === name)!.config ?? '{}')
    expect(cfg('Policies held').summary).toEqual({ link: 'Insurance', show: 'count', where: { column: 'Kind', op: 'is', values: ['Liability'] }, and: { column: 'State', op: 'is_not', values: ['Replaced'] } })
    expect(cfg('Last amount').summary).toEqual({ link: 'Insurance', show: 'last_value', column: 'Amount', by: 'Checked on' })
    expect(cfg('Lessons taken').summary).toEqual({ notes: { types: ['lesson'] }, show: 'count', within: { period: 'between', from: 'Plan start', to: 'Plan end' } })
    expect(cfg('Total owed').formula).toEqual({ text: '[Owed] + [Fee]', result: 'currency', decimals: 2, blank_zero: true })
    expect(cfg('Days past lease').formula.text).toBe('today - [Lease end]')
    const rule = (name: string) => list.alertRules!.find(r => r.name === name)!
    expect(JSON.parse(rule('Comp policy needed').rule_config!)).toEqual({ kind: 'missing', allowDays: 14, fromColumnId: { column: 'Hired' } })
    expect(JSON.parse(rule('Notice to give').rule_condition!).and).toEqual({ columnId: { column: 'Owed' }, op: 'gt', number: 0 })
    expect(JSON.parse(rule('Truck service').rule_config!).everyColumnId).toEqual({ column: 'Service every' })
    expect(list.stage!.options.find(o => o.value === 'Active')!.onEnter).toEqual({ stampColumn: 'Started on', restamp: true })
    const reports = saved.reports!
    expect(reports.find(r => r.name === 'Missing papers')!.config.anyOf).toHaveLength(2)
    expect(reports.find(r => r.name === 'Days past the lease')!.config.groupBy).toEqual([{ field: 'col:Days past lease', ranges: [30, 60] }])

    const dir = mkdtempSync(join(tmpdir(), 'pulse-second-'))
    try {
      const path = join(dir, 'again.pulse')
      writeFileSync(path, JSON.stringify(saved))
      testDb.db.close()
      testDb = createTestDb()
      const again = applyStarter({ filePath: path }, { lists: saved.lists!.map(l => l.key), applyWords: false, applyFeatures: false, sampleData: false })
      expect(again.warnings).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
