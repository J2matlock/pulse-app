/**
 * What depends on a column (audit 2026-10, items 1.8 / D-25 / L-10).
 *
 * Rules, other columns, appointment series, the list's sort, saved views,
 * filters, reports and forms point at columns by id inside JSON. Deleting the
 * column quietly breaks them, so the delete dialog lists them first.
 */
import { workedOutInputs } from './worked-out'
import { getDb } from './database'
import { word } from './vocab'
import { NOT_TRASHED_ROW, liveGrid } from '../shared/liveRecords'
import { FORM_CLEAR_PREFIX, FORM_MOVE_PREFIX } from '../shared/forms'
import { placeholderKeys, placeholderRef, placeholderScope, type PlaceholderRef, type PlaceholderScope } from './placeholders'
import { tableNamesColumn } from './rename-follow'

/** Keys that hold a column id but don't end in "columnId" */
const EXTRA_REF_KEYS = new Set(['fromcolumnmonth'])

function isRefKey(key: string): boolean {
  const k = key.toLowerCase().replace(/_/g, '')
  return k.endsWith('columnid') || EXTRA_REF_KEYS.has(k)
}

/** A list of column ids: a form's emptying `columnIds` */
function isRefListKey(key: string): boolean {
  return key.toLowerCase().replace(/_/g, '').endsWith('columnids')
}

/** Whether a JSON value mentions this column id under a column-id key, at any depth. */
export function jsonRefersToColumn(raw: string | null | undefined, columnId: number): boolean {
  if (!raw) return false
  let v: unknown
  try { v = JSON.parse(raw) } catch { return false }
  // Reports name fields "col:12" (or "col:12:month"), or "lnk:7:12" (column 12 through link column 7)
  const field = new RegExp(`^(col|lnk:\\d+):${columnId}(:|$)`)
  const walk = (x: unknown): boolean => {
    if (typeof x === 'string') return field.test(x)
    if (Array.isArray(x)) return x.some(walk)
    if (!x || typeof x !== 'object') return false
    for (const [k, val] of Object.entries(x as Record<string, unknown>)) {
      if (isRefKey(k) && (val === columnId || val === String(columnId))) return true
      if (isRefListKey(k) && Array.isArray(val) && val.some(v => v === columnId || v === String(columnId))) return true
      if (walk(val)) return true
    }
    return false
  }
  return walk(v)
}

const quote = (s: string) => `"${s}"`

/**
 * Plain descriptions of everything that uses this column, for the delete
 * dialog: 'Deadline rule "Within 30 days"', 'Form "Intake"'… Empty when
 * nothing does.
 */
export function columnDependents(columnId: number): string[] {
  const db = getDb()
  const col = db.prepare('SELECT id, grid_id, name FROM columns WHERE id = ?').get(columnId) as { id: number; grid_id: number; name: string } | undefined
  if (!col) return []
  const out: string[] = []

  const rules = db.prepare('SELECT name, rule_config, rule_condition FROM alert_rules ORDER BY name').all() as
    Array<{ name: string; rule_config: string | null; rule_condition: string | null }>
  for (const r of rules) {
    if (jsonRefersToColumn(r.rule_config, columnId) || jsonRefersToColumn(r.rule_condition, columnId)) out.push(`Deadline rule ${quote(r.name)}`)
  }

  const others = db.prepare('SELECT id, name, config, conditional_format FROM columns WHERE grid_id = ? AND id != ? ORDER BY position').all(col.grid_id, columnId) as
    Array<{ id: number; name: string; config: string | null; conditional_format: string | null }>
  // Calculations here and summaries on linked lists read it too (a formula names columns as [#id])
  const workedOut = db.prepare("SELECT id, grid_id, name, column_type, config FROM columns WHERE column_type IN ('summary', 'formula') AND id != ? ORDER BY grid_id, position").all(columnId) as
    Array<{ id: number; grid_id: number; name: string; column_type: string; config: string | null }>
  const listName = (gridId: number) => (db.prepare('SELECT name FROM grids WHERE id = ?').get(gridId) as { name: string } | undefined)?.name ?? ''
  const usedByWorkedOut = new Set<number>()
  for (const w of workedOut) {
    if (!workedOutInputs(w).includes(columnId)) continue
    usedByWorkedOut.add(w.id)
    out.push(w.grid_id === col.grid_id
      ? `Column ${quote(w.name)} (it's worked out from this column)`
      : `Column ${quote(w.name)} on ${quote(listName(w.grid_id))} (it sums up this column)`)
  }
  for (const c of others) {
    if (usedByWorkedOut.has(c.id)) continue
    if (jsonRefersToColumn(c.config, columnId)) out.push(`Column ${quote(c.name)} (its settings use this column)`)
    else if (jsonRefersToColumn(c.conditional_format, columnId)) out.push(`Format rules on column ${quote(c.name)}`)
  }

  // Cells people can see: a record in the Trash isn't counted (Q-084)
  const formatted = (db.prepare(`SELECT cf.rules FROM cell_formats cf JOIN rows r ON r.id = cf.row_id
    WHERE r.grid_id = ? AND ${NOT_TRASHED_ROW} AND cf.column_id != ?`).all(col.grid_id, columnId) as Array<{ rules: string }>)
    .filter(f => jsonRefersToColumn(f.rules, columnId)).length
  if (formatted > 0) out.push(`Format rules on ${formatted} cell${formatted === 1 ? '' : 's'}`)

  const series = (db.prepare('SELECT rule FROM appointment_series').all() as Array<{ rule: string }>)
    .filter(s => jsonRefersToColumn(s.rule, columnId)).length
  if (series > 0) out.push(`${series} repeating ${word('appointment', { count: series })} that end on this date`)

  const grid = db.prepare('SELECT sort_config FROM grids WHERE id = ?').get(col.grid_id) as { sort_config: string | null } | undefined
  if (jsonRefersToColumn(grid?.sort_config, columnId)) out.push(`The ${word('list', {}, col.grid_id)}'s sort order`)

  const named = (sql: string, label: string, field = 'config') => {
    for (const r of db.prepare(sql).all(col.grid_id) as Array<Record<string, string>>) {
      if (jsonRefersToColumn(r[field], columnId)) out.push(`${label} ${quote(r.name ?? '')}`)
    }
  }
  named('SELECT name, config FROM saved_views WHERE grid_id = ? ORDER BY name', 'Saved view')
  named('SELECT name, filter_config FROM saved_filters WHERE grid_id = ? ORDER BY name', 'Saved filter', 'filter_config')

  // Reports and forms on any list: another list's report reads it through a link, another
  // list's form carries an answer into it ("also take it off Balance due") or empties it
  const onList = (gridId: number | null) => gridId !== null && gridId !== col.grid_id ? ` on ${quote(listName(gridId))}` : ''
  for (const r of db.prepare('SELECT name, grid_id, config FROM report_definitions ORDER BY name').all() as Array<{ name: string; grid_id: number | null; config: string | null }>) {
    if (jsonRefersToColumn(r.config, columnId)) out.push(`Report ${quote(r.name)}${onList(r.grid_id)}`)
  }
  const forms = db.prepare('SELECT id, name, grid_id, fields FROM forms ORDER BY name').all() as Array<{ id: number; name: string; grid_id: number; fields: string | null }>
  const formSettings = db.prepare('SELECT key, value FROM settings WHERE substr(key, 1, ?) = ? OR substr(key, 1, ?) = ?')
    .all(FORM_CLEAR_PREFIX.length, FORM_CLEAR_PREFIX, FORM_MOVE_PREFIX.length, FORM_MOVE_PREFIX) as Array<{ key: string; value: string | null }>
  const formsBySetting = new Set(formSettings.filter(st => jsonRefersToColumn(st.value, columnId))
    .map(st => Number(st.key.slice(st.key.startsWith(FORM_CLEAR_PREFIX) ? FORM_CLEAR_PREFIX.length : FORM_MOVE_PREFIX.length))))
  for (const f of forms) {
    if (jsonRefersToColumn(f.fields, columnId) || formsBySetting.has(f.id)) out.push(`Form ${quote(f.name)}${onList(f.grid_id)}`)
  }

  for (const name of lettersUsingColumn(col)) out.push(`Letter ${quote(name)}`)
  return out
}

/** Whether a placeholder, filled in for some list, reads this column */
function refReads(ref: PlaceholderRef | undefined, columnId: number): boolean {
  if (!ref) return false
  switch (ref.kind) {
    case 'column': case 'linked': return ref.columnId === columnId
    case 'if': return refReads(ref.inner, columnId)
    default: return false
  }
}

/**
 * Letters with a placeholder that reads the column: {{field:…}} and the like on a letter
 * for its own list, {{linked:Label.Column}} on a letter for a list linked to it, and a
 * {{table: …}} that names it (shown, picked by, totalled, or a line under the table).
 */
function lettersUsingColumn(column: { id: number; grid_id: number; name: string }): string[] {
  const { id: columnId, grid_id: gridId } = column
  const db = getDb()
  const letters = db.prepare('SELECT name, content FROM letter_templates ORDER BY name').all() as Array<{ name: string; content: string | null }>
  if (letters.length === 0) return []
  const lists = db.prepare(`SELECT id FROM grids g WHERE ${liveGrid('g')}`).all() as Array<{ id: number }>
  const scopes = new Map<number, PlaceholderScope>()
  const scope = (id: number) => { let sc = scopes.get(id); if (!sc) { sc = placeholderScope(id); scopes.set(id, sc) } return sc }
  const out: string[] = []
  for (const l of letters) {
    const keys = placeholderKeys(l.content ?? '')
    const reads = keys.some(key => lists.some(list => {
      const ref = placeholderRef(key, scope(list.id))
      // A column placeholder means this column only on a letter for its own list
      if (ref?.kind === 'column' || (ref?.kind === 'if' && ref.inner.kind === 'column')) return list.id === gridId && refReads(ref, columnId)
      // A table names columns by name; read as a rename of this column would read it
      if (ref?.kind === 'table') return tableNamesColumn(ref, list.id, { id: columnId, gridId, name: column.name })
      return refReads(ref, columnId)
    }))
    if (reads) out.push(l.name)
  }
  return out
}
