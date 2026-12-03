/**
 * "Also count it as missing while the date is empty": a dated rule whose
 * date (its own, or the one a "from another date" rule counts from) is blank
 * is due exactly as "Due while this is empty", obeying "only when"; main
 * lists it as missing (no Done) and a required column isn't reported twice.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'
import { tmpdir } from 'os'
import { evaluate, engineRuleFrom, parseRuleConfig, referencedColumns, type EngineRule } from '../src/shared/deadlineEngine'
import { ruleSummary } from '../src/shared/ruleSummary'
import { localDateString } from '../src/shared/dates'
import { addDays } from '../src/shared/ymd'

let t: TestDb
vi.mock('electron', () => ({ app: { getPath: () => tmpdir(), isPackaged: false, getVersion: () => '0.0.0' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { loadDeadlines } from '../src/main/deadlines'
import { portableRuleFields, resolveRuleFields } from '../src/main/rule-columns'
import { markDone } from '../src/main/deadline-actions'
import { getMissingInfo } from '../src/main/missing-info'

const TODAY = '2026-03-10'
const STATUS = 4, APPLIED = 5, HIRED = 6
const rule = (kind: string, cfg: Record<string, unknown> | null, condition?: Record<string, unknown>, days = 0): EngineRule =>
  engineRuleFrom({ id: 1, kind, interval_days: days, rule_config: cfg ? JSON.stringify({ kind, ...cfg }) : null, ...(condition ? { rule_condition: JSON.stringify(condition) } : {}) })

describe('the engine', () => {
  it('an expiry date left empty is missing from the day the record was added; entered, it is the plain rule again', () => {
    const r = rule('interval', { missingWhenEmpty: true })
    const res = evaluate(r, { today: TODAY, columnDate: null, recordAdded: '2026-03-01' })
    expect(res).toMatchObject({ due: '2026-03-01', state: 'overdue', label: 'Missing', missing: true })
    expect(res.detail).toBe('Nothing entered yet · counted from Mar 1, 2026')
    expect(evaluate(r, { today: TODAY, columnDate: '  ', recordAdded: '2026-03-01' }).missing).toBe(true)
    const entered = evaluate(r, { today: TODAY, columnDate: '2026-04-01', recordAdded: '2026-03-01' })
    expect(entered).toMatchObject({ due: '2026-04-01', state: 'ok' })
    expect(entered.missing).toBeUndefined()
    // Without the tick (stored rules from before): nothing at all, as before
    expect(evaluate(rule('interval', null), { today: TODAY, columnDate: null, recordAdded: '2026-03-01' }).state).toBe('none')
  })

  it('the allowance counts from the record added or from a date column, like "Due while this is empty"', () => {
    const added = rule('interval', { missingWhenEmpty: true, missingAllowDays: 30 })
    expect(evaluate(added, { today: TODAY, columnDate: null, recordAdded: '2026-03-01' })).toMatchObject({ due: '2026-03-31', state: 'ok', missing: true })
    const hired = rule('interval', { missingWhenEmpty: true, missingAllowDays: 14, missingFromColumnId: HIRED }, undefined, 365)
    expect(referencedColumns(hired)).toEqual([HIRED])
    expect(evaluate(hired, { today: TODAY, columnDate: null, values: { [HIRED]: '2026-03-01' }, recordAdded: '2025-01-01' })).toMatchObject({ due: '2026-03-15', state: 'soon', missing: true })
    expect(evaluate(hired, { today: TODAY, columnDate: null, values: { [HIRED]: null }, recordAdded: '2026-02-01' }).due).toBe('2026-02-15')
  })

  it('"from another date": the date it counts from being empty is what is missing', () => {
    const r = rule('relative', { anchorColumnId: APPLIED, offset: { days: 30, direction: 'after' }, missingWhenEmpty: true })
    const res = evaluate(r, { today: TODAY, columnDate: null, values: { [APPLIED]: null }, recordAdded: '2026-03-01' })
    expect(res).toMatchObject({ missing: true, missingColumnId: APPLIED, state: 'overdue' })
    // Its own column (the done date) empty with the date it counts from filled in: the plain rule
    expect(evaluate(r, { today: TODAY, columnDate: null, values: { [APPLIED]: '2026-03-01' } })).toMatchObject({ due: '2026-03-31', state: 'ok' })
    const steps = rule('sequence', { anchorColumnId: 'self', steps: [{ label: 'Review', offset: { days: 30 } }], missingWhenEmpty: true })
    expect(evaluate(steps, { today: TODAY, columnDate: null, recordAdded: TODAY }).missing).toBe(true)
  })

  it('obeys "only when" exactly as the rule does: hidden, paused, or counted when its column is blank', () => {
    const cfg = { missingWhenEmpty: true }
    const hide = rule('interval', cfg, { columnId: STATUS, op: 'is', values: ['Active'], whenFalse: 'hide' })
    expect(evaluate(hide, { today: TODAY, columnDate: null, values: { [STATUS]: 'Left' }, recordAdded: '2026-03-01' }).state).toBe('none')
    expect(evaluate(hide, { today: TODAY, columnDate: null, values: { [STATUS]: 'Active' }, recordAdded: '2026-03-01' }).missing).toBe(true)
    const pause = rule('interval', cfg, { columnId: STATUS, op: 'is', values: ['Active'], whenFalse: 'pause' })
    expect(evaluate(pause, { today: TODAY, columnDate: null, values: { [STATUS]: 'Left' }, recordAdded: '2026-03-01' }).state).toBe('paused')
    // A blank "only when" column fails safe and says so
    const blank = evaluate(hide, { today: TODAY, columnDate: null, values: { [STATUS]: '' }, recordAdded: '2026-03-01' })
    expect(blank).toMatchObject({ missing: true, state: 'overdue' })
    expect(blank.detail).toMatch(/Counted because the column it depends on is blank/)
  })

  it('accepts meter and quota, rejects calendar without a date to count from, and reads back in its summary', () => {
    expect(parseRuleConfig('meter', { kind: 'meter', readingColumnId: 1, lastServiceReadingColumnId: 2, every: 10, unit: 'mi', missingWhenEmpty: true }).ok).toBe(true)
    expect(parseRuleConfig('quota', { kind: 'quota', activityTypes: ['visit'], limit: 10, startColumnId: 1, endColumnId: 2, missingWhenEmpty: true }).ok).toBe(true)
    expect(parseRuleConfig('interval', { kind: 'interval', everyColumnId: 3 }).ok).toBe(false)
    expect(parseRuleConfig('interval', { kind: 'interval', missingWhenEmpty: true }).ok).toBe(true)
    // On fixed dates only counts from a date when it repeats one
    const fixed = rule('calendar', { months: [3], day: 31, missingWhenEmpty: true })
    expect(evaluate(fixed, { today: TODAY, columnDate: null, recordAdded: TODAY }).missing).toBeUndefined()
    expect(ruleSummary({ kind: 'interval', interval_days: 0, rule_config: JSON.stringify({ kind: 'interval', missingWhenEmpty: true, missingAllowDays: 30 }) }))
      .toBe('The date entered is the deadline; missing while empty, 30 days allowed')
    expect(ruleSummary({ kind: 'relative', rule_config: JSON.stringify({ kind: 'relative', anchorColumnId: APPLIED, offset: { days: 30, direction: 'after' }, missingWhenEmpty: true }) }, id => id === APPLIED ? 'Applied' : undefined))
      .toBe('30 days after Applied; missing while Applied is empty')
  })
})

describe('in main', () => {
  const ins = (sql: string, ...args: unknown[]) => Number(t.db.prepare(sql).run(...args).lastInsertRowid)
  const today = localDateString()
  let grid: number, expiry: number, status: number, ann: number, bo: number, cy: number, ruleId: number

  beforeEach(() => {
    t = createTestDb()
    grid = ins("INSERT INTO grids (name, created_at, updated_at) VALUES ('Drivers', datetime('now'), datetime('now'))")
    ins("INSERT INTO columns (grid_id, name, column_type, position, is_name_column) VALUES (?, 'Name', 'text', 0, 1)", grid)
    status = ins("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Status', 'dropdown', 1, '{\"options\":[\"Active\",\"Left\"]}')", grid)
    ruleId = ins("INSERT INTO alert_rules (name, thresholds, interval_days, kind, rule_config, rule_condition) VALUES ('Licence', '[]', 0, 'interval', ?, ?)",
      JSON.stringify({ kind: 'interval', missingWhenEmpty: true }), JSON.stringify({ columnId: status, op: 'is_not', values: ['Left'], whenFalse: 'hide' }))
    expiry = ins("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Licence expiry', 'date', 2, ?)", grid, JSON.stringify({ alert_rule_id: ruleId, required: true }))
    const rec = (name: string, st: string) => {
      const id = ins("INSERT INTO rows (grid_id, position, display_name, created_at) VALUES (?, 0, ?, datetime('now', '-10 days'))", grid, name)
      ins('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)', id, status, st)
      return id
    }
    ann = rec('Ann', 'Active'); bo = rec('Bo', 'Active'); cy = rec('Cy', 'Left')
    ins('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)', bo, expiry, addDays(today, 60))
  })
  afterEach(() => cleanupTestDb(t))
  const item = (rowId: number) => loadDeadlines({ gridId: grid }).find(d => d.row_id === rowId && d.column_id === expiry)

  it('lists the empty date as missing (as "Due while this is empty"), the filled one by its date, and not one the rule leaves out', () => {
    expect(item(ann)).toMatchObject({ rule_kind: 'missing', missing: true, state: 'overdue', due: addDays(today, -10), label: 'Missing' })
    expect(item(bo)).toMatchObject({ rule_kind: 'interval', due: addDays(today, 60) })
    expect(item(cy)).toBeUndefined()
    expect(() => markDone(ann, expiry, { kind: 'renewed', newDate: today })).toThrow(/entered/)
  })

  it('a required column is reported once: as the deadline where the rule counts it, in Missing information where it does not', () => {
    const g = getMissingInfo(grid)[0]!
    // Ann is the deadline; Cy (left, so the rule hides it) is still listed as missing information
    expect(g.clients.map(c => c.clientName)).toEqual(['Cy'])
    expect(g.dueWhileEmpty).toEqual({ columns: ['Licence expiry'], records: 1 })
    // The tick off: both empty dates are back in Missing information
    t.db.prepare('UPDATE alert_rules SET rule_config = NULL WHERE id = ?').run(ruleId)
    expect(getMissingInfo(grid)[0]!.clients.map(c => c.clientName)).toEqual(['Ann', 'Cy'])
  })

  it('template files carry the tick and the "allow from" column by name', () => {
    const fields = portableRuleFields({ kind: 'interval', rule_config: JSON.stringify({ kind: 'interval', missingWhenEmpty: true, missingAllowDays: 30, missingFromColumnId: status }) }, id => id === status ? 'Status' : undefined)
    expect(JSON.parse(fields.rule_config!)).toEqual({ kind: 'interval', missingWhenEmpty: true, missingAllowDays: 30, missingFromColumnId: { column: 'Status' } })
    const back = resolveRuleFields({ name: 'x', thresholds: '[]', ...fields }, n => n === 'Status' ? 9 : undefined)
    expect(back.fields.kind).toBe('interval')
    expect(JSON.parse(back.fields.rule_config!)).toEqual({ kind: 'interval', missingWhenEmpty: true, missingAllowDays: 30, missingFromColumnId: 9 })
  })
})
