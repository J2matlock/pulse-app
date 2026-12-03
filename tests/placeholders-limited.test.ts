/**
 * Letters, second round: {{used:Column}} and {{left:Column}} for a limited
 * number rule ("6 of 10", "4"), classified with the rest so the letter picker
 * still knows which list a letter is for; summaries and calculations offered.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'
import { tmpdir } from 'os'

let t: TestDb
vi.mock('electron', () => ({ app: { getPath: () => tmpdir(), isPackaged: false, getVersion: () => '0.0.0' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { resolvePlaceholders, placeholderScope, placeholderKnown, placeholderFields } from '../src/main/placeholders'
import { localDateString } from '../src/shared/dates'
import { addDays } from '../src/shared/ymd'

const ins = (sql: string, ...args: unknown[]) => Number(t.db.prepare(sql).run(...args).lastInsertRowid)
let g: number, other: number, start: number, end: number, lessons: number, plain: number, r: number

beforeEach(() => {
  t = createTestDb()
  g = ins("INSERT INTO grids (name) VALUES ('Riders')")
  other = ins("INSERT INTO grids (name) VALUES ('Horses')")
  ins("INSERT INTO columns (grid_id, name, column_type, position, is_name_column) VALUES (?, 'Name', 'text', 0, 1)", g)
  start = ins("INSERT INTO columns (grid_id, name, column_type, position) VALUES (?, 'Bought on', 'date', 1)", g)
  end = ins("INSERT INTO columns (grid_id, name, column_type, position) VALUES (?, 'Use by', 'date', 2)", g)
  const quota = ins("INSERT INTO alert_rules (name, thresholds, kind, rule_config) VALUES ('Package', '[]', 'quota', ?)",
    JSON.stringify({ kind: 'quota', activityTypes: ['visit'], limit: 10, startColumnId: start, endColumnId: end, warnRemaining: 2, warnDaysBeforeEnd: 14 }))
  const due = ins("INSERT INTO alert_rules (name, thresholds) VALUES ('Due', '[]')")
  lessons = ins("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Lessons', 'deadline', 3, ?)", g, JSON.stringify({ alert_rule_id: quota }))
  plain = ins("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Checkup', 'date', 4, ?)", g, JSON.stringify({ alert_rule_id: due }))
  ins("INSERT INTO columns (grid_id, name, column_type, position) VALUES (?, 'Breed', 'text', 0)", other)
  r = ins("INSERT INTO rows (grid_id, position, display_name) VALUES (?, 0, 'Sam')", g)
  const today = localDateString()
  t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?), (?, ?, ?)').run(r, start, addDays(today, -30), r, end, addDays(today, 60))
  for (let i = 0; i < 6; i++) ins("INSERT INTO case_log (row_id, content, log_type, occurred_at) VALUES (?, 'Lesson', 'visit', datetime('now', ?))", r, `-${i + 1} days`)
  ins("INSERT INTO case_log (row_id, content, log_type, occurred_at) VALUES (?, 'Call', 'phone', datetime('now'))", r)
})
afterEach(() => cleanupTestDb(t))

describe('a limited number in a letter', () => {
  it('fills in how many are used and how many are left', () => {
    const res = resolvePlaceholders('{{used:Lessons}} lessons used, {{left:lessons}} left.', r, g)
    expect(res.text).toBe('6 of 10 lessons used, 4 left.')
    expect(res.unknown).toEqual([])
  })

  it('is blank while its dates are not set, and unknown on a column that isn\'t a limited number', () => {
    t.db.prepare('DELETE FROM cells WHERE column_id = ?').run(end)
    expect(resolvePlaceholders('[{{used:Lessons}}]', r, g).text).toBe('[]')
    const res = resolvePlaceholders('{{used:Checkup}} {{left:Name}}', r, g)
    expect(res.unknown).toEqual(['{{used:Checkup}}', '{{left:Name}}'])
  })

  it('is classified per list, so the picker knows which list a letter is for', () => {
    expect(placeholderKnown('used:Lessons', placeholderScope(g))).toBe(true)
    expect(placeholderKnown('left:Lessons', placeholderScope(other))).toBe(false)
    expect(placeholderKnown('used:Checkup', placeholderScope(g))).toBe(false)
  })

  it('is offered under "Limited numbers", and summaries and calculations under "Worked out"', () => {
    ins("INSERT INTO columns (grid_id, name, column_type, position, config) VALUES (?, 'Days late', 'formula', 5, '{}')", g)
    const groups = placeholderFields(g)
    expect(groups.find(x => x.label === 'Limited numbers')!.items.map(i => i.key)).toEqual(['{{used:Lessons}}', '{{left:Lessons}}'])
    expect(groups.find(x => x.label === 'Worked out')!.items.map(i => i.key)).toEqual(['{{field:Days late}}'])
    void plain
  })
})
