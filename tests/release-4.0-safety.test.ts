/**
 * Regression safety tests for Pulse 4.0.0 release-readiness fixes.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => {
      const { tmpdir } = require('os')
      const { join } = require('path')
      return join(tmpdir(), 'pulse-test-release-4-0-safety')
    },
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

import { WorkedOutBuilder, type WorkedOutColumn } from '../src/main/worked-out'
import { workedOutInfo } from '../src/main/worked-out-setup'
import { applyStarter } from '../src/main/starters'
import { removeSampleData } from '../src/main/sample-data'
import { assignAutoNumbers } from '../src/main/auto-number'
import { parseStarter, STARTER_FORMAT } from '../src/shared/starters/schema'
import { parseAutoNumberConfig } from '../src/shared/autoNumber'
import { localDateString } from '../src/shared/dates'

let testDir: string
beforeEach(() => {
  testDb = createTestDb()
  testDir = mkdtempSync(join(tmpdir(), 'pulse-release-safety-'))
})
afterEach(() => {
  cleanupTestDb(testDb)
  rmSync(testDir, { recursive: true, force: true })
})

describe('Pulse 4.0.0 release safety checks', () => {
  it('caps diamond DAG worked-out SQL expansion and returns null cleanly', () => {
    const db = testDb.db
    const gridId = Number(db.prepare("INSERT INTO grids (name, created_at, updated_at) VALUES ('DAG', datetime('now'), datetime('now'))").run().lastInsertRowid)
    const baseId = Number(db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config, created_at) VALUES (?, 'Base', 'number', 0, '{}', datetime('now'))").run(gridId).lastInsertRowid)

    let prevId = baseId
    const formulaCols: WorkedOutColumn[] = []
    for (let i = 1; i <= 10; i++) {
      const cfg = JSON.stringify({ formula: { expr: `[#${prevId}] + [#${prevId}]`, result: 'number', decimals: 2 } })
      const id = Number(db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config, created_at) VALUES (?, ?, 'formula', ?, ?, datetime('now'))").run(gridId, `F${i}`, i, cfg).lastInsertRowid)
      formulaCols.push({ id, grid_id: gridId, name: `F${i}`, column_type: 'formula', config: cfg })
      prevId = id
    }

    const builder = new WorkedOutBuilder(db, localDateString(), false)
    // Depth-10 binary diamond expands 2^10 paths -> hits budget and returns null without throwing
    expect(builder.value(formulaCols[formulaCols.length - 1]!)).toBeNull()
    // Root budget is per-call, so normal formulas on the same builder still succeed
    expect(builder.value(formulaCols[0]!)).not.toBeNull()
  })

  it('detects cross-list summary cycles in workedOutInfo and applyStarter', () => {
    const db = testDb.db
    const g1 = Number(db.prepare("INSERT INTO grids (name, created_at, updated_at) VALUES ('Alpha', datetime('now'), datetime('now'))").run().lastInsertRowid)
    const g2 = Number(db.prepare("INSERT INTO grids (name, created_at, updated_at) VALUES ('Beta', datetime('now'), datetime('now'))").run().lastInsertRowid)
    db.prepare("INSERT INTO columns (grid_id, name, column_type, position, is_name_column, config, created_at) VALUES (?, 'Name', 'text', 0, 1, '{}', datetime('now'))").run(g1)
    db.prepare("INSERT INTO columns (grid_id, name, column_type, position, is_name_column, config, created_at) VALUES (?, 'Name', 'text', 0, 1, '{}', datetime('now'))").run(g2)
    const lt = Number(db.prepare("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward, cardinality) VALUES (?, ?, 'Betas', 'Alpha', 'many_to_one')").run(g1, g2).lastInsertRowid)

    const s1 = Number(db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config, created_at) VALUES (?, 'Sum1', 'summary', 1, '{}', datetime('now'))").run(g1).lastInsertRowid)
    const s2 = Number(db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config, created_at) VALUES (?, 'Sum2', 'summary', 1, '{}', datetime('now'))").run(g2).lastInsertRowid)
    db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ summary: { link_type_id: lt, direction: 'forward', show: 'total', column_id: s2 } }), s1)
    db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ summary: { link_type_id: lt, direction: 'backward', show: 'total', column_id: s1 } }), s2)

    const info = workedOutInfo(g1)
    expect(info[s1]?.problem).toBe("It uses a column that uses it back, so it can't be worked out.")

    // Also verify applyStarter clears cross-list summary cycles with a warning
    const cyclicStarter = {
      pulse_template: STARTER_FORMAT,
      type: 'workspace' as const,
      id: 'cyclic-summary-test',
      name: 'Cyclic Summary Test',
      description: 'Tests cross-list summary cycles.',
      icon: 'layers',
      lists: [
        {
          key: 'alpha',
          name: 'Cycle A',
          kind: 'person' as const,
          columns: [
            { name: 'Name', column_type: 'text', position: 0, is_name_column: 1 },
            { name: 'Sum A', column_type: 'summary', position: 1, config: JSON.stringify({ summary: { link: 'Bs', show: 'total', column: 'Sum B' } }) },
          ],
          links: [{ to: 'beta', label_forward: 'Bs', label_backward: 'As', cardinality: 'many_to_one' as const }],
        },
        {
          key: 'beta',
          name: 'Cycle B',
          kind: 'person' as const,
          columns: [
            { name: 'Name', column_type: 'text', position: 0, is_name_column: 1 },
            { name: 'Sum B', column_type: 'summary', position: 1, config: JSON.stringify({ summary: { link: 'As', show: 'total', column: 'Sum A' } }) },
          ],
        },
      ],
    }

    const cyclicPath = join(testDir, 'cyclic.pulse')
    writeFileSync(cyclicPath, JSON.stringify(cyclicStarter))
    const res = applyStarter({ filePath: cyclicPath }, { lists: ['alpha', 'beta'], applyWords: false, applyFeatures: false, sampleData: false })
    expect(res.warnings.some(w => w.includes('needs setting up again'))).toBe(true)
    const sumB = testDb.db.prepare("SELECT config FROM columns WHERE grid_id = ? AND name = 'Sum B'").get(res.gridIds.beta) as { config: string }
    expect((JSON.parse(sumB.config) as { summary?: unknown }).summary).toBeUndefined()
  })

  // A list "Jobs" with a J- auto number and 3 sample jobs (J-0001..J-0003)
  const applyJobsWithSamples = () => {
    const starter = {
      pulse_template: STARTER_FORMAT,
      type: 'workspace' as const,
      id: 'auto-num-sample-test',
      name: 'Auto Number Sample Test',
      description: 'Tests auto_number sequence reset.',
      icon: 'hash',
      lists: [
        {
          key: 'jobs',
          name: 'Jobs',
          kind: 'job' as const,
          columns: [
            { name: 'Job #', column_type: 'auto_number', position: 0, config: JSON.stringify({ prefix: 'J-', pad: 4, next: 1 }) },
            { name: 'Title', column_type: 'text', position: 1, is_name_column: 1 },
          ],
        },
      ],
      sampleData: {
        records: {
          jobs: [
            { Title: 'First job' },
            { Title: 'Second job' },
            { Title: 'Third job' },
          ],
        },
      },
    }

    const samplePath = join(testDir, 'auto-num.pulse')
    writeFileSync(samplePath, JSON.stringify(starter))
    const res = applyStarter({ filePath: samplePath }, { lists: ['jobs'], applyWords: false, applyFeatures: false, sampleData: true })
    const gridId = res.gridIds.jobs!
    const db = testDb.db
    const col = () => db.prepare("SELECT id, config FROM columns WHERE grid_id = ? AND column_type = 'auto_number'").get(gridId) as { id: number; config: string }
    return {
      gridId,
      getNext: () => parseAutoNumberConfig(col().config).next,
      addJob: (title: string): number => {
        const id = Number(db.prepare('INSERT INTO rows (grid_id, position) VALUES (?, (SELECT COALESCE(MAX(position), 0) + 1 FROM rows WHERE grid_id = ?))').run(gridId, gridId).lastInsertRowid)
        const nameCol = db.prepare('SELECT id FROM columns WHERE grid_id = ? AND is_name_column = 1').get(gridId) as { id: number }
        db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(id, nameCol.id, title)
        assignAutoNumbers(gridId, [id])
        return id
      },
      numberOf: (rowId: number): string | null => (db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, col().id) as { value: string | null } | undefined)?.value ?? null,
      trash: (rowId: number) => { db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(rowId) },
      purge: (rowId: number) => { db.prepare('DELETE FROM cells WHERE row_id = ?').run(rowId); db.prepare('DELETE FROM rows WHERE id = ?').run(rowId) },
    }
  }

  const numbersInUse = (gridId: number): string[] => (testDb.db.prepare(`SELECT c.value FROM cells c JOIN columns k ON k.id = c.column_id
    WHERE k.grid_id = ? AND k.column_type = 'auto_number' AND c.value IS NOT NULL AND TRIM(c.value) != ''`).all(gridId) as Array<{ value: string }>).map(r => r.value)

  it('starts auto numbers again from 1 when removing sample data leaves only samples behind', () => {
    const jobs = applyJobsWithSamples()
    expect(jobs.getNext()).toBe(4)
    const removed = removeSampleData()
    expect(removed.removed).toBe(3)
    expect(jobs.getNext()).toBe(1)
    // The samples in the Trash no longer hold the numbers a real record is about to get
    const fresh = jobs.addJob('Real job')
    expect(jobs.numberOf(fresh)).toBe('J-0001')
    const used = numbersInUse(jobs.gridId)
    expect(new Set(used).size).toBe(used.length)
  })

  it('never hands out a real record\'s number again after removing sample data, trashed or deleted for good', () => {
    const jobs = applyJobsWithSamples()
    const four = jobs.addJob('Job four')
    const five = jobs.addJob('Job five')
    const six = jobs.addJob('Job six')
    expect([four, five, six].map(jobs.numberOf)).toEqual(['J-0004', 'J-0005', 'J-0006'])
    jobs.trash(six)
    removeSampleData()
    expect(jobs.getNext()).toBe(7)
    jobs.trash(four); jobs.trash(five)
    const seven = jobs.addJob('Job seven')
    expect(jobs.numberOf(seven)).toBe('J-0007')
    const used = numbersInUse(jobs.gridId)
    expect(new Set(used).size).toBe(used.length)
  })

  it('keeps the next auto number when the only real record that had one was deleted for good', () => {
    const jobs = applyJobsWithSamples()
    const four = jobs.addJob('Job four')
    jobs.trash(four)
    jobs.purge(four)
    removeSampleData()
    expect(jobs.getNext()).toBe(5)
  })

  it('removing sample data while every real record is in the Trash keeps their numbers out of use', () => {
    const jobs = applyJobsWithSamples()
    const four = jobs.addJob('Job four')
    const five = jobs.addJob('Job five')
    jobs.trash(four); jobs.trash(five)
    removeSampleData()
    expect(jobs.getNext()).toBe(6)
  })

  it('handles "constructor" list key and "toString" rule/checklist names without crashing applyStarter', () => {
    const starter = {
      pulse_template: STARTER_FORMAT,
      type: 'workspace' as const,
      id: 'proto-key-test',
      name: 'Proto Key Test',
      description: 'Tests Object.prototype key names.',
      icon: 'shield',
      lists: [
        {
          key: 'constructor',
          name: 'Constructor List',
          kind: 'person' as const,
          alertRules: [
            { name: 'toString', thresholds: JSON.stringify([{ daysBefore: 0, bgClass: '#dc2626', label: 'Due' }]), interval_days: 30 },
          ],
          checklists: [
            { name: 'toString', items: JSON.stringify(['Step 1']) },
          ],
          columns: [
            { name: 'Name', column_type: 'text', position: 0, is_name_column: 1 },
            { name: 'Due', column_type: 'deadline', position: 1, config: JSON.stringify({ alert_rule_name: 'toString' }) },
            { name: 'Done', column_type: 'checkbox', position: 2, config: JSON.stringify({ done_checklist_name: 'toString' }) },
          ],
        },
      ],
      sampleData: {
        records: {
          constructor: [{ Name: 'Sample Item' }],
        },
      },
    }

    const protoPath = join(testDir, 'proto.pulse')
    writeFileSync(protoPath, JSON.stringify(starter))
    const first = applyStarter({ filePath: protoPath }, { lists: ['constructor'], applyWords: false, applyFeatures: false, sampleData: true })
    expect(first.gridIds.constructor).toBeTypeOf('number')

    // Apply again so duplicate list/rule/checklist names exercise renamed lookup paths
    const second = applyStarter({ filePath: protoPath }, { lists: ['constructor'], applyWords: false, applyFeatures: false, sampleData: false })
    expect(second.gridIds.constructor).toBeTypeOf('number')
    expect(second.gridIds.constructor).not.toBe(first.gridIds.constructor)
  })

  it('rejects deeply nested reports[].config (>12 levels) in parseStarter', () => {
    const nest = (depth: number): Record<string, unknown> => {
      let cur: Record<string, unknown> = { leaf: 1 }
      for (let i = 0; i < depth; i++) cur = { nested: cur }
      return cur
    }

    const makeDoc = (config: Record<string, unknown>) => ({
      pulse_template: STARTER_FORMAT,
      type: 'workspace',
      id: 'report-depth-test',
      name: 'Report Depth Test',
      description: 'Tests report config depth limits.',
      icon: 'bar-chart-2',
      lists: [
        {
          key: 'items',
          name: 'Items',
          kind: 'person',
          columns: [{ name: 'Name', column_type: 'text', position: 0, is_name_column: 1 }],
        },
      ],
      reports: [
        { name: 'Nested Report', list: 'items', config },
      ],
    })

    // Depth 10 (root=0 -> ... -> leaf=11 -> value=12): within limit
    expect(parseStarter(makeDoc(nest(10))).ok).toBe(true)
    // Depth 13 (root=0 -> ... -> leaf=14 > 12): rejected
    expect(parseStarter(makeDoc(nest(13))).ok).toBe(false)
  })
})
