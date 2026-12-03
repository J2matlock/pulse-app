/**
 * "Also count archived ones" on a summary: archiving a paid charge or an old
 * payment leaves a total (and a count) as it was; the Trash still takes a
 * record out. Without it, nothing changes for stored columns. Carried by name
 * in template files, part of their fingerprint, refused where it can't apply.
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
import { gridWorkedOut, recordColumnValues } from '../src/main/worked-out'
import { checkWorkedOutConfig, workedOutInfo } from '../src/main/worked-out-setup'
import { portableWorkedOutConfig, resolveWorkedOutColumns } from '../src/main/worked-out-portable'
import { summaryShape, workedOutColumnProblem } from '../src/shared/workedOutPortable'
import { describeSummary, summaryConfigSchema } from '../src/shared/workedOut'
import type { Column, GridRow } from '../src/shared/types'

const ins = (sql: string, ...args: unknown[]) => Number(t.db.prepare(sql).run(...args).lastInsertRowid)
const grid = (name: string) => ins("INSERT INTO grids (name, created_at, updated_at) VALUES (?, datetime('now'), datetime('now'))", name)
let pos = 0
const col = (gridId: number, name: string, type: string, config: unknown = {}) =>
  ins("INSERT INTO columns (grid_id, name, column_type, position, config, created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))", gridId, name, type, pos++, JSON.stringify(config))
const row = (gridId: number) => ins("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, 0, datetime('now'), datetime('now'))", gridId)
const set = (rowId: number, colId: number, value: string | null) => t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, colId, value)
const gridValue = (gridId: number, colId: number, rowId: number): string | null => {
  const cols = t.db.prepare('SELECT * FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Column[]
  const rows = t.db.prepare(buildGridQuery(cols.map(c => c.id), false, [], [], gridWorkedOut(t.db, cols, gridId))).all(gridId) as GridRow[]
  return (rows.find(r => r.row_id === rowId)?.[`col_${colId}`] as string | null) ?? null
}
const archive = (id: number) => t.db.prepare("UPDATE rows SET is_active = 0, archived_at = datetime('now') WHERE id = ?").run(id)
const trash = (id: number) => t.db.prepare("UPDATE rows SET deleted_at = datetime('now') WHERE id = ?").run(id)

beforeEach(() => { t = createTestDb(); pos = 0 })
afterEach(() => cleanupTestDb(t))

describe('a summary that counts archived records too', () => {
  let sites: number, charges: number, link: number, amount: number, site: number, ids: number[]
  beforeEach(() => {
    sites = grid('Sites'); charges = grid('Charges')
    col(sites, 'Name', 'text')
    amount = col(charges, 'Amount', 'currency')
    link = ins("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward) VALUES (?, ?, 'Site', 'Charges')", charges, sites)
    site = row(sites)
    ids = ['100', '-40', '25.50', ''].map(v => { const id = row(charges); if (v) set(id, amount, v); ins('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)', link, id, site); return id })
  })
  const summary = (cfg: Record<string, unknown>) => col(sites, `S${pos}`, 'summary', { summary: { link_type_id: link, direction: 'backward', ...cfg } })

  it('a total keeps archived ones; only the Trash takes one out', () => {
    const kept = summary({ show: 'total', column_id: amount, money: true, archived: true })
    const plain = summary({ show: 'total', column_id: amount, money: true })
    const count = summary({ show: 'count', archived: true })
    expect([gridValue(sites, kept, site), gridValue(sites, plain, site), gridValue(sites, count, site)].map(Number)).toEqual([85.5, 85.5, 4])
    archive(ids[0]!)
    expect([gridValue(sites, kept, site), gridValue(sites, plain, site), gridValue(sites, count, site)].map(Number)).toEqual([85.5, -14.5, 4])
    trash(ids[1]!)
    expect([gridValue(sites, kept, site), gridValue(sites, count, site)].map(Number)).toEqual([125.5, 3])
    // An archived one in the Trash is out too
    trash(ids[0]!)
    expect(Number(gridValue(sites, kept, site))).toBe(25.5)
    // The record page and letters read the same value
    expect(Number(recordColumnValues(t.db, site, [kept])[kept])).toBe(25.5)
  })

  it('works with "Count only some of them" and a period', () => {
    const status = col(charges, 'Status', 'dropdown', { options: ['Open', 'Paid'] })
    set(ids[0]!, status, 'Paid'); set(ids[2]!, status, 'Paid')
    const paid = summary({ show: 'total', column_id: amount, archived: true, where: { column_id: status, op: 'is', values: ['Paid'] } })
    archive(ids[2]!)
    expect(Number(gridValue(sites, paid, site))).toBe(125.5)
  })

  it('is checked when saved and said in words', () => {
    const ok = JSON.parse(checkWorkedOutConfig(sites, null, 'summary', JSON.stringify({ summary: { link_type_id: link, direction: 'backward', show: 'total', column_id: amount, archived: true } }))) as { summary: Record<string, unknown> }
    expect(ok.summary.archived).toBe(true)
    expect(summaryConfigSchema.safeParse({ notes: { types: ['visit'] }, show: 'count', archived: true }).success).toBe(false)
    expect(summaryConfigSchema.safeParse({ link_type_id: 1, direction: 'forward', show: 'next_due', column_id: 2, archived: true }).success).toBe(false)
    const c = summary({ show: 'total', column_id: amount, archived: true })
    expect(workedOutInfo(sites)[c]!.how).toMatch(/Archived .* count too; those in the Trash don't\.$/)
    expect(describeSummary({ link_type_id: 1, direction: 'forward', show: 'count' }, {}, 'charges')).toMatch(/Archived charges and those in the Trash don't count\.$/)
  })

  it('goes into a template file by name, comes back, and is part of the fingerprint', () => {
    const c = summary({ show: 'total', column_id: amount, archived: true })
    const colRow = t.db.prepare('SELECT * FROM columns WHERE id = ?').get(c) as { id: number; grid_id: number; column_type: string; config: string }
    const out = portableWorkedOutConfig(t.db, colRow, JSON.parse(colRow.config) as Record<string, unknown>) as { summary: Record<string, unknown> }
    expect(out.summary).toEqual({ link: 'Charges', show: 'total', column: 'Amount', archived: true })
    expect(summaryShape(out.summary as Parameters<typeof summaryShape>[0])).not.toEqual(summaryShape({ link: 'Charges', show: 'total', column: 'Amount' }))
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify(out), c)
    expect(resolveWorkedOutColumns(t.db, sites, 'Sites', new Set([c]))).toEqual([])
    const back = JSON.parse((t.db.prepare('SELECT config FROM columns WHERE id = ?').get(c) as { config: string }).config) as { summary: Record<string, unknown> }
    expect(back.summary).toMatchObject({ show: 'total', column_id: amount, archived: true })
    const lists = [
      { key: 's', name: 'Sites', columns: [{ name: 'Next', column_type: 'summary', config: JSON.stringify({ summary: { link: 'Charges', show: 'next_due', column: 'Amount', archived: true } }) }] },
      { key: 'c', name: 'Charges', columns: [{ name: 'Amount', column_type: 'currency' }], links: [{ to: 's', label_forward: 'Site', label_backward: 'Charges' }] },
    ]
    expect(workedOutColumnProblem(lists, lists[0]!, lists[0]!.columns[0]!)).toMatch(/can't count archived ones/)
  })
})
