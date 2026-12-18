/**
 * ipc-file-assoc.test.ts — Tests for FILE_ASSOC_* IPC handlers.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'
import { IPC } from '../src/shared/ipc-channels'
import { clearPendingImport, getPendingImport, handleFileOpen } from '../src/main/file-association'
import { join } from 'path'
import { writeFileSync } from 'fs'

// ── Handler capture ──────────────────────────────────────────────────────────
const handlers = new Map<string, (...args: unknown[]) => unknown>()
let testDb: TestDb

function stageFile(name = 'test.pulse'): string {
  const file = join(testDb.tmpDir, name)
  writeFileSync(file, '{}')
  expect(handleFileOpen(file)).toBe(true)
  return file
}

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (name: string) => { const { tmpdir } = require('os'); const { join } = require('path'); return name === 'temp' ? tmpdir() : join(tmpdir(), 'pulse-test-fassoc') },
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
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  shell: { openPath: async () => '', openExternal: async () => {} },
  protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
  net: { fetch: async () => new Response() },
  session: { defaultSession: { webRequest: { onHeadersReceived: () => {} } } },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}))

vi.mock('electron-store', () => {
  const map = new Map<string, unknown>()
  return { default: class { get(k: string, d?: unknown) { return map.has(k) ? map.get(k) : d } set(k: string | Record<string, unknown>, v?: unknown) { if (typeof k === 'object') { for (const [key, val] of Object.entries(k)) map.set(key, val) } else { map.set(k, v) } } has(k: string) { return map.has(k) } delete(k: string) { map.delete(k) } clear() { map.clear() } } }
})

vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return {
    ...actual,
    getDb: () => testDb.db,
    openDatabase: () => {},
    closeDatabase: () => {},
    resolveDatabasePath: () => '/tmp/test.db',
    cachedStmt: (key: string, sql: string) => testDb.db.prepare(sql),
  }
})

vi.mock('../src/main/index', () => ({ startScheduledBackup: () => {}, stopScheduledBackup: () => {} }))

// Exercise real request identities and path handling, without touching the registry.
vi.mock('../src/main/file-association', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/main/file-association')>()
  return {
    ...actual,
    handleFileOpen: vi.fn(actual.handleFileOpen),
    registerPulseFileType: vi.fn(),
    unregisterPulseFileType: vi.fn(),
    isPulseFileTypeRegistered: () => false,
  }
})

let mockKind: 'setup' | 'workspace' | 'unknown' = 'setup'
vi.mock('../src/main/templates', () => ({
  readPulseKind: async () => mockKind,
  parsePulseFile: async (path: string) => ({
    pulse: { name: 'Parsed Template' },
    preview: { columns: 3, rows: 10 },
  }),
}))

const fakeEvent = { senderFrame: { parent: null, url: 'app://bundle/index.html' } }

async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`No handler for: ${channel}`)
  return await handler(fakeEvent, ...args)
}

// ── Setup ────────────────────────────────────────────────────────────────────
beforeAll(async () => {
  const { registerFileAssocHandlers } = await import('../src/main/ipc/ipc-file-assoc')
  registerFileAssocHandlers()
})

beforeEach(() => {
  testDb = createTestDb()
  clearPendingImport()
  mockKind = 'setup'
})

afterEach(() => { cleanupTestDb(testDb) })

// ── Tests ────────────────────────────────────────────────────────────────────

describe('FILE_ASSOC_GET_PENDING', () => {
  it('returns null when no pending import', async () => {
    const result = await invoke(IPC.FILE_ASSOC_GET_PENDING) as { ok: true; data: null }
    expect(result.ok).toBe(true)
    expect(result.data).toBeNull()
  })

  it('hands a workspace template to the example dialog by token', async () => {
    const file = join(testDb.tmpDir, 'shared.pulse')
    writeFileSync(file, JSON.stringify({ pulse_template: '2.0', type: 'workspace', id: 'my-setup', name: 'Shared setup', description: 'From a coworker', icon: 'users',
      lists: [{ key: 'fleet', name: 'Fleet', kind: 'thing', columns: [{ name: 'Truck', column_type: 'text', position: 0 }] }] }))
    mockKind = 'workspace'
    expect(handleFileOpen(file)).toBe(true)
    const result = await invoke(IPC.FILE_ASSOC_GET_PENDING) as { ok: true; data: { workspace: { source: { fileToken: string }; summary: { listNames: string[] } } } }
    mockKind = 'setup'
    expect(result.ok).toBe(true)
    expect(result.data.workspace.summary.listNames).toEqual(['Fleet'])
    expect(result.data.workspace.source.fileToken).toMatch(/^[0-9a-f-]{36}$/)
    expect(result.data).toMatchObject({ filePath: '', requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) })
    expect(JSON.stringify(result.data)).not.toContain('shared.pulse')
  })

  it('keeps a file pending if the previous session closes while it is being read', async () => {
    const old = testDb
    const file = stageFile('waiting.pulse')
    const pending = invoke(IPC.FILE_ASSOC_GET_PENDING)
    testDb = createTestDb()
    try {
      expect(await pending).toEqual({ ok: true, data: null })
      expect(getPendingImport()).toBe(file)
      expect(await invoke(IPC.FILE_ASSOC_GET_PENDING)).toMatchObject({ ok: true, data: { filePath: file } })
    } finally {
      cleanupTestDb(old)
    }
  })

  it('returns file info when pending import exists', async () => {
    const file = stageFile()
    const result = await invoke(IPC.FILE_ASSOC_GET_PENDING) as { ok: true; data: { filePath: string; preview: unknown } }
    expect(result.ok).toBe(true)
    expect(result.data.filePath).toBe(file)
    expect(result.data.preview).toHaveProperty('columns')
    expect(result.data.preview).toHaveProperty('rows')
  })
})

describe('FILE_ASSOC_CLEAR_PENDING', () => {
  async function getId(): Promise<string> {
    const result = await invoke(IPC.FILE_ASSOC_GET_PENDING) as { data: { requestId: string } }
    return result.data.requestId
  }

  it.each(['other.pulse', 'test.pulse'])('ignores an old clear after reopening %s', async name => {
    stageFile()
    const old = await getId()
    const next = stageFile(name)
    expect(await invoke(IPC.FILE_ASSOC_CLEAR_PENDING, old)).toEqual({ ok: true, data: false })
    expect(getPendingImport()).toBe(next)
    const current = await getId()
    expect(current).not.toBe(old)
    expect(await invoke(IPC.FILE_ASSOC_CLEAR_PENDING, current)).toEqual({ ok: true, data: true })
    expect(getPendingImport()).toBeNull()
    expect(await invoke(IPC.FILE_ASSOC_CLEAR_PENDING, current)).toEqual({ ok: true, data: false })
  })

  it('discards an in-flight lookup after a second open of the very same path', async () => {
    const file = stageFile()
    const pending = invoke(IPC.FILE_ASSOC_GET_PENDING)
    expect(handleFileOpen(file)).toBe(true)
    expect(await pending).toEqual({ ok: true, data: null })
    expect(await getId()).toBeTruthy()
  })

  it('preserves the file on unlock but rejects a stale clear from the old session', async () => {
    const file = stageFile()
    const old = await getId()
    testDb.db.close()
    expect(await invoke(IPC.FILE_ASSOC_CLEAR_PENDING, old)).toEqual({ ok: true, data: false })
    const previous = testDb
    testDb = createTestDb()
    try {
      const current = await getId()
      expect(current).not.toBe(old)
      expect(await invoke(IPC.FILE_ASSOC_CLEAR_PENDING, old)).toEqual({ ok: true, data: false })
      expect(getPendingImport()).toBe(file)
      expect(await invoke(IPC.FILE_ASSOC_CLEAR_PENDING, current)).toEqual({ ok: true, data: true })
    } finally {
      cleanupTestDb(previous)
    }
  })

  it('requires an opaque request id, even when a path is known', async () => {
    const file = stageFile()
    for (const value of [undefined, null, 0, '', file]) {
      expect(await invoke(IPC.FILE_ASSOC_CLEAR_PENDING, value)).toMatchObject({ ok: false })
      expect(getPendingImport()).toBe(file)
    }
  })
})

describe('FILE_ASSOC_REGISTER', () => {
  it('fails on non-win32 platform', async () => {
    // process.platform is linux in test env
    const result = await invoke(IPC.FILE_ASSOC_REGISTER, true) as { ok: false; error: string }
    expect(result.ok).toBe(false)
    expect(result.error).toContain('only be set up on Windows')
  })

  it('refuses anything but true or false (Q-056)', async () => {
    for (const v of ['yes', 1, {}]) {
      expect(await invoke(IPC.FILE_ASSOC_REGISTER, v)).toEqual({ ok: false, error: 'Invalid setting' })
    }
  })

  it('fails on non-win32 when unregistering', async () => {
    const result = await invoke(IPC.FILE_ASSOC_REGISTER, false) as { ok: false }
    expect(result.ok).toBe(false)
  })
})

describe('FILE_ASSOC_IS_REGISTERED', () => {
  it('returns false on non-win32 platform', async () => {
    const result = await invoke(IPC.FILE_ASSOC_IS_REGISTERED) as { ok: true; data: boolean }
    expect(result.ok).toBe(true)
    expect(result.data).toBe(false)
  })
})

describe('FILE_ASSOC_OPEN_DROPPED', () => {
  it('stages a dropped .pulse file and rejects non-.pulse paths', async () => {
    const bad = await invoke(IPC.FILE_ASSOC_OPEN_DROPPED, '/tmp/notes.txt') as { ok: false; error: string }
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('.pulse')

    const file = join(testDb.tmpDir, 'self-storage.pulse')
    writeFileSync(file, '{}')
    const good = await invoke(IPC.FILE_ASSOC_OPEN_DROPPED, file) as { ok: true; data: { staged: true; dbOpen: boolean } }
    expect(good).toEqual({ ok: true, data: { staged: true, dbOpen: true } })
    expect(getPendingImport()).toBe(file)
    // A path from the window is never treated as the person's own choice
    expect(handleFileOpen).toHaveBeenLastCalledWith(file, undefined, { fromOs: false })
  })
})

describe('Handler registration', () => {
  it('all 5 FILE_ASSOC channels are registered', () => {
    expect(handlers.has(IPC.FILE_ASSOC_GET_PENDING)).toBe(true)
    expect(handlers.has(IPC.FILE_ASSOC_CLEAR_PENDING)).toBe(true)
    expect(handlers.has(IPC.FILE_ASSOC_OPEN_DROPPED)).toBe(true)
    expect(handlers.has(IPC.FILE_ASSOC_REGISTER)).toBe(true)
    expect(handlers.has(IPC.FILE_ASSOC_IS_REGISTERED)).toBe(true)
  })
})
