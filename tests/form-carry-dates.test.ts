/**
 * A date a form moved on with "keep the later date" (a paid-through date) is
 * put back when the record that moved it goes to the Trash, only while the
 * target still holds that date, and put forward again on restore
 * (src/main/form-carry.ts, tests/fixtures/templates/paid-through-kept.pulse).
 * Archiving changes nothing; a form's own undo and redo still work.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'
import { join } from 'path'
import { tmpdir } from 'os'
import { IPC } from '../src/shared/ipc-channels'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => join(tmpdir(), 'pulse-test-form-carry-dates'), getName: () => 'Pulse Test', getVersion: () => '0.0.0-test', commandLine: { appendSwitch: () => {} }, on: () => {} },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) }, on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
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
import { readCarryMemo } from '../src/main/form-carry'

const FIXTURE = join(__dirname, 'fixtures', 'templates', 'paid-through-kept.pulse')
const fakeEvent = { senderFrame: { parent: null, url: 'app://bundle/index.html' } }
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

let spaces: number[], payments: number
const C: Record<string, number> = {}
beforeEach(() => {
  t = createTestDb()
  const res = applyStarter({ filePath: FIXTURE }, { lists: ['spaces', 'payments'], applyWords: false, applyFeatures: false, sampleData: true })
  expect(res.warnings).toEqual([])
  spaces = (t.db.prepare('SELECT id FROM rows WHERE grid_id = ? ORDER BY id').all(res.gridIds.spaces!) as Array<{ id: number }>).map(r => r.id)
  payments = res.gridIds.payments!
  const col = (grid: number, name: string) => (t.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(grid, name) as { id: number }).id
  C.paidThrough = col(res.gridIds.spaces!, 'Paid through')
  C.receipt = col(payments, 'Receipt'); C.space = col(payments, 'Space'); C.covers = col(payments, 'Covers to')
})
afterEach(() => cleanupTestDb(t))

const payForm = () => listForms(payments).find(f => f.name === 'Take a payment')!
const pay = (space: number, covers: string | null, receipt = 'R') => submitForm(payForm().id, null, { [C.receipt!]: receipt, [C.space!]: [space], [C.covers!]: covers })
const paidThrough = (space: number) => (t.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(space, C.paidThrough!) as { value: string | null } | undefined)?.value ?? null
const notes = (rowId: number) => (t.db.prepare("SELECT content FROM case_log WHERE row_id = ? AND log_type = 'system' AND voided_at IS NULL ORDER BY id").all(rowId) as Array<{ content: string }>).map(n => n.content)

describe('a form explicitly emptying a date', () => {
  const reset = (space: number) => {
    const form = saveForm({ grid_id: payments, name: 'Start over', fields: [{ kind: 'column', columnId: C.space! }],
      clear: { linkColumnId: C.space!, columnIds: [C.paidThrough!] } })
    return submitForm(form.id, null, { [C.space!]: [space] })
  }

  it('leaves a matching new date alone on Trash and ignores later refills of old answers', async () => {
    const [a] = spaces as [number]
    const old = pay(a, '2026-02-28')
    const earlier = pay(a, '2026-01-01')
    const clear = reset(a)
    undoFormSubmit(clear)
    await invoke(IPC.ROW_DELETE, old.rowId)
    expect(paidThrough(a)).toBe('2026-01-31')
    await invoke(IPC.ROW_RESTORE_DELETED, old.rowId)
    expect(redoFormSubmit(clear)).toBe(true)
    await invoke(IPC.CELL_UPDATE, a, C.paidThrough, '2026-02-28')
    const before = notes(a)
    await invoke(IPC.ROW_DELETE, old.rowId)
    expect(paidThrough(a)).toBe('2026-02-28')
    await invoke(IPC.ROW_RESTORE_DELETED, old.rowId)
    for (const item of [old, earlier]) submitForm(payForm().id, item.rowId, { [C.covers!]: '2026-04-30' })
    expect(paidThrough(a)).toBe('2026-02-28')
    expect(notes(a)).toEqual(before)
    const current = pay(a, '2026-05-31')
    expect(paidThrough(a)).toBe('2026-05-31')
    await invoke(IPC.ROW_DELETE, current.rowId)
    expect(paidThrough(a)).toBe('2026-02-28')
  })

  it('retires a date already put back to blank by Trash, including when the clear itself wrote no cell', async () => {
    const [, a] = spaces as [number, number]
    const old = pay(a, '2026-06-30')
    await invoke(IPC.ROW_DELETE, old.rowId)
    expect(paidThrough(a)).toBeNull()
    const clear = reset(a)
    expect(clear.carried).toEqual([])
    undoFormSubmit(clear)
    await invoke(IPC.ROW_RESTORE_DELETED, old.rowId)
    expect(paidThrough(a)).toBe('2026-06-30')
    await invoke(IPC.ROW_DELETE, old.rowId)
    expect(redoFormSubmit(clear)).toBe(true)
    await invoke(IPC.ROW_RESTORE_DELETED, old.rowId)
    expect(paidThrough(a)).toBeNull()
  })
})

describe('a date moved on by a form, when its entry goes to the Trash', () => {
  it('goes back to what it was, with a note; restore puts it forward again', async () => {
    const [a1] = spaces as [number]
    const change = pay(a1, '2026-02-28', 'R-1')
    expect(paidThrough(a1)).toBe('2026-02-28')
    expect((await invoke(IPC.ROW_DELETE, change.rowId)).ok).toBe(true)
    expect(paidThrough(a1)).toBe('2026-01-31')
    expect(notes(a1).at(-1)).toMatch(/^Paid through went back to Jan 31, 2026: .*R-1 was moved to the Trash$/)
    expect((await invoke(IPC.ROW_RESTORE_DELETED, change.rowId)).ok).toBe(true)
    expect(paidThrough(a1)).toBe('2026-02-28')
    expect(notes(a1).at(-1)).toMatch(/^Paid through went forward to Feb 28, 2026: .*R-1 was restored from the Trash$/)
    // And again: the memory follows each round
    await invoke(IPC.ROW_DELETE, change.rowId)
    expect(paidThrough(a1)).toBe('2026-01-31')
  })

  it('a blank date goes back to blank', async () => {
    const [, a2] = spaces as [number, number]
    const change = pay(a2, '2026-03-31')
    await invoke(IPC.ROW_DELETE, change.rowId)
    expect(paidThrough(a2)).toBeNull()
  })

  it('is left alone when it has changed since, and says so', async () => {
    const [a1] = spaces as [number]
    const change = pay(a1, '2026-02-28', 'R-1')
    expect((await invoke(IPC.CELL_UPDATE, a1, C.paidThrough!, '2026-06-30')).ok).toBe(true)
    await invoke(IPC.ROW_DELETE, change.rowId)
    expect(paidThrough(a1)).toBe('2026-06-30')
    expect(notes(a1).at(-1)).toMatch(/^Paid through was left at Jun 30, 2026: .*R-1 was moved to the Trash, but Paid through has changed since it was set to Feb 28, 2026$/)
    // Nothing was put back, so a restore puts nothing forward
    await invoke(IPC.ROW_RESTORE_DELETED, change.rowId)
    expect(paidThrough(a1)).toBe('2026-06-30')
  })

  it('two payments: trashing the later one goes back to the earlier one; trashing the earlier one first leaves the later', async () => {
    const [a1] = spaces as [number]
    const first = pay(a1, '2026-02-28', 'R-1')
    const second = pay(a1, '2026-03-31', 'R-2')
    await invoke(IPC.ROW_DELETE, first.rowId)
    expect(paidThrough(a1)).toBe('2026-03-31')
    await invoke(IPC.ROW_DELETE, second.rowId)
    expect(paidThrough(a1)).toBe('2026-02-28')
    await invoke(IPC.ROW_RESTORE_DELETED, second.rowId)
    expect(paidThrough(a1)).toBe('2026-03-31')
  })

  it('a payment whose date was earlier changed nothing, so the Trash changes nothing', async () => {
    const [a1] = spaces as [number]
    const change = pay(a1, '2025-12-31')
    expect(paidThrough(a1)).toBe('2026-01-31')
    expect(readCarryMemo(change.rowId)).toBeNull()
    await invoke(IPC.ROW_DELETE, change.rowId)
    expect(paidThrough(a1)).toBe('2026-01-31')
  })

  it('archiving changes nothing', async () => {
    const [a1] = spaces as [number]
    const change = pay(a1, '2026-02-28')
    expect((await invoke(IPC.ROW_ARCHIVE, change.rowId, 'Old')).ok).toBe(true)
    expect(paidThrough(a1)).toBe('2026-02-28')
  })

  it('filling the form in again with a later date still goes back to the date from before the first time', async () => {
    const [a1] = spaces as [number]
    const change = pay(a1, '2026-02-28')
    submitForm(payForm().id, change.rowId, { [C.receipt!]: 'R', [C.space!]: [a1], [C.covers!]: '2026-04-30' })
    expect(paidThrough(a1)).toBe('2026-04-30')
    await invoke(IPC.ROW_DELETE, change.rowId)
    expect(paidThrough(a1)).toBe('2026-01-31')
  })

  it("a form's undo takes the date back, and a restore of the record it left in the Trash puts it forward", async () => {
    const [a1] = spaces as [number]
    const change = pay(a1, '2026-02-28')
    undoFormSubmit(change)
    expect(paidThrough(a1)).toBe('2026-01-31')
    redoFormSubmit(change)
    expect(paidThrough(a1)).toBe('2026-02-28')
    undoFormSubmit(change)
    expect(paidThrough(a1)).toBe('2026-01-31')
    await invoke(IPC.ROW_RESTORE_DELETED, change.rowId)
    expect(paidThrough(a1)).toBe('2026-02-28')
  })

  it('a stored memory it cannot read is ignored, never an error', async () => {
    const [a1] = spaces as [number]
    const change = pay(a1, '2026-02-28')
    t.db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('{"entries":[],"dates":[{"form":"x"}]}', `form_carry:${change.rowId}`)
    expect((await invoke(IPC.ROW_DELETE, change.rowId)).ok).toBe(true)
    expect(paidThrough(a1)).toBe('2026-02-28')
  })
})
