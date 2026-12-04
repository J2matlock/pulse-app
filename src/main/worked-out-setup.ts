/**
 * Setting up worked-out columns (summary of linked records, calculated):
 * checking their settings when a column is added or changed, what the editor
 * can choose from, and the plain sentence that says how each is worked out
 * (shown on hover, in the cell menu, and as the header's warning when its
 * recipe is broken). The values themselves come from worked-out.ts.
 */
import { getDb } from './database'
import { word } from './vocab'
import { workedOutCycle, hasRule } from './worked-out'
import {
  summaryConfigSchema, formulaConfigSchema, formulaColumns, formulaInputKind, actsAs, describeSummary, describeFormula,
  summaryConfigOf, formulaConfigOf, type SummaryConfig,
} from '../shared/workedOut'
import { parseFormula, formulaText } from '../shared/formula'
import { columnOptionLabels } from '../shared/stages'
import { liveGrid } from '../shared/liveRecords'
import type { WorkedOutInfo, WorkedOutSource } from '../shared/ipc-contract'

export class WorkedOutError extends Error {}

interface ColRow { id: number; grid_id: number; name: string; column_type: string; config: string | null }
interface LinkRow { id: number; from_grid_id: number; to_grid_id: number; label_forward: string; label_backward: string }

function columnsOf(gridId: number): ColRow[] {
  return getDb().prepare('SELECT id, grid_id, name, column_type, config FROM columns WHERE grid_id = ? ORDER BY position, id').all(gridId) as ColRow[]
}

function parseConfig(raw: string | null | undefined): Record<string, unknown> {
  try {
    const v = JSON.parse(raw || '{}') as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  } catch { return {} }
}

/** Kinds of column a summary can do each thing with */
const WHERE_TYPES = new Set(['dropdown', 'status', 'checkbox'])
/** Columns whose value "the most recent" can show: what people type, or a number Pulse works out */
const LAST_VALUE_TYPES = new Set(['text', 'number', 'currency', 'date', 'dropdown', 'status', 'phone', 'email', 'url', 'address', 'notes', 'auto_number', 'summary', 'formula', 'file_count', 'deadline'])

/**
 * The links from this list, each with the other list's columns: what the
 * summary editor offers.
 */
export function workedOutSources(gridId: number): WorkedOutSource[] {
  const db = getDb()
  const links = db.prepare(`SELECT lt.id, lt.from_grid_id, lt.to_grid_id, lt.label_forward, lt.label_backward FROM link_types lt
    JOIN grids fg ON fg.id = lt.from_grid_id AND ${liveGrid('fg')} JOIN grids tg ON tg.id = lt.to_grid_id AND ${liveGrid('tg')}
    WHERE lt.from_grid_id = ? OR lt.to_grid_id = ? ORDER BY lt.id`).all(gridId, gridId) as LinkRow[]
  const out: WorkedOutSource[] = []
  for (const lt of links) {
    for (const direction of ['forward', 'backward'] as const) {
      if ((direction === 'forward' ? lt.from_grid_id : lt.to_grid_id) !== gridId) continue
      const otherGridId = direction === 'forward' ? lt.to_grid_id : lt.from_grid_id
      const other = db.prepare('SELECT name FROM grids WHERE id = ?').get(otherGridId) as { name: string } | undefined
      out.push({
        linkTypeId: lt.id, direction, label: direction === 'forward' ? lt.label_forward : lt.label_backward,
        otherGridId, otherGridName: other?.name ?? '', records: word('record', { many: true }, otherGridId),
        columns: columnsOf(otherGridId).map(c => ({
          id: c.id, name: c.name, column_type: c.column_type,
          as: formulaInputKind(c) === 'date' ? 'date' : formulaInputKind(c) === 'number' ? (actsAs(c) === 'currency' ? 'currency' : 'number')
            : WHERE_TYPES.has(c.column_type) ? 'choice' : null,
          ...(c.column_type === 'dropdown' || c.column_type === 'status' ? { options: columnOptionLabels(c) } : {}),
          ...(hasRule(c) ? { deadline: true as const } : {}),
        })),
      })
    }
  }
  return out
}

/** A period between this record's own dates: both ends must be date columns of this list */
function checkBetween(gridId: number, within: NonNullable<SummaryConfig['within']>): Pick<NonNullable<SummaryConfig['within']>, 'from_column_id' | 'to_column_id'> {
  if (within.period !== 'between') return {}
  const own = new Map(columnsOf(gridId).map(c => [c.id, c]))
  const end = (id: number | undefined) => {
    if (id === undefined) return undefined
    const c = own.get(id)
    if (!c || c.column_type !== 'date') throw new WorkedOutError(`Choose date columns of this ${word('list', {}, gridId)} for the period.`)
    return c.id
  }
  const from = end(within.from_column_id), to = end(within.to_column_id)
  if (from === undefined && to === undefined) throw new WorkedOutError('Choose the dates the period runs between.')
  return { ...(from !== undefined ? { from_column_id: from } : {}), ...(to !== undefined ? { to_column_id: to } : {}) }
}

/** The record's own notes: kinds this workspace has, and an optional period */
function checkNoteCount(gridId: number, cfg: SummaryConfig): SummaryConfig {
  const known = new Set((getDb().prepare('SELECT key FROM activity_types').all() as Array<{ key: string }>).map(r => r.key))
  const types = [...new Set(cfg.notes?.types ?? [])].filter(k => known.has(k))
  if (types.length === 0) throw new WorkedOutError(`Choose which kinds of ${word('activity', { many: true }, gridId)} count.`)
  const out: SummaryConfig = { notes: { types }, show: 'count' }
  if (cfg.within) {
    out.within = { period: cfg.within.period, ...(cfg.within.days !== undefined ? { days: cfg.within.days } : {}), ...checkBetween(gridId, cfg.within) }
  }
  return out
}

function checkSummary(gridId: number, cfg: SummaryConfig): SummaryConfig {
  const db = getDb()
  if (cfg.notes) return checkNoteCount(gridId, cfg)
  const lt = db.prepare('SELECT id, from_grid_id, to_grid_id, label_forward, label_backward FROM link_types WHERE id = ?').get(cfg.link_type_id ?? 0) as LinkRow | undefined
  if (!lt || (cfg.direction === 'forward' ? lt.from_grid_id : lt.to_grid_id) !== gridId) throw new WorkedOutError(`Choose a link from this ${word('list', {}, gridId)}.`)
  const otherGridId = cfg.direction === 'forward' ? lt.to_grid_id : lt.from_grid_id
  const other = new Map(columnsOf(otherGridId).map(c => [c.id, c]))
  const records = word('record', { many: true }, otherGridId)
  const out: SummaryConfig = { link_type_id: cfg.link_type_id, direction: cfg.direction, show: cfg.show }
  if (cfg.show !== 'count') {
    const vc = cfg.column_id !== undefined ? other.get(cfg.column_id) : undefined
    const kind = vc ? formulaInputKind(vc) : null
    if (!vc) throw new WorkedOutError(`Choose a column of the linked ${records}.`)
    if (cfg.show === 'total' && kind !== 'number') throw new WorkedOutError(`“${vc.name}” isn't a number or money column, so it can't be added up.`)
    if ((cfg.show === 'earliest' || cfg.show === 'latest') && kind !== 'date') throw new WorkedOutError(`“${vc.name}” isn't a date column.`)
    if (cfg.show === 'next_due' && !hasRule(vc)) throw new WorkedOutError(`“${vc.name}” has no deadline rule, so it has no next due date.`)
    if (cfg.show === 'last_value' && !LAST_VALUE_TYPES.has(vc.column_type)) throw new WorkedOutError(`“${vc.name}” can't be shown from another ${word('record', {}, otherGridId)}.`)
    out.column_id = vc.id
    if (cfg.show === 'total' && actsAs(vc) === 'currency') out.money = true
    if (cfg.show === 'last_value') {
      const bc = cfg.by_column_id !== undefined ? other.get(cfg.by_column_id) : undefined
      if (!bc || bc.column_type !== 'date') throw new WorkedOutError('Choose the date that says which is the most recent.')
      out.by_column_id = bc.id
      const as = actsAs(vc)
      // A Deadline column's value is its date
      out.value_as = as === 'number' || as === 'currency' || as === 'date' ? as : as === 'deadline' ? 'date' : 'text'
    }
  }
  const choice = (w: NonNullable<SummaryConfig['where']>) => {
    const wc = other.get(w.column_id)
    if (!wc || !WHERE_TYPES.has(wc.column_type)) throw new WorkedOutError('Only a dropdown, status or checkbox column can choose which ones count.')
    const values = [...new Set(w.values.map(v => v.trim()).filter(Boolean))]
    if (values.length === 0) throw new WorkedOutError('Choose which values count.')
    return { column_id: wc.id, op: w.op, values: wc.column_type === 'checkbox' ? ['true'] : values }
  }
  if (cfg.where) out.where = choice(cfg.where)
  if (cfg.and) out.and = choice(cfg.and)
  if (cfg.within) {
    const dc = cfg.within.column_id !== undefined ? other.get(cfg.within.column_id) : undefined
    if (!dc || dc.column_type !== 'date') throw new WorkedOutError('Choose a date column for the period.')
    out.within = { column_id: dc.id, period: cfg.within.period, ...(cfg.within.days !== undefined ? { days: cfg.within.days } : {}), ...checkBetween(gridId, cfg.within) }
  }
  if (cfg.and_within) {
    const dc = other.get(cfg.and_within.column_id)
    if (!dc || dc.column_type !== 'date') throw new WorkedOutError('Choose a date column for the second date limit.')
    if (dc.id === out.within?.column_id) throw new WorkedOutError('Choose a different date for the second limit.')
    out.and_within = { column_id: dc.id, period: cfg.and_within.period, ...(cfg.and_within.days !== undefined ? { days: cfg.and_within.days } : {}) }
  }
  // "Also count archived ones": kept only when on (the schema refuses it for a next due date)
  if (cfg.archived) out.archived = true
  return out
}

/**
 * The column's config with its summary or calculation checked and put in its
 * stored form, or a WorkedOutError saying what to fix. `columnId` is null for
 * a column not added yet.
 */
export function checkWorkedOutConfig(gridId: number, columnId: number | null, type: string, rawConfig: string | null | undefined): string {
  const cfg = parseConfig(rawConfig)
  if (type === 'summary') {
    const parsed = summaryConfigSchema.safeParse(cfg.summary)
    if (!parsed.success) throw new WorkedOutError(parsed.error.issues[0]?.message.startsWith('Choose') ? parsed.error.issues[0].message : 'Choose what the summary shows.')
    cfg.summary = checkSummary(gridId, parsed.data)
  } else if (type === 'formula') {
    const parsed = formulaConfigSchema.safeParse(cfg.formula)
    if (!parsed.success) throw new WorkedOutError('Type what to work out, and choose how to show it.')
    const p = parseFormula(parsed.data.expr, formulaColumns(columnsOf(gridId)), columnId ?? undefined)
    if (!p.ok) throw new WorkedOutError(p.error)
    // Money always shows cents
    cfg.formula = { expr: p.canonical, result: parsed.data.result, decimals: parsed.data.result === 'currency' ? 2 : parsed.data.decimals, ...(parsed.data.blank_zero ? { blank_zero: true } : {}) }
  } else return JSON.stringify(cfg)
  const config = JSON.stringify(cfg)
  const circle = workedOutCycle(getDb(), columnId ?? -1, { column_type: type, config })
  if (circle) {
    const others = circle.slice(1).map(n => `“${n}”`)
    if (others.length === 0) throw new WorkedOutError("A column can't use itself.")
    throw new WorkedOutError(`That would go round in a circle: this column would use ${others.join(', which uses ')}, which uses this column. A column can't end up using itself.`)
  }
  return config
}

/**
 * How each worked-out column of a list is worked out, and what's wrong with
 * it when it can't be: a deleted link or column, or settings that can't be read.
 */
export function workedOutInfo(gridId: number): Record<number, WorkedOutInfo> {
  const db = getDb()
  const cols = columnsOf(gridId)
  const out: Record<number, WorkedOutInfo> = {}
  for (const c of cols) {
    if (c.column_type === 'formula') {
      const cfg = formulaConfigOf(c)
      if (!cfg) { out[c.id] = { how: "A calculation whose settings can't be read.", problem: "Its settings can't be read. Set it up again." }; continue }
      const fc = formulaColumns(cols)
      const p = parseFormula(cfg.expr, fc, c.id)
      const circle = p.ok ? workedOutCycle(db, c.id, c) : null
      out[c.id] = {
        how: describeFormula(formulaText(cfg.expr, fc), cfg),
        problem: !p.ok ? p.error : circle ? "It uses a column that uses it back, so it can't be worked out." : null,
      }
    } else if (c.column_type === 'summary') {
      const cfg = summaryConfigOf(c)
      if (!cfg) { out[c.id] = { how: "A summary whose settings can't be read.", problem: "Its settings can't be read. Set it up again." }; continue }
      const ownName = (id: number | undefined) => (id !== undefined ? cols.find(o => o.id === id)?.name : undefined) ?? null
      const ownGone = (id: number | undefined) => id !== undefined && ownName(id) === null
      if (cfg.notes) {
        const kinds = db.prepare(`SELECT label FROM activity_types WHERE key IN (${cfg.notes.types.map(() => '?').join(',')}) ORDER BY position`).all(...cfg.notes.types) as Array<{ label: string }>
        out[c.id] = {
          how: describeSummary(cfg, { link: null, column: null, whereColumn: null, withinColumn: null, noteKinds: kinds.map(k => k.label).join(' or ') || null, fromColumn: ownName(cfg.within?.from_column_id), toColumn: ownName(cfg.within?.to_column_id) }, word('activity', { many: true }, gridId)),
          problem: kinds.length === 0 ? `The kinds of ${word('activity', { many: true }, gridId)} it counts were removed.` : ownGone(cfg.within?.from_column_id) || ownGone(cfg.within?.to_column_id) ? 'A date it counts between was deleted.' : null,
        }
        continue
      }
      const lt = db.prepare('SELECT id, from_grid_id, to_grid_id, label_forward, label_backward FROM link_types WHERE id = ?').get(cfg.link_type_id ?? 0) as LinkRow | undefined
      const linkOk = !!lt && (cfg.direction === 'forward' ? lt.from_grid_id : lt.to_grid_id) === gridId
      const otherGridId = lt ? (cfg.direction === 'forward' ? lt.to_grid_id : lt.from_grid_id) : null
      const other = new Map((otherGridId !== null ? columnsOf(otherGridId) : []).map(o => [o.id, o]))
      const nameOn = (id: number | undefined) => (id !== undefined ? other.get(id)?.name : undefined) ?? null
      const records = otherGridId !== null ? word('record', { many: true }, otherGridId) : word('record', { many: true })
      let problem: string | null = null
      if (!linkOk) problem = `The link it sums up isn't there any more: it was removed, or the other ${word('list')} is in the Trash.`
      else if (cfg.show !== 'count' && nameOn(cfg.column_id) === null) problem = `The column it uses on the linked ${records} was deleted.`
      else if (cfg.where && nameOn(cfg.where.column_id) === null) problem = `The column that chooses which ${records} count was deleted.`
      else if (cfg.and && nameOn(cfg.and.column_id) === null) problem = `The column that chooses which ${records} count was deleted.`
      else if (cfg.within && nameOn(cfg.within.column_id) === null) problem = 'The date it counts by was deleted.'
      else if (cfg.and_within && nameOn(cfg.and_within.column_id) === null) problem = 'The second date it counts by was deleted.'
      else if (cfg.show === 'last_value' && nameOn(cfg.by_column_id) === null) problem = 'The date that says which is the most recent was deleted.'
      else if (cfg.show === 'next_due' && cfg.column_id !== undefined && other.get(cfg.column_id) && !hasRule(other.get(cfg.column_id)!)) problem = 'The deadline it takes the next due date from has no rule any more.'
      else if (ownGone(cfg.within?.from_column_id) || ownGone(cfg.within?.to_column_id)) problem = 'A date it counts between was deleted.'
      else if (workedOutCycle(db, c.id, c)) problem = "It uses a column that uses it back, so it can't be worked out."
      out[c.id] = {
        how: describeSummary(cfg, {
          link: linkOk && lt ? (cfg.direction === 'forward' ? lt.label_forward : lt.label_backward) : null,
          column: nameOn(cfg.column_id), whereColumn: nameOn(cfg.where?.column_id), withinColumn: nameOn(cfg.within?.column_id),
          andColumn: nameOn(cfg.and?.column_id), byColumn: nameOn(cfg.by_column_id), andWithinColumn: nameOn(cfg.and_within?.column_id),
          fromColumn: ownName(cfg.within?.from_column_id), toColumn: ownName(cfg.within?.to_column_id),
        }, records),
        problem,
      }
    }
  }
  return out
}
