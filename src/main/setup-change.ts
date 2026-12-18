/**
 * setup-change.ts — one Undo step for a whole template update (6c).
 *
 * Before the update, every row of the setup tables is read; after it, again.
 * The rows that differ (added, or changed) are kept here, in main's memory,
 * under a random token, with their before and after values. Undo puts the
 * before values back exactly (rows the update added are removed), and Redo
 * the after values, in one transaction.
 *
 * Either refuses, changing nothing, when the setup has moved on since (a row
 * the update touched is different now), or when removing a row would take
 * something else with it: a record in a list the update added, a value in a
 * column it added, a link of a link type it added, or anything else pointing
 * at it. Records, notes and files are never in these tables, so they are
 * never put back or removed.
 *
 * Table and column names come from the fixed list below and from the
 * database itself, never from the window. Kept for the session (cleared when
 * the database closes), like the rest of the undo history.
 */
import { randomUUID } from 'crypto'
import type { Database } from 'better-sqlite3-multiple-ciphers'
import { getDb, registerCloseHook } from './database'
import { invalidateColumnCache } from './column-cache'
import { refreshDisplayNames } from './display-names'
import { word } from './vocab'

/** The setup tables an update may write, children before the tables they point at */
export const SETUP_TABLES = [
  { table: 'template_items', pk: 'id' },
  { table: 'template_tips', pk: 'id' },
  { table: 'forms', pk: 'id' },
  { table: 'report_definitions', pk: 'id' },
  { table: 'contact_requirements', pk: 'id' },
  { table: 'columns', pk: 'id' },
  { table: 'link_types', pk: 'id' },
  { table: 'grids', pk: 'id' },
  { table: 'alert_rules', pk: 'id' },
  { table: 'checklist_templates', pk: 'id' },
  { table: 'letter_templates', pk: 'id' },
  { table: 'activity_types', pk: 'id' },
  { table: 'template_sources', pk: 'template_id' },
  { table: 'settings', pk: 'key' },
] as const
type SetupTable = typeof SETUP_TABLES[number]['table']

/** Columns that change on their own (opening a list) and don't make a row "changed since" */
const VOLATILE = new Set(['updated_at'])

export class SetupChangeError extends Error {}

type Row = Record<string, unknown>
export type SetupSnapshot = Map<SetupTable, Map<string, Row>>

export interface SetupRowChange {
  table: SetupTable
  pk: string
  key: unknown
  before: Row | null
  after: Row | null
}

/** Every row of every setup table */
export function snapshotSetup(db: Database): SetupSnapshot {
  const snap: SetupSnapshot = new Map()
  for (const { table, pk } of SETUP_TABLES) {
    const rows = db.prepare(`SELECT * FROM ${table}`).all() as Row[]
    snap.set(table, new Map(rows.map(r => [JSON.stringify(r[pk]), r])))
  }
  return snap
}

const same = (a: Row | null | undefined, b: Row | null | undefined, ignoreVolatile = false): boolean => {
  if (!a || !b) return !a && !b
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const k of keys) {
    if (ignoreVolatile && VOLATILE.has(k)) continue
    if (JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null)) return false
  }
  return true
}

/** The rows that differ between two snapshots */
export function diffSetup(before: SetupSnapshot, after: SetupSnapshot): SetupRowChange[] {
  const out: SetupRowChange[] = []
  for (const { table, pk } of SETUP_TABLES) {
    const b = before.get(table) ?? new Map<string, Row>()
    const a = after.get(table) ?? new Map<string, Row>()
    for (const k of new Set([...b.keys(), ...a.keys()])) {
      const rb = b.get(k) ?? null, ra = a.get(k) ?? null
      if (!same(rb, ra)) out.push({ table, pk, key: JSON.parse(k) as unknown, before: rb, after: ra })
    }
  }
  return out
}

const kept = new Map<string, SetupRowChange[]>()
const MAX_KEPT = 20
registerCloseHook(() => kept.clear())

/** Keep a change for Undo; returns its token */
export function keepSetupChange(changes: SetupRowChange[]): string {
  const token = randomUUID()
  kept.set(token, changes)
  while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!)
  return token
}

interface ForeignKey { child: string; from: string; to: string | null }

/** Which tables point at which, read from the database itself */
function referencesTo(db: Database): Map<string, ForeignKey[]> {
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map(t => t.name)
  const out = new Map<string, ForeignKey[]>()
  for (const child of tables) {
    for (const fk of db.prepare('SELECT "table" AS parent, "from" AS col, "to" AS ref FROM pragma_foreign_key_list(?)').all(child) as Array<{ parent: string; col: string; ref: string | null }>) {
      out.set(fk.parent, [...(out.get(fk.parent) ?? []), { child, from: fk.col, to: fk.ref }])
    }
  }
  return out
}

/** Put the setup rows back the way they were before (undo) or after (redo) the change */
export function revertSetupChange(token: string, direction: 'undo' | 'redo', db: Database = getDb()): void {
  const changes = kept.get(token)
  if (!changes) throw new SetupChangeError("That update can't be undone any more.")
  const from = (c: SetupRowChange) => direction === 'undo' ? c.after : c.before
  const to = (c: SetupRowChange) => direction === 'undo' ? c.before : c.after
  db.transaction(() => {
    for (const c of changes) {
      const now = db.prepare(`SELECT * FROM ${c.table} WHERE ${c.pk} = ?`).get(c.key) as Row | undefined
      if (!same(now ?? null, from(c), true)) throw new SetupChangeError("The setup has changed since then, so this can't be undone. Nothing was changed.")
    }

    // Rows to remove must have nothing else pointing at them
    const removing = new Map<string, Set<string>>()
    for (const c of changes) if (!to(c)) removing.set(c.table, new Set([...(removing.get(c.table) ?? []), JSON.stringify(c.key)]))
    const refs = referencesTo(db)
    for (const c of changes) {
      if (to(c)) continue
      for (const fk of refs.get(c.table) ?? []) {
        const target = from(c)?.[fk.to ?? c.pk]
        const childPk = SETUP_TABLES.find(t => t.table === fk.child)?.pk
        const hits = db.prepare(`SELECT ${childPk ?? 'rowid'} AS k FROM ${fk.child} WHERE ${fk.from} = ? LIMIT 50`).all(target) as Array<{ k: unknown }>
        const stays = hits.filter(h => !childPk || !removing.get(fk.child)?.has(JSON.stringify(h.k)))
        if (stays.length) throw new SetupChangeError(`Something has been added to what the update made since then (${word('record', { article: true })}, a value or a link), so it can't be undone. Nothing was changed.`)
      }
    }

    // Removals children first, additions parents first, so every reference holds along the way
    const order = SETUP_TABLES.map(t => t.table)
    const byOrder = (dir: 1 | -1) => (a: SetupRowChange, b: SetupRowChange) => dir * (order.indexOf(a.table) - order.indexOf(b.table))
    for (const c of [...changes].filter(c => !to(c)).sort(byOrder(1))) db.prepare(`DELETE FROM ${c.table} WHERE ${c.pk} = ?`).run(c.key)
    const namesToRefresh = new Set<number>()
    for (const c of [...changes].filter(c => to(c)).sort(byOrder(-1))) {
      const row = to(c)!
      const cols = Object.keys(row)
      const previous = from(c)
      if (previous) {
        // SQLite's UPDATE OF triggers fire even when the value is unchanged.
        // Writing an unchanged column name would reset the whole list to its default names.
        const changed = cols.filter(k => row[k] !== previous[k])
        if (!changed.length) continue
        db.prepare(`UPDATE ${c.table} SET ${changed.map(k => `"${k}" = @${k}`).join(', ')} WHERE ${c.pk} = @__key`).run({ ...row, __key: c.key })
        if (c.table === 'columns' && (changed.includes('name') || changed.includes('is_name_column'))) namesToRefresh.add(Number(row.grid_id))
        if (c.table === 'grids' && changed.includes('display_format')) namesToRefresh.add(Number(row.id))
      } else {
        db.prepare(`INSERT INTO ${c.table} (${cols.map(k => `"${k}"`).join(', ')}) VALUES (${cols.map(k => `@${k}`).join(', ')})`).run(row)
      }
    }
    for (const grid of namesToRefresh) refreshDisplayNames(grid)
  })()
  // Columns got their old names and settings back: value edits read them afresh
  invalidateColumnCache()
}
