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
import { removeSampleData, restoreSampleData } from '../src/main/sample-data'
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

  it('resets auto_number next on removeSampleData() and restores it on restoreSampleData()', () => {
    const starter = {
      pulse_template: STARTER_FORMAT,
      type: 'workspace' as const,
      id: 'auto-num-sample-test',
      name: 'Auto Number Sample Test',
      description: 'Tests auto_number sequence reset and restore.',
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
    const getNext = () => {
      const row = testDb.db.prepare("SELECT config FROM columns WHERE grid_id = ? AND column_type = 'auto_number'").get(gridId) as { config: string }
      return parseAutoNumberConfig(row.config).next
    }

    expect(getNext()).toBe(4)

    const removed = removeSampleData()
    expect(removed.removed).toBe(3)
    expect(getNext()).toBe(1)

    const restored = restoreSampleData()
    expect(restored.restored).toBe(3)
    expect(getNext()).toBe(4)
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
