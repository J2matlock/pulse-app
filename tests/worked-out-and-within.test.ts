/**
 * A summary's second date limit ("…ending today or later, and its Starts on
 * is today or earlier"): the one grid query agrees with a brute-force count
 * over seeded linked records (archived and trashed ones left out, a blank
 * second date in no limit); set up through checkWorkedOutConfig; carried by
 * name in template files and their fingerprints.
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
import { gridWorkedOut } from '../src/main/worked-out'
import { checkWorkedOutConfig, workedOutInfo } from '../src/main/worked-out-setup'
import { portableWorkedOutConfig, resolveWorkedOutColumns } from '../src/main/worked-out-portable'
import { SUMMARY_LIMITS, limitBounds, periodBounds, type SummaryLimit } from '../src/shared/workedOut'
import { summaryShape, workedOutColumnProblem } from '../src/shared/workedOutPortable'
import { localDateString } from '../src/shared/dates'
import { addDays } from '../src/shared/ymd'
import type { Column, GridRow } from '../src/shared/types'

const ins = (sql: string, ...args: unknown[]) => Number(t.db.prepare(sql).run(...args).lastInsertRowid)
const grid = (name: string) => ins("INSERT INTO grids (name, created_at, updated_at) VALUES (?, datetime('now'), datetime('now'))", name)
let pos = 0
const col = (gridId: number, name: string, type: string, config: unknown = {}) =>
  ins("INSERT INTO columns (grid_id, name, column_type, position, config, created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))", gridId, name, type, pos++, JSON.stringify(config))
const row = (gridId: number) => ins("INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, 0, datetime('now'), datetime('now'))", gridId)
const set = (rowId: number, colId: number, value: string | null) => t.db.prepare('INSERT INTO cells (row_id, column_id, value) VALUES (?, ?, ?)').run(rowId, colId, value)
const values = (gridId: number, colId: number): Map<number, string | null> => {
  const cols = t.db.prepare('SELECT * FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Column[]
  const rows = t.db.prepare(buildGridQuery(cols.map(c => c.id), false, [], [], gridWorkedOut(t.db, cols, gridId))).all(gridId) as GridRow[]
  return new Map(rows.map(r => [r.row_id, (r[`col_${colId}`] as string | null) ?? null]))
}

beforeEach(() => { t = createTestDb(); pos = 0 })
afterEach(() => cleanupTestDb(t))

describe('a second date limit on a summary', () => {
  const today = localDateString()
  let owners: number, policies: number, link: number, ends: number, starts: number
  const seeded: Array<{ owner: number; ends: string | null; starts: string | null; live: boolean }> = []
  beforeEach(() => {
    seeded.length = 0
    owners = grid('Owners'); policies = grid('Policies')
    col(owners, 'Name', 'text')
    ends = col(policies, 'Ends on', 'date'); starts = col(policies, 'Starts on', 'date')
    link = ins("INSERT INTO link_types (from_grid_id, to_grid_id, label_forward, label_backward) VALUES (?, ?, 'Owner', 'Policies')", policies, owners)
    // A fixed pseudo-random spread: dates either side of today, some blank, some archived or trashed
    let seed = 7
    const next = () => { seed = (seed * 48271) % 2147483647; return seed }
    const ownerIds = Array.from({ length: 12 }, () => row(owners))
    for (let i = 0; i < 160; i++) {
      const owner = ownerIds[next() % ownerIds.length]!
      const id = row(policies)
      const e = next() % 9 === 0 ? null : addDays(today, (next() % 400) - 200)
      const s = next() % 7 === 0 ? null : addDays(today, (next() % 400) - 200)
      if (e) set(id, ends, e)
      if (s) set(id, starts, s)
      const fate = next() % 10
      if (fate === 0) t.db.prepare("UPDATE rows SET is_active = 0, archived_at = datetime('now') WHERE id = ?").run(id)
      if (fate === 1) t.db.prepare("UPDATE rows SET is_active = 0, deleted_at = datetime('now') WHERE id = ?").run(id)
      ins('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)', link, id, owner)
      seeded.push({ owner, ends: e, starts: s, live: fate > 1 })
    }
  })
  const summary = (cfg: Record<string, unknown>) => col(owners, `S${pos}`, 'summary', { summary: { link_type_id: link, direction: 'backward', show: 'count', ...cfg } })
  const inRange = (d: string | null, r: { from: string; to: string }) => d !== null && d >= r.from && d <= r.to

  it('agrees with a brute-force count for every limit, with and without the first period', () => {
    for (const limit of SUMMARY_LIMITS) {
      const days = limit === 'last_days' || limit === 'next_days' ? 45 : undefined
      const second = { column_id: starts, period: limit, ...(days ? { days } : {}) }
      for (const first of [null, { column_id: ends, period: 'next_days' as const, days: 3650 }]) {
        const c = summary({ ...(first ? { within: first } : {}), and_within: second })
        const got = values(owners, c)
        const l = limitBounds(limit as SummaryLimit, today, days)
        const p = first ? periodBounds(first.period, today, first.days) : null
        for (const [owner, v] of got) {
          const want = seeded.filter(x => x.owner === owner && x.live && inRange(x.starts, l) && (!p || inRange(x.ends, p))).length
          expect([limit, first ? 'with' : 'alone', owner, v]).toEqual([limit, first ? 'with' : 'alone', owner, String(want)])
        }
      }
    }
  })

  it('a policy that starts next month does not count as in force; a blank start never does', () => {
    const c = summary({ within: { column_id: ends, period: 'next_days', days: 3650 }, and_within: { column_id: starts, period: 'to_today' } })
    const owner = row(owners)
    const p = (e: string, s: string | null) => { const id = row(policies); set(id, ends, e); if (s) set(id, starts, s); ins('INSERT INTO record_links (link_type_id, from_row_id, to_row_id) VALUES (?, ?, ?)', link, id, owner) }
    p(addDays(today, 300), addDays(today, -60))
    p(addDays(today, 330), addDays(today, 30))
    p(addDays(today, 200), null)
    expect(values(owners, c).get(owner)).toBe('1')
  })

  it('is checked when saved, said in words, and its date gone is said plainly', () => {
    const ok = JSON.parse(checkWorkedOutConfig(owners, null, 'summary', JSON.stringify({ summary: { link_type_id: link, direction: 'backward', show: 'count', within: { column_id: ends, period: 'next_days', days: 3650 }, and_within: { column_id: starts, period: 'to_today' } } }))) as { summary: unknown }
    expect(ok.summary).toMatchObject({ and_within: { column_id: starts, period: 'to_today' } })
    expect(() => checkWorkedOutConfig(owners, null, 'summary', JSON.stringify({ summary: { link_type_id: link, direction: 'backward', show: 'count', within: { column_id: ends, period: 'next_days', days: 30 }, and_within: { column_id: ends, period: 'to_today' } } }))).toThrow(/different date/)
    const c = summary({ within: { column_id: ends, period: 'next_days', days: 3650 }, and_within: { column_id: starts, period: 'to_today' } })
    expect(workedOutInfo(owners)[c]!.how).toMatch(/“Starts on” is today or earlier/)
    t.db.prepare('DELETE FROM columns WHERE id = ?').run(starts)
    expect(workedOutInfo(owners)[c]!.problem).toBe('The second date it counts by was deleted.')
    // The value is blank rather than wrong
    expect(values(owners, c).get(seeded[0]!.owner)).toBeNull()
  })

  it('is written to a file by name, read back to the same ids, checked there, and part of the fingerprint', () => {
    const c = summary({ within: { column_id: ends, period: 'next_days', days: 3650 }, and_within: { column_id: starts, period: 'last_days', days: 90 } })
    const colRow = t.db.prepare('SELECT * FROM columns WHERE id = ?').get(c) as { id: number; grid_id: number; column_type: string; config: string }
    const out = portableWorkedOutConfig(t.db, colRow, JSON.parse(colRow.config) as Record<string, unknown>) as { summary: Record<string, unknown> }
    expect(out.summary.andWithin).toEqual({ column: 'Starts on', period: 'last_days', days: 90 })
    const plain = summaryShape({ link: 'Policies', show: 'count', within: { column: 'Ends on', period: 'next_days', days: 3650 } })
    expect(summaryShape(out.summary as Parameters<typeof summaryShape>[0])).not.toEqual(plain)
    // Read back: the names become this database's ids
    t.db.prepare('UPDATE columns SET config = ? WHERE id = ?').run(JSON.stringify(out), c)
    expect(resolveWorkedOutColumns(t.db, owners, 'Owners', new Set([c]))).toEqual([])
    const back = JSON.parse((t.db.prepare('SELECT config FROM columns WHERE id = ?').get(c) as { config: string }).config) as { summary: Record<string, unknown> }
    expect(back.summary.and_within).toEqual({ column_id: starts, period: 'last_days', days: 90 })
    const lists = [
      { key: 'o', name: 'Owners', columns: [{ name: 'In force', column_type: 'summary', config: JSON.stringify({ summary: { ...out.summary, andWithin: { column: 'Nope', period: 'to_today' } } }) }] },
      { key: 'p', name: 'Policies', columns: [{ name: 'Ends on', column_type: 'date' }, { name: 'Starts on', column_type: 'date' }], links: [{ to: 'o', label_forward: 'Owner', label_backward: 'Policies' }] },
    ]
    expect(workedOutColumnProblem(lists, lists[0]!, lists[0]!.columns[0]!)).toMatch(/also limits by “Nope”/)
  })
})
