/**
 * Setting up summary and calculated columns through COLUMN_CREATE / COLUMN_UPDATE / CELL_UPDATE:
 * settings checked and stored by id, circles refused, never typed into, never changed to
 * another type; the header's "what's wrong" once an input is deleted; and "what uses this column".
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

const h = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }))
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp', getName: () => 'Pulse Test', getVersion: () => '0.0.0-test', on: () => {} },
  ipcMain: { handle: (ch: string, fn: (...args: unknown[]) => unknown) => { h.handlers.set(ch, fn) }, on: () => {}, removeHandler: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: {}, shell: {},
  safeStorage: { isEncryptionAvailable: () => false },
}))
let t: TestDb
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql), invalidateGridStmtCache: () => {} }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { IPC } from '../src/shared/ipc-channels'
import { registerGridHandlers } from '../src/main/ipc/ipc-grid'
import { registerCellHandlers } from '../src/main/ipc/ipc-cell'
import { columnDependents } from '../src/main/column-usage'
import { evaluate, engineRuleFrom, buildRecordContext } from '../src/shared/deadlineEngine'

registerGridHandlers()
registerCellHandlers()

type Res = { ok: true; data: unknown } | { ok: false; error: string }
const call = async (ch: string, ...args: unknown[]): Promise<Res> => await h.handlers.get(ch)!({ senderFrame: { parent: null, url: 'app://bundle/index.html' } }, ...args) as Res
const ins = (sql: string, ...args: unknown[]) => Number(t.db.prepare(sql).run(...args).lastInsertRowid)

let list: number, other: number, reading: number, last: number, phone: number, link: number, amount: number
beforeEach(() => {
  t = createTestDb()
  list = ins("INSERT INTO grids (name) VALUES ('Sites')")
  other = ins("INSERT INTO grids (name) VALUES ('Charges')")
  ins("INSERT INTO columns (grid_id, name, column_type, position, is_name_column) VALUES (?, 'Name', 'text', 0, 1)", list)
  reading = ins("INSERT INTO columns (grid_id, name, column_type, position) VALUES (?, 'Reading', 'number', 1)", list)
  last = ins("INSERT INTO columns (grid_id, name, column_type, position) VALUES (?, 'Last reading', 'number', 2)", list)
  phone = ins("INSERT INTO columns (grid_id, name, column_type, position) VALUES (?, 'Phone', 'phone', 3)", list)
  amount = ins("INSERT INTO columns (grid_id, name, column_type, position) VALUES (?, 'Amount', 'currency', 0)", other)
  link = ins("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward) VALUES (?, ?, 'Site', 'Charges')", other, list)
})
afterEach(() => cleanupTestDb(t))

const formula = (expr: string) => JSON.stringify({ formula: { expr, result: 'number', decimals: 0 } })

describe('adding and changing a worked-out column', () => {
  it('adds a calculation with its formula checked and stored by id; names it can\'t read are refused in plain words', async () => {
    const res = await call(IPC.COLUMN_CREATE, list, 'Used', 'formula', formula('Reading - [Last reading]'))
    expect(res.ok).toBe(true)
    const id = Number((res as { data: number }).data)
    expect(JSON.parse((t.db.prepare('SELECT config FROM columns WHERE id = ?').get(id) as { config: string }).config)).toEqual({ formula: { expr: `[#${reading}] - [#${last}]`, result: 'number', decimals: 0 } })
    expect(await call(IPC.COLUMN_CREATE, list, 'Bad', 'formula', formula('Reading * Price'))).toEqual({ ok: false, error: 'We don\'t know a column called “Price”.' })
    expect(await call(IPC.COLUMN_CREATE, list, 'Bad', 'formula', formula('Phone + 1'))).toMatchObject({ ok: false, error: expect.stringContaining('“Phone” is a phone column') })
    expect(await call(IPC.COLUMN_CREATE, list, 'Nothing', 'formula')).toMatchObject({ ok: false })
  })

  it('refuses a circle through other calculations', async () => {
    const a = Number((await call(IPC.COLUMN_CREATE, list, 'A', 'formula', formula('Reading + 1')) as { data: number }).data)
    const b = Number((await call(IPC.COLUMN_CREATE, list, 'B', 'formula', formula('A * 2')) as { data: number }).data)
    expect(b).toBeGreaterThan(0)
    expect(await call(IPC.COLUMN_UPDATE, a, { config: formula('B + 1') })).toEqual({ ok: false, error: 'That would go round in a circle: this column would use “B”, which uses this column. A column can\'t end up using itself.' })
    expect(await call(IPC.COLUMN_UPDATE, a, { config: formula('A + 1') })).toEqual({ ok: false, error: 'A calculated column can\'t use itself.' })
  })

  it('adds a summary only for a link from this list, with a money total marked as money', async () => {
    const res = await call(IPC.COLUMN_CREATE, list, 'Owed', 'summary', JSON.stringify({ summary: { link_type_id: link, direction: 'backward', show: 'total', column_id: amount } }))
    expect(res.ok).toBe(true)
    const cfg = JSON.parse((t.db.prepare('SELECT config FROM columns WHERE id = ?').get(Number((res as { data: number }).data)) as { config: string }).config)
    expect(cfg.summary).toEqual({ link_type_id: link, direction: 'backward', show: 'total', column_id: amount, money: true })
    expect(await call(IPC.COLUMN_CREATE, list, 'Wrong way', 'summary', JSON.stringify({ summary: { link_type_id: link, direction: 'forward', show: 'count' } })))
      .toMatchObject({ ok: false, error: expect.stringMatching(/^Choose a link from this /) })
    expect(await call(IPC.COLUMN_CREATE, list, 'Wrong column', 'summary', JSON.stringify({ summary: { link_type_id: link, direction: 'backward', show: 'earliest', column_id: amount } })))
      .toEqual({ ok: false, error: '“Amount” isn\'t a date column.' })
  })

  it('is never typed into, and never changed to or from another type', async () => {
    const id = Number((await call(IPC.COLUMN_CREATE, list, 'Used', 'formula', formula('Reading - 1')) as { data: number }).data)
    const row = ins('INSERT INTO rows (grid_id, position) VALUES (?, 0)', list)
    expect(await call(IPC.CELL_UPDATE, row, id, '5', null)).toEqual({ ok: false, error: 'That column is worked out by Pulse, so it can\'t be typed into.' })
    expect(await call(IPC.COLUMN_UPDATE, id, { column_type: 'number' })).toMatchObject({ ok: false })
    expect(await call(IPC.COLUMN_UPDATE, reading, { column_type: 'formula' })).toMatchObject({ ok: false })
  })

  it('says what uses a column, and what is wrong once it is deleted', async () => {
    const id = Number((await call(IPC.COLUMN_CREATE, list, 'Used', 'formula', formula('Reading - [Last reading]')) as { data: number }).data)
    await call(IPC.COLUMN_CREATE, list, 'Owed', 'summary', JSON.stringify({ summary: { link_type_id: link, direction: 'backward', show: 'total', column_id: amount } }))
    expect(columnDependents(last)).toContain('Column "Used" (it\'s worked out from this column)')
    expect(columnDependents(amount)).toContain('Column "Owed" on "Sites" (it sums up this column)')
    t.db.prepare('DELETE FROM columns WHERE id = ?').run(last)
    const full = await call(IPC.GRID_GET_FULL, list) as { data: { workedOut: Record<number, { how: string; problem: string | null }> } }
    expect(full.data.workedOut[id]).toEqual({ how: expect.stringContaining('[deleted column]'), problem: 'This calculation uses a column that was deleted.' })
    void phone
  })
})

describe('a limited number counted from a summary', () => {
  it('counts what the summary column says, and still needs its dates', () => {
    const rule = engineRuleFrom({ id: 1, kind: 'quota', rule_config: JSON.stringify({ kind: 'quota', activityTypes: [], countColumnId: 9, limit: 24, startColumnId: 7, endColumnId: 8, warnRemaining: 2, warnDaysBeforeEnd: 14 }) })
    expect(rule.kind).toBe('quota')
    const ctx = (count: string | null) => buildRecordContext(rule, { today: '2026-06-01', columnDate: null, values: { 7: '2026-01-01', 8: '2026-12-31', 9: count }, activityCount: 99 })
    expect(evaluate(rule, ctx('5')).label).toBe('5 of 24 used')
    expect(evaluate(rule, ctx(null)).label).toBe('0 of 24 used')
    expect(evaluate(rule, ctx('24')).label).toBe('All 24 used')
    // Without notes or a count, it's not a valid rule
    expect(engineRuleFrom({ id: 2, kind: 'quota', rule_config: JSON.stringify({ kind: 'quota', activityTypes: [], limit: 2, startColumnId: 7, endColumnId: 8 }) }).kind).toBe('interval')
  })
})
