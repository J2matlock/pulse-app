/**
 * A template file whose letters use the third round of letter tables
 * (tests/fixtures/templates/letter-statement-two-lists.pulse): one statement
 * from two linked lists, headings of its own, an opening balance from a
 * column, "or" / "is one of", and a line left out when blank. Both checkers
 * pass it and refuse a broken one; applied, the letters fill in by name.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'fs'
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
import { applyStarter } from '../src/main/starters'
import { resolvePlaceholders } from '../src/main/placeholders'

const FIXTURE = join(__dirname, 'fixtures', 'templates', 'letter-statement-two-lists.pulse')
const file = () => JSON.parse(readFileSync(FIXTURE, 'utf8')) as { documentTemplates: Array<{ name: string; content: string }> }
const python = (path: string) => {
  try { return execFileSync('python3', ['-I', join(__dirname, '../scripts/starters/check_starter.py'), path], { encoding: 'utf8' }) } catch (e) { return String((e as { stdout?: string }).stdout ?? e) }
}

beforeEach(() => { testDb = createTestDb() })
afterEach(() => { cleanupTestDb(testDb) })

describe('a template file with statements from two lists', () => {
  it('passes both checkers, and both refuse a "from" part with no amount', () => {
    expect(parseStarter(file()).ok).toBe(true)
    expect(python(FIXTURE)).toContain('no errors')
    const broken = file()
    broken.documentTemplates[0]!.content = '{{table: from Charges, date Date, about Item | from Payments, date Paid on, takes off Amount | running total}}'
    const r = parseStarter(broken)
    expect(r.ok).toBe(false)
    expect(JSON.stringify(r)).toMatch(/which amount/)
    const dir = mkdtempSync(join(tmpdir(), 'pulse-statement-'))
    try {
      writeFileSync(join(dir, 'broken.pulse'), JSON.stringify(broken))
      expect(python(join(dir, 'broken.pulse'))).toMatch(/has no amount that adds or takes off/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('applies, and its letters fill in by name', () => {
    const res = applyStarter({ filePath: FIXTURE }, { lists: ['members', 'charges', 'payments'], applyWords: false, applyFeatures: false, sampleData: true })
    expect(res.warnings).toEqual([])
    const members = res.gridIds.members!
    const ann = (testDb.db.prepare('SELECT id FROM rows WHERE grid_id = ?').get(members) as { id: number }).id
    const [statement, open] = file().documentTemplates.map(d => resolvePlaceholders(d.content, ann, members))
    expect(statement!.unknown).toEqual([])
    // No discount: its line is left out
    expect(statement!.text).not.toContain('discount')
    const tb = statement!.tables![0]!
    expect(tb.head).toEqual(['Date', 'For', 'Charged', 'Paid', 'Balance'])
    // 25 brought forward, dues 100, a check for 60; the void locker charge isn't counted
    expect(tb.body.map(r => r.slice(1))).toEqual([['', '', '', '$25.00'], ['Dues', '$100.00', '', '$125.00'], ['Check', '', '$60.00', '$65.00']])
    expect(tb.body[0]![0]).toBe('Brought forward')
    expect(tb.totals).toEqual(['Total', '', '$100.00', '$60.00', ''])
    expect(open!.tables![0]!.head).toEqual(['Day', 'Item', 'Owed'])
    expect(open!.tables![0]!.body.map(r => r[1])).toEqual(['Dues'])
  })
})
