/**
 * The made-up past that comes with sample data never changes a number the
 * template's author wrote: no records are added beyond the file's own, so a
 * customer's billed total, payments, balance, order count and last pickup are
 * what the file's records give. Fixture: tests/fixtures/templates/pottery-orders.pulse
 * (customers, orders on a board with a done stage, payments, a balance).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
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

import { applyStarter, removeSampleData, sampleRowIds } from '../src/main/starters'
import { buildGridQuery } from '../src/main/database'
import { gridWorkedOut } from '../src/main/worked-out'
import { listReports, runReport } from '../src/main/report-builder'
import { SAMPLE_HISTORY_TEXTS } from '../src/main/sample-history'
import { localDateString } from '../src/shared/dates'
import type { Column, GridRow } from '../src/shared/types'

const FIXTURE = join(__dirname, 'fixtures', 'templates', 'pottery-orders.pulse')
const LISTS = ['customers', 'orders', 'payments']

beforeEach(() => { testDb = createTestDb() })
afterEach(() => { cleanupTestDb(testDb) })

function customer(gridId: number, name: string): Record<string, string | null> {
  const db = testDb.db
  const cols = db.prepare('SELECT * FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Column[]
  const rows = db.prepare(buildGridQuery(cols.map(c => c.id), false, [], [], gridWorkedOut(db, cols, gridId))).all(gridId) as GridRow[]
  const nameCol = cols.find(c => c.is_name_column)!
  const r = rows.find(x => x[`col_${nameCol.id}`] === name)!
  return Object.fromEntries(cols.map(c => [c.name, (r[`col_${c.id}`] as string | null) ?? null]))
}

const daysAgo = (n: number) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - n); return localDateString(d) }

describe('sample data with a made-up past', () => {
  it("adds no records of its own, so every customer's worked-out values are what the file's records give", () => {
    const res = applyStarter({ filePath: FIXTURE }, { lists: LISTS, applyWords: false, applyFeatures: false, sampleData: true })
    expect(res.warnings).toEqual([])
    const db = testDb.db
    const count = (gridId: number) => (db.prepare('SELECT COUNT(*) AS n FROM rows WHERE grid_id = ?').get(gridId) as { n: number }).n
    // Exactly the file's own records, and only the file's links
    expect(count(res.gridIds.customers!)).toBe(2)
    expect(count(res.gridIds.orders!)).toBe(4)
    expect(count(res.gridIds.payments!)).toBe(2)
    expect((db.prepare('SELECT COUNT(*) AS n FROM record_links').get() as { n: number }).n).toBe(6)

    const wren = customer(res.gridIds.customers!, 'Wren Alder')
    expect(Number(wren.Billed)).toBe(250)
    expect(Number(wren['Orders made'])).toBe(3)
    expect(Number(wren['Paid in'])).toBe(350)
    expect(Number(wren.Balance)).toBe(-100)
    expect(wren['Last pickup']).toBe(daysAgo(12))
    const otto = customer(res.gridIds.customers!, 'Otto Basalt')
    expect(Number(otto.Billed)).toBe(60)
    expect(Number(otto['Orders made'])).toBe(1)
    expect(Number(otto.Balance)).toBe(60)
    expect(otto['Last pickup']).toBe(daysAgo(25))

    // The ready-made reports count the file's records only
    const byStage = listReports(res.gridIds.orders!).find(r => r.name.endsWith('by Stage'))!
    const result = runReport(res.gridIds.orders!, byStage.config)
    expect(JSON.stringify(result)).toContain('"Picked up"')
    const total = (db.prepare(`SELECT COUNT(*) AS n FROM rows r JOIN cells v ON v.row_id = r.id JOIN columns c ON c.id = v.column_id AND c.name = 'Stage'
      WHERE r.grid_id = ? AND v.value = 'Picked up'`).get(res.gridIds.orders!) as { n: number }).n
    expect(total).toBe(3)

    // Still sample data, all of it removable in one step
    expect(sampleRowIds()).toHaveLength(8)
    expect(removeSampleData()).toEqual({ removed: 8, kept: 0, keptListName: null })
  })

  it('writes made-up notes only of kinds nothing counts: no requirement or note-counting column changes', () => {
    const file = {
      pulse_template: '2.0', type: 'workspace', id: 'notes-counted', name: 'Notes counted', description: 'Made up, for tests.', icon: 'users',
      activityTypes: [{ key: 'call', label: 'Call' }, { key: 'visit', label: 'Visit' }],
      lists: [{
        key: 'members', name: 'Members', kind: 'person',
        columns: [
          { name: 'Name', column_type: 'text', position: 0, is_name_column: 1 },
          { name: 'Notes this year', column_type: 'summary', position: 1, config: JSON.stringify({ summary: { notes: { types: ['note'] }, show: 'count', within: { period: 'this_year' } } }) },
        ],
        requirements: [{ label: 'Calls', note_types: ['call'], per_month: 12, period: 'year' }],
      }],
      sampleData: { records: { members: [{ Name: 'Ada Fern' }, { Name: 'Bo Reed' }, { Name: 'Cy Moss' }, { Name: 'Di Lark' }] } },
    }
    const dir = mkdtempSync(join(tmpdir(), 'pulse-sample-history-'))
    try {
      const path = join(dir, 'notes-counted.pulse')
      writeFileSync(path, JSON.stringify(file))
      const res = applyStarter({ filePath: path }, { lists: ['members'], applyWords: false, applyFeatures: false, sampleData: true })
      expect(res.warnings).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
    const made = (testDb.db.prepare('SELECT log_type, content FROM case_log').all() as Array<{ log_type: string; content: string }>)
      .filter(n => SAMPLE_HISTORY_TEXTS.includes(n.content))
    expect(made.length).toBeGreaterThan(0)
    const kinds = new Set(made.map(n => n.log_type))
    expect(kinds).toContain('visit')
    expect(kinds).not.toContain('call')
    expect(kinds).not.toContain('note')
  })
})
