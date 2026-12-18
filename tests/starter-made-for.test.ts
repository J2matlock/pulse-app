/**
 * "Made for" on a template file: an optional name saying who the file was
 * made for. Shown when the file is opened, kept with the workspace when it is
 * applied, and written back by "Save my setup as a template file…".
 */
import { describe, it, expect, beforeEach, afterEach, vi, beforeAll, afterAll } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => { const { tmpdir } = require('os'); const { join } = require('path'); return join(tmpdir(), 'pulse-test-starters') },
    getName: () => 'Pulse Test',
    getVersion: () => '0.0.0-test',
    commandLine: { appendSwitch: () => {} },
    requestSingleInstanceLock: () => true,
    quit: () => {}, exit: () => {}, on: () => {},
    whenReady: () => Promise.resolve(),
  },
  ipcMain: {
    handle: () => {},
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

import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { parseStarter, summarizeStarter, MADE_FOR_MAX } from '../src/shared/starters/schema'
import { readTemplate, templateSource } from './templateFixtures'

const starters = () => import('../src/main/starters')

beforeEach(() => { testDb = createTestDb() })
afterEach(() => { cleanupTestDb(testDb) })

let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'pulse-made-for-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

function fileSource(data: unknown): { filePath: string } {
  const filePath = join(dir, `m-${Math.random().toString(36).slice(2)}.pulse`)
  writeFileSync(filePath, JSON.stringify(data))
  return { filePath }
}

/** The library fixture, saying it was made for `madeFor` (left out when undefined) */
function library(madeFor?: unknown) {
  const t = readTemplate('library')
  if (madeFor !== undefined) t.madeFor = madeFor
  return t
}
const stored = () => (testDb.db.prepare("SELECT value FROM settings WHERE key = 'template_made_for'").get() as { value: string } | undefined)?.value ?? null
const applyAll = async (data: unknown) => {
  const { applyStarter, loadStarter } = await starters()
  const src = fileSource(data)
  const lists = loadStarter(src).lists!.map(l => l.key)
  return applyStarter(src, { lists, applyWords: false, applyFeatures: false, sampleData: false })
}

describe('madeFor in the file format', () => {
  it('is optional, and trimmed when given', () => {
    const none = parseStarter(library())
    expect(none.ok && none.starter.madeFor).toBeUndefined()
    const res = parseStarter(library('  Riverside Branch Library  '))
    expect(res.ok && res.starter.madeFor).toBe('Riverside Branch Library')
    expect(res.ok && summarizeStarter(res.starter).madeFor).toBe('Riverside Branch Library')
    expect(none.ok && summarizeStarter(none.starter).madeFor).toBeNull()
  })

  it('accepts exactly 120 characters, counted like the window counts them', () => {
    expect(parseStarter(library('a'.repeat(MADE_FOR_MAX))).ok).toBe(true)
    // Each emoji is two UTF-16 units, so 60 of them fill the 120
    expect(parseStarter(library('\u{1F4DA}'.repeat(60))).ok).toBe(true)
    expect(parseStarter(library('\u{1F4DA}'.repeat(61))).ok).toBe(false)
  })

  it('refuses an empty, blank, too long, multi-line or non-text name with a plain message', () => {
    for (const bad of ['', '   ', 'a'.repeat(MADE_FOR_MAX + 1), 'Two\nlines', 'Tab\there', 42, true, null, ['A'], { name: 'A' }]) {
      const res = parseStarter(library(bad))
      expect(res.ok, JSON.stringify(bad)).toBe(false)
      if (!res.ok) expect(res.error).toMatch(/^This template file has a problem \(at madeFor\): Who the template was made for must be /)
    }
  })

  it('keeps markup as plain text (the window shows it as text)', () => {
    const res = parseStarter(library('<b>Library</b> & friends'))
    expect(res.ok && res.starter.madeFor).toBe('<b>Library</b> & friends')
  })

  it('an old single-list file has no madeFor and opens as before', async () => {
    const { loadStarter } = await starters()
    const s = loadStarter(templateSource('toolShedV1'))
    expect(s.madeFor).toBeUndefined()
    expect(summarizeStarter(s).madeFor).toBeNull()
  })
})

describe('madeFor in the workspace', () => {
  it('the preview carries it', async () => {
    const { previewStarter } = await starters()
    expect(previewStarter(fileSource(library('Riverside Branch Library'))).summary.madeFor).toBe('Riverside Branch Library')
  })

  it.each([{ madeFor: 'Riverside Branch Library' }, { terms: 'For library use' }])('a first name or first terms alone still change the setup (%j)', async details => {
    const { loadStarter, exportWorkspaceStarter } = await starters()
    const { planStarterUpdate, applyStarterUpdate } = await import('../src/main/starter-update')
    const initial = { ...library(), version: 3, ...(details.madeFor ? { terms: 'Same terms' } : {}) }
    await applyAll(initial)
    const next = loadStarter(fileSource({ ...initial, version: 4, ...details }))
    const plan = planStarterUpdate(next)
    expect(plan.review).toBeUndefined()
    expect(plan.nothingToDo).toBe(false)
    expect(plan.groups).toEqual([])
    expect(applyStarterUpdate(next, { take: [] }).workspaceChanged).toBe(true)
    expect(exportWorkspaceStarter()).toMatchObject(details)
    expect(planStarterUpdate(next).nothingToDo).toBe(true)
  })

  it('applying a file stores it in the database; workspaceMadeFor reads it back', async () => {
    const { workspaceMadeFor } = await starters()
    expect(workspaceMadeFor()).toBeNull()
    const res = await applyAll(library('Riverside Branch Library'))
    expect(res.workspaceChanged).toBe(true)
    expect(stored()).toBe('Riverside Branch Library')
    expect(workspaceMadeFor()).toBe('Riverside Branch Library')
  })

  it('a file without it, or with no lists chosen, leaves it alone; a file with another one replaces it', async () => {
    const { workspaceMadeFor, applyStarter } = await starters()
    await applyAll(library())
    expect(workspaceMadeFor()).toBeNull()
    await applyAll(library('Riverside Branch Library'))
    await applyAll(library())
    expect(workspaceMadeFor()).toBe('Riverside Branch Library')
    // A refused apply changes nothing
    expect(() => applyStarter(fileSource(library('Someone else')), { lists: [], applyWords: false, applyFeatures: false, sampleData: false })).toThrow()
    expect(workspaceMadeFor()).toBe('Riverside Branch Library')
    const after = fileSource(library('Hillside School Library'))
    const { previewStarter } = await starters()
    const preview = previewStarter(after)
    expect(preview.review?.currentName).toBe('Riverside Branch Library')
    const choices = { lists: preview.lists.map(l => l.key), applyWords: false, applyFeatures: false, sampleData: false }
    expect(() => applyStarter(after, choices)).toThrow(/Check who/)
    expect(workspaceMadeFor()).toBe('Riverside Branch Library')
    applyStarter(after, { ...choices, reviewed: preview.review!.token })
    expect(workspaceMadeFor()).toBe('Hillside School Library')
  })

  it('a stored value that is no longer valid reads as none', async () => {
    const { workspaceMadeFor } = await starters()
    testDb.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('template_made_for', '   ')").run()
    expect(workspaceMadeFor()).toBeNull()
  })

  it('"Save my setup as a template file" writes it back, so a copy carries the name', async () => {
    const { exportWorkspaceStarter } = await starters()
    await applyAll(library())
    expect(exportWorkspaceStarter().madeFor).toBeUndefined()
    await applyAll(library('Riverside Branch Library'))
    const out = exportWorkspaceStarter()
    expect(out.madeFor).toBe('Riverside Branch Library')
    // The saved file opens again with the same name
    const again = parseStarter(JSON.parse(JSON.stringify(out)))
    expect(again.ok && again.starter.madeFor).toBe('Riverside Branch Library')
  })
})
