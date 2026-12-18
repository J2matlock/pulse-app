/**
 * Ready-made reports saved when a starter is added, so Reports isn't a blank
 * page: worked out from the lists themselves (by stage, finished per month,
 * notes per month, overdue deadlines), plus any the starter brings for its
 * trade. A report with the same name on that list isn't added twice.
 */
import { getDb } from './database'
import { word } from './vocab'
import { saveReport, listReports, ReportError, validateReportConfig } from './report-builder'
import { stageColumnOf, stageConfigOf } from '../shared/stages'
import type { ReportConfig } from '../shared/reports'
import type { Starter } from '../shared/starters/schema'
import { linkColumnSpecs } from '../shared/links'

interface Col { id: number; name: string; column_type: string; config: string | null; is_name_column: number; position: number }

function columnsOf(gridId: number): Col[] {
  return getDb().prepare('SELECT id, name, column_type, config, is_name_column, position FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Col[]
}

function hasDeadlines(cols: Col[]): boolean {
  return cols.some(c => {
    if (c.column_type === 'deadline') return true
    if (c.column_type !== 'date' || !c.config) return false
    try { return !!(JSON.parse(c.config) as { alert_rule_id?: number }).alert_rule_id } catch { return false }
  })
}

/** The reports worth having for one list, from its columns */
function suggestedFor(gridId: number, isMain: boolean): Array<{ name: string; config: ReportConfig }> {
  const db = getDb()
  const cols = columnsOf(gridId)
  const kind = (db.prepare('SELECT record_kind FROM grids WHERE id = ?').get(gridId) as { record_kind: string | null } | undefined)?.record_kind ?? 'person'
  const records = word('record', { many: true, cap: true }, gridId)
  const money = cols.find(c => c.column_type === 'currency')
  const nameCol = cols.find(c => c.is_name_column) ?? cols.find(c => c.column_type === 'text')
  const out: Array<{ name: string; config: ReportConfig }> = []
  const stage = stageColumnOf(cols)

  if (stage) {
    out.push({ name: `${records} by ${stage.name}`, config: {
      source: 'records', filters: [], groupBy: [{ field: `col:${stage.id}` }],
      values: [{ fn: 'count' }, ...(money ? [{ fn: 'sum' as const, field: `col:${money.id}` }] : [])],
      about: `How many ${word('record', { many: true }, gridId)} are at each step${money ? `, and what they're worth` : ''}.`,
    } })
    // Finished per month, by the date a done stage fills in
    const doneStamp = stageConfigOf(stage)?.options.find(o => o.done && o.onEnter?.stampColumnId)?.onEnter?.stampColumnId
    const stamp = doneStamp ? cols.find(c => c.id === doneStamp) : undefined
    if (kind === 'job' && stamp) {
      out.push({ name: `${records} finished per month`, config: {
        source: 'records', filters: [], groupBy: [{ field: `col:${stamp.id}`, bucket: 'month' }],
        values: [{ fn: 'count' }, ...(money ? [{ fn: 'sum' as const, field: `col:${money.id}` }] : [])],
        dateRange: { field: `col:${stamp.id}`, preset: 'this_year' },
        about: `How much work was finished each month this year${money ? ', and its value' : ''}.`,
      } })
    }
  }
  if (isMain && kind !== 'job') {
    const activities = word('activity', { many: true, cap: true }, gridId)
    out.push({ name: `${activities} per month`, config: {
      source: 'activities', filters: [], groupBy: [{ field: 'act:date', bucket: 'month' }], values: [{ fn: 'count' }],
      dateRange: { field: 'act:date', preset: 'this_year' },
      about: `How many ${word('activity', { many: true }, gridId)} were written each month this year: a quick look at how busy it's been.`,
    } })
  }
  if (isMain && hasDeadlines(cols)) {
    out.push({ name: 'Overdue deadlines', config: {
      source: 'deadlines', filters: [{ field: 'dl:state', operator: 'equals', value: 'Overdue' }], groupBy: [], values: [{ fn: 'count' }],
      columns: [...(nameCol ? [`col:${nameCol.id}`] : []), 'dl:rule', 'dl:due', 'dl:overdue'], sort: { field: 'dl:overdue', dir: 'desc' },
      about: `Everything past due in ${(db.prepare('SELECT name FROM grids WHERE id = ?').get(gridId) as { name: string }).name}, the longest overdue first.`,
    } })
  }
  return out
}

/**
 * The saved reports that are still exactly a ready-made one, as applying a
 * file makes it again by itself for these lists (in the file's order: the
 * first is the main list). "Save my setup" leaves them out, so the reports
 * the person made, or changed, are the ones the file has room for.
 */
export function unchangedReadyMade(gridOrder: number[]): Set<number> {
  const db = getDb()
  const out = new Set<number>()
  // Both sides go through the same check saving does, so equal settings are equal text
  const settled = (gridId: number, config: unknown): string | null => {
    try { return JSON.stringify(validateReportConfig(gridId, config).config) } catch { return null }
  }
  gridOrder.forEach((gridId, i) => {
    const made = new Map<string, string>()
    for (const r of suggestedFor(gridId, i === 0)) {
      const s = settled(gridId, r.config)
      if (s !== null) made.set(r.name, s)
    }
    if (made.size === 0) return
    for (const r of db.prepare('SELECT id, name, config FROM report_definitions WHERE grid_id = ?').all(gridId) as Array<{ id: number; name: string; config: string }>) {
      const want = made.get(r.name)
      if (want === undefined) continue
      let stored: unknown
      try { stored = JSON.parse(r.config) } catch { continue }
      if (settled(gridId, stored) === want) out.add(r.id)
    }
  })
  return out
}

/** The list at the other end of a link column, or null */
function otherEnd(link: Col): number | null {
  const spec = linkColumnSpecs([link])[0]
  const type = spec ? getDb().prepare('SELECT from_grid_id, to_grid_id FROM link_types WHERE id = ?').get(spec.typeId) as { from_grid_id: number; to_grid_id: number } | undefined : undefined
  return spec && type ? (spec.direction === 'forward' ? type.to_grid_id : type.from_grid_id) : null
}

/**
 * "lnk:Customer:Town" (a column of the record linked through "Customer") to
 * this list's ids. Names may hold colons, so every split is tried.
 */
function resolveLinked(v: string, cols: Col[], gridId: number): string {
  const rest = v.slice(4)
  for (let i = rest.indexOf(':'); i > 0; i = rest.indexOf(':', i + 1)) {
    const link = cols.find(c => c.column_type === 'link' && c.name.toLowerCase() === rest.slice(0, i).toLowerCase())
    const other = link ? otherEnd(link) : null
    const target = other !== null ? columnsOf(other).find(c => c.name.toLowerCase() === rest.slice(i + 1).toLowerCase()) : undefined
    if (link && target) return `lnk:${link.id}:${target.id}`
  }
  throw new ReportError(`It names a linked column "${rest}" that isn't one link away from the ${word('list', {}, gridId)}.`)
}

/**
 * A starter's own report settings name columns ("col:Estimate sent on", and
 * "lnk:Customer:Town" one link away) and lists by key; swap in this
 * workspace's ids. Lists that weren't added are left out.
 */
export function resolveColumns(config: unknown, cols: Col[], gridId: number, gridIds: Record<string, number> = {}): unknown {
  const byName = new Map(cols.map(c => [c.name.toLowerCase(), c.id]))
  // Always a name: a number here is a column of the computer the file was saved on
  // (or a column named "2024"), never one of this workspace's ids, so it is looked up
  // by name and refused when there's no such column rather than kept as a guess.
  const ref = (v: unknown): unknown => {
    if (typeof v === 'string' && v.startsWith('col:')) {
      const id = byName.get(v.slice(4).toLowerCase())
      if (id === undefined) throw new ReportError(`It names a column "${v.slice(4)}" that isn't in the ${word('list', {}, gridId)}.`)
      return `col:${id}`
    }
    if (typeof v === 'string' && v.startsWith('lnk:')) return resolveLinked(v, cols, gridId)
    return v
  }
  // Column references sit in a `field` (at any depth: filters, "…and any of these",
  // groupings, values, date range, sort) and in the shown `columns`; what a filter
  // compares against is typed text and is left alone.
  const walk = (v: unknown, depth = 0): unknown => {
    if (depth > 12) throw new ReportError('Its settings are nested too deeply.')
    if (Array.isArray(v)) return v.map(x => walk(x, depth + 1))
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, x]) =>
        k === 'field' ? [k, ref(x)]
          : k === 'columns' && Array.isArray(x) ? [k, x.map(ref)]
            : k === 'value' || k === 'lists' ? [k, x]
              : [k, walk(x, depth + 1)]))
    }
    return v
  }
  const out = walk(config)
  if (out && typeof out === 'object' && !Array.isArray(out) && 'lists' in out) {
    const o = out as Record<string, unknown>
    const ids = Array.isArray(o.lists) ? o.lists.flatMap(k => (typeof k === 'string' && Object.hasOwn(gridIds, k) && gridIds[k] ? [gridIds[k]!] : [])) : []
    if (ids.length) o.lists = [...new Set(ids)]; else delete o.lists
  }
  return out
}

/** A partial install can omit some lists. An update must never save that
 * reduced scope over a report, even when a list is only in the Trash. */
export function missingReportList(config: Record<string, unknown>, available: (key: string) => boolean): boolean {
  return config.source === 'deadlines' && Array.isArray(config.lists)
    && config.lists.some(key => typeof key !== 'string' || !available(key))
}

/**
 * Saves the ready-made reports for the lists just added (list key → id; the
 * first is the main list). Returns warnings for any of the starter's own that
 * couldn't be added.
 */
export function addStarterReports(s: Starter, gridIds: Record<string, number>, order: string[], pin = false, updating = false): string[] {
  const warnings: string[] = []
  const pinned: number[] = []
  const save = (gridId: number, name: string, config: unknown): number => {
    const same = listReports(gridId).find(r => r.name.toLowerCase() === name.toLowerCase())
    return same ? same.id : saveReport({ name, gridId, config }).id
  }
  // The file's own report wins over the ready-made one of the same name (case ignored):
  // its settings, description and pin stay, under its spelling
  const fileNames = new Set((s.reports ?? []).flatMap(r => {
    const gridId = Object.hasOwn(gridIds, r.list) ? gridIds[r.list] : undefined
    return gridId ? [`${gridId}:${r.name.trim().toLowerCase()}`] : []
  }))
  order.forEach((key, i) => {
    const gridId = Object.hasOwn(gridIds, key) ? gridIds[key] : undefined
    if (!gridId) return
    for (const r of suggestedFor(gridId, i === 0)) {
      if (fileNames.has(`${gridId}:${r.name.trim().toLowerCase()}`)) continue
      try { save(gridId, r.name, r.config) } catch { /* a list this doesn't fit: skip quietly */ }
    }
  })
  for (const r of s.reports ?? []) {
    // Updates can add a list whose report also reads existing lists. Those
    // IDs are available to the report but only new lists receive reports here.
    if (!order.includes(r.list)) continue
    const gridId = Object.hasOwn(gridIds, r.list) ? gridIds[r.list] : undefined
    if (!gridId) continue // that list wasn't added
    if (updating && missingReportList(r.config, key => Object.hasOwn(gridIds, key))) {
      warnings.push(`The report "${r.name}" wasn't added because one of its ${word('list', { many: true })} isn't available.`)
      continue
    }
    try {
      const config = resolveColumns(r.config, columnsOf(gridId), gridId, gridIds) as Record<string, unknown>
      const id = save(gridId, r.name, { ...config, ...(r.description ? { about: r.description } : {}) })
      if (pin && r.pinned) pinned.push(id)
    } catch (err) {
      warnings.push(`The report "${r.name}" wasn't added. ${err instanceof ReportError ? err.message : "Its settings aren't valid."}`)
    }
  }
  if (pinned.length) pinReports(pinned)
  return warnings
}

/** Adds reports to the dashboard (settings `dashboard_reports`, a list of ids), after any already there */
function pinReports(ids: number[]): void {
  const db = getDb()
  const raw = (db.prepare("SELECT value FROM settings WHERE key = 'dashboard_reports'").get() as { value: string } | undefined)?.value
  let now: number[] = []
  try {
    const v = raw ? JSON.parse(raw) as unknown : []
    if (Array.isArray(v)) now = v.filter((x): x is number => Number.isInteger(x) && x > 0)
  } catch { /* unreadable: start again */ }
  const next = [...now, ...ids.filter(id => !now.includes(id))]
  db.prepare("INSERT INTO settings (key, value) VALUES ('dashboard_reports', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(next))
}
