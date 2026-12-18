/**
 * IPC for updating a setup from a newer template file (6c): the offer in the
 * preview, the plan, a backup before anything changes (and nothing changed
 * when the backup fails), the update as one Undo step, and Settings' list.
 */
import { describe, it, expect, beforeEach, afterEach, vi, beforeAll } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'
import { IPC } from '../src/shared/ipc-channels'
import { copyFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

const dialogMock = vi.hoisted(() => ({ open: vi.fn(), save: vi.fn() }))
const backupMock = vi.hoisted(() => ({ before: vi.fn() }))
const handlers = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => { const { tmpdir: t } = require('os'); const { join: j } = require('path'); return j(t(), 'pulse-test-ipc-starter-update') },
    getName: () => 'Pulse Test', getVersion: () => '0.0.0-test',
    commandLine: { appendSwitch: () => {} }, requestSingleInstanceLock: () => true,
    quit: () => {}, exit: () => {}, on: () => {}, whenReady: () => Promise.resolve(),
  },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) }, on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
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
    getDb: () => testDb.db, openDatabase: () => {}, closeDatabase: () => {},
    resolveDatabasePath: () => '/tmp/test.db', cachedStmt: (_k: string, sql: string) => testDb.db.prepare(sql),
    registerCloseHook: () => {},
  }
})
vi.mock('../src/main/backup', async () => {
  const actual = await vi.importActual<typeof import('../src/main/backup')>('../src/main/backup')
  return { ...actual, backupBeforeUpdate: (...a: unknown[]) => backupMock.before(...a) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

const fakeEvent = { senderFrame: { parent: null, url: 'app://bundle/index.html' } }
async function invoke(channel: string, ...args: unknown[]): Promise<{ ok: boolean; data?: any; error?: string }> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`No handler for ${channel}`)
  return await handler(fakeEvent, ...args) as { ok: boolean; data?: any; error?: string }
}

beforeAll(async () => {
  testDb = createTestDb()
  const { registerStarterHandlers } = await import('../src/main/ipc/ipc-starters')
  registerStarterHandlers()
})
beforeEach(() => {
  testDb = createTestDb()
  backupMock.before.mockReset()
  backupMock.before.mockResolvedValue('/backups/pulse-before-update-20261127-120000.pulse-backup')
})
afterEach(() => cleanupTestDb(testDb))

const home = join(tmpdir(), 'pulse-test-ipc-starter-update')
async function open(version: 1 | 2): Promise<{ fileToken: string }> {
  mkdirSync(home, { recursive: true })
  const dest = join(home, `puppet-workshop-v${version}.pulse`)
  copyFileSync(join(__dirname, 'fixtures', 'templates', `puppet-workshop-v${version}.pulse`), dest)
  dialogMock.open.mockResolvedValue({ canceled: false, filePaths: [dest] })
  const res = await invoke(IPC.STARTER_OPEN_FILE)
  if (!res.ok) throw new Error(res.error)
  return res.data.source as { fileToken: string }
}
async function setUpV1(): Promise<void> {
  const res = await invoke(IPC.STARTER_APPLY, await open(1), { lists: ['puppets', 'puppeteers'], applyWords: false, applyFeatures: false, sampleData: false })
  expect(res.ok).toBe(true)
}
const count = (sql: string) => (testDb.db.prepare(sql).get() as { n: number }).n

describe('starter update over IPC', () => {
  it('the preview of a newer version offers the update; the same version does not', async () => {
    await setUpV1()
    expect((await invoke(IPC.STARTER_PREVIEW, await open(2))).data.update).toEqual({ kind: 'update', installedVersion: 1, fileVersion: 2 })
    expect((await invoke(IPC.STARTER_PREVIEW, await open(1))).data.update.kind).toBe('same')
    expect((await invoke(IPC.STARTER_SOURCES)).data).toEqual([expect.objectContaining({ id: 'puppet-workshop', name: 'Puppet workshop', version: 1, updatedAt: null })])
  })

  it('makes a backup first, updates, says where the backup is, and undoes in one step', async () => {
    await setUpV1()
    const src = await open(2)
    const plan = await invoke(IPC.STARTER_UPDATE_PLAN, src)
    expect(plan.ok).toBe(true)
    expect(plan.data.toVersion).toBe(2)
    const grids = count('SELECT COUNT(*) AS n FROM grids')
    const res = await invoke(IPC.STARTER_UPDATE_APPLY, src, { take: [] })
    expect(res.ok).toBe(true)
    expect(backupMock.before).toHaveBeenCalledTimes(1)
    expect(res.data.backupPath).toMatch(/pulse-before-update-/)
    expect(count('SELECT COUNT(*) AS n FROM grids')).toBe(grids + 1)
    expect((await invoke(IPC.STARTER_SOURCES)).data[0].version).toBe(2)

    expect((await invoke(IPC.STARTER_UPDATE_UNDO, res.data.undoToken)).ok).toBe(true)
    expect(count('SELECT COUNT(*) AS n FROM grids')).toBe(grids)
    expect((await invoke(IPC.STARTER_SOURCES)).data[0].version).toBe(1)
    expect((await invoke(IPC.STARTER_UPDATE_REDO, res.data.undoToken)).ok).toBe(true)
    expect(count('SELECT COUNT(*) AS n FROM grids')).toBe(grids + 1)
  })

  it('refuses to apply an update if a different database opened during the backup', async () => {
    await setUpV1()
    const original = testDb
    testDb = createTestDb()
    await setUpV1()
    const replacement = testDb
    testDb = original
    try {
      const src = await open(2)
      backupMock.before.mockImplementationOnce(async () => {
        testDb = replacement
        return '/backups/before.pulse-backup'
      })
      expect(await invoke(IPC.STARTER_UPDATE_APPLY, src, { take: [] })).toMatchObject({ ok: false })
      expect((await invoke(IPC.STARTER_SOURCES)).data[0].version).toBe(1)
    } finally {
      testDb = original
      cleanupTestDb(replacement)
    }
  })

  it('checks for changed workspace details before and after the safety copy', async () => {
    await setUpV1()
    const src = await open(2)
    const name = testDb.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('template_made_for', ?)")
    name.run('Another Workshop')
    const original = (await invoke(IPC.STARTER_UPDATE_PLAN, src)).data.review
    expect(original.currentName).toBe('Another Workshop')
    const cols = count('SELECT COUNT(*) AS n FROM columns')
    expect((await invoke(IPC.STARTER_UPDATE_APPLY, src, { take: [] })).error).toMatch(/Check who/)
    expect(backupMock.before).not.toHaveBeenCalled()
    backupMock.before.mockImplementationOnce(async () => {
      name.run('New Workshop')
      return '/backups/first.pulse-backup'
    })
    expect((await invoke(IPC.STARTER_UPDATE_APPLY, src, { take: [], reviewed: original.token })).error).toMatch(/Check who/)
    expect((await invoke(IPC.STARTER_MADE_FOR)).data).toBe('New Workshop')
    expect(count('SELECT COUNT(*) AS n FROM columns')).toBe(cols)
    const latest = (await invoke(IPC.STARTER_UPDATE_PLAN, src)).data.review
    expect(latest.token).not.toBe(original.token)
    expect((await invoke(IPC.STARTER_UPDATE_APPLY, src, { take: [], reviewed: latest.token })).ok).toBe(true)
    expect((await invoke(IPC.STARTER_MADE_FOR)).data).toBe('Hilltop Puppet Guild')
  })

  it('rejects a second update that finished while its own backup was in progress', async () => {
    await setUpV1()
    const src = await open(2)
    backupMock.before.mockImplementationOnce(async () => {
      testDb.db.prepare('UPDATE template_sources SET version = 3').run()
      return '/backups/first.pulse-backup'
    })
    const before = count('SELECT COUNT(*) AS n FROM columns')
    const response = await invoke(IPC.STARTER_UPDATE_APPLY, src, { take: [] })
    expect(response.error).toMatch(/already at version 3/)
    expect(count('SELECT COUNT(*) AS n FROM columns')).toBe(before)
  })

  it('changes nothing when the backup fails, and says why', async () => {
    await setUpV1()
    backupMock.before.mockRejectedValue(Object.assign(new Error('no space'), { code: 'ENOSPC' }))
    const columns = count('SELECT COUNT(*) AS n FROM columns')
    const res = await invoke(IPC.STARTER_UPDATE_APPLY, await open(2), { take: [] })
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/couldn't make a backup first.*full/i)
    expect(count('SELECT COUNT(*) AS n FROM columns')).toBe(columns)
  })

  it('refuses a file that is not newer, and a bad undo token', async () => {
    await setUpV1()
    const res = await invoke(IPC.STARTER_UPDATE_APPLY, await open(1), { take: [] })
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/already at version 1/)
    expect(backupMock.before).not.toHaveBeenCalled()
    expect((await invoke(IPC.STARTER_UPDATE_UNDO, '00000000-0000-4000-8000-000000000000')).error).toMatch(/can't be undone any more/)
    expect((await invoke(IPC.STARTER_UPDATE_APPLY, { fileToken: 'nope' }, { take: [] })).ok).toBe(false)
  })

  it('"Save my setup" writes the template id and version back', async () => {
    await setUpV1()
    const { exportWorkspaceStarter } = await import('../src/main/starters')
    const s = exportWorkspaceStarter()
    expect(s.id).toBe('puppet-workshop')
    expect(s.version).toBe(1)
  })
})
