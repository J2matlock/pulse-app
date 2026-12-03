/**
 * A template file whose reminders stay honest (tests/fixtures/templates/reminders-stay-honest.pulse):
 * a missing date only some records need (missingWhen), a summary that keeps archived records
 * (archived: true), and a form whose move fills in the stage's date from one of its date answers
 * (dateFrom). Both checkers pass it, catch broken values, and "Save my setup" round-trips it.
 */
import { describe, it, expect, beforeEach, afterEach, vi, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp', getName: () => 'Pulse Test', getVersion: () => '0.0.0-test', on: () => {} },
  ipcMain: { handle: () => {}, on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: {}, shell: {},
  safeStorage: { isEncryptionAvailable: () => false },
}))

let testDb: TestDb
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => testDb.db, cachedStmt: (_k: string, sql: string) => testDb.db.prepare(sql) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { parseStarter } from '../src/shared/starters/schema'
import { applyStarter, exportWorkspaceStarter } from '../src/main/starters'

const FIXTURE = join(__dirname, 'fixtures', 'templates', 'reminders-stay-honest.pulse')
const loadFixture = () => JSON.parse(readFileSync(FIXTURE, 'utf8')) as {
  lists: Array<{
    key: string
    name: string
    columns: Array<{ name: string; config?: string }>
    alertRules?: Array<{ name: string; rule_config?: string }>
    forms?: Array<{ name: string; move?: { link: string; stage: string; on: string; dateFrom?: string } }>
  }>
}
const runChecker = (path: string): string => {
  try {
    return execFileSync('python3', ['-I', join(__dirname, '../scripts/starters/check_starter.py'), path], { encoding: 'utf8' })
  } catch (err) {
    return String((err as { stdout?: string }).stdout ?? err)
  }
}

let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'pulse-reminders-honest-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { testDb = createTestDb() })
afterEach(() => { cleanupTestDb(testDb) })

const writeTemp = (data: unknown): string => {
  const p = join(dir, `f-${Math.random().toString(36).slice(2)}.pulse`)
  writeFileSync(p, JSON.stringify(data))
  return p
}

describe('reminders-stay-honest template fixture', () => {
  it('passes both parseStarter and check_starter.py', () => {
    expect(parseStarter(loadFixture()).ok).toBe(true)
    expect(runChecker(FIXTURE)).toContain('no errors')
  })

  it('check_starter.py catches invalid missingWhen, invalid archived, and bad dateFrom', () => {
    const badMissingWhen = loadFixture()
    badMissingWhen.lists[0]!.alertRules![0]!.rule_config = JSON.stringify({
      kind: 'interval',
      missingWhenEmpty: true,
      missingWhen: { columnId: { column: 'Kind' }, op: 'gt' },
    })
    expect(runChecker(writeTemp(badMissingWhen))).toMatch(/missingWhen gt needs a number/)

    const badArchived = loadFixture()
    badArchived.lists[0]!.columns.find(c => c.name === 'Charged')!.config = JSON.stringify({
      summary: { link: 'Charges', show: 'total', column: 'Amount', archived: 'yes' },
    })
    expect(runChecker(writeTemp(badArchived))).toMatch(/summary "archived" must be true or false/)

    const badDateFrom = loadFixture()
    badDateFrom.lists[1]!.forms![0]!.move!.dateFrom = 'Amount'
    expect(runChecker(writeTemp(badDateFrom))).toMatch(/dateFrom "Amount" is not a date question on this form/)
  })

  it('applies cleanly and round-trips missingWhen, archived summary, and dateFrom through exportWorkspaceStarter', () => {
    const res = applyStarter({ filePath: FIXTURE }, { lists: ['lots', 'charges'], applyWords: false, applyFeatures: false, sampleData: false })
    expect(res.warnings).toEqual([])

    const saved = exportWorkspaceStarter()
    expect(parseStarter(saved).ok).toBe(true)

    const savedLots = saved.lists!.find(l => l.name === 'Lots')!
    const savedCharges = saved.lists!.find(l => l.name === 'Charges')!

    const expiresRule = savedLots.alertRules!.find(r => r.name === 'Expires')!
    expect(JSON.parse(expiresRule.rule_config!)).toMatchObject({
      kind: 'interval',
      missingWhenEmpty: true,
      missingWhen: { columnId: { column: 'Kind' }, op: 'is', values: ['Permit'] },
    })

    const chargedCol = savedLots.columns.find(c => c.name === 'Charged')!
    expect(JSON.parse(chargedCol.config!).summary).toMatchObject({
      link: 'Charges',
      show: 'total',
      column: 'Amount',
      archived: true,
    })

    const workDoneForm = savedCharges.forms!.find(f => f.name === 'Work done')!
    expect(workDoneForm.move).toMatchObject({
      link: 'Lot',
      stage: 'Worked',
      on: 'every',
      dateFrom: 'Done on',
    })
  })
})
