/**
 * Template files carry a letter's table of linked records and "Export for
 * your bookkeeper…" matches by name: applied, written back by "Save my
 * setup…", checked, and updated by a newer version.
 * Fixture: tests/fixtures/templates/club-ledger.pulse (an invented club).
 */
import { describe, it, expect, beforeEach, afterEach, vi, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getName: () => 'Pulse Test', getVersion: () => '0.0.0-test', on: () => {} },
  ipcMain: { handle: () => {}, on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: {}, shell: {},
  safeStorage: { isEncryptionAvailable: () => false },
}))

let testDb: TestDb
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => testDb.db, cachedStmt: (_k: string, sql: string) => testDb.db.prepare(sql), openDatabase: () => {}, closeDatabase: () => {}, registerCloseHook: () => {}, resolveDatabasePath: () => '/tmp/test.db' }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { parseStarter } from '../src/shared/starters/schema'
import { starterFileTableProblem } from '../src/shared/starters/letterTables'
import { applyStarter, exportWorkspaceStarter, loadStarter } from '../src/main/starters'
import { planStarterUpdate, applyStarterUpdate } from '../src/main/starter-update'
import { listPresets, savePreset } from '../src/main/bookkeeper-export'
import { resolvePlaceholders } from '../src/main/placeholders'

const FIXTURE = join(__dirname, 'fixtures', 'templates', 'club-ledger.pulse')
const file = () => JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown> & { lists: Array<Record<string, unknown>>; documentTemplates: Array<{ name: string; content: string }> }

let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'pulse-bookkeeper-file-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { testDb = createTestDb() })
afterEach(() => { cleanupTestDb(testDb) })

const write = (data: unknown) => { const p = join(dir, `f-${Math.random().toString(36).slice(2)}.pulse`); writeFileSync(p, JSON.stringify(data)); return p }
const grid = (name: string) => (testDb.db.prepare('SELECT id FROM grids WHERE name = ? AND is_active = 1').get(name) as { id: number }).id
const col = (list: string, name: string) => (testDb.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(grid(list), name) as { id: number }).id
const apply = (path = FIXTURE, sampleData = true) => applyStarter({ filePath: path }, { lists: ['members', 'ledger'], applyWords: false, applyFeatures: false, sampleData })

describe('a template file with a statement letter and a bookkeeper export', () => {
  it('arrives matched by name, and the letter fills in its table', () => {
    const res = apply()
    expect(res.warnings).toEqual([])
    const [p] = listPresets(grid('Ledger'))
    expect(p).toMatchObject({ name: 'Payments for the treasurer', destination: 'qbo_bank_3', range: { preset: 'last_month' } })
    expect(p!.match).toEqual({ date: col('Ledger', 'Date'), amount: col('Ledger', 'Payment'), payee: col('Ledger', 'Member'), description: col('Ledger', 'Entry'), reference: col('Ledger', 'Receipt no.') })
    const juniper = (testDb.db.prepare("SELECT id FROM rows WHERE display_name = 'Juniper Ashdown'").get() as { id: number }).id
    const content = (testDb.db.prepare("SELECT content FROM letter_templates WHERE name = 'Club statement'").get() as { content: string }).content
    const r = resolvePlaceholders(content, juniper, grid('Club members'))
    expect(r.unknown).toEqual([])
    expect(r.tables![0]!.body.map(b => [b[1], b[4]])).toEqual([['Spring dues', '$45.00'], ['Dues paid', '$30.00'], ['Spool rental', '$38.00'], ['Spool refund', '$30.00']])
    expect(r.tables![0]!.lines).toEqual([{ label: 'Amount due', value: '$30.00' }])
  })

  it('"Save my setup…" writes both back by name, and the saved file opens and checks clean', () => {
    apply(FIXTURE, false)
    savePreset(grid('Ledger'), { name: 'Everything for the accountant', destination: 'plain', match: { date: col('Ledger', 'Date'), moneyIn: col('Ledger', 'Payment'), moneyOut: col('Ledger', 'Charge'), category: col('Ledger', 'Kind') } })
    const out = exportWorkspaceStarter()
    const ledger = out.lists!.find(l => l.name === 'Ledger')!
    expect(ledger.bookkeeperExports).toEqual([
      { name: 'Everything for the accountant', destination: 'plain', columns: { date: 'Date', moneyIn: 'Payment', moneyOut: 'Charge', category: 'Kind' } },
      { name: 'Payments for the treasurer', destination: 'qbo_bank_3', columns: { date: 'Date', amount: 'Payment', payee: 'Member', description: 'Entry', reference: 'Receipt no.' }, range: { preset: 'last_month' } },
    ])
    expect(out.documentTemplates!.find(d => d.name === 'Club statement')!.content).toContain('{{table: Entries | show Date, Entry, Charge, Payment')
    expect(parseStarter(JSON.parse(JSON.stringify(out))).ok).toBe(true)
    expect(starterFileTableProblem([out.lists!], out.documentTemplates!)).toBeNull()
  })

  it('a file whose export or table names a column it doesn\'t have is caught', () => {
    const bad = file()
    ;(bad.lists[1]!.bookkeeperExports as Array<{ columns: Record<string, string> }>)[0]!.columns.date = 'Paid on'
    expect(parseStarter(bad)).toMatchObject({ ok: false, error: expect.stringMatching(/names a column “Paid on”/) })
    const badLetter = file()
    badLetter.documentTemplates[0]!.content = '{{table: Entries | show Date, Colour}}'
    // Opening the file refuses it, in plain words naming the letter and why
    expect(parseStarter(badLetter)).toMatchObject({ ok: false, error: expect.stringMatching(/^This template file has a problem: the letter “Club statement” has a table that fits none of its lists\..*no column called “Colour”/) })
    const badLink = file()
    badLink.documentTemplates[0]!.content = '{{table: Payments made | show Date}}'
    expect(parseStarter(badLink)).toMatchObject({ ok: false, error: expect.stringMatching(/“Club statement” has a table that fits none/) })
  })

  it('a newer version changes a match you hadn\'t, and keeps one you had', () => {
    apply(FIXTURE, false)
    const v2 = file()
    v2.version = 2
    ;(v2.lists[1]!.bookkeeperExports as Array<Record<string, unknown>>)[0]!.destination = 'plain'
    const plan = planStarterUpdate(loadStarter({ filePath: write(v2) }))
    const line = plan.groups.flatMap(g => g.items).find(i => i.kind === 'list' && i.name === 'Ledger')
    expect(line).toMatchObject({ action: 'change', detail: 'Gets different files for your bookkeeper.' })
    applyStarterUpdate(loadStarter({ filePath: write(v2) }), { take: [] })
    expect(listPresets(grid('Ledger'))[0]!.destination).toBe('plain')
    // Yours changed since: kept
    savePreset(grid('Ledger'), { name: 'Payments for the treasurer', destination: 'qbo_bank_4', match: { date: col('Ledger', 'Date'), amount: col('Ledger', 'Payment') } })
    const v3 = { ...v2, version: 3 }
    ;(v3.lists[1]!.bookkeeperExports as Array<Record<string, unknown>>)[0]!.destination = 'qbo_invoices'
    const plan3 = planStarterUpdate(loadStarter({ filePath: write(v3) }))
    expect(plan3.groups.flatMap(g => g.items).find(i => i.kind === 'list' && i.name === 'Ledger')?.action).toBe('kept')
  })
})
