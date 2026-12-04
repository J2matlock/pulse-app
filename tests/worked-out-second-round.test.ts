/**
 * Summary columns, second round: two conditions, a period between two dates
 * of the record itself, the value from the most recent linked record, and
 * counting the record's own notes. Read through the one grid query; set up
 * through checkWorkedOutConfig; carried by name in template files.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb, cleanupTestDb, type TestDb } from './helpers'

let t: TestDb
vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../src/main/database', async () => {
  const actual = await vi.importActual<typeof import('../src/main/database')>('../src/main/database')
  return { ...actual, getDb: () => t.db, cachedStmt: (_k: string, sql: string) => t.db.prepare(sql) }
})
vi.mock('../src/main/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { buildGridQuery } from '../src/main/database'
import { gridWorkedOut, workedOutCycle } from '../src/main/worked-out'
import { checkWorkedOutConfig, workedOutInfo } from '../src/main/worked-out-setup'
import { portableWorkedOutConfig, resolveWorkedOutColumns } from '../src/main/worked-out-portable'
import { actsAs, workedOutText, summaryConfigSchema } from '../src/shared/workedOut'
import { summaryShape, workedOutColumnProblem } from '../src/shared/workedOutPortable'
import type { Column, GridRow } from '../src/shared/types'

const ins = (sql: string, ...args: unknown[]) => Number(t.db.prepare(sql).run(...args).lastInsertRowid)
const grid = (name: string) => ins("INSERT INTO grids (name, created_at, updated_at) VALUES (?, datetime('now'), datetime('now'))", name)
let pos = 0
const col = (gridId: number, name: string, type: string, config: unknown = {}) =>
  ins("INSERT INTO columns (grid_id, name, column_type, position, config, created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))", gridId, name, type, pos++, JSON.stringify(config))
const row = (gridId: number, name = '') => ins("INSERT INTO rows (grid_id, position, display_name, created_at, updated_at) VALUES (?, 0, ?, datetime('now'), datetime('now'))", gridId, name)
const set = (rowId: number, colId: number, value: string | null) =>
  t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?) ON CONFLICT(row_id, column_id) DO UPDATE SET value = excluded.value').run(rowId, colId, value)
const val = (gridId: number, rowId: number, colId: number) => {
  const cols = t.db.prepare('SELECT * FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Column[]
  const rows = t.db.prepare(buildGridQuery(cols.map(c => c.id), false, [], [], gridWorkedOut(t.db, cols, gridId))).all(gridId) as GridRow[]
  return rows.find(r => r.row_id === rowId)?.[`col_${colId}`] ?? null
}

beforeEach(() => { t = createTestDb(); pos = 0 })
afterEach(() => cleanupTestDb(t))

describe('summaries of linked records', () => {
  let sites: number, readings: number, link: number, readOn: number, meter: number, kind: number, state: number, note: number
  let start: number, end: number, a: number, b: number
  beforeEach(() => {
    sites = grid('Sites'); readings = grid('Readings')
    col(sites, 'Name', 'text')
    start = col(sites, 'Plan start', 'date'); end = col(sites, 'Plan end', 'date')
    readOn = col(readings, 'Read on', 'date')
    meter = col(readings, 'Meter', 'number')
    kind = col(readings, 'Kind', 'dropdown', { options: ['Water', 'Power'] })
    state = col(readings, 'State', 'dropdown', { options: ['Kept', 'Replaced'] })
    note = col(readings, 'Note', 'text')
    link = ins("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward) VALUES (?, ?, 'Site', 'Readings')", readings, sites)
    a = row(sites, 'A'); b = row(sites, 'B')
    const r = (site: number, on: string | null, m: string | null, k: string, s: string, n: string) => {
      const id = row(readings)
      if (on) set(id, readOn, on)
      if (m !== null) set(id, meter, m)
      set(id, kind, k); set(id, state, s); set(id, note, n)
      ins('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)', link, id, site)
      return id
    }
    r(a, '2026-01-10', '100', 'Water', 'Kept', 'first')
    r(a, '2026-03-05', '180', 'Water', 'Replaced', 'second')
    r(a, '2026-02-01', '1,500', 'Power', 'Kept', 'power')
    r(a, null, '999', 'Water', 'Kept', 'undated')
  })
  const summary = (cfg: Record<string, unknown>) => col(sites, `S${pos}`, 'summary', { summary: { link_type_id: link, direction: 'backward', ...cfg } })

  it('two conditions: only the linked records that match both count', () => {
    const c = summary({ show: 'count', where: { column_id: kind, op: 'is', values: ['Water'] }, and: { column_id: state, op: 'is_not', values: ['Replaced'] } })
    expect(val(sites, a, c)).toBe('2')
    expect(val(sites, b, c)).toBe('0')
  })

  it('a period between two dates of the record itself, either end open, a blank end open too', () => {
    const c = summary({ show: 'count', within: { column_id: readOn, period: 'between', from_column_id: start, to_column_id: end } })
    // Both blank: every dated reading counts, an undated one never does
    expect(val(sites, a, c)).toBe('3')
    set(a, start, '2026-02-01')
    expect(val(sites, a, c)).toBe('2')
    set(a, end, '2026-02-28')
    expect(val(sites, a, c)).toBe('1')
    const fromOnly = summary({ show: 'count', within: { column_id: readOn, period: 'between', from_column_id: start } })
    expect(val(sites, a, fromOnly)).toBe('2')
    const total = summary({ show: 'total', column_id: meter, within: { column_id: readOn, period: 'between', to_column_id: end } })
    expect(val(sites, a, total)).toBe('1600')
  })

  it('the value from the most recent linked record, by a date; undated ones and archived ones are left out', () => {
    const last = summary({ show: 'last_value', column_id: meter, by_column_id: readOn, value_as: 'number' })
    const lastNote = summary({ show: 'last_value', column_id: note, by_column_id: readOn, value_as: 'text' })
    expect(val(sites, a, last)).toBe('180')
    expect(val(sites, a, lastNote)).toBe('second')
    expect(val(sites, b, last)).toBeNull()
    const water = summary({ show: 'last_value', column_id: meter, by_column_id: readOn, value_as: 'number', where: { column_id: kind, op: 'is', values: ['Power'] } })
    expect(val(sites, a, water)).toBe('1500')
    const newest = (t.db.prepare(`SELECT r.id FROM rows r JOIN cells c ON c.row_id = r.id AND c.column_id = ? WHERE c.value = '2026-03-05'`).get(readOn) as { id: number }).id
    t.db.prepare("UPDATE rows SET is_active = 0, archived_at = datetime('now') WHERE id = ?").run(newest)
    expect(val(sites, a, last)).toBe('1500')
    t.db.prepare("UPDATE rows SET deleted_at = datetime('now'), archived_at = NULL WHERE id = ?").run(newest)
    expect(val(sites, a, lastNote)).toBe('power')
  })

  it('reads a Deadline column of the linked records as its date: earliest, latest and most recent, and setup offers it', () => {
    const served = col(readings, 'Serviced', 'deadline', { alert_rule_id: 1 })
    const ids = (t.db.prepare('SELECT from_row_id AS id FROM record_links WHERE link_type_id = ? AND to_row_id = ? ORDER BY from_row_id').all(link, a) as Array<{ id: number }>).map(r => r.id)
    set(ids[0]!, served, '2026-01-12'); set(ids[1]!, served, '2026-03-06'); set(ids[2]!, served, '2026-02-03')
    expect(val(sites, a, summary({ show: 'earliest', column_id: served }))).toBe('2026-01-12')
    expect(val(sites, a, summary({ show: 'latest', column_id: served }))).toBe('2026-03-06')
    const config = JSON.parse(checkWorkedOutConfig(sites, null, 'summary', JSON.stringify({ summary: { link_type_id: link, direction: 'backward', show: 'last_value', column_id: served, by_column_id: readOn } })))
    expect(config.summary).toMatchObject({ value_as: 'date', column_id: served })
    expect(val(sites, a, col(sites, 'Last serviced', 'summary', config))).toBe('2026-03-06')
    expect(JSON.parse(checkWorkedOutConfig(sites, null, 'summary', JSON.stringify({ summary: { link_type_id: link, direction: 'backward', show: 'latest', column_id: served } }))).summary).toMatchObject({ column_id: served })
  })

  it('what a most recent value acts as, and how it reads', () => {
    const asText = { column_type: 'summary', config: JSON.stringify({ summary: { link_type_id: 1, direction: 'backward', show: 'last_value', column_id: 2, by_column_id: 3, value_as: 'text' } }) }
    const asNumber = { column_type: 'summary', config: JSON.stringify({ summary: { link_type_id: 1, direction: 'backward', show: 'last_value', column_id: 2, by_column_id: 3, value_as: 'currency' } }) }
    expect(actsAs(asText)).toBe('text')
    expect(workedOutText(asText, 'Good')).toBe('Good')
    expect(actsAs(asNumber)).toBe('currency')
    expect(workedOutText(asNumber, '12.5')).toBe('$12.50')
  })

  it('setup checks the columns, stores what the value acts as, and names it all in the sentence', () => {
    const config = JSON.parse(checkWorkedOutConfig(sites, null, 'summary', JSON.stringify({ summary: { link_type_id: link, direction: 'backward', show: 'last_value', column_id: meter, by_column_id: readOn } })))
    expect(config.summary).toMatchObject({ value_as: 'number', by_column_id: readOn })
    expect(() => checkWorkedOutConfig(sites, null, 'summary', JSON.stringify({ summary: { link_type_id: link, direction: 'backward', show: 'last_value', column_id: meter, by_column_id: meter } }))).toThrow(/most recent/)
    expect(() => checkWorkedOutConfig(sites, null, 'summary', JSON.stringify({ summary: { link_type_id: link, direction: 'backward', show: 'count', within: { column_id: readOn, period: 'between', from_column_id: readOn } } }))).toThrow(/date columns of this/)
    const c = col(sites, 'Kept water', 'summary', { summary: { link_type_id: link, direction: 'backward', show: 'count', where: { column_id: kind, op: 'is', values: ['Water'] }, and: { column_id: state, op: 'is_not', values: ['Replaced'] }, within: { column_id: readOn, period: 'between', from_column_id: start, to_column_id: end } } })
    const info = workedOutInfo(sites)[c]!
    expect(info.problem).toBeNull()
    expect(info.how).toContain('“Kind” is Water and “State” is not Replaced and “Read on” is from this one\'s “Plan start” to its “Plan end”')
    t.db.prepare('DELETE FROM columns WHERE id = ?').run(end)
    expect(workedOutInfo(sites)[c]!.problem).toMatch(/counts between was deleted/)
    // A deleted end gives nothing rather than throwing
    expect(val(sites, a, c)).toBeNull()
  })

  it('template files carry them by name, and they come back as ids; fingerprints keep older shapes unchanged', () => {
    const c = col(sites, 'Latest', 'summary', { summary: { link_type_id: link, direction: 'backward', show: 'last_value', column_id: meter, by_column_id: readOn, value_as: 'number', and: { column_id: state, op: 'is', values: ['Kept'] }, where: { column_id: kind, op: 'is', values: ['Water'] }, within: { column_id: readOn, period: 'between', from_column_id: start } } })
    const colRow = t.db.prepare('SELECT id, grid_id, column_type, config FROM columns WHERE id = ?').get(c) as { id: number; grid_id: number; column_type: string; config: string }
    const file = portableWorkedOutConfig(t.db, colRow, JSON.parse(colRow.config))
    expect(file.summary).toEqual({ link: 'Readings', show: 'last_value', column: 'Meter', by: 'Read on', where: { column: 'Kind', op: 'is', values: ['Water'] }, and: { column: 'State', op: 'is', values: ['Kept'] }, within: { column: 'Read on', period: 'between', from: 'Plan start' } })
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify(file), c)
    expect(resolveWorkedOutColumns(t.db, sites, 'Sites', new Set([c]))).toEqual([])
    const back = JSON.parse((t.db.prepare('SELECT config FROM columns WHERE id = ?').get(c) as { config: string }).config)
    expect(back.summary).toEqual({ link_type_id: link, direction: 'backward', show: 'last_value', column_id: meter, by_column_id: readOn, value_as: 'number', where: { column_id: kind, op: 'is', values: ['Water'] }, and: { column_id: state, op: 'is', values: ['Kept'] }, within: { column_id: readOn, period: 'between', from_column_id: start } })
    expect(summaryShape({ link: 'Readings', show: 'count' })).toEqual({ link: 'readings', show: 'count' })
  })
})

describe('counting the record\'s own notes', () => {
  let horses: number, bought: number, useBy: number, h: number, lessons: number
  beforeEach(() => {
    horses = grid('Riders')
    col(horses, 'Name', 'text')
    bought = col(horses, 'Bought on', 'date'); useBy = col(horses, 'Use by', 'date')
    t.db.prepare("INSERT OR IGNORE INTO activity_types (key, label, position) VALUES ('lesson', 'Lesson', 50)").run()
    h = row(horses, 'Rider')
    const n = (type: string, at: string, voided = false) => ins(`INSERT INTO case_log (row_id, content, log_type, occurred_at${voided ? ', voided_at' : ''}) VALUES (?, 'x', ?, ?${voided ? ", datetime('now')" : ''})`, h, type, `${at} 12:00:00`)
    n('lesson', '2026-01-05'); n('lesson', '2026-02-10'); n('lesson', '2026-03-15'); n('lesson', '2026-02-11', true); n('phone', '2026-02-12')
    lessons = col(horses, 'Lessons used', 'summary', { summary: { notes: { types: ['lesson'] }, show: 'count', within: { period: 'between', from_column_id: bought, to_column_id: useBy } } })
  })

  it('counts the kinds chosen, not voided ones, between the record\'s own dates', () => {
    expect(val(horses, h, lessons)).toBe('3')
    set(h, bought, '2026-02-01'); set(h, useBy, '2026-02-28')
    expect(val(horses, h, lessons)).toBe('1')
    const all = col(horses, 'All lessons', 'summary', { summary: { notes: { types: ['lesson', 'phone'] }, show: 'count' } })
    expect(val(horses, h, all)).toBe('4')
  })

  it('setup keeps only kinds this workspace has, refuses none, and needs no link', () => {
    const cfg = JSON.parse(checkWorkedOutConfig(horses, null, 'summary', JSON.stringify({ summary: { notes: { types: ['lesson', 'nope'] }, show: 'count' } })))
    expect(cfg.summary).toEqual({ notes: { types: ['lesson'] }, show: 'count' })
    expect(() => checkWorkedOutConfig(horses, null, 'summary', JSON.stringify({ summary: { notes: { types: ['nope'] }, show: 'count' } }))).toThrow(/kinds/)
    expect(summaryConfigSchema.safeParse({ notes: { types: ['lesson'] }, show: 'total', column_id: 1 }).success).toBe(false)
    expect(summaryConfigSchema.safeParse({ show: 'count' }).success).toBe(false)
    expect(workedOutInfo(horses)[lessons]!.how).toMatch(/^How many “Lesson”/)
    expect(workedOutCycle(t.db, lessons, t.db.prepare('SELECT column_type, config FROM columns WHERE id = ?').get(lessons) as { column_type: string; config: string })).toBeNull()
  })

  it('a template file names the dates; a file naming a date the list lacks is refused', () => {
    const colRow = t.db.prepare('SELECT id, grid_id, column_type, config FROM columns WHERE id = ?').get(lessons) as { id: number; grid_id: number; column_type: string; config: string }
    const file = portableWorkedOutConfig(t.db, colRow, JSON.parse(colRow.config))
    expect(file.summary).toEqual({ notes: { types: ['lesson'] }, show: 'count', within: { period: 'between', from: 'Bought on', to: 'Use by' } })
    const list = { key: 'r', name: 'Riders', columns: [{ name: 'Bought on', column_type: 'date' }, { name: 'L', column_type: 'summary', config: JSON.stringify({ summary: { ...file.summary as object, within: { period: 'between', from: 'Nope' } } }) }] }
    expect(workedOutColumnProblem([list], list, list.columns[1]!)).toMatch(/Nope/)
  })
})
