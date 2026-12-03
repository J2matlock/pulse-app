/**
 * "Due while this is empty" (rule kind `missing`): a required thing nobody
 * has entered is overdue. The engine, main's lists (date columns and summary
 * counts, archived and trashed linked records), extensions, and template files.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'
import { tmpdir } from 'os'
import { evaluate, engineRuleFrom, parseRuleConfig, referencedColumns, applyExtension, isUsedUp, type EngineRule } from '../src/shared/deadlineEngine'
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
import { extendDeadline, markDone } from '../src/main/deadline-actions'

const FROM = 9
const rule = (cfg: Record<string, unknown> = {}, condition?: Record<string, unknown>): EngineRule =>
  engineRuleFrom({ id: 1, kind: 'missing', rule_config: JSON.stringify({ kind: 'missing', ...cfg }), ...(condition ? { rule_condition: JSON.stringify(condition) } : {}) })
const TODAY = '2026-03-10'

describe('the engine', () => {
  it('is overdue from the day the record was added while the column is blank, and gone once it is entered', () => {
    const r = rule()
    const res = evaluate(r, { today: TODAY, columnDate: null, recordAdded: '2026-03-01' })
    expect(res).toMatchObject({ due: '2026-03-01', state: 'overdue', daysUntil: -9, label: 'Missing', missing: true })
    expect(res.detail).toBe('Nothing entered yet · counted from Mar 1, 2026')
    for (const blank of [null, '', '   ']) expect(evaluate(r, { today: TODAY, columnDate: blank, recordAdded: '2026-03-01' }).state).toBe('overdue')
    expect(evaluate(r, { today: TODAY, columnDate: '2026-02-01', recordAdded: '2026-03-01' }).state).toBe('none')
  })

  it('a record added today is late at once, shown by its label rather than a day count', () => {
    const res = evaluate(rule(), { today: TODAY, columnDate: null, recordAdded: TODAY })
    expect(res).toMatchObject({ state: 'overdue', daysUntil: 0 })
    expect(isUsedUp(res)).toBe(true)
    // No day the record was added (an older caller): counted from today
    expect(evaluate(rule(), { today: TODAY, columnDate: null }).due).toBe(TODAY)
  })

  it('gives the days allowed, from the record added or from a date column on the record', () => {
    const added = evaluate(rule({ allowDays: 30 }), { today: TODAY, columnDate: null, recordAdded: '2026-03-01' })
    expect(added).toMatchObject({ due: '2026-03-31', state: 'ok', daysUntil: 21 })
    expect(added.detail).toBe('Nothing entered yet · needed by Mar 31, 2026')
    const hired = rule({ allowDays: 14, fromColumnId: FROM })
    expect(evaluate(hired, { today: TODAY, columnDate: null, values: { [FROM]: '2026-03-01' }, recordAdded: '2025-01-01' })).toMatchObject({ due: '2026-03-15', state: 'soon' })
    // That date blank: the day the record was added
    expect(evaluate(hired, { today: TODAY, columnDate: null, values: { [FROM]: null }, recordAdded: '2026-02-01' }).due).toBe('2026-02-15')
    expect(referencedColumns(hired)).toEqual([FROM])
  })

  it('on a summary count: due while fewer than N are linked; a blank count is 0', () => {
    const none = rule({ fewerThan: 1 })
    expect(evaluate(none, { today: TODAY, columnDate: '0', recordAdded: '2026-03-01' })).toMatchObject({ state: 'overdue', label: 'Missing' })
    expect(evaluate(none, { today: TODAY, columnDate: null, recordAdded: '2026-03-01' }).state).toBe('overdue')
    expect(evaluate(none, { today: TODAY, columnDate: '1', recordAdded: '2026-03-01' }).state).toBe('none')
    const two = rule({ fewerThan: 2 })
    const one = evaluate(two, { today: TODAY, columnDate: '1', recordAdded: '2026-03-01' })
    expect(one).toMatchObject({ state: 'overdue', label: '1 of 2' })
    expect(one.detail).toMatch(/^1 of 2 needed/)
    expect(evaluate(two, { today: TODAY, columnDate: '2', recordAdded: '2026-03-01' }).state).toBe('none')
  })

  it('"only when" hides or pauses it like any rule', () => {
    const cond = { columnId: 5, op: 'is', values: ['Active'], whenFalse: 'hide' }
    expect(evaluate(rule({}, cond), { today: TODAY, columnDate: null, values: { 5: 'Left' }, recordAdded: '2026-03-01' }).state).toBe('none')
    expect(evaluate(rule({}, cond), { today: TODAY, columnDate: null, values: { 5: 'Active' }, recordAdded: '2026-03-01' }).state).toBe('overdue')
    expect(evaluate(rule({}, { ...cond, whenFalse: 'pause' }), { today: TODAY, columnDate: null, values: { 5: 'Left' }, recordAdded: '2026-03-01' }).state).toBe('paused')
  })

  it('an extension gives the time (unlike a used-up quota), and keeps it named as missing', () => {
    const res = evaluate(rule(), { today: TODAY, columnDate: null, recordAdded: TODAY })
    const moved = applyExtension(res, { newDue: '2026-04-01', reason: 'Waiting on the insurer' }, TODAY)
    expect(moved).toMatchObject({ due: '2026-04-01', state: 'ok', missing: true, label: 'Missing' })
  })

  it('refuses settings it can\'t use, and says what it does in a line', () => {
    expect(parseRuleConfig('missing', { kind: 'missing', fewerThan: 0 }).ok).toBe(false)
    expect(parseRuleConfig('missing', { kind: 'missing', allowDays: -1 }).ok).toBe(false)
    expect(parseRuleConfig('missing', { kind: 'missing', extra: 1 }).ok).toBe(false)
    expect(ruleSummary({ kind: 'missing', rule_config: JSON.stringify({ kind: 'missing' }) })).toBe('Due while this is empty')
    expect(ruleSummary({ kind: 'missing', rule_config: JSON.stringify({ kind: 'missing', fewerThan: 1 }) })).toBe('Due while none are linked')
    expect(ruleSummary({ kind: 'missing', rule_config: JSON.stringify({ kind: 'missing', allowDays: 14, fromColumnId: 3 }) }, () => 'Hired')).toBe('Due while this is empty, 14 days allowed from Hired')
  })
})

describe('in main', () => {
  const ins = (sql: string, ...args: unknown[]) => Number(t.db.prepare(sql).run(...args).lastInsertRowid)
  const today = localDateString()
  let subs: number, policies: number, link: number, policyCol: number, countCol: number, status: number
  let acme: number, bolt: number, ruleId: number, countRule: number

  beforeEach(() => {
    t = createTestDb()
    subs = ins("INSERT INTO grids (name, created_at, updated_at) VALUES ('Subs', datetime('now'), datetime('now'))")
    policies = ins("INSERT INTO grids (name, created_at, updated_at) VALUES ('Policies', datetime('now'), datetime('now'))")
    ins("INSERT INTO columns (grid_id, name, column_type, position, is_name_column) VALUES (?, 'Name', 'text', 0, 1)", subs)
    status = ins("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Status', 'dropdown', 1, '{\"options\":[\"Active\",\"Replaced\"]}')", policies)
    link = ins("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward) VALUES (?, ?, 'Sub', 'Policies')", policies, subs)
    ruleId = ins("INSERT INTO alert_rules (name, thresholds, kind, rule_config) VALUES ('Comp policy', '[]', 'missing', '{\"kind\":\"missing\"}')")
    countRule = ins("INSERT INTO alert_rules (name, thresholds, kind, rule_config) VALUES ('Has a policy', '[]', 'missing', '{\"kind\":\"missing\",\"fewerThan\":1}')")
    policyCol = ins("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Workers comp', 'date', 2, ?)", subs, JSON.stringify({ alert_rule_id: ruleId }))
    countCol = ins("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Policies', 'summary', 3, ?)", subs,
      JSON.stringify({ alert_rule_id: countRule, summary: { link_type_id: link, direction: 'backward', show: 'count', where: { column_id: status, op: 'is_not', values: ['Replaced'] } } }))
    acme = ins("INSERT INTO rows (grid_id, position, display_name, created_at) VALUES (?, 0, 'Acme', datetime('now', '-20 days'))", subs)
    bolt = ins("INSERT INTO rows (grid_id, position, display_name, created_at) VALUES (?, 1, 'Bolt', datetime('now', '-20 days'))", subs)
    ins("INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, '2026-01-01')", bolt, policyCol)
  })
  afterEach(() => cleanupTestDb(t))
  const item = (rowId: number, columnId: number) => loadDeadlines({ gridId: subs }).find(d => d.row_id === rowId && d.column_id === columnId)
  const policy = (sub: number, st: string) => {
    const p = ins("INSERT INTO rows (grid_id, position, created_at) VALUES (?, 0, datetime('now'))", policies)
    ins('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)', p, status, st)
    ins('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)', link, p, sub)
    return p
  }

  it('lists a blank date as overdue since the record was added, and drops it once entered', () => {
    expect(item(acme, policyCol)).toMatchObject({ rule_kind: 'missing', state: 'overdue', due: addDays(today, -20), label: 'Missing' })
    expect(item(bolt, policyCol)).toBeUndefined()
    ins("INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, '2026-05-01')", acme, policyCol)
    expect(item(acme, policyCol)).toBeUndefined()
  })

  it('a summary count: due while nothing that counts is linked; archived, trashed and filtered-out records don\'t count', () => {
    expect(item(acme, countCol)).toMatchObject({ state: 'overdue', worked_out: true })
    const p = policy(acme, 'Active')
    expect(item(acme, countCol)).toBeUndefined()
    t.db.prepare("UPDATE rows SET is_active = 0, archived_at = datetime('now') WHERE id = ?").run(p)
    expect(item(acme, countCol)).toMatchObject({ state: 'overdue' })
    const q = policy(acme, 'Active')
    t.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(q)
    expect(item(acme, countCol)).toMatchObject({ state: 'overdue' })
    policy(acme, 'Replaced')
    expect(item(acme, countCol)).toMatchObject({ state: 'overdue' })
  })

  it('an extension moves it, and a trashed record is left out', () => {
    expect(() => markDone(acme, policyCol, { kind: 'repeat' })).toThrow(/entered/)
    extendDeadline(acme, policyCol, addDays(today, 10), 'Waiting on the insurer')
    expect(item(acme, policyCol)).toMatchObject({ due: addDays(today, 10), state: 'ok' })
    t.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(acme)
    expect(item(acme, policyCol)).toBeUndefined()
  })

  it('template files carry the "allow from" column by name', () => {
    const hired = 77
    const fields = portableRuleFields({ kind: 'missing', rule_config: JSON.stringify({ kind: 'missing', allowDays: 30, fromColumnId: hired }) }, id => id === hired ? 'Hired' : undefined)
    expect(JSON.parse(fields.rule_config!)).toEqual({ kind: 'missing', allowDays: 30, fromColumnId: { column: 'Hired' } })
    const back = resolveRuleFields({ name: 'x', thresholds: '[]', ...fields }, n => n.toLowerCase() === 'hired' ? 5 : undefined)
    expect(back.missing).toEqual([])
    expect(back.fields.kind).toBe('missing')
    expect(JSON.parse(back.fields.rule_config!)).toEqual({ kind: 'missing', allowDays: 30, fromColumnId: 5 })
  })
})
