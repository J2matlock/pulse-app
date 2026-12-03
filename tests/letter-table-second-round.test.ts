/**
 * A letter's table of linked records with the second round of summaries and
 * calculations: a calculated column with Today and "Treat a blank as 0", the
 * record's own "most recent value" and notes count under the table, "this
 * year" by the workspace's own year, and {{used:}} / {{left:}} beside the
 * table, all read the way the list reads them and all known to classify().
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

let t: TestDb
vi.mock('../src/main/database', () => ({ getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }))
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: false, getVersion: () => '0.0.0' }, BrowserWindow: { getAllWindows: () => [] } }))

import { resolvePlaceholders, placeholderScope, unknownPlaceholders } from '../src/main/placeholders'
import { letterTemplateFits } from '../src/main/letter-fit'
import { parseFormula } from '../src/shared/formula'

const ins = (sql: string, ...args: unknown[]) => Number(t.db.prepare(sql).run(...args).lastInsertRowid)
let pos = 0
const col = (gridId: number, name: string, type: string, config: unknown = {}) =>
  ins("INSERT INTO columns (grid_id, name, column_type, position, config, created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))", gridId, name, type, pos++, JSON.stringify(config))
const row = (gridId: number, name = '') => ins("INSERT INTO rows (grid_id, position, display_name, created_at, updated_at) VALUES (?, 0, ?, datetime('now'), datetime('now'))", gridId, name)
const set = (rowId: number, colId: number, value: string) => t.db.prepare('INSERT OR REPLACE INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, colId, value)
const formula = (text: string, cols: Array<{ id: number; name: string; kind: 'number' | 'date' }>, extra: Record<string, unknown> = {}) => {
  const p = parseFormula(text, cols)
  if (!p.ok) throw new Error(p.error)
  return { formula: { expr: p.canonical, result: 'currency', decimals: 2, ...extra } }
}

const TODAY = new Date(2026, 2, 20, 12) // Mar 20, 2026
let members: number, member: number, other: number

beforeEach(() => {
  t = createTestDb(); pos = 0
  members = ins("INSERT INTO grids (name, created_at, updated_at) VALUES ('Members', datetime('now'), datetime('now'))")
  const charges = ins("INSERT INTO grids (name, created_at, updated_at) VALUES ('Charges', datetime('now'), datetime('now'))")
  const link = ins("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward, cardinality) VALUES (?, ?, 'Member', 'Charges', 'many_to_one')", charges, members)
  // The charges: an amount, an optional fee, their total (a blank fee is 0) and how old each one is
  col(charges, 'Item', 'text')
  const date = col(charges, 'Date', 'date')
  const amount = col(charges, 'Amount', 'currency')
  const fee = col(charges, 'Fee', 'currency')
  col(charges, 'Total', 'formula', formula('[Amount] + [Fee]', [{ id: amount, name: 'Amount', kind: 'number' }, { id: fee, name: 'Fee', kind: 'number' }], { blank_zero: true }))
  col(charges, 'Days old', 'formula', { formula: { ...formula('today - [Date]', [{ id: date, name: 'Date', kind: 'date' }]).formula, result: 'number', decimals: 0 } })
  // The member: the most recent charge's amount, lessons taken, and a limited number of lessons
  col(members, 'Name', 'text')
  const start = col(members, 'Start', 'date'); const end = col(members, 'End', 'date')
  col(members, 'Last charge', 'summary', { summary: { link_type_id: link, direction: 'backward', show: 'last_value', column_id: amount, by_column_id: date, value_as: 'currency' } })
  t.db.prepare("INSERT OR IGNORE INTO activity_types (key, label, position) VALUES ('lesson', 'Lesson', 50)").run()
  col(members, 'Lessons', 'summary', { summary: { notes: { types: ['lesson'] }, show: 'count' } })
  const quota = ins("INSERT INTO alert_rules (name, thresholds, kind, rule_config) VALUES ('Package', '[]', 'quota', ?)",
    JSON.stringify({ kind: 'quota', activityTypes: ['lesson'], limit: 10, startColumnId: start, endColumnId: end }))
  col(members, 'Package', 'date', { alert_rule_id: quota })
  member = row(members, 'Avery'); other = row(members, 'Blake')
  set(member, start, '2026-01-01'); set(member, end, '2026-06-30')
  const lesson = (at: string, voided = false) => ins(`INSERT INTO case_log (row_id, content, log_type, occurred_at${voided ? ', voided_at' : ''}) VALUES (?, 'x', 'lesson', ?${voided ? ", datetime('now')" : ''})`, member, `${at} 12:00:00`)
  lesson('2026-02-10'); lesson('2026-03-05'); lesson('2026-03-06', true)
  const charge = (owner: number, item: string, on: string, amt: string, f?: string) => {
    const id = row(charges)
    set(id, col0(charges, 'Item'), item); set(id, date, on); set(id, amount, amt)
    if (f) set(id, fee, f)
    ins('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)', link, id, owner)
  }
  charge(member, 'Locker', '2025-08-10', '20')          // in our year (Jul 2025 – Jun 2026), no fee
  charge(member, 'Clinic', '2026-03-01', '10', '5')     // in our year, the most recent
  charge(member, 'Old dues', '2025-03-01', '99')        // last year by our year, this year by the calendar's
  charge(other, 'Not mine', '2026-03-02', '1')
  t.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('year_start', '7')").run()
})
afterEach(() => cleanupTestDb(t))

function col0(gridId: number, name: string): number {
  return (t.db.prepare('SELECT id FROM columns WHERE grid_id = ? AND name = ?').get(gridId, name) as { id: number }).id
}

const LETTER = '{{table: Charges | show Item, Total, Days old | period Date this year | sort Date oldest first | total Total | then Last charge | then Lessons}} Used {{used:Package}}, {{left:Package}} left.'

describe('a letter table with summaries and calculations', () => {
  it('shows calculated columns as the list works them out, with the letter\'s day as Today and a blank fee as 0', () => {
    const res = resolvePlaceholders(LETTER, member, members, TODAY)
    const table = res.tables?.[0]
    expect(table).toBeDefined()
    // Our year starts in July: Aug 2025 and Mar 2026 are this year, Mar 2025 isn't
    expect(table!.body.map(r => r[0])).toEqual(['Locker', 'Clinic'])
    expect(table!.body[0]!.slice(1)).toEqual(['$20.00', '222'])
    expect(table!.body[1]!.slice(1)).toEqual(['$15.00', '19'])
    expect(table!.totals?.join(' ')).toContain('35.00')
  })

  it('lists the record\'s own most recent value and notes count under it, and fills {{used:}} / {{left:}} beside it', () => {
    const res = resolvePlaceholders(LETTER, member, members, TODAY)
    const lines = res.tables![0]!.lines
    expect(lines).toEqual([{ label: 'Last charge', value: '$10.00' }, { label: 'Lessons', value: '2' }])
    expect(res.text).toContain('Used 2 of 10, 8 left.')
  })

  it('knows every part, so the letter is offered for this list and nothing is unknown', () => {
    expect(unknownPlaceholders(LETTER, placeholderScope(members))).toEqual([])
    const fit = letterTemplateFitsFor(LETTER)
    expect(fit).toBe('here')
  })
})

/** How the letter picker files a template with this content on the member's page */
function letterTemplateFitsFor(content: string): string | undefined {
  const id = ins("INSERT INTO letter_templates (name, content) VALUES ('Statement', ?)", content)
  return letterTemplateFits(members, member).find(f => f.template.id === id)?.fit
}
