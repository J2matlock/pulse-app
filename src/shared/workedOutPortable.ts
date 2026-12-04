/**
 * Worked-out columns in a template file: everything by NAME, since ids mean
 * nothing in another database.
 *
 *   summary: { "link": "Policies", "show": "earliest", "column": "Expires",
 *              "where": { "column": "Status", "op": "is", "values": ["Active"] },
 *              "and": { "column": "Kind", "op": "is_not", "values": ["Replaced"] },
 *              "within": { "column": "Visit date", "period": "last_days", "days": 365 } }
 *   summary: { "link": "Readings", "show": "last_value", "column": "Meter", "by": "Read on" }
 *   summary: { "notes": { "types": ["lesson"] }, "show": "count",
 *              "within": { "period": "between", "from": "Bought on", "to": "Use by" } }
 *
 * "between" runs between two date columns of the record itself (`from`,
 * `to`, either one may be left out); notes are counted by their kind's key.
 *   formula: { "text": "([This reading] - [Last reading]) * [Rate]", "result": "currency", "decimals": 2 }
 *   formula: { "text": "[Rent] + [Late fee]", "result": "currency", "decimals": 2, "blank_zero": true }
 *   formula: { "text": "today - [Due]", "result": "number", "decimals": 0 }   ("today" is the day it's read)
 *
 * `link` is the link's name as seen from the list the column is on (a
 * forward label of its own `links`, or the backward label of another list's
 * link to it). parseStarter checks every name against the file, so a file
 * that names a column or link it doesn't have is refused with a message
 * saying which.
 */
import { z } from 'zod'
import { textLength } from './textLength'
import { SUMMARY_SHOWS, SUMMARY_PERIODS, SUMMARY_LIMITS, FORMULA_RESULTS, FORMULA_MAX_DECIMALS } from './workedOut'
import { FORMULA_MAX_LENGTH, parseFormula, formulaWithNames, type FormulaColumn } from './formula'

const name = z.string().trim().check(textLength({ min: 1, max: 100 }))

const portableWhere = z.object({ column: name, op: z.enum(['is', 'is_not']), values: z.array(z.string().check(textLength({ max: 200 }))).min(1).max(50) }).strict()

export const portableSummarySchema = z.object({
  link: z.string().trim().check(textLength({ min: 1, max: 60 })).optional(),
  /** The record's own notes of these kinds (keys), instead of a link */
  notes: z.object({ types: z.array(z.string().regex(/^[a-z0-9_]{1,30}$/)).min(1).max(20) }).strict().optional(),
  show: z.enum(SUMMARY_SHOWS),
  column: name.optional(),
  /** "last_value": the date on the linked list that says which is the most recent */
  by: name.optional(),
  where: portableWhere.optional(),
  and: portableWhere.optional(),
  within: z.object({
    column: name.optional(), period: z.enum(SUMMARY_PERIODS), days: z.number().int().min(1).max(3650).optional(),
    /** "between": date columns of the record's own list */
    from: name.optional(), to: name.optional(),
  }).strict().optional(),
  /** A second date of the linked records in its own limit: "andWithin": { "column": "Starts on", "period": "to_today" } */
  andWithin: z.object({ column: name, period: z.enum(SUMMARY_LIMITS), days: z.number().int().min(1).max(3650).optional() }).strict().optional(),
  /** Archived linked records count too (a balance archiving doesn't change): "archived": true */
  archived: z.boolean().optional(),
}).strict()
export type PortableSummary = z.infer<typeof portableSummarySchema>

export const portableFormulaSchema = z.object({
  text: z.string().check(textLength({ min: 1, max: FORMULA_MAX_LENGTH })),
  result: z.enum(FORMULA_RESULTS),
  decimals: z.number().int().min(0).max(FORMULA_MAX_DECIMALS),
  /** "Treat a blank as 0" */
  blank_zero: z.boolean().optional(),
}).strict()
export type PortableFormula = z.infer<typeof portableFormulaSchema>

interface FileColumn { name: string; column_type: string; config?: string }
interface FileList { key: string; name: string; columns: FileColumn[]; links?: Array<{ to: string; label_forward: string; label_backward: string }> }

function configOf(c: FileColumn): Record<string, unknown> {
  try {
    const v = JSON.parse(c.config || '{}') as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  } catch { return {} }
}

/** A file column as an input to a calculation: number, date, or neither */
function fileKind(c: FileColumn): 'number' | 'date' | null {
  switch (c.column_type) {
    case 'number': case 'currency': case 'formula': case 'file_count': return 'number'
    // A Deadline column holds a date (the day it was done), as on the computer it was saved on
    case 'date': case 'deadline': return 'date'
    case 'summary': {
      const s = portableSummarySchema.safeParse(configOf(c).summary)
      // A most recent value is whatever its column is: a calculation can't count on it
      if (s.success && s.data.show === 'last_value') return null
      return s.success && (s.data.show === 'earliest' || s.data.show === 'latest' || s.data.show === 'next_due') ? 'date' : 'number'
    }
    default: return null
  }
}

/** The list a link name leads to, seen from `list`: its own forward links, then other lists' links to it */
export function portableLinkTarget(lists: FileList[], list: FileList, link: string): FileList | null {
  const l = link.trim().toLowerCase()
  const fwd = (list.links ?? []).find(x => x.label_forward.trim().toLowerCase() === l)
  if (fwd) return lists.find(o => o.key === fwd.to) ?? null
  for (const o of lists) {
    if ((o.links ?? []).some(x => x.to === list.key && x.label_backward.trim().toLowerCase() === l)) return o
  }
  return null
}


/** What's wrong with one summary or calculated column of a file, in words, or null */
export function workedOutColumnProblem(lists: FileList[], list: FileList, c: FileColumn): string | null {
  if (c.column_type !== 'summary' && c.column_type !== 'formula') return null
  const own = list.columns.filter(x => x.column_type !== 'link')
  const where = `“${c.name}” on ${list.name}`
  const cfg = configOf(c)
  if (c.column_type === 'summary') {
    if (cfg.summary === undefined) return null
    const p = portableSummarySchema.safeParse(cfg.summary)
    if (!p.success) return `${where} has summary settings that can't be read.`
    const s = p.data
    const ownDate = (n: string | undefined) => n === undefined || own.some(x => x.column_type === 'date' && x.name.trim().toLowerCase() === n.trim().toLowerCase())
    if (s.within?.period === 'between') {
      if (s.within.from === undefined && s.within.to === undefined) return `${where} needs "from" or "to" for its period.`
      if (!ownDate(s.within.from) || !ownDate(s.within.to)) return `${where} counts between “${!ownDate(s.within.from) ? s.within.from : s.within.to}”, which isn't a date column of ${list.name}.`
    }
    if (s.archived && (s.notes || s.show === 'next_due')) return `${where} can't count archived ones: "archived" is for a summary of linked records, not notes or a next due date.`
    if (s.notes) {
      if (s.show !== 'count') return `${where} can only count notes.`
      if (s.link !== undefined) return `${where} counts notes, so it has no "link".`
      return null
    }
    if (s.link === undefined) return `${where} needs a "link" (or "notes") to sum up.`
    const other = portableLinkTarget(lists, list, s.link)
    if (!other) return `${where} sums up a link called “${s.link}” that ${list.name} doesn't have.`
    const col = (n: string | undefined) => (n === undefined ? undefined : other.columns.find(x => x.column_type !== 'link' && x.name.trim().toLowerCase() === n.trim().toLowerCase()))
    if (s.show !== 'count') {
      const v = col(s.column)
      if (!v) return `${where} uses a column “${s.column ?? ''}” that ${other.name} doesn't have.`
      const k = fileKind(v)
      if (s.show === 'next_due') {
        // The next due date of a deadline: a column of the linked list with a deadline rule
        if (typeof configOf(v).alert_rule_name !== 'string') return `${where} takes the next due date of “${v.name}”, which has no deadline rule.`
      } else if (s.show === 'last_value') {
        if (v.column_type === 'link' || v.column_type === 'checkbox') return `${where} can't show “${v.name}” from another record.`
        const b = col(s.by)
        if (!b || b.column_type !== 'date') return `${where} needs "by": a date column of ${other.name} that says which is the most recent.`
      } else if (s.show === 'total' ? k !== 'number' : k !== 'date') return `${where} can't ${s.show === 'total' ? 'add up' : 'take a date from'} “${v.name}”.`
    }
    for (const cond of [s.where, s.and]) {
      if (!cond) continue
      const w = col(cond.column)
      if (!w || !['dropdown', 'status', 'checkbox'].includes(w.column_type)) return `${where} chooses by “${cond.column}”, which isn't a dropdown, status or checkbox column of ${other.name}.`
    }
    if (s.within) {
      const d = col(s.within.column)
      if (!d || d.column_type !== 'date') return `${where} counts by “${s.within.column ?? ''}”, which isn't a date column of ${other.name}.`
      if ((s.within.period === 'last_days' || s.within.period === 'next_days') && s.within.days === undefined) return `${where} needs "days" for its period.`
    }
    if (s.andWithin) {
      const d = col(s.andWithin.column)
      if (!d || d.column_type !== 'date') return `${where} also limits by “${s.andWithin.column}”, which isn't a date column of ${other.name}.`
      if (s.within?.column !== undefined && low(s.within.column) === low(s.andWithin.column)) return `${where} limits “${s.andWithin.column}” twice; "andWithin" is for a second date.`
      if ((s.andWithin.period === 'last_days' || s.andWithin.period === 'next_days') && s.andWithin.days === undefined) return `${where} needs "days" for its second date limit.`
    }
    return null
  }
  if (cfg.formula === undefined) return null
  const p = portableFormulaSchema.safeParse(cfg.formula)
  if (!p.success) return `${where} has calculation settings that can't be read.`
  if (/\[#\d/.test(p.data.text)) return `${where} names columns by number; a template file names them, like [Rate].`
  const cols: FormulaColumn[] = own.map((x, i) => {
    const kind = fileKind(x)
    return kind ? { id: i + 1, name: x.name, kind } : { id: i + 1, name: x.name, kind: null, typeLabel: `a ${x.column_type} column` }
  })
  const r = parseFormula(p.data.text, cols, own.indexOf(c) + 1)
  return r.ok ? null : `${where}: ${r.error}`
}

/**
 * The first problem with a file's summary and calculated columns, in words, or
 * null. A worked-out column with no settings at all is allowed (it arrives
 * needing to be set up, and says so).
 */
export function starterWorkedOutProblem(lists: FileList[]): string | null {
  for (const list of lists) {
    for (const c of list.columns) {
      const problem = workedOutColumnProblem(lists, list, c)
      if (problem) return problem
    }
  }
  return null
}

/**
 * A setup being saved as a file: settings the file couldn't carry (a summary
 * of a link to a list that isn't in it) are left out, so the column arrives
 * needing to be set up instead of the whole file being refused.
 */
export function dropUnportableWorkedOut<L extends { key: string; name: string; columns: Array<Record<string, unknown>>; links?: FileList['links'] }>(lists: L[]): L[] {
  const view = (c: Record<string, unknown>): FileColumn => ({ name: String(c.name ?? ''), column_type: String(c.column_type ?? ''), ...(typeof c.config === 'string' ? { config: c.config } : {}) })
  const asFile: FileList[] = lists.map(l => ({ key: l.key, name: l.name, columns: l.columns.map(view), ...(l.links ? { links: l.links } : {}) }))
  return lists.map((list, i) => ({
    ...list,
    columns: list.columns.map((c, j) => {
      if (!workedOutColumnProblem(asFile, asFile[i]!, asFile[i]!.columns[j]!)) return c
      const cfg = configOf(view(c))
      delete cfg.summary
      delete cfg.formula
      return { ...c, config: JSON.stringify(cfg) }
    }),
  }))
}

// ── One comparable form, for updating a setup from a newer template file ──────

const low = (n: string): string => n.trim().toLowerCase()

/**
 * A summary's settings by name, in the form a template update compares
 * (names matched ignoring case, as applying a file does). What's here and
 * what a file says give the same shape when they'd work out the same.
 */
export function summaryShape(s: PortableSummary): Record<string, unknown> {
  // Fields older setups don't have are left out, so their fingerprints are what they were
  return {
    ...(s.link !== undefined ? { link: low(s.link) } : {}), show: s.show,
    ...(s.notes ? { notes: { types: [...s.notes.types].sort() } } : {}),
    ...(s.show !== 'count' && s.column !== undefined ? { column: low(s.column) } : {}),
    ...(s.show === 'last_value' && s.by !== undefined ? { by: low(s.by) } : {}),
    ...(s.where ? { where: { column: low(s.where.column), op: s.where.op, values: s.where.values } } : {}),
    ...(s.and ? { and: { column: low(s.and.column), op: s.and.op, values: s.and.values } } : {}),
    ...(s.within ? { within: {
      ...(s.within.column !== undefined ? { column: low(s.within.column) } : {}), period: s.within.period, ...(s.within.days !== undefined ? { days: s.within.days } : {}),
      ...(s.within.from !== undefined ? { from: low(s.within.from) } : {}), ...(s.within.to !== undefined ? { to: low(s.within.to) } : {}),
    } } : {}),
    ...(s.andWithin ? { andWithin: { column: low(s.andWithin.column), period: s.andWithin.period, ...(s.andWithin.days !== undefined ? { days: s.andWithin.days } : {}) } } : {}),
    ...(s.archived ? { archived: true } : {}),
  }
}

/** A calculation by name, written the one way (names in [ ], lower case); money always shows two decimals */
export function formulaShape(text: string, result: PortableFormula['result'], decimals: number, blankZero = false): Record<string, unknown> {
  // Left out when off, so older setups' fingerprints are what they were
  return { text, result, decimals: result === 'currency' ? 2 : decimals, ...(blankZero ? { blank_zero: true } : {}) }
}

/**
 * A file's summary or calculation in that comparable form, or null when it
 * has none (it arrives needing to be set up). A calculation is read with the
 * list's own column names, so "(A - B) × Rate" and "([A] - [B]) * [Rate]"
 * are the same.
 */
export function fileWorkedOutShape(list: Pick<FileList, 'columns'>, c: FileColumn): Record<string, unknown> | null {
  const cfg = configOf(c)
  if (c.column_type === 'summary') {
    const p = portableSummarySchema.safeParse(cfg.summary)
    return p.success ? { summary: summaryShape(p.data) } : null
  }
  if (c.column_type !== 'formula') return null
  const p = portableFormulaSchema.safeParse(cfg.formula)
  if (!p.success) return null
  const own = list.columns.filter(x => x.column_type !== 'link')
  const cols: FormulaColumn[] = own.map((x, i) => {
    const kind = fileKind(x)
    return kind ? { id: i + 1, name: x.name, kind } : { id: i + 1, name: x.name, kind: null, typeLabel: `a ${x.column_type} column` }
  })
  const r = parseFormula(p.data.text, cols, own.indexOf(c) + 1)
  const text = r.ok ? formulaWithNames(r.canonical, id => { const n = own[id - 1]?.name; return n === undefined ? undefined : low(n) }) : null
  return { formula: formulaShape(text ?? p.data.text.trim(), p.data.result, p.data.decimals, p.data.blank_zero === true) }
}
