/**
 * Amounts a form added on or took off stay true (src/main/form-carry.ts):
 * a balance kept by a charge form that adds on and a payment form that takes
 * off (tests/fixtures/templates/balance-kept-in-step.pulse). After any
 * sequence of adding, editing (in the list or by filling the form in again),
 * trashing, restoring and re-linking charges and payments, each with Undo and
 * Redo the way the window does them, every unit's balance equals its opening
 * balance plus the live charges minus the live payments linked to it.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'
import { join } from 'path'
import { tmpdir } from 'os'
import { IPC } from '../src/shared/ipc-channels'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
const sent = vi.hoisted(() => [] as Array<[string, unknown]>)
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => join(tmpdir(), 'pulse-test-form-carry'), getName: () => 'Pulse Test', getVersion: () => '0.0.0-test', commandLine: { appendSwitch: () => {} }, on: () => {} },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) }, on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [{ isDestroyed: () => false, webContents: { send: (ch: string, arg: unknown) => { sent.push([ch, arg]) } } }] } },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }), showMessageBoxSync: () => 0 },
  shell: { openPath: async () => '', openExternal: async () => {} },
}))
vi.mock('../src/main/index', () => ({ startScheduledBackup: () => {}, stopScheduledBackup: () => {} }))
let t: TestDb
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql), registerCloseHook: () => {},
    upsertCell: (rowId: number, columnId: number, value: string | null) => t.db.prepare(`INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(rowId, columnId, value) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { applyStarter } from '../src/main/starters'
import { listForms, submitForm, undoFormSubmit, redoFormSubmit } from '../src/main/forms'
import { addLink, removeLink } from '../src/main/links'
import { readCarryMemo } from '../src/main/form-carry'
import { trashList, restoreList, purgeList } from '../src/main/list-trash'
import type { FormChange } from '../src/shared/forms'

const FIXTURE = join(__dirname, 'fixtures', 'templates', 'balance-kept-in-step.pulse')
const fakeEvent = { senderFrame: { parent: null } }
async function invoke(channel: string, ...args: unknown[]): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const h = handlers.get(channel)
  if (!h) throw new Error(`No handler for ${channel}`)
  return await h(fakeEvent, ...args) as { ok: boolean; data?: unknown; error?: string }
}

beforeAll(async () => {
  const { registerCellHandlers } = await import('../src/main/ipc/ipc-cell')
  const { registerRowHandlers } = await import('../src/main/ipc/ipc-row')
  registerCellHandlers(); registerRowHandlers()
})

let units: number[], charges: number, payments: number
const C: Record<string, number> = {}
function setUp(): void {
  t = createTestDb()
  const res = applyStarter({ filePath: FIXTURE }, { lists: ['units', 'charges', 'payments'], applyWords: false, applyFeatures: false, sampleData: true })
  expect(res.warnings).toEqual([])
  units = (t.db.prepare('SELECT id FROM rows WHERE grid_id = ? ORDER BY id').all(res.gridIds.units!) as Array<{ id: number }>).map(r => r.id)
  charges = res.gridIds.charges!; payments = res.gridIds.payments!
  const col = (grid: number, name: string) => (t.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(grid, name) as { id: number }).id
  C.balance = col(res.gridIds.units!, 'Balance owed')
  C.chargeAmount = col(charges, 'Amount'); C.chargeUnit = col(charges, 'Unit'); C.chargeName = col(charges, 'Charge')
  C.payAmount = col(payments, 'Amount'); C.payUnit = col(payments, 'Unit'); C.payName = col(payments, 'Receipt')
}
beforeEach(setUp)
afterEach(() => cleanupTestDb(t))

const chargeForm = () => listForms(charges).find(f => f.name === 'Add a charge')!
const payForm = () => listForms(payments).find(f => f.name === 'Take a payment')!
const cell = (rowId: number, colId: number) => (t.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, colId) as { value: string | null } | undefined)?.value ?? null
const balance = (unit: number) => Number(cell(unit, C.balance!) ?? 0)
const unitOf = (rowId: number) => (t.db.prepare('SELECT to_row_id AS u FROM record_links WHERE from_row_id = ?').get(rowId) as { u: number } | undefined)?.u ?? null
const linkTypeOf = (grid: number) => (t.db.prepare('SELECT id FROM link_types WHERE from_grid_id = ?').get(grid) as { id: number }).id

/** What every unit's balance should be: 2000 plus live charges minus live payments linked to it */
function expected(unit: number): number {
  const sum = (grid: number, amountCol: number) => (t.db.prepare(`SELECT COALESCE(SUM(CAST(c.value AS REAL)), 0) AS s FROM rows r
    JOIN record_links l ON l.from_row_id = r.id AND l.to_row_id = ?
    JOIN cells c ON c.row_id = r.id AND c.column_id = ?
    WHERE r.grid_id = ? AND r.deleted_at IS NULL AND CAST(c.value AS REAL) > 0`).get(unit, amountCol, grid) as { s: number }).s
  return 2000 + sum(charges, C.chargeAmount!) - sum(payments, C.payAmount!)
}

describe('the target follows the record that carried it', () => {
  it('a payment trashed puts the balance back with a note; restored takes it off again; deleted for good leaves it', async () => {
    const [u] = units as [number]
    const change = submitForm(payForm().id, null, { [C.payName!]: 'R-1042', [C.payUnit!]: [u], [C.payAmount!]: '105' })
    expect(balance(u)).toBe(1895)
    expect(readCarryMemo(change.rowId)!.entries[0]).toMatchObject({ how: 'subtract', to: C.balance, applied: { [u]: -105 } })
    expect((await invoke(IPC.ROW_DELETE, change.rowId)).ok).toBe(true)
    expect(balance(u)).toBe(2000)
    const note = t.db.prepare("SELECT content FROM case_log WHERE row_id = ? AND log_type = 'system' ORDER BY id DESC LIMIT 1").get(u) as { content: string }
    expect(note.content).toMatch(/^Balance owed went back up by \$105\.00: .*R-1042 was moved to the Trash$/)
    expect((await invoke(IPC.ROW_RESTORE_DELETED, change.rowId)).ok).toBe(true)
    expect(balance(u)).toBe(1895)
    await invoke(IPC.ROW_DELETE, change.rowId)
    expect((await invoke(IPC.ROW_PURGE, change.rowId)).ok).toBe(true)
    expect(balance(u)).toBe(2000)
    expect(t.db.prepare("SELECT 1 FROM settings WHERE key = ?").get(`form_carry:${change.rowId}`)).toBeUndefined()
  })

  it('an edit in the list moves the balance by the difference, and the edit\'s undo puts it back', async () => {
    const [u] = units as [number]
    const p = submitForm(payForm().id, null, { [C.payName!]: 'R-1', [C.payUnit!]: [u], [C.payAmount!]: '100' }).rowId
    await invoke(IPC.CELL_UPDATE, p, C.payAmount, '60')
    expect(balance(u)).toBe(1940)
    await invoke(IPC.CELL_UPDATE, p, C.payAmount, '100', { silent: true })
    expect(balance(u)).toBe(1900)
    await invoke(IPC.CELL_UPDATE, p, C.payAmount, '')
    expect(balance(u)).toBe(2000)
  })

  it('tells the window which records an edit, a link change or the Trash wrote, once per change (a form tells it itself)', async () => {
    const [u1, u2] = units as [number, number]
    const tick = () => new Promise(r => setImmediate(r))
    await tick()
    sent.length = 0
    const p = submitForm(payForm().id, null, { [C.payName!]: 'R-7', [C.payUnit!]: [u1], [C.payAmount!]: '100' }).rowId
    await tick()
    expect(sent.filter(([ch]) => ch === IPC.CARRIED_WRITTEN)).toEqual([])
    sent.length = 0
    const written = () => sent.filter(([ch]) => ch === IPC.CARRIED_WRITTEN).map(([, ids]) => [...(ids as number[])].sort((a, b) => a - b))
    await invoke(IPC.CELL_UPDATE, p, C.payAmount, '60')
    await tick()
    expect(written()).toEqual([[u1]])
    expect(sent).toContainEqual([IPC.CASE_LOG_CHANGED, u1])
    sent.length = 0
    addLink(linkTypeOf(payments), p, u2)
    await tick()
    expect(written()).toEqual([[u1, u2].sort((a, b) => a - b)])
    sent.length = 0
    await invoke(IPC.ROW_DELETE, p)
    await tick()
    expect(written()).toEqual([[u2]])
  })

  it('the payments list moved to the Trash takes its amounts back, restored puts them on again, deleted for good leaves it', () => {
    const [u1, u2] = units as [number, number]
    submitForm(payForm().id, null, { [C.payName!]: 'R-1', [C.payUnit!]: [u1], [C.payAmount!]: '105' })
    submitForm(payForm().id, null, { [C.payName!]: 'R-2', [C.payUnit!]: [u2], [C.payAmount!]: '40' })
    expect([balance(u1), balance(u2)]).toEqual([1895, 1960])
    trashList(payments)
    expect([balance(u1), balance(u2)]).toEqual([2000, 2000])
    const note = t.db.prepare("SELECT content FROM case_log WHERE row_id = ? AND log_type = 'system' ORDER BY id DESC LIMIT 1").get(u1) as { content: string }
    expect(note.content).toMatch(/^Balance owed went back up by \$105\.00: .*R-1 was moved to the Trash$/)
    restoreList(payments)
    expect([balance(u1), balance(u2)]).toEqual([1895, 1960])
    trashList(payments)
    expect(purgeList(payments)).toBe(true)
    expect([balance(u1), balance(u2)]).toEqual([2000, 2000])
    // The units list itself is untouched
    expect(units.every(u => t.db.prepare('SELECT 1 FROM rows WHERE id = ?').get(u))).toBe(true)
  })

  it('a payments list trashed before amounts followed the list gives them back when deleted for good', () => {
    const [u] = units as [number]
    submitForm(payForm().id, null, { [C.payName!]: 'R-9', [C.payUnit!]: [u], [C.payAmount!]: '70' })
    expect(balance(u)).toBe(1930)
    // As an older version left it: in the Trash, links gone, the amount still taken off
    t.db.prepare('DELETE FROM record_links WHERE link_type_id = ?').run(linkTypeOf(payments))
    t.db.prepare("UPDATE grids SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(payments)
    expect(balance(u)).toBe(1930)
    expect(purgeList(payments)).toBe(true)
    expect(balance(u)).toBe(2000)
  })

  it('a re-link moves the amount to the other unit', () => {
    const [u1, u2] = units as [number, number]
    const c = submitForm(chargeForm().id, null, { [C.chargeName!]: 'Rent', [C.chargeUnit!]: [u1], [C.chargeAmount!]: '300' }).rowId
    expect([balance(u1), balance(u2)]).toEqual([2300, 2000])
    addLink(linkTypeOf(charges), c, u2)
    expect([balance(u1), balance(u2)]).toEqual([2000, 2300])
  })

  it('take off stops at zero and only what was taken is put back; the target or its column gone is no error', async () => {
    const [u, u2] = units as [number, number]
    t.db.prepare('UPDATE cells SET value = ? WHERE row_id = ? AND column_id = ?').run('50', u, C.balance)
    const p = submitForm(payForm().id, null, { [C.payName!]: 'R-2', [C.payUnit!]: [u], [C.payAmount!]: '80' }).rowId
    expect(balance(u)).toBe(0)
    await invoke(IPC.ROW_DELETE, p)
    expect(balance(u)).toBe(50)
    await invoke(IPC.ROW_RESTORE_DELETED, p)
    const q = submitForm(payForm().id, null, { [C.payName!]: 'R-3', [C.payUnit!]: [u2], [C.payAmount!]: '10' }).rowId
    // Unit 2 deleted for good, then the payment edited: nothing happens, nothing errors
    await invoke(IPC.ROW_DELETE, u2); await invoke(IPC.ROW_PURGE, u2)
    expect((await invoke(IPC.CELL_UPDATE, q, C.payAmount, '20')).ok).toBe(true)
    t.db.prepare('DELETE FROM columns WHERE id = ?').run(C.balance)
    expect((await invoke(IPC.ROW_DELETE, p)).ok).toBe(true)
  })

  it('a record from before this was kept has no memory and is left alone', async () => {
    const [u] = units as [number]
    const p = submitForm(payForm().id, null, { [C.payName!]: 'R-4', [C.payUnit!]: [u], [C.payAmount!]: '100' }).rowId
    t.db.prepare('DELETE FROM settings WHERE key = ?').run(`form_carry:${p}`)
    await invoke(IPC.ROW_DELETE, p)
    expect(balance(u)).toBe(1900)
  })
})

describe('the invariant', () => {
  it('after any sequence of add, edit, trash, restore, re-link, undo and redo, each balance is opening + charges - payments of the live records', async () => {
    let seed = 20261127
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
    type Step = { undo: () => Promise<void>; redo: () => Promise<void> }
    // Every kind of step happens at least once
    const seen = new Set<string>()
    for (let run = 0; run < 6; run++) {
      cleanupTestDb(t)
      setUp()
      const undo: Step[] = [], redo: Step[] = []
      const made: Array<{ id: number; grid: number }> = []
      const push = (s: Step) => { undo.push(s); redo.length = 0 }
      for (let i = 0; i < 40; i++) {
        const op = rnd(9)
        const unit = units[rnd(units.length)]!
        const amount = String(5 + rnd(95))
        const pick = made.length ? made[rnd(made.length)]! : null
        const isCharge = pick?.grid === charges
        const live = !!pick && !(t.db.prepare('SELECT deleted_at FROM rows WHERE id = ?').get(pick.id) as { deleted_at: string | null }).deleted_at
        const amountCol = isCharge ? C.chargeAmount! : C.payAmount!
        if (op <= 1 || !pick) {
          const charge = op === 0
          const form = charge ? chargeForm() : payForm()
          const change: FormChange = submitForm(form.id, null, charge
            ? { [C.chargeName!]: `C${i}`, [C.chargeUnit!]: [unit], [C.chargeAmount!]: amount }
            : { [C.payName!]: `P${i}`, [C.payUnit!]: [unit], [C.payAmount!]: amount })
          made.push({ id: change.rowId, grid: charge ? charges : payments })
          seen.add(charge ? 'charge' : 'payment')
          push({ undo: async () => { undoFormSubmit(change) }, redo: async () => { if (!redoFormSubmit(change)) throw new Error('redo failed') } })
        } else if (op === 2 && live) {
          const before = cell(pick.id, amountCol)
          await invoke(IPC.CELL_UPDATE, pick.id, amountCol, amount)
          seen.add('edit')
          push({ undo: async () => { await invoke(IPC.CELL_UPDATE, pick.id, amountCol, before, { silent: true }) }, redo: async () => { await invoke(IPC.CELL_UPDATE, pick.id, amountCol, amount, { silent: true }) } })
        } else if (op === 3 && live) {
          // Filled in again with another amount
          const form = isCharge ? chargeForm() : payForm()
          let change = submitForm(form.id, pick.id, { [amountCol]: amount })
          seen.add('refill')
          // Redo submits again, as the window does, and the next undo takes that back
          push({ undo: async () => { undoFormSubmit(change) }, redo: async () => { change = submitForm(form.id, pick.id, { [amountCol]: amount }) } })
        } else if (op === 4 || op === 5) {
          const trashed = !!(t.db.prepare('SELECT deleted_at FROM rows WHERE id = ?').get(pick.id) as { deleted_at: string | null }).deleted_at
          const [a, b] = trashed ? [IPC.ROW_RESTORE_DELETED, IPC.ROW_DELETE] : [IPC.ROW_DELETE, IPC.ROW_RESTORE_DELETED]
          await invoke(a, pick.id)
          seen.add(trashed ? 'restore' : 'trash')
          push({ undo: async () => { await invoke(b, pick.id) }, redo: async () => { await invoke(a, pick.id) } })
        } else if (op === 6 && live) {
          const was = unitOf(pick.id)
          const type = linkTypeOf(pick.grid)
          addLink(type, pick.id, unit)
          seen.add('relink')
          push({ undo: async () => { if (was !== null) addLink(type, pick.id, was) }, redo: async () => { addLink(type, pick.id, unit) } })
        } else if (op === 7 && undo.length) {
          const s = undo.pop()!; await s.undo(); redo.push(s); seen.add('undo')
        } else if (op === 8 && redo.length) {
          const s = redo.pop()!; await s.redo(); undo.push(s); seen.add('redo')
        }
        for (const u of units) expect([run, i, op, u, balance(u)]).toEqual([run, i, op, u, expected(u)])
      }
    }
    expect([...seen].sort()).toEqual(['charge', 'edit', 'payment', 'redo', 'refill', 'relink', 'restore', 'trash', 'undo'])
  })
})

/**
 * Every way a link or a record's list can change, walked in sequences: after
 * each step every unit's balance is its opening 2000 less the form-made
 * payments that are live, on the payments list and linked to it now, and what
 * the payments remember agrees with what the units hold.
 */
describe('moves, copies and list changes keep the balance true', () => {
  type Step =
    | ['pay', string, number, string]
    | ['edit', string, string]
    | ['relink', string, number]
    | ['unlink', string]
    | ['trash' | 'restore' | 'purge', string]
    | ['move', string, string]
    | ['undoMove' | 'redoMove', string]
    | ['copy', string, string]
    | ['trashList' | 'restoreList', 'units' | 'payments']

  const sequences: Array<[string, Step[]]> = [
    ['unit moved away, the payment edited while away, the move undone', [
      ['pay', 'p', 0, '100'], ['move', 'u0', 'Under repair'], ['edit', 'p', '60'], ['edit', 'p', '100'], ['undoMove', 'u0'], ['edit', 'p', '40']]],
    ['unit moved away, the payment re-linked while away: one payment never counts on two units', [
      ['pay', 'p', 0, '100'], ['move', 'u0', 'Under repair'], ['relink', 'p', 1], ['undoMove', 'u0'], ['relink', 'p', 0], ['relink', 'p', 2]]],
    ['unit moved to a list with its own balance column and back, redone and undone again', [
      ['pay', 'p', 0, '100'], ['move', 'u0', 'Repair bay'], ['edit', 'p', '30'], ['undoMove', 'u0'], ['redoMove', 'u0'], ['undoMove', 'u0']]],
    ['unit moved away, the payment trashed and deleted for good while away, the move undone', [
      ['pay', 'p', 0, '100'], ['pay', 'q', 0, '25'], ['move', 'u0', 'Under repair'], ['trash', 'p'], ['purge', 'p'], ['undoMove', 'u0']]],
    ['payment moved to another list, trashed and restored there, the move undone and redone', [
      ['pay', 'p', 0, '100'], ['move', 'p', 'Former payments'], ['trash', 'p'], ['restore', 'p'], ['undoMove', 'p'], ['redoMove', 'p'], ['undoMove', 'p']]],
    ['payment moved to a list without its amount column and back, then edited', [
      ['pay', 'p', 1, '70'], ['move', 'p', 'Old receipts'], ['undoMove', 'p'], ['edit', 'p', '20']]],
    ['payment unlinked, moved and moved back: the missing link stays missing', [
      ['pay', 'p', 0, '50'], ['unlink', 'p'], ['move', 'p', 'Former payments'], ['undoMove', 'p'], ['relink', 'p', 1]]],
    ['payment copied to another list: the copy carries nothing', [
      ['pay', 'p', 0, '100'], ['copy', 'p', 'Former payments'], ['edit', 'p', '10']]],
    ['the units list to the Trash and back, with a payment edited meanwhile', [
      ['pay', 'p', 0, '100'], ['pay', 'q', 1, '30'], ['trashList', 'units'], ['edit', 'p', '80'], ['restoreList', 'units'], ['edit', 'q', '5']]],
    ['the payments list to the Trash and back', [
      ['pay', 'p', 0, '100'], ['trashList', 'payments'], ['restoreList', 'payments'], ['relink', 'p', 2]]],
    ['a moved unit\'s payment trashed, the unit moved back by hand, the payment restored and re-linked', [
      ['pay', 'p', 0, '100'], ['move', 'u0', 'Under repair'], ['trash', 'p'], ['move', 'u0', 'Units'], ['restore', 'p'], ['relink', 'p', 0]]],
  ]

  const tick = () => new Promise(r => setImmediate(r))

  it.each(sequences)('%s', async (_name, steps) => {
    const unitsGrid = (t.db.prepare('SELECT grid_id FROM rows WHERE id = ?').get(units[0]!) as { grid_id: number }).grid_id
    const grids: Record<string, number> = { Units: unitsGrid, Payments: payments }
    const addGrid = (name: string, cols: Array<[string, string]>) => {
      const id = Number(t.db.prepare("INSERT INTO grids (name, created_at, updated_at) VALUES (?, datetime('now'), datetime('now'))").run(name).lastInsertRowid)
      cols.forEach(([n, type], i) => t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, is_name_column, created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))").run(id, n, type, i, i === 0 ? 1 : 0))
      grids[name] = id
    }
    addGrid('Under repair', [['Unit', 'text']])
    addGrid('Repair bay', [['Unit', 'text'], ['Balance owed', 'currency']])
    addGrid('Former payments', [['Receipt', 'text'], ['Amount', 'currency']])
    addGrid('Old receipts', [['Receipt', 'text']])

    const rec: Record<string, number> = {}
    units.forEach((u, i) => { rec[`u${i}`] = u })
    // As the window's moveWithUndo: each move hands on what the one before took away
    const away: Record<string, { links: unknown[]; acuityLevelId: number | null } | undefined> = {}
    const moved: Record<string, { from: number; to: number }> = {}
    const gridOf = (id: number) => (t.db.prepare('SELECT grid_id FROM rows WHERE id = ?').get(id) as { grid_id: number } | undefined)?.grid_id
    const move = async (key: string, target: number) => {
      const was = away[key]
      const res = await invoke(IPC.ROW_MOVE_TO_GRID, rec[key], target, was ? { links: was.links, acuityLevelId: was.acuityLevelId } : undefined)
      expect(res.ok).toBe(true)
      away[key] = res.data as { links: unknown[]; acuityLevelId: number | null }
    }

    /** A unit's balance wherever it is now: its list's "Balance owed", or kept aside for a move back */
    const balanceNow = (u: number): number => {
      const col = t.db.prepare("SELECT id FROM columns WHERE grid_id = ? AND name = 'Balance owed'").get(gridOf(u)) as { id: number } | undefined
      if (col) return Number(cell(u, col.id) ?? 0)
      return Number((t.db.prepare('SELECT value FROM parked_cells WHERE row_id = ? AND column_id = ?').get(u, C.balance) as { value: string } | undefined)?.value ?? 0)
    }
    const payLink = linkTypeOf(payments)
    /** 2000 less the form-made payments live on the payments list and linked to this unit now */
    const expectedNow = (u: number): number => 2000 - (t.db.prepare(`SELECT COALESCE(SUM(CAST(c.value AS REAL)), 0) AS s FROM rows r
        JOIN grids g ON g.id = r.grid_id AND g.deleted_at IS NULL
        JOIN record_links l ON l.from_row_id = r.id AND l.to_row_id = ? AND l.link_type_id = ?
        JOIN cells c ON c.row_id = r.id AND c.column_id = ?
        JOIN settings s ON s.key = 'form_carry:' || r.id
        WHERE r.grid_id = ? AND r.deleted_at IS NULL AND CAST(c.value AS REAL) > 0`).get(u, payLink, C.payAmount, payments) as { s: number }).s
    /** What every payment remembers taking off this unit */
    const remembered = (u: number): number => {
      let sum = 0
      for (const { key } of t.db.prepare("SELECT key FROM settings WHERE key LIKE 'form_carry:%'").all() as Array<{ key: string }>) {
        for (const e of readCarryMemo(Number(key.slice('form_carry:'.length)))?.entries ?? []) sum += e.applied[String(u)] ?? 0
      }
      return sum
    }

    for (const [i, step] of steps.entries()) {
      const op = step[0]
      switch (step[0]) {
        case 'pay': rec[step[1]] = submitForm(payForm().id, null, { [C.payName!]: step[1], [C.payUnit!]: [units[step[2]]!], [C.payAmount!]: step[3] }).rowId; break
        case 'edit': expect((await invoke(IPC.CELL_UPDATE, rec[step[1]], C.payAmount, step[2])).ok).toBe(true); break
        case 'relink': addLink(payLink, rec[step[1]]!, units[step[2]]!); break
        case 'unlink': { const u = unitOf(rec[step[1]]!); if (u !== null) removeLink(payLink, rec[step[1]]!, u); break }
        case 'trash': expect((await invoke(IPC.ROW_DELETE, rec[step[1]])).ok).toBe(true); break
        case 'restore': expect((await invoke(IPC.ROW_RESTORE_DELETED, rec[step[1]])).ok).toBe(true); break
        case 'purge': expect((await invoke(IPC.ROW_PURGE, rec[step[1]])).ok).toBe(true); break
        case 'move': moved[step[1]] = { from: gridOf(rec[step[1]]!)!, to: grids[step[2]]! }; await move(step[1], grids[step[2]]!); break
        case 'undoMove': await move(step[1], moved[step[1]]!.from); break
        case 'redoMove': await move(step[1], moved[step[1]]!.to); break
        case 'copy': expect((await invoke(IPC.ROW_COPY_TO_GRID, rec[step[1]], grids[step[2]])).ok).toBe(true); break
        case 'trashList': trashList(step[1] === 'units' ? unitsGrid : payments); break
        case 'restoreList': restoreList(step[1] === 'units' ? unitsGrid : payments); break
      }
      await tick()
      for (const u of units) {
        expect([i, op, u, balanceNow(u)]).toEqual([i, op, u, expectedNow(u)])
        expect([i, op, u, 'remembered', remembered(u)]).toEqual([i, op, u, 'remembered', gridOf(u) === unitsGrid ? balanceNow(u) - 2000 : 0])
      }
    }
  })

  it('a move that gives an amount back tells the window once, after the change, and Undo of the move takes it off again', async () => {
    const [u] = units as [number]
    const p = submitForm(payForm().id, null, { [C.payName!]: 'R-5', [C.payUnit!]: [u], [C.payAmount!]: '100' }).rowId
    const other = Number(t.db.prepare("INSERT INTO grids (name, created_at, updated_at) VALUES ('Former', datetime('now'), datetime('now'))").run().lastInsertRowid)
    t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, is_name_column, created_at) VALUES (?, 'Receipt', 'text', 0, 1, datetime('now'))").run(other)
    await tick()
    sent.length = 0
    const res = await invoke(IPC.ROW_MOVE_TO_GRID, p, other)
    expect(sent.filter(([ch]) => ch === IPC.CARRIED_WRITTEN)).toEqual([])
    await tick()
    expect(sent.filter(([ch]) => ch === IPC.CARRIED_WRITTEN)).toEqual([[IPC.CARRIED_WRITTEN, [u]]])
    expect(balance(u)).toBe(2000)
    const note = t.db.prepare("SELECT content FROM case_log WHERE row_id = ? AND log_type = 'system' ORDER BY id DESC LIMIT 1").get(u) as { content: string }
    expect(note.content).toMatch(/^Balance owed went back up by \$100\.00: .*R-5 is no longer linked to this/)
    sent.length = 0
    await invoke(IPC.ROW_MOVE_TO_GRID, p, payments, res.data)
    await tick()
    expect(sent.filter(([ch]) => ch === IPC.CARRIED_WRITTEN)).toEqual([[IPC.CARRIED_WRITTEN, [u]]])
    expect(balance(u)).toBe(1900)
  })
})
