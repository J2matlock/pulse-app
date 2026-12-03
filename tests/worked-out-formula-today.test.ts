/**
 * Calculated columns, second round: "Treat a blank as 0" (blank_zero) and
 * "today" as a value, in the one list query; read by reports; carried by
 * name in template files.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

let t: TestDb
vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { buildGridQuery } from '../src/main/database'
import { gridWorkedOut } from '../src/main/worked-out'
import { checkWorkedOutConfig } from '../src/main/worked-out-setup'
import { portableWorkedOutConfig, resolveWorkedOutColumns } from '../src/main/worked-out-portable'
import { parseFormula, formulaText, formulaWithNames, type FormulaColumn } from '../src/shared/formula'
import { describeFormula } from '../src/shared/workedOut'
import { fileWorkedOutShape } from '../src/shared/workedOutPortable'
import { localDateString } from '../src/shared/dates'
import { addDays } from '../src/shared/ymd'
import type { Column, GridRow } from '../src/shared/types'

const ins = (sql: string, ...args: unknown[]) => Number(t.db.prepare(sql).run(...args).lastInsertRowid)
let pos = 0
const col = (gridId: number, name: string, type: string, config: unknown = {}) =>
  ins("INSERT INTO columns (grid_id, name, column_type, position, config, created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))", gridId, name, type, pos++, JSON.stringify(config))
const set = (rowId: number, colId: number, value: string | null) =>
  t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?) ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value').run(rowId, colId, value)
const val = (gridId: number, rowId: number, colId: number) => {
  const cols = t.db.prepare('SELECT * FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Column[]
  const rows = t.db.prepare(buildGridQuery(cols.map(c => c.id), false, [], [], gridWorkedOut(t.db, cols, gridId))).all(gridId) as GridRow[]
  return rows.find(r => r.row_id === rowId)?.[`col_${colId}`] ?? null
}

let g: number, rent: number, fee: number, due: number, a: number
beforeEach(() => {
  t = createTestDb(); pos = 0
  g = ins("INSERT INTO grids (name, created_at, updated_at) VALUES ('Units', datetime('now'), datetime('now'))")
  col(g, 'Unit', 'text')
  rent = col(g, 'Rent', 'currency'); fee = col(g, 'Late fee', 'currency'); due = col(g, 'Due', 'date')
  a = ins("INSERT INTO rows (grid_id, position) VALUES (?, 0)", g)
  set(a, rent, '100')
})
afterEach(() => cleanupTestDb(t))
const fc = (): FormulaColumn[] => [{ id: rent, name: 'Rent', kind: 'number' }, { id: fee, name: 'Late fee', kind: 'number' }, { id: due, name: 'Due', kind: 'date' }]
const formula = (text: string, extra: Record<string, unknown> = {}) => {
  const p = parseFormula(text, fc())
  if (!p.ok) throw new Error(p.error)
  return col(g, `F${pos}`, 'formula', { formula: { expr: p.canonical, result: 'number', decimals: 0, ...extra } })
}

describe('treat a blank as 0', () => {
  it('off (as before): a blank input leaves it blank; on: a blank number counts as 0, a blank date still blanks it', () => {
    const plain = formula('Rent + Late fee')
    const zero = formula('Rent + Late fee', { blank_zero: true })
    expect(val(g, a, plain)).toBeNull()
    expect(val(g, a, zero)).toBe('100')
    set(a, fee, '25')
    expect(val(g, a, plain)).toBe('125')
    expect(val(g, a, zero)).toBe('125')
    set(a, fee, 'TBD')
    expect(val(g, a, zero)).toBe('100')
    const days = formula('today - Due + Late fee', { blank_zero: true })
    expect(val(g, a, days)).toBeNull()
    // Still nothing for a division by zero
    expect(val(g, a, formula('Rent / Late fee', { blank_zero: true }))).toBeNull()
  })

  it('is kept when saved and says so in its sentence', () => {
    const p = parseFormula('Rent + Late fee', fc())
    if (!p.ok) throw new Error(p.error)
    const cfg = JSON.parse(checkWorkedOutConfig(g, null, 'formula', JSON.stringify({ formula: { expr: p.canonical, result: 'currency', decimals: 2, blank_zero: true } })))
    expect(cfg.formula.blank_zero).toBe(true)
    expect(describeFormula('Rent + Late fee', cfg.formula)).toMatch(/A blank number counts as 0/)
  })
})

describe('today', () => {
  it('is today\'s date, so "days late" and "days until" can be worked out', () => {
    const late = formula('today - Due')
    const until = formula('Due − Today')
    set(a, due, addDays(localDateString(), -12))
    expect(val(g, a, late)).toBe('12')
    expect(val(g, a, until)).toBe('-12')
    set(a, due, null)
    expect(val(g, a, late)).toBeNull()
  })

  it('reads as a date: it can only be taken from or away from another date', () => {
    expect(parseFormula('today + 3', fc()).ok).toBe(false)
    expect(parseFormula('Rent * today', fc()).ok).toBe(false)
    const p = parseFormula('TODAY - [Due]', fc())
    expect(p.ok && p.canonical).toBe(`today - [#${due}]`)
    expect(formulaText(`today - [#${due}]`, fc())).toBe('today − Due')
    // A column called Today is written in brackets; bare "today" is always the day
    const withCol: FormulaColumn[] = [...fc(), { id: 99, name: 'Today', kind: 'date' }]
    const q = parseFormula('[Today] - today', withCol)
    expect(q.ok && q.canonical).toBe('[#99] - today')
    expect(formulaText('[#99] - today', withCol)).toBe('[Today] − today')
  })

  it('travels in template files by name, with blank_zero, and the update fingerprint tells them apart', () => {
    const c = formula('today - Due', { blank_zero: true })
    const colRow = t.db.prepare('SELECT id, grid_id, column_type, config FROM columns WHERE id = ?').get(c) as { id: number; grid_id: number; column_type: string; config: string }
    const file = portableWorkedOutConfig(t.db, colRow, JSON.parse(colRow.config))
    expect(file.formula).toEqual({ text: 'today - [Due]', result: 'number', decimals: 0, blank_zero: true })
    expect(formulaWithNames(`today - [#${due}]`, id => (id === due ? 'Due' : undefined))).toBe('today - [Due]')
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify(file), c)
    expect(resolveWorkedOutColumns(t.db, g, 'Units', new Set([c]))).toEqual([])
    const back = JSON.parse((t.db.prepare('SELECT config FROM columns WHERE id = ?').get(c) as { config: string }).config)
    expect(back.formula).toEqual({ expr: `today - [#${due}]`, result: 'number', decimals: 0, blank_zero: true })
    const list = { key: 'u', name: 'Units', columns: [{ name: 'Due', column_type: 'date' }] }
    const shape = (f: Record<string, unknown>) => fileWorkedOutShape(list, { name: 'F', column_type: 'formula', config: JSON.stringify({ formula: f }) })
    expect(shape({ text: 'today - [Due]', result: 'number', decimals: 0 })).not.toEqual(shape({ text: 'today - [Due]', result: 'number', decimals: 0, blank_zero: true }))
  })
})
