/**
 * Regression tests for Moonshot Phase 2 security & correctness hardening:
 * - Cross-grid search matches active cell values across lists using the `cells` table
 * - Cross-grid ownership guards block mismatched row/tag, row/column format, and row/acuity writes
 * - Trashed attachments cannot be exported via saveAttachmentCopy
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from '../helpers'

const handlers = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => tmpdir(),
    getName: () => 'Pulse Test',
    getVersion: () => '4.0.0-test',
  },
  ipcMain: {
    handle: (ch: string, fn: (...args: unknown[]) => unknown) => { handlers.set(ch, fn) },
    on: () => {},
  },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true, filePath: undefined }) },
  shell: { openPath: async () => '', openExternal: async () => {} },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}))

let testDb: TestDb

vi.mock('../../src/main/database', () => ({
  getDb: () => testDb.db,
  cachedStmt: (_key: string, sql: string) => testDb.db.prepare(sql),
  invalidateGridStmtCache: () => {},
  registerCloseHook: () => {},
  getPortableDataDir: () => tmpdir(),
  getRow: () => null,
}))

vi.mock('../../src/main/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))

import { IPC } from '../../src/shared/ipc-channels'
import { registerRowHandlers } from '../../src/main/ipc/ipc-row'
import { registerCellHandlers } from '../../src/main/ipc/ipc-cell'
import { registerTagHandlers } from '../../src/main/ipc/ipc-tags'
import { registerAcuityHandlers } from '../../src/main/ipc/ipc-acuity'
import { registerContactHandlers } from '../../src/main/ipc/ipc-contacts'
import { registerChecklistHandlers } from '../../src/main/ipc/ipc-checklists'
import { buildSafeSetClause } from '../../src/main/ipc/ipc-utils'
import { undoStageMove } from '../../src/main/stages'
import { saveAttachmentCopy } from '../../src/main/attachment-files'
import { addAttachments } from '../../src/main/attachments'

const fakeEvent = { senderFrame: { parent: null, url: 'app://bundle/index.html' } }

async function invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<{ ok: boolean; data?: T; error?: string }> {
  const fn = handlers.get(channel)
  if (!fn) throw new Error(`Missing handler: ${channel}`)
  return (await fn(fakeEvent, ...args)) as { ok: boolean; data?: T; error?: string }
}

describe('Moonshot security and correctness hardening', () => {
  let tmpDir: string

  beforeEach(() => {
    handlers.clear()
    testDb = createTestDb()
    tmpDir = mkdtempSync(join(tmpdir(), 'pulse-sec-moonshot-'))
    registerRowHandlers()
    registerCellHandlers()
    registerTagHandlers()
    registerAcuityHandlers()
    registerContactHandlers()
    registerChecklistHandlers()
  })

  afterEach(() => {
    cleanupTestDb(testDb)
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('SEARCH_CLIENTS_CROSS_GRID finds records by cell value across lists without SQL errors', async () => {
    const g1 = seedGrid(testDb.db, { name: 'Units', columnCount: 2, rowCount: 1, columnTypes: ['text', 'phone'] })
    const g2 = seedGrid(testDb.db, { name: 'Renters', columnCount: 2, rowCount: 1, columnTypes: ['text', 'phone'] })
    testDb.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(g2.rowIds[0], g2.columnIds[1], '555-867-5309')
    testDb.db.prepare('UPDATE rows SET display_name = ? WHERE id = ?').run('Alex Rivera', g2.rowIds[0])

    const res = await invoke<Array<{ rowId: number; gridId: number; clientName: string }>>(IPC.SEARCH_CLIENTS_CROSS_GRID, '867-5309', 0, g1.gridId)
    expect(res.ok).toBe(true)
    expect(res.data).toHaveLength(1)
    expect(res.data![0]!.rowId).toBe(g2.rowIds[0])
    expect(res.data![0]!.gridId).toBe(g2.gridId)
  })

  it('blocks cross-grid TAG_ASSIGN, CELL_FORMAT_SET, and ACUITY_SET_ROW_LEVEL writes', async () => {
    const g1 = seedGrid(testDb.db, { name: 'List A', columnCount: 1, rowCount: 1 })
    const g2 = seedGrid(testDb.db, { name: 'List B', columnCount: 1, rowCount: 1 })

    const tagId = Number(testDb.db.prepare("INSERT INTO tags (grid_id, name, color) VALUES (?, 'VIP', '#2563EB')").run(g2.gridId).lastInsertRowid)
    expect((await invoke(IPC.TAG_ASSIGN, g1.rowIds[0], tagId)).ok).toBe(false)
    expect((await invoke(IPC.TAG_ASSIGN, g2.rowIds[0], tagId)).ok).toBe(true)

    expect((await invoke(IPC.CELL_FORMAT_SET, g1.rowIds[0], g2.columnIds[0], '[{"op":"equals","value":"x","color":"#ff0"}]')).ok).toBe(false)
    expect((await invoke(IPC.CELL_FORMAT_SET, g1.rowIds[0], g1.columnIds[0], '[{"op":"equals","value":"x","color":"#ff0"}]')).ok).toBe(true)

    const lvlId = Number(testDb.db.prepare("INSERT INTO acuity_levels (grid_id, name, abbreviation, color, points, position) VALUES (?, 'High', 'H', '#ef4444', 5, 0)").run(g2.gridId).lastInsertRowid)
    expect((await invoke(IPC.ACUITY_SET_ROW_LEVEL, g1.rowIds[0], lvlId)).ok).toBe(false)
    expect((await invoke(IPC.ACUITY_SET_ROW_LEVEL, g2.rowIds[0], lvlId)).ok).toBe(true)
  })

  it('refuses to export a soft-deleted attachment via saveAttachmentCopy', async () => {
    const g1 = seedGrid(testDb.db, { name: 'Files List', columnCount: 1, rowCount: 1 })
    const srcFile = join(tmpDir, 'secret.txt')
    writeFileSync(srcFile, 'top secret content')
    const { added } = addAttachments(g1.rowIds[0]!, [srcFile])
    const attId = added[0]!.id
    testDb.db.prepare("UPDATE attachments SET deleted_at = datetime('now') WHERE id = ?").run(attId)

    await expect(saveAttachmentCopy(attId, join(tmpDir, 'out.txt'))).rejects.toThrow(/no longer available/)
  })

  it('buildSafeSetClause skips undefined fields and rejects non-plain objects', () => {
    expect(buildSafeSetClause({ name: 'Units', description: undefined }, ['name', 'description'])).toEqual({
      setClause: 'name = ?',
      values: ['Units'],
    })
    expect(buildSafeSetClause({ name: undefined }, ['name'])).toBeNull()
    expect(buildSafeSetClause(null as unknown as Record<string, unknown>, ['name'])).toBeNull()
    expect(buildSafeSetClause([] as unknown as Record<string, unknown>, ['name'])).toBeNull()
  })

  it('blocks CELL_UPDATE and CELL_FORMAT_SET on soft-deleted rows', async () => {
    const g1 = seedGrid(testDb.db, { name: 'Units', columnCount: 1, rowCount: 1 })
    testDb.db.prepare("UPDATE rows SET deleted_at = datetime('now') WHERE id = ?").run(g1.rowIds[0])

    expect((await invoke(IPC.CELL_UPDATE, g1.rowIds[0], g1.columnIds[0], 'Modified')).ok).toBe(false)
    expect((await invoke(IPC.CELL_FORMAT_SET, g1.rowIds[0], g1.columnIds[0], '[{"op":"equals","value":"x","color":"#ff0"}]')).ok).toBe(false)
  })

  it('blocks CONTACTS_LINK_CLIENT with mismatched grid or soft-deleted row', async () => {
    const g1 = seedGrid(testDb.db, { name: 'Units', columnCount: 1, rowCount: 1 })
    const g2 = seedGrid(testDb.db, { name: 'Vendors', columnCount: 1, rowCount: 1 })
    const provId = Number(testDb.db.prepare("INSERT INTO providers (name) VALUES ('Acme Plumbing')").run().lastInsertRowid)

    expect((await invoke(IPC.CONTACTS_LINK_CLIENT, provId, g1.rowIds[0], g2.gridId)).ok).toBe(false)
    expect(await invoke(IPC.CONTACTS_LINK_CLIENT, provId, g1.rowIds[0], g1.gridId)).toEqual({ ok: true, data: expect.anything() })

    testDb.db.prepare("UPDATE rows SET deleted_at = datetime('now') WHERE id = ?").run(g2.rowIds[0])
    expect((await invoke(IPC.CONTACTS_LINK_CLIENT, provId, g2.rowIds[0], g2.gridId)).ok).toBe(false)
  })

  it('blocks CHECKLIST_CREATE_ITEM for soft-deleted row or cross-row group_id', async () => {
    const g1 = seedGrid(testDb.db, { name: 'Units', columnCount: 1, rowCount: 2 })
    const grpId = Number(testDb.db.prepare("INSERT INTO checklist_groups (row_id, name, position) VALUES (?, 'Move-in', 0)").run(g1.rowIds[1]).lastInsertRowid)

    expect((await invoke(IPC.CHECKLIST_CREATE_ITEM, g1.rowIds[0], 'Check keys', { group_id: grpId })).ok).toBe(false)
    expect((await invoke(IPC.CHECKLIST_CREATE_ITEM, g1.rowIds[1], 'Check keys', { group_id: grpId })).ok).toBe(true)

    testDb.db.prepare("UPDATE rows SET deleted_at = datetime('now') WHERE id = ?").run(g1.rowIds[0])
    expect((await invoke(IPC.CHECKLIST_CREATE_ITEM, g1.rowIds[0], 'Ghost item')).ok).toBe(false)
  })

  it('blocks undoStageMove across mismatched grids or trashed rows', () => {
    const g1 = seedGrid(testDb.db, { name: 'List A', columnCount: 1, rowCount: 1 })
    const g2 = seedGrid(testDb.db, { name: 'List B', columnCount: 1, rowCount: 1 })
    const move = { previous: 'New', sysLogIds: [], checklistItemIds: [], historyIds: [] }

    expect(() => undoStageMove(g1.rowIds[0]!, g2.columnIds[0]!, move)).toThrow(/can't be undone/)

    testDb.db.prepare("UPDATE rows SET deleted_at = datetime('now') WHERE id = ?").run(g1.rowIds[0])
    expect(() => undoStageMove(g1.rowIds[0]!, g1.columnIds[0]!, move)).toThrow(/can't be undone/)
  })
})
