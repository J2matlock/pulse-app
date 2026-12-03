/**
 * "Only when…" on a column that doesn't store cells (a link, a Files count, a
 * summary): the grid and every screen main feeds (dashboard, calendar,
 * reminders, Print what's due, the requirements summary) must read the same
 * value, so they give one answer.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, seedGrid, setDbFeatures, type TestDb } from './helpers'
import { localDateFromToday, localDateString } from '../src/shared/dates'
import type { ParsedAlertRule, GridRow } from '../src/shared/types'

let t: TestDb
type Db = typeof import('../src/main/database')
let realBuildGridQuery: Db['buildGridQuery']
vi.mock('../src/main/database', () => ({
  getDb: () => t.db,
  cachedStmt: (_k: string, sql: string) => t.db.prepare(sql),
  buildGridQuery: (...args: Parameters<Db['buildGridQuery']>) => realBuildGridQuery(...args),
}))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: false } }))

import { loadDeadlines } from '../src/main/deadlines'
import { recordColumnValues, gridWorkedOut } from '../src/main/worked-out'
import { getComplianceSummary } from '../src/main/compliance'
import { evaluateRuleForRow } from '../src/renderer/utils/deadlineCalc'
import { linkColumnSpecs } from '../src/shared/links'
import { fileCountColumnIds } from '../src/shared/attachments'
import { referencedColumns, engineRuleFrom } from '../src/shared/deadlineEngine'

let units: number, date: number, renter: number, files: number, count: number
let a: number, b: number, c: number
let ruleId: number

beforeEach(async () => {
  realBuildGridQuery = (await vi.importActual<Db>('../src/main/database')).buildGridQuery
  t = createTestDb()
  setDbFeatures(t.db)
  const db = t.db
  const u = seedGrid(db, { name: 'Units', columnTypes: ['text', 'date', 'link', 'file_count', 'summary'], rowCount: 3 })
  const r = seedGrid(db, { name: 'Renters', columnTypes: ['text'], rowCount: 2 })
  units = u.gridId
  ;[, date, renter, files, count] = u.columnIds as [number, number, number, number, number]
  ;[a, b, c] = u.rowIds as [number, number, number]
  const [bob, alice] = r.rowIds as [number, number]
  db.prepare("UPDATE rows SET display_name = 'Bob' WHERE id = ?").run(bob)
  db.prepare("UPDATE rows SET display_name = 'Alice' WHERE id = ?").run(alice)
  const lt = Number(db.prepare("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward, cardinality) VALUES (?, ?, 'Renter', 'Units', 'many_to_one')").run(units, r.gridId).lastInsertRowid)
  db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ link_type_id: lt, direction: 'forward' }), renter)
  db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify({ summary: { link_type_id: lt, direction: 'forward', show: 'count' } }), count)
  db.prepare('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)').run(lt, a, bob)
  db.prepare('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)').run(lt, c, alice)
  db.prepare("INSERT INTO attachments (row_id, file_name, mime_type, size_bytes, sha256) VALUES (?, 'lease.pdf', 'application/pdf', 10, 'x')").run(a)
  // A file in the Trash doesn't count
  db.prepare("INSERT INTO attachments (row_id, file_name, mime_type, size_bytes, sha256, deleted_at) VALUES (?, 'old.pdf', 'application/pdf', 10, 'y', datetime('now'))").run(b)
  ruleId = Number(db.prepare("INSERT INTO alert_rules (name, thresholds, interval_days) VALUES ('Inspection', '[]', 30)").run().lastInsertRowid)
  db.prepare('UPDATE columns SET name = ?, config = ? WHERE id = ?').run('Inspection', JSON.stringify({ alert_rule_id: ruleId }), date)
  for (const row of [a, b, c]) db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(row, date, localDateFromToday(-10))
})
afterEach(() => cleanupTestDb(t))

function gridRows(): GridRow[] {
  const cols = t.db.prepare('SELECT id, grid_id, name, column_type, config FROM columns WHERE grid_id = ?').all(units) as Array<{ id: number; grid_id: number; name: string; column_type: string; config: string | null }>
  const sql = realBuildGridQuery(cols.map(col => col.id), false, linkColumnSpecs(cols), fileCountColumnIds(cols), gridWorkedOut(t.db, cols, units))
  return t.db.prepare(sql).all(units) as GridRow[]
}

function withCondition(cond: Record<string, unknown>): ParsedAlertRule {
  const json = JSON.stringify({ whenFalse: 'hide', ...cond })
  t.db.prepare('UPDATE alert_rules SET rule_condition = ? WHERE id = ?').run(json, ruleId)
  return {
    id: ruleId, name: 'Inspection', thresholds: [], interval_days: 30, interval_months: 0, end_of_month: 0,
    kind: 'interval', rule_config: null, business_days: 0, rule_condition: json,
  } as unknown as ParsedAlertRule
}

const cases: Array<[string, () => Record<string, unknown>, () => number[]]> = [
  ['a link that is empty', () => ({ columnId: renter, op: 'empty' }), () => [b]],
  // A blank one is still counted for "filled in" and "is" (persona study R4): B with no renter
  ['a link that is filled in', () => ({ columnId: renter, op: 'not_empty' }), () => [a, b, c]],
  ['a link to a named record', () => ({ columnId: renter, op: 'is', values: ['bob'] }), () => [a, b]],
  ['a link not to a named record', () => ({ columnId: renter, op: 'is_not', values: ['Bob'] }), () => [b, c]],
  ['no files', () => ({ columnId: files, op: 'eq', number: 0 }), () => [b, c]],
  ['some files', () => ({ columnId: files, op: 'gt', number: 0 }), () => [a]],
  ['a summary count above 0', () => ({ columnId: count, op: 'gt', number: 0 }), () => [a, c]],
]

describe('"Only when" on a column that is not stored in cells', () => {
  it.each(cases)('gives the grid\'s answer everywhere: %s', (_name, cond, expected) => {
    const rule = withCondition(cond())
    const want = expected().sort((x, y) => x - y)
    const onGrid = gridRows().filter(row => evaluateRuleForRow(rule, row[`col_${date}`] ?? null, row, date).due !== null).map(row => row.row_id).sort((x, y) => x - y)
    expect(onGrid).toEqual(want)
    const inMain = loadDeadlines({ gridId: units }).map(d => d.row_id).sort((x, y) => x - y)
    expect(inMain).toEqual(want)
    // What the calendar and the Done/Extend actions read for one record
    const refs = referencedColumns(engineRuleFrom({ id: ruleId, interval_days: 30, rule_condition: JSON.stringify({ whenFalse: 'hide', ...cond() }) }))
    for (const row of gridRows()) {
      const one = recordColumnValues(t.db, row.row_id, refs)
      for (const id of refs) expect(one[id] ?? null).toEqual(row[`col_${id}`] === null || row[`col_${id}`] === undefined ? null : String(row[`col_${id}`]))
    }
    // The requirements summary for this month counts the same deadlines
    const summary = getComplianceSummary(localDateString().slice(0, 7), units)
    expect(summary.grids[0]!.deadlines.total).toBe(want.length)
  })
})
