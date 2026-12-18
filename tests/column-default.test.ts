/**
 * A column's description ("What this column is for") and its starting value
 * ("Start new … with"): what may be saved, a new record starting with it
 * (never over a value), and such a record still counting as untouched for
 * ROW_DISCARD_IF_EMPTY. "Save my setup…" carries both.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { join } from 'path'
import { tmpdir } from 'os'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'
import { IPC } from '../src/shared/ipc-channels'
import { localDateString } from '../src/shared/dates'
import { startingValue, takesDefault } from '../src/shared/columnDefault'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => join(tmpdir(), 'pulse-test-column-default'), getName: () => 'Pulse Test', getVersion: () => '0.0.0-test', commandLine: { appendSwitch: () => {} }, on: () => {} },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) }, on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }), showMessageBoxSync: () => 0 },
  shell: { openPath: async () => '', openExternal: async () => {} },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}))
vi.mock('../src/main/index', () => ({ startScheduledBackup: () => {}, stopScheduledBackup: () => {} }))
vi.mock('electron-store', () => {
  const map = new Map<string, unknown>()
  return { default: class { get(k: string, d?: unknown) { return map.has(k) ? map.get(k) : d } set(k: string, v?: unknown) { map.set(k, v) } has(k: string) { return map.has(k) } delete(k: string) { map.delete(k) } clear() { map.clear() } } }
})

let t: TestDb
type DbModule = typeof import('../src/main/database')
let realDb: DbModule
vi.mock('../src/main/database', () => ({
  getDb: () => t.db,
  cachedStmt: (_key: string, sql: string) => t.db.prepare(sql),
  invalidateGridStmtCache: () => {},
  registerCloseHook: () => {},
  buildGridQuery: (...a: Parameters<DbModule['buildGridQuery']>) => realDb.buildGridQuery(...a),
  getRow: () => null,
}))

import { createLinkedRecord, saveLinkType } from '../src/main/links'
import { exportWorkspaceStarter } from '../src/main/starters'

const fakeEvent = { senderFrame: { parent: null, url: 'app://bundle/index.html' } }
async function invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<{ ok: boolean; data?: T; error?: string }> {
  return await handlers.get(channel)!(fakeEvent, ...args) as { ok: boolean; data?: T; error?: string }
}

beforeAll(async () => {
  t = createTestDb()
  const { registerGridHandlers } = await import('../src/main/ipc/ipc-grid')
  const { registerRowHandlers } = await import('../src/main/ipc/ipc-row')
  registerGridHandlers(); registerRowHandlers()
  realDb = await vi.importActual<DbModule>('../src/main/database')
})

let grid: number
let col: Record<'name' | 'since' | 'status' | 'paid' | 'rent' | 'note' | 'total', number>
const cell = (row: number, column: number) => (t.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(row, column) as { value: string } | undefined)?.value ?? null

beforeEach(() => {
  t = createTestDb()
  const s = seedGrid(t.db, { name: 'Units', rowCount: 0, columnCount: 7, columnTypes: ['text', 'date', 'status', 'checkbox', 'currency', 'text', 'formula'] })
  grid = s.gridId
  const [name, since, status, paid, rent, note, total] = s.columnIds as [number, number, number, number, number, number, number]
  col = { name, since, status, paid, rent, note, total }
  const names = ['Name', 'Since', 'Status', 'Paid', 'Rent', 'Note', 'Total']
  s.columnIds.forEach((id, i) => t.db.prepare('UPDATE columns SET name = ? WHERE id = ?').run(names[i], id))
  t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ options: [{ label: 'Vacant', color: '#22c55e' }, { label: 'Rented', color: '#3b82f6' }] }), status)
})
afterEach(() => cleanupTestDb(t))

describe('what may be saved', () => {
  it('keeps a description of up to 500 characters, blank as none', async () => {
    expect((await invoke(IPC.COLUMN_UPDATE, col.rent, { description: '  The monthly rent.  ' })).ok).toBe(true)
    expect((t.db.prepare('SELECT description FROM columns WHERE id = ?').get(col.rent) as { description: string }).description).toBe('The monthly rent.')
    expect((await invoke(IPC.COLUMN_UPDATE, col.rent, { description: 'x'.repeat(501) })).ok).toBe(false)
    await invoke(IPC.COLUMN_UPDATE, col.rent, { description: '   ' })
    expect((t.db.prepare('SELECT description FROM columns WHERE id = ?').get(col.rent) as { description: string | null }).description).toBeNull()
  })

  it('refuses a starting value a column can\'t start with', async () => {
    expect((await invoke(IPC.COLUMN_UPDATE, col.total, { default_value: '5' })).error).toContain("can't start with a value")
    expect((await invoke(IPC.COLUMN_UPDATE, col.status, { default_value: 'Sold' })).error).toBe('“Sold” isn\'t one of the choices.')
    expect((await invoke(IPC.COLUMN_UPDATE, col.rent, { default_value: 'lots' })).error).toBe('“lots” isn\'t a number.')
    expect((await invoke(IPC.COLUMN_UPDATE, col.since, { default_value: 'tomorrow' })).ok).toBe(false)
    expect(takesDefault('summary')).toBe(false)
    expect(takesDefault('formula')).toBe(false)
    expect(takesDefault('link')).toBe(false)
  })

  it('never throws on a stored default that no longer fits (a removed choice starts blank)', () => {
    expect(startingValue({ column_type: 'status', config: '{"options":["A"]}', default_value: 'B' }, '2026-11-27')).toBeNull()
    expect(startingValue({ column_type: 'date', config: null, default_value: 'Today' }, '2026-11-27')).toBe('2026-11-27')
    expect(startingValue({ column_type: 'date', config: null, default_value: '2026-02-30' }, '2026-11-27')).toBeNull()
    expect(startingValue({ column_type: 'mystery', config: null, default_value: 'x' }, '2026-11-27')).toBeNull()
  })
})

describe('a new record', () => {
  beforeEach(async () => {
    for (const [c, v] of [[col.since, 'today'], [col.status, 'Vacant'], [col.paid, 'true'], [col.rent, '650'], [col.note, 'Call first']] as Array<[number, string]>) {
      expect((await invoke(IPC.COLUMN_UPDATE, c, { default_value: v })).ok).toBe(true)
    }
  })

  it('added in the list starts with each column\'s value', async () => {
    const row = (await invoke<number>(IPC.ROW_CREATE, grid)).data!
    expect([cell(row, col.since), cell(row, col.status), cell(row, col.paid), cell(row, col.rent), cell(row, col.note), cell(row, col.name)])
      .toEqual([localDateString(), 'Vacant', 'true', '650', 'Call first', null])
  })

  it('made from another record\'s page through a link starts with them too, and the name typed stays', () => {
    const other = seedGrid(t.db, { name: 'Renters', rowCount: 1, columnCount: 1 })
    const link = saveLinkType({ from_grid_id: other.gridId, to_grid_id: grid, label_forward: 'Unit', label_backward: 'Renters', cardinality: 'many_to_one' }).id
    const made = createLinkedRecord(link, 'forward', other.rowIds[0]!, 'Unit 9')
    expect(cell(made.rowId, col.name)).toBe('Unit 9')
    expect(cell(made.rowId, col.status)).toBe('Vacant')
  })

  it('that holds only its starting values is still removed as empty; one with a change is kept', async () => {
    const a = (await invoke<number>(IPC.ROW_CREATE, grid)).data!
    expect((await invoke(IPC.ROW_DISCARD_IF_EMPTY, a)).data).toBe(true)
    const b = (await invoke<number>(IPC.ROW_CREATE, grid)).data!
    t.db.prepare('UPDATE cells SET value = ? WHERE row_id = ? AND column_id = ?').run('Rented', b, col.status)
    expect((await invoke(IPC.ROW_DISCARD_IF_EMPTY, b)).data).toBe(false)
  })

  it('"Save my setup…" writes the description and the starting value', async () => {
    await invoke(IPC.COLUMN_UPDATE, col.rent, { description: 'The monthly rent.' })
    const file = exportWorkspaceStarter()
    const rent = file.lists![0]!.columns.find(c => c.name === 'Rent')!
    expect(rent).toMatchObject({ description: 'The monthly rent.', default_value: '650' })
  })
})
