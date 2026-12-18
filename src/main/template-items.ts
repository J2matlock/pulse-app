/**
 * template-items.ts — which setup came from which template file (6c).
 *
 * When a file is applied, every list, column, rule, checklist, stage, link,
 * form, requirement, report, letter and note type it made is remembered in
 * `template_items` under its name in the file, with two fingerprints: one of
 * the item as it is in the database right after (so a later update can tell
 * whether the customer changed it) and one of the file's version of it (so
 * it can tell whether the template changed it). Only items this file made
 * are remembered: something that was already here (a letter with the same
 * name, an identical rule that was reused) stays the customer's own.
 *
 * A "shape" is the part of an item an update may adjust, in the same form
 * whether it is read from the database or worked out from a file, so the
 * two can be compared. Never records, notes or anything else people typed.
 */
import { createHash } from 'crypto'
import { z } from 'zod'
import type { Database } from 'better-sqlite3-multiple-ciphers'
import { starterLists, type Starter, type StarterList } from '../shared/starters/schema'
import type { UpdateKind, UpdateOffer, TemplateSourceInfo } from '../shared/starters/update'
import { liveGrid } from '../shared/liveRecords'
import { columnOptionLabels, stageConfigOf, type PortableStage } from '../shared/stages'
import { fileSaysRequired, isRequiredColumn } from '../shared/requiredFields'
import { VALID_COLUMN_TYPES, type ColumnType } from '../shared/types'
import { formFieldSchema } from '../shared/forms'
import { refersToColumns, resolveRuleFields } from './rule-columns'
import { portableStage } from './stage-portable'
import { portableFormInput } from './form-portable'
import { getForm } from './forms'
import type { FormClear, FormMove } from '../shared/forms'
import { resolveColumns } from './starter-reports'
import { validateReportConfig } from './report-builder'
import { portableWorkedOutConfig } from './worked-out-portable'
import { isWorkedOutType, formulaConfigOf } from '../shared/workedOut'
import { formulaWithNames } from '../shared/formula'
import { portableSummarySchema, summaryShape, formulaShape, fileWorkedOutShape } from '../shared/workedOutPortable'
import { portablePresets } from './bookkeeper-export'
import { bookkeeperShape, type PortableBookkeeper } from '../shared/bookkeeper'
import { readTipParts, tipParts, type TipParts } from '../shared/starters/helpTips'

type Db = Database
type Shape = Record<string, unknown>

/** The table each kind of item lives in (a stage is its column's settings) */
export const KIND_TABLE = {
  list: 'grids', column: 'columns', link: 'link_types', rule: 'alert_rules', stage: 'columns', form: 'forms',
  letter: 'letter_templates', report: 'report_definitions', checklist: 'checklist_templates', note_type: 'activity_types',
  requirement: 'contact_requirements', tip: 'template_tips',
} as const satisfies Record<UpdateKind, string>
type ItemTable = typeof KIND_TABLE[UpdateKind]
const TABLES = [...new Set(Object.values(KIND_TABLE))] as ItemTable[]

/** Template ids that don't name one template: every old single-list file opens as "setup-file" */
const SHARED_IDS = new Set(['setup-file'])
/** Unrelated "Save my setup" exports share this ID. Keep their help tips,
 * but even a previously recorded copy can't establish an update's identity. */
export const SHARED_SETUP_ID = 'my-setup'
/** Whether what a file brings is remembered as that template's (not for the shared ids) */
export const tracksTemplate = (id: string): boolean => !SHARED_IDS.has(id)

/** The highest id in each table, before a file is applied, so what it adds can be told apart */
export function highestIds(db: Db): Record<ItemTable, number> {
  return Object.fromEntries(TABLES.map(t => [t, (db.prepare(`SELECT COALESCE(MAX(id), 0) AS n FROM ${t}`).get() as { n: number }).n])) as Record<ItemTable, number>
}

// ── The items of a file ───────────────────────────────────────────────────────

export interface FileItem {
  kind: UpdateKind
  /** Unique within the file and kind: the list key, or "<list key>/<name>" */
  key: string
  listKey: string | null
  /** Its name in the file */
  name: string
  /** The file's entry for it */
  entry: unknown
  /** The list it belongs to, if any */
  list?: StarterList
}

const low = (s: string): string => s.trim().toLowerCase()

/** A help tip's entry: the file's tip, with the template it belongs to (tips are kept per template) */
type TipEntry = NonNullable<Starter['helpTips']>[number] & { templateId: string }

/** A tip's shape: its body, and its other parts when it has any (a plain tip's shape is what it was before 055) */
function tipShape(body: string, parts: TipParts | null): Shape {
  return parts ? { body, guide: parts } : { body }
}

/** Every setup item a file would make, for these lists (all of the variant's when not given) */
export function fileItems(s: Starter, variant: string | null | undefined, listKeys?: string[]): FileItem[] {
  const lists = starterLists(s, variant ?? undefined).filter(l => !listKeys || listKeys.includes(l.key))
  const keys = new Set(lists.map(l => l.key))
  const out: FileItem[] = []
  for (const l of lists) {
    const child = (kind: UpdateKind, name: string, entry: unknown) => out.push({ kind, key: `${l.key}/${low(name)}`, listKey: l.key, name, entry, list: l })
    out.push({ kind: 'list', key: l.key, listKey: l.key, name: l.name, entry: l, list: l })
    for (const c of l.columns) if (c.column_type !== 'link') child('column', c.name, c)
    for (const r of l.alertRules ?? []) child('rule', r.name, r)
    for (const c of l.checklists ?? []) child('checklist', c.name, c)
    if (l.stage) out.push({ kind: 'stage', key: l.key, listKey: l.key, name: l.stage.column, entry: l.stage, list: l })
    for (const f of l.forms ?? []) child('form', f.name, f)
    for (const r of l.requirements ?? []) child('requirement', r.label, r)
    for (const link of l.links ?? []) child('link', link.label_forward, link)
  }
  for (const r of s.reports ?? []) {
    const l = lists.find(x => x.key === r.list)
    if (l) out.push({ kind: 'report', key: `${r.list}/${low(r.name)}`, listKey: r.list, name: r.name, entry: r, list: l })
  }
  if (!listKeys || keys.size) {
    for (const d of s.documentTemplates ?? []) out.push({ kind: 'letter', key: low(d.name), listKey: null, name: d.name, entry: d })
    for (const t of s.activityTypes ?? []) out.push({ kind: 'note_type', key: t.key, listKey: null, name: t.label, entry: t })
    for (const t of s.helpTips ?? []) out.push({ kind: 'tip', key: low(t.title), listKey: null, name: t.title, entry: { ...t, templateId: s.id } satisfies TipEntry })
  }
  return out
}

// ── Finding an item here by its name ──────────────────────────────────────────

type Found = { id: number } | 'none' | 'many'
const one = (rows: Array<{ id: number }>): Found => rows.length === 1 ? { id: rows[0]!.id } : rows.length ? 'many' : 'none'

function configOf(raw: string | null | undefined): Record<string, unknown> {
  try {
    const v = JSON.parse(raw || '{}') as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  } catch { return {} }
}

/** Live lists with this name */
export function gridsNamed(db: Db, name: string): Array<{ id: number }> {
  return db.prepare(`SELECT id FROM grids WHERE ${liveGrid('')} AND LOWER(TRIM(name)) = LOWER(TRIM(?))`).all(name) as Array<{ id: number }>
}

const ownGet = <T>(obj: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(obj, key) ? obj[key] : undefined

/**
 * The item here that matches a file's item by name, in the lists given
 * (list key → id). `renamed` is what applying the file renamed to avoid a
 * clash ("Late notice" → "Late notice 2").
 */
export function findByName(db: Db, item: FileItem, gridIds: Record<string, number>, renamed: Record<string, string> = {}): Found {
  const gridId = item.listKey ? ownGet(gridIds, item.listKey) : undefined
  const needGrid = item.kind !== 'letter' && item.kind !== 'note_type' && item.kind !== 'tip'
  if (needGrid && gridId === undefined) return 'none'
  const columnNamed = (name: string) => db.prepare("SELECT id, config FROM columns WHERE grid_id = ? AND column_type != 'link' AND LOWER(TRIM(name)) = LOWER(TRIM(?))").all(gridId, name) as Array<{ id: number; config: string | null }>
  switch (item.kind) {
    case 'list': return one(gridsNamed(db, item.name))
    case 'column': return one(columnNamed(item.name))
    case 'rule':
    case 'checklist': {
      // Through a column of the list that uses it, which finds it even after a rename
      const [nameKey, idKey] = item.kind === 'rule' ? ['alert_rule_name', 'alert_rule_id'] : ['done_checklist_name', 'done_checklist_id']
      for (const c of item.list?.columns ?? []) {
        if (configOf(c.config)[nameKey] !== item.name) continue
        const here = columnNamed(c.name)
        const id = here.length === 1 ? configOf(here[0]!.config)[idKey] : undefined
        if (typeof id === 'number') {
          const table = item.kind === 'rule' ? 'alert_rules' : 'checklist_templates'
          if (db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) return { id }
        }
      }
      const table = item.kind === 'rule' ? 'alert_rules' : 'checklist_templates'
      return one(db.prepare(`SELECT id FROM ${table} WHERE is_system = 0 AND name = ?`).all(ownGet(renamed, item.name) ?? item.name) as Array<{ id: number }>)
    }
    case 'stage': {
      const cols = columnNamed(item.name).filter(c => configOf(c.config).stage !== undefined)
      return one(cols)
    }
    case 'form': return one(db.prepare('SELECT id FROM forms WHERE grid_id = ? AND LOWER(TRIM(name)) = LOWER(TRIM(?))').all(gridId, item.name) as Array<{ id: number }>)
    case 'requirement': return one(db.prepare('SELECT id FROM contact_requirements WHERE grid_id = ? AND LOWER(TRIM(label)) = LOWER(TRIM(?))').all(gridId, item.name) as Array<{ id: number }>)
    case 'report': return one(db.prepare('SELECT id FROM report_definitions WHERE grid_id = ? AND LOWER(TRIM(name)) = LOWER(TRIM(?))').all(gridId, item.name) as Array<{ id: number }>)
    case 'link': {
      const to = ownGet(gridIds, (item.entry as { to: string }).to)
      if (to === undefined) return 'none'
      return one(db.prepare('SELECT id FROM link_types WHERE from_grid_id = ? AND to_grid_id = ? AND LOWER(TRIM(label_forward)) = LOWER(TRIM(?))').all(gridId, to, item.name) as Array<{ id: number }>)
    }
    case 'letter': return one(db.prepare('SELECT id FROM letter_templates WHERE is_system = 0 AND name = ?').all(ownGet(renamed, item.name) ?? item.name) as Array<{ id: number }>)
    case 'note_type': return one(db.prepare('SELECT id FROM activity_types WHERE key = ?').all(item.key) as Array<{ id: number }>)
    case 'tip': return one(db.prepare('SELECT id FROM template_tips WHERE template_id = ? AND LOWER(TRIM(title)) = LOWER(TRIM(?))').all((item.entry as TipEntry).templateId, item.name) as Array<{ id: number }>)
  }
}

/** The item is still here and in use (its list not in the Trash, a note type not put away) */
export function isAlive(db: Db, kind: UpdateKind, id: number | null): boolean {
  if (id === null) return false
  const has = (sql: string, ...args: unknown[]) => !!db.prepare(sql).get(...args)
  switch (kind) {
    case 'list': return has(`SELECT 1 FROM grids WHERE id = ? AND ${liveGrid('')}`, id)
    case 'column': return has(`SELECT 1 FROM columns c JOIN grids g ON g.id = c.grid_id WHERE c.id = ? AND ${liveGrid('g')}`, id)
    case 'stage': {
      const c = db.prepare(`SELECT c.column_type, c.config FROM columns c JOIN grids g ON g.id = c.grid_id WHERE c.id = ? AND ${liveGrid('g')}`).get(id) as { column_type: string; config: string | null } | undefined
      return !!c && stageConfigOf(c) !== null
    }
    case 'form':
    case 'report':
    case 'requirement': return has(`SELECT 1 FROM ${KIND_TABLE[kind]} x JOIN grids g ON g.id = x.grid_id WHERE x.id = ? AND ${liveGrid('g')}`, id)
    case 'link': return has(`SELECT 1 FROM link_types t JOIN grids a ON a.id = t.from_grid_id JOIN grids b ON b.id = t.to_grid_id WHERE t.id = ? AND ${liveGrid('a')} AND ${liveGrid('b')}`, id)
    case 'note_type': return has('SELECT 1 FROM activity_types WHERE id = ? AND is_archived = 0', id)
    case 'rule':
    case 'checklist':
    case 'letter':
    case 'tip': return has(`SELECT 1 FROM ${KIND_TABLE[kind]} WHERE id = ?`, id)
  }
}

// ── Shapes and fingerprints ───────────────────────────────────────────────────

/** A move by names, as a file has it */
interface NamedMove { link?: string; stage: string; onlyFrom?: string[]; on?: string; when?: { column: string; is: string[] }; dateFrom?: string }

/**
 * A form's move by names (the link column's, the stages'), so here and a file
 * compare. What a move could say before (link, stage, onlyFrom) is shaped as
 * it was then; the record itself, `on` and a condition only add keys when set.
 */
function moveShape(m: NamedMove): Shape {
  return {
    ...(m.link !== undefined ? { link: low(m.link) } : { self: true }), stage: low(m.stage), onlyFrom: m.onlyFrom?.length ? m.onlyFrom.map(low).sort() : null,
    ...(m.on && m.on !== 'add' ? { on: m.on } : {}),
    ...(m.when ? { when: { column: low(m.when.column), is: m.when.is.map(low).sort() } } : {}),
    ...(m.dateFrom !== undefined ? { dateFrom: low(m.dateFrom) } : {}),
  }
}

/** A form's moves: one shaped on its own (as before there could be several), several as a list; null for none */
const movesShape = (moves: NamedMove[]): Shape | Shape[] | null => (moves.length === 0 ? null : moves.length === 1 ? moveShape(moves[0]!) : moves.map(moveShape))

/** Moves kept by ids, by names on their lists */
function movesByNames(db: Db, moves: FormMove[] | undefined): Shape | Shape[] | null {
  const name = (id: number) => (db.prepare('SELECT name FROM columns WHERE id = ?').get(id) as { name: string } | undefined)?.name
  return movesShape((moves ?? []).flatMap((m): NamedMove[] => {
    const link = m.linkColumnId !== undefined ? name(m.linkColumnId) : undefined
    const whenCol = m.when ? name(m.when.columnId) : undefined
    const dateCol = m.dateFromColumnId !== undefined ? name(m.dateFromColumnId) : undefined
    if ((m.linkColumnId !== undefined && !link) || (m.when && !whenCol)) return []
    return [{ ...(link !== undefined ? { link } : {}), stage: m.stage, ...(m.onlyFrom ? { onlyFrom: m.onlyFrom } : {}), ...(m.on ? { on: m.on } : {}), ...(m.when && whenCol ? { when: { column: whenCol, is: m.when.values } } : {}), ...(dateCol !== undefined ? { dateFrom: dateCol } : {}) }]
  }))
}

/** An emptying by names, as a file has it */
interface NamedClear { link?: string; columns: string[]; on?: string; when?: { column: string; is: string[] } }

/**
 * A form's emptying by names. One on a linked record with no condition is
 * shaped as it was before emptying this record or a condition could be set,
 * so its fingerprint is unchanged; the record itself and a condition only add keys.
 */
const oneClearShape = (c: NamedClear): Shape => ({
  ...(c.link !== undefined ? { link: low(c.link) } : { self: true }), columns: c.columns.map(low).sort(), ...(c.on && c.on !== 'add' ? { on: c.on } : {}),
  ...(c.when ? { when: { column: low(c.when.column), is: c.when.is.map(low).sort() } } : {}),
})

/** A form's emptyings: one shaped on its own (as before there could be several), several as a list; null for none */
const clearShape = (c: NamedClear | NamedClear[] | null | undefined): Shape | Shape[] | null => {
  const list = c === null || c === undefined ? [] : Array.isArray(c) ? c : [c]
  return list.length === 0 ? null : list.length === 1 ? oneClearShape(list[0]!) : list.map(oneClearShape)
}

function clearByNames(db: Db, clears: FormClear[] | undefined): Shape | Shape[] | null {
  const name = (id: number) => (db.prepare('SELECT name FROM columns WHERE id = ?').get(id) as { name: string } | undefined)?.name
  return clearShape((clears ?? []).flatMap((c): NamedClear[] => {
    const link = c.linkColumnId !== undefined ? name(c.linkColumnId) : undefined
    const whenCol = c.when ? name(c.when.columnId) : undefined
    const columns = c.columnIds.flatMap(id => { const n = name(id); return n ? [n] : [] })
    if ((c.linkColumnId !== undefined && !link) || (c.when && !whenCol) || !columns.length) return []
    return [{ ...(link !== undefined ? { link } : {}), columns, ...(c.on ? { on: c.on } : {}), ...(c.when && whenCol ? { when: { column: whenCol, is: c.when.values } } : {}) }]
  }))
}

/**
 * A form's shape with its moves and emptying, each only there when the form
 * has it, so a form without them has the fingerprint it had before they counted.
 */
const withMove = (shape: Shape, move: Shape | Shape[] | null, clear: Shape | Shape[] | null = null): Shape => ({ ...shape, ...(move ? { move } : {}), ...(clear ? { clear } : {}) })

/**
 * Whether a fingerprint remembered earlier is this shape's. Forms remembered
 * before the move was part of a form's shape match on the rest: what their
 * move was then isn't known, so it isn't taken as changed.
 */
export function sameFingerprint(kind: UpdateKind, shape: Shape | null, remembered: string): boolean {
  if (fingerprint(shape) === remembered) return true
  if (kind !== 'form' || !shape || shape.move === undefined) return false
  const { move: _m, ...rest } = shape
  return fingerprint(rest) === remembered
}

/**
 * A list's shape with its "Export for your bookkeeper…" matches, which are only
 * there when it has some, so a list without them has the fingerprint it had before.
 */
const withExports = (shape: Shape, presets: PortableBookkeeper[]): Shape => presets.length ? { ...shape, exports: bookkeeperShape(presets) } : shape

/** JSON with object keys in order and nothing undefined, so equal shapes are equal text */
export function canonical(v: unknown): string {
  const norm = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(norm)
    if (x && typeof x === 'object') return Object.fromEntries(Object.keys(x).sort().filter(k => (x as Shape)[k] !== undefined).map(k => [k, norm((x as Shape)[k])]))
    return x
  }
  return JSON.stringify(norm(v) ?? null)
}

export function fingerprint(shape: Shape | null): string | null {
  return shape ? createHash('sha256').update(canonical(shape)).digest('hex').slice(0, 32) : null
}

const blank = (v: unknown): string | null => typeof v === 'string' && v.trim() !== '' ? v : null
const json = (raw: string | null | undefined): unknown => { try { return raw ? JSON.parse(raw) as unknown : null } catch { return raw ?? null } }
const workDays = (v: number | null | undefined): 0 | 1 | 2 => v === 2 ? 2 : v ? 1 : 0

function ruleShape(r: { description?: string | null; thresholds: string; interval_days?: number | null; interval_months?: number | null; end_of_month?: number | null; kind?: string | null; rule_config?: string | null; rule_condition?: string | null; business_days?: number | null }): Shape {
  return {
    description: blank(r.description), thresholds: json(r.thresholds), interval_days: r.interval_days ?? null, interval_months: r.interval_months ?? null,
    end_of_month: r.end_of_month ? 1 : 0, kind: r.kind ?? 'interval', rule_config: json(r.rule_config), rule_condition: json(r.rule_condition), business_days: workDays(r.business_days),
  }
}

function stageShape(p: PortableStage): Shape {
  return {
    options: p.options.map(o => {
      const e = o.onEnter && Object.keys(o.onEnter).length ? o.onEnter : null
      // restamp only when set, so stages remembered before it have the fingerprint they had
      return { value: o.value, color: o.color ?? null, done: !!o.done, onEnter: e ? { checklist: e.checklist ?? null, stampColumn: e.stampColumn ?? null, activityType: e.activityType ?? null, ...(e.restamp && e.stampColumn ? { restamp: true } : {}) } : null }
    }),
    hideDoneAfterDays: p.hideDoneAfterDays ?? null,
    // Only when there are any, so stages remembered before moves existed keep their fingerprint
    ...(p.autoMoves?.length ? { autoMoves: p.autoMoves.map(m => ({ ...m, column: low(m.column), to: low(m.to), ...(m.from ? { from: m.from.map(low).sort() } : {}), ...(m.when === 'step' ? { step: low(m.step) } : {}) })) } : {}),
  }
}

/** A file column's type as Pulse would make it: a type this version doesn't know becomes text */
export const madeType = (type: string): string => VALID_COLUMN_TYPES.has(type as ColumnType) ? type : 'text'

/** A date column with a done-date rule is made a Deadline column; for comparing, they're the same kind */
const kindOfType = (type: string): string => type === 'deadline' ? 'date' : type

/** A summary or calculation here, by names, in the form fileWorkedOutShape gives a file's; null when it isn't set up */
function dbWorkedOutShape(db: Db, c: { id: number; grid_id: number; column_type: string; config: string | null }): Record<string, unknown> | null {
  if (c.column_type === 'summary') {
    const p = portableSummarySchema.safeParse(portableWorkedOutConfig(db, c, configOf(c.config)).summary)
    return p.success ? { summary: summaryShape(p.data) } : null
  }
  const f = formulaConfigOf(c)
  if (!f) return null
  const names = new Map((db.prepare('SELECT id, name FROM columns WHERE grid_id = ?').all(c.grid_id) as Array<{ id: number; name: string }>).map(x => [x.id, low(x.name)]))
  const text = formulaWithNames(f.expr, id => names.get(id))
  return text === null ? null : { formula: formulaShape(text, f.result, f.decimals, f.blank_zero === true) }
}

/** What an item is like here now, in the shape an update compares; null when it's gone */
export function dbShape(db: Db, kind: UpdateKind, id: number): Shape | null {
  const row = (sql: string) => db.prepare(sql).get(id) as Record<string, unknown> | undefined
  switch (kind) {
    case 'list': {
      const g = row('SELECT record_kind, description FROM grids WHERE id = ?')
      return g ? withExports({ kind: g.record_kind ?? 'person', description: blank(g.description) }, portablePresets(db, id)) : null
    }
    case 'column': {
      const c = row('SELECT id, grid_id, column_type, description, default_value, config FROM columns WHERE id = ?') as { id: number; grid_id: number; column_type: string; description: string | null; default_value: string | null; config: string | null } | undefined
      if (!c) return null
      return { type: kindOfType(c.column_type), description: blank(c.description), default_value: blank(c.default_value), required: isRequiredColumn(c) ? 1 : 0, options: columnOptionLabels(c), rule: typeof configOf(c.config).alert_rule_id === 'number',
        // How a summary or calculation is worked out, by names (only on those, so other columns' fingerprints are as before)
        ...(isWorkedOutType(c.column_type) ? { worked_out: dbWorkedOutShape(db, c) } : {}) }
    }
    case 'rule': {
      const r = row('SELECT description, thresholds, interval_days, interval_months, end_of_month, kind, rule_config, rule_condition, business_days FROM alert_rules WHERE id = ?')
      return r ? ruleShape(r as unknown as Parameters<typeof ruleShape>[0]) : null
    }
    case 'checklist': {
      const c = row('SELECT description, items, is_recurring, recurrence_days FROM checklist_templates WHERE id = ?') as { description: string | null; items: string; is_recurring: number | null; recurrence_days: number | null } | undefined
      return c ? { description: blank(c.description), items: json(c.items), is_recurring: c.is_recurring ? 1 : 0, recurrence_days: c.recurrence_days ?? null } : null
    }
    case 'stage': {
      const c = row('SELECT grid_id, column_type, config FROM columns WHERE id = ?') as { grid_id: number; column_type: string; config: string | null } | undefined
      const cfg = c ? stageConfigOf(c) : null
      return c && cfg ? stageShape(portableStage(cfg, db, c.grid_id)) : null
    }
    case 'form': {
      const f = row('SELECT intro, fields, log_activity_type FROM forms WHERE id = ?') as { intro: string | null; fields: string; log_activity_type: string | null } | undefined
      const form = f ? getForm(id) : undefined
      return f ? withMove({ intro: blank(f.intro), log: f.log_activity_type ?? null, fields: json(f.fields) }, movesByNames(db, form?.moves), clearByNames(db, form?.clears)) : null
    }
    case 'report': {
      const r = row('SELECT config FROM report_definitions WHERE id = ?') as { config: string } | undefined
      return r ? { config: json(r.config) } : null
    }
    case 'letter': {
      const l = row('SELECT content FROM letter_templates WHERE id = ?') as { content: string } | undefined
      return l ? { content: l.content } : null
    }
    case 'link': {
      const l = row('SELECT label_backward, cardinality FROM link_types WHERE id = ?')
      return l ? { label_backward: l.label_backward, cardinality: l.cardinality } : null
    }
    case 'requirement': {
      const r = row('SELECT note_types, per_month, period FROM contact_requirements WHERE id = ?') as { note_types: string; per_month: number; period: string | null } | undefined
      if (!r) return null
      const types = json(r.note_types)
      return { note_types: Array.isArray(types) ? [...types].map(String).sort() : [], per_month: r.per_month, period: r.period ?? 'month' }
    }
    case 'note_type': {
      const t = row('SELECT label, icon, color FROM activity_types WHERE id = ?')
      return t ? { label: t.label, icon: t.icon ?? null, color: t.color ?? null } : null
    }
    case 'tip': {
      const t = row('SELECT body, guide FROM template_tips WHERE id = ?') as { body: string; guide: string | null } | undefined
      return t ? tipShape(t.body, tipParts(readTipParts(t.guide))) : null
    }
  }
}

/**
 * What a file's item would be here, in the same shape as dbShape. Rules,
 * forms and reports name columns; they're read against the list it goes on
 * (`gridId`), so a list that isn't here yet gives the file's own settings.
 */
export function fileShape(db: Db, item: FileItem, gridId: number | undefined, gridIds: Record<string, number>): Shape {
  const e = item.entry
  switch (item.kind) {
    case 'list': {
      const l = e as StarterList
      return withExports({ kind: l.kind, description: blank(l.description) }, l.bookkeeperExports ?? [])
    }
    case 'column': {
      const c = e as StarterList['columns'][number]
      const type = madeType(c.column_type)
      return { type: kindOfType(type), description: blank(c.description), default_value: blank(c.default_value), required: fileSaysRequired({ ...c, column_type: type }) ? 1 : 0,
        options: columnOptionLabels({ column_type: type, config: c.config ?? null }), rule: typeof configOf(c.config).alert_rule_name === 'string',
        ...(isWorkedOutType(type) ? { worked_out: fileWorkedOutShape(item.list ?? { columns: [c] }, c) } : {}) }
    }
    case 'rule': {
      const r = e as NonNullable<StarterList['alertRules']>[number]
      const cols = gridId === undefined ? new Map<string, number>()
        : new Map((db.prepare('SELECT id, name FROM columns WHERE grid_id = ?').all(gridId) as Array<{ id: number; name: string }>).map(c => [low(c.name), c.id]))
      const { fields } = resolveRuleFields(r, refersToColumns(r) ? (n => cols.get(low(n))) : () => undefined)
      return ruleShape({ ...r, ...fields })
    }
    case 'checklist': {
      const c = e as NonNullable<StarterList['checklists']>[number]
      return { description: blank(c.description), items: json(c.items), is_recurring: c.is_recurring ? 1 : 0, recurrence_days: c.recurrence_days ?? null }
    }
    case 'stage': {
      const { column: _c, ...stage } = e as NonNullable<StarterList['stage']>
      return stageShape(stage)
    }
    case 'form': {
      const f = e as NonNullable<StarterList['forms']>[number]
      if (gridId === undefined) return withMove({ intro: blank(f.intro), log: f.log_activity_type ?? null, fields: f.fields }, movesShape(f.move === undefined ? [] : Array.isArray(f.move) ? f.move : [f.move]), clearShape(f.clear))
      const { input } = portableFormInput(db, gridId, '', f)
      const fields = z.array(formFieldSchema).safeParse(input.fields)
      return withMove({ intro: blank(input.intro), log: input.log_activity_type, fields: fields.success ? fields.data : input.fields }, movesByNames(db, input.moves), clearByNames(db, input.clears))
    }
    case 'report': {
      const r = e as NonNullable<Starter['reports']>[number]
      if (gridId === undefined) return { config: r.config }
      try {
        const cols = db.prepare('SELECT id, name, column_type, config, is_name_column, position FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Array<{ id: number; name: string; column_type: string; config: string | null; is_name_column: number; position: number }>
        // The owning list alone cannot resolve a deadline report grouped by
        // list. Use the same mapping as the writer, including the other lists.
        const cfg = resolveColumns(r.config, cols, gridId, gridIds) as Record<string, unknown>
        return { config: validateReportConfig(gridId, { ...cfg, ...(r.description ? { about: r.description } : {}) }).config }
      } catch { return { config: null, invalid: true } }
    }
    case 'letter': return { content: (e as { content: string }).content }
    case 'link': {
      const l = e as NonNullable<StarterList['links']>[number]
      return { label_backward: l.label_backward, cardinality: l.cardinality }
    }
    case 'requirement': {
      const r = e as NonNullable<StarterList['requirements']>[number]
      return { note_types: [...r.note_types].sort(), per_month: r.per_month, period: r.period ?? 'month' }
    }
    case 'note_type': {
      const t = e as NonNullable<Starter['activityTypes']>[number]
      return { label: t.label, icon: t.icon ?? null, color: t.color ?? null }
    }
    case 'tip': return tipShape((e as TipEntry).body, tipParts(e as TipEntry))
  }
}

// ── What's remembered ─────────────────────────────────────────────────────────

export interface ProvRow {
  id: number
  template_id: string
  kind: UpdateKind
  item_key: string
  list_key: string | null
  file_name: string
  item_id: number | null
  fingerprint: string | null
  file_fingerprint: string | null
}

export function provenanceOf(db: Db, templateId: string): Map<string, ProvRow> {
  // Older builds could remember a column or report on a second copy of a
  // list under the original's key. Never edit a different list's item.
  // Keep missing rows so a deliberate deletion is still respected.
  const rows = db.prepare(`
    SELECT i.* FROM template_items i
    LEFT JOIN template_items parent ON parent.template_id = i.template_id AND parent.kind = 'list' AND parent.item_key = i.list_key
    LEFT JOIN columns c ON i.kind IN ('column', 'stage') AND c.id = i.item_id
    LEFT JOIN forms f ON i.kind = 'form' AND f.id = i.item_id
    LEFT JOIN report_definitions r ON i.kind = 'report' AND r.id = i.item_id
    LEFT JOIN contact_requirements q ON i.kind = 'requirement' AND q.id = i.item_id
    LEFT JOIN link_types l ON i.kind = 'link' AND l.id = i.item_id
    WHERE i.template_id = ? AND COALESCE(c.grid_id, f.grid_id, r.grid_id, q.grid_id, l.from_grid_id, parent.item_id) IS parent.item_id
  `).all(templateId) as ProvRow[]
  return new Map(rows.map(r => [`${r.kind}:${r.item_key}`, r]))
}

export function sourceOf(db: Db, templateId: string): { name: string; version: number | null; variant: string | null } | undefined {
  if (templateId === SHARED_SETUP_ID) return undefined
  return db.prepare('SELECT name, version, variant FROM template_sources WHERE template_id = ?').get(templateId) as { name: string; version: number | null; variant: string | null } | undefined
}

/** Remember (or refresh) one item; `fp` undefined keeps the fingerprint already stored */
export function rememberItem(db: Db, templateId: string, item: FileItem, itemId: number, fp: string | null | undefined, fileFp: string | null): void {
  db.prepare(`
    INSERT INTO template_items (template_id, kind, item_key, list_key, file_name, item_id, fingerprint, file_fingerprint)
    VALUES (@t, @kind, @key, @list, @name, @id, @fp, @ffp)
    ON CONFLICT (template_id, kind, item_key) DO UPDATE SET list_key = excluded.list_key, file_name = excluded.file_name, item_id = excluded.item_id,
      fingerprint = CASE WHEN @keep THEN template_items.fingerprint ELSE excluded.fingerprint END, file_fingerprint = excluded.file_fingerprint
  `).run({ t: templateId, kind: item.kind, key: item.key, list: item.listKey, name: item.name, id: itemId, fp: fp ?? null, ffp: fileFp, keep: fp === undefined ? 1 : 0 })
}

/** Remember the template itself; the version only ever goes up */
export function rememberSource(db: Db, s: Starter, variant: string | null, updated: boolean): void {
  db.prepare(`
    INSERT INTO template_sources (template_id, name, version, variant, applied_at, updated_at)
    VALUES (?, ?, ?, ?, datetime('now'), CASE WHEN ? THEN datetime('now') END)
    ON CONFLICT (template_id) DO UPDATE SET name = excluded.name,
      version = CASE WHEN excluded.version IS NOT NULL AND (template_sources.version IS NULL OR excluded.version > template_sources.version) THEN excluded.version ELSE template_sources.version END,
      variant = COALESCE(template_sources.variant, excluded.variant),
      updated_at = COALESCE(excluded.updated_at, template_sources.updated_at)
  `).run(s.id, s.name, s.version ?? null, variant, updated ? 1 : 0)
}

/**
 * After a file is applied: remember what it made, by its names in the file.
 * Only items made just now (ids above `before`) count; anything that was
 * already here stays the customer's. An item still remembered from an
 * earlier copy that is still here keeps that record.
 */
export function recordTemplateItems(db: Db, s: Starter, variant: string | null, listKeys: string[], gridIds: Record<string, number>,
  renamed: Record<string, string>, before: Record<ItemTable, number>): void {
  if (SHARED_IDS.has(s.id)) return
  const known = provenanceOf(db, s.id)
  const installed = sourceOf(db, s.id)
  let keys = listKeys
  if (installed && liveListCount(db, s.id)) {
    // Adding lists alongside an existing installation isn't an update.
    // Keep its version and its entire item tree, including missing children.
    // A previously unselected list of the same layout can still join it.
    if (installed.variant && installed.variant !== variant) return
    keys = listKeys.filter(key => !known.has(`list:${key}`))
    if (!keys.length) return
  } else rememberSource(db, s, variant, false)
  for (const item of fileItems(s, variant, keys)) {
    const directListId = item.kind === 'list' ? ownGet(gridIds, item.key) : undefined
    const found = item.kind === 'list' ? (directListId !== undefined ? { id: directListId } : 'none') : findByName(db, item, gridIds, renamed)
    if (typeof found !== 'object' || found.id <= before[KIND_TABLE[item.kind]]) continue
    // A stage is remembered on the column it was set on, which is new with its list
    const prev = known.get(`${item.kind}:${item.key}`)
    if (prev && isAlive(db, prev.kind, prev.item_id)) continue
    const gridId = item.listKey ? ownGet(gridIds, item.listKey) : undefined
    rememberItem(db, s.id, item, found.id, fingerprint(dbShape(db, item.kind, found.id)), fingerprint(fileShape(db, item, gridId, gridIds)))
  }
}

/** The template's lists still here, from what's remembered */
function liveListCount(db: Db, templateId: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM template_items i JOIN grids g ON g.id = i.item_id WHERE i.template_id = ? AND i.kind = 'list' AND ${liveGrid('g')}`).get(templateId) as { n: number }).n
}

/** Can this file update the setup here? (see UpdateOffer) */
export function updateOffer(db: Db, s: Starter, variant?: string): UpdateOffer {
  const fileVersion = s.version ?? null
  if (SHARED_IDS.has(s.id)) return { kind: 'none', installedVersion: null, fileVersion }
  const source = sourceOf(db, s.id)
  if (source && liveListCount(db, s.id) > 0) {
    const installedVersion = source.version
    if (fileVersion === null) return { kind: 'same', installedVersion, fileVersion }
    if (installedVersion === null || fileVersion > installedVersion) return { kind: 'update', installedVersion, fileVersion }
    return { kind: fileVersion === installedVersion ? 'same' : 'older', installedVersion, fileVersion }
  }
  // Set up before Pulse kept track: a versioned file whose lists are here by name
  if (fileVersion !== null && starterLists(s, source?.variant ?? variant).some(l => gridsNamed(db, l.name).length === 1)) {
    return { kind: 'byName', installedVersion: null, fileVersion }
  }
  return { kind: 'none', installedVersion: null, fileVersion }
}

/** The templates this workspace was set up from that still have lists here (Settings) */
export function templateSources(db: Db): TemplateSourceInfo[] {
  const rows = db.prepare('SELECT template_id, name, version, applied_at, updated_at FROM template_sources ORDER BY applied_at, template_id').all() as
    Array<{ template_id: string; name: string; version: number | null; applied_at: string; updated_at: string | null }>
  return rows.filter(r => liveListCount(db, r.template_id) > 0)
    .map(r => ({ id: r.template_id, name: r.name, version: r.version, appliedAt: r.applied_at, updatedAt: r.updated_at }))
}

/** The one template this setup came from, if there is exactly one ("Save my setup" keeps its id and version) */
export function singleTemplateSource(db: Db): { id: string; version: number | null } | null {
  const all = templateSources(db)
  return all.length === 1 && all[0]!.id !== SHARED_SETUP_ID ? { id: all[0]!.id, version: all[0]!.version } : null
}
