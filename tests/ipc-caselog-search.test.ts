/**
 * 1.31: note search, "oldest first" and paging run in the database, so they
 * cover every note on a record, not just the loaded page.
 */
import { describe, it, expect, beforeEach, afterEach, vi, beforeAll } from 'vitest'
import type { Database } from 'better-sqlite3-multiple-ciphers'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'
import { IPC } from '../src/shared/ipc-channels'
import { checklistLogLine, isChecklistLogLine, LOG_FILTER_CHANGES, LOG_FILTER_CHECKLIST } from '../src/shared/checklistLog'

// ── Handler capture map ──────────────────────────────────────────────────────
const handlers = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => { const { tmpdir } = require('os'); const { join } = require('path'); return join(tmpdir(), 'pulse-test-caselog-search') },
    getName: () => 'Pulse Test',
    getVersion: () => '0.0.0-test',
    commandLine: { appendSwitch: () => {} },
    requestSingleInstanceLock: () => true,
    quit: () => {}, exit: () => {}, on: () => {},
    whenReady: () => Promise.resolve(),
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) },
    on: () => {},
  },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true, filePath: undefined }) },
  shell: { openPath: async () => '', openExternal: async () => {} },
  protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
  net: { fetch: async () => new Response() },
  session: { defaultSession: { webRequest: { onHeadersReceived: () => {} } } },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}))

vi.mock('../src/main/index', () => ({ startScheduledBackup: () => {}, stopScheduledBackup: () => {} }))

vi.mock('electron-store', () => {
  const map = new Map<string, unknown>()
  return { default: class { get(k: string, d?: unknown) { return map.has(k) ? map.get(k) : d } set(k: string | Record<string, unknown>, v?: unknown) { if (typeof k === 'object') { for (const [key, val] of Object.entries(k)) map.set(key, val) } else { map.set(k, v) } } has(k: string) { return map.has(k) } delete(k: string) { map.delete(k) } clear() { map.clear() } } }
})

let testDb: TestDb

vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return {
    ...actual,
    getDb: () => testDb.db,
    openDatabase: () => {},
    closeDatabase: () => {},
    resolveDatabasePath: () => '/tmp/test.db',
    cachedStmt: (key: string, sql: string) => testDb.db.prepare(sql),
    upsertCell: (rowId: number, columnId: number, value: string | null) => {
      testDb.db.prepare(`INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now')) ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(rowId, columnId, value)
    },
  }
})

const fakeEvent = { senderFrame: { parent: null, url: 'app://bundle/index.html' } }

async function invoke(channel: string, ...args: unknown[]): Promise<any> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`No handler for: ${channel}`)
  return await handler(fakeEvent, ...args)
}

let rowId: number

beforeAll(async () => {
  testDb = createTestDb()
  const { registerCaseLogHandlers } = await import('../src/main/ipc/ipc-caselog')
  registerCaseLogHandlers()
})

beforeEach(() => {
  testDb = createTestDb()
  rowId = seedGrid(testDb.db, { rowCount: 1 }).rowIds[0]!
  const add = testDb.db.prepare("INSERT INTO case_log (row_id, content, log_type, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
  // 300 notes over 300 days; the oldest mentions the hospital
  for (let i = 0; i < 300; i++) {
    const day = new Date(2024, 0, 1 + i).toISOString().slice(0, 10) + ' 10:00:00'
    add.run(rowId, i === 0 ? 'Went to the hospital with Maria' : `Routine call ${i}`, i % 2 ? 'phone' : 'visit', day, day)
  }
  add.run(rowId, 'Stage changed to Active', 'system', '2024-12-31 10:00:00', '2024-12-31 10:00:00')
  add.run(rowId, 'Dues are 50% of income', 'note', '2024-12-30 10:00:00', '2024-12-30 10:00:00')
})

afterEach(() => { cleanupTestDb(testDb) })

describe('CASE_LOG_GET search and sort', () => {
  it('finds an old note that is far past the first page', async () => {
    const res = await invoke(IPC.CASE_LOG_GET, rowId, false, false, 51, 0, { query: 'hospital' })
    expect(res.data.map((e: { content: string }) => e.content)).toEqual(['Went to the hospital with Maria'])
    expect((await invoke(IPC.CASE_LOG_COUNT, rowId, false, false, { query: 'hospital' })).data).toBe(1)
  })

  it('treats % and _ in a search as ordinary characters', async () => {
    const res = await invoke(IPC.CASE_LOG_GET, rowId, false, false, 51, 0, { query: '50%' })
    expect(res.data.map((e: { content: string }) => e.content)).toEqual(['Dues are 50% of income'])
    expect((await invoke(IPC.CASE_LOG_GET, rowId, false, false, 51, 0, { query: '_' })).data).toEqual([])
  })

  it('sorts oldest first across all notes', async () => {
    const res = await invoke(IPC.CASE_LOG_GET, rowId, false, false, 3, 0, { oldestFirst: true })
    expect(res.data[0].content).toBe('Went to the hospital with Maria')
  })

  it('counts all notes, with or without system entries, and filters by kind', async () => {
    expect((await invoke(IPC.CASE_LOG_COUNT, rowId, false, false)).data).toBe(301)
    expect((await invoke(IPC.CASE_LOG_COUNT, rowId, true, false)).data).toBe(302)
    expect((await invoke(IPC.CASE_LOG_COUNT, rowId, true, false, { logType: 'phone' })).data).toBe(150)
    const page = await invoke(IPC.CASE_LOG_GET, rowId, true, false, 1000, 250, { logType: 'visit' })
    expect(page.data.every((e: { log_type: string }) => e.log_type === 'visit')).toBe(true)
  })

  it('CASE_LOG_COUNTS answers what the four CASE_LOG_COUNT calls did, voided and change entries included', async () => {
    testDb.db.prepare("UPDATE case_log SET voided_at = datetime('now'), voided_reason = 'Wrong record' WHERE row_id = ? AND content = 'Dues are 50% of income'").run(rowId)
    testDb.db.prepare("INSERT INTO case_log (row_id, content, log_type, created_at, updated_at, voided_at) VALUES (?, 'Old change', 'system', '2024-01-01 10:00:00', '2024-01-01 10:00:00', '2024-01-02 10:00:00')").run(rowId)
    const count = async (...args: unknown[]) => (await invoke(IPC.CASE_LOG_COUNT, rowId, ...args)).data as number
    const filters: Array<[boolean, boolean, Record<string, unknown>?]> = [
      [false, false], [true, false], [true, true], [false, true], [true, false, { logType: 'phone' }], [false, false, { query: 'hospital' }],
    ]
    for (const [includeSystem, includeVoided, opts] of filters) {
      const res = await invoke(IPC.CASE_LOG_COUNTS, rowId, includeSystem, includeVoided, opts)
      expect(res.ok).toBe(true)
      expect(res.data).toEqual({
        total: await count(includeSystem, includeVoided, opts),
        changes: await count(true, false, { logType: 'system' }),
        checklist: await count(true, false, { logType: LOG_FILTER_CHECKLIST }),
        voided: await count(true, true) - await count(true, false),
      })
    }
    expect((await invoke(IPC.CASE_LOG_COUNTS, rowId)).data).toEqual({ total: 300, changes: 1, checklist: 0, voided: 2 })
    expect((await invoke(IPC.CASE_LOG_COUNTS, -1)).ok).toBe(false)
  })

  describe('checklist lines apart from column changes', () => {
    const contents = (res: { data: Array<{ content: string }> }) => res.data.map(e => e.content)
    beforeEach(() => {
      const add = testDb.db.prepare("INSERT INTO case_log (row_id, content, log_type, created_at, updated_at, voided_at) VALUES (?, ?, ?, ?, ?, ?)")
      // Written the way Pulse has always written them (an install from before this filter has these rows)
      add.run(rowId, 'Completed checklist item: Call doctor', 'system', '2025-02-01 10:00:00', '2025-02-01 10:00:00', null)
      add.run(rowId, 'Reopened checklist item: Call doctor', 'system', '2025-02-02 10:00:00', '2025-02-02 10:00:00', null)
      add.run(rowId, checklistLogLine(true, 'Send the release form'), 'system', '2025-02-03 10:00:00', '2025-02-03 10:00:00', null)
      // Look-alikes that aren't checklist lines: a note someone typed, and a change whose text only contains the words
      add.run(rowId, 'Completed checklist item: typed by hand', 'note', '2025-02-04 10:00:00', '2025-02-04 10:00:00', null)
      add.run(rowId, 'Status changed to "Completed checklist item: x"', 'system', '2025-02-05 10:00:00', '2025-02-05 10:00:00', null)
      add.run(rowId, 'completed checklist item: lower case', 'system', '2025-02-06 10:00:00', '2025-02-06 10:00:00', null)
    })

    it('"Checklist items only" lists the ticks and un-ticks, newest or oldest first, with paging, search and the count agreeing', async () => {
      const opts = { logType: LOG_FILTER_CHECKLIST }
      const all = await invoke(IPC.CASE_LOG_GET, rowId, true, false, 50, 0, opts)
      expect(contents(all)).toEqual(['Completed checklist item: Send the release form', 'Reopened checklist item: Call doctor', 'Completed checklist item: Call doctor'])
      expect(all.data.every((e: { log_type: string; content: string }) => isChecklistLogLine(e))).toBe(true)
      // Paging: two pages make the same list
      const p1 = await invoke(IPC.CASE_LOG_GET, rowId, true, false, 2, 0, opts)
      const p2 = await invoke(IPC.CASE_LOG_GET, rowId, true, false, 2, 2, opts)
      expect([...contents(p1), ...contents(p2)]).toEqual(contents(all))
      const oldest = await invoke(IPC.CASE_LOG_GET, rowId, true, false, 50, 0, { ...opts, oldestFirst: true })
      expect(contents(oldest)).toEqual([...contents(all)].reverse())
      const search = await invoke(IPC.CASE_LOG_GET, rowId, true, false, 50, 0, { ...opts, query: 'doctor' })
      expect(contents(search)).toEqual(['Reopened checklist item: Call doctor', 'Completed checklist item: Call doctor'])
      expect((await invoke(IPC.CASE_LOG_COUNTS, rowId, true, false, opts)).data.total).toBe(3)
      expect((await invoke(IPC.CASE_LOG_COUNTS, rowId, true, false, { ...opts, query: 'doctor' })).data.total).toBe(2)
      expect((await invoke(IPC.CASE_LOG_COUNT, rowId, true, false, opts)).data).toBe(3)
      // The filter itself brings in Pulse's lines, whatever includeSystem says
      expect(contents(await invoke(IPC.CASE_LOG_GET, rowId, false, false, 50, 0, opts))).toEqual(contents(all))
    })

    it('"Column changes only" leaves checklist lines out; everything still lists them all', async () => {
      const opts = { logType: LOG_FILTER_CHANGES }
      const changes = await invoke(IPC.CASE_LOG_GET, rowId, true, false, 50, 0, opts)
      expect(contents(changes)).toEqual(['completed checklist item: lower case', 'Status changed to "Completed checklist item: x"', 'Stage changed to Active'])
      expect((await invoke(IPC.CASE_LOG_COUNTS, rowId, true, false, opts)).data.total).toBe(3)
      expect(contents(await invoke(IPC.CASE_LOG_GET, rowId, true, false, 2, 2, opts))).toEqual(['Stage changed to Active'])
      expect(contents(await invoke(IPC.CASE_LOG_GET, rowId, true, false, 50, 0, { ...opts, query: 'checklist' })))
        .toEqual(['completed checklist item: lower case', 'Status changed to "Completed checklist item: x"'])
      // Everything: 302 notes and changes + 6 new lines
      expect((await invoke(IPC.CASE_LOG_COUNTS, rowId, true, false)).data).toEqual({ total: 308, changes: 6, checklist: 3, voided: 0 })
      // Notes only: the typed look-alike is a note
      expect((await invoke(IPC.CASE_LOG_COUNTS, rowId, false, false)).data.total).toBe(302)
      // 'system' still means every line Pulse wrote
      expect((await invoke(IPC.CASE_LOG_COUNT, rowId, true, false, { logType: 'system' })).data).toBe(6)
    })

    it('a voided checklist line is counted as voided, not hidden as a change', async () => {
      testDb.db.prepare("UPDATE case_log SET voided_at = '2025-03-01 10:00:00' WHERE content = 'Reopened checklist item: Call doctor'").run()
      expect((await invoke(IPC.CASE_LOG_COUNTS, rowId, true, false, { logType: LOG_FILTER_CHECKLIST })).data).toEqual({ total: 2, changes: 5, checklist: 2, voided: 1 })
      expect((await invoke(IPC.CASE_LOG_COUNTS, rowId, true, true, { logType: LOG_FILTER_CHECKLIST })).data.total).toBe(3)
    })

    it('refuses a kind of note the workspace has never had', async () => {
      for (const logType of ['no_such_kind', "x' OR 1=1 --", 'x'.repeat(101)]) {
        expect((await invoke(IPC.CASE_LOG_GET, rowId, true, false, 50, 0, { logType })).ok).toBe(false)
        expect((await invoke(IPC.CASE_LOG_COUNTS, rowId, true, false, { logType })).ok).toBe(false)
      }
      expect((await invoke(IPC.CASE_LOG_GET, rowId, true, false, 50, 0, { logType: 'phone' })).ok).toBe(true)
    })
  })

  it('sorts by the day a note happened, not when it was written', async () => {
    testDb.db.prepare("INSERT INTO case_log (row_id, content, log_type, created_at, updated_at, occurred_at) VALUES (?, 'Written today about 2023', 'note', '2025-01-01 10:00:00', '2025-01-01 10:00:00', '2023-06-01 10:00:00')").run(rowId)
    const oldest = await invoke(IPC.CASE_LOG_GET, rowId, false, false, 1, 0, { oldestFirst: true })
    expect(oldest.data[0].content).toBe('Written today about 2023')
  })
})
