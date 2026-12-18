/**
 * Worked-out columns (summary of linked records, calculated): the SQL in
 * src/main/worked-out.ts, read through the one grid query, getRow and exports.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

let t: TestDb
vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }
})

import { buildGridQuery } from '../src/main/database'
import { numberSql, dateSql, workedOutSelects, workedOutCycle, WorkedOutBuilder, gridWorkedOut } from '../src/main/worked-out'
import { parseNumberCell } from '../src/shared/numbers'
import { evaluateFormula, parseFormula, type FormulaColumn } from '../src/shared/formula'
import { localDateString } from '../src/shared/dates'
import type { Column, GridRow } from '../src/shared/types'

const ins = (sql: string, ...args: unknown[]) => Number(t.db.prepare(sql).run(...args).lastInsertRowid)
const grid = (name: string) => ins("INSERT INTO grids (name, created_at, updated_at) VALUES (?, datetime('now'), datetime('now'))", name)
let pos = 0
const col = (gridId: number, name: string, type: string, config: unknown = {}) =>
  ins("INSERT INTO columns (grid_id, name, column_type, position, config, created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))", gridId, name, type, pos++, JSON.stringify(config))
const row = (gridId: number, name = '') => ins("INSERT INTO rows (grid_id, position, display_name, created_at, updated_at) VALUES (?, 0, ?, datetime('now'), datetime('now'))", gridId, name)
const set = (rowId: number, colId: number, value: string | null) =>
  t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?) ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value').run(rowId, colId, value)
const setConfig = (colId: number, config: unknown) => t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify(config), colId)

function load(gridId: number, archived = false): Map<number, GridRow> {
  const cols = t.db.prepare('SELECT * FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Column[]
  const rows = t.db.prepare(buildGridQuery(cols.map(c => c.id), archived, [], [], gridWorkedOut(t.db, cols, gridId))).all(gridId) as GridRow[]
  return new Map(rows.map(r => [r.row_id, r]))
}
const val = (gridId: number, rowId: number, colId: number) => load(gridId).get(rowId)?.[`col_${colId}`] ?? null

beforeEach(() => { t = createTestDb(); pos = 0 })
afterEach(() => cleanupTestDb(t))

describe('reading numbers and dates in SQL', () => {
  it('reads a number cell the way parseNumberCell does', () => {
    const samples = ['12', '-3.5', '$1,234.50', ' 12 000 ', '+7', '.5', '5.', '1e3', '', 'TBD', '$', '-', '.', 'abc', '12abc', '1.5e-2', '0', '-0']
    samples.push('1-2', '4.2.3', '1e309', '-.e3', '1e3e4', '1e-1.5', '+2e+2', '001', '1\u202f250.2', '3\n')
    for (const s of samples) {
      const got = (t.db.prepare(`SELECT ${numberSql('?')} AS n`).get(s) as { n: number | null }).n
      expect(got, s).toBe(parseNumberCell(s))
    }
  })

  it('reads a date cell as YYYY-MM-DD, and anything else as nothing', () => {
    const get = (s: string | null) => (t.db.prepare(`SELECT ${dateSql('?')} AS d`).get(s) as { d: string | null }).d
    expect(get('2026-03-04')).toBe('2026-03-04')
    expect(get('2026-03-04T10:00:00')).toBe('2026-03-04')
    expect(get('2024-02-29')).toBe('2024-02-29')
    for (const d of ['2026-02-29', '2026-13-05', '2026-04-31', '0026-05-01']) expect(get(d), d).toBeNull()
    expect(get('TBD')).toBeNull()
    expect(get('')).toBeNull()
    expect(get(null)).toBeNull()
  })
})

describe('summary of linked records', () => {
  let subs: number, policies: number, link: number
  let expires: number, status: number, amount: number, paid: number
  let acme: number, bolt: number, none: number

  beforeEach(() => {
    subs = grid('Subs'); policies = grid('Policies')
    col(subs, 'Name', 'text')
    expires = col(policies, 'Expires', 'date')
    status = col(policies, 'Status', 'dropdown', { options: ['Active', 'Lapsed'] })
    amount = col(policies, 'Amount', 'currency')
    paid = col(policies, 'Paid', 'checkbox')
    link = ins("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward, cardinality) VALUES (?, ?, 'Sub', 'Policies', 'many_to_one')", policies, subs)
    acme = row(subs, 'Acme'); bolt = row(subs, 'Bolt'); none = row(subs, 'None')
    const p = (sub: number, exp: string | null, st: string, amt: string | null, isPaid: boolean) => {
      const r = row(policies)
      if (exp) set(r, expires, exp)
      set(r, status, st)
      if (amt !== null) set(r, amount, amt)
      set(r, paid, isPaid ? 'true' : 'false')
      ins('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)', link, r, sub)
      return r
    }
    p(acme, '2027-01-31', 'Active', '100', false)
    p(acme, '2026-12-01', 'Active', '$1,250.50', true)
    p(acme, '2026-06-30', 'Lapsed', '40', false)
    p(bolt, null, 'Active', 'TBD', false)
  })

  const summary = (cfg: Record<string, unknown>) => col(subs, `S${pos}`, 'summary', { summary: { link_type_id: link, direction: 'backward', ...cfg } })

  it('counts linked records, 0 when there are none', () => {
    const c = summary({ show: 'count' })
    expect(val(subs, acme, c)).toBe('3')
    expect(val(subs, bolt, c)).toBe('1')
    expect(val(subs, none, c)).toBe('0')
  })

  it('totals a money column as money, skipping blanks and words', () => {
    const c = summary({ show: 'total', column_id: amount, money: true })
    expect(val(subs, acme, c)).toBe('1390.50')
    expect(val(subs, bolt, c)).toBe('0.00')
    expect(val(subs, none, c)).toBe('0.00')
  })

  it('ignores malformed amounts and impossible dates in linked totals and earliest dates', () => {
    const bad = row(policies)
    set(bad, expires, '2026-02-31')
    set(bad, amount, '50-100')
    ins('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)', link, bad, acme)
    expect(val(subs, acme, summary({ show: 'earliest', column_id: expires }))).toBe('2026-06-30')
    expect(val(subs, acme, summary({ show: 'total', column_id: amount, money: true }))).toBe('1390.50')
  })

  it('shows the earliest and the latest date, only of those that match', () => {
    const earliest = summary({ show: 'earliest', column_id: expires, where: { column_id: status, op: 'is', values: ['active'] } })
    const latest = summary({ show: 'latest', column_id: expires })
    expect(val(subs, acme, earliest)).toBe('2026-12-01')
    expect(val(subs, acme, latest)).toBe('2027-01-31')
    expect(val(subs, bolt, earliest)).toBeNull()
    expect(val(subs, none, latest)).toBeNull()
  })

  it('counts only those whose checkbox is (not) ticked, or whose dropdown is not one of', () => {
    const unpaid = summary({ show: 'total', column_id: amount, money: true, where: { column_id: paid, op: 'is_not', values: ['true'] } })
    const notLapsed = summary({ show: 'count', where: { column_id: status, op: 'is_not', values: ['Lapsed'] } })
    expect(val(subs, acme, unpaid)).toBe('140.00')
    expect(val(subs, acme, notLapsed)).toBe('2')
  })

  it('counts only dates in a period worked out from today', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-15T12:00:00Z'))
    try {
      const r = row(policies)
      set(r, expires, localDateString())
      ins('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)', link, r, none)
      const recent = summary({ show: 'count', within: { column_id: expires, period: 'last_days', days: 7 } })
      const year = summary({ show: 'count', within: { column_id: expires, period: 'this_year' } })
      expect(val(subs, none, recent)).toBe('1')
      expect(val(subs, none, year)).toBe('1')
      expect(val(subs, acme, recent)).toBe('0')
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves out archived and trashed linked records, and records of a list in the Trash', () => {
    const c = summary({ show: 'count' })
    const [first, second] = (t.db.prepare('SELECT from_row_id AS id FROM record_links WHERE to_row_id = ? ORDER BY id').all(acme) as Array<{ id: number }>).map(r => r.id)
    t.db.prepare("UPDATE rows SET is_active = 0, archived_at = datetime('now') WHERE id = ?").run(first)
    expect(val(subs, acme, c)).toBe('2')
    t.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(second)
    expect(val(subs, acme, c)).toBe('1')
    t.db.prepare('UPDATE grids SET is_active = 0 WHERE id = ?').run(policies)
    expect(val(subs, acme, c)).toBe('0')
  })

  it('shows nothing, never an error, when its link or columns are gone', () => {
    const c = summary({ show: 'total', column_id: amount, money: true })
    t.db.prepare('DELETE FROM columns WHERE id = ?').run(amount)
    expect(val(subs, acme, c)).toBeNull()
    const d = summary({ show: 'count' })
    t.db.prepare('DELETE FROM link_types WHERE id = ?').run(link)
    expect(val(subs, acme, d)).toBeNull()
    setConfig(d, { summary: 'nonsense' })
    expect(val(subs, acme, d)).toBeNull()
    t.db.prepare("UPDATE columns SET config = '{oops' WHERE id = ?").run(d)
    expect(val(subs, acme, d)).toBeNull()
  })

  it('refuses a link that belongs to other lists', () => {
    const other = grid('Other')
    const c = col(other, 'Wrong', 'summary', { summary: { link_type_id: link, direction: 'backward', show: 'count' } })
    const r = row(other)
    expect(val(other, r, c)).toBeNull()
  })

  it('gives the same value outside the pivot query (as the deadline loader reads it)', () => {
    const c = summary({ show: 'earliest', column_id: expires })
    const meta = t.db.prepare('SELECT id, grid_id, name, column_type, config FROM columns WHERE id = ?').get(c) as { id: number; grid_id: number; name: string; column_type: string; config: string }
    const sql = new WorkedOutBuilder(t.db, localDateString(), false).value(meta)
    expect((t.db.prepare(`SELECT ${sql} AS v FROM rows r WHERE r.id = ?`).get(acme) as { v: string }).v).toBe('2026-06-30')
  })
})

describe('calculated columns', () => {
  let g: number, reading: number, last: number, rate: number, inDate: number, outDate: number, phone: number
  let a: number
  const formula = (expr: string, result: 'number' | 'currency' = 'number', decimals = 2) => {
    const cols = t.db.prepare('SELECT id, name, column_type FROM columns WHERE grid_id = ?').all(g) as Array<{ id: number; name: string; column_type: string }>
    const fc: FormulaColumn[] = cols.map(c => ({ id: c.id, name: c.name, kind: c.column_type === 'date' ? 'date' : ['number', 'currency', 'formula', 'summary'].includes(c.column_type) ? 'number' : null }))
    const p = parseFormula(expr, fc)
    if (!p.ok) throw new Error(p.error)
    return col(g, `F${pos}`, 'formula', { formula: { expr: p.canonical, result, decimals } })
  }

  beforeEach(() => {
    g = grid('Sites')
    reading = col(g, 'Reading', 'number'); last = col(g, 'Last reading', 'number'); rate = col(g, 'Rate', 'currency')
    inDate = col(g, 'Check in', 'date'); outDate = col(g, 'Check out', 'date'); phone = col(g, 'Phone', 'phone')
    a = row(g)
    set(a, reading, '1,250'); set(a, last, '1000'); set(a, rate, '$0.15')
    set(a, inDate, '2026-03-01'); set(a, outDate, '2026-03-15')
    void phone
  })

  it('works out arithmetic with the usual order and brackets, as money', () => {
    const bill = formula('(Reading - Last reading) × Rate', 'currency')
    expect(val(g, a, bill)).toBe('37.50')
    const plain = formula('Reading - Last reading * 2', 'number', 0)
    expect(val(g, a, plain)).toBe('-750')
  })

  it('divides as decimals, and shows nothing for a division by zero or a blank input', () => {
    const half = formula('Reading / 4', 'number', 1)
    expect(val(g, a, half)).toBe('312.5')
    set(a, last, '0')
    const byZero = formula('Reading / Last reading')
    expect(val(g, a, byZero)).toBeNull()
    set(a, reading, null)
    expect(val(g, a, half)).toBeNull()
  })

  it('takes one date from another for the days between', () => {
    const nights = formula('Check out - Check in', 'number', 0)
    expect(val(g, a, nights)).toBe('14')
    set(a, inDate, '2026-02-31')
    expect(val(g, a, nights)).toBeNull()
    set(a, reading, '1250.2.3')
    expect(val(g, a, formula('Reading * Rate'))).toBeNull()
  })

  it('reads a Deadline column as the date it holds, and a date difference in brackets after a number', () => {
    const billed = col(g, 'Billed on', 'deadline', { alert_rule_id: 1 })
    set(a, billed, '2026-03-11')
    const fc: FormulaColumn[] = [{ id: billed, name: 'Billed on', kind: 'date' }, { id: inDate, name: 'Check in', kind: 'date' }, { id: rate, name: 'Rate', kind: 'number' }]
    const make = (expr: string) => {
      const p = parseFormula(expr, fc)
      if (!p.ok) throw new Error(p.error)
      return col(g, `F${pos}`, 'formula', { formula: { expr: p.canonical, result: 'number', decimals: 2 } })
    }
    expect(val(g, a, make('Billed on - Check in'))).toBe('10.00')
    expect(val(g, a, make('Rate + (Billed on - Check in)'))).toBe('10.15')
    set(a, billed, null)
    expect(val(g, a, make('Billed on - Check in'))).toBeNull()
  })

  it('uses another calculated column, and shows nothing when its input column was deleted', () => {
    const used = formula('Reading - Last reading', 'number', 0)
    const bill = formula(`[F${pos - 1}] * Rate`, 'currency')
    expect(val(g, a, bill)).toBe('37.50')
    t.db.prepare('DELETE FROM columns WHERE id = ?').run(last)
    expect(val(g, a, used)).toBeNull()
    expect(val(g, a, bill)).toBeNull()
  })

  it('never loops on stored settings that use each other', () => {
    const x = col(g, 'X', 'formula', { formula: { expr: '[#999999] + 1', result: 'number', decimals: 0 } })
    const y = col(g, 'Y', 'formula', { formula: { expr: `[#${x}] + 1`, result: 'number', decimals: 0 } })
    setConfig(x, { formula: { expr: `[#${y}] + 1`, result: 'number', decimals: 0 } })
    expect(val(g, a, x)).toBeNull()
    expect(val(g, a, y)).toBeNull()
  })

  it('agrees with the in-memory evaluator', () => {
    const exprs = ['Reading + Last reading', '-(Reading - 3) / 7', 'Rate * 100 - Reading / 3', '((Reading))', '2 + 3 * 4 - 10 / 4']
    const nums: Record<number, number> = { [reading]: 1250, [last]: 1000, [rate]: 0.15 }
    for (const e of exprs) {
      const id = formula(e, 'number', 4)
      const p = parseFormula(e, [reading, last, rate].map(i => ({ id: i, name: i === reading ? 'Reading' : i === last ? 'Last reading' : 'Rate', kind: 'number' as const })))
      if (!p.ok) throw new Error(p.error)
      const js = evaluateFormula(p.ast, i => nums[i] ?? null)
      expect(Number(val(g, a, id)), e).toBeCloseTo(js!, 4)
    }
  })

  it('refuses a circle of columns when one is set up', () => {
    const x = col(g, 'X', 'formula', { formula: { expr: `[#${reading}] + 1`, result: 'number', decimals: 0 } })
    const y = col(g, 'Y', 'formula', { formula: { expr: `[#${x}] + 1`, result: 'number', decimals: 0 } })
    expect(workedOutCycle(t.db, x, { column_type: 'formula', config: JSON.stringify({ formula: { expr: `[#${y}] * 2`, result: 'number', decimals: 0 } }) })).toEqual(['X', 'Y'])
    expect(workedOutCycle(t.db, x, { column_type: 'formula', config: JSON.stringify({ formula: { expr: `[#${reading}] * 2`, result: 'number', decimals: 0 } }) })).toBeNull()
  })

  it('builds one statement for the whole list, whatever the number of records', () => {
    for (let i = 0; i < 50; i++) { const r = row(g); set(r, reading, String(i)); set(r, last, '1') }
    const f = formula('Reading - Last reading', 'number', 0)
    const cols = t.db.prepare('SELECT * FROM columns WHERE grid_id = ?').all(g) as Column[]
    const sel = workedOutSelects(t.db, cols, { today: localDateString(), pivot: true })
    expect(sel.map(s => s.columnId)).toEqual([f])
    const rows = load(g)
    expect(rows.size).toBe(51)
    expect([...rows.values()].filter(r => r[`col_${f}`] === '48').length).toBe(1)
  })

  it('reads the same value outside the pivot query (as the deadline loader does)', () => {
    const f = formula('Check out - Check in', 'number', 0)
    const c = t.db.prepare('SELECT id, grid_id, name, column_type, config FROM columns WHERE id = ?').get(f) as { id: number; grid_id: number; name: string; column_type: string; config: string }
    const sql = new WorkedOutBuilder(t.db, localDateString(), false).value(c)
    expect((t.db.prepare(`SELECT ${sql} AS v FROM rows r WHERE r.id = ?`).get(a) as { v: string }).v).toBe('14')
  })
})
