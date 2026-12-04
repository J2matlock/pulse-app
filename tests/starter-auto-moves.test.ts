/**
 * Moves by themselves (6b-3) in template files: arriving by names, the
 * sample records moving on the first pass, "Save my setup…" writing them
 * back by name, the file check, and an update saying it adds them.
 * Fixture: tests/fixtures/templates/storage-auto-moves.pulse (invented lockers).
 */
import { describe, it, expect, beforeEach, afterEach, vi, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getName: () => 'Pulse Test', getVersion: () => '0.0.0-test', on: () => {} },
  ipcMain: { handle: () => {}, on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: {}, shell: {},
  safeStorage: { isEncryptionAvailable: () => false },
}))

let testDb: TestDb
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => testDb.db, cachedStmt: (_k: string, sql: string) => testDb.db.prepare(sql), openDatabase: () => {}, closeDatabase: () => {}, registerCloseHook: () => {}, resolveDatabasePath: () => '/tmp/test.db' }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { parseStarter } from '../src/shared/starters/schema'
import { applyStarter, exportWorkspaceStarter, loadStarter } from '../src/main/starters'
import { planStarterUpdate } from '../src/main/starter-update'
import { runAutoMoves, recentAutoMoves } from '../src/main/auto-moves'
import { stageConfigOf } from '../src/shared/stages'
import { recordColumnValues } from '../src/main/worked-out'
import { resolvePlaceholders } from '../src/main/placeholders'

const FIXTURE = join(__dirname, 'fixtures', 'templates', 'storage-auto-moves.pulse')
type FileList = Record<string, unknown> & { stage: { autoMoves: Array<Record<string, unknown>> } }
const file = () => JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown> & { lists: FileList[] }

let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'pulse-auto-moves-file-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => {
  testDb = createTestDb()
  // Moves by themselves only run with Stages and board switched on (off in a blank workspace)
  testDb.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('workspace_features', ?)").run(JSON.stringify({ stages: true }))
})
afterEach(() => { cleanupTestDb(testDb) })

const write = (data: unknown) => { const p = join(dir, `f-${Math.random().toString(36).slice(2)}.pulse`); writeFileSync(p, JSON.stringify(data)); return p }
const grid = () => (testDb.db.prepare("SELECT id FROM grids WHERE name = 'Lockers'").get() as { id: number }).id
const col = (name: string) => (testDb.db.prepare('SELECT id, column_type, config FROM columns WHERE grid_id = ? AND name = ?').get(grid(), name) as { id: number; column_type: string; config: string | null })
const apply = (path = FIXTURE, sampleData = true) => applyStarter({ filePath: path }, { lists: ['lockers', 'renters'], applyWords: false, applyFeatures: false, sampleData })
const stageOf = (name: string) => (testDb.db.prepare("SELECT c.value FROM rows r JOIN cells c ON c.row_id = r.id AND c.column_id = ? WHERE r.display_name = ?").get(col('Status').id, name) as { value: string }).value

describe('a template file with moves by themselves', () => {
  it('arrives by names, and its sample records move on the first pass', () => {
    expect(apply().warnings).toEqual([])
    expect(stageConfigOf(col('Status'))!.autoMoves).toEqual([
      { when: 'overdue', columnId: col('Rent due date').id, to: 'Past due', from: ['Rented'] },
      { when: 'step', columnId: col('Notices').id, step: 1, to: 'Past due', from: ['Rented'] },
      // A stage named in another case is the board's own
      { when: 'number', columnId: col('Rent owed').id, op: 'lte', number: 0, to: 'Rented', from: ['Past due'] },
    ])
    const run = runAutoMoves()
    expect(run.moved).toBe(1)
    expect(stageOf('A1')).toBe('Past due')
    expect(stageOf('A2')).toBe('Vacant')
    expect(stageOf('A3')).toBe('Past due')
    // Nothing owed on the Past due one: back to Rented
    const a3 = (testDb.db.prepare("SELECT id FROM rows WHERE display_name = 'A3'").get() as { id: number }).id
    testDb.db.prepare('UPDATE cells SET value = ? WHERE row_id = ? AND column_id = ?').run('0', a3, col('Rent owed').id)
    expect(runAutoMoves().rowIds).toEqual([a3])
    expect(stageOf('A3')).toBe('Rented')
    expect(recentAutoMoves().items.map(i => i.reason).sort()).toEqual(['Rent due date passed on Jan 15, 2020', 'Rent owed reached 0 or less (now $0.00)'])
  })

  it('a renter shows the next rent due among their lockers, in the list and in a letter', () => {
    apply()
    const renters = (testDb.db.prepare("SELECT id FROM grids WHERE name = 'Renters'").get() as { id: number }).id
    const ann = (testDb.db.prepare("SELECT id FROM rows WHERE display_name = 'Ann Example'").get() as { id: number }).id
    const next = (testDb.db.prepare('SELECT id, config FROM columns WHERE grid_id = ? AND name = ?').get(renters, 'Next rent due') as { id: number; config: string })
    expect(JSON.parse(next.config).summary).toMatchObject({ show: 'next_due', column_id: col('Rent due date').id, direction: 'backward' })
    expect(recordColumnValues(testDb.db, ann, [next.id])[next.id]).toBe('2020-01-15')
    const content = (testDb.db.prepare("SELECT content FROM letter_templates WHERE name = 'Rent reminder'").get() as { content: string }).content
    const r = resolvePlaceholders(content, ann, renters)
    expect(r.unknown).toEqual([])
    expect(r.text).toContain('your next rent is due Jan 15, 2020')
    // Written back by name
    const out = exportWorkspaceStarter()
    const cfg = JSON.parse(out.lists!.find(l => l.name === 'Renters')!.columns.find(c => c.name === 'Next rent due')!.config!) as { summary: unknown }
    expect(cfg.summary).toEqual({ link: 'Lockers', show: 'next_due', column: 'Rent due date' })
  })

  it('"Save my setup…" writes them back by name, and the saved file checks clean', () => {
    apply(FIXTURE, false)
    const out = exportWorkspaceStarter()
    const lockers = out.lists!.find(l => l.name === 'Lockers')!
    expect(lockers.stage!.autoMoves).toEqual([
      { when: 'overdue', column: 'Rent due date', to: 'Past due', from: ['Rented'] },
      { when: 'step', column: 'Notices', step: 'Second notice', to: 'Past due', from: ['Rented'] },
      { when: 'number', column: 'Rent owed', op: 'lte', number: 0, to: 'Rented', from: ['Past due'] },
    ])
    const saved = JSON.parse(JSON.stringify(out)) as unknown
    expect(parseStarter(saved).ok).toBe(true)
    const py = execFileSync('python3', [join(__dirname, '..', 'scripts', 'starters', 'check_starter.py'), write(saved)], { encoding: 'utf8' })
    expect(py).not.toMatch(/move by itself/)
  })

  it('a move that names a column or stage the list doesn\'t have is caught', () => {
    const bad = file()
    bad.lists[0]!.stage.autoMoves[0]!.column = 'Paid through'
    expect(parseStarter(bad)).toMatchObject({ ok: false, error: expect.stringMatching(/watches a column “Paid through”/) })
    const badStage = file()
    badStage.lists[0]!.stage.autoMoves[0]!.to = 'Gone'
    expect(parseStarter(badStage)).toMatchObject({ ok: false, error: expect.stringMatching(/names a stage “Gone”/) })
    let py = ''
    try { execFileSync('python3', [join(__dirname, '..', 'scripts', 'starters', 'check_starter.py'), write(bad)], { encoding: 'utf8' }) } catch (e) { py = String((e as { stdout?: string }).stdout ?? '') }
    expect(py).toMatch(/unknown column Paid through/)
  })

  it('an update that adds a move says so before it applies', () => {
    const v1 = file()
    v1.lists[0]!.stage.autoMoves = []
    apply(write(v1), false)
    const v2 = file()
    v2.version = 2
    const plan = planStarterUpdate(loadStarter({ filePath: write(v2) }))
    const line = plan.groups.flatMap(g => g.items).find(i => i.kind === 'stage')
    expect(line?.detail).toMatch(/move along the board by themselves \(when Rent due date becomes overdue, to Past due; /)
  })
})
