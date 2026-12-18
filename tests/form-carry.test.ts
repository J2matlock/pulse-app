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
import { createTestDb, cleanupTestDb, openEncryptedDb, type TestDb } from './helpers'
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
import { listForms, saveForm, submitForm, undoFormSubmit, redoFormSubmit } from '../src/main/forms'
import { addLink, removeLink } from '../src/main/links'
import { readCarryMemo } from '../src/main/form-carry'
import { carryChanged } from '../src/main/carry-hooks'
import { moveStage, undoStageMove } from '../src/main/stages'
import { trashList, restoreList, purgeList } from '../src/main/list-trash'
import { FORM_CARRY_RESET_PREFIX, type FormChange } from '../src/shared/forms'

const FIXTURE = join(__dirname, 'fixtures', 'templates', 'balance-kept-in-step.pulse')
const fakeEvent = { senderFrame: { parent: null, url: 'app://bundle/index.html' } }
async function invoke(channel: string, ...args: unknown[]): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const h = handlers.get(channel)
  if (!h) throw new Error(`No handler for ${channel}`)
  return await h(fakeEvent, ...args) as { ok: boolean; data?: unknown; error?: string }
}

beforeAll(async () => {
  const { registerCellHandlers } = await import('../src/main/ipc/ipc-cell')
  const { registerRowHandlers } = await import('../src/main/ipc/ipc-row')
  const { registerSettingsHandlers } = await import('../src/main/ipc/ipc-settings')
  const { registerFormHandlers } = await import('../src/main/ipc/ipc-forms')
  registerCellHandlers(); registerRowHandlers(); registerSettingsHandlers(); registerFormHandlers()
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

  it.each([80, 0, 80.25, 120])('never spends an unused payment on later fees after a link change, Trash or restore (owed %s)', async owed => {
    const u = units[0]!
    expect((await invoke(IPC.CELL_UPDATE, u, C.balance, String(owed))).ok).toBe(true)
    const p = submitForm(payForm().id, null, { [C.payName!]: 'Receipt', [C.payUnit!]: [u], [C.payAmount!]: '120' }).rowId
    expect(balance(u)).toBe(0)
    submitForm(chargeForm().id, null, { [C.chargeName!]: 'Next fee', [C.chargeUnit!]: [u], [C.chargeAmount!]: '25' })
    t.db.close()
    t.db = openEncryptedDb(t.dbPath)
    t.db.transaction(() => carryChanged([p], { kind: 'link' }))()
    expect(balance(u)).toBe(25)
    expect((await invoke(IPC.ROW_DELETE, p)).ok).toBe(true)
    expect(balance(u)).toBe(owed + 25)
    expect((await invoke(IPC.ROW_RESTORE_DELETED, p)).ok).toBe(true)
    expect(balance(u)).toBe(25)
    removeLink(linkTypeOf(payments), p, u)
    expect(balance(u)).toBe(owed + 25)
    addLink(linkTypeOf(payments), p, u)
    expect(balance(u)).toBe(25)
    trashList(payments)
    expect(balance(u)).toBe(owed + 25)
    restoreList(payments)
    expect(balance(u)).toBe(25)
    for (const correction of ['110', '130', '120.00']) {
      expect((await invoke(IPC.CELL_UPDATE, p, C.payAmount, correction)).ok).toBe(true)
      expect(balance(u)).toBe(25 + Math.max(0, owed - Number(correction)))
    }
    // Actually changing the receipt can still correct the amount. Undo restores its original effect.
    expect((await invoke(IPC.CELL_UPDATE, p, C.payAmount, '15')).ok).toBe(true)
    expect(balance(u)).toBe(owed + 25 - Math.min(15, owed))
    expect((await invoke(IPC.CELL_UPDATE, p, C.payAmount, '120', { silent: true })).ok).toBe(true)
    expect(balance(u)).toBe(25)
  })

  it.each(['trash', 'edit'])('undoing a second payment restores the first payment’s original limit (%s)', async method => {
    const u = units[0]!
    const enter = (amount: string) => submitForm(payForm().id, null, { [C.payAmount!]: amount, [C.payUnit!]: [u] })
    await invoke(IPC.CELL_UPDATE, u, C.balance, '80')
    const p = enter('120').rowId
    submitForm(chargeForm().id, null, { [C.chargeName!]: 'Fee', [C.chargeUnit!]: [u], [C.chargeAmount!]: '25' })
    const change = async (back: boolean, undo: boolean) => {
      const result = method === 'trash'
        ? await invoke(back ? IPC.ROW_RESTORE_DELETED : IPC.ROW_DELETE, p)
        : await invoke(IPC.CELL_UPDATE, p, C.payAmount, back ? '120' : '15', { silent: undo })
      expect(result.ok).toBe(true)
    }
    expect(balance(u)).toBe(25)
    await change(false, false)
    const released = method === 'trash' ? 105 : 90
    expect(balance(u)).toBe(released)
    const second = enter('45')
    await change(true, false)
    expect(balance(u)).toBe(0)
    await change(false, true)
    expect(balance(u)).toBe(released - 45)
    undoFormSubmit(second)
    expect(balance(u)).toBe(released)
    await change(true, true)
    expect(balance(u)).toBe(25)
  })

  it('does not let a correction to a partial payment cover a later fee, including after reopening', async () => {
    const u = units[0]!
    await invoke(IPC.CELL_UPDATE, u, C.balance, '80')
    const p = submitForm(payForm().id, null, { [C.payAmount!]: '50', [C.payUnit!]: [u] }).rowId
    submitForm(chargeForm().id, null, { [C.chargeName!]: 'Fee', [C.chargeUnit!]: [u], [C.chargeAmount!]: '25' })
    t.db.close()
    t.db = openEncryptedDb(t.dbPath)
    expect((await invoke(IPC.CELL_UPDATE, p, C.payAmount, '1e2')).ok).toBe(true)
    expect(balance(u)).toBe(25)
    expect((await invoke(IPC.CELL_UPDATE, p, C.payAmount, '50', { silent: true })).ok).toBe(true)
    expect(balance(u)).toBe(55)
  })

  it.each(['12,50', '1,,23', '1,2,3', '1e999'])('rejects ambiguous or impossible amounts like %s without posting anything', amount => {
    const u = units[0]!
    expect(() => submitForm(payForm().id, null, { [C.payAmount!]: amount, [C.payUnit!]: [u] })).toThrow(/needs a number/)
    expect(balance(u)).toBe(2000)
  })

  it('rejects a malformed grid correction without changing the receipt or the balance', async () => {
    const u = units[0]!
    const p = submitForm(payForm().id, null, { [C.payAmount!]: '100', [C.payUnit!]: [u] }).rowId
    for (const bad of ['1,2', '1e999', '1,,000']) {
      expect((await invoke(IPC.CELL_UPDATE, p, C.payAmount, bad)).ok).toBe(false)
      expect((await invoke(IPC.CELL_UPDATE, p, C.payAmount, bad, { silent: true })).ok).toBe(false)
    }
    expect(cell(p, C.payAmount!)).toBe('100')
    expect(balance(u)).toBe(1900)
  })

  it('recovers how much an older payment took before temporarily reversing it', async () => {
    const u = units[0]!
    const p = submitForm(payForm().id, null, { [C.payName!]: 'Original', [C.payUnit!]: [u], [C.payAmount!]: '2200' }).rowId
    const memo = readCarryMemo(p)!
    delete memo.entries[0]!.caps
    t.db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify(memo), `form_carry:${p}`)
    submitForm(chargeForm().id, null, { [C.chargeName!]: 'New fee', [C.chargeUnit!]: [u], [C.chargeAmount!]: '35' })
    expect((await invoke(IPC.CELL_UPDATE, p, C.payAmount, '2200.00')).ok).toBe(true)
    expect(balance(u)).toBe(35)
    expect((await invoke(IPC.ROW_DELETE, p)).ok).toBe(true)
    expect(balance(u)).toBe(2035)
    expect((await invoke(IPC.ROW_RESTORE_DELETED, p)).ok).toBe(true)
    expect(balance(u)).toBe(35)
  })

  it.each(['0', '-1'])('applies an unassigned %s amount once it is corrected and linked', async amount => {
    const u = units[0]!
    const payment = submitForm(payForm().id, null, { [C.payAmount!]: amount })
    expect((await invoke(IPC.CELL_UPDATE, payment.rowId, C.payAmount, '30')).ok).toBe(true)
    addLink(linkTypeOf(payments), payment.rowId, u)
    expect(balance(u)).toBe(1970)
    removeLink(linkTypeOf(payments), payment.rowId, u)
    expect(balance(u)).toBe(2000)
  })

  it.each([true, false])('keeps payment limits per account when a form changes amount and link at once (older %s)', async older => {
    const [a, b] = units as [number, number]
    await invoke(IPC.CELL_UPDATE, a, C.balance, '80')
    const f = payForm().id
    const p = submitForm(f, null, { [C.payAmount!]: '120', [C.payUnit!]: [a] }).rowId
    if (older) {
      const memo = readCarryMemo(p)!
      delete memo.entries[0]!.caps
      t.db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify(memo), `form_carry:${p}`)
    }
    submitForm(chargeForm().id, null, { [C.chargeName!]: 'New charge', [C.chargeUnit!]: [a], [C.chargeAmount!]: '25' })
    const move = submitForm(f, p, { [C.payAmount!]: '150', [C.payUnit!]: [b] })
    expect([balance(a), balance(b)]).toEqual([105, 1850])
    undoFormSubmit(move)
    expect([balance(a), balance(b)]).toEqual([25, 2000])
    submitForm(f, p, { [C.payAmount!]: '75', [C.payUnit!]: [b] })
    expect([balance(a), balance(b)]).toEqual([105, 1925])
    submitForm(f, p, { [C.payAmount!]: '120', [C.payUnit!]: [a] })
    expect([balance(a), balance(b)]).toEqual([25, 2000])
  })

  it('a record from before this was kept has no memory and is left alone', async () => {
    const [u] = units as [number]
    const p = submitForm(payForm().id, null, { [C.payName!]: 'R-4', [C.payUnit!]: [u], [C.payAmount!]: '100' }).rowId
    t.db.prepare('DELETE FROM settings WHERE key = ?').run(`form_carry:${p}`)
    await invoke(IPC.ROW_DELETE, p)
    expect(balance(u)).toBe(1900)
  })
})

describe('an amount with an "Only when" answer', () => {
  const column = (name: string, type: string, config = {}) => Number(t.db.prepare(
    'INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, ?, ?, 20, ?)'
  ).run(payments, name, type, JSON.stringify(config)).lastInsertRowid)
  const payment = () => ({ how: 'subtract' as const, linkColumnId: C.payUnit!, columnId: C.balance! })
  function setup() {
    const approved = column('Approved', 'checkbox')
    const form = saveForm({ grid_id: payments, name: 'Review', fields: [
      { kind: 'column', columnId: C.payAmount!, also: { ...payment(), when: { columnId: approved, values: ['true'] } } },
      { kind: 'column', columnId: approved }, { kind: 'column', columnId: C.payUnit! },
    ] })
    return {
      approved, form,
      enter: (unit?: number, ticked = false) => submitForm(form.id, null, {
        [C.payAmount!]: '40', [C.payUnit!]: unit ? [unit] : [], [approved]: String(ticked),
      }),
    }
  }

  it('applies an unchanged payment on approval, reverses it on withdrawal and can undo either change', () => {
    const { approved, form, enter } = setup()
    const a = units[0]!
    const first = enter(a)
    expect(first.carried).toEqual([])
    expect(balance(a)).toBe(2000)
    undoFormSubmit(first)
    expect(redoFormSubmit(first)).toBe(true)
    const approve = () => submitForm(form.id, first.rowId, { [approved]: 'true', [C.payAmount!]: '40' })
    const change = approve()
    expect(balance(a)).toBe(1960)
    expect(change.carried).toHaveLength(1)
    expect(approve().carried).toEqual([])
    undoFormSubmit(change)
    expect(balance(a)).toBe(2000)
    expect(cell(first.rowId, approved)).toBe('false')
    approve()
    const revoked = submitForm(form.id, first.rowId, { [approved]: 'false' })
    expect(balance(a)).toBe(2000)
    undoFormSubmit(revoked)
    expect(balance(a)).toBe(1960)
    submitForm(form.id, first.rowId, { [approved]: 'false', [C.payAmount!]: '75' })
    expect(balance(a)).toBe(2000)
    submitForm(form.id, first.rowId, { [approved]: 'true' })
    expect(balance(a)).toBe(1925)
  })

  it('keeps a pending payment across reopening and follows list edits, links, the zero floor and Trash', async () => {
    const { approved, enter } = setup()
    const [a, b] = units as [number, number]
    const p = enter().rowId
    t.db.close()
    t.db = openEncryptedDb(t.dbPath)
    addLink(linkTypeOf(payments), p, a)
    await invoke(IPC.CELL_UPDATE, p, C.payAmount, '2500')
    expect(balance(a)).toBe(2000)
    await invoke(IPC.CELL_UPDATE, p, approved, '1')
    expect(balance(a)).toBe(0)
    const note = t.db.prepare("SELECT content FROM case_log WHERE row_id = ? AND log_type = 'system' ORDER BY id DESC LIMIT 1").get(a) as { content: string }
    expect(note.content).toContain('Approved')
    await invoke(IPC.CELL_UPDATE, p, approved, null, { silent: true })
    expect(balance(a)).toBe(2000)
    await invoke(IPC.ROW_DELETE, p)
    await invoke(IPC.ROW_RESTORE_DELETED, p)
    addLink(linkTypeOf(payments), p, b)
    expect([balance(a), balance(b)]).toEqual([2000, 2000])
    await invoke(IPC.CELL_UPDATE, p, C.payAmount, '25')
    await invoke(IPC.CELL_UPDATE, p, approved, 'true')
    expect(balance(b)).toBe(1975)
    await invoke(IPC.ROW_DELETE, p)
    expect(balance(b)).toBe(2000)
    await invoke(IPC.ROW_RESTORE_DELETED, p)
    expect(balance(b)).toBe(1975)
  })

  it('keeps independent destinations and counts overlapping conditions on the same one only once', async () => {
    const status = column('Status', 'dropdown', { options: ['Draft', 'Paid', 'Posted'] })
    const held = column('Held', 'checkbox')
    const total = column('Paid', 'currency')
    const a = units[0]!
    const form = saveForm({ grid_id: payments, name: 'Record', fields: [
      { kind: 'column', columnId: status }, { kind: 'column', columnId: held }, { kind: 'column', columnId: C.payUnit! },
      { kind: 'column', columnId: C.payAmount!, also: [
        { ...payment(), when: { columnId: status, values: ['Paid', 'Posted'] } },
        { columnId: total, how: 'add', when: { columnId: held, values: ['false'] } },
        { ...payment(), when: { columnId: held, values: ['true'] } },
      ] },
    ] })
    const p = submitForm(form.id, null, { [status]: 'Draft', [C.payAmount!]: '20', [C.payUnit!]: [a] }).rowId
    expect([balance(a), cell(p, total)]).toEqual([2000, '20'])
    await invoke(IPC.CELL_UPDATE, p, status, ' posted ')
    expect([balance(a), cell(p, total)]).toEqual([1980, '20'])
    await invoke(IPC.CELL_UPDATE, p, held, 'true')
    expect([balance(a), cell(p, total)]).toEqual([1980, '0'])
    await invoke(IPC.CELL_UPDATE, p, status, 'Draft')
    expect(balance(a)).toBe(1980)
    await invoke(IPC.CELL_UPDATE, p, held, 'false')
    expect([balance(a), cell(p, total)]).toEqual([2000, '20'])
  })

  it('does not take a capped payment off again when a different qualifying answer is selected', async () => {
    const status = column('Status', 'dropdown', { options: ['Draft', 'Paid', 'Posted'] })
    const a = units[0]!
    await invoke(IPC.CELL_UPDATE, a, C.balance, '5')
    const form = saveForm({ grid_id: payments, name: 'Payment', fields: [
      { kind: 'column', columnId: C.payUnit! }, { kind: 'column', columnId: status },
      { kind: 'column', columnId: C.payAmount!, also: { ...payment(), when: { columnId: status, values: ['Paid', 'Posted'] } } },
    ] })
    const p = submitForm(form.id, null, { [status]: 'Paid', [C.payAmount!]: '20', [C.payUnit!]: [a] }).rowId
    expect(balance(a)).toBe(0)
    await invoke(IPC.CELL_UPDATE, a, C.balance, '100')
    await invoke(IPC.CELL_UPDATE, p, status, 'Posted')
    expect(balance(a)).toBe(100)
    await invoke(IPC.CELL_UPDATE, p, status, 'Draft')
    expect(balance(a)).toBe(105)
    await invoke(IPC.CELL_UPDATE, p, status, 'Paid')
    expect(balance(a)).toBe(100)
  })

  it('keeps the original rule when the form changes and never assigns it to an older payment', async () => {
    const { approved, form, enter } = setup()
    const a = units[0]!
    const missing = enter(a).rowId
    t.db.prepare('DELETE FROM settings WHERE key = ?').run(`form_carry:${missing}`)
    submitForm(form.id, missing, { [approved]: 'true' })
    expect(readCarryMemo(missing)).toBeNull()
    expect(balance(a)).toBe(2000)
    const p = enter(a, true).rowId
    const legacy = submitForm(payForm().id, null, { [C.payAmount!]: '10', [C.payUnit!]: [a] }).rowId
    submitForm(form.id, legacy, { [approved]: 'true' })
    submitForm(form.id, legacy, { [approved]: 'false' })
    expect(balance(a)).toBe(1950)
    saveForm({ id: form.id, grid_id: payments, name: form.name,
      fields: form.fields.map(f => f.kind === 'column' && f.columnId === C.payAmount ? { ...f, also: payment() } : f) })
    submitForm(form.id, p, { [approved]: 'false' })
    expect(balance(a)).toBe(1990)
    submitForm(form.id, p, { [C.payAmount!]: '45' })
    expect(balance(a)).toBe(1990)
    await invoke(IPC.CELL_UPDATE, p, approved, 'true')
    expect(balance(a)).toBe(1945)
  })

  function receiptLink(a: number) {
    const grid = (t.db.prepare('SELECT grid_id FROM rows WHERE id = ?').get(a) as { grid_id: number }).grid_id
    const add = t.db.prepare('INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, ?, ?, 30, ?)')
    const link = Number(add.run(grid, 'Receipts', 'link', JSON.stringify({ link_type_id: linkTypeOf(payments), direction: 'backward' })).lastInsertRowid)
    return { grid, link }
  }

  it('tracks board moves and their Undo as well as a move by another form', async () => {
    const status = column('Stage', 'dropdown', { options: ['Draft', 'Posted'], stage: { options: [{ value: 'Draft' }, { value: 'Posted' }] } })
    const a = units[0]!
    const { grid, link } = receiptLink(a)
    const form = saveForm({ grid_id: payments, name: 'Enter', fields: [
      { kind: 'column', columnId: C.payUnit! }, { kind: 'column', columnId: status },
      { kind: 'column', columnId: C.payAmount!, also: { ...payment(), when: { columnId: status, values: ['Posted'] } } },
    ] })
    const p = submitForm(form.id, null, { [status]: 'Draft', [C.payAmount!]: '20', [C.payUnit!]: [a] }).rowId
    const move = moveStage(p, status, 'Posted')
    expect(balance(a)).toBe(1980)
    undoStageMove(p, status, move)
    expect(balance(a)).toBe(2000)
    const post = saveForm({ grid_id: grid, name: 'Post', fields: [{ kind: 'column', columnId: link }],
      move: { linkColumnId: link, stage: 'Posted', on: 'every' } })
    const change = submitForm(post.id, a, {})
    expect(balance(a)).toBe(1980)
    undoFormSubmit(change)
    expect(balance(a)).toBe(2000)
    expect((await invoke(IPC.FORM_REDO, change)).ok).toBe(true)
    expect(balance(a)).toBe(1980)
  })

  it('reverses an amount when another form clears its approval, with Undo and Redo', async () => {
    const { approved, enter } = setup()
    const a = units[0]!
    const { grid, link } = receiptLink(a)
    const p = enter(a, true).rowId
    const clear = saveForm({ grid_id: grid, name: 'Withdraw', fields: [{ kind: 'column', columnId: link }],
      clear: { linkColumnId: link, columnIds: [approved], on: 'every' } })
    const change = submitForm(clear.id, a, {})
    expect(balance(a)).toBe(2000)
    undoFormSubmit(change)
    expect(balance(a)).toBe(1960)
    expect((await invoke(IPC.FORM_REDO, change)).ok).toBe(true)
    expect(balance(a)).toBe(2000)
    await invoke(IPC.CELL_UPDATE, p, approved, 'true')
    expect(balance(a)).toBe(1960)
  })

  it.each([false, true])('replays the linked payment when another form approves it (creates a unit %s)', async created => {
    const { approved, enter } = setup()
    const a = units[0]!
    const p = enter(a).rowId
    const { grid, link } = receiptLink(a)
    const confirm = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position) VALUES (?, 'Confirm', 'checkbox', 31)").run(grid).lastInsertRowid)
    const approval = saveForm({ grid_id: grid, name: 'Approve receipts', fields: [
      { kind: 'column', columnId: link }, { kind: 'column', columnId: C.balance! },
      { kind: 'column', columnId: confirm, also: { how: 'copy', linkColumnId: link, columnId: approved } },
    ] })
    const saved = await invoke(IPC.FORM_SUBMIT, approval.id, created ? null : a, { [link]: [p], [C.balance!]: '2000', [confirm]: 'true' })
    expect(saved.ok, saved.error).toBe(true)
    let change = saved.data as FormChange
    const target = change.rowId
    for (let i = 0; i < 2; i++) {
      expect(balance(target)).toBe(1960)
      expect(cell(p, approved)).toBe('true')
      expect((await invoke(IPC.FORM_UNDO, change)).ok).toBe(true)
      expect(unitOf(p)).toBe(a)
      expect(balance(a)).toBe(2000)
      expect(cell(p, approved)).toBe('false')
      expect(Object.values(readCarryMemo(p)!.entries[0]!.applied).some(n => n !== 0)).toBe(false)
      expect((await invoke(IPC.FORM_UNDO, change)).ok).toBe(false)
      const redone = await invoke(IPC.FORM_REDO, change)
      expect(redone.ok, redone.error).toBe(true)
      change = redone.data as FormChange
      expect((await invoke(IPC.FORM_REDO, change)).ok).toBe(false)
    }
    expect(balance(target)).toBe(1960)
    await invoke(IPC.CELL_UPDATE, p, C.payAmount, '60')
    expect(balance(target)).toBe(1940)
    expect((await invoke(IPC.FORM_UNDO, change)).ok).toBe(false)
    expect(balance(target)).toBe(1940)
    await invoke(IPC.CELL_UPDATE, p, C.payAmount, '40')
    t.db.close()
    t.db = openEncryptedDb(t.dbPath)
    expect((await invoke(IPC.FORM_UNDO, change)).ok).toBe(false)
    expect(balance(target)).toBe(1960)
    await invoke(IPC.CELL_UPDATE, p, approved, 'false')
    expect(balance(target)).toBe(2000)
  })

  it('uses the final amount, approval and link together, without writing through an old link', () => {
    const { approved, form, enter } = setup()
    const [a, b] = units as [number, number]
    const p = enter(a).rowId
    const change = submitForm(form.id, p, { [approved]: 'true', [C.payAmount!]: '75', [C.payUnit!]: [b] })
    expect(change.carried.map(c => [c.rowId, c.next])).toEqual([[b, '1925']])
    undoFormSubmit(change)
    expect([balance(a), balance(b)]).toEqual([2000, 2000])
    expect(unitOf(p)).toBe(a)
  })

  it('reverses a charge before taking a payment off the same balance, even with the payment first', async () => {
    const kind = column('Kind', 'dropdown', { options: ['Payment', 'Charge'] })
    const a = units[0]!
    await invoke(IPC.CELL_UPDATE, a, C.balance, '5')
    const form = saveForm({ grid_id: payments, name: 'Entry', fields: [
      { kind: 'column', columnId: C.payUnit! }, { kind: 'column', columnId: kind },
      { kind: 'column', columnId: C.payAmount!, also: [
        { ...payment(), when: { columnId: kind, values: ['Payment'] } },
        { ...payment(), how: 'add', when: { columnId: kind, values: ['Charge'] } },
      ] },
    ] })
    const p = submitForm(form.id, null, { [kind]: 'Charge', [C.payAmount!]: '20', [C.payUnit!]: [a] }).rowId
    expect(balance(a)).toBe(25)
    await invoke(IPC.CELL_UPDATE, p, kind, 'Payment')
    expect(balance(a)).toBe(0)
    await invoke(IPC.CELL_UPDATE, p, kind, null)
    expect(balance(a)).toBe(5)
  })

  it('binds a pending amount to its original balance even when it has never applied', async () => {
    const { approved, enter } = setup()
    const a = units[0]!
    const p = enter(a).rowId
    const clear = saveForm({ grid_id: charges, name: 'Restart', fields: [{ kind: 'column', columnId: C.chargeUnit! }],
      clear: { linkColumnId: C.chargeUnit!, columnIds: [C.balance!] } })
    submitForm(clear.id, null, { [C.chargeUnit!]: [a] })
    await invoke(IPC.CELL_UPDATE, a, C.balance, '70')
    await invoke(IPC.CELL_UPDATE, p, approved, 'true')
    expect(balance(a)).toBe(70)
    removeLink(linkTypeOf(payments), p, a)
    addLink(linkTypeOf(payments), p, a)
    expect(balance(a)).toBe(70)
  })

  it('checks two answers changed on one form together before taking anything off', async () => {
    const pay = column('Pay', 'checkbox')
    const charge = column('Charge', 'checkbox')
    const a = units[0]!
    await invoke(IPC.CELL_UPDATE, a, C.balance, '5')
    const form = saveForm({ grid_id: payments, name: 'Adjust', fields: [
      { kind: 'column', columnId: C.payUnit! }, { kind: 'column', columnId: pay }, { kind: 'column', columnId: charge },
      { kind: 'column', columnId: C.payAmount!, also: [
        { ...payment(), when: { columnId: pay, values: ['true'] } },
        { ...payment(), how: 'add', when: { columnId: charge, values: ['true'] } },
      ] },
    ] })
    const p = submitForm(form.id, null, { [charge]: 'true', [C.payAmount!]: '20', [C.payUnit!]: [a] }).rowId
    const change = submitForm(form.id, p, { [pay]: 'true', [charge]: 'false' })
    expect(balance(a)).toBe(0)
    undoFormSubmit(change)
    expect(balance(a)).toBe(25)
  })
})

describe('a form explicitly emptying a balance starts it over', () => {
  const pay = (unit: number, amount: string) =>
    submitForm(payForm().id, null, { [C.payName!]: 'P', [C.payUnit!]: [unit], [C.payAmount!]: amount })
  const reset = (unit: number) => {
    const form = saveForm({ grid_id: charges, name: 'Start over', fields: [{ kind: 'column', columnId: C.chargeUnit! }],
      clear: { linkColumnId: C.chargeUnit!, columnIds: [C.balance!] } })
    return submitForm(form.id, null, { [C.chargeUnit!]: [unit] })
  }

  it('keeps old edits, Trash, list Trash and relinks out of the new balance, even across reopening', async () => {
    const [a, b] = units as [number, number]
    const old = pay(a, '2000')
    const other = pay(b, '10')
    reset(a)
    expect(cell(a, C.balance!)).toBeNull()
    await invoke(IPC.CELL_UPDATE, a, C.balance, '80')
    t.db.close()
    t.db = openEncryptedDb(t.dbPath)
    expect((await invoke(IPC.ROW_DELETE, old.rowId)).ok).toBe(true)
    expect(balance(a)).toBe(80)
    expect((await invoke(IPC.ROW_RESTORE_DELETED, old.rowId)).ok).toBe(true)
    await invoke(IPC.CELL_UPDATE, old.rowId, C.payAmount, '25')
    submitForm(payForm().id, old.rowId, { [C.payAmount!]: '30' })
    expect(balance(a)).toBe(80)
    addLink(linkTypeOf(payments), old.rowId, b)
    expect([balance(a), balance(b)]).toEqual([80, 1960])
    addLink(linkTypeOf(payments), old.rowId, a)
    expect([balance(a), balance(b)]).toEqual([80, 1990])
    // An older payment from elsewhere, first linked here, does count.
    addLink(linkTypeOf(payments), other.rowId, a)
    expect([balance(a), balance(b)]).toEqual([70, 2000])
    trashList(payments)
    expect(balance(a)).toBe(80)
    restoreList(payments)
    expect(balance(a)).toBe(70)
  })

  it('keeps the original and any earlier resets across Undo and Redo, even for an older memo', async () => {
    const [a] = units as [number]
    const old = pay(a, '100')
    const key = `form_carry:${old.rowId}`
    t.db.prepare("UPDATE settings SET value = json_remove(value, '$.seen') WHERE key = ?").run(key)
    const first = reset(a)
    expect(() => undoFormSubmit(old)).toThrow(/emptied/)
    undoFormSubmit(first)
    expect(balance(a)).toBe(1900)
    await invoke(IPC.ROW_DELETE, old.rowId)
    expect(balance(a)).toBe(2000)
    await invoke(IPC.ROW_RESTORE_DELETED, old.rowId)
    expect(redoFormSubmit(first)).toBe(true)
    await invoke(IPC.CELL_UPDATE, a, C.balance, '80')
    const current = pay(a, '10')
    expect(balance(a)).toBe(70)
    const second = reset(a)
    expect(() => undoFormSubmit(first)).toThrow(/emptied/)
    undoFormSubmit(second)
    await invoke(IPC.ROW_DELETE, old.rowId)
    expect(balance(a)).toBe(70)
    await invoke(IPC.ROW_DELETE, current.rowId)
    expect(balance(a)).toBe(80)
    await invoke(IPC.ROW_RESTORE_DELETED, current.rowId)
    expect(balance(a)).toBe(70)
    expect(redoFormSubmit(second)).toBe(true)
    await invoke(IPC.ROW_DELETE, current.rowId)
    expect(cell(a, C.balance!)).toBeNull()
  })

  it('retires already trashed entries and leaves ordinary edits and new answers on existing records alone', async () => {
    const [a] = units as [number]
    const old = pay(a, '40')
    const pending = submitForm(payForm().id, null, { [C.payName!]: 'R', [C.payUnit!]: [a] })
    await invoke(IPC.ROW_DELETE, old.rowId)
    reset(a)
    await invoke(IPC.CELL_UPDATE, a, C.balance, '120')
    await invoke(IPC.ROW_RESTORE_DELETED, old.rowId)
    expect(balance(a)).toBe(120)
    submitForm(payForm().id, pending.rowId, { [C.payAmount!]: '20' })
    expect(balance(a)).toBe(100)
    await invoke(IPC.CELL_UPDATE, a, C.balance, '85')
    await invoke(IPC.ROW_DELETE, pending.rowId)
    expect(balance(a)).toBe(105)
  })

  it('keeps an unassigned amount for its first link after reopening and retires it on the next clear', async () => {
    const [a] = units as [number]
    const pending = submitForm(payForm().id, null, { [C.payAmount!]: '15' })
    undoFormSubmit(pending)
    expect(redoFormSubmit(pending)).toBe(true)
    const clear = reset(a)
    await invoke(IPC.CELL_UPDATE, a, C.balance, '80')
    t.db.close()
    t.db = openEncryptedDb(t.dbPath)
    // The persistent reset remains, but a previous session's snapshots cannot be replayed.
    expect((await invoke(IPC.FORM_UNDO, clear)).ok).toBe(false)
    await invoke(IPC.CELL_UPDATE, pending.rowId, C.payAmount, '25')
    expect(balance(a)).toBe(80)
    const link = submitForm(payForm().id, pending.rowId, { [C.payUnit!]: [a] })
    expect(balance(a)).toBe(55)
    undoFormSubmit(link)
    expect(balance(a)).toBe(80)
    submitForm(payForm().id, pending.rowId, { [C.payUnit!]: [a] })
    expect(balance(a)).toBe(55)
    removeLink(linkTypeOf(payments), pending.rowId, a)
    expect(balance(a)).toBe(80)
    reset(a)
    await invoke(IPC.CELL_UPDATE, a, C.balance, '90')
    addLink(linkTypeOf(payments), pending.rowId, a)
    expect(balance(a)).toBe(90)
  })

  it('still requires a link when the form requires one', () => {
    const form = saveForm({ grid_id: payments, name: 'With link', fields: payForm().fields.map(f =>
      f.kind === 'column' && f.columnId === C.payUnit ? { ...f, required: true } : f) })
    expect(() => submitForm(form.id, null, { [C.payAmount!]: '15' })).toThrow(/Please fill in: Unit/)
  })

  it.each([false, true])('replays an update and the next charge across multiple rounds (new linked record %s)', async linked => {
    const [a] = units as [number]
    const form = saveForm({ grid_id: payments, name: 'Restart', fields: [{ kind: 'column', columnId: C.payUnit! }],
      clear: { on: 'every', linkColumnId: C.payUnit!, columnIds: [C.balance!] } })
    const source = submitForm(payForm().id, null, { [C.payName!]: 'R' }).rowId
    const targetGrid = (t.db.prepare('SELECT grid_id FROM rows WHERE id = ?').get(a) as { grid_id: number }).grid_id
    const payload = { [C.payUnit!]: [linked ? -1 : a] }
    const links = linked ? [{ tempId: -1, gridId: targetGrid, name: 'Another' }] : undefined
    const saved = await invoke(IPC.FORM_SUBMIT, form.id, source, payload, {}, null, links)
    expect(saved.ok, saved.error).toBe(true)
    let update = saved.data as FormChange
    expect(update.carryResetToken).toBeDefined()
    const target = unitOf(source)!
    const charge = submitForm(chargeForm().id, null, { [C.chargeUnit!]: [target], [C.chargeAmount!]: '35' })
    for (let i = 0; i < 2; i++) {
      expect(balance(target)).toBe(35)
      expect((await invoke(IPC.FORM_UNDO, charge)).ok).toBe(true)
      expect((await invoke(IPC.FORM_UNDO, update)).ok).toBe(true)
      expect(balance(a)).toBe(2000)
      const restored = await invoke(IPC.FORM_REDO, update)
      expect(restored.ok, restored.error).toBe(true)
      update = restored.data as FormChange
      expect(unitOf(source)).toBe(target)
      expect(cell(target, C.balance!)).toBeNull()
      const redone = await invoke(IPC.FORM_REDO, charge)
      expect(redone.ok, redone.error).toBe(true)
    }
    await invoke(IPC.ROW_DELETE, charge.rowId)
    expect(balance(target)).toBe(0)
  })

  it('applies a new charge in the very same submit as a clear and keeps the marker private until purge', async () => {
    const [a] = units as [number]
    const old = pay(a, '10')
    const form = saveForm({ grid_id: charges, name: 'New charge', fields: chargeForm().fields,
      clear: { linkColumnId: C.chargeUnit!, columnIds: [C.balance!] } })
    const change = submitForm(form.id, null, { [C.chargeName!]: 'A', [C.chargeUnit!]: [a], [C.chargeAmount!]: '50' })
    expect(balance(a)).toBe(50)
    undoFormSubmit(change)
    expect(balance(a)).toBe(1990)
    expect(redoFormSubmit(change)).toBe(true)
    await invoke(IPC.ROW_DELETE, old.rowId)
    expect(balance(a)).toBe(50)
    await invoke(IPC.CELL_UPDATE, change.rowId, C.chargeAmount, '40')
    expect(balance(a)).toBe(40)
    const key = FORM_CARRY_RESET_PREFIX + a
    const marker = () => t.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(key)
    expect(marker()).toBeDefined()
    expect((await invoke(IPC.SETTINGS_GET_ALL)).data).not.toHaveProperty(key)
    expect((await invoke(IPC.SETTINGS_GET, key)).ok).toBe(false)
    expect((await invoke(IPC.SETTINGS_UPDATE, key, '{}')).ok).toBe(false)
    await invoke(IPC.ROW_DELETE, a)
    await invoke(IPC.ROW_PURGE, a)
    expect(marker()).toBeUndefined()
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
