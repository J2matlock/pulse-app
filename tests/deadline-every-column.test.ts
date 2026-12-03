/**
 * "After the date in this column" with how often read from a number column on
 * the record (app features 2026-11, feature 3): the engine, the inverse, the
 * summary, main's lists and Done, and template files.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, seedGrid, type TestDb } from './helpers'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { evaluate, engineRuleFrom, recordInterval, referencedColumns, parseRuleConfig, lastDoneInFuture, isOneOff, type EngineRule } from '../src/shared/deadlineEngine'
import { storedDateForDue } from '../src/shared/deadlineInverse'
import { ruleSummary } from '../src/shared/ruleSummary'
import { addDays } from '../src/shared/ymd'
import { localDateString } from '../src/shared/dates'

let t: TestDb
vi.mock('electron', () => ({ app: { getPath: () => tmpdir(), isPackaged: false, getVersion: () => '0.0.0' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql),
    upsertCell: (rowId: number, columnId: number, value: string | null) => t.db.prepare(`INSERT INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(rowId, columnId, value) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { loadDeadlines } from '../src/main/deadlines'
import { markDone } from '../src/main/deadline-actions'
import { deadlineOptionsForDay } from '../src/main/calendar'
import { portableRuleFields, resolveRuleFields } from '../src/main/rule-columns'

const EVERY = 7
const rule = (unit: string, own: { interval_months?: number; interval_days?: number; end_of_month?: number } = { interval_months: 12 }): EngineRule =>
  engineRuleFrom({ id: 1, kind: 'interval', rule_config: JSON.stringify({ kind: 'interval', everyColumnId: EVERY, unit }), ...own })
const due = (r: EngineRule, columnDate: string, every: string | null) => evaluate(r, { today: '2026-01-15', columnDate, values: { [EVERY]: every } })

describe('the engine', () => {
  it('reads how often from the record, in the rule\'s unit', () => {
    expect(due(rule('years'), '2026-01-10', '2').due).toBe('2028-01-10')
    expect(due(rule('years'), '2026-01-10', '5').due).toBe('2031-01-10')
    expect(due(rule('weeks'), '2026-01-10', '6').due).toBe('2026-02-21')
    expect(due(rule('weeks'), '2026-01-10', '8').due).toBe('2026-03-07')
    expect(due(rule('days'), '2026-01-10', '10').due).toBe('2026-01-20')
    expect(due(rule('months'), '2026-01-31', '1').due).toBe('2026-02-28')
    // A fraction rounds to whole days or months: 1.5 years is 18 months
    expect(due(rule('years'), '2026-01-10', '1.5').due).toBe('2027-07-10')
    expect(due(rule('years'), '2026-01-10', '2').detail).toBe('Due Jan 10, 2028 (every 2 years, from Jan 10, 2026)')
    expect(due(rule('weeks'), '2026-01-10', '1').detail).toMatch(/\(every week, from/)
  })

  it('uses the rule\'s own interval when the number is blank, zero, negative, not a number, or far too big', () => {
    for (const bad of [null, '', '  ', '0', '-3', 'soon', '0.01', '999999']) {
      expect(due(rule('years'), '2026-01-10', bad).due).toBe('2027-01-10')
    }
    expect(due(rule('weeks', { interval_days: 30 }), '2026-01-10', null).due).toBe('2026-02-09')
  })

  it('keeps "due by the end of that month", and reads the column as a referenced column', () => {
    expect(due(rule('months', { interval_months: 12, end_of_month: 1 }), '2026-01-10', '2').due).toBe('2026-03-31')
    expect(referencedColumns(rule('years'))).toEqual([EVERY])
    expect(recordInterval(rule('years'), { [EVERY]: '3' })).toEqual({ days: 0, months: 36, endOfMonth: false })
    expect(recordInterval(rule('years'), {})).toEqual({ days: 0, months: 12, endOfMonth: false })
    // A repeating rule: a future "last done" is still flagged, and it isn't a one-off
    expect(lastDoneInFuture('2026-03-01', rule('years'), '2026-01-15')).toBe(true)
    expect(isOneOff(rule('years'))).toBe(false)
  })

  it('a stored setting that can\'t be read is a plain interval rule; no setting at all is still allowed', () => {
    expect(engineRuleFrom({ kind: 'interval', rule_config: '{"kind":"interval","everyColumnId":7,"unit":"fortnights"}', interval_months: 12 })).toMatchObject({ kind: 'interval', config: null })
    expect(engineRuleFrom({ kind: 'interval', rule_config: 'not json', interval_days: 30 })).toMatchObject({ kind: 'interval', config: null })
    expect(parseRuleConfig('interval', null)).toEqual({ ok: true, config: null })
    expect(parseRuleConfig('interval', { kind: 'interval', everyColumnId: 0, unit: 'days' }).ok).toBe(false)
  })

  it('the calendar\'s inverse lands on the day the engine gives, for each record\'s own interval', () => {
    for (const [unit, every] of [['years', '2'], ['weeks', '6'], ['months', '5'], ['days', '45'], ['years', '']] as const) {
      const r = rule(unit)
      for (const target of ['2026-06-30', '2027-02-28', '2026-11-01']) {
        const values = { [EVERY]: every }
        const res = storedDateForDue(r, target, { values })
        expect(res.ok).toBe(true)
        if (res.ok) expect(evaluate(r, { today: res.value, columnDate: res.value, values }).due).toBe(target)
      }
    }
  })

  it('says it in one line', () => {
    const name = (id: number) => (id === EVERY ? 'Pump every' : undefined)
    expect(ruleSummary({ kind: 'interval', rule_config: JSON.stringify({ kind: 'interval', everyColumnId: EVERY, unit: 'months' }), interval_months: 12 }, name)).toBe('Every Pump every months (12 when blank)')
    expect(ruleSummary({ kind: 'interval', rule_config: JSON.stringify({ kind: 'interval', everyColumnId: EVERY, unit: 'years' }), interval_months: 24 }, name)).toBe('Every Pump every years (2 when blank)')
    expect(ruleSummary({ kind: 'interval', rule_config: JSON.stringify({ kind: 'interval', everyColumnId: EVERY, unit: 'weeks' }), interval_days: 30 }, name)).toBe('Every Pump every weeks (30 days when blank)')
    expect(ruleSummary({ kind: 'interval', interval_months: 12 })).toBe('Every year')
  })
})

describe('in main: the lists, Done and the calendar agree with the engine', () => {
  let gridId: number, tank: number, other: number, blank: number, serviced: number, every: number, ruleId: number
  const today = localDateString()
  beforeEach(() => {
    t = createTestDb()
    const g = seedGrid(t.db, { columnTypes: ['text', 'date', 'number'], rowCount: 3 })
    gridId = g.gridId
    ;[tank, other, blank] = g.rowIds as [number, number, number]
    ;[, serviced, every] = g.columnIds as [number, number, number]
    ruleId = Number(t.db.prepare("INSERT INTO alert_rules (name, thresholds, interval_months, kind, rule_config) VALUES ('Pumping', '[]', 12, 'interval', ?)")
      .run(JSON.stringify({ kind: 'interval', everyColumnId: every, unit: 'years' })).lastInsertRowid)
    t.db.prepare("UPDATE columns SET name = 'Pumped', config = ? WHERE id = ?").run(JSON.stringify({ alert_rule_id: ruleId }), serviced)
    t.db.prepare("UPDATE columns SET name = 'Pump every' WHERE id = ?").run(every)
    const cell = t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)')
    for (const id of [tank, other, blank]) cell.run(id, serviced, '2025-03-10')
    cell.run(tank, every, '2'); cell.run(other, every, '5')
  })
  afterEach(() => cleanupTestDb(t))
  const item = (rowId: number) => loadDeadlines({ gridId }).find(d => d.row_id === rowId)

  it('each record is due on its own schedule, with its own interval on the item', () => {
    expect(item(tank)).toMatchObject({ due: '2027-03-10', interval_months: 24, interval_days: 0 })
    expect(item(other)).toMatchObject({ due: '2030-03-10', interval_months: 60 })
    expect(item(blank)).toMatchObject({ due: '2026-03-10', interval_months: 12 })
  })

  it('editing the number re-times that record at once; a record in the Trash is left out', () => {
    t.db.prepare('UPDATE cells SET value = ? WHERE row_id = ? AND column_id = ?').run('3', tank, every)
    expect(item(tank)!.due).toBe('2028-03-10')
    t.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(other)
    expect(item(other)).toBeUndefined()
  })

  it('a deleted number column falls back to the rule\'s own interval and never throws', () => {
    t.db.prepare('DELETE FROM cells WHERE column_id = ?').run(every)
    t.db.prepare('DELETE FROM columns WHERE id = ?').run(every)
    expect(item(tank)!.due).toBe('2026-03-10')
  })

  it('Done starts the record\'s own next cycle and says when', () => {
    const res = markDone(tank, serviced, { kind: 'repeat' })
    expect(res.nextDue).toBe(item(tank)!.due)
    expect(item(tank)!.due!.slice(0, 4)).toBe(String(Number(today.slice(0, 4)) + 2))
  })

  it('the calendar\'s "deadline for a record" sets the stored date the engine turns into that day', () => {
    const target = addDays(today, 400)
    const [opt] = deadlineOptionsForDay(other, target)!
    expect(opt!.value).toBeTruthy()
    t.db.prepare('UPDATE cells SET value = ? WHERE row_id = ? AND column_id = ?').run(opt!.value, other, serviced)
    expect(item(other)!.due).toBe(target)
  })

  it('a calculated column can say how often: the lists, Done, Extend and the calendar read its worked-out value', () => {
    // "Pump every" + 1, worked out on read (nothing stored)
    const calc = Number(t.db.prepare("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Every plus one', 'formula', 9, ?)")
      .run(gridId, JSON.stringify({ formula: { expr: `[#${every}] + 1`, result: 'number', decimals: 0 } })).lastInsertRowid)
    t.db.prepare('UPDATE alert_rules SET rule_config = ? WHERE id = ?').run(JSON.stringify({ kind: 'interval', everyColumnId: calc, unit: 'years' }), ruleId)
    expect(item(tank)).toMatchObject({ due: '2028-03-10', interval_months: 36 })
    expect(item(other)).toMatchObject({ due: '2031-03-10', interval_months: 72 })
    // Blank input: the calculation is blank, so the rule's own year
    expect(item(blank)).toMatchObject({ due: '2026-03-10', interval_months: 12 })
    // Editing the input re-times it at the next read
    t.db.prepare('UPDATE cells SET value = ? WHERE row_id = ? AND column_id = ?').run('1', tank, every)
    expect(item(tank)!.due).toBe('2027-03-10')
    const target = addDays(today, 500)
    const [opt] = deadlineOptionsForDay(other, target)!
    t.db.prepare('UPDATE cells SET value = ? WHERE row_id = ? AND column_id = ?').run(opt!.value, other, serviced)
    expect(item(other)!.due).toBe(target)
    const res = markDone(tank, serviced, { kind: 'repeat' })
    expect(res.nextDue).toBe(item(tank)!.due)
    expect(item(tank)!.due!.slice(0, 4)).toBe(String(Number(today.slice(0, 4)) + 2))
  })

  it('template files name the column, and it comes back as this list\'s id', () => {
    const stored = { kind: 'interval', rule_config: JSON.stringify({ kind: 'interval', everyColumnId: every, unit: 'years' }) }
    const names = new Map([[every, 'Pump every']])
    const out = portableRuleFields(stored, id => names.get(id))
    expect(out).toEqual({ kind: 'interval', rule_config: JSON.stringify({ kind: 'interval', everyColumnId: { column: 'Pump every' }, unit: 'years' }) })
    expect(resolveRuleFields({ name: 'x', thresholds: '[]', ...out }, n => (n === 'Pump every' ? 42 : undefined)).fields)
      .toMatchObject({ kind: 'interval', rule_config: JSON.stringify({ kind: 'interval', everyColumnId: 42, unit: 'years' }) })
    // A column the list doesn't have: a plain interval rule, and it says so
    const gone = resolveRuleFields({ name: 'x', thresholds: '[]', ...out }, () => undefined)
    expect(gone).toMatchObject({ fields: { kind: 'interval', rule_config: null }, missing: ['Pump every'] })
  })
})

describe('in a template file', () => {
  let dir: string
  beforeEach(() => { t = createTestDb(); dir = mkdtempSync(join(tmpdir(), 'pulse-every-')) })
  afterEach(() => { cleanupTestDb(t); rmSync(dir, { recursive: true, force: true }) })

  it('applies with the column found by name, works, and is written back out by name', async () => {
    const file = {
      pulse_template: '2.0', type: 'workspace', id: 'tanks', name: 'Tanks', description: 'Tanks', icon: 'box',
      lists: [{ key: 'tanks', name: 'Tanks', kind: 'thing',
        columns: [
          { name: 'Tank', column_type: 'text', position: 0, is_name_column: 1 },
          { name: 'Pumped', column_type: 'date', position: 1, config: JSON.stringify({ alert_rule_name: 'Pumping' }) },
          { name: 'Pump every', column_type: 'number', position: 2 },
        ],
        alertRules: [{ name: 'Pumping', thresholds: '[]', interval_months: 36, kind: 'interval', rule_config: JSON.stringify({ kind: 'interval', everyColumnId: { column: 'pump every' }, unit: 'years' }) }] }],
    }
    const filePath = join(dir, 'tanks.pulse'); writeFileSync(filePath, JSON.stringify(file))
    const { applyStarter, exportWorkspaceStarter } = await import('../src/main/starters')
    const res = applyStarter({ filePath }, { lists: ['tanks'], applyWords: false, applyFeatures: false, sampleData: false })
    expect(res.warnings).toEqual([])
    const gridId = res.gridIds.tanks!
    const col = (name: string) => (t.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(gridId, name) as { id: number }).id
    const r = t.db.prepare("SELECT rule_config FROM alert_rules WHERE name = 'Pumping'").get() as { rule_config: string }
    expect(JSON.parse(r.rule_config)).toEqual({ kind: 'interval', everyColumnId: col('Pump every'), unit: 'years' })
    const row = Number(t.db.prepare('INSERT INTO rows (grid_id, position) VALUES (?, 0)').run(gridId).lastInsertRowid)
    t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?), (?, ?, ?)').run(row, col('Pumped'), '2026-02-01', row, col('Pump every'), '2')
    expect(loadDeadlines({ gridId }).find(d => d.row_id === row)!.due).toBe('2028-02-01')
    const out = exportWorkspaceStarter()
    const rule = out.lists!.find(l => l.name === 'Tanks')!.alertRules!.find(x => x.name === 'Pumping')!
    expect(JSON.parse(rule.rule_config!)).toEqual({ kind: 'interval', everyColumnId: { column: 'Pump every' }, unit: 'years' })
  })
})
