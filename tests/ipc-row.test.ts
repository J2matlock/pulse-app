/**
 * IPC Row handler tests — tests ROW_* IPC handlers.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, seedGrid, setDbWords, type TestDb } from './helpers'
import { IPC } from '../src/shared/ipc-channels'

// ── Handler capture map ──────────────────────────────────────────────────────
const handlers = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => { const { tmpdir } = require('os'); const { join } = require('path'); return join(tmpdir(), 'pulse-test-row') },
    getName: () => 'Pulse Test',
    getVersion: () => '0.0.0-test',
    commandLine: { appendSwitch: () => {} },
    requestSingleInstanceLock: () => true,
    quit: () => {},
    exit: () => {},
    on: () => {},
    whenReady: () => Promise.resolve(),
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) },
    on: () => {},
  },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: { openPath: async () => '' },
  protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
  net: { fetch: async () => new Response() },
  session: { defaultSession: { webRequest: { onHeadersReceived: () => {} } } },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}))

vi.mock('../src/main/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))

let testDb: TestDb

vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return {
    ...actual,
    getDb: () => testDb.db,
    openDatabase: () => {},
    closeDatabase: () => {},
    cachedStmt: (key: string, sql: string) => testDb.db.prepare(sql),
    getRow: (gridId: number, rowId: number) => {
      const cols = testDb.db.prepare('SELECT id FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Array<{ id: number }>
      if (cols.length === 0) return null
      const query = actual.buildGridQuery(cols.map(c => c.id), true)
      const rows = testDb.db.prepare(query).all(gridId) as Record<string, unknown>[]
      // buildGridQuery aliases r.id as row_id
      return rows.find(r => r.row_id === rowId) ?? null
    },
  }
})

const fakeEvent = { senderFrame: { parent: null, url: 'app://bundle/index.html' } }

async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`No handler registered for channel: ${channel}`)
  return await handler(fakeEvent, ...args)
}

beforeAll(async () => {
  testDb = createTestDb()
  const { registerRowHandlers } = await import('../src/main/ipc/ipc-row')
  registerRowHandlers()
})

beforeEach(() => {
  testDb = createTestDb()
})

afterEach(() => { cleanupTestDb(testDb) })

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('IPC Row — ROW_CREATE', () => {
  it('creates a new row in a grid', async () => {
    const { gridId } = seedGrid(testDb.db, { rowCount: 0, columnCount: 2 })
    const result = await invoke(IPC.ROW_CREATE, gridId) as any
    expect(result.ok).toBe(true)
    expect(typeof result.data).toBe('number')
    const row = testDb.db.prepare('SELECT * FROM rows WHERE id = ?').get(result.data) as any
    expect(row.grid_id).toBe(gridId)
    expect(row.position).toBe(0)
  })

  it('appends new row after existing rows', async () => {
    const { gridId } = seedGrid(testDb.db, { rowCount: 3, columnCount: 1 })
    const result = await invoke(IPC.ROW_CREATE, gridId) as any
    expect(result.ok).toBe(true)
    const row = testDb.db.prepare('SELECT position FROM rows WHERE id = ?').get(result.data) as any
    expect(row.position).toBe(3)
  })

  it('rejects invalid grid ID', async () => {
    const result = await invoke(IPC.ROW_CREATE, -1) as any
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/Invalid ID/i)
  })

  it('rejects non-integer grid ID', async () => {
    const result = await invoke(IPC.ROW_CREATE, 'abc') as any
    expect(result.ok).toBe(false)
  })
})

describe('IPC Row — ROW_GET', () => {
  it('returns a row with cell data', async () => {
    const { gridId, rowIds, columnIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 2 })
    testDb.db.prepare("INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))").run(rowIds[0], columnIds[0], 'Hello')
    const result = await invoke(IPC.ROW_GET, gridId, rowIds[0]) as any
    expect(result.ok).toBe(true)
    expect(result.data).toBeDefined()
    // buildGridQuery aliases r.id as row_id
    expect(result.data.row_id).toBe(rowIds[0])
  })

  it('returns fail for non-existent row', async () => {
    const { gridId } = seedGrid(testDb.db, { rowCount: 0, columnCount: 1 })
    const result = await invoke(IPC.ROW_GET, gridId, 999999) as any
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/not found/i)
  })

  it('rejects invalid IDs', async () => {
    const result = await invoke(IPC.ROW_GET, -1, -1) as any
    expect(result.ok).toBe(false)
  })
})

describe('IPC Row — ROW_DELETE (soft delete)', () => {
  it('soft-deletes a row', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const result = await invoke(IPC.ROW_DELETE, rowIds[0]) as any
    expect(result.ok).toBe(true)
    const row = testDb.db.prepare('SELECT is_active, deleted_at FROM rows WHERE id = ?').get(rowIds[0]) as any
    expect(row.is_active).toBe(0)
    expect(row.deleted_at).not.toBeNull()
  })

  it('creates a system log entry', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    await invoke(IPC.ROW_DELETE, rowIds[0])
    const log = testDb.db.prepare("SELECT * FROM case_log WHERE row_id = ? AND log_type = 'system'").get(rowIds[0]) as any
    expect(log).toBeDefined()
    expect(log.content).toMatch(/trash/i)
  })

  it('rejects invalid ID', async () => {
    const result = await invoke(IPC.ROW_DELETE, 0) as any
    expect(result.ok).toBe(false)
  })
})

describe('IPC Row — ROW_HARD_DELETE', () => {
  it('hard-deletes a recently-created row', async () => {
    const { gridId } = seedGrid(testDb.db, { rowCount: 0, columnCount: 1 })
    const createResult = await invoke(IPC.ROW_CREATE, gridId) as any
    const rowId = createResult.data
    // What no foreign key reaches goes too, like any delete for good
    testDb.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(`note_draft:${rowId}`, '{}')
    const result = await invoke(IPC.ROW_HARD_DELETE, rowId) as any
    expect(result.ok).toBe(true)
    const row = testDb.db.prepare('SELECT * FROM rows WHERE id = ?').get(rowId) as any
    expect(row).toBeUndefined()
    expect(testDb.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(`note_draft:${rowId}`)).toBeUndefined()
  })

  it('rejects hard-delete of old rows', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    // Backdate the created_at
    testDb.db.prepare("UPDATE rows SET created_at = datetime('now', '-2 minutes') WHERE id = ?").run(rowIds[0])
    const result = await invoke(IPC.ROW_HARD_DELETE, rowIds[0]) as any
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/can't be undone any more/)
  })

  it('rejects non-existent row', async () => {
    const result = await invoke(IPC.ROW_HARD_DELETE, 999999) as any
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/not found/i)
  })

  it('rejects invalid ID', async () => {
    const result = await invoke(IPC.ROW_HARD_DELETE, -1) as any
    expect(result.ok).toBe(false)
  })
})

describe('IPC Row — ROW_RESTORE_DELETED', () => {
  it('restores a soft-deleted row', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    await invoke(IPC.ROW_DELETE, rowIds[0])
    const result = await invoke(IPC.ROW_RESTORE_DELETED, rowIds[0]) as any
    expect(result.ok).toBe(true)
    const row = testDb.db.prepare('SELECT is_active, deleted_at FROM rows WHERE id = ?').get(rowIds[0]) as any
    expect(row.is_active).toBe(1)
    expect(row.deleted_at).toBeNull()
  })

  it('brings an archived record back archived, not active', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    await invoke(IPC.ROW_ARCHIVE, rowIds[0], 'Case closed')
    await invoke(IPC.ROW_DELETE, rowIds[0])
    await invoke(IPC.ROW_RESTORE_DELETED, rowIds[0])
    const row = testDb.db.prepare('SELECT is_active, deleted_at, archived_at FROM rows WHERE id = ?').get(rowIds[0]) as any
    expect(row.is_active).toBe(0)
    expect(row.deleted_at).toBeNull()
    expect(row.archived_at).not.toBeNull()
  })

  it('rejects invalid ID', async () => {
    const result = await invoke(IPC.ROW_RESTORE_DELETED, 0) as any
    expect(result.ok).toBe(false)
  })
})

describe('IPC Row — ROW_PURGE', () => {
  it('permanently deletes a soft-deleted row', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    await invoke(IPC.ROW_DELETE, rowIds[0])
    const result = await invoke(IPC.ROW_PURGE, rowIds[0]) as any
    expect(result.ok).toBe(true)
    const row = testDb.db.prepare('SELECT * FROM rows WHERE id = ?').get(rowIds[0])
    expect(row).toBeUndefined()
  })

  it('does nothing for non-deleted rows (no deleted_at)', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const result = await invoke(IPC.ROW_PURGE, rowIds[0]) as any
    expect(result.ok).toBe(true)
    // Row should still exist
    const row = testDb.db.prepare('SELECT * FROM rows WHERE id = ?').get(rowIds[0])
    expect(row).toBeDefined()
  })

  it('takes its values out of deleted columns in the Trash (AUDIT-108)', async () => {
    const { trashColumn } = await import('../src/main/list-trash')
    const { rowIds, columnIds } = seedGrid(testDb.db, { rowCount: 2, columnCount: 2 })
    const col = columnIds[1]!
    testDb.db.prepare("INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, 'kept'), (?, ?, 'secret value')").run(rowIds[0], col, rowIds[1], col)
    const deletedId = testDb.db.transaction(() => { const id = trashColumn(col); testDb.db.prepare('DELETE FROM columns WHERE id = ?').run(col); return id })()
    await invoke(IPC.ROW_DELETE, rowIds[1])
    expect((await invoke(IPC.ROW_PURGE, rowIds[1]) as any).ok).toBe(true)
    const snap = (testDb.db.prepare('SELECT snapshot FROM deleted_columns WHERE id = ?').get(deletedId) as { snapshot: string }).snapshot
    expect(snap).not.toContain('secret')
    expect(snap).toContain('kept')
  })

  it('rejects invalid ID', async () => {
    const result = await invoke(IPC.ROW_PURGE, -1) as any
    expect(result.ok).toBe(false)
  })
})

describe('IPC Row — ROW_GET_DELETED', () => {
  it('returns empty array when no deleted rows', async () => {
    const result = await invoke(IPC.ROW_GET_DELETED) as any
    expect(result.ok).toBe(true)
    expect(result.data).toEqual([])
  })

  it('returns soft-deleted rows', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 2, columnCount: 1 })
    await invoke(IPC.ROW_DELETE, rowIds[0])
    const result = await invoke(IPC.ROW_GET_DELETED) as any
    expect(result.ok).toBe(true)
    expect(result.data).toHaveLength(1)
    expect(result.data[0].id).toBe(rowIds[0])
    expect(result.data[0]).toHaveProperty('grid_name')
  })
})

describe('IPC Row — ROW_ARCHIVE / ROW_UNARCHIVE', () => {
  it('archives a row with reason', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const result = await invoke(IPC.ROW_ARCHIVE, rowIds[0], 'Case closed') as any
    expect(result.ok).toBe(true)
    const row = testDb.db.prepare('SELECT is_active, archived_at, archived_reason FROM rows WHERE id = ?').get(rowIds[0]) as any
    expect(row.is_active).toBe(0)
    expect(row.archived_at).not.toBeNull()
    expect(row.archived_reason).toBe('Case closed')
  })

  it('archives without reason', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const result = await invoke(IPC.ROW_ARCHIVE, rowIds[0]) as any
    expect(result.ok).toBe(true)
  })

  it('rejects reason over 1000 chars', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const result = await invoke(IPC.ROW_ARCHIVE, rowIds[0], 'x'.repeat(1001)) as any
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/Reason too long/i)
  })

  it('unarchives a row', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    await invoke(IPC.ROW_ARCHIVE, rowIds[0], 'test')
    const result = await invoke(IPC.ROW_UNARCHIVE, rowIds[0]) as any
    expect(result.ok).toBe(true)
    const row = testDb.db.prepare('SELECT is_active, archived_at, archived_reason FROM rows WHERE id = ?').get(rowIds[0]) as any
    expect(row.is_active).toBe(1)
    expect(row.archived_at).toBeNull()
    expect(row.archived_reason).toBeNull()
  })

  it('rejects invalid ID for archive', async () => {
    const result = await invoke(IPC.ROW_ARCHIVE, -1) as any
    expect(result.ok).toBe(false)
  })

  it('rejects invalid ID for unarchive', async () => {
    const result = await invoke(IPC.ROW_UNARCHIVE, 0) as any
    expect(result.ok).toBe(false)
  })
})

describe('IPC Row — ROW_ARCHIVE_REASON (a reason added after archiving, Q4)', () => {
  const reasonOf = (id: number) => (testDb.db.prepare('SELECT archived_reason FROM rows WHERE id = ?').get(id) as { archived_reason: string | null }).archived_reason
  const notesOf = (id: number) => testDb.db.prepare("SELECT id, content FROM case_log WHERE row_id = ? AND log_type = 'system' ORDER BY id").all(id) as Array<{ id: number; content: string }>
  beforeEach(() => { setDbWords(testDb.db) })

  it('saves the reason on archived records and adds one note each, returning the note ids', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 2, columnCount: 1 })
    await invoke(IPC.ROW_BULK_ACTION, 'archive', rowIds)
    const res = await invoke(IPC.ROW_ARCHIVE_REASON, rowIds, '  Moved away  ') as { ok: true; data: { noteIds: number[] } }
    expect(res.ok).toBe(true)
    expect(res.data.noteIds).toHaveLength(2)
    for (const id of rowIds) {
      expect(reasonOf(id)).toBe('Moved away')
      // The "archived" note stays as it was; the reason is a note of its own
      expect(notesOf(id).map(n => n.content)).toEqual(['Client archived: Bulk action', 'Reason for archiving: Moved away'])
    }
    expect(res.data.noteIds).toEqual(rowIds.map(id => notesOf(id).at(-1)!.id))
  })

  it('leaves records that are no longer archived, or in the Trash, alone', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 3, columnCount: 1 })
    await invoke(IPC.ROW_ARCHIVE, rowIds[0])
    await invoke(IPC.ROW_ARCHIVE, rowIds[1])
    await invoke(IPC.ROW_UNARCHIVE, rowIds[1])
    await invoke(IPC.ROW_ARCHIVE, rowIds[2])
    await invoke(IPC.ROW_DELETE, rowIds[2])
    const res = await invoke(IPC.ROW_ARCHIVE_REASON, rowIds, 'Done') as { ok: true; data: { noteIds: number[] } }
    expect(res.data.noteIds).toHaveLength(1)
    expect(reasonOf(rowIds[0]!)).toBe('Done')
    expect(reasonOf(rowIds[1]!)).toBeNull()
    expect(notesOf(rowIds[2]!).some(n => n.content.startsWith('Reason for archiving'))).toBe(false)
  })

  it('says so when none of them is archived any more', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const res = await invoke(IPC.ROW_ARCHIVE_REASON, rowIds, 'Done') as { ok: false; error: string }
    expect(res.ok).toBe(false)
    expect(res.error).toBe("That client isn't archived any more, so the reason wasn't saved.")
  })

  it('refuses a blank or too-long reason and bad ids', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    await invoke(IPC.ROW_ARCHIVE, rowIds[0])
    for (const reason of ['', '   ', 'x'.repeat(1001), 42]) {
      const res = await invoke(IPC.ROW_ARCHIVE_REASON, rowIds, reason) as { ok: boolean; error?: string }
      expect(res.ok).toBe(false)
    }
    expect(((await invoke(IPC.ROW_ARCHIVE_REASON, rowIds, 'x'.repeat(1001))) as { error: string }).error).toBe('Keep the reason under 1,000 characters.')
    expect(((await invoke(IPC.ROW_ARCHIVE_REASON, rowIds, 'x'.repeat(1000))) as { ok: boolean }).ok).toBe(true)
    for (const ids of [[], [-1], 'x', [1.5]]) {
      expect(((await invoke(IPC.ROW_ARCHIVE_REASON, ids, 'Done')) as { ok: boolean }).ok).toBe(false)
    }
  })
})

describe('IPC Row — ROW_DUPLICATE', () => {
  it('duplicates a row, copying cells', async () => {
    const { gridId, rowIds, columnIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 2 })
    testDb.db.prepare("INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))").run(rowIds[0], columnIds[1], 'test-value')
    const result = await invoke(IPC.ROW_DUPLICATE, rowIds[0]) as any
    expect(result.ok).toBe(true)
    const newRowId = result.data
    expect(typeof newRowId).toBe('number')
    expect(newRowId).not.toBe(rowIds[0])

    // Check the cell was copied (non-name column)
    const cells = testDb.db.prepare('SELECT * FROM cells WHERE row_id = ?').all(newRowId) as any[]
    const copiedCell = cells.find(c => c.column_id === columnIds[1])
    expect(copiedCell?.value).toBe('test-value')
  })

  it('names the copy "<name> (copy)" and leaves the original alone (C-03)', async () => {
    const { gridId, rowIds, columnIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 2 })
    // columnIds[0] is the name column (is_name_column=1 in seedGrid)
    testDb.db.prepare("INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))").run(rowIds[0], columnIds[0], 'John Doe')
    const result = await invoke(IPC.ROW_DUPLICATE, rowIds[0]) as any
    expect(result.ok).toBe(true)
    const cells = testDb.db.prepare('SELECT * FROM cells WHERE row_id = ? AND column_id = ?').all(result.data, columnIds[0]) as any[]
    expect(cells).toHaveLength(1)
    expect(cells[0].value).toBe('John Doe (copy)')
    const original = testDb.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowIds[0], columnIds[0]) as any
    expect(original.value).toBe('John Doe')
    const names = testDb.db.prepare('SELECT display_name FROM rows WHERE id = ?').get(result.data) as any
    expect(names.display_name).toContain('(copy)')
  })

  it('leaves a date, choice or tag name as it is: "(copy)" would make it unreadable', async () => {
    for (const [type, value] of [['date', '2026-03-04'], ['status', 'Active'], ['tag', '["a"]']] as const) {
      const { rowIds, columnIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1, columnTypes: [type] })
      testDb.db.prepare("INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))").run(rowIds[0], columnIds[0], value)
      const result = await invoke(IPC.ROW_DUPLICATE, rowIds[0]) as any
      expect(testDb.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(result.data, columnIds[0]), type).toEqual({ value })
    }
  })

  it('a copy of a made-up sample entry is sample data too', async () => {
    const { gridId, rowIds } = seedGrid(testDb.db, { rowCount: 2, columnCount: 1 })
    testDb.db.prepare("INSERT INTO sample_rows (row_id, grid_id, fingerprint) VALUES (?, ?, 'x')").run(rowIds[0], gridId)
    const copy = await invoke(IPC.ROW_DUPLICATE, rowIds[0]) as any
    const real = await invoke(IPC.ROW_DUPLICATE, rowIds[1]) as any
    const sample = (testDb.db.prepare('SELECT row_id FROM sample_rows ORDER BY row_id').all() as Array<{ row_id: number }>).map(r => r.row_id)
    expect(sample).toEqual([rowIds[0], copy.data])
    expect(sample).not.toContain(real.data)
  })

  it('leaves a blank name blank on the copy', async () => {
    const { rowIds, columnIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 2 })
    testDb.db.prepare("INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))").run(rowIds[0], columnIds[1], 'kept')
    const result = await invoke(IPC.ROW_DUPLICATE, rowIds[0]) as any
    expect(result.ok).toBe(true)
    expect(testDb.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(result.data, columnIds[0])).toBeUndefined()
    expect((testDb.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(result.data, columnIds[1]) as any).value).toBe('kept')
  })

  it('returns fail for non-existent row', async () => {
    const result = await invoke(IPC.ROW_DUPLICATE, 999999) as any
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/not found/i)
  })

  it('rejects invalid ID', async () => {
    const result = await invoke(IPC.ROW_DUPLICATE, -1) as any
    expect(result.ok).toBe(false)
  })
})

describe('Files on a record: a move takes them, a copy or duplicate leaves them (owner decision, files audit 2026-12-03)', () => {
  it('the moved record keeps every file (same ids, same bytes); copies and duplicates have none, and the count says how many stay', async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import('fs')
    const { tmpdir } = await import('os')
    const { join } = await import('path')
    const { addAttachments, listAttachments, attachmentBytes, countAttachments } = await import('../src/main/attachments')
    const dir = mkdtempSync(join(tmpdir(), 'pulse-move-files-'))
    try {
      const src = seedGrid(testDb.db, { name: 'Source', rowCount: 2, columnCount: 1 })
      const tgt = seedGrid(testDb.db, { name: 'Target', rowCount: 0, columnCount: 1 })
      const [rowId, other] = [src.rowIds[0]!, src.rowIds[1]!]
      const pdf = join(dir, 'court order.pdf'), txt = join(dir, 'visit.txt')
      writeFileSync(pdf, '%PDF-1.7\nmade up\n'); writeFileSync(txt, 'Home visit notes')
      const added = addAttachments(rowId, [pdf, txt]).added.map(a => a.id).sort()
      addAttachments(other, [txt])
      expect(countAttachments([rowId])).toBe(2)
      expect(countAttachments([rowId, other])).toBe(3)

      const copy = await invoke(IPC.ROW_COPY_TO_GRID, rowId, tgt.gridId) as any
      const dup = await invoke(IPC.ROW_DUPLICATE, rowId) as any
      expect(listAttachments(copy.data)).toEqual([])
      expect(listAttachments(dup.data)).toEqual([])
      expect(countAttachments([copy.data, dup.data])).toBe(0)

      expect((await invoke(IPC.ROW_MOVE_TO_GRID, rowId, tgt.gridId) as any).ok).toBe(true)
      const moved = listAttachments(rowId)
      expect(moved.map(a => a.id).sort()).toEqual(added)
      expect(attachmentBytes(moved.find(a => a.file_name === 'visit.txt')!.id).toString()).toBe('Home visit notes')
      // And back again
      await invoke(IPC.ROW_MOVE_TO_GRID, rowId, src.gridId)
      expect(listAttachments(rowId).map(a => a.id).sort()).toEqual(added)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the count leaves out removed files and holds for many records at once', async () => {
    const { countAttachments } = await import('../src/main/attachments')
    const { rowIds } = seedGrid(testDb.db, { rowCount: 2, columnCount: 1 })
    const put = testDb.db.prepare("INSERT INTO attachments (row_id, file_name, mime_type, size_bytes, sha256, created_at, deleted_at) VALUES (?, 'a.txt', 'text/plain', 1, 'x', datetime('now'), ?)")
    put.run(rowIds[0], null); put.run(rowIds[0], '2026-12-01 10:00:00'); put.run(rowIds[1], null)
    expect(countAttachments([rowIds[0]!])).toBe(1)
    // More ids than one slice of 500, most of them for nothing
    expect(countAttachments([...Array.from({ length: 1200 }, (_, i) => 900000 + i), rowIds[0]!, rowIds[1]!])).toBe(2)
  })
})

describe('IPC Row — ROW_MOVE_TO_GRID', () => {
  it('moves a row to another grid', async () => {
    const src = seedGrid(testDb.db, { name: 'Source', rowCount: 1, columnCount: 2 })
    const tgt = seedGrid(testDb.db, { name: 'Target', rowCount: 0, columnCount: 2 })
    testDb.db.prepare("INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))").run(src.rowIds[0], src.columnIds[0], 'Alice')

    const result = await invoke(IPC.ROW_MOVE_TO_GRID, src.rowIds[0], tgt.gridId) as any
    expect(result.ok).toBe(true)
    expect(result.data.rowId).toBe(src.rowIds[0]) // Same row ID preserved

    const row = testDb.db.prepare('SELECT grid_id FROM rows WHERE id = ?').get(src.rowIds[0]) as any
    expect(row.grid_id).toBe(tgt.gridId)
  })

  it('two source columns with one name ("Phone", "phone") move and copy without colliding (bug sweep S3)', async () => {
    const src = seedGrid(testDb.db, { name: 'Waitlist', rowCount: 1, columnCount: 3 })
    const tgt = seedGrid(testDb.db, { name: 'Active', rowCount: 0, columnCount: 2 })
    testDb.db.prepare("UPDATE columns SET name = 'Name' WHERE id IN (?, ?)").run(src.columnIds[0], tgt.columnIds[0])
    testDb.db.prepare("UPDATE columns SET name = 'Phone' WHERE id IN (?, ?)").run(src.columnIds[1], tgt.columnIds[1])
    testDb.db.prepare("UPDATE columns SET name = 'phone' WHERE id = ?").run(src.columnIds[2])
    const rowId = src.rowIds[0]!
    const put = testDb.db.prepare("INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))")
    put.run(rowId, src.columnIds[0], 'Alice'); put.run(rowId, src.columnIds[1], '555-0100'); put.run(rowId, src.columnIds[2], '555-0199')

    const copy = await invoke(IPC.ROW_COPY_TO_GRID, rowId, tgt.gridId) as any
    expect(copy.ok).toBe(true)
    expect(testDb.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(copy.data, tgt.columnIds[1])).toEqual({ value: '555-0100' })

    expect((await invoke(IPC.ROW_MOVE_TO_GRID, rowId, tgt.gridId) as any).ok).toBe(true)
    expect(testDb.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, tgt.columnIds[1])).toEqual({ value: '555-0100' })
    // The second one waits, and comes back on a move back
    expect(testDb.db.prepare('SELECT value FROM parked_cells WHERE row_id = ? AND column_id = ?').get(rowId, src.columnIds[2])).toEqual({ value: '555-0199' })
    await invoke(IPC.ROW_MOVE_TO_GRID, rowId, src.gridId)
    expect(testDb.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, src.columnIds[2])).toEqual({ value: '555-0199' })
  })

  it('parks values for columns the target lacks and brings them back on a move back (G-18)', async () => {
    const src = seedGrid(testDb.db, { name: 'Waitlist', rowCount: 1, columnCount: 2 })
    const tgt = seedGrid(testDb.db, { name: 'Active', rowCount: 0, columnCount: 1 })
    testDb.db.prepare("UPDATE columns SET name = 'Name' WHERE id IN (?, ?)").run(src.columnIds[0], tgt.columnIds[0])
    testDb.db.prepare("UPDATE columns SET name = 'Gate code' WHERE id = ?").run(src.columnIds[1])
    const rowId = src.rowIds[0]!
    const put = testDb.db.prepare("INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))")
    put.run(rowId, src.columnIds[0], 'Alice')
    const gate = Number(put.run(rowId, src.columnIds[1], '4321').lastInsertRowid)
    testDb.db.prepare("INSERT INTO cell_history (cell_id, row_id, column_id, old_value, new_value, changed_at) VALUES (?, ?, ?, '1111', '4321', '2026-01-02 10:00:00')").run(gate, rowId, src.columnIds[1])

    await invoke(IPC.ROW_MOVE_TO_GRID, rowId, tgt.gridId)
    expect(testDb.db.prepare('SELECT COUNT(*) AS n FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, src.columnIds[1])).toEqual({ n: 0 })
    expect(testDb.db.prepare('SELECT value FROM parked_cells WHERE row_id = ?').get(rowId)).toEqual({ value: '4321' })

    await invoke(IPC.ROW_MOVE_TO_GRID, rowId, src.gridId)
    expect(testDb.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, src.columnIds[1])).toEqual({ value: '4321' })
    expect(testDb.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, src.columnIds[0])).toEqual({ value: 'Alice' })
    expect(testDb.db.prepare('SELECT old_value, new_value, changed_at FROM cell_history WHERE row_id = ? AND column_id = ?').all(rowId, src.columnIds[1]))
      .toEqual([{ old_value: '1111', new_value: '4321', changed_at: '2026-01-02 10:00:00' }])
    expect(testDb.db.prepare('SELECT COUNT(*) AS n FROM parked_cells').get()).toEqual({ n: 0 })
  })

  it('a deadline\'s finished mark, done steps and extension follow it to the same-named column (polish R6)', async () => {
    const src = seedGrid(testDb.db, { name: 'Intake', rowCount: 1, columnCount: 2, columnTypes: ['text', 'deadline'] })
    const tgt = seedGrid(testDb.db, { name: 'Active', rowCount: 0, columnCount: 2, columnTypes: ['text', 'deadline'] })
    testDb.db.prepare("UPDATE columns SET name = 'Background check' WHERE id IN (?, ?)").run(src.columnIds[1], tgt.columnIds[1])
    const rowId = src.rowIds[0]!
    const [from, to] = [src.columnIds[1]!, tgt.columnIds[1]!]
    testDb.db.prepare("INSERT INTO deadline_done (row_id, column_id, done_for) VALUES (?, ?, 'once')").run(rowId, from)
    testDb.db.prepare("INSERT INTO deadline_progress (row_id, column_id, step, done_at) VALUES (?, ?, 1, '2026-10-01')").run(rowId, from)
    testDb.db.prepare("INSERT INTO deadline_extensions (row_id, column_id, original_due, new_due, reason) VALUES (?, ?, '2026-10-05', '2026-10-20', 'Waiting on county')").run(rowId, from)

    await invoke(IPC.ROW_MOVE_TO_GRID, rowId, tgt.gridId)
    for (const table of ['deadline_done', 'deadline_progress', 'deadline_extensions']) {
      expect(testDb.db.prepare(`SELECT column_id FROM ${table} WHERE row_id = ?`).all(rowId)).toEqual([{ column_id: to }])
    }
  })

  it('returns same rowId when moving to same grid', async () => {
    const { gridId, rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const result = await invoke(IPC.ROW_MOVE_TO_GRID, rowIds[0], gridId) as any
    expect(result.ok).toBe(true)
    expect(result.data.rowId).toBe(rowIds[0])
  })

  it('rejects non-existent row', async () => {
    const { gridId } = seedGrid(testDb.db, { rowCount: 0, columnCount: 1 })
    const result = await invoke(IPC.ROW_MOVE_TO_GRID, 999999, gridId) as any
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/not found/i)
  })

  it('rejects invalid IDs', async () => {
    const result = await invoke(IPC.ROW_MOVE_TO_GRID, -1, -1) as any
    expect(result.ok).toBe(false)
  })

  it('Undo (a move back with what the move took away) brings back the links and priority the move removed', async () => {
    const db = testDb.db
    const renters = seedGrid(db, { name: 'Renters', rowCount: 1, columnCount: 1 })
    const past = seedGrid(db, { name: 'Past renters', rowCount: 0, columnCount: 1 })
    const units = seedGrid(db, { name: 'Units', rowCount: 1, columnCount: 1 })
    const rowId = renters.rowIds[0]!
    const unitId = units.rowIds[0]!
    const typeId = Number(db.prepare("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward, cardinality) VALUES (?, ?, 'Unit', 'Renter', 'many_to_one')").run(renters.gridId, units.gridId).lastInsertRowid)
    db.prepare('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)').run(typeId, rowId, unitId)
    const level = Number(db.prepare("INSERT INTO acuity_levels (grid_id, name, abbreviation, points) VALUES (?, 'High', 'H', 3)").run(renters.gridId).lastInsertRowid)
    db.prepare('UPDATE rows SET acuity_level_id = ? WHERE id = ?').run(level, rowId)
    const other = Number(db.prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, 1, datetime('now'), datetime('now'))").run(units.gridId).lastInsertRowid)

    const moved = await invoke(IPC.ROW_MOVE_TO_GRID, rowId, past.gridId) as any
    expect(moved.ok).toBe(true)
    expect(moved.data).toEqual({ rowId, links: [{ typeId, fromRowId: rowId, toRowId: unitId }], acuityLevelId: level })
    expect(db.prepare('SELECT COUNT(*) AS n FROM record_links').get()).toEqual({ n: 0 })

    const back = await invoke(IPC.ROW_MOVE_TO_GRID, rowId, renters.gridId, { links: moved.data.links, acuityLevelId: moved.data.acuityLevelId }) as any
    expect(back.ok).toBe(true)
    expect(db.prepare('SELECT link_type_id, from_row_id, to_row_id FROM record_links').all()).toEqual([{ link_type_id: typeId, from_row_id: rowId, to_row_id: unitId }])
    expect(db.prepare('SELECT acuity_level_id FROM rows WHERE id = ?').get(rowId)).toEqual({ acuity_level_id: level })
    // Nothing else was touched
    expect(db.prepare('SELECT COUNT(*) AS n FROM rows WHERE id IN (?, ?)').get(unitId, other)).toEqual({ n: 2 })
  })

  it('Undo never replaces a link made since: a one-link side that has a newer link keeps it', async () => {
    const db = testDb.db
    const renters = seedGrid(db, { name: 'Renters', rowCount: 2, columnCount: 1 })
    const past = seedGrid(db, { name: 'Past renters', rowCount: 0, columnCount: 1 })
    const units = seedGrid(db, { name: 'Units', rowCount: 1, columnCount: 1 })
    const [ann, ben] = renters.rowIds as [number, number]
    const unitId = units.rowIds[0]!
    const typeId = Number(db.prepare("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward, cardinality) VALUES (?, ?, 'Unit', 'Renter', 'one_to_one')").run(renters.gridId, units.gridId).lastInsertRowid)
    db.prepare('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)').run(typeId, ann, unitId)
    const moved = await invoke(IPC.ROW_MOVE_TO_GRID, ann, past.gridId) as any
    db.prepare('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)').run(typeId, ben, unitId)
    await invoke(IPC.ROW_MOVE_TO_GRID, ann, renters.gridId, { links: moved.data.links, acuityLevelId: null })
    expect(db.prepare('SELECT from_row_id FROM record_links').all()).toEqual([{ from_row_id: ben }])
  })

  it('matches columns by kind too: a value never goes into a same-named auto number, link or summary, and comes back on a move back', async () => {
    const db = testDb.db
    const src = seedGrid(db, { name: 'Intake', rowCount: 1, columnCount: 4, columnTypes: ['text', 'text', 'text', 'text'] })
    const tgt = seedGrid(db, { name: 'Active', rowCount: 0, columnCount: 4, columnTypes: ['text', 'auto_number', 'link', 'summary'] })
    const names = ['Name', 'Case number', 'Owner', 'Balance']
    names.forEach((n, i) => db.prepare('UPDATE columns SET name = ? WHERE id IN (?, ?)').run(n, src.columnIds[i], tgt.columnIds[i]))
    db.prepare("UPDATE columns SET config = ? WHERE id = ?").run(JSON.stringify({ prefix: 'J-', digits: 4 }), tgt.columnIds[1])
    const rowId = src.rowIds[0]!
    const put = db.prepare("INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))")
    ;['Alice', 'ABC-123', 'Jane Smith', '40'].forEach((v, i) => put.run(rowId, src.columnIds[i], v))

    const copy = await invoke(IPC.ROW_COPY_TO_GRID, rowId, tgt.gridId) as any
    expect(copy.ok).toBe(true)
    for (const i of [2, 3]) expect(db.prepare('SELECT COUNT(*) AS n FROM cells WHERE row_id = ? AND column_id = ?').get(copy.data, tgt.columnIds[i])).toEqual({ n: 0 })
    expect((db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(copy.data, tgt.columnIds[1]) as { value: string } | undefined)?.value).not.toBe('ABC-123')

    expect((await invoke(IPC.ROW_MOVE_TO_GRID, rowId, tgt.gridId) as any).ok).toBe(true)
    expect(db.prepare('SELECT column_id, value FROM parked_cells WHERE row_id = ? ORDER BY column_id').all(rowId))
      .toEqual([1, 2, 3].map(i => ({ column_id: src.columnIds[i], value: ['ABC-123', 'Jane Smith', '40'][i - 1] })))
    await invoke(IPC.ROW_MOVE_TO_GRID, rowId, src.gridId)
    expect(db.prepare('SELECT column_id, value FROM cells WHERE row_id = ? ORDER BY column_id').all(rowId))
      .toEqual(src.columnIds.map((id, i) => ({ column_id: id, value: ['Alice', 'ABC-123', 'Jane Smith', '40'][i] })))
  })

  it('a value goes into a different kind of column only when it fits there, as paste checks', async () => {
    const db = testDb.db
    const src = seedGrid(db, { name: 'Intake', rowCount: 2, columnCount: 3, columnTypes: ['text', 'text', 'text'] })
    const tgt = seedGrid(db, { name: 'Active', rowCount: 0, columnCount: 3, columnTypes: ['date', 'dropdown', 'currency'] })
    ;['Review', 'Stage', 'Balance'].forEach((n, i) => db.prepare('UPDATE columns SET name = ? WHERE id IN (?, ?)').run(n, src.columnIds[i], tgt.columnIds[i]))
    db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ options: ['Open', 'Closed'] }), tgt.columnIds[1])
    const put = db.prepare("INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))")
    const [fits, doesNot] = src.rowIds as [number, number]
    ;['2026-03-04', 'Open', '$1,200'].forEach((v, i) => put.run(fits, src.columnIds[i], v))
    ;['Spring 2026', 'Waiting', 'about 40'].forEach((v, i) => put.run(doesNot, src.columnIds[i], v))

    await invoke(IPC.ROW_MOVE_TO_GRID, fits, tgt.gridId)
    await invoke(IPC.ROW_MOVE_TO_GRID, doesNot, tgt.gridId)
    expect(db.prepare('SELECT column_id, value FROM cells WHERE row_id = ? ORDER BY column_id').all(fits))
      .toEqual([{ column_id: tgt.columnIds[0], value: '2026-03-04' }, { column_id: tgt.columnIds[1], value: 'Open' }, { column_id: tgt.columnIds[2], value: '1200' }])
    expect(db.prepare('SELECT COUNT(*) AS n FROM cells WHERE row_id = ?').get(doesNot)).toEqual({ n: 0 })
    expect(db.prepare('SELECT value FROM parked_cells WHERE row_id = ? ORDER BY column_id').all(doesNot).map(r => (r as { value: string }).value))
      .toEqual(['Spring 2026', 'Waiting', 'about 40'])
  })

  it('reads dates and numbers the way the workspace and the column write them (06/10/2026 day first, 12,5 with a decimal comma)', async () => {
    const db = testDb.db
    db.prepare("INSERT INTO settings (key, value) VALUES ('date_format', 'eu') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run()
    const src = seedGrid(db, { name: 'Intake', rowCount: 3, columnCount: 3, columnTypes: ['text', 'text', 'text'] })
    const tgt = seedGrid(db, { name: 'Active', rowCount: 0, columnCount: 3, columnTypes: ['date', 'number', 'currency'] })
    ;['Start date', 'Amount', 'Fee'].forEach((n, i) => db.prepare('UPDATE columns SET name = ? WHERE id IN (?, ?)').run(n, src.columnIds[i], tgt.columnIds[i]))
    const put = db.prepare("INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))")
    const [a, b, c] = src.rowIds as [number, number, number]
    ;['06/10/2026', '12,5', '1.234,50 €'].forEach((v, i) => put.run(a, src.columnIds[i], v))
    ;['13/10/2026', '1.234,5', '7,25'].forEach((v, i) => put.run(b, src.columnIds[i], v))
    put.run(c, src.columnIds[1], '3')

    const copy = await invoke(IPC.ROW_COPY_TO_GRID, a, tgt.gridId) as { ok: boolean; data: number }
    expect(db.prepare('SELECT column_id, value FROM cells WHERE row_id = ? ORDER BY column_id').all(copy.data))
      .toEqual([{ column_id: tgt.columnIds[0], value: '2026-10-06' }, { column_id: tgt.columnIds[1], value: '12.5' }, { column_id: tgt.columnIds[2], value: '1234.5' }])
    await invoke(IPC.ROW_MOVE_TO_GRID, b, tgt.gridId)
    expect(db.prepare('SELECT column_id, value FROM cells WHERE row_id = ? ORDER BY column_id').all(b))
      .toEqual([{ column_id: tgt.columnIds[0], value: '2026-10-13' }, { column_id: tgt.columnIds[1], value: '1234.5' }, { column_id: tgt.columnIds[2], value: '7.25' }])
  })

  it('a date either order reads, in a column that has both kinds, waits for a move back instead of being guessed', async () => {
    const db = testDb.db
    const src = seedGrid(db, { name: 'Intake', rowCount: 3, columnCount: 2, columnTypes: ['text', 'text'] })
    const tgt = seedGrid(db, { name: 'Active', rowCount: 0, columnCount: 2, columnTypes: ['text', 'date'] })
    db.prepare("UPDATE columns SET name = 'Start' WHERE id IN (?, ?)").run(src.columnIds[1], tgt.columnIds[1])
    const put = db.prepare("INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))")
    const [a, b, c] = src.rowIds as [number, number, number]
    put.run(a, src.columnIds[1], '25/03/2026'); put.run(b, src.columnIds[1], '03/25/2026'); put.run(c, src.columnIds[1], '04/05/2026')
    await invoke(IPC.ROW_MOVE_TO_GRID, c, tgt.gridId)
    expect(db.prepare('SELECT COUNT(*) AS n FROM cells WHERE row_id = ? AND column_id = ?').get(c, tgt.columnIds[1])).toEqual({ n: 0 })
    expect(db.prepare('SELECT value FROM parked_cells WHERE row_id = ? AND column_id = ?').get(c, src.columnIds[1])).toEqual({ value: '04/05/2026' })
    await invoke(IPC.ROW_MOVE_TO_GRID, c, src.gridId)
    expect(db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(c, src.columnIds[1])).toEqual({ value: '04/05/2026' })
  })
})

describe('IPC Row — ROW_COPY_TO_GRID', () => {
  it('copies a row to another grid (source row preserved)', async () => {
    const src = seedGrid(testDb.db, { name: 'Source', rowCount: 1, columnCount: 2 })
    const tgt = seedGrid(testDb.db, { name: 'Target', rowCount: 0, columnCount: 2 })
    testDb.db.prepare("INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))").run(src.rowIds[0], src.columnIds[0], 'Bob')

    const result = await invoke(IPC.ROW_COPY_TO_GRID, src.rowIds[0], tgt.gridId) as any
    expect(result.ok).toBe(true)
    const newRowId = result.data
    expect(newRowId).not.toBe(src.rowIds[0])

    // Source row still exists in source grid
    const srcRow = testDb.db.prepare('SELECT grid_id FROM rows WHERE id = ?').get(src.rowIds[0]) as any
    expect(srcRow.grid_id).toBe(src.gridId)

    // New row exists in target grid
    const tgtRow = testDb.db.prepare('SELECT grid_id FROM rows WHERE id = ?').get(newRowId) as any
    expect(tgtRow.grid_id).toBe(tgt.gridId)
  })

  it('rejects non-existent row', async () => {
    const { gridId } = seedGrid(testDb.db, { rowCount: 0, columnCount: 1 })
    const result = await invoke(IPC.ROW_COPY_TO_GRID, 999999, gridId) as any
    expect(result.ok).toBe(false)
  })

  it('rejects invalid IDs', async () => {
    const result = await invoke(IPC.ROW_COPY_TO_GRID, 0, 0) as any
    expect(result.ok).toBe(false)
  })
})

describe('IPC Row — ROW_REORDER', () => {
  it('reorders rows in a grid', async () => {
    const { gridId, rowIds } = seedGrid(testDb.db, { rowCount: 3, columnCount: 1 })
    // Reverse order
    const reversed = [...rowIds].reverse()
    const result = await invoke(IPC.ROW_REORDER, gridId, reversed) as any
    expect(result.ok).toBe(true)

    const rows = testDb.db.prepare('SELECT id, position FROM rows WHERE grid_id = ? ORDER BY position').all(gridId) as any[]
    expect(rows[0].id).toBe(reversed[0])
    expect(rows[1].id).toBe(reversed[1])
    expect(rows[2].id).toBe(reversed[2])
  })

  it('an empty list of records is a no-op, not a SQL error (A22-13)', async () => {
    const { gridId } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const result = await invoke(IPC.ROW_REORDER, gridId, []) as { ok: boolean; data?: unknown }
    expect(result).toEqual({ ok: true, data: true })
  })

  it('rejects invalid grid ID', async () => {
    const result = await invoke(IPC.ROW_REORDER, -1, [1, 2, 3]) as any
    expect(result.ok).toBe(false)
  })

  it('rejects non-array', async () => {
    const { gridId } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const result = await invoke(IPC.ROW_REORDER, gridId, 'not-array') as any
    expect(result.ok).toBe(false)
  })

  it('rejects too many IDs (>5000)', async () => {
    const { gridId } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const bigArray = Array.from({ length: 5001 }, (_, i) => i + 1)
    const result = await invoke(IPC.ROW_REORDER, gridId, bigArray) as any
    expect(result.ok).toBe(false)
  })

  it('rejects non-integer IDs in array', async () => {
    const { gridId } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const result = await invoke(IPC.ROW_REORDER, gridId, [1, 'abc', 3]) as any
    expect(result.ok).toBe(false)
  })
})

describe('IPC Row — ROW_UPDATE', () => {
  it('refuses star values outside the two stored states', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    for (const is_starred of [2, -1, null, '1']) {
      expect(await invoke(IPC.ROW_UPDATE, rowIds[0], { is_starred })).toMatchObject({ ok: false })
    }
    expect(testDb.db.prepare('SELECT is_starred FROM rows WHERE id = ?').get(rowIds[0])).toEqual({ is_starred: 0 })
  })

  it('updates star status', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const result = await invoke(IPC.ROW_UPDATE, rowIds[0], { is_starred: 1 }) as any
    expect(result.ok).toBe(true)
    const row = testDb.db.prepare('SELECT is_starred FROM rows WHERE id = ?').get(rowIds[0]) as any
    expect(row.is_starred).toBe(1)
  })

  it('rejects empty updates', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const result = await invoke(IPC.ROW_UPDATE, rowIds[0], { bogus_field: 42 }) as any
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/No valid fields/i)
  })

  it('rejects invalid ID', async () => {
    const result = await invoke(IPC.ROW_UPDATE, -1, { is_starred: 1 }) as any
    expect(result.ok).toBe(false)
  })
})

describe('IPC Row — ROW_BULK_ACTION', () => {
  it('bulk archives rows', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 3, columnCount: 1 })
    const result = await invoke(IPC.ROW_BULK_ACTION, 'archive', [rowIds[0], rowIds[1]]) as any
    expect(result.ok).toBe(true)
    expect(result.data).toBe(2)
    const archived = testDb.db.prepare('SELECT COUNT(*) as cnt FROM rows WHERE is_active = 0 AND archived_at IS NOT NULL').get() as any
    expect(archived.cnt).toBe(2)
  })

  it('bulk unarchives rows', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 2, columnCount: 1 })
    await invoke(IPC.ROW_BULK_ACTION, 'archive', rowIds)
    const result = await invoke(IPC.ROW_BULK_ACTION, 'unarchive', rowIds) as any
    expect(result.ok).toBe(true)
    const active = testDb.db.prepare('SELECT COUNT(*) as cnt FROM rows WHERE is_active = 1').get() as any
    expect(active.cnt).toBe(2)
  })

  it('bulk deletes (soft-delete) rows', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 2, columnCount: 1 })
    const result = await invoke(IPC.ROW_BULK_ACTION, 'delete', rowIds) as any
    expect(result.ok).toBe(true)
    const deleted = testDb.db.prepare('SELECT COUNT(*) as cnt FROM rows WHERE deleted_at IS NOT NULL').get() as any
    expect(deleted.cnt).toBe(2)
  })

  it('bulk restores trashed rows, keeping archived ones archived (undo of G-34)', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 3, columnCount: 1 })
    await invoke(IPC.ROW_BULK_ACTION, 'archive', [rowIds[0]])
    await invoke(IPC.ROW_BULK_ACTION, 'delete', [rowIds[0], rowIds[1]])
    const result = await invoke(IPC.ROW_BULK_ACTION, 'restore', [rowIds[0], rowIds[1], rowIds[2]]) as any
    expect(result.ok).toBe(true)
    const rows = testDb.db.prepare('SELECT id, is_active, deleted_at FROM rows ORDER BY id').all() as Array<{ id: number; is_active: number; deleted_at: string | null }>
    expect(rows.map(r => [r.is_active, r.deleted_at])).toEqual([[0, null], [1, null], [1, null]])
    // Only the two that were in the trash get a "restored" note
    const logs = testDb.db.prepare("SELECT COUNT(*) AS n FROM case_log WHERE content LIKE '%restored from the Trash'").get() as { n: number }
    expect(logs.n).toBe(2)
  })

  it('rejects invalid action', async () => {
    const result = await invoke(IPC.ROW_BULK_ACTION, 'nuke', [1]) as any
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/Invalid bulk action/i)
  })

  it('rejects empty array', async () => {
    const result = await invoke(IPC.ROW_BULK_ACTION, 'archive', []) as any
    expect(result.ok).toBe(false)
    expect(result.error).toBe('Choose at least one record.')
  })

  it('rejects too many rows (>1000)', async () => {
    const bigArray = Array.from({ length: 1001 }, (_, i) => i + 1)
    const result = await invoke(IPC.ROW_BULK_ACTION, 'archive', bigArray) as any
    expect(result.ok).toBe(false)
    // A plain sentence with the workspace word (AUDIT-156)
    setDbWords(testDb.db)
    const again = await invoke(IPC.ROW_BULK_ACTION, 'archive', bigArray) as any
    expect(again.error).toBe('You can change up to 1,000 clients at once.')
  })

  it('rejects non-integer IDs', async () => {
    const result = await invoke(IPC.ROW_BULK_ACTION, 'archive', [1, 'abc', 3]) as any
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/Invalid row IDs/i)
  })

  it('rejects negative IDs', async () => {
    const result = await invoke(IPC.ROW_BULK_ACTION, 'archive', [-1, 2]) as any
    expect(result.ok).toBe(false)
  })
})

describe('IPC Row — ROW_GET_MANUAL_CONTACTS', () => {
  it('returns empty array when no manual contacts', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const result = await invoke(IPC.ROW_GET_MANUAL_CONTACTS, rowIds[0]) as any
    expect(result.ok).toBe(true)
    expect(result.data).toEqual([])
  })

  it('returns stored contacts', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const contacts = [{ type: 'phone', label: 'Home', value: '555-1234' }]
    testDb.db.prepare('UPDATE rows SET manual_contacts = ? WHERE id = ?').run(JSON.stringify(contacts), rowIds[0])
    const result = await invoke(IPC.ROW_GET_MANUAL_CONTACTS, rowIds[0]) as any
    expect(result.ok).toBe(true)
    expect(result.data).toHaveLength(1)
    expect(result.data[0].value).toBe('555-1234')
  })

  it('returns fail for non-existent row', async () => {
    const result = await invoke(IPC.ROW_GET_MANUAL_CONTACTS, 999999) as any
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/not found/i)
  })

  it('returns empty array for corrupted JSON', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    testDb.db.prepare('UPDATE rows SET manual_contacts = ? WHERE id = ?').run('not-json', rowIds[0])
    const result = await invoke(IPC.ROW_GET_MANUAL_CONTACTS, rowIds[0]) as any
    expect(result.ok).toBe(true)
    expect(result.data).toEqual([])
  })

  it('rejects invalid ID', async () => {
    const result = await invoke(IPC.ROW_GET_MANUAL_CONTACTS, -1) as any
    expect(result.ok).toBe(false)
  })
})

describe('IPC Row — ROW_SET_MANUAL_CONTACTS', () => {
  it('sets manual contacts', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const contacts = [{ type: 'email', label: 'Work', value: 'a@b.com' }]
    const result = await invoke(IPC.ROW_SET_MANUAL_CONTACTS, rowIds[0], contacts) as any
    expect(result.ok).toBe(true)
    const row = testDb.db.prepare('SELECT manual_contacts FROM rows WHERE id = ?').get(rowIds[0]) as any
    expect(JSON.parse(row.manual_contacts)).toEqual(contacts)
  })

  it('rejects more than 50 contacts', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const contacts = Array.from({ length: 51 }, (_, i) => ({ type: 'phone', label: `L${i}`, value: '123' }))
    const result = await invoke(IPC.ROW_SET_MANUAL_CONTACTS, rowIds[0], contacts) as any
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/at most 50/i)
  })

  it('rejects contacts with missing fields', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const result = await invoke(IPC.ROW_SET_MANUAL_CONTACTS, rowIds[0], [{ type: 'phone' }]) as any
    expect(result.ok).toBe(false)
  })

  it('rejects contacts with fields exceeding max lengths', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const result = await invoke(IPC.ROW_SET_MANUAL_CONTACTS, rowIds[0], [{ type: 'x'.repeat(51), label: 'ok', value: 'ok' }]) as any
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/exceed maximum/i)
  })

  it('rejects invalid ID', async () => {
    const result = await invoke(IPC.ROW_SET_MANUAL_CONTACTS, 0, []) as any
    expect(result.ok).toBe(false)
  })
})

describe('IPC Row — SEARCH_CLIENTS_CROSS_GRID', () => {
  it('returns empty for a search over 200 characters (Q-056)', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    testDb.db.prepare('UPDATE rows SET display_name = ? WHERE id = ?').run('A'.repeat(250), rowIds[0])
    expect(((await invoke(IPC.SEARCH_CLIENTS_CROSS_GRID, 'A'.repeat(200))) as any).data.length).toBe(1)
    expect(((await invoke(IPC.SEARCH_CLIENTS_CROSS_GRID, 'A'.repeat(201))) as any).data).toEqual([])
  })

  it('returns empty for search under 2 chars', async () => {
    const result = await invoke(IPC.SEARCH_CLIENTS_CROSS_GRID, 'a') as any
    expect(result.ok).toBe(true)
    expect(result.data).toEqual([])
  })

  it('supports offset parameter', async () => {
    const result = await invoke(IPC.SEARCH_CLIENTS_CROSS_GRID, 'test', 0) as any
    expect(result.ok).toBe(true)
  })

  it('returns empty for non-string search', async () => {
    const result = await invoke(IPC.SEARCH_CLIENTS_CROSS_GRID, 123) as any
    expect(result.ok).toBe(true)
    expect(result.data).toEqual([])
  })

  // The ESCAPE clause used to reach SQL as ESCAPE '' (the template literal ate the backslash), so every search failed
  it('finds records by name, including a literal %', async () => {
    const { gridId, rowIds } = seedGrid(testDb.db, { rowCount: 2, columnCount: 1 })
    testDb.db.prepare('UPDATE rows SET display_name = ? WHERE id = ?').run('Alice Johnson', rowIds[0])
    testDb.db.prepare('UPDATE rows SET display_name = ? WHERE id = ?').run('100% Alice', rowIds[1])
    const result = await invoke(IPC.SEARCH_CLIENTS_CROSS_GRID, 'Alice') as any
    expect(result.ok).toBe(true)
    expect(result.data.map((r: { rowId: number }) => r.rowId).sort()).toEqual([rowIds[0], rowIds[1]].sort())
    expect(result.data[0].gridId).toBe(gridId)
    const pct = await invoke(IPC.SEARCH_CLIENTS_CROSS_GRID, '0% A') as any
    expect(pct.data.map((r: { rowId: number }) => r.rowId)).toEqual([rowIds[1]])
  })

  it('leaves out the open list when asked, so a big one can\'t take all 20 places (palette "Other lists")', async () => {
    const open = seedGrid(testDb.db, { rowCount: 25, columnCount: 1 })
    const other = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    for (const id of open.rowIds) testDb.db.prepare('UPDATE rows SET display_name = ? WHERE id = ?').run(`Ann ${id}`, id)
    testDb.db.prepare('UPDATE rows SET display_name = ? WHERE id = ?').run('Zoe Annabel', other.rowIds[0])
    const all = await invoke(IPC.SEARCH_CLIENTS_CROSS_GRID, 'Ann') as any
    expect(all.data).toHaveLength(20)
    expect(all.data.some((r: { gridId: number }) => r.gridId === other.gridId)).toBe(false)
    const others = await invoke(IPC.SEARCH_CLIENTS_CROSS_GRID, 'Ann', 0, open.gridId) as any
    expect(others.data.map((r: { rowId: number }) => r.rowId)).toEqual([other.rowIds[0]])
    // Anything that isn't a list id leaves nothing out
    expect(((await invoke(IPC.SEARCH_CLIENTS_CROSS_GRID, 'Ann', 0, 'x')) as any).data).toHaveLength(20)
  })

  it('leaves out archived records and records in a deleted list (L-13)', async () => {
    const a = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const b = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    testDb.db.prepare('UPDATE rows SET display_name = ?, is_active = 0 WHERE id = ?').run('Bob Inactive', a.rowIds[0])
    testDb.db.prepare('UPDATE rows SET display_name = ? WHERE id = ?').run('Bob Gone', b.rowIds[0])
    testDb.db.prepare('UPDATE grids SET is_active = 0 WHERE id = ?').run(b.gridId)
    const result = await invoke(IPC.SEARCH_CLIENTS_CROSS_GRID, 'Bob') as any
    expect(result.ok).toBe(true)
    expect(result.data).toHaveLength(0)
  })
})

describe('IPC Row — ROW_PURGE_ALL', () => {
  it('empties the Trash in one call and leaves everything else (X-38)', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 3, columnCount: 1 })
    testDb.db.prepare("UPDATE rows SET deleted_at = datetime('now') WHERE id IN (?, ?)").run(rowIds[0], rowIds[1])
    const result = await invoke(IPC.ROW_PURGE_ALL) as any
    expect(result).toEqual({ ok: true, data: 2 })
    expect(testDb.db.prepare('SELECT id FROM rows').all()).toEqual([{ id: rowIds[2] }])
  })

  it('removes deleted columns and their values too (the Trash page lists them), and nothing else', async () => {
    const { trashColumn } = await import('../src/main/list-trash')
    const { rowIds, columnIds } = seedGrid(testDb.db, { rowCount: 2, columnCount: 3 })
    const col = columnIds[1]!
    const live = columnIds[2]!
    testDb.db.prepare("INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, 'secret value'), (?, ?, 'stays')").run(rowIds[0], col, rowIds[0], live)
    testDb.db.transaction(() => { trashColumn(col); testDb.db.prepare('DELETE FROM columns WHERE id = ?').run(col) })()
    // Only a column in the Trash: emptying it still removes the column
    expect(await invoke(IPC.ROW_PURGE_ALL)).toEqual({ ok: true, data: 0 })
    expect(testDb.db.prepare('SELECT COUNT(*) FROM deleted_columns').pluck().get()).toBe(0)
    expect(testDb.db.prepare('SELECT value FROM cells WHERE column_id = ?').pluck().all(live)).toEqual(['stays'])
    expect(testDb.db.prepare('SELECT COUNT(*) FROM rows').pluck().get()).toBe(2)
    expect(testDb.db.prepare('SELECT COUNT(*) FROM columns').pluck().get()).toBe(2)
  })
})

describe('IPC Row — deleting for good leaves nothing behind (Q-030)', () => {
  const series = (rowId: number) => testDb.db.prepare("INSERT INTO appointment_series (rule, template, materialized_until) VALUES ('{}', json_object('row_id', ?, 'title', 'Secret visit'), '2099-01-01')").run(rowId)
  const seriesRows = () => (testDb.db.prepare('SELECT template FROM appointment_series').all() as Array<{ template: string }>).map(r => JSON.parse(r.template).row_id)

  it('Delete forever removes the record\'s repeating-appointment series and keeps the others', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 2, columnCount: 1 })
    series(rowIds[0]!); series(rowIds[1]!)
    await invoke(IPC.ROW_DELETE, rowIds[0])
    expect(await invoke(IPC.ROW_PURGE, rowIds[0])).toEqual({ ok: true, data: true })
    expect(seriesRows()).toEqual([rowIds[1]])
  })

  it('Delete forever and Empty the Trash remove the record\'s unsent note draft, and keep others', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 3, columnCount: 1 })
    const put = testDb.db.prepare("INSERT INTO settings (key, value) VALUES (?, '{\"text\":\"Visit notes\"}')")
    for (const id of rowIds) put.run(`note_draft:${id}`)
    await invoke(IPC.ROW_DELETE, rowIds[0])
    await invoke(IPC.ROW_PURGE, rowIds[0])
    await invoke(IPC.ROW_DELETE, rowIds[1])
    await invoke(IPC.ROW_PURGE_ALL)
    expect(testDb.db.prepare("SELECT key FROM settings WHERE key LIKE 'note#_draft:%' ESCAPE '#'").pluck().all()).toEqual([`note_draft:${rowIds[2]}`])
  })

  it('Delete forever on a record that is not in the Trash touches nothing', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    series(rowIds[0]!)
    await invoke(IPC.ROW_PURGE, rowIds[0])
    expect(seriesRows()).toEqual([rowIds[0]])
  })

  it('Empty the Trash removes the series and link history only gone records could show', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 3, columnCount: 1 })
    series(rowIds[0]!); series(rowIds[2]!)
    const hist = testDb.db.prepare("INSERT INTO record_link_history (link_type_id, from_row_id, to_row_id, action) VALUES (1, ?, ?, 'add')")
    hist.run(rowIds[0], rowIds[1]); hist.run(rowIds[0], rowIds[2])
    testDb.db.prepare("UPDATE rows SET deleted_at = datetime('now') WHERE id IN (?, ?)").run(rowIds[0], rowIds[1])
    expect(await invoke(IPC.ROW_PURGE_ALL)).toEqual({ ok: true, data: 2 })
    expect(seriesRows()).toEqual([rowIds[2]])
    expect(testDb.db.prepare('SELECT from_row_id, to_row_id FROM record_link_history').all()).toEqual([{ from_row_id: rowIds[0], to_row_id: rowIds[2] }])
  })
})

describe('IPC Row — Trash past the 500 shown (Q-029)', () => {
  it('counts every record in the Trash, and Empty the Trash removes that many', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 501, columnCount: 1 })
    testDb.db.prepare("UPDATE rows SET deleted_at = datetime('now')").run()
    const shown = await invoke(IPC.ROW_GET_DELETED) as any
    expect(shown.data).toHaveLength(500)
    expect(await invoke(IPC.ROW_COUNT_DELETED)).toEqual({ ok: true, data: 501 })
    expect(await invoke(IPC.ROW_PURGE_ALL)).toEqual({ ok: true, data: rowIds.length })
    expect(await invoke(IPC.ROW_COUNT_DELETED)).toEqual({ ok: true, data: 0 })
  })
})

describe('IPC Row — handler registration', () => {
  it('registers all row channels', () => {
    const channels = [
      IPC.ROW_CREATE, IPC.ROW_GET, IPC.ROW_DELETE, IPC.ROW_HARD_DELETE,
      IPC.ROW_RESTORE_DELETED, IPC.ROW_PURGE, IPC.ROW_GET_DELETED, IPC.ROW_COUNT_DELETED,
      IPC.ROW_ARCHIVE, IPC.ROW_UNARCHIVE, IPC.ROW_ARCHIVE_REASON, IPC.ROW_DUPLICATE,
      IPC.ROW_MOVE_TO_GRID, IPC.ROW_COPY_TO_GRID, IPC.ROW_REORDER,
      IPC.ROW_UPDATE, IPC.ROW_BULK_ACTION,
      IPC.ROW_GET_MANUAL_CONTACTS, IPC.ROW_SET_MANUAL_CONTACTS,
      IPC.SEARCH_CLIENTS_CROSS_GRID,
    ]
    for (const ch of channels) {
      expect(handlers.has(ch), `Handler for ${ch} should be registered`).toBe(true)
    }
  })
})

describe('IPC Row — state guards on archive, delete and restore (AUDIT-101)', () => {
  const state = (id: number) => testDb.db.prepare('SELECT is_active, deleted_at IS NOT NULL AS trashed, archived_at IS NOT NULL AS archived FROM rows WHERE id = ?').get(id)
  const systemLogs = (id: number) => (testDb.db.prepare("SELECT COUNT(*) AS n FROM case_log WHERE row_id = ? AND log_type = 'system'").get(id) as { n: number }).n

  it('unarchiving a record that is in the Trash leaves it in the Trash', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const id = rowIds[0]!
    await invoke(IPC.ROW_ARCHIVE, id, 'Done')
    await invoke(IPC.ROW_DELETE, id)
    const logs = systemLogs(id)
    const res = await invoke(IPC.ROW_UNARCHIVE, id) as { ok: boolean }
    expect(res.ok).toBe(false)
    expect(state(id)).toEqual({ is_active: 0, trashed: 1, archived: 1 })
    expect(systemLogs(id)).toBe(logs)
  })

  it('archiving a record that is in the Trash fails and changes nothing', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const id = rowIds[0]!
    await invoke(IPC.ROW_DELETE, id)
    const res = await invoke(IPC.ROW_ARCHIVE, id, 'Done') as { ok: boolean }
    expect(res.ok).toBe(false)
    expect(state(id)).toEqual({ is_active: 0, trashed: 1, archived: 0 })
  })

  it("deleting a record already in the Trash keeps its 30-day clock and doesn't log again", async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const id = rowIds[0]!
    await invoke(IPC.ROW_DELETE, id)
    testDb.db.prepare("UPDATE rows SET deleted_at = '2026-01-01 00:00:00' WHERE id = ?").run(id)
    const res = await invoke(IPC.ROW_DELETE, id) as { ok: boolean }
    expect(res.ok).toBe(true)
    expect(testDb.db.prepare('SELECT deleted_at FROM rows WHERE id = ?').get(id)).toEqual({ deleted_at: '2026-01-01 00:00:00' })
    expect(systemLogs(id)).toBe(1)
  })

  it('restoring a record removed for good says it is no longer available', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const id = rowIds[0]!
    await invoke(IPC.ROW_DELETE, id)
    await invoke(IPC.ROW_PURGE, id)
    const res = await invoke(IPC.ROW_RESTORE_DELETED, id) as { ok: boolean; error?: string }
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/no longer available/)
  })

  it('restoring a record that is not in the Trash is a no-op', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 1, columnCount: 1 })
    const id = rowIds[0]!
    const res = await invoke(IPC.ROW_RESTORE_DELETED, id) as { ok: boolean }
    expect(res.ok).toBe(true)
    expect(systemLogs(id)).toBe(0)
  })

  it('bulk archive, unarchive and delete skip records in the Trash', async () => {
    const { rowIds } = seedGrid(testDb.db, { rowCount: 2, columnCount: 1 })
    const [live, trashed] = rowIds as [number, number]
    await invoke(IPC.ROW_BULK_ACTION, 'delete', [trashed])
    testDb.db.prepare("UPDATE rows SET deleted_at = '2026-01-01 00:00:00' WHERE id = ?").run(trashed)
    await invoke(IPC.ROW_BULK_ACTION, 'archive', [live, trashed])
    expect(state(trashed)).toEqual({ is_active: 0, trashed: 1, archived: 0 })
    await invoke(IPC.ROW_BULK_ACTION, 'unarchive', [live, trashed])
    expect(state(trashed)).toEqual({ is_active: 0, trashed: 1, archived: 0 })
    expect(state(live)).toEqual({ is_active: 1, trashed: 0, archived: 0 })
    await invoke(IPC.ROW_BULK_ACTION, 'delete', [trashed])
    expect(testDb.db.prepare('SELECT deleted_at FROM rows WHERE id = ?').get(trashed)).toEqual({ deleted_at: '2026-01-01 00:00:00' })
    expect(systemLogs(trashed)).toBe(1)
  })
})

describe('IPC Row — ROW_DISCARD_IF_EMPTY (persona study R3)', () => {
  function fresh(columnTypes = ['text', 'auto_number']) {
    const { gridId, columnIds } = seedGrid(testDb.db, { rowCount: 0, columnCount: columnTypes.length, columnTypes })
    const rowId = Number(testDb.db.prepare("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, 0, datetime('now'), datetime('now'))").run(gridId).lastInsertRowid)
    return { gridId, columnIds, rowId }
  }
  const exists = (rowId: number) => !!testDb.db.prepare('SELECT 1 FROM rows WHERE id = ?').get(rowId)
  const discard = async (rowId: number) => (await invoke(IPC.ROW_DISCARD_IF_EMPTY, rowId)) as { ok: boolean; data: boolean }

  it('deletes a record nothing was put in, for good (not to the Trash)', async () => {
    const { rowId } = fresh()
    expect(await discard(rowId)).toEqual({ ok: true, data: true })
    expect(exists(rowId)).toBe(false)
  })

  it("an auto number, a blank cell or Pulse's own log line don't count as something put in", async () => {
    const { rowId, columnIds } = fresh()
    testDb.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, columnIds[1], '17')
    testDb.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, columnIds[0], '  ')
    testDb.db.prepare("INSERT INTO case_log (row_id, content, log_type) VALUES (?, 'Created', 'system')").run(rowId)
    testDb.db.prepare("INSERT INTO scrap_notes (row_id, content) VALUES (?, '<p></p>')").run(rowId)
    expect((await discard(rowId)).data).toBe(true)
    expect(exists(rowId)).toBe(false)
  })

  const keeps: Array<[string, (rowId: number, columnIds: number[], gridId: number) => void]> = [
    ['a typed value', (r, c) => { testDb.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(r, c[0], 'Peterson home') }],
    ['a note', r => { testDb.db.prepare("INSERT INTO case_log (row_id, content, log_type) VALUES (?, 'Visited', 'note')").run(r) }],
    ['a scratch pad', r => { testDb.db.prepare("INSERT INTO scrap_notes (row_id, content) VALUES (?, '<p>Call back</p>')").run(r) }],
    ['a checklist item', r => { testDb.db.prepare("INSERT INTO checklist_items (row_id, title) VALUES (?, 'Fire drill')").run(r) }],
    ['a tag', (r, _c, g) => {
      const tag = Number(testDb.db.prepare("INSERT INTO tags (grid_id, name) VALUES (?, 'Urgent')").run(g).lastInsertRowid)
      testDb.db.prepare('INSERT INTO row_tags (row_id, tag_id) VALUES (?, ?)').run(r, tag)
    }],
    ['a star', r => { testDb.db.prepare('UPDATE rows SET is_starred = 1 WHERE id = ?').run(r) }],
    ['a value typed and then cleared', (r, c) => {
      const cell = Number(testDb.db.prepare("INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, '')").run(r, c[0]).lastInsertRowid)
      testDb.db.prepare("INSERT INTO cell_history (cell_id, row_id, column_id, old_value, new_value) VALUES (?, ?, ?, 'Peterson', '')").run(cell, r, c[0])
    }],
    ['being in the Trash', r => { testDb.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(r) }],
  ]
  for (const [what, put] of keeps) {
    it(`keeps a record with ${what}`, async () => {
      const { rowId, columnIds, gridId } = fresh()
      put(rowId, columnIds, gridId)
      expect(await discard(rowId)).toEqual({ ok: true, data: false })
      expect(exists(rowId)).toBe(true)
    })
  }

  it('a record that is already gone is just false', async () => {
    expect(await discard(999999)).toEqual({ ok: true, data: false })
  })

  it('rejects an invalid id', async () => {
    expect((await discard(-1)).ok).toBe(false)
  })
})

describe('IPC Row — ROW_SEARCH_ELSEWHERE (persona study R3)', () => {
  function home(gridId: number, nameCol: number, name: string, state: 'live' | 'trashed' | 'archived', at = '2026-10-01 10:00:00') {
    const rowId = Number(testDb.db.prepare('INSERT INTO rows (grid_id, position, display_name) VALUES (?, 0, ?)').run(gridId, name).lastInsertRowid)
    testDb.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, nameCol, name)
    if (state === 'trashed') testDb.db.prepare('UPDATE rows SET is_active = 0, deleted_at = ? WHERE id = ?').run(at, rowId)
    if (state === 'archived') testDb.db.prepare('UPDATE rows SET is_active = 0, archived_at = ? WHERE id = ?').run(at, rowId)
    return rowId
  }
  const search = async (gridId: number, q: string) => (await invoke(IPC.ROW_SEARCH_ELSEWHERE, gridId, q)) as { ok: boolean; data: { trashed: { count: number; firstRowId: number | null; firstName: string | null }; archived: { count: number; firstRowId: number | null; firstName: string | null } } }

  it('counts matches in the Trash and in the archive, naming the newest, and never live ones', async () => {
    const { gridId, columnIds } = seedGrid(testDb.db, { rowCount: 0, columnCount: 2 })
    home(gridId, columnIds[0]!, 'Bergstrom live', 'live')
    home(gridId, columnIds[0]!, 'Bergstrom home', 'trashed', '2026-10-01 10:00:00')
    const newest = home(gridId, columnIds[0]!, 'Old Bergstrom place', 'trashed', '2026-10-05 10:00:00')
    const olson = home(gridId, columnIds[0]!, 'Olson home', 'archived')
    const res = await search(gridId, 'BERG')
    expect(res.ok).toBe(true)
    expect(res.data.trashed).toEqual({ count: 2, firstRowId: newest, firstName: 'Old Bergstrom place' })
    expect(res.data.archived).toEqual({ count: 0, firstRowId: null, firstName: null })
    expect((await search(gridId, 'olson')).data.archived).toEqual({ count: 1, firstRowId: olson, firstName: 'Olson home' })
  })

  it('matches other text columns too, and only in the list searched', async () => {
    const { gridId, columnIds } = seedGrid(testDb.db, { rowCount: 0, columnCount: 2 })
    const other = seedGrid(testDb.db, { rowCount: 0, columnCount: 1, name: 'Other' })
    const r = home(gridId, columnIds[0]!, 'Nowak home', 'trashed')
    testDb.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(r, columnIds[1], 'Karl & Jean')
    home(other.gridId, other.columnIds[0]!, 'Karl elsewhere', 'trashed')
    expect((await search(gridId, 'karl')).data.trashed.count).toBe(1)
  })

  it('never reports a match found only in a hidden column, which the list\'s search can\'t show', async () => {
    const { gridId, columnIds } = seedGrid(testDb.db, { rowCount: 0, columnCount: 2 })
    testDb.db.prepare("UPDATE columns SET column_type = 'text', is_visible = 0 WHERE id = ?").run(columnIds[1])
    const r = home(gridId, columnIds[0]!, 'Maria Lopez', 'archived')
    testDb.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(r, columnIds[1], '123-45-6789')
    expect((await search(gridId, '123-45')).data.archived.count).toBe(0)
    testDb.db.prepare('UPDATE columns SET is_visible = 1 WHERE id = ?').run(columnIds[1])
    expect((await search(gridId, '123-45')).data.archived.count).toBe(1)
  })

  it('counts every match, not only the first 50', async () => {
    const { gridId, columnIds } = seedGrid(testDb.db, { rowCount: 0, columnCount: 1 })
    for (let i = 0; i < 60; i++) home(gridId, columnIds[0]!, `Garcia ${i}`, 'trashed')
    expect((await search(gridId, 'garcia')).data.trashed.count).toBe(60)
  })

  it('finds a phone number by its digits and an amount however it is written', async () => {
    const { gridId, columnIds } = seedGrid(testDb.db, { rowCount: 0, columnCount: 3 })
    testDb.db.prepare("UPDATE columns SET column_type = 'phone' WHERE id = ?").run(columnIds[1])
    testDb.db.prepare("UPDATE columns SET column_type = 'currency' WHERE id = ?").run(columnIds[2])
    const r = home(gridId, columnIds[0]!, 'Maria Lopez', 'archived')
    testDb.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(r, columnIds[1], '(555) 555-0113')
    testDb.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(r, columnIds[2], '1200')
    expect((await search(gridId, '5550113')).data.archived.count).toBe(1)
    expect((await search(gridId, '$1,200')).data.archived.count).toBe(1)
  })

  it('treats % and _ as plain characters', async () => {
    const { gridId, columnIds } = seedGrid(testDb.db, { rowCount: 0, columnCount: 1 })
    home(gridId, columnIds[0]!, 'Plain name', 'trashed')
    expect((await search(gridId, '%')).data.trashed.count).toBe(0)
  })

  it('rejects an empty or long search and an invalid list', async () => {
    expect((await search(1, '')).ok).toBe(false)
    expect((await search(1, 'x'.repeat(201))).ok).toBe(false)
    expect((await search(-1, 'berg')).ok).toBe(false)
  })
})

describe('Atomic transfers between lists', () => {
  const transfer = async (...args: unknown[]) => await invoke(IPC.ROW_TRANSFER_MANY, ...args) as { ok: boolean; data: string; error?: string }
  const replay = async (token: string, direction: 'undo' | 'redo') => await invoke(IPC.ROW_TRANSFER_REPLAY, token, direction) as { ok: boolean; error?: string }

  it('restores original text after a conversion, without discarding subsequent edits', async () => {
    const db = testDb.db
    const src = seedGrid(db, { rowCount: 1, columnCount: 1 })
    const tgt = seedGrid(db, { rowCount: 0, columnCount: 1 })
    db.prepare("UPDATE columns SET name = 'Code', column_type = 'text' WHERE id = ?").run(src.columnIds[0])
    db.prepare("UPDATE columns SET name = 'Code', column_type = 'number' WHERE id = ?").run(tgt.columnIds[0])
    db.prepare("INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, '00123')").run(src.rowIds[0], src.columnIds[0])
    const read = () => db.prepare('SELECT value FROM cells WHERE row_id = ?').pluck().get(src.rowIds[0])
    const moved = await transfer('move', src.gridId, tgt.gridId, src.rowIds)
    expect(moved.ok, moved.error).toBe(true)
    for (let i = 0; i < 2; i++) {
      expect(read()).toBe('123')
      expect((await replay(moved.data, 'undo')).ok).toBe(true)
      expect(read()).toBe('00123')
      expect((await replay(moved.data, 'redo')).ok).toBe(true)
    }
    db.prepare("UPDATE cells SET value = '456' WHERE row_id = ?").run(src.rowIds[0])
    expect((await replay(moved.data, 'undo')).ok).toBe(true)
    expect(read()).toBe('456')
  })

  it.each([false, true])('restores self-list links through retries and repeated cycles (separate groups %s)', async separate => {
    const db = testDb.db
    const src = seedGrid(db, { rowCount: 2 })
    const tgt = seedGrid(db, { rowCount: 0 })
    const typeId = db.prepare("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward, cardinality) VALUES (?, ?, 'Parent', 'Children', 'many_to_one')").run(src.gridId, src.gridId).lastInsertRowid
    db.prepare('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)').run(typeId, ...src.rowIds)
    const links = () => db.prepare('SELECT from_row_id, to_row_id FROM record_links').all()
    const original = links()
    const grids = () => db.prepare('SELECT grid_id FROM rows ORDER BY id').all().map(r => (r as { grid_id: number }).grid_id)
    const tokens: string[] = []
    for (const group of separate ? src.rowIds.map(id => [id]) : [src.rowIds]) {
      const moved = await transfer('move', src.gridId, tgt.gridId, group)
      expect(moved.ok, moved.error).toBe(true)
      tokens.push(moved.data)
    }
    db.exec(`CREATE TEMP TRIGGER stop_move BEFORE UPDATE OF grid_id ON rows WHEN old.id = ${src.rowIds[1]} BEGIN SELECT RAISE(ABORT, 'busy'); END`)
    expect((await replay(tokens.at(-1)!, 'undo')).ok).toBe(false)
    db.exec('DROP TRIGGER stop_move')
    for (let i = 0; i < 2; ++i) {
      expect(grids()).toEqual([tgt.gridId, tgt.gridId])
      expect(links()).toEqual([])
      for (const token of [...tokens].reverse()) expect((await replay(token, 'undo')).ok).toBe(true)
      expect(grids()).toEqual([src.gridId, src.gridId])
      expect(links()).toEqual(original)
      for (const token of tokens) expect((await replay(token, 'redo')).ok).toBe(true)
    }
  })

  it('checks the oldest group before undoing the newest one', async () => {
    const db = testDb.db
    const src = seedGrid(db, { rowCount: 2 })
    const tgt = seedGrid(db, { rowCount: 0 })
    const first = await transfer('move', src.gridId, tgt.gridId, [src.rowIds[0]])
    const last = await transfer('move', src.gridId, tgt.gridId, [src.rowIds[1]])
    const undo = (oldest: string) => invoke(IPC.ROW_TRANSFER_REPLAY, last.data, 'undo', oldest)
    expect(await undo('a'.repeat(36))).toMatchObject({ ok: false, error: expect.stringContaining('Check both lists') })
    expect(db.prepare('SELECT COUNT(*) AS n FROM rows WHERE grid_id = ?').get(tgt.gridId)).toEqual({ n: 2 })
    expect(await undo(first.data)).toMatchObject({ ok: true })
    expect((await replay(first.data, 'undo')).ok).toBe(true)
  })

  it('rejects duplicate, stale or foreign selections, malformed tokens, and read-only requests', async () => {
    const db = testDb.db
    const src = seedGrid(db, { rowCount: 2 })
    const tgt = seedGrid(db, { rowCount: 1 })
    for (const ids of [[], [0], [src.rowIds[0], src.rowIds[0]], [...src.rowIds, ...tgt.rowIds], [src.rowIds[0], 9999]]) {
      expect((await transfer('copy', src.gridId, tgt.gridId, ids)).ok).toBe(false)
    }
    expect((await replay('invalid', 'undo')).ok).toBe(false)
    const { registerReadOnlyChecker } = await import('../src/main/ipc/ipc-utils')
    registerReadOnlyChecker(() => true)
    try { expect((await transfer('move', src.gridId, tgt.gridId, src.rowIds)).ok).toBe(false) }
    finally { registerReadOnlyChecker(null) }
    expect(db.prepare('SELECT COUNT(*) AS n FROM rows WHERE grid_id = ?').get(tgt.gridId)).toEqual({ n: 1 })
  })

  it('rolls back an interrupted copy and restores exactly the successful copies', async () => {
    const db = testDb.db
    const src = seedGrid(db, { rowCount: 2 })
    const tgt = seedGrid(db, { rowCount: 0 })
    const copies = () => db.prepare('SELECT id FROM rows WHERE grid_id = ? AND deleted_at IS NULL ORDER BY id').all(tgt.gridId)
    db.exec("CREATE TEMP TRIGGER stop_copy BEFORE INSERT ON rows WHEN new.position = 1 BEGIN SELECT RAISE(ABORT, 'busy'); END")
    expect((await transfer('copy', src.gridId, tgt.gridId, src.rowIds)).ok).toBe(false)
    expect(copies()).toEqual([])
    db.exec('DROP TRIGGER stop_copy')
    const copied = await transfer('copy', src.gridId, tgt.gridId, src.rowIds)
    expect(copied.ok, copied.error).toBe(true)
    const ids = copies()
    expect(ids).toHaveLength(2)
    expect((await replay(copied.data, 'undo')).ok).toBe(true)
    expect(copies()).toEqual([])
    expect((await replay(copied.data, 'redo')).ok).toBe(true)
    expect(copies()).toEqual(ids)
  })
})
