/**
 * Report builder (generalization W10 §6.2). The source rows come from fixed,
 * parameterized queries (the list's one grid query, notes, appointments,
 * or the deadline engine); filters, date ranges, grouping and values are
 * then worked out here over a whitelist of fields. No text from a report
 * ever goes into SQL.
 */
import { getDb, buildGridQuery } from './database'
import { gridWorkedOut } from './worked-out'
import { actsAs } from '../shared/workedOut'
import { loadDeadlines, type DeadlineItem } from './deadlines'
import { listActivityTypes } from './activity-types'
import { listMeasures } from './measures'
import { stageDurations } from './stages'
import { featureOn, word } from './vocab'
import { holdsOne, linkColumnSpecs, linkValueText, type LinkColumnSpec } from '../shared/links'
import { tagText } from '../shared/tagValue'
import { getLinkType } from './links'
import { fileCountColumnIds } from '../shared/attachments'
import { stageColumnOf, columnOptionLabels } from '../shared/stages'
import { labelFor } from '../shared/activityTypes'
import { localDateString, yearStartMonth, YEAR_START_KEY } from '../shared/dates'
import { toYmd } from '../shared/ymd'
import { minutesBetween } from '../shared/appointments'
import type { Column, GridRow } from '../shared/types'
import type { ApptStatus } from '../shared/appointments'
import { isUsedUp, type DeadlineState } from '../shared/deadlineEngine'
import { unhandledCase } from '../shared/assertNever'
import {
  DEADLINE_STATE_ORDER, REPORT_LIMITS, bucketDate, rangeGroupLabel, rangeGroupLabels, orderStateLabels, parseThresholds, thresholdLabel, isFilterActive, isNoValue, noValueLabel, matchReportFilter, passesFilters, presetRange, rangeDays, reportConfigSchema, reportListNames, toNumber, valueKey, valueLabel,
  type ReportCell, type ReportColumn, type ReportConfig, type ReportField, type ReportFieldKind, type ReportLinkNote, type ReportResult, type ReportSource, type SavedReport,
} from '../shared/reports'
import { LIVE_GRID, liveGrid } from '../shared/liveRecords'

/** A problem the person can fix; the message is shown as is. */
export class ReportError extends Error {}

const APPT_STATUS_LABELS = { scheduled: 'Scheduled', done: 'Done', cancelled: 'Cancelled', no_show: 'No-show' } satisfies Record<ApptStatus, string>
/** The engine's own words for a state: used when a rule has no colour label for it */
const DEADLINE_STATE_LABELS = { none: 'Nothing due', ok: 'On track', soon: 'Coming up', due: 'Due', overdue: 'Overdue', paused: 'Paused', done: 'Done' } satisfies Record<DeadlineState, string>
/** A stored value's label; one this version doesn't know shows as stored */
const labelOf = (labels: Record<string, string | undefined>, key: string): string => labels[key] ?? key
/** The hidden field a saved filter on the engine's old words ("On track") is matched against */
const ENGINE_STATE_FIELD = 'dl:engine_state'

/**
 * A deadline's state as the grid and the dashboard show it (persona study R7):
 * the label of the rule's colour it's in ("Urgent", "Due soon"), else the
 * engine's word. Late is "Overdue" unless the rule has its own label for late,
 * and a used-up quota is "Overdue" whatever its end date, like the dashboard.
 */
function deadlineStateLabel(d: Pick<DeadlineItem, 'state' | 'daysUntil'>, thresholds: Array<{ daysBefore: number; label: string }>): string {
  switch (d.state) {
    case 'ok': case 'soon': case 'due': case 'overdue': {
      if (isUsedUp(d) || d.daysUntil === null) return DEADLINE_STATE_LABELS.overdue
      const late = d.daysUntil < 0
      const own = thresholdLabel(d.daysUntil, late ? thresholds.filter(t => t.daysBefore < 0) : thresholds)
      return own ?? (late ? DEADLINE_STATE_LABELS.overdue : DEADLINE_STATE_LABELS[d.state])
    }
    case 'none': case 'paused': case 'done': return DEADLINE_STATE_LABELS[d.state]
    default:
      // A state from a newer version shows as stored
      unhandledCase(d.state)
      return labelOf(DEADLINE_STATE_LABELS, String(d.state))
  }
}

/** The colour labels of the rules on this list's deadline columns */
function ruleStateLabels(cols: Column[]): string[] {
  const ids = cols.filter(isDeadlineColumn).flatMap(c => {
    try { const id = (JSON.parse(c.config || '{}') as { alert_rule_id?: unknown }).alert_rule_id; return Number.isInteger(id) ? [id as number] : [] } catch { return [] }
  })
  if (ids.length === 0) return []
  const rows = getDb().prepare(`SELECT thresholds FROM alert_rules WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) as Array<{ thresholds: string | null }>
  return rows.flatMap(r => parseThresholds(r.thresholds).map(t => t.label))
}

/** Every state a deadline on this list can be in, most urgent first */
function stateOptions(cols: Column[]): string[] {
  return orderStateLabels([...DEADLINE_STATE_ORDER.filter(l => Object.values(DEADLINE_STATE_LABELS).includes(l)), ...ruleStateLabels(cols)])
}

/** Columns a report can read; read-only types Pulse works out in the window aren't stored, except age */
const SKIP_TYPES = new Set(['calculated_days'])

function columnKind(c: Column): ReportFieldKind {
  // A summary or calculation is shown, filtered, grouped and totalled as what it works out to
  switch (actsAs(c)) {
    case 'number': case 'auto_number': case 'file_count': case 'age_from_dob': return 'number'
    case 'currency': return 'currency'
    case 'date': case 'deadline': return 'date'
    default: return 'text'
  }
}

function gridColumns(gridId: number): Column[] {
  return getDb().prepare('SELECT * FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Column[]
}

/** A column's fixed choices, for pick-lists and grouping order */
function columnOptions(c: Column): string[] | undefined {
  if (c.column_type === 'checkbox') return ['Yes', 'No']
  if (c.column_type === 'dropdown' || c.column_type === 'status') {
    const opts = columnOptionLabels(c)
    return opts.length ? opts : undefined
  }
  return undefined
}

/** The lists a report covers besides its own, as far as they're still there (a deadlines report only) */
export function otherReportLists(gridId: number, config: Pick<ReportConfig, 'source' | 'lists'>): number[] {
  if (config.source !== 'deadlines' || !config.lists?.length) return []
  const live = getDb().prepare(`SELECT 1 FROM grids WHERE id = ? AND ${liveGrid('')}`)
  return [...new Set(config.lists)].filter(id => id !== gridId && !!live.get(id))
}

/** The names of the lists a report covers, its own first: "Jobs", "Jobs, Estimates and Invoices" */
export function reportListName(gridId: number, config: Pick<ReportConfig, 'source' | 'lists'>): string {
  const name = getDb().prepare('SELECT name FROM grids WHERE id = ?')
  return reportListNames([gridId, ...otherReportLists(gridId, config)].map(id => (name.get(id) as { name: string } | undefined)?.name ?? ''))
}

/**
 * A link column's other end, when a report can show its columns: the link
 * gives at most one record per line (a job's customer), and the list at the
 * other end is in use. Otherwise why not, in words, for the builder.
 */
function linkedList(c: Column, gridId: number): { spec: LinkColumnSpec; otherGridId: number; otherName: string } | { why: string; otherName: string } | null {
  const spec = linkColumnSpecs([c])[0]
  const type = spec ? getLinkType(spec.typeId) : undefined
  if (!spec || !type) return null
  const otherGridId = spec.direction === 'forward' ? type.to_grid_id : type.from_grid_id
  const other = getDb().prepare(`SELECT name FROM grids WHERE id = ? AND ${liveGrid('')}`).get(otherGridId) as { name: string } | undefined
  if (!other) return null
  if (!holdsOne(type.cardinality, spec.direction)) {
    return { otherName: other.name, why: `Each ${word('record', {}, gridId)} can have several in "${c.name}", so a line wouldn't know which one to show.` }
  }
  return { spec, otherGridId, otherName: other.name }
}

/** The columns one link away a report can use: `lnk:<link column>:<column on the other list>` */
function linkedFields(gridId: number, cols: Column[]): ReportField[] {
  const out: ReportField[] = []
  for (const c of cols) {
    if (c.column_type !== 'link') continue
    const other = linkedList(c, gridId)
    if (!other || 'why' in other) continue
    for (const oc of gridColumns(other.otherGridId)) {
      // One link away only: the other list's own links aren't followed
      if (SKIP_TYPES.has(oc.column_type) || oc.column_type === 'link') continue
      const options = columnOptions(oc)
      const label = oc.column_type === 'deadline' ? `${oc.name} (last done)` : oc.name
      out.push({ id: `lnk:${c.id}:${oc.id}`, label: `${c.name}: ${label}`, kind: columnKind(oc), group: `Linked ${c.name}`,
        ...(options ? { options } : {}), ...(oc.column_type === 'age_from_dob' ? { hint: 'derived' as const } : {}) })
    }
  }
  return out
}

/** Each link on the list, and whether a report can show its columns (and why not) */
export function reportLinkNotes(gridId: number): ReportLinkNote[] {
  return gridColumns(gridId).flatMap((c): ReportLinkNote[] => {
    if (c.column_type !== 'link') return []
    const other = linkedList(c, gridId)
    if (!other) return []
    return [{ linkColumnId: c.id, linkName: c.name, otherListName: other.otherName, ...('why' in other ? { offered: false, why: other.why } : { offered: true }) }]
  })
}

/**
 * Every field a report on this list and source can use. A deadlines report
 * over several lists (`lists`) has the deadline's own fields, its list and
 * its record's name: the lists' columns differ, so they aren't offered.
 */
export function reportFields(gridId: number, source: ReportSource, lists: number[] = []): ReportField[] {
  if (source === 'deadlines' && lists.length) return multiListDeadlineFields(gridId, lists)
  const cols = gridColumns(gridId).filter(c => !SKIP_TYPES.has(c.column_type))
  const rec = word('record', { cap: true }, gridId)
  const fields: ReportField[] = []
  const typeLabels = () => listActivityTypes(true).filter(t => !t.is_archived).map(t => t.label)
  if (source === 'activities') {
    const act = word('activity', { cap: true }, gridId)
    fields.push(
      { id: 'act:date', label: 'Date', kind: 'date', group: act },
      { id: 'act:type', label: 'Type', kind: 'text', group: act, options: typeLabels() },
      { id: 'act:minutes', label: 'Minutes', kind: 'number', group: act },
      { id: 'act:miles', label: 'Miles', kind: 'number', group: act },
    )
    for (const m of listMeasures().filter(m => !m.archived)) fields.push({ id: `act:m:${m.key}`, label: m.label, kind: m.kind === 'currency' ? 'currency' : 'number', group: act })
  } else if (source === 'appointments') {
    const ap = word('appointment', { cap: true }, gridId)
    fields.push(
      { id: 'appt:date', label: 'Date', kind: 'date', group: ap },
      { id: 'appt:title', label: 'Title', kind: 'text', group: ap },
      { id: 'appt:status', label: 'Status', kind: 'text', group: ap, options: Object.values(APPT_STATUS_LABELS) },
      { id: 'appt:type', label: 'Type', kind: 'text', group: ap, options: typeLabels() },
      { id: 'appt:minutes', label: 'Length (minutes)', kind: 'number', group: ap },
    )
  } else if (source === 'deadlines') {
    fields.push(
      { id: 'dl:rule', label: 'Deadline', kind: 'text', group: 'Deadline', options: cols.filter(isDeadlineColumn).map(c => c.name) },
      { id: 'dl:state', label: 'State', kind: 'text', group: 'Deadline', options: stateOptions(cols) },
      { id: 'dl:due', label: 'Due date', kind: 'date', group: 'Deadline' },
      { id: 'dl:overdue', label: 'Days overdue', kind: 'number', group: 'Deadline', hint: 'derived' },
    )
  }
  const stage = stageColumnOf(cols)
  fields.push({ id: 'rec:created', label: 'Date added', kind: 'date', group: rec })
  if (stage) fields.push({ id: 'rec:stage_days', label: `Days in ${word('stage', {}, gridId)}`, kind: 'number', group: rec, hint: 'derived' })
  for (const c of cols) {
    const options = columnOptions(c)
    const hint = c.id === stage?.id ? 'stage' as const : c.is_name_column ? 'name' as const : c.column_type === 'age_from_dob' ? 'derived' as const : undefined
    // A Deadline column stores the day it was last done, not when it's due (Decision E1)
    const label = c.column_type === 'deadline' ? `${c.name} (last done)` : c.name
    fields.push({ id: `col:${c.id}`, label, kind: columnKind(c), group: rec, ...(options ? { options } : {}), ...(hint ? { hint } : {}) })
  }
  return [...fields, ...linkedFields(gridId, cols)]
}

/** The fields of a deadlines report over this list and `lists` */
function multiListDeadlineFields(gridId: number, lists: number[]): ReportField[] {
  const ids = [gridId, ...lists]
  const all = ids.flatMap(id => gridColumns(id))
  const names = ids.map(id => (getDb().prepare('SELECT name FROM grids WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? '').filter(Boolean)
  return [
    { id: 'dl:list', label: word('list', { cap: true }, gridId), kind: 'text', group: 'Deadline', options: names },
    { id: 'dl:record', label: word('record', { cap: true }, gridId), kind: 'text', group: 'Deadline', hint: 'name' },
    { id: 'dl:rule', label: 'Deadline', kind: 'text', group: 'Deadline', options: [...new Set(all.filter(isDeadlineColumn).map(c => c.name))] },
    { id: 'dl:state', label: 'State', kind: 'text', group: 'Deadline', options: stateOptions(all) },
    { id: 'dl:due', label: 'Due date', kind: 'date', group: 'Deadline' },
    { id: 'dl:overdue', label: 'Days overdue', kind: 'number', group: 'Deadline', hint: 'derived' },
  ]
}

/** A column that carries a deadline (its own type, or a date with a rule) */
function isDeadlineColumn(c: Column): boolean {
  if (c.column_type === 'deadline') return true
  if ((c.column_type !== 'date' && c.column_type !== 'summary') || !c.config) return false
  // The rule is set by id (column menu, Add column); a name alone is stale once the rule is removed
  try { return !!(JSON.parse(c.config) as { alert_rule_id?: number }).alert_rule_id } catch { return false }
}

/** What each line of a report is, in the list's words: "Jobs", "Notes", "Deadlines" */
export function sourceWord(source: ReportSource, gridId: number): string {
  switch (source) {
    case 'records': return word('record', { many: true, cap: true }, gridId)
    case 'activities': return word('activity', { many: true, cap: true }, gridId)
    case 'appointments': return word('appointment', { many: true, cap: true }, gridId)
    case 'deadlines': return 'Deadlines'
    default:
      unhandledCase(source)
      return 'Deadlines'
  }
}

/** One line of a report, in the list's words: "Job", "Note", "Deadline" */
export function sourceWordOne(source: ReportSource, gridId: number): string {
  switch (source) {
    case 'records': return word('record', { cap: true }, gridId)
    case 'activities': return word('activity', { cap: true }, gridId)
    case 'appointments': return word('appointment', { cap: true }, gridId)
    case 'deadlines': return 'Deadline'
    default:
      unhandledCase(source)
      return 'Deadline'
  }
}

/** Check a config and every field it names against the list */
export function validateReportConfig(gridId: number, input: unknown): { config: ReportConfig; fields: ReportField[] } {
  const parsed = reportConfigSchema.safeParse(input)
  if (!parsed.success) throw new ReportError("That report's settings aren't valid.")
  const config = parsed.data
  // Other lists only for deadlines; one that's gone since is left out, never an error for a saved report
  const lists = otherReportLists(gridId, config)
  if (config.lists) { if (lists.length) config.lists = lists; else delete config.lists }
  if (config.match === 'all') delete config.match
  if (config.anyOf && config.anyOf.length === 0) delete config.anyOf
  const fields = reportFields(gridId, config.source, lists)
  const byId = new Map(fields.map(f => [f.id, f]))
  const need = (id: string | undefined, what: string) => {
    if (id === undefined) return
    if (!byId.has(id)) throw new ReportError(`The ${what} in this report is no longer on the ${word('list', {}, gridId)}. Choose another.`)
  }
  config.filters.forEach(f => need(f.field, 'filter field'))
  config.anyOf?.forEach(f => need(f.field, 'filter field'))
  config.groupBy.forEach(g => need(g.field, 'grouping'))
  config.columns?.forEach(c => need(c, 'column'))
  if (config.dateRange) {
    need(config.dateRange.field, 'date range field')
    if (byId.get(config.dateRange.field)!.kind !== 'date') throw new ReportError('The date range needs a date column.')
  }
  for (const v of config.values) {
    if (v.fn === 'count') continue
    need(v.field, 'value field')
    if (!v.field) throw new ReportError('Choose what to add up.')
    const kind = byId.get(v.field)!.kind
    if (kind !== 'number' && kind !== 'currency') throw new ReportError(`"${byId.get(v.field)!.label}" isn't a number, so it can't be added up.`)
  }
  for (const g of config.groupBy) if (g.bucket && byId.get(g.field)!.kind !== 'date') throw new ReportError('Only dates can be grouped by day, week, month, quarter or year.')
  for (const g of config.groupBy) {
    const kind = byId.get(g.field)!.kind
    if (g.ranges && kind !== 'number' && kind !== 'currency') throw new ReportError('Only numbers can be split into ranges.')
  }
  return { config, fields }
}

type Item = { rowId: number; own: Record<string, ReportCell> }

/** A column's value on one record, as a report reads it: links as names, ticks as Yes/No, ages worked out, numbers as numbers */
function cellValue(c: Column, r: GridRow, today: string): ReportCell {
  const raw = (r as unknown as Record<string, unknown>)[`col_${c.id}`]
  switch (c.column_type) {
    case 'link': return linkValueText(raw as string | null) || null
    case 'tag': return tagText(raw as string | null) || null
    case 'checkbox': return raw === 'true' || raw === '1' ? 'Yes' : 'No'
    case 'age_from_dob': {
      let src: number | undefined
      try { src = (JSON.parse(c.config || '{}') as { source_column_id?: number }).source_column_id } catch { src = undefined }
      return src ? ageFrom((r as unknown as Record<string, unknown>)[`col_${src}`] as string | null, today) : null
    }
    default: {
      if (raw === null || raw === undefined || raw === '') return null
      if (columnKind(c) === 'number' || columnKind(c) === 'currency') return toNumber(raw as ReportCell) ?? String(raw)
      return String(raw)
    }
  }
}

function ageFrom(dob: string | null, today: string): number | null {
  const m = dob ? /^(\d{4})-(\d{2})-(\d{2})/.exec(dob) : null
  if (!m || !toYmd(dob)) return null
  const [ty, tm, td] = today.split('-').map(Number) as [number, number, number]
  let age = ty - Number(m[1])
  if (tm < Number(m[2]) || (tm === Number(m[2]) && td < Number(m[3]))) age--
  return age >= 0 ? age : null
}

/** Run a report; throws ReportError for problems the person can fix */
/**
 * What of a report belongs to a feature that is switched off now: record
 * appointments, or the minutes or miles on notes. Null when nothing does.
 * Saving such a report still works (a template may turn the feature on).
 */
function switchedOffPart(config: ReportConfig, gridId: number): string | null {
  if (config.source === 'appointments' && !featureOn('appointments')) return word('appointment', { many: true }, gridId)
  if (config.source !== 'activities') return null
  const used = new Set<string>([
    ...config.filters.map(f => f.field), ...(config.anyOf ?? []).map(f => f.field), ...config.groupBy.map(g => g.field), ...(config.columns ?? []),
    ...config.values.flatMap(v => v.field ? [v.field] : []), ...(config.dateRange ? [config.dateRange.field] : []), ...(config.sort ? [config.sort.field] : []),
  ])
  const notes = word('activity', { many: true }, gridId)
  if (used.has('act:minutes') && !featureOn('timeTracking')) return `the time on ${notes}`
  if (used.has('act:miles') && !featureOn('mileage')) return `the miles on ${notes}`
  return null
}

export function runReport(gridId: number, input: unknown, now = new Date()): ReportResult {
  const started = Date.now()
  const tick = () => { if (Date.now() - started > REPORT_LIMITS.timeoutMs) throw new ReportError('This report is taking too long. Add a filter or a shorter date range.') }
  const db = getDb()
  if (!db.prepare(`SELECT 1 FROM grids WHERE id = ? AND ${liveGrid('')}`).get(gridId)) throw new ReportError(`That ${word('list')} is no longer available.`)
  const { config, fields } = validateReportConfig(gridId, input)
  // A pinned report doesn't keep showing what a switched-off feature recorded
  const off = switchedOffPart(config, gridId)
  if (off) throw new ReportError(`This report uses ${off}, turned off in Settings → Words & features.`)
  const byId = new Map(fields.map(f => [f.id, f]))
  const today = localDateString(now)
  let truncated: string | null = null
  // Week groups start on the day chosen in Settings, like the calendar and the dashboard
  const weekStart = (db.prepare("SELECT value FROM settings WHERE key = 'week_start'").get() as { value: string } | undefined)?.value === 'monday' ? 'monday' : 'sunday'
  // Years and quarters (groups and "this year" ranges) are the workspace's own (Settings → "Our year starts in")
  const yearStart = reportYearStart()

  // ── Records: the list's one grid query ──
  const cols = gridColumns(gridId)
  const colById = new Map(cols.map(c => [c.id, c]))
  const gridRows = db.prepare(buildGridQuery(cols.map(c => c.id), config.includeArchived === true, linkColumnSpecs(cols), fileCountColumnIds(cols), gridWorkedOut(db, cols, gridId, today))).all(gridId) as GridRow[]
  const recordById = new Map(gridRows.map(r => [r.row_id, r]))
  const needsCreated = [...byId.keys()].includes('rec:created')
  const created = new Map<number, string>()
  if (needsCreated) {
    for (const r of db.prepare("SELECT id, date(created_at, 'localtime') AS d FROM rows WHERE grid_id = ?").all(gridId) as Array<{ id: number; d: string }>) created.set(r.id, r.d)
  }
  const usedFields = new Set<string>([
    ...config.filters.map(f => f.field), ...(config.anyOf ?? []).map(f => f.field), ...config.groupBy.map(g => g.field), ...(config.columns ?? []),
    ...config.values.map(v => v.field).filter((f): f is string => !!f), ...(config.dateRange ? [config.dateRange.field] : []),
  ])
  let stageDays: Record<number, { current: { days: number } }> = {}
  const stageCol = stageColumnOf(cols)
  if (usedFields.has('rec:stage_days') && stageCol) stageDays = stageDurations(gridId, stageCol.id, undefined, now)

  // Columns one link away ("lnk:<link column>:<column>"): each line's linked record, read once per link
  const linked = new Map<number, { other: Map<number, number>; rows: Map<number, GridRow>; cols: Map<number, Column> } | null>()
  const linkedFor = (linkColumnId: number) => {
    if (linked.has(linkColumnId)) return linked.get(linkColumnId)!
    const c = colById.get(linkColumnId)
    const target = c ? linkedList(c, gridId) : null
    let entry: { other: Map<number, number>; rows: Map<number, GridRow>; cols: Map<number, Column> } | null = null
    if (target && !('why' in target)) {
      const otherCols = gridColumns(target.otherGridId)
      // A linked record that's archived still is the one linked; one in the Trash isn't.
      // Its summaries and calculations are worked out the way its own list shows them
      const rows = db.prepare(buildGridQuery(otherCols.map(x => x.id), true, linkColumnSpecs(otherCols), fileCountColumnIds(otherCols), gridWorkedOut(db, otherCols, target.otherGridId, today))).all(target.otherGridId) as GridRow[]
      const [mine, theirs] = target.spec.direction === 'forward' ? ['from_row_id', 'to_row_id'] : ['to_row_id', 'from_row_id']
      const pairs = db.prepare(`SELECT ${mine} AS mine, ${theirs} AS theirs FROM record_links WHERE link_type_id = ? ORDER BY id`).all(target.spec.typeId) as Array<{ mine: number; theirs: number }>
      const other = new Map<number, number>()
      for (const p of pairs) if (!other.has(p.mine)) other.set(p.mine, p.theirs)
      entry = { other, rows: new Map(rows.map(r => [r.row_id, r])), cols: new Map(otherCols.map(x => [x.id, x])) }
    }
    linked.set(linkColumnId, entry)
    return entry
  }

  const recordValue = (rowId: number, field: string): ReportCell => {
    const r = recordById.get(rowId)
    if (!r) return null
    if (field === 'rec:created') return created.get(rowId) ?? null
    if (field === 'rec:stage_days') return stageDays[rowId]?.current.days ?? null
    if (field.startsWith('lnk:')) {
      const [, linkId, colId] = field.split(':').map(Number) as [number, number, number]
      const l = linkedFor(linkId)
      const otherRow = l ? l.rows.get(l.other.get(rowId) ?? 0) : undefined
      const oc = l?.cols.get(colId)
      return otherRow && oc ? cellValue(oc, otherRow, today) : null
    }
    const c = colById.get(Number(field.slice(4)))
    return c ? cellValue(c, r, today) : null
  }

  // ── Filters and date range ──
  let range: { from?: string; to?: string } | null = null
  if (config.dateRange) range = config.dateRange.preset ? presetRange(config.dateRange.preset, now, rangeDays(config.dateRange), yearStart) : { from: config.dateRange.from, to: config.dateRange.to }
  // Notes and appointments are capped: a date range on their own date narrows the query itself,
  // and past the cap the latest are kept, so "this month" isn't lost behind years of old ones (F-021)
  const sqlRange = (field: string, expr: string): { where: string; params: Array<string | null> } => {
    if (!range || config.dateRange?.field !== field) return { where: '', params: [] }
    return { where: ` AND (? IS NULL OR ${expr} >= ?) AND (? IS NULL OR ${expr} <= ?)`, params: [range.from ?? null, range.from ?? null, range.to ?? null, range.to ?? null] }
  }

  // ── Source items ──
  const cap = REPORT_LIMITS.sourceRows
  const rowIds = gridRows.map(r => r.row_id)
  let items: Item[] = []
  const inRows = (sql: string) => `WITH rs(id) AS (SELECT value FROM json_each(?)) ${sql}`
  if (config.source === 'records') {
    items = gridRows.slice(0, cap).map(r => ({ rowId: r.row_id, own: {} }))
    if (gridRows.length > cap) truncated = `Only the first ${cap.toLocaleString('en-US')} were counted.`
  } else if (config.source === 'activities') {
    const types = listActivityTypes(true)
    const measures = listMeasures()
    const r = sqlRange('act:date', "date(cl.occurred_at, 'localtime')")
    const notes = db.prepare(inRows(`SELECT cl.row_id, date(cl.occurred_at, 'localtime') AS d, cl.log_type, cl.minutes, cl.miles, cl.extra_measures
      FROM case_log cl JOIN rs ON rs.id = cl.row_id WHERE cl.voided_at IS NULL AND cl.log_type != 'system'${r.where} ORDER BY cl.occurred_at DESC, cl.id DESC LIMIT ?`))
      .all(JSON.stringify(rowIds), ...r.params, cap + 1) as Array<{ row_id: number; d: string; log_type: string; minutes: number | null; miles: number | null; extra_measures: string | null }>
    if (notes.length > cap) { notes.pop(); truncated = `Only the latest ${cap.toLocaleString('en-US')} were counted.` }
    // Back to oldest first, the order the report lists them in
    notes.reverse()
    items = notes.map(n => {
      let extra: Record<string, unknown> = {}
      try { extra = n.extra_measures ? JSON.parse(n.extra_measures) as Record<string, unknown> : {} } catch { /* unreadable numbers count as none */ }
      const own: Record<string, ReportCell> = { 'act:date': n.d, 'act:type': labelFor(types, n.log_type), 'act:minutes': n.minutes, 'act:miles': n.miles }
      for (const m of measures) own[`act:m:${m.key}`] = toNumber((extra[m.key] ?? null) as ReportCell)
      return { rowId: n.row_id, own }
    })
  } else if (config.source === 'appointments') {
    const types = listActivityTypes(true)
    const r = sqlRange('appt:date', 'substr(a.start_at, 1, 10)')
    const appts = db.prepare(inRows(`SELECT a.row_id, a.title, a.start_at, a.end_at, a.all_day, a.status, a.activity_type_key
      FROM appointments a JOIN rs ON rs.id = a.row_id WHERE 1 = 1${r.where} ORDER BY a.start_at DESC, a.id DESC LIMIT ?`))
      .all(JSON.stringify(rowIds), ...r.params, cap + 1) as Array<{ row_id: number; title: string; start_at: string; end_at: string | null; all_day: number; status: string; activity_type_key: string | null }>
    if (appts.length > cap) { appts.pop(); truncated = `Only the latest ${cap.toLocaleString('en-US')} were counted.` }
    appts.reverse()
    items = appts.map(a => {
      // Clock minutes between the two times, as the calendar shows them: elapsed time
      // would be 60 off on a daylight-saving night (A21a-11)
      const minutes = !a.all_day && a.end_at && a.start_at.length >= 16 && a.end_at.length >= 16
        ? minutesBetween(a.start_at, a.end_at) : null
      return { rowId: a.row_id, own: {
        'appt:date': a.start_at.slice(0, 10), 'appt:title': a.title, 'appt:status': labelOf(APPT_STATUS_LABELS, a.status),
        'appt:type': a.activity_type_key ? labelFor(types, a.activity_type_key) : null, 'appt:minutes': minutes,
      } }
    })
  } else if (config.source === 'deadlines') {
    const others = otherReportLists(gridId, config)
    // Over several lists: every list's deadlines, each list's archived records only when asked for
    const deadlines = loadDeadlines({ gridId: others.length ? undefined : gridId, today, includeDone: true, includePaused: true, includeArchived: config.includeArchived === true })
      .filter(d => d.grid_id === gridId || others.includes(d.grid_id))
    if (deadlines.length > cap) { deadlines.length = cap; truncated = `Only the first ${cap.toLocaleString('en-US')} were counted.` }
    // Each rule's thresholds read once, not once per record
    const thresholdsOf = new Map<string, ReturnType<typeof parseThresholds>>()
    const thresholds = (raw: string | null) => {
      const k = raw ?? ''
      let t = thresholdsOf.get(k)
      if (!t) { t = parseThresholds(raw); thresholdsOf.set(k, t) }
      return t
    }
    items = deadlines.map(d => ({ rowId: d.row_id, own: {
      ...(others.length ? { 'dl:list': d.grid_name, 'dl:record': d.client_name } : {}),
      'dl:rule': d.column_name, 'dl:state': deadlineStateLabel(d, thresholds(d.alert_thresholds)), [ENGINE_STATE_FIELD]: labelOf(DEADLINE_STATE_LABELS, d.state), 'dl:due': d.due,
      // A used-up quota is overdue with its end still ahead: 0 days late, not negative (F-022)
      'dl:overdue': d.state === 'overdue' && d.daysUntil !== null ? Math.max(0, -d.daysUntil) : 0,
    } }))
  } else {
    // A source added without a branch fails typecheck; validateReportConfig() refuses unknown ones
    unhandledCase(config.source)
  }
  tick()

  const get = (item: Item, field: string): ReportCell => field in item.own ? item.own[field] ?? null : recordValue(item.rowId, field)

  // A filter still waiting for its value doesn't narrow anything yet
  const activeFilters = config.filters.filter(isFilterActive)
  const activeAny = (config.anyOf ?? []).filter(isFilterActive)
  // A report saved before states used the rules' labels may filter on the engine's words
  // ("On track"): a word no rule on this list uses is matched against the engine's state
  const ownLabels = config.source === 'deadlines' ? new Set(ruleStateLabels([...cols, ...otherReportLists(gridId, config).flatMap(gridColumns)])) : new Set<string>()
  const engineWords = new Set<string>(Object.values(DEADLINE_STATE_LABELS))
  // "Overdue" always means every past-due deadline, whatever late colour its rule shows
  // ("Seriously late", "Expired"): the engine's state, never only the label "Overdue"
  const isOverdueWord = (v: string) => v.trim().toLowerCase() === DEADLINE_STATE_LABELS.overdue.toLowerCase()
  const filterField = (f: ReportConfig['filters'][number]) =>
    f.field === 'dl:state' && (isOverdueWord(f.value) || (engineWords.has(f.value.trim()) && !ownLabels.has(f.value.trim()))) ? ENGINE_STATE_FIELD : f.field
  const stillOpen = (item: Item): boolean => {
    if (config.source === 'deadlines') {
      const st = item.own[ENGINE_STATE_FIELD]
      return st !== DEADLINE_STATE_LABELS.done && st !== DEADLINE_STATE_LABELS.paused && st !== DEADLINE_STATE_LABELS.none
    }
    if (config.source === 'appointments') return item.own['appt:status'] === APPT_STATUS_LABELS.scheduled
    return true
  }
  const matched = items.filter((item, i) => {
    if (i % 2000 === 0) tick()
    // All of the filters, or (match "any") one of them; the date range always applies
    const test = (f: ReportConfig['filters'][number]) => matchReportFilter(get(item, filterField(f)), byId.get(f.field)!.kind, f.operator, f.value)
    // ...and, with a second group, at least one of those too
    if (!passesFilters(config.match, activeFilters.map(test), activeAny.map(test))) return false
    if (range && config.dateRange) {
      const d = get(item, config.dateRange.field)
      const day = typeof d === 'string' ? toYmd(d) : null
      if (!day) return false
      // A quota can already be overdue even though its end is months away.
      if (config.dateRange.preset === 'due_n_days' && config.dateRange.field === 'dl:due' && item.own[ENGINE_STATE_FIELD] === DEADLINE_STATE_LABELS.overdue) return true
      if (range.from && day < range.from) return false
      if (range.to && day > range.to) return false
      // "Overdue and the next … days": before today only what is still open is overdue,
      // not a deadline already done or paused, nor an appointment that was kept or cancelled
      if (config.dateRange.preset === 'due_n_days' && day < today && !stillOpen(item)) return false
    }
    return true
  })

  // ── Values ──
  const aggregate = (group: Item[], v: ReportConfig['values'][number]): ReportCell => {
    if (v.fn === 'count') return group.length
    const nums = group.map(it => toNumber(get(it, v.field!))).filter((n): n is number => n !== null)
    if (nums.length === 0) return null
    switch (v.fn) {
      // Keep the same precision as the individual report cells. Rounding a
      // group to cents first makes its subtotals disagree with the full set.
      case 'sum': return Number(nums.reduce((a, b) => a + b, 0).toFixed(8))
      case 'avg': return round(nums.reduce((a, b) => a + b, 0) / nums.length)
      case 'min': return Math.min(...nums)
      case 'max': return Math.max(...nums)
    }
  }
  const valueCols: ReportColumn[] = config.values.map((v, i) => ({
    key: valueKey(i), label: valueLabel(v, fields),
    kind: v.fn === 'count' ? 'number' : byId.get(v.field!)!.kind,
  }))
  const totals: Record<string, ReportCell> = {}
  config.values.forEach((v, i) => { totals[valueKey(i)] = aggregate(matched, v) })

  let columns: ReportColumn[]
  let rows: Array<Record<string, ReportCell>>
  if (config.groupBy.length > 0) {
    const groupCols: ReportColumn[] = config.groupBy.map((g, i) => {
      const f = byId.get(g.field)!
      // A range's label is text ("31 to 60"), shown as it is
      return { key: `g${i}`, label: f.label, kind: g.ranges ? 'text' as const : f.kind, ...(g.bucket && f.kind === 'date' ? { bucket: g.bucket } : {}) }
    })
    const groups = new Map<string, { keys: ReportCell[]; items: Item[] }>()
    for (const item of matched) {
      const keys = config.groupBy.map(g => {
        const v = get(item, g.field)
        if (v === null || v === '') return null
        if (g.ranges) { const n = toNumber(v); return n === null ? null : rangeGroupLabel(n, g.ranges) }
        return g.bucket && typeof v === 'string' ? bucketDate(v, g.bucket, weekStart, yearStart) : v
      })
      const k = JSON.stringify(keys)
      let grp = groups.get(k)
      if (!grp) { grp = { keys, items: [] }; groups.set(k, grp) }
      grp.items.push(item)
    }
    tick()
    columns = [...groupCols, ...(valueCols.length ? valueCols : [{ key: valueKey(0), label: 'How many', kind: 'number' as const }])]
    const values = config.values.length ? config.values : [{ fn: 'count' as const }]
    rows = [...groups.values()].map(g => {
      const row: Record<string, ReportCell> = {}
      g.keys.forEach((k, i) => { row[`g${i}`] = k === null ? noValueLabel(groupCols[i]!.label) : k })
      values.forEach((v, i) => { row[valueKey(i)] = aggregate(g.items, v) })
      return row
    })
    if (!config.values.length) totals[valueKey(0)] = matched.length
    // Choices keep their own order (Estimate requested → … → Done); the rest sort as values
    const orders = config.groupBy.map(g => g.ranges ? rangeGroupLabels(g.ranges) : byId.get(g.field)!.options)
    rows.sort((a, b) => {
      for (const [i, c] of groupCols.entries()) {
        const d = compareIn(orders[i], a[c.key] ?? null, b[c.key] ?? null)
        if (d) return d
      }
      return 0
    })
  } else if (config.columns?.length) {
    // Aggregates have v0, v1… keys. Detail rows keep their field ids. Only
    // surface explicitly requested sums of fields which are actually on view.
    columns = config.columns.map(id => {
      const field = byId.get(id)!
      const sum = config.values.findIndex(v => v.fn === 'sum' && v.field === id)
      return { key: id, label: field.label, kind: field.kind, ...(sum >= 0 ? { sumKey: valueKey(sum) } : {}) }
    })
    rows = matched.map(item => Object.fromEntries(config.columns!.map(id => [id, get(item, id)])))
  } else {
    // No grouping and no columns: one line of values over everything
    columns = valueCols.length ? valueCols : [{ key: valueKey(0), label: 'How many', kind: 'number' }]
    if (!valueCols.length) totals[valueKey(0)] = matched.length
    rows = [{ ...totals }]
  }

  if (config.sort && columns.some(c => c.key === config.sort!.field)) {
    const { field, dir } = config.sort
    rows.sort((a, b) => compare(a[field] ?? null, b[field] ?? null) * (dir === 'desc' ? -1 : 1))
  }
  if (rows.length > REPORT_LIMITS.outputRows) {
    rows = rows.slice(0, REPORT_LIMITS.outputRows)
    // The scan and display limits can both apply. Keep the warning about
    // uncounted items even when we also shortened the preview.
    const shown = `Showing the first ${REPORT_LIMITS.outputRows.toLocaleString('en-US')} lines. Add a filter or group the report to see everything.`
    truncated = truncated ? `${truncated} ${shown}` : shown
  }
  return { columns, rows, totals, matched: matched.length, truncated }
}

function round(n: number): number { return Math.round(n * 100) / 100 }

/** In the order of a field's choices when it has them; values that aren't a choice follow, then blanks */
function compareIn(order: string[] | undefined, a: ReportCell, b: ReportCell): number {
  if (!order) return compare(a, b)
  const blank = isNoValue
  if (blank(a) || blank(b)) return blank(a) === blank(b) ? 0 : blank(a) ? 1 : -1
  const ia = order.indexOf(String(a)), ib = order.indexOf(String(b))
  if (ia === -1 && ib === -1) return compare(a, b)
  if (ia === -1 || ib === -1) return ia === -1 ? 1 : -1
  return ia - ib
}

/** Blanks last; numbers as numbers; text without regard to case */
function compare(a: ReportCell, b: ReportCell): number {
  const blank = isNoValue
  if (blank(a) || blank(b)) return blank(a) === blank(b) ? 0 : blank(a) ? 1 : -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), 'en-US', { numeric: true, sensitivity: 'base' })
}

// ── Saved reports ──

function parseSaved(r: { id: number; name: string; grid_id: number; config: string; created_at: string; updated_at: string }): SavedReport | null {
  try {
    const parsed = reportConfigSchema.safeParse(JSON.parse(r.config))
    return parsed.success ? { ...r, config: parsed.data } : null
  } catch { return null }
}

export function listReports(gridId?: number): SavedReport[] {
  const rows = getDb().prepare(`SELECT r.id, r.name, r.grid_id, r.config, r.created_at, r.updated_at FROM report_definitions r JOIN grids g ON g.id = r.grid_id
    WHERE ${LIVE_GRID} ${gridId ? 'AND r.grid_id = ?' : ''} ORDER BY r.name COLLATE NOCASE`).all(...(gridId ? [gridId] : [])) as Array<Parameters<typeof parseSaved>[0]>
  return rows.map(parseSaved).filter((r): r is SavedReport => r !== null)
}

/** A saved report, while its list is open (not in the Trash), like listReports */
export function getReport(id: number): SavedReport | undefined {
  const r = getDb().prepare(`SELECT r.id, r.name, r.grid_id, r.config, r.created_at, r.updated_at FROM report_definitions r
    JOIN grids g ON g.id = r.grid_id AND ${LIVE_GRID} WHERE r.id = ?`).get(id) as Parameters<typeof parseSaved>[0] | undefined
  return r ? parseSaved(r) ?? undefined : undefined
}

/** The month the workspace's year starts in (Settings → "Our year starts in"); 1 when not chosen */
export function reportYearStart(): number {
  return yearStartMonth((getDb().prepare('SELECT value FROM settings WHERE key = ?').get(YEAR_START_KEY) as { value: string } | undefined)?.value)
}

export function saveReport(input: { id?: number; name: unknown; gridId: number; config: unknown }): SavedReport {
  const name = typeof input.name === 'string' ? input.name.replace(/\s+/g, ' ').trim() : ''
  if (!name) throw new ReportError('Give the report a name.')
  if (name.length > 100) throw new ReportError('Keep the name under 100 characters.')
  const db = getDb()
  if (!db.prepare(`SELECT 1 FROM grids WHERE id = ? AND ${liveGrid('')}`).get(input.gridId)) throw new ReportError(`That ${word('list')} is no longer available.`)
  const { config } = validateReportConfig(input.gridId, input.config)
  const json = JSON.stringify(config)
  if (input.id !== undefined) {
    const changed = db.prepare("UPDATE report_definitions SET name = ?, grid_id = ?, config = ?, updated_at = datetime('now') WHERE id = ?").run(name, input.gridId, json, input.id).changes
    if (!changed) throw new ReportError('That report is no longer available.')
    return getReport(input.id)!
  }
  const id = Number(db.prepare('INSERT INTO report_definitions (name, grid_id, config) VALUES (?, ?, ?)').run(name, input.gridId, json).lastInsertRowid)
  return getReport(id)!
}

export function deleteReport(id: number): void {
  const db = getDb()
  db.transaction(() => {
    if (db.prepare('DELETE FROM report_definitions WHERE id = ?').run(id).changes === 0) throw new ReportError('That report is no longer available.')
    // Take it off the dashboard too
    const pinned = db.prepare("SELECT value FROM settings WHERE key = 'dashboard_reports'").get() as { value: string } | undefined
    if (pinned) {
      let ids: unknown = []
      try { ids = JSON.parse(pinned.value) } catch { /* unreadable: reset */ }
      const next = Array.isArray(ids) ? ids.filter(x => x !== id) : []
      db.prepare("UPDATE settings SET value = ? WHERE key = 'dashboard_reports'").run(JSON.stringify(next))
    }
  })()
}
