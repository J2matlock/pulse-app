/**
 * "Export for your bookkeeper…": each destination against a golden file made
 * from the vendor's published column list (docs/bookkeeper-export-formats.md),
 * with dates, negatives, a refund, commas, quotes, accents and a leading "=";
 * what's left out; refusals; and saved matches, by id here and by name in files.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'

let t: TestDb
vi.mock('../src/main/database', () => ({ getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }))
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import {
  buildBookkeeperFile, bookkeeperBytes, bookkeeperOptions, guessMatch, listPresets, savePreset, deletePreset, portablePresets, applyPortablePresets,
} from '../src/main/bookkeeper-export'
import type { BookkeeperDestination, BookkeeperMatch, BookkeeperSpec } from '../src/shared/bookkeeper'

const today = new Date(2026, 2, 20, 12)
let g: { gridId: number; rowIds: number[]; columnIds: number[] }
const C: Record<string, number> = {}
const set = (rowId: number, columnId: number, value: string) => t.db.prepare('INSERT OR REPLACE INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, columnId, value)
const col = (id: number, name: string, type: string, config = '{}') => t.db.prepare('UPDATE columns SET name = ?, column_type = ?, config = ? WHERE id = ?').run(name, type, config, id)
const golden = (name: string) => readFileSync(join(__dirname, 'fixtures/bookkeeper', name))

// paid on, amount, from, for, receipt, category, due
const ROWS: Array<[string, string, string, string, string, string, string]> = [
  ['2026-03-02', '125.5', 'Zoë Château', 'Dues, March', 'R-001', 'Dues', '2026-03-31'],
  ['2026-03-05', '-20', "Blake O'Neil", 'Refund "guest pass"', 'R-002', 'Refunds', ''],
  ['2026-03-09', '$40.00', '', '=HYPERLINK("http://x")', 'R-003', 'Extras', '2026-04-08'],
  ['2026-03-12', '0', 'Casey', 'Nothing', 'R-004', 'Dues', ''],
  ['', '10', 'Dana', 'No date', 'R-005', 'Dues', ''],
  ['2026-02-20', '99', 'Eli', 'Last month', 'R-006', 'Dues', ''],
  ['2026-03-03', '5', 'Archived', 'Archived', 'R-007', 'Dues', ''],
  ['2026-03-03', '6', 'Trashed', 'Trashed', 'R-008', 'Dues', ''],
  ['2026-03-04', '7', 'Sample person', 'Sample', 'S-1', 'Dues', ''],
]

beforeEach(() => {
  t = createTestDb()
  g = seedGrid(t.db, { name: 'Payments', rowCount: ROWS.length, columnCount: 8 })
  ;['Name', 'Paid on', 'Amount', 'From', 'For', 'Receipt no.', 'Category', 'Due'].forEach((n, i) => { C[n] = g.columnIds[i]! })
  col(C.Name!, 'Name', 'text'); col(C['Paid on']!, 'Paid on', 'date'); col(C.Amount!, 'Amount', 'currency'); col(C.From!, 'From', 'text')
  col(C.For!, 'For', 'text'); col(C['Receipt no.']!, 'Receipt no.', 'text'); col(C.Category!, 'Category', 'dropdown', JSON.stringify({ options: ['Dues', 'Refunds', 'Extras'] }))
  col(C.Due!, 'Due', 'date')
  ROWS.forEach((r, i) => {
    const id = g.rowIds[i]!
    t.db.prepare('UPDATE rows SET display_name = ? WHERE id = ?').run(`Payment ${i + 1}`, id)
    const [date, amount, from, what, ref, cat, due] = r
    if (date) set(id, C['Paid on']!, date)
    set(id, C.Amount!, amount); if (from) set(id, C.From!, from); set(id, C.For!, what); set(id, C['Receipt no.']!, ref); set(id, C.Category!, cat)
    if (due) set(id, C.Due!, due)
  })
  t.db.prepare("UPDATE rows SET is_active = 0, archived_at = datetime('now') WHERE id = ?").run(g.rowIds[6])
  t.db.prepare("UPDATE rows SET deleted_at = datetime('now') WHERE id = ?").run(g.rowIds[7])
  t.db.prepare("INSERT INTO sample_rows (row_id, grid_id, fingerprint) VALUES (?, ?, 'x')").run(g.rowIds[8], g.gridId)
})
afterEach(() => cleanupTestDb(t))

const match: BookkeeperMatch = {}
const fullMatch = (): BookkeeperMatch => ({ date: C['Paid on'], amount: C.Amount, payee: C.From, description: C.For, reference: C['Receipt no.'], category: C.Category, due: C.Due })
const spec = (destination: BookkeeperDestination, m: BookkeeperMatch = fullMatch(), extra: Partial<BookkeeperSpec> = {}): BookkeeperSpec =>
  ({ destination, match: m, range: { preset: 'this_month' }, ...extra })
const build = (s: BookkeeperSpec) => buildBookkeeperFile(g.gridId, s, today)

describe('each destination matches its golden file', () => {
  it.each([
    ['qbo_bank_3', 'qbo-bank-3.csv'],
    ['qbo_bank_4', 'qbo-bank-4.csv'],
    ['qbo_invoices', 'qbo-invoices.csv'],
    ['plain', 'plain.csv'],
  ] as const)('%s', (destination, file) => {
    const out = build(spec(destination))
    expect(out.refusals).toEqual([])
    expect(bookkeeperBytes(out).equals(golden(file))).toBe(true)
  })

  it('leaves out zero, undated, archived, trashed and sample records, and negative charges on invoices', () => {
    expect(build(spec('qbo_bank_3')).skipped).toEqual({ noDate: 1, noAmount: 1, negative: 0, incomplete: 0 })
    expect(build(spec('qbo_invoices')).skipped).toEqual({ noDate: 1, noAmount: 1, negative: 1, incomplete: 1 })
    const withSample = build(spec('plain', fullMatch(), { includeSample: true }))
    expect(withSample.allRows.map(r => r[5])).toEqual(['R-001', 'S-1', 'R-002', 'R-003'])
  })

  it('writes dates in the workspace format for QuickBooks, and money in and out from two columns or one flipped', () => {
    t.db.prepare("INSERT INTO settings (key, value) VALUES ('date_format', 'eu')").run()
    expect(build(spec('qbo_bank_3')).allRows[0]![0]).toBe('02/03/2026')
    expect(build(spec('plain')).allRows[0]![0]).toBe('2026-03-02')
    const flipped = build(spec('qbo_bank_3', { ...fullMatch(), amountIsOut: true })).allRows.map(r => r[2])
    expect(flipped).toEqual(['-125.50', '20.00', '-40.00'])
    // Money in and out in two columns: in minus out
    col(C.Due!, 'Refunded', 'currency')
    set(g.rowIds[0]!, C.Due!, '25.5')
    const two = build(spec('plain', { date: C['Paid on'], moneyIn: C.Amount, moneyOut: C.Due })).allRows.map(r => r[3])
    expect(two).toEqual(['100.00', '-20.00', '40.00'])
  })

  it('covers the organization\'s year, chosen dates, or everything', () => {
    t.db.prepare("INSERT INTO settings (key, value) VALUES ('year_start', '3')").run()
    expect(build(spec('plain', fullMatch(), { range: { preset: 'this_year' } })).count).toBe(3)
    expect(build(spec('plain', fullMatch(), { range: { preset: 'last_year' } })).count).toBe(1)
    expect(build(spec('plain', fullMatch(), { range: { from: '2026-03-06', to: '2026-02-01' } })).count).toBe(3)
    expect(build(spec('plain', fullMatch(), { range: { all: true } })).count).toBe(4)
  })
})

describe('refusals in plain words', () => {
  it('says what\'s missing, and when the list can\'t supply it', () => {
    expect(build(spec('qbo_bank_3', match)).refusals[0]).toMatch(/Choose the column for “Date”/)
    expect(build(spec('qbo_invoices', { date: C['Paid on'], amount: C.Amount })).refusals).toEqual([
      expect.stringMatching(/Choose the column for “Reference or receipt number”/), expect.stringMatching(/Choose the column for “Who it was from or to”/),
    ])
    t.db.prepare("UPDATE columns SET column_type = 'date' WHERE id IN (?, ?, ?, ?, ?)").run(C.Name, C.From, C.For, C['Receipt no.'], C.Category)
    expect(build(spec('qbo_invoices', { date: C['Paid on'], amount: C.Amount })).refusals[0]).toMatch(/this list has no column that could be it/)
    expect(build(spec('plain', { date: C.Amount, amount: C.Amount })).refusals[0]).toMatch(/“Amount” can't be “Date”/)
    t.db.prepare('DELETE FROM columns WHERE id = ?').run(C.Due)
    expect(build(spec('qbo_invoices', { ...fullMatch() })).refusals.join(' ')).toMatch(/“Due date” is no longer in this list|no longer in this list/)
  })

  it('refuses more lines than QuickBooks takes', () => {
    const ins = t.db.prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, ?, datetime('now'), datetime('now'))")
    for (let i = 0; i < 1000; i++) {
      const id = Number(ins.run(g.gridId, 100 + i).lastInsertRowid)
      set(id, C['Paid on']!, '2026-03-15'); set(id, C.Amount!, '1')
    }
    expect(build(spec('qbo_bank_3')).refusals[0]).toMatch(/up to 1,000 lines/)
    expect(build(spec('plain')).refusals).toEqual([])
  })
})

describe('guesses and saved matches', () => {
  it('guesses from column types and names', () => {
    const o = bookkeeperOptions(g.gridId)
    expect(o.guesses.qbo_invoices).toMatchObject({ date: C['Paid on'], amount: C.Amount, reference: C['Receipt no.'], payee: C.From, description: C.For, due: C.Due })
    expect(o.guesses.plain.category).toBe(C.Category)
    expect(o.hasSample).toBe(true)
    expect(guessMatch([{ id: 1, name: 'Received', kind: 'money' }, { id: 2, name: 'Refunded', kind: 'money' }, { id: 3, name: 'When', kind: 'date' }], 'plain'))
      .toMatchObject({ date: 3, moneyIn: 1, moneyOut: 2 })
  })

  it('keeps presets per list by name, ignores stored junk, and carries them by column name', () => {
    savePreset(g.gridId, { name: 'Monthly', destination: 'qbo_bank_3', match: fullMatch(), range: { preset: 'last_month' } })
    savePreset(g.gridId, { name: 'monthly', destination: 'plain', match: fullMatch() })
    expect(listPresets(g.gridId).map(p => [p.name, p.destination])).toEqual([['monthly', 'plain']])
    expect(() => savePreset(g.gridId, { name: 'Bad', destination: 'plain', match: { date: 999999 } })).toThrow(/no longer in this list/)
    const file = portablePresets(t.db, g.gridId)
    expect(file).toEqual([{ name: 'monthly', destination: 'plain', columns: {
      date: 'Paid on', amount: 'Amount', payee: 'From', description: 'For', reference: 'Receipt no.', category: 'Category', due: 'Due',
    } }])
    deletePreset(g.gridId, 'MONTHLY')
    expect(listPresets(g.gridId)).toEqual([])
    // A file's preset arrives matched by name; one naming a missing column is left out with a warning
    expect(applyPortablePresets(t.db, g.gridId, [...file, { ...file[0]!, name: 'Other', columns: { date: 'Nope' } }])).toEqual([expect.stringMatching(/“Nope”/)])
    expect(listPresets(g.gridId)[0]!.match.reference).toBe(C['Receipt no.'])
    t.db.prepare("UPDATE settings SET value = '[{\"name\":1},{\"name\":\"Ok\",\"destination\":\"plain\",\"match\":{}}]' WHERE key = ?").run(`bookkeeper_presets:${g.gridId}`)
    expect(listPresets(g.gridId).map(p => p.name)).toEqual(['Ok'])
    t.db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('not json', `bookkeeper_presets:${g.gridId}`)
    expect(listPresets(g.gridId)).toEqual([])
  })
})

describe('with the rest of Pulse', () => {
  it('a list deleted for good takes its saved matches with it; the Trash and a restore keep them', async () => {
    const { trashList, restoreList, purgeList } = await import('../src/main/list-trash')
    savePreset(g.gridId, { name: 'Monthly', destination: 'plain', match: fullMatch() })
    const other = seedGrid(t.db, { name: 'Other', rowCount: 1, columnCount: 2, columnTypes: ['text', 'date'] })
    t.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(`bookkeeper_presets:${other.gridId}`, '[]')
    trashList(g.gridId)
    expect(listPresets(g.gridId).map(p => p.name)).toEqual(['Monthly'])
    restoreList(g.gridId)
    expect(listPresets(g.gridId).map(p => p.name)).toEqual(['Monthly'])
    trashList(g.gridId)
    expect(purgeList(g.gridId)).toBe(true)
    expect(t.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(`bookkeeper_presets:${g.gridId}`)).toBeUndefined()
    // Another list's matches stay
    expect(t.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(`bookkeeper_presets:${other.gridId}`)).toBeDefined()
  })

  it('reads amounts and dates from calculated and summary columns as the list works them out', async () => {
    const { parseFormula } = await import('../src/shared/formula')
    // Fee + Amount with a blank fee counting as 0, and the latest linked payment's date
    const fee = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Fee', 'currency', 20, '{}')").run(g.gridId).lastInsertRowid)
    const p = parseFormula('[Amount] + [Fee]', [{ id: C.Amount!, name: 'Amount', kind: 'number' }, { id: fee, name: 'Fee', kind: 'number' }])
    if (!p.ok) throw new Error(p.error)
    const total = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Total', 'formula', 21, ?)")
      .run(g.gridId, JSON.stringify({ formula: { expr: p.canonical, result: 'currency', decimals: 2, blank_zero: true } })).lastInsertRowid)
    const visits = seedGrid(t.db, { name: 'Visits', rowCount: 2, columnCount: 1, columnTypes: ['date'] })
    const lt = Number(t.db.prepare("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward) VALUES (?, ?, 'Payment', 'Visits')").run(visits.gridId, g.gridId).lastInsertRowid)
    const last = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Last visit', 'summary', 22, ?)")
      .run(g.gridId, JSON.stringify({ summary: { link_type_id: lt, direction: 'backward', show: 'latest', column_id: visits.columnIds[0] } })).lastInsertRowid)
    set(g.rowIds[0]!, fee, '4.5')
    set(visits.rowIds[0]!, visits.columnIds[0]!, '2026-03-10'); set(visits.rowIds[1]!, visits.columnIds[0]!, '2026-03-14')
    for (const v of visits.rowIds) t.db.prepare('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)').run(lt, v, g.rowIds[0])
    const opts = bookkeeperOptions(g.gridId)
    expect(opts.columns.find(c => c.id === total)?.kind).toBe('money')
    expect(opts.columns.find(c => c.id === last)?.kind).toBe('date')
    const file = buildBookkeeperFile(g.gridId, { destination: 'plain', match: { date: last, amount: total, description: C.For }, range: { all: true } }, today)
    // Only the first payment has a visit to date it; its total is 125.50 + 4.50
    expect(file.refusals).toEqual([])
    expect(file.allRows).toEqual([[expect.stringMatching(/2026|03/), 'Dues, March', '', '130.00', '', '']])
    expect(file.skipped.noDate).toBeGreaterThan(0)
    // A blank fee counts as 0: the second payment's total by date paid is its amount alone
    const byPaid = buildBookkeeperFile(g.gridId, { destination: 'plain', match: { date: C['Paid on'], amount: total, description: C.For }, range: { all: true } }, today)
    expect(byPaid.allRows.find(r => r[1] === 'Refund "guest pass"')?.[3]).toBe('-20.00')
  })
})
