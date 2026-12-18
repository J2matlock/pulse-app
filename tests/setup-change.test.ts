import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanupTestDb, createTestDb, seedGrid, type TestDb } from './helpers'
import { diffSetup, keepSetupChange, revertSetupChange, snapshotSetup } from '../src/main/setup-change'
import { refreshDisplayNames } from '../src/main/display-names'

let t: TestDb
vi.mock('../src/main/database', () => ({
  getDb: () => t.db,
  cachedStmt: (_key: string, sql: string) => t.db.prepare(sql),
  registerCloseHook: () => {},
}))

beforeEach(() => { t = createTestDb() })
afterEach(() => { cleanupTestDb(t) })

function setup() {
  const { db } = t
  const { gridId, columnIds, rowIds } = seedGrid(db, { name: 'Studio', columnCount: 2, rowCount: 1 })
  const [name, city] = columnIds as [number, number]
  const row = rowIds[0]!
  const rename = db.prepare('UPDATE columns SET name = ? WHERE id = ?')
  rename.run('Name', name)
  rename.run('City', city)
  db.prepare('UPDATE grids SET display_format = ? WHERE id = ?').run('{Name} — {City}', gridId)
  const put = db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)')
  put.run(row, name, 'Sample')
  put.run(row, city, 'London')
  refreshDisplayNames(gridId)
  const display = () => db.prepare('SELECT display_name FROM rows WHERE id = ?').pluck().get(row)
  expect(display()).toBe('Sample — London')
  return { db, gridId, city, row, display, before: snapshotSetup(db) }
}

describe('undoing an update keeps the display format on every record', () => {
  it('leaves formatted names alone during an update to column help, even with intervening data edits', () => {
    const { db, gridId, city, row, display, before } = setup()
    db.prepare('UPDATE columns SET description = ? WHERE id = ?').run('Where to meet', city)
    const token = keepSetupChange(diffSetup(before, snapshotSetup(db)))
    db.prepare('UPDATE cells SET value = ? WHERE row_id = ? AND column_id = ?').run('Leeds', row, city)
    refreshDisplayNames(gridId)
    db.exec(`CREATE TEMP TRIGGER detect_record_change BEFORE UPDATE OF display_name ON rows
      BEGIN SELECT RAISE(ABORT, 'metadata edit touched record'); END`)
    revertSetupChange(token, 'undo')
    expect(display()).toBe('Sample — Leeds')
    expect(diffSetup(before, snapshotSetup(db))).toEqual([])
    revertSetupChange(token, 'redo')
    expect(display()).toBe('Sample — Leeds')
    expect(db.prepare('SELECT description FROM columns WHERE id = ?').pluck().get(city)).toBe('Where to meet')
  })

  it('rebuilds the display after a real column and format change in either direction', () => {
    const { db, gridId, city, display, before } = setup()
    db.prepare('UPDATE columns SET name = ? WHERE id = ?').run('Venue', city)
    db.prepare('UPDATE grids SET display_format = ? WHERE id = ?').run('{Venue} / {Name}', gridId)
    refreshDisplayNames(gridId)
    const token = keepSetupChange(diffSetup(before, snapshotSetup(db)))
    expect(display()).toBe('London / Sample')
    revertSetupChange(token, 'undo')
    expect(display()).toBe('Sample — London')
    revertSetupChange(token, 'redo')
    expect(display()).toBe('London / Sample')
  })
})
