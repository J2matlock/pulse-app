/**
 * Every column type, as the exports write it: the CSV, the list PDF and the record
 * PDF all show the text the table shows (never blank, never a stored form such as
 * link ids, tag JSON or a deadline's "last done" date). Built on the made-up
 * worked-out-columns.pulse fixture (summaries, calculations, links, a deadline),
 * with one column of each remaining type added to its Members list.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import Papa from 'papaparse'
import { createTestDb, cleanupTestDb, setDbWords, type TestDb } from './helpers'
import { COLUMN_TYPES, type ColumnType } from '../src/shared/columnTraits'
import { localDateFromToday } from '../src/shared/dates'

let testDb: TestDb
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp', getName: () => 'Pulse Test', getVersion: () => '0.0.0-test', on: () => {}, commandLine: { appendSwitch: () => {} } },
  ipcMain: { handle: () => {}, on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: { showMessageBoxSync: () => 0 }, shell: {},
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => testDb.db, cachedStmt: (_k: string, sql: string) => testDb.db.prepare(sql) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { applyStarter } from '../src/main/starters'
import { exportCsv } from '../src/main/export-csv'
import { exportPdfGrid, exportPdfProfile } from '../src/main/export-pdf'
import { jsPDF } from '../src/main/export-shared'

const FIXTURE = join(__dirname, 'fixtures', 'templates', 'worked-out-columns.pulse')

beforeEach(() => {
  testDb = createTestDb()
  setDbWords(testDb.db)
  testDb.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('date_format', 'us')").run()
})
afterEach(() => cleanupTestDb(testDb))

const year = new Date().getFullYear()
const us = (ymd: string) => `${ymd.slice(5, 7)}/${ymd.slice(8, 10)}/${ymd.slice(0, 4)}`

/** Members with Ann (from the fixture's samples), plus one column of every other type */
function seed(): { gridId: number; ann: number; expected: Map<string, { type: ColumnType; text: string | RegExp }> } {
  const db = testDb.db
  const res = applyStarter({ filePath: FIXTURE }, { lists: ['members', 'visits', 'charges', 'cards'], applyWords: false, applyFeatures: false, sampleData: true })
  const gridId = res.gridIds.members!
  const ann = (db.prepare("SELECT id FROM rows WHERE grid_id = ? AND display_name = 'Ann'").get(gridId) as { id: number }).id
  const colId = (name: string) => (db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(gridId, name) as { id: number }).id
  const addCol = (name: string, type: ColumnType, config: unknown = null, value?: string) => {
    const id = Number(db.prepare('INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, ?, ?, 100, ?)')
      .run(gridId, name, type, config === null ? null : JSON.stringify(config)).lastInsertRowid)
    if (value !== undefined) db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(ann, id, value)
    return id
  }
  const dob = addCol('Birthday', 'date', null, `${year - 30}-01-02`)
  const next = addCol('Next call', 'date', null, localDateFromToday(5))
  addCol('Agreed', 'checkbox', null, 'true')
  addCol('Size', 'dropdown', { options: ['Small', 'Large'] }, 'Large')
  addCol('Phone', 'phone', null, '555-0100')
  addCol('Email', 'email', null, 'ann@example.org')
  addCol('Tags', 'tag', null, JSON.stringify(['Urgent', 'Spanish']))
  addCol('Deposit', 'currency', null, '1234.5')
  addCol('Site', 'url', null, 'https://example.org')
  addCol('Remarks', 'notes', null, 'Prefers mornings')
  addCol('Stage', 'status', { options: [{ label: 'Active', color: '#16a34a' }] }, 'Active')
  addCol('Home', 'address', null, '1 Main St')
  addCol('Age', 'age_from_dob', { source_column_id: dob })
  addCol('Days to call', 'calculated_days', { source_column_id: next })
  addCol('Member no.', 'auto_number', { prefix: 'M-' }, 'M-0007')
  addCol('Count', 'number', null, '42')
  addCol('Files', 'file_count')
  const insFile = db.prepare("INSERT INTO attachments (row_id, file_name, mime_type, size_bytes, sha256) VALUES (?, ?, 'text/plain', 1, 'x')")
  insFile.run(ann, 'a.txt'); insFile.run(ann, 'b.txt')

  // Ann's visits, by name, in the multi link column the fixture's links made
  const visitsGrid = res.gridIds.visits!
  const visitNames = (db.prepare(`SELECT r.display_name AS n FROM rows r JOIN record_links l ON l.from_row_id = r.id
    WHERE r.grid_id = ? AND l.to_row_id = ? ORDER BY r.display_name`).all(visitsGrid, ann) as Array<{ n: string }>).map(r => r.n)
  expect(visitNames.length).toBeGreaterThanOrEqual(2)

  const expected = new Map<string, { type: ColumnType; text: string | RegExp }>([
    ['Name', { type: 'text', text: 'Ann' }],
    ['Birthday', { type: 'date', text: us(`${year - 30}-01-02`) }],
    ['Agreed', { type: 'checkbox', text: 'Yes' }],
    ['Size', { type: 'dropdown', text: 'Large' }],
    ['Phone', { type: 'phone', text: '555-0100' }],
    ['Email', { type: 'email', text: 'ann@example.org' }],
    ['Tags', { type: 'tag', text: 'Urgent, Spanish' }],
    ['Deposit', { type: 'currency', text: '$1,234.50' }],
    ['Site', { type: 'url', text: 'https://example.org' }],
    ['Remarks', { type: 'notes', text: 'Prefers mornings' }],
    ['Stage', { type: 'status', text: 'Active' }],
    ['Home', { type: 'address', text: '1 Main St' }],
    ['Age', { type: 'age_from_dob', text: /^(29|30) yrs$/ }],
    ['Days to call', { type: 'calculated_days', text: '5 days' }],
    ['Member no.', { type: 'auto_number', text: 'M-0007' }],
    ['Count', { type: 'number', text: '42' }],
    ['Files', { type: 'file_count', text: '2' }],
    ['Visits', { type: 'link', text: visitNames.join(', ') }],
    ['Visits this year', { type: 'summary', text: '2' }],
    ['Unpaid', { type: 'summary', text: '$40.00' }],
    ['Bill', { type: 'formula', text: '$37.50' }],
    ['Visit allowance', { type: 'deadline', text: /2 of 24 used/ }],
  ])
  // The fixture's own link column exists
  expect(colId('Visits')).toBeGreaterThan(0)
  return { gridId, ann, expected }
}

/** Every string jsPDF drew while `run` ran */
async function drawnText(run: () => Promise<void>): Promise<string[]> {
  type Doc = Record<string, (...a: unknown[]) => unknown>
  type Hook = [string, (this: Doc) => void]
  const texts: string[] = []
  const events = (jsPDF.API as unknown as { events: Hook[] }).events
  const hook: Hook = ['initialized', function (this: Doc) {
    const original = this.text!
    this.text = (...args: unknown[]) => {
      const t = args[0]
      texts.push(Array.isArray(t) ? t.join(' ') : String(t))
      return original.apply(this, args)
    }
  }]
  events.push(hook)
  try { await run() } finally { events.splice(events.indexOf(hook), 1) }
  return texts
}

const matches = (got: string | undefined, want: string | RegExp) => typeof want === 'string' ? got === want : want.test(got ?? '')

describe('every column type exports as the table shows it', () => {
  it('the test covers every column type', () => {
    const { expected } = seed()
    const covered = new Set([...expected.values()].map(e => e.type))
    expect(COLUMN_TYPES.filter(t => !covered.has(t))).toEqual([])
  })

  it('CSV', async () => {
    const { gridId, ann, expected } = seed()
    const dest = join(testDb.tmpDir, 'all.csv')
    await exportCsv({ gridId, columnIds: [], activeRowIds: [ann], destPath: dest, includeHidden: true })
    const parsed = Papa.parse<Record<string, string>>(readFileSync(dest, 'utf8').replace(/^﻿/, ''), { header: true, skipEmptyLines: true })
    const row = parsed.data[0]!
    const wrong = [...expected].filter(([name, e]) => !matches(row[name], e.text)).map(([name]) => `${name}: ${JSON.stringify(row[name])}`)
    expect(wrong).toEqual([])
  })

  it('list PDF', async () => {
    const { gridId, ann, expected } = seed()
    const missing: string[] = []
    // A few columns at a time, so no cell is narrow enough to wrap
    const names = [...expected.keys()]
    for (let i = 0; i < names.length; i += 4) {
      const chunk = names.slice(i, i + 4)
      const ids = chunk.map(n => (testDb.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(gridId, n) as { id: number }).id)
      const texts = await drawnText(() => exportPdfGrid({ gridId, columnIds: ids, activeRowIds: [ann], destPath: join(testDb.tmpDir, 'all.pdf') }))
      for (const n of chunk) if (!texts.some(t => matches(t, expected.get(n)!.text))) missing.push(n)
    }
    expect(missing).toEqual([])
  })

  it('record PDF', async () => {
    const { gridId, ann, expected } = seed()
    const sections = { deadlines: false, checklist: false, caseLog: false, scratchPad: false, contactInfo: false, gridData: true }
    const texts = await drawnText(() => exportPdfProfile({ rowId: ann, gridId, destPath: join(testDb.tmpDir, 'ann.pdf'), includeSections: sections }))
    const all = texts.join('\n')
    // The name heads the page; every other column prints beside its label
    const missing = [...expected].filter(([name]) => name !== 'Name')
      .filter(([, e]) => !texts.some(t => matches(t, e.text)) && !(typeof e.text === 'string' && all.includes(e.text)))
      .map(([name]) => name)
    expect(missing).toEqual([])
  })
})
