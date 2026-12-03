/** A form's move (app features 2026-11, feature 2) in template files: the link and stages by name, applied after links and stages, and written back out. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

let testDb: TestDb
vi.mock('electron', () => ({ app: { getPath: () => tmpdir(), isPackaged: false, getVersion: () => '0.0.0' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => testDb.db, cachedStmt: (_k: string, sql: string) => testDb.db.prepare(sql),
    upsertCell: (rowId: number, columnId: number, value: string | null) => testDb.db.prepare(`INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(rowId, columnId, value) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { parseStarter } from '../src/shared/starters/schema'
import { listForms, submitForm } from '../src/main/forms'

let dir: string
beforeEach(() => { testDb = createTestDb(); dir = mkdtempSync(join(tmpdir(), 'pulse-starter-move-')) })
afterEach(() => { cleanupTestDb(testDb); rmSync(dir, { recursive: true, force: true }) })
const write = (data: unknown) => { const filePath = join(dir, `s-${Math.random().toString(36).slice(2)}.pulse`); writeFileSync(filePath, JSON.stringify(data)); return filePath }

const storage = (move: unknown) => ({
  pulse_template: '2.0', type: 'workspace', id: 'storage', name: 'Storage', description: 'Units and payments', icon: 'box',
  lists: [
    { key: 'units', name: 'Units', kind: 'thing',
      columns: [
        { name: 'Unit', column_type: 'text', position: 0, is_name_column: 1 },
        { name: 'Status', column_type: 'status', position: 1, config: JSON.stringify({ options: [{ label: 'Free', color: '#64748b' }, { label: 'Held', color: '#64748b' }, { label: 'Rented', color: '#64748b' }] }) },
        { name: 'Rented on', column_type: 'date', position: 2 },
      ],
      stage: { column: 'Status', options: [{ value: 'Free' }, { value: 'Held' }, { value: 'Rented', onEnter: { stampColumn: 'Rented on' } }] } },
    { key: 'payments', name: 'Payments', kind: 'thing',
      columns: [{ name: 'Entry', column_type: 'text', position: 0, is_name_column: 1 }, { name: 'Amount', column_type: 'currency', position: 1 }],
      links: [{ to: 'units', label_forward: 'Unit', label_backward: 'Payments', cardinality: 'many_to_one' }],
      forms: [{ name: 'First payment', fields: [{ kind: 'column', column: 'Entry' }, { kind: 'column', column: 'Unit' }, { kind: 'column', column: 'Amount' }], ...(move ? { move } : {}) }] },
  ],
})
const starter = (data: unknown) => { const r = parseStarter(data); if (!r.ok) throw new Error(r.error); return r.starter }
const opts = { lists: ['units', 'payments'], applyWords: false, applyFeatures: false, sampleData: false }
const col = (grid: number, name: string) => (testDb.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(grid, name) as { id: number }).id

describe('a form\'s move in template files', () => {
  it('is read by names, kept by ids, works when the form is filled in, and is written back out by names', async () => {
    const file = storage({ link: 'unit', stage: 'rented', onlyFrom: ['Free', 'held'] })
    expect(parseStarter(file)).toMatchObject({ ok: true })
    const { applyStarter, exportWorkspaceStarter } = await import('../src/main/starters')
    const res = applyStarter({ filePath: write(file) }, opts)
    expect(res.warnings).toEqual([])
    const pay = res.gridIds.payments!, units = res.gridIds.units!
    const [f] = listForms(pay)
    expect(f!.moves?.[0]).toEqual({ linkColumnId: col(pay, 'Unit'), stage: 'Rented', onlyFrom: ['Free', 'Held'] })

    const u = Number(testDb.db.prepare('INSERT INTO rows (grid_id, position) VALUES (?, 0)').run(units).lastInsertRowid)
    testDb.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(u, col(units, 'Status'), 'Held')
    submitForm(f!.id, null, { [col(pay, 'Entry')]: 'May', [col(pay, 'Unit')]: [u] })
    const value = (c: string) => (testDb.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(u, col(units, c)) as { value: string | null } | undefined)?.value
    expect(value('Status')).toBe('Rented')
    expect(value('Rented on')).toBeTruthy()

    const out = exportWorkspaceStarter()
    const payments = out.lists!.find(l => l.name === 'Payments')!
    expect(payments.forms![0]!.move).toEqual({ link: 'Unit', stage: 'Rented', onlyFrom: ['Free', 'Held'] })
    expect(parseStarter(out)).toMatchObject({ ok: true })
  })

  it('adds the form without the move, with a warning, when the link or a stage isn\'t there', async () => {
    const { applyStarter } = await import('../src/main/starters')
    const cases: Array<[unknown, RegExp]> = [
      [{ link: 'Owner', stage: 'Rented' }, /won't move a linked .*"Owner" isn't a link/],
      [{ link: 'Unit', stage: 'Leased' }, /"Leased" isn't one of the stages of "Status"/],
      [{ link: 'Unit', stage: 'Rented', onlyFrom: ['Lost'] }, /"Lost" isn't one of the stages/],
    ]
    for (const [move, why] of cases) {
      cleanupTestDb(testDb); testDb = createTestDb()
      const res = applyStarter({ filePath: write(storage(move)) }, opts)
      expect(res.warnings).toHaveLength(1)
      expect(res.warnings[0]).toMatch(why)
      const [f] = listForms(res.gridIds.payments!)
      expect(f!.fields).toHaveLength(3)
      expect(f!.moves?.[0]).toBeUndefined()
    }
  })

  it('is refused by the file format when it is malformed, and checked by the cross-reference script', () => {
    expect(parseStarter(storage({ link: 'Unit' }))).toMatchObject({ ok: false })
    expect(parseStarter(storage({ link: 'Unit', stage: 'Rented', onlyFrom: [] }))).toMatchObject({ ok: false })
    expect(parseStarter(storage({ link: 'Unit', stage: 'Rented', also: 1 }))).toMatchObject({ ok: false })
    const check = (move: unknown) => {
      try { return execFileSync('python3', ['-I', join(__dirname, '..', 'scripts', 'starters', 'check_starter.py'), write(storage(move))], { encoding: 'utf8' }) } catch (err) { return String((err as { stdout?: string }).stdout) }
    }
    expect(check({ link: 'Unit', stage: 'Rented' })).toMatch(/^no errors/)
    expect(check({ link: 'Unit', stage: 'Leased' })).toMatch(/"Leased" is not a stage of units/)
    expect(check({ link: 'Owner', stage: 'Rented' })).toMatch(/"Owner" is not a link column of payments/)
  })

  it('is part of what an update compares: a newer file that changes only the move updates it', async () => {
    const { applyStarter } = await import('../src/main/starters')
    const { planStarterUpdate, applyStarterUpdate } = await import('../src/main/starter-update')
    const v = (n: number, move: unknown) => starter({ ...storage(move), version: n })
    const res = applyStarter({ filePath: write(v(1, { link: 'Unit', stage: 'Rented' })) }, opts)
    const pay = res.gridIds.payments!
    // The same file again finds nothing to do; only the move differs in the next
    expect(planStarterUpdate(v(2, { link: 'Unit', stage: 'Rented' })).nothingToDo).toBe(true)
    const next = v(2, { link: 'Unit', stage: 'Held', onlyFrom: ['Free'] })
    const plan = planStarterUpdate(next)
    expect(plan.groups.flatMap(g => g.items).map(i => `${i.kind}:${i.name}:${i.action}`)).toEqual(['form:First payment:change'])
    applyStarterUpdate(next, { take: [] })
    expect(listForms(pay)[0]!.moves?.[0]).toEqual({ linkColumnId: col(pay, 'Unit'), stage: 'Held', onlyFrom: ['Free'] })
    expect(listForms(pay)).toHaveLength(1)
  })

  it('a form remembered before the move counted is not taken as changed by either side', async () => {
    const { applyStarter } = await import('../src/main/starters')
    const { planStarterUpdate } = await import('../src/main/starter-update')
    const { dbShape, fingerprint } = await import('../src/main/template-items')
    const v = (n: number) => starter({ ...storage({ link: 'Unit', stage: 'Rented' }), version: n })
    applyStarter({ filePath: write(v(1)) }, opts)
    // As a setup from the version before stored it: the shape without the move, on both sides
    const item = testDb.db.prepare("SELECT id, item_id FROM template_items WHERE kind = 'form'").get() as { id: number; item_id: number }
    const { move: _m, ...old } = dbShape(testDb.db, 'form', item.item_id)!
    testDb.db.prepare('UPDATE template_items SET fingerprint = ?, file_fingerprint = ? WHERE id = ?').run(fingerprint(old), fingerprint(old), item.id)
    expect(planStarterUpdate(v(2)).nothingToDo).toBe(true)
  })
})
