/**
 * Done, then Undo, leaves a deadline exactly as it was, for every kind that
 * has a Done; Redo gives what Done gave. Done and its Undo also do what a
 * cell edit does to the date: the record's name and a repeating appointment
 * series that ends on it follow.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'
import { localDateString, localDateFromToday } from '../src/shared/dates'

let t: TestDb
vi.mock('../src/main/database', () => ({
  getDb: () => t.db,
  cachedStmt: (_k: string, sql: string) => t.db.prepare(sql),
  upsertCell: (rowId: number, columnId: number, value: string | null) => t.db.prepare(`INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(rowId, columnId, value),
}))

import { loadDeadlines, loadGridDeadlineContext, withoutUndone } from '../src/main/deadlines'
import { markDone, undoMarkDone, markMeterDone } from '../src/main/deadline-actions'
import { writeCellEdit } from '../src/main/cell-write'
import { createAppointment } from '../src/main/appointments'
import { getComplianceSummary } from '../src/main/compliance'

const ruleOf = (sql: string, ...args: unknown[]) => Number(t.db.prepare(sql).run(...args).lastInsertRowid)
const put = (rowId: number, columnId: number, value: string) => t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?) ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value').run(rowId, columnId, value)
const cell = (rowId: number, columnId: number) => (t.db.prepare('SELECT value FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, columnId) as { value: string | null } | undefined)?.value ?? null
const state = (gridId: number) => ({ items: loadDeadlines({ gridId, includeDone: true, includePaused: true }), context: loadGridDeadlineContext(gridId) })

describe('withoutUndone', () => {
  const c = (old_value: string | null, new_value: string | null) => ({ old_value, new_value })
  it('drops a change put back by the next one, nested ones too, and keeps the rest', () => {
    expect(withoutUndone([c('a', 'b'), c('b', 'a')])).toEqual([])
    expect(withoutUndone([c('x', 'a'), c('a', 'b'), c('b', 'c'), c('c', 'b'), c('b', 'a')])).toEqual([c('x', 'a')])
    expect(withoutUndone([c('a', 'b'), c('b', 'c')])).toEqual([c('a', 'b'), c('b', 'c')])
    expect(withoutUndone([c(null, 'a'), c('a', '')])).toEqual([])
  })
})

describe('Done, Undo and Redo on a fixed-date rule (calendar)', () => {
  let gridId: number, rowId: number, paid: number
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 3, 12, 0, 0) })
    t = createTestDb()
    const g = seedGrid(t.db, { columnTypes: ['text', 'date'], columnCount: 2, rowCount: 1 })
    gridId = g.gridId; rowId = g.rowIds[0]!; paid = g.columnIds[1]!
    const rule = ruleOf("INSERT INTO alert_rules (name, thresholds, kind, rule_config, created_at) VALUES ('Rent', '[]', 'calendar', ?, '2026-01-01 12:00:00')",
      JSON.stringify({ kind: 'calendar', months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], day: 1, lead: 5 }))
    t.db.prepare("UPDATE columns SET name = 'Paid through', config = ? WHERE id = ?").run(JSON.stringify({ alert_rule_id: rule }), paid)
    t.db.prepare("UPDATE rows SET created_at = '2026-01-01 12:00:00' WHERE id = ?").run(rowId)
    // November's rent paid late, on Nov 28; October's on Oct 1
    put(rowId, paid, '2026-11-28')
    const cellId = (t.db.prepare('SELECT id FROM cells WHERE row_id = ? AND column_id = ?').get(rowId, paid) as { id: number }).id
    t.db.prepare("INSERT INTO cell_history (cell_id, row_id, column_id, old_value, new_value, changed_at) VALUES (?, ?, ?, '2026-10-01', '2026-11-28', '2026-11-28 12:00:00')").run(cellId, rowId, paid)
  })
  afterEach(() => { vi.useRealTimers(); cleanupTestDb(t) })

  it('Undo puts December\'s rent back as owed, and Redo covers it again', () => {
    const before = state(gridId)
    expect(before.items.find(d => d.column_id === paid)).toMatchObject({ due: '2026-12-01', state: 'overdue' })
    const done = markDone(rowId, paid, { kind: 'repeat' })
    const afterDone = state(gridId)
    expect(afterDone.items.some(d => d.column_id === paid && d.due === '2026-12-01')).toBe(false)
    undoMarkDone(rowId, paid, done)
    expect(state(gridId)).toEqual(before)
    // The same through a cell edit's Undo (CELL_UPDATE, silent)
    const again = markDone(rowId, paid, { kind: 'repeat' })
    expect(state(gridId).items).toEqual(afterDone.items)
    t.db.transaction(() => writeCellEdit(rowId, paid, gridId, again.previous, { name: 'Paid through', column_type: 'date', config: {} }, { silent: true }))()
    expect(state(gridId)).toEqual(before)
  })
})

describe('Done, Undo and Redo on other kinds', () => {
  let gridId: number, rowId: number, review: number, license: number, serviced: number, odo: number, lastOdo: number
  beforeEach(() => {
    t = createTestDb()
    const g = seedGrid(t.db, { columnTypes: ['text', 'date', 'date', 'date', 'number', 'number'], columnCount: 6, rowCount: 1 })
    gridId = g.gridId; rowId = g.rowIds[0]!
    ;[, review, license, serviced, odo, lastOdo] = g.columnIds as [number, number, number, number, number, number]
    const yearly = ruleOf("INSERT INTO alert_rules (name, thresholds, interval_months) VALUES ('Yearly', '[]', 12)")
    const oneOff = ruleOf("INSERT INTO alert_rules (name, thresholds) VALUES ('Once', '[]')")
    const oil = ruleOf("INSERT INTO alert_rules (name, thresholds, kind, rule_config) VALUES ('Oil', '[]', 'meter', ?)",
      JSON.stringify({ kind: 'meter', readingColumnId: odo, lastServiceReadingColumnId: lastOdo, every: 5000, unit: 'mi', timeFallback: { months: 6 } }))
    const setCol = t.db.prepare('UPDATE columns SET name = ?, config = ? WHERE id = ?')
    setCol.run('Review', JSON.stringify({ alert_rule_id: yearly }), review)
    setCol.run('License', JSON.stringify({ alert_rule_id: oneOff }), license)
    setCol.run('Oil change', JSON.stringify({ alert_rule_id: oil }), serviced)
    setCol.run('Odometer', '{}', odo)
    setCol.run('Last service', '{}', lastOdo)
    put(rowId, review, localDateFromToday(-400))
    put(rowId, license, localDateFromToday(-3))
    put(rowId, serviced, localDateFromToday(-31))
    put(rowId, odo, '40000'); put(rowId, lastOdo, '37000')
  })
  afterEach(() => cleanupTestDb(t))

  it('a repeating date', () => {
    const before = state(gridId)
    const done = markDone(rowId, review, { kind: 'repeat' })
    const afterDone = state(gridId)
    undoMarkDone(rowId, review, done)
    expect(state(gridId)).toEqual(before)
    const redo = markDone(rowId, review, { kind: 'repeat' })
    expect(state(gridId).items).toEqual(afterDone.items)
    undoMarkDone(rowId, review, redo)
    expect(state(gridId)).toEqual(before)
  })

  it('a one-off renewed, and finished', () => {
    const before = state(gridId)
    const renewed = markDone(rowId, license, { kind: 'renewed', newDate: localDateFromToday(300) })
    undoMarkDone(rowId, license, renewed)
    expect(state(gridId)).toEqual(before)
    const finished = markDone(rowId, license, { kind: 'finished' })
    const afterDone = state(gridId)
    undoMarkDone(rowId, license, finished)
    expect(state(gridId)).toEqual(before)
    markDone(rowId, license, { kind: 'finished' })
    expect(state(gridId)).toEqual(afterDone)
  })

  it('a reading (meter), undone as the dashboard does it', () => {
    const before = state(gridId)
    const done = markMeterDone(rowId, serviced, 41250)
    const afterDone = state(gridId)
    const cols = { [serviced]: 'date', [odo]: 'number', [lastOdo]: 'number' } as Record<number, string>
    const undo = (previous: Record<number, string | null>) => t.db.transaction(() => {
      for (const [col, value] of Object.entries(previous)) writeCellEdit(rowId, Number(col), gridId, value, { name: 'x', column_type: cols[Number(col)]!, config: {} }, { silent: true })
    })()
    undo(done.previous)
    expect(state(gridId)).toEqual(before)
    const redo = markMeterDone(rowId, serviced, 41250)
    expect(state(gridId).items).toEqual(afterDone.items)
    undo(redo.previous)
    expect(state(gridId)).toEqual(before)
  })

  it('Done and its Undo rename a record whose name shows the date', () => {
    t.db.prepare("UPDATE grids SET display_format = '{Odometer} · {Review}' WHERE id = ?").run(gridId)
    const name = () => (t.db.prepare('SELECT display_name FROM rows WHERE id = ?').get(rowId) as { display_name: string | null }).display_name
    const done = markDone(rowId, review, { kind: 'repeat' })
    const afterDone = name()
    expect(afterDone).toContain('40000')
    undoMarkDone(rowId, review, done)
    expect(name()).not.toBe(afterDone)
    markDone(rowId, review, { kind: 'repeat' })
    expect(name()).toBe(afterDone)
    markMeterDone(rowId, serviced, 45210)
    expect(name()).toContain('45210')
  })

  it('a renewal extends a repeating appointment series that ends on that date, and its Undo shortens it again', () => {
    const today = localDateString()
    put(rowId, license, localDateFromToday(10))
    createAppointment({ row_id: rowId, title: 'Session', start_at: `${today}T15:00` }, { freq: 'weekly', interval: 1, untilColumnId: license })
    const sessions = () => (t.db.prepare('SELECT COUNT(*) AS n FROM appointments WHERE row_id = ?').get(rowId) as { n: number }).n
    // Today and in a week, up to the license date in 10 days
    expect(sessions()).toBe(2)
    const renewed = markDone(rowId, license, { kind: 'renewed', newDate: localDateFromToday(20) })
    expect(sessions()).toBe(3)
    undoMarkDone(rowId, license, renewed)
    expect(sessions()).toBe(2)
    expect(cell(rowId, license)).toBe(localDateFromToday(10))
  })
})

describe('a past month\'s requirements summary', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 10, 15, 12, 0, 0) })
    t = createTestDb()
  })
  afterEach(() => { vi.useRealTimers(); cleanupTestDb(t) })

  it('counts a one-off finished after that month as overdue in that month', () => {
    const g = seedGrid(t.db, { columnTypes: ['text', 'date'], columnCount: 2, rowCount: 1 })
    const [, check] = g.columnIds as [number, number]
    const rowId = g.rowIds[0]!
    const rule = ruleOf("INSERT INTO alert_rules (name, thresholds, created_at) VALUES ('Background check', '[]', '2026-01-01 12:00:00')")
    t.db.prepare("UPDATE columns SET name = 'Background check', config = ? WHERE id = ?").run(JSON.stringify({ alert_rule_id: rule }), check)
    t.db.prepare("UPDATE rows SET display_name = 'Ana', created_at = '2026-01-01 12:00:00' WHERE id = ?").run(rowId)
    put(rowId, check, '2026-10-10')
    // Marked Finished on Nov 5
    t.db.prepare("INSERT INTO deadline_done (row_id, column_id, done_for, done_at) VALUES (?, ?, '2026-10-10', '2026-11-05 15:00:00')").run(rowId, check)
    const october = getComplianceSummary('2026-10', g.gridId).grids[0]!.deadlines
    expect(october).toMatchObject({ total: 1, onTime: 0 })
    expect(october.exceptions).toEqual([expect.objectContaining({ clientName: 'Ana', due: '2026-10-10' })])
    // This month it's finished, which counts as done on time
    expect(getComplianceSummary('2026-11', g.gridId).grids[0]!.deadlines).toMatchObject({ total: 1, onTime: 1, exceptions: [] })
  })
})
