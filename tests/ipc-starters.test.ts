/**
 * IPC template-file handlers — ipc-starters.ts (W01 §4.3)
 */
import { describe, it, expect, beforeEach, afterEach, vi, beforeAll } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'
import { IPC } from '../src/shared/ipc-channels'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { TEMPLATE_FIXTURES, readTemplate, type TemplateFixture } from './templateFixtures'

const dialogMock = vi.hoisted(() => ({ open: vi.fn(), save: vi.fn() }))
const sent: string[] = []
const handlers = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => { const { tmpdir } = require('os'); const { join } = require('path'); return join(tmpdir(), 'pulse-test-ipc-starters') },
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
  BrowserWindow: class { static getAllWindows() { return [{ isDestroyed: () => false, webContents: { send: (ch: string) => { sent.push(ch) } } }] } },
  dialog: { showOpenDialog: (...a: unknown[]) => dialogMock.open(...a), showSaveDialog: (...a: unknown[]) => dialogMock.save(...a) },
  shell: { openPath: async () => '', openExternal: async () => {} },
  protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
  net: { fetch: async () => new Response() },
  session: { defaultSession: { webRequest: { onHeadersReceived: () => {} } } },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}))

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
  }
})

vi.mock('../src/main/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))

const fakeEvent = { senderFrame: { parent: null, url: 'app://bundle/index.html' } }

async function invoke(channel: string, ...args: unknown[]): Promise<any> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`No handler registered for channel: ${channel}`)
  return await handler(fakeEvent, ...args)
}

beforeAll(async () => {
  testDb = createTestDb()
  const { registerStarterHandlers } = await import('../src/main/ipc/ipc-starters')
  registerStarterHandlers()
})

beforeEach(() => { testDb = createTestDb(); sent.length = 0 })
afterEach(async () => {
  cleanupTestDb(testDb)
  const { registerReadOnlyChecker } = await import('../src/main/ipc/ipc-utils')
  registerReadOnlyChecker(() => false)
})

// app.getPath (mocked above) points home at this folder, so assertSafePath allows it
const home = join(tmpdir(), 'pulse-test-ipc-starters')

/** Open a test template file through the main-process dialog, as the window does */
async function openFixture(name: TemplateFixture = 'studyGroup'): Promise<{ fileToken: string }> {
  mkdirSync(home, { recursive: true })
  const dest = join(home, `${name}.pulse`)
  copyFileSync(TEMPLATE_FIXTURES[name], dest)
  dialogMock.open.mockResolvedValue({ canceled: false, filePaths: [dest] })
  const opened = await invoke(IPC.STARTER_OPEN_FILE)
  if (!opened.ok) throw new Error(opened.error)
  return opened.data.source
}

const opts = { lists: ['students', 'sessions'], variant: 'in-person', applyWords: true, applyFeatures: true, sampleData: false }

describe('STARTER_OPEN_FILE / STARTER_PREVIEW', () => {
  it('opens a template file and previews the layout asked for', async () => {
    mkdirSync(home, { recursive: true })
    copyFileSync(TEMPLATE_FIXTURES.studyGroup, join(home, 'group.pulse'))
    dialogMock.open.mockResolvedValue({ canceled: false, filePaths: [join(home, 'group.pulse')] })
    const opened = await invoke(IPC.STARTER_OPEN_FILE)
    expect(opened.data.summary).toMatchObject({ name: 'Study group', variantQuestion: 'How does your group meet?' })
    expect(opened.data.summary.variants.map((v: { key: string }) => v.key)).toEqual(['in-person', 'online'])
    const p = await invoke(IPC.STARTER_PREVIEW, opened.data.source, 'online')
    expect(p.ok).toBe(true)
    expect(p.data.variant).toBe('online')
    expect(p.data.lists[0].finalName).toBe('Online students')
    expect(p.data.words.find((w: { key: string }) => w.key === 'record')).toEqual({ key: 'record', current: 'records', proposed: 'students' })
  })

  it('refuses a valid replacement at the same path between review and apply', async () => {
    const src = await openFixture()
    expect((await invoke(IPC.STARTER_PREVIEW, src, 'in-person')).ok).toBe(true)
    const path = join(home, 'studyGroup.pulse')
    const data = JSON.parse(readFileSync(path, 'utf8'))
    writeFileSync(path, JSON.stringify({ ...data, madeFor: 'Another school' }))
    for (const reply of [
      await invoke(IPC.STARTER_PREVIEW, src, 'in-person'),
      await invoke(IPC.STARTER_APPLY, src, opts),
      await invoke(IPC.STARTER_UPDATE_PLAN, src, 'in-person', {}),
      await invoke(IPC.STARTER_UPDATE_APPLY, src, { take: [] }),
    ]) expect(reply).toMatchObject({ ok: false, error: expect.stringContaining('changed after you opened it') })
    expect((await invoke(IPC.STARTER_MADE_FOR)).data).toBeNull()
    const reopened = await invoke(IPC.STARTER_OPEN_FILE)
    expect(reopened.data.summary.madeFor).toBe('Another school')
    expect((await invoke(IPC.STARTER_APPLY, reopened.data.source, opts)).ok).toBe(true)
  })

  it('takes only tokens from the window: no paths, no names of built-in examples', async () => {
    expect((await invoke(IPC.STARTER_PREVIEW, { filePath: '/etc/passwd' })).ok).toBe(false)
    expect((await invoke(IPC.STARTER_PREVIEW, { builtinId: 'an-old-built-in-id' })).error).toMatch(/isn't open any more/)
    expect((await invoke(IPC.STARTER_APPLY, { builtinId: 'an-old-built-in-id' }, opts)).error).toMatch(/isn't open any more/)
  })

  it('has no list of built-in examples any more', () => {
    expect(handlers.has('starter:list')).toBe(false)
    expect(Object.values(IPC)).not.toContain('starter:list')
  })

  it('says why a file is refused', async () => {
    mkdirSync(home, { recursive: true })
    const refused = async (name: string, body: string) => {
      writeFileSync(join(home, name), body)
      dialogMock.open.mockResolvedValue({ canceled: false, filePaths: [join(home, name)] })
      return (await invoke(IPC.STARTER_OPEN_FILE)).error as string
    }
    expect(await refused('damaged.pulse', '{"pulse_template": "2.0", "type": "workspace", "lists": [')).toBe("This isn't a Pulse template file. Choose a file whose name ends in .pulse.")
    expect(await refused('notes.pulse', JSON.stringify({ shopping: ['milk'] }))).toBe("This isn't a Pulse template file.")
    expect(await refused('big.pulse', 'x'.repeat(2 * 1024 * 1024 + 1))).toMatch(/too large to be a Pulse template file/)
    expect(await refused('newer.pulse', JSON.stringify({ ...readTemplate('library'), pulse_template: '2.9' }))).toMatch(/newer version of Pulse\. Update Pulse/)
    expect(await refused('broken.pulse', JSON.stringify({ ...readTemplate('library'), lists: [] }))).toMatch(/^This template file has a problem/)
  })
})

describe('STARTER_APPLY', () => {
  it('adds the lists and tells windows the words changed', async () => {
    const src = await openFixture()
    const res = await invoke(IPC.STARTER_APPLY, src, opts)
    expect(res.ok).toBe(true)
    expect(testDb.db.prepare('SELECT name FROM grids WHERE id = ?').get(res.data.gridIds.students)).toEqual({ name: 'Students' })
    expect(sent).toContain(IPC.WORKSPACE_CHANGED)
  })

  it('does not push a change when words and features are left alone', async () => {
    const src = await openFixture()
    const res = await invoke(IPC.STARTER_APPLY, src, { ...opts, applyWords: false, applyFeatures: false })
    expect(res.ok).toBe(true)
    expect(sent).toEqual([])
  })

  it('tells windows when a file brings note types', async () => {
    const src = await openFixture('library')
    const res = await invoke(IPC.STARTER_APPLY, src, { lists: ['members'], applyWords: false, applyFeatures: false, sampleData: true })
    expect(res.ok).toBe(true)
    expect(sent).toContain(IPC.ACTIVITY_TYPES_CHANGED)
  })

  it('rejects bad options with a plain message and passes starter messages through', async () => {
    const src = await openFixture()
    expect((await invoke(IPC.STARTER_APPLY, src, { ...opts, extra: 1 })).error).toMatch(/couldn't add that template/)
    expect((await invoke(IPC.STARTER_APPLY, src, { ...opts, lists: [] })).error).toBe('Pick at least one list to add.')
  })

  it('is blocked when the app is read-only', async () => {
    const src = await openFixture()
    const { registerReadOnlyChecker } = await import('../src/main/ipc/ipc-utils')
    registerReadOnlyChecker(() => true)
    expect(await invoke(IPC.STARTER_APPLY, src, opts)).toEqual({ ok: false, error: 'READ_ONLY' })
  })
})

describe('template files', () => {
  const fs = { mkdirSync, readFileSync }

  it('saves my setup and opens it again through a token', async () => {
    fs.mkdirSync(home, { recursive: true })
    testDb.db.prepare("INSERT INTO grids (name, position) VALUES ('Fleet', 0)").run()
    testDb.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, is_name_column) VALUES (1, 'Truck', 'text', 0, 1)").run()
    const dest = join(home, 'shared-setup')
    dialogMock.save.mockResolvedValue({ canceled: false, filePath: dest })
    const saved = await invoke(IPC.WORKSPACE_EXPORT_TEMPLATE)
    expect(saved).toEqual({ ok: true, data: { filePath: `${dest}.pulse`, leftOut: [] } })
    expect(JSON.parse(fs.readFileSync(`${dest}.pulse`, 'utf8')).type).toBe('workspace')

    dialogMock.open.mockResolvedValue({ canceled: false, filePaths: [`${dest}.pulse`] })
    const opened = await invoke(IPC.STARTER_OPEN_FILE)
    expect(opened.ok).toBe(true)
    expect(opened.data.summary.listNames).toEqual(['Fleet'])
    expect(JSON.stringify(opened.data)).not.toContain(home)

    const preview = await invoke(IPC.STARTER_PREVIEW, opened.data.source)
    expect(preview.data.lists[0].finalName).toBe('Fleet 2')
    const applied = await invoke(IPC.STARTER_APPLY, opened.data.source, { lists: ['fleet'], applyWords: false, applyFeatures: false, sampleData: false })
    expect(applied.ok).toBe(true)
  })

  it('refuses unknown tokens, cancelled dialogs and files from outside your folders', async () => {
    expect((await invoke(IPC.STARTER_PREVIEW, { fileToken: '00000000-0000-4000-8000-000000000000' })).error).toMatch(/Open it again/)
    dialogMock.open.mockResolvedValue({ canceled: true, filePaths: [] })
    expect(await invoke(IPC.STARTER_OPEN_FILE)).toEqual({ ok: true, data: null })
    dialogMock.open.mockResolvedValue({ canceled: false, filePaths: ['/etc/hosts'] })
    expect((await invoke(IPC.STARTER_OPEN_FILE)).error).toMatch(/USB drive/)
  })

  it('explains when there is nothing to share', async () => {
    expect((await invoke(IPC.WORKSPACE_EXPORT_TEMPLATE)).error).toMatch(/nothing to share/)
  })
})
