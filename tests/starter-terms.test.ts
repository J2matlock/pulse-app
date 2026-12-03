/**
 * "terms" on a template file: optional plain-text license terms shown when
 * opening the file, kept with the workspace, and written back on export.
 */
import { describe, it, expect, beforeEach, afterEach, vi, beforeAll, afterAll } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => { const { tmpdir } = require('os'); const { join } = require('path'); return join(tmpdir(), 'pulse-test-starters-terms') },
    getName: () => 'Pulse Test',
    getVersion: () => '0.0.0-test',
    commandLine: { appendSwitch: () => {} },
    requestSingleInstanceLock: () => true,
    quit: () => {}, exit: () => {}, on: () => {},
    whenReady: () => Promise.resolve(),
  },
  ipcMain: { handle: () => {}, on: () => {} },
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
    cachedStmt: (_key: string, sql: string) => testDb.db.prepare(sql),
  }
})

vi.mock('../src/main/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))

import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { parseStarter, summarizeStarter, TERMS_MAX } from '../src/shared/starters/schema'
import { readTemplate } from './templateFixtures'

const starters = () => import('../src/main/starters')

beforeEach(() => { testDb = createTestDb() })
afterEach(() => { cleanupTestDb(testDb) })

let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'pulse-terms-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

function fileSource(data: unknown): { filePath: string } {
  const filePath = join(dir, `t-${Math.random().toString(36).slice(2)}.pulse`)
  writeFileSync(filePath, JSON.stringify(data))
  return { filePath }
}

function library(terms?: unknown) {
  const t = readTemplate('library')
  if (terms !== undefined) t.terms = terms
  return t
}

const applyAll = async (data: unknown) => {
  const { applyStarter, loadStarter } = await starters()
  const src = fileSource(data)
  const lists = loadStarter(src).lists!.map(l => l.key)
  return applyStarter(src, { lists, applyWords: false, applyFeatures: false, sampleData: false })
}

describe('terms in the file format and workspace', () => {
  it('is optional, trimmed, and allows multiline plain text up to TERMS_MAX', () => {
    const none = parseStarter(library())
    expect(none.ok && none.starter.terms).toBeUndefined()
    expect(none.ok && summarizeStarter(none.starter).terms).toBeNull()

    const multi = '  Use at one business only.\nDo not resell or share.  '
    const res = parseStarter(library(multi))
    expect(res.ok && res.starter.terms).toBe('Use at one business only.\nDo not resell or share.')
    expect(res.ok && summarizeStarter(res.starter).terms).toBe('Use at one business only.\nDo not resell or share.')
    expect(parseStarter(library('a'.repeat(TERMS_MAX))).ok).toBe(true)
  })

  it('rejects empty, oversized, or control-character terms', () => {
    for (const bad of ['', '   ', 'a'.repeat(TERMS_MAX + 1), 'bad\x00text', 123, null, ['a']]) {
      const res = parseStarter(library(bad))
      expect(res.ok, JSON.stringify(bad)).toBe(false)
    }
  })

  it('persists on apply, reads via workspaceTerms, and exports back cleanly', async () => {
    const { workspaceTerms, exportWorkspaceStarter } = await starters()
    expect(workspaceTerms()).toBeNull()
    const termsText = 'Licensed for one business only.\nBARINGASOFT LLC'
    await applyAll(library(termsText))
    expect(workspaceTerms()).toBe(termsText)

    const exported = exportWorkspaceStarter()
    expect(exported.terms).toBe(termsText)
    const reparsed = parseStarter(JSON.parse(JSON.stringify(exported)))
    expect(reparsed.ok && reparsed.starter.terms).toBe(termsText)
  })
})
