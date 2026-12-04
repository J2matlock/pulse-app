/**
 * Saved reports in "Save my setup as a template file…": a report's settings
 * with columns named, not numbered ("col:Estimate sent on", "lnk:Customer:Town"),
 * and the other lists of a deadlines report by key, the way a template file
 * gives them (starter-reports.ts reads them back). A report that uses a column
 * or list the file doesn't carry is left out: it couldn't be added again.
 */
import type { Database } from 'better-sqlite3-multiple-ciphers'
import type { Starter } from '../shared/starters/schema'
import { linkColumnSpecs } from '../shared/links'

type PortableReport = NonNullable<Starter['reports']>[number]
interface Col { id: number; grid_id: number; name: string; column_type: string; config: string | null }

/**
 * At most this many reports travel in a file; pinned ones first. It is the
 * file format's own limit (`reports` in shared/starters/schema.ts): a file
 * with more is refused whole by every Pulse that reads this format, so it
 * stays. Ready-made reports still as Pulse made them aren't written (applying
 * makes them again), which leaves the room to the person's own.
 */
export const MAX_FILE_REPORTS = 20

class Unportable extends Error {}

function pinnedIds(db: Database): Set<number> {
  try {
    const raw = (db.prepare("SELECT value FROM settings WHERE key = 'dashboard_reports'").get() as { value: string } | undefined)?.value
    const v = raw ? JSON.parse(raw) as unknown : []
    return new Set(Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x)) : [])
  } catch { return new Set() }
}

/**
 * The reports of the lists in the file (list id → its key in the file), with
 * each list's column names as the file has them. `remade` are ready-made
 * reports applying the file makes again by itself: they're left out unless
 * pinned (the pin has to travel).
 */
export function portableReports(db: Database, keyOf: Map<number, string>, fileColumns: Map<string, Array<{ name: string }>>, leftOut: string[] = [], remade: ReadonlySet<number> = new Set()): PortableReport[] {
  const cols = new Map((db.prepare('SELECT id, grid_id, name, column_type, config FROM columns').all() as Col[]).map(c => [c.id, c]))
  const types = new Map((db.prepare('SELECT id, from_grid_id, to_grid_id, label_forward, label_backward FROM link_types').all() as
    Array<{ id: number; from_grid_id: number; to_grid_id: number; label_forward: string; label_backward: string }>).map(t => [t.id, t]))
  const inFile = (gridId: number, name: string) => {
    const key = keyOf.get(gridId)
    return key !== undefined && (fileColumns.get(key) ?? []).some(c => c.name.trim().toLowerCase() === name.trim().toLowerCase())
  }
  /**
   * A link column isn't among the file's columns: applying the file makes it from the
   * link, named after the link's label on its side, when both lists are in the file
   */
  const linkName = (c: Col): string | null => {
    const spec = linkColumnSpecs([c])[0]
    const type = spec ? types.get(spec.typeId) : undefined
    if (!spec || !type || !keyOf.has(type.from_grid_id) || !keyOf.has(type.to_grid_id)) return null
    return spec.direction === 'forward' ? type.label_forward : type.label_backward
  }
  /** A column of this list, by its name in the file */
  const named = (gridId: number, id: number): string => {
    const c = cols.get(id)
    if (!c || c.grid_id !== gridId) throw new Unportable()
    if (c.column_type === 'link') {
      const name = linkName(c)
      if (name === null) throw new Unportable()
      return name
    }
    if (!inFile(gridId, c.name)) throw new Unportable()
    return c.name
  }
  /** A column one link away: the link column by the name applying the file gives it (its link's label) */
  const linked = (gridId: number, linkId: number, targetId: number): string => {
    const link = cols.get(linkId)
    const spec = link && link.grid_id === gridId ? linkColumnSpecs([link])[0] : undefined
    const type = spec ? types.get(spec.typeId) : undefined
    if (!spec || !type || !keyOf.has(type.from_grid_id) || !keyOf.has(type.to_grid_id)) throw new Unportable()
    const other = spec.direction === 'forward' ? type.to_grid_id : type.from_grid_id
    return `lnk:${spec.direction === 'forward' ? type.label_forward : type.label_backward}:${named(other, targetId)}`
  }
  const field = (gridId: number, v: unknown): unknown => {
    if (typeof v !== 'string') return v
    const col = /^col:(\d+)$/.exec(v)
    if (col) return `col:${named(gridId, Number(col[1]))}`
    const lnk = /^lnk:(\d+):(\d+)$/.exec(v)
    if (lnk) return linked(gridId, Number(lnk[1]), Number(lnk[2]))
    return v
  }
  /**
   * Every column reference in a report's settings, wherever it sits: a `field`
   * at any depth (filters, "…and any of these", groupings, values, date range,
   * sort, and any group added later) and the shown `columns`. Filter values
   * are what's typed, never a reference, so they're left alone.
   */
  const withNames = (gridId: number, v: unknown, depth = 0): unknown => {
    if (depth > 12 || !v || typeof v !== 'object') return v
    if (Array.isArray(v)) return v.map(x => withNames(gridId, x, depth + 1))
    return Object.fromEntries(Object.entries(v).map(([k, x]) =>
      k === 'field' ? [k, field(gridId, x)]
        : k === 'columns' && Array.isArray(x) ? [k, x.map(c => field(gridId, c))]
          : k === 'value' || k === 'lists' ? [k, x]
            : [k, withNames(gridId, x, depth + 1)]))
  }

  const pinned = pinnedIds(db)
  const out: Array<PortableReport & { order: number }> = []
  const reports = db.prepare('SELECT id, name, grid_id, config FROM report_definitions ORDER BY id').all() as Array<{ id: number; name: string; grid_id: number; config: string }>
  const listOrder = [...keyOf.keys()]
  for (const r of reports) {
    const list = keyOf.get(r.grid_id)
    if (list === undefined || r.name.trim() === '' || r.name.length > 100) continue
    if (remade.has(r.id) && !pinned.has(r.id)) continue
    let cfg: Record<string, unknown>
    try {
      const v = JSON.parse(r.config) as unknown
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue
      cfg = { ...v as Record<string, unknown> }
    } catch { continue }
    try {
      const g = r.grid_id
      cfg = withNames(g, cfg) as Record<string, unknown>
      // The other lists of a deadlines report, by key; ones not in the file are left out
      if (Array.isArray(cfg.lists)) {
        const keys = cfg.lists.flatMap(id => typeof id === 'number' && keyOf.has(id) && id !== g ? [keyOf.get(id)!] : [])
        if (keys.length) cfg.lists = [...new Set(keys)]; else delete cfg.lists
      }
    } catch (err) {
      if (err instanceof Unportable) { leftOut.push(`The report "${r.name}": it uses a column or list that isn't in the file.`); continue }
      throw err
    }
    const about = typeof cfg.about === 'string' && cfg.about.trim() ? cfg.about : undefined
    delete cfg.about
    out.push({
      name: r.name, list, ...(about ? { description: about } : {}), ...(pinned.has(r.id) ? { pinned: true } : {}), config: cfg,
      order: listOrder.indexOf(r.grid_id) * 1e9 + r.id,
    })
  }
  // Over the limit: the pinned ones are kept first
  const kept = out.length <= MAX_FILE_REPORTS ? out
    : [...out.filter(r => r.pinned), ...out.filter(r => !r.pinned)].slice(0, MAX_FILE_REPORTS)
  for (const r of out) if (!kept.includes(r)) leftOut.push(`The report "${r.name}": a template file holds at most ${MAX_FILE_REPORTS} reports.`)
  return kept.sort((a, b) => a.order - b.order).map(({ order: _o, ...r }) => r)
}
