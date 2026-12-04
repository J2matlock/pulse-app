/**
 * Worked-out columns to and from a template file (shared/workedOutPortable.ts
 * has the format): ids become names when a setup is saved, and names become
 * this database's ids when a file is applied, once the lists' links exist.
 */
import type { getDb } from './database'
import { summaryConfigOf, formulaConfigOf, formulaColumns, actsAs } from '../shared/workedOut'
import { formulaWithNames, parseFormula } from '../shared/formula'
import { portableSummarySchema, portableFormulaSchema, type PortableSummary } from '../shared/workedOutPortable'
import { workedOutCycle } from './worked-out'

type Db = ReturnType<typeof getDb>
interface Col { id: number; grid_id: number; name: string; column_type: string; config: string | null }

/**
 * A worked-out column's settings with names in place of ids, for a template
 * file. Settings that point at something gone are left out (the column
 * arrives needing to be set up), so the file is never refused for them.
 */
export function portableWorkedOutConfig(db: Db, col: { id: number; grid_id: number; column_type: string; config: string | null }, cfg: Record<string, unknown>): Record<string, unknown> {
  const out = { ...cfg }
  if (col.column_type === 'summary') {
    const s = summaryConfigOf(col)
    delete out.summary
    if (!s) return out
    const ownName = (id: number | undefined) => id === undefined ? undefined
      : (db.prepare('SELECT name FROM columns WHERE id = ? AND grid_id = ?').get(id, col.grid_id) as { name: string } | undefined)?.name
    // A period between the record's own dates: both ends by name, or the settings are left out
    const between = (w: NonNullable<typeof s.within>): { from?: string; to?: string } | null => {
      if (w.period !== 'between') return {}
      const from = ownName(w.from_column_id), to = ownName(w.to_column_id)
      if ((w.from_column_id !== undefined && !from) || (w.to_column_id !== undefined && !to)) return null
      return { ...(from ? { from } : {}), ...(to ? { to } : {}) }
    }
    if (s.notes) {
      const p: PortableSummary = { notes: { types: s.notes.types }, show: 'count' }
      if (s.within) {
        const b = between(s.within)
        if (!b) return out
        p.within = { period: s.within.period, ...(s.within.days !== undefined ? { days: s.within.days } : {}), ...b }
      }
      out.summary = p
      return out
    }
    const lt = db.prepare('SELECT from_grid_id, to_grid_id, label_forward, label_backward FROM link_types WHERE id = ?').get(s.link_type_id ?? 0) as
      { from_grid_id: number; to_grid_id: number; label_forward: string; label_backward: string } | undefined
    if (!lt || (s.direction === 'forward' ? lt.from_grid_id : lt.to_grid_id) !== col.grid_id) return out
    const otherGrid = s.direction === 'forward' ? lt.to_grid_id : lt.from_grid_id
    const nameOf = (id: number | undefined) => id === undefined ? undefined
      : (db.prepare('SELECT name FROM columns WHERE id = ? AND grid_id = ?').get(id, otherGrid) as { name: string } | undefined)?.name
    const p: PortableSummary = { link: s.direction === 'forward' ? lt.label_forward : lt.label_backward, show: s.show }
    if (s.show !== 'count') { const n = nameOf(s.column_id); if (!n) return out; p.column = n }
    if (s.show === 'last_value') { const n = nameOf(s.by_column_id); if (!n) return out; p.by = n }
    if (s.where) { const n = nameOf(s.where.column_id); if (!n) return out; p.where = { column: n, op: s.where.op, values: s.where.values } }
    if (s.and) { const n = nameOf(s.and.column_id); if (!n) return out; p.and = { column: n, op: s.and.op, values: s.and.values } }
    if (s.within) {
      const n = nameOf(s.within.column_id), b = between(s.within)
      if (!n || !b) return out
      p.within = { column: n, period: s.within.period, ...(s.within.days !== undefined ? { days: s.within.days } : {}), ...b }
    }
    if (s.and_within) {
      const n = nameOf(s.and_within.column_id)
      if (!n) return out
      p.andWithin = { column: n, period: s.and_within.period, ...(s.and_within.days !== undefined ? { days: s.and_within.days } : {}) }
    }
    if (s.archived && s.show !== 'next_due') p.archived = true
    out.summary = p
  } else if (col.column_type === 'formula') {
    const f = formulaConfigOf(col)
    delete out.formula
    if (!f) return out
    const names = new Map((db.prepare('SELECT id, name FROM columns WHERE grid_id = ?').all(col.grid_id) as Array<{ id: number; name: string }>).map(c => [c.id, c.name]))
    const text = formulaWithNames(f.expr, id => names.get(id))
    if (text) out.formula = { text, result: f.result, decimals: f.decimals, ...(f.blank_zero ? { blank_zero: true } : {}) }
  }
  return out
}

/**
 * After a file's lists, columns and links are in: point each summary and
 * calculation at this database's links and columns, by name. Ids that came
 * with a file meant another database, so settings without names are dropped.
 * Returns warnings for anything that couldn't be matched.
 */
export function resolveWorkedOutColumns(db: Db, gridId: number, listName: string, onlyIds?: ReadonlySet<number>): string[] {
  const warnings: string[] = []
  // Only the columns the file just added: a list's own summaries are already set up
  const cols = (db.prepare("SELECT id, grid_id, name, column_type, config FROM columns WHERE grid_id = ? AND column_type IN ('summary', 'formula') ORDER BY position, id").all(gridId) as Col[])
    .filter(c => !onlyIds || onlyIds.has(c.id))
  if (cols.length === 0) return warnings
  const update = db.prepare('UPDATE columns SET config = ? WHERE id = ?')
  const parse = (raw: string | null): Record<string, unknown> => {
    try { const v = JSON.parse(raw || '{}') as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {} } catch { return {} }
  }
  const needsSetup = (c: Col) => warnings.push(`“${c.name}” in ${listName} needs setting up again: open its column menu and choose how it's worked out.`)

  // Summaries first: a calculation can use one, and what it shows decides whether it's a date
  for (const c of cols.filter(x => x.column_type === 'summary')) {
    const cfg = parse(c.config)
    const p = portableSummarySchema.safeParse(cfg.summary)
    delete cfg.summary
    const ownCols = new Map((db.prepare("SELECT id, name FROM columns WHERE grid_id = ? AND column_type = 'date'").all(gridId) as Array<{ id: number; name: string }>).map(o => [o.name.trim().toLowerCase(), o.id]))
    const ownId = (n: string | undefined) => (n === undefined ? undefined : ownCols.get(n.trim().toLowerCase()))
    // The ends of a "between" period, as this list's ids; null when a named one isn't here
    const between = (w: NonNullable<PortableSummary['within']>): Record<string, number> | null => {
      if (w.period !== 'between') return {}
      const from = ownId(w.from), to = ownId(w.to)
      if ((w.from !== undefined && from === undefined) || (w.to !== undefined && to === undefined) || (from === undefined && to === undefined)) return null
      return { ...(from !== undefined ? { from_column_id: from } : {}), ...(to !== undefined ? { to_column_id: to } : {}) }
    }
    if (p.success && p.data.notes) {
      const s = p.data
      const b = s.within ? between(s.within) : {}
      if (b && s.notes && s.show === 'count') {
        cfg.summary = { notes: { types: s.notes.types }, show: 'count', ...(s.within ? { within: { period: s.within.period, ...(s.within.days !== undefined ? { days: s.within.days } : {}), ...b } } : {}) }
      } else needsSetup(c)
    } else if (p.success && p.data.link !== undefined) {
      const s = p.data
      const label = (s.link ?? '').trim().toLowerCase()
      const links = db.prepare('SELECT id, from_grid_id, to_grid_id, label_forward, label_backward FROM link_types WHERE from_grid_id = ? OR to_grid_id = ? ORDER BY id DESC').all(gridId, gridId) as
        Array<{ id: number; from_grid_id: number; to_grid_id: number; label_forward: string; label_backward: string }>
      const fwd = links.find(l => l.from_grid_id === gridId && l.label_forward.trim().toLowerCase() === label)
      const back = fwd ? undefined : links.find(l => l.to_grid_id === gridId && l.label_backward.trim().toLowerCase() === label)
      const lt = fwd ?? back
      const otherGrid = fwd ? fwd.to_grid_id : back?.from_grid_id
      const byName = new Map((otherGrid === undefined ? [] : db.prepare('SELECT id, name, column_type, config FROM columns WHERE grid_id = ?').all(otherGrid) as Array<{ id: number; name: string; column_type: string; config: string | null }>)
        .map(o => [o.name.trim().toLowerCase(), o]))
      const idOf = (n: string | undefined) => (n === undefined ? undefined : byName.get(n.trim().toLowerCase())?.id)
      const column = idOf(s.column), whereCol = idOf(s.where?.column), andCol = idOf(s.and?.column), withinCol = idOf(s.within?.column), byCol = idOf(s.by), andWithinCol = idOf(s.andWithin?.column)
      const source = s.column !== undefined ? byName.get(s.column.trim().toLowerCase()) : undefined
      const money = s.show === 'total' && !!source && actsAs(source) === 'currency'
      const as = source ? actsAs(source) : 'text'
      const b = s.within ? between(s.within) : {}
      if (lt && b && (s.show === 'count' || column !== undefined) && (s.show !== 'last_value' || byCol !== undefined)
        && (!s.where || whereCol !== undefined) && (!s.and || andCol !== undefined) && (!s.within || withinCol !== undefined) && (!s.andWithin || andWithinCol !== undefined)) {
        cfg.summary = {
          link_type_id: lt.id, direction: fwd ? 'forward' : 'backward', show: s.show,
          ...(column !== undefined && s.show !== 'count' ? { column_id: column } : {}),
          ...(s.show === 'last_value' && byCol !== undefined ? { by_column_id: byCol, value_as: as === 'number' || as === 'currency' || as === 'date' ? as : as === 'deadline' ? 'date' : 'text' } : {}),
          ...(s.where && whereCol !== undefined ? { where: { column_id: whereCol, op: s.where.op, values: s.where.values } } : {}),
          ...(s.and && andCol !== undefined ? { and: { column_id: andCol, op: s.and.op, values: s.and.values } } : {}),
          ...(s.within && withinCol !== undefined ? { within: { column_id: withinCol, period: s.within.period, ...(s.within.days !== undefined ? { days: s.within.days } : {}), ...b } } : {}),
          ...(s.andWithin && andWithinCol !== undefined ? { and_within: { column_id: andWithinCol, period: s.andWithin.period, ...(s.andWithin.days !== undefined ? { days: s.andWithin.days } : {}) } } : {}),
          ...(money ? { money: true } : {}),
          ...(s.archived && s.show !== 'next_due' ? { archived: true } : {}),
        }
      } else needsSetup(c)
    } else needsSetup(c)
    update.run(JSON.stringify(cfg), c.id)
    c.config = JSON.stringify(cfg)
  }

  const all = db.prepare('SELECT id, grid_id, name, column_type, config FROM columns WHERE grid_id = ? ORDER BY position, id').all(gridId) as Col[]
  for (const c of cols.filter(x => x.column_type === 'formula')) {
    const cfg = parse(c.config)
    const p = portableFormulaSchema.safeParse(cfg.formula)
    delete cfg.formula
    const parsed = p.success && !/\[#\d/.test(p.data.text) ? parseFormula(p.data.text, formulaColumns(all), c.id) : null
    if (p.success && parsed?.ok) cfg.formula = { expr: parsed.canonical, result: p.data.result, decimals: p.data.result === 'currency' ? 2 : p.data.decimals, ...(p.data.blank_zero ? { blank_zero: true } : {}) }
    else needsSetup(c)
    update.run(JSON.stringify(cfg), c.id)
  }
  // A circle of calculations or summaries in a hand-made file: they'd show nothing, so say so
  for (const c of (db.prepare("SELECT id, grid_id, name, column_type, config FROM columns WHERE grid_id = ? AND column_type IN ('summary', 'formula')").all(gridId) as Col[]).filter(x => !onlyIds || onlyIds.has(x.id))) {
    const hasConfig = c.column_type === 'formula' ? !!formulaConfigOf(c) : !!summaryConfigOf(c)
    if (hasConfig && workedOutCycle(db, c.id, c)) {
      const cfg = parse(c.config)
      delete cfg.formula
      delete cfg.summary
      update.run(JSON.stringify(cfg), c.id)
      needsSetup(c)
    }
  }
  return warnings
}

/**
 * Cross-list cycle sweep after resolving worked-out columns across multiple lists:
 * clears any cyclic formula or summary config and returns setup warnings.
 */
export function sweepWorkedOutCycles(
  db: Db,
  targets: Array<{ gridId: number; listName: string; onlyIds?: ReadonlySet<number> }>
): string[] {
  const warnings: string[] = []
  const update = db.prepare('UPDATE columns SET config = ? WHERE id = ?')
  const parse = (raw: string | null): Record<string, unknown> => {
    try { const v = JSON.parse(raw || '{}') as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {} } catch { return {} }
  }
  for (const { gridId, listName, onlyIds } of targets) {
    const cols = (db.prepare("SELECT id, grid_id, name, column_type, config FROM columns WHERE grid_id = ? AND column_type IN ('summary', 'formula') ORDER BY position, id").all(gridId) as Col[])
      .filter(c => !onlyIds || onlyIds.has(c.id))
    for (const c of cols) {
      const hasConfig = c.column_type === 'formula' ? !!formulaConfigOf(c) : !!summaryConfigOf(c)
      if (hasConfig && workedOutCycle(db, c.id, c)) {
        const cfg = parse(c.config)
        delete cfg.formula
        delete cfg.summary
        update.run(JSON.stringify(cfg), c.id)
        warnings.push(`“${c.name}” in ${listName} needs setting up again: open its column menu and choose how it's worked out.`)
      }
    }
  }
  return warnings
}
