/**
 * Moves by themselves (6b-3) and the next-due summary on the seeded 5,000 ×
 * 40 workspace. Run with `npm run perf`; not part of `npm test`.
 *
 *  - a pass with no moves set up anywhere (what every save costs everyone);
 *  - the first pass with an overdue move on the 5,000-record list (it moves
 *    every overdue one), the next pass (nothing new: idempotent), and a pass
 *    with a figure move too;
 *  - the linked list's grid query with and without "the next … due among
 *    linked records", against one deadline load of that column.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from '../helpers'
import { seedWorkspace, type SeedResult } from '../seedWorkspace'

let t: TestDb
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp', getName: () => 'Pulse Perf', getVersion: () => '0.0.0-perf', on: () => {} },
  ipcMain: { handle: () => {}, on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: {}, shell: {},
  safeStorage: { isEncryptionAvailable: () => false },
}))
vi.mock('electron-store', () => ({ default: class { get(_k: string, d?: unknown) { return d } set() {} has() { return false } delete() {} } }))
vi.mock('../../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../../src/main/database')>('../../src/main/database')
  return { ...actual, getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql), registerCloseHook: () => {} }
})
vi.mock('../../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { buildGridQuery } from '../../src/main/database'
import { runAutoMoves } from '../../src/main/auto-moves'
import { saveStageConfig } from '../../src/main/stages'
import { loadDeadlines } from '../../src/main/deadlines'
import { gridWorkedOut } from '../../src/main/worked-out'

let seed: SeedResult
let stageCol: number
const results: Record<string, number> = {}

function time(label: string, fn: () => unknown, runs = 3): number {
  const ms: number[] = []
  for (let i = 0; i < runs; i++) { const t0 = performance.now(); fn(); ms.push(performance.now() - t0) }
  const best = Math.min(...ms)
  results[label] = Math.round(best * 10) / 10
  return best
}

beforeAll(() => {
  t = createTestDb()
  seed = seedWorkspace(t.db, { records: 5000, customColumns: 40 })
  // Moves by themselves only run with Stages and board switched on
  t.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('workspace_features', ?)").run(JSON.stringify({ stages: true }))
  stageCol = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Stage', 'dropdown', 99, ?)")
    .run(seed.gridId, JSON.stringify({ options: ['Open', 'Late', 'Closed'] })).lastInsertRowid)
  const put = t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)')
  t.db.transaction(() => { for (const id of seed.rowIds) put.run(id, stageCol, 'Open') })()
})
afterAll(() => {
  console.log('auto-moves perf (ms, best of runs):', JSON.stringify(results, null, 1))
  cleanupTestDb(t)
})

const listQuery = (gridId: number) => {
  const cols = t.db.prepare('SELECT id, grid_id, name, column_type, config FROM columns WHERE grid_id = ?').all(gridId) as Array<{ id: number; grid_id: number; name: string; column_type: string; config: string | null }>
  return t.db.prepare(buildGridQuery(cols.map(c => c.id), false, [], [], gridWorkedOut(t.db, cols, gridId))).all(gridId)
}

describe('moves by themselves at 5,000 records', () => {
  it('cost nothing when none are set up', () => {
    expect(time('pass, no moves set up', () => runAutoMoves(), 5)).toBeLessThan(50)
  })

  it('an overdue move: first pass moves the overdue ones, the next moves none', () => {
    saveStageConfig(stageCol, { options: [{ value: 'Open' }, { value: 'Late' }, { value: 'Closed', done: true }], autoMoves: [{ when: 'overdue', columnId: seed.deadlineColumnId, to: 'Late', from: ['Open'] }] })
    let moved = 0
    time('first pass (moves every overdue record)', () => { moved = runAutoMoves().moved }, 1)
    expect(moved).toBeGreaterThan(500)
    results['records moved on the first pass'] = moved
    time('next pass (nothing new)', () => expect(runAutoMoves().moved).toBe(0), 5)
  })

  it('with a figure move as well', () => {
    const num = seed.customColumnIds.find(id => (t.db.prepare('SELECT column_type FROM columns WHERE id = ?').get(id) as { column_type: string }).column_type === 'number')!
    saveStageConfig(stageCol, { options: [{ value: 'Open' }, { value: 'Late' }, { value: 'Closed', done: true }], autoMoves: [
      { when: 'overdue', columnId: seed.deadlineColumnId, to: 'Late', from: ['Open'] },
      { when: 'number', columnId: num, op: 'lt', number: -1e9, to: 'Open', from: ['Late'] },
    ] })
    time('pass with an overdue and a figure move (nothing new)', () => runAutoMoves(), 5)
  })
})

describe('the next due date among linked records at 5,000 records', () => {
  it('costs a list that uses it about one deadline load of that column', () => {
    time('linked list query, without it', () => listQuery(seed.linkedGridId), 5)
    // For scale: a plain summary over the same link (the earliest date typed in that column)
    const earliest = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Earliest review', 'summary', 49, ?)")
      .run(seed.linkedGridId, JSON.stringify({ summary: { link_type_id: seed.linkTypeId, direction: 'backward', show: 'earliest', column_id: seed.deadlineColumnId } })).lastInsertRowid)
    time('linked list query, with an "earliest" summary instead', () => listQuery(seed.linkedGridId), 5)
    t.db.prepare('DELETE FROM columns WHERE id = ?').run(earliest)
    time('one deadline load of the column', () => loadDeadlines({ gridId: seed.gridId, columnIds: [seed.deadlineColumnId] }), 5)
    t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Next review', 'summary', 50, ?)")
      .run(seed.linkedGridId, JSON.stringify({ summary: { link_type_id: seed.linkTypeId, direction: 'backward', show: 'next_due', column_id: seed.deadlineColumnId } }))
    // A change each time, so the due dates are worked out again (the worst case)
    let n = 0
    time('linked list query, with it (after a change)', () => { t.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('perf_tick', ?)").run(String(n++)); listQuery(seed.linkedGridId) }, 5)
    time('linked list query, with it (nothing changed)', () => listQuery(seed.linkedGridId), 5)
    expect(results['linked list query, with it (after a change)']! - results['linked list query, without it']!).toBeLessThan(3 * results['one deadline load of the column']! + 50)
  })
})
