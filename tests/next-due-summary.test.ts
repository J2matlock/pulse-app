/**
 * "The next <deadline> due among linked records" (summary show `next_due`):
 * for a few hundred seeded linked records under mixed rules, the summary is
 * exactly the minimum of the deadline engine's due dates (per-record
 * intervals, "only when" with pause, done dates, extensions, "due while
 * empty", archived and trashed records), in the list's one query and for a
 * single record, and a rule can count from it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'

let t: TestDb
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp', getName: () => 'Pulse Test', getVersion: () => '0.0.0-test', on: () => {} },
  ipcMain: { handle: () => {}, on: () => {} },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: {}, shell: {},
  safeStorage: { isEncryptionAvailable: () => false },
}))
vi.mock('electron-store', () => ({ default: class { get(_k: string, d?: unknown) { return d } set() {} has() { return false } delete() {} } }))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql), registerCloseHook: () => {} }
})

import { buildGridQuery } from '../src/main/database'
import { loadDeadlines } from '../src/main/deadlines'
import { gridWorkedOut, recordColumnValues } from '../src/main/worked-out'
import { localDateString } from '../src/shared/dates'
import { addDays } from '../src/shared/ymd'

const TODAY = localDateString()
/** A small seeded PRNG so the data is the same every run */
function rng(seed: number) { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 } }

let owners: number[], boats: number[], ownerGrid: number, boatGrid: number
let service: number, insurance: number, inspection: number, every: number, status: number
let summaries: { service: number; insurance: number; inspection: number }
let linkType: number

const rule = (fields: Record<string, unknown>) => {
  const cols = ['name', 'thresholds', ...Object.keys(fields)]
  return Number(t.db.prepare(`INSERT INTO alert_rules (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run('r', '[]', ...Object.values(fields)).lastInsertRowid)
}
const put = (rowId: number, col: number, value: string | null) => t.db.prepare('INSERT OR REPLACE INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, col, value)
const summary = (name: string, columnId: number) => Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, ?, 'summary', 9, ?)")
  .run(ownerGrid, name, JSON.stringify({ summary: { link_type_id: linkType, direction: 'backward', show: 'next_due', column_id: columnId } })).lastInsertRowid)

beforeEach(() => {
  t = createTestDb()
  const o = seedGrid(t.db, { name: 'Owners', rowCount: 60, columnCount: 1 })
  const b = seedGrid(t.db, { name: 'Boats', rowCount: 300, columnCount: 6 })
  ownerGrid = o.gridId; boatGrid = b.gridId; owners = o.rowIds; boats = b.rowIds
  ;[, service, insurance, inspection, every, status] = b.columnIds as [number, number, number, number, number, number]
  t.db.prepare("UPDATE columns SET name = 'Status', column_type = 'dropdown', config = ? WHERE id = ?").run(JSON.stringify({ options: ['Active', 'On hold'] }), status)
  t.db.prepare("UPDATE columns SET name = 'Every', column_type = 'number' WHERE id = ?").run(every)
  // Every N days from the record (30 when blank), paused while On hold
  const r1 = rule({ interval_days: 30, kind: 'interval', rule_config: JSON.stringify({ kind: 'interval', everyColumnId: every, unit: 'days' }),
    rule_condition: JSON.stringify({ columnId: status, op: 'is', values: ['Active'], whenFalse: 'pause' }) })
  // Due while empty, 10 days from when the record was added
  const r2 = rule({ kind: 'missing', rule_config: JSON.stringify({ kind: 'missing', allowDays: 10 }) })
  // The date is the deadline; some marked done, some extended
  const r3 = rule({ interval_days: null, kind: 'interval' })
  t.db.prepare("UPDATE columns SET name = 'Service', column_type = 'date', config = ? WHERE id = ?").run(JSON.stringify({ alert_rule_id: r1 }), service)
  t.db.prepare("UPDATE columns SET name = 'Insurance', column_type = 'date', config = ? WHERE id = ?").run(JSON.stringify({ alert_rule_id: r2 }), insurance)
  t.db.prepare("UPDATE columns SET name = 'Inspection', column_type = 'deadline', config = ? WHERE id = ?").run(JSON.stringify({ alert_rule_id: r3 }), inspection)
  linkType = Number(t.db.prepare("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward) VALUES (?, ?, 'Owner', 'Boats')").run(boatGrid, ownerGrid).lastInsertRowid)
  summaries = { service: summary('Next service', service), insurance: summary('Next insurance', insurance), inspection: summary('Next inspection', inspection) }

  const rand = rng(42)
  const day = () => addDays(TODAY, Math.floor(rand() * 200) - 100)
  boats.forEach((id, i) => {
    if (rand() < 0.85) put(id, service, day())
    if (rand() < 0.5) put(id, every, String(Math.floor(rand() * 90)))
    put(id, status, rand() < 0.25 ? 'On hold' : 'Active')
    if (rand() < 0.6) put(id, insurance, day())
    if (rand() < 0.9) put(id, inspection, day())
    const insp = (t.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(id, inspection) as { value: string } | undefined)?.value
    if (insp && rand() < 0.2) t.db.prepare('INSERT INTO deadline_done (row_id, column_id, done_for) VALUES (?, ?, ?)').run(id, inspection, insp)
    else if (insp && rand() < 0.2) t.db.prepare("INSERT INTO deadline_extensions (row_id, column_id, original_due, new_due, reason, anchor_value) VALUES (?, ?, ?, ?, 'Waiting on a part', ?)").run(id, inspection, insp, addDays(insp, 21), insp)
    if (i % 3 !== 2) t.db.prepare('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)').run(linkType, id, owners[Math.floor(rand() * owners.length)])
    // Some added weeks ago, so "due while empty" is overdue for some
    t.db.prepare("UPDATE rows SET created_at = datetime('now', ?) WHERE id = ?").run(`-${Math.floor(rand() * 40)} days`, id)
    if (i % 17 === 0) t.db.prepare("UPDATE rows SET archived_at = datetime('now'), is_active = 0 WHERE id = ?").run(id)
    if (i % 23 === 0) t.db.prepare("UPDATE rows SET deleted_at = datetime('now'), is_active = 0 WHERE id = ?").run(id)
  })
})
afterEach(() => cleanupTestDb(t))

/** What the summary must be: per owner, the soonest engine due date among its linked boats */
function expected(columnId: number): Map<number, string> {
  const due = new Map(loadDeadlines({ gridId: boatGrid, columnIds: [columnId], today: TODAY }).map(d => [d.row_id, d.due!]))
  const out = new Map<number, string>()
  for (const l of t.db.prepare('SELECT from_row_id, to_row_id FROM record_links WHERE link_type_id = ?').all(linkType) as Array<{ from_row_id: number; to_row_id: number }>) {
    const d = due.get(l.from_row_id)
    if (d && (!out.has(l.to_row_id) || d < out.get(l.to_row_id)!)) out.set(l.to_row_id, d)
  }
  return out
}

describe('the next due date among linked records', () => {
  it('equals the minimum of the engine\'s due dates, in the list\'s one query and for one record', () => {
    const cols = t.db.prepare('SELECT id, grid_id, name, column_type, config FROM columns WHERE grid_id = ?').all(ownerGrid) as Array<{ id: number; grid_id: number; name: string; column_type: string; config: string | null }>
    const rows = t.db.prepare(buildGridQuery(cols.map(c => c.id), false, [], [], gridWorkedOut(t.db, cols, ownerGrid))).all(ownerGrid) as Array<Record<string, unknown> & { row_id: number }>
    let checked = 0
    for (const [key, columnId] of Object.entries({ service, insurance, inspection })) {
      const want = expected(columnId)
      const col = summaries[key as keyof typeof summaries]
      for (const r of rows) {
        expect(r[`col_${col}`] ?? null, `${key} for owner ${r.row_id}`).toBe(want.get(r.row_id) ?? null)
        checked++
      }
      // One record at a time (deadline rules, forms, the record page) agrees too
      for (const owner of owners.slice(0, 10)) expect(recordColumnValues(t.db, owner, [col])[col]).toBe(want.get(owner) ?? null)
      expect(want.size).toBeGreaterThan(20)
    }
    expect(checked).toBe(180)
  })

  it('follows a change at the next read, and a deadline rule can count from it', () => {
    const owner = owners[0]!
    const boat = boats.find(b => (t.db.prepare('SELECT 1 FROM record_links WHERE from_row_id = ? AND to_row_id = ?').get(b, owner)))!
    put(boat, inspection, addDays(TODAY, -400))
    t.db.prepare('DELETE FROM deadline_done WHERE row_id = ?').run(boat)
    t.db.prepare('DELETE FROM deadline_extensions WHERE row_id = ?').run(boat)
    t.db.prepare('UPDATE rows SET is_active = 1, archived_at = NULL, deleted_at = NULL WHERE id = ?').run(boat)
    expect(recordColumnValues(t.db, owner, [summaries.inspection])[summaries.inspection]).toBe(addDays(TODAY, -400))
    // "7 days before the next inspection"
    const r = rule({ kind: 'relative', rule_config: JSON.stringify({ kind: 'relative', anchorColumnId: 'self', offset: { days: 7, direction: 'before' } }) })
    t.db.prepare('UPDATE columns SET config = json_set(config, \'$.alert_rule_id\', ?) WHERE id = ?').run(r, summaries.inspection)
    const d = loadDeadlines({ gridId: ownerGrid, rowIds: [owner], columnIds: [summaries.inspection], today: TODAY })
    expect(d[0]).toMatchObject({ row_id: owner, due: addDays(TODAY, -407), worked_out: true })
  })

  it('costs a list that does not use it nothing', () => {
    const cols = t.db.prepare('SELECT id, grid_id, name, column_type, config FROM columns WHERE grid_id = ?').all(boatGrid) as Array<{ id: number; grid_id: number; name: string; column_type: string; config: string | null }>
    t.db.prepare(buildGridQuery(cols.map(c => c.id), false, [], [], gridWorkedOut(t.db, cols, boatGrid))).all(boatGrid)
    expect(t.db.prepare("SELECT 1 FROM sqlite_temp_master WHERE name = 'pulse_next_due'").get()).toBeUndefined()
  })

  it('is blank when the column it reads has no rule any more', () => {
    t.db.prepare("UPDATE columns SET config = '{}' WHERE id = ?").run(service)
    expect(recordColumnValues(t.db, owners[0]!, [summaries.service])[summaries.service]).toBeNull()
  })
})
