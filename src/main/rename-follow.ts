/**
 * Renames that follow. Most of the setup points at columns, links and lists
 * by id, so a rename changes nothing there. A few things name them by NAME:
 *
 * - letters (`{{field:Paid through}}`, `{{linked:Renter.Phone}}`,
 *   `{{used:…}}`, `{{left:…}}`, `{{deadline:…}}`, older `{{paid_through}}`,
 *   and `{{table: Charges | show … | only Status is Paid …}}`), which aren't
 *   tied to a list: placeholders.ts decides what each means in each list;
 * - values that are a choice or a stage: "only when" conditions of deadline
 *   rules, a summary's "only where", a form's fixed and offered answers, its
 *   "only when" and its moves to a stage, report filters, saved views,
 *   saved filters, groupings and color rules;
 * - report filters on a deadline's name, a list's name or a note type;
 * - a setup's help topics and help notes (template_tips.guide): the list
 *   "Take me there" opens, each step's target (a list, column, link, form,
 *   stage or report, by name) and `covers` (a name of a form, report, stage,
 *   rule, letter, checklist or column, followed only when no other thing has
 *   that name);
 * - for a renamed stage, what the board's moves by themselves keep beside
 *   it: the cause ledger's keys (which name the stage a move goes to, so a
 *   record moved back by a person isn't moved again as if the cause were
 *   new) and the log Undo reads ("moved to …"). The moves themselves are in
 *   the stage column's settings, which saveColumnOptions follows.
 *
 * followRenames() wraps the rename itself: it reads what names the old name
 * BEFORE the rename (a letter's placeholder must have meant exactly this
 * thing), renames, and rewrites them in the same transaction. A letter
 * placeholder that could also mean something in another list is left as it
 * was and reported, with "Fix them" ready.
 *
 * Undo: every row changed is kept here (main's memory, the newest MAX_KEPT,
 * cleared when the database closes) with what it was before and after. When
 * a rename is exactly the reverse of a kept one (the rename's own Undo), the
 * rows go back to what they were instead of being followed again, and the
 * same rename again (Redo) puts the kept "after" back. So Undo restores
 * exactly, with no change to how any rename is undone in the window.
 */
import { randomUUID } from 'crypto'
import { getDb, registerCloseHook } from './database'
import { patternColumns, placeholderKeys, placeholderKnown, placeholderRef, placeholderScope, replacePlaceholders, type PlaceholderRef, type PlaceholderScope } from './placeholders'
import { writeTableBlock, type TableBlock, type TableCondition } from '../shared/letterTable'
import { linkColumnSpecs } from '../shared/links'
import { liveGrid } from '../shared/liveRecords'
import { columnOptionLabels, stageColumnOf, stageConfigOf } from '../shared/stages'
import { AUTO_MOVE_LEDGER_PREFIX, AUTO_MOVE_LOG_PREFIX } from '../shared/autoMoves'
import { FORM_CLEAR_PREFIX, FORM_MOVE_PREFIX } from '../shared/forms'
import { FOLLOWER_KINDS, type FollowerKind, type LeftBehind, type RenameNotice, type RenamedKind } from '../shared/renameFollow'

export type Renamed =
  | { kind: 'column'; columnId: number; gridId: number; from: string; to: string }
  | { kind: 'link'; linkTypeId: number; side: 'forward' | 'backward'; from: string; to: string }
  | { kind: 'choice'; columnId: number; gridId: number; from: string; to: string }
  | { kind: 'list'; gridId: number; from: string; to: string }
  | { kind: 'form'; formId: number; from: string; to: string }
  | { kind: 'report'; reportId: number; from: string; to: string }
  | { kind: 'note_type'; key: string; from: string; to: string }

// ── Where names are kept: fixed here, never named by the window ──────────────

const STORES = {
  letter: { table: 'letter_templates', key: 'id', field: 'content' },
  report: { table: 'report_definitions', key: 'id', field: 'config' },
  rule: { table: 'alert_rules', key: 'id', field: 'rule_condition' },
  ruleConfig: { table: 'alert_rules', key: 'id', field: 'rule_config' },
  columnConfig: { table: 'columns', key: 'id', field: 'config' },
  columnFormat: { table: 'columns', key: 'id', field: 'conditional_format' },
  cellFormat: { table: 'cell_formats', key: 'rowid', field: 'rules' },
  form: { table: 'forms', key: 'id', field: 'fields' },
  setting: { table: 'settings', key: 'key', field: 'value' },
  view: { table: 'saved_views', key: 'id', field: 'config' },
  filter: { table: 'saved_filters', key: 'id', field: 'filter_config' },
  tip: { table: 'template_tips', key: 'id', field: 'guide' },
} as const
type Store = keyof typeof STORES

/** One stored value rewritten: what it was and what it became; `quiet`: kept for the app itself, not counted in the notice */
interface Change { store: Store; key: number | string; before: string; after: string; follower: FollowerKind; quiet?: true }

interface Kept {
  renames: Renamed[]
  changes: Change[]
  /** Rewrites waiting for "Fix them" (before = as the rename left it) */
  fixes: Change[]
  state: 'done' | 'undone'
}

export const MAX_KEPT = 200
const kept = new Map<string, Kept>()
registerCloseHook(() => kept.clear())

/** Where a notice goes once the rename is saved (ipc-rename.ts sends it to the window) */
let sink: ((n: RenameNotice) => void) | null = null
export function setRenameNoticeSink(fn: ((n: RenameNotice) => void) | null): void { sink = fn }

const norm = (s: string): string => s.trim().toLowerCase()
const snake = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')

function readStore(store: Store, key: number | string): string | null {
  const s = STORES[store]
  return (getDb().prepare(`SELECT ${s.field} AS v FROM ${s.table} WHERE ${s.key} = ?`).get(key) as { v: string | null } | undefined)?.v ?? null
}
function writeStore(store: Store, key: number | string, value: string): void {
  const s = STORES[store]
  getDb().prepare(`UPDATE ${s.table} SET ${s.field} = ? WHERE ${s.key} = ?`).run(value, key)
}

const renameKey = (r: Renamed): string => {
  switch (r.kind) {
    case 'column': case 'choice': return `${r.kind}:${r.columnId}`
    case 'link': return `link:${r.linkTypeId}:${r.side}`
    case 'list': return `list:${r.gridId}`
    case 'form': return `form:${r.formId}`
    case 'report': return `report:${r.reportId}`
    case 'note_type': return `note_type:${r.key}`
  }
}
const sameRenames = (a: Renamed[], b: Array<{ k: string; from: string; to: string }>): boolean => {
  if (a.length !== b.length) return false
  const sig = (xs: Array<{ k: string; from: string; to: string }>) => xs.map(x => `${x.k}\u0000${x.from}\u0000${x.to}`).sort().join('\u0001')
  return sig(a.map(r => ({ k: renameKey(r), from: r.from, to: r.to }))) === sig(b)
}

// ── Letters ─────────────────────────────────────────────────────────────────

interface LetterCtx { lists: Array<{ id: number; name: string }>; scope: (id: number) => PlaceholderScope; columnName: (id: number) => string | undefined }

/** Whether a placeholder's text could name what's renamed (a cheap first look) */
function mentions(key: string, renames: Renamed[]): boolean {
  const k = norm(key)
  return renames.some(r => k.includes(norm(r.from)) || (r.kind === 'column' && key === snake(r.from)))
}

/** The list at the other end of the link column `linkName` of list `gridId`, or null */
function farListOf(gridId: number, linkName: string): number | null {
  const c = getDb().prepare("SELECT id, name, column_type, config FROM columns WHERE grid_id = ? AND column_type = 'link' AND lower(trim(name)) = lower(trim(?))").get(gridId, linkName) as { id: number; name: string; column_type: string; config: string | null } | undefined
  const spec = c ? linkColumnSpecs([c])[0] : undefined
  const type = spec ? getDb().prepare('SELECT from_grid_id, to_grid_id FROM link_types WHERE id = ?').get(spec.typeId) as { from_grid_id: number; to_grid_id: number } | undefined : undefined
  return spec && type ? (spec.direction === 'forward' ? type.to_grid_id : type.from_grid_id) : null
}

/** A table block with the renames applied; null when none touches it */
function renamedTable(ref: Extract<PlaceholderRef, { kind: 'table' }>, ownGrid: number, renames: Renamed[], ctx: LetterCtx): TableBlock | null {
  const b: TableBlock = structuredClone(ref.block)
  let changed = false
  const other = ref.link?.otherGrid ?? null
  // Each condition, and each of its "or" ones, with `fn` applied
  const eachCond = (cs: TableCondition[], fn: (c: TableCondition) => TableCondition): TableCondition[] =>
    cs.map(c => { const top = fn(c); return top.or ? { ...top, or: top.or.map(fn) } : top })
  for (const r of renames) {
    if (r.kind === 'link' && ref.link && ref.link.linkTypeId === r.linkTypeId && ref.link.side === r.side) { b.link = r.to; changed = true }
    if (r.kind === 'link' && b.sources && ref.sources) {
      b.sources = b.sources.map((s, i) => {
        const l = ref.sources![i]
        if (!l || l.linkTypeId !== r.linkTypeId || l.side !== r.side) return s
        changed = true
        return { ...s, link: r.to }
      })
    }
    if (r.kind === 'column') {
      const name = (n: string): string => { if (norm(n) === norm(r.from)) { changed = true; return r.to } return n }
      // A column one link away, "System.Address": the link column is on the linked list, the column on the list beyond
      const farOn = (otherGrid: number | null) => (n: string): string => {
        const dot = n.indexOf('.')
        if (dot < 0 || otherGrid === null) return n
        const head = n.slice(0, dot), tail = n.slice(dot + 1)
        if (r.gridId === otherGrid && norm(head) === norm(r.from)) { changed = true; return `${r.to}.${tail}` }
        if (r.gridId !== otherGrid && r.gridId !== ownGrid && norm(tail) === norm(r.from) && farListOf(otherGrid, head) === r.gridId) { changed = true; return `${head}.${r.to}` }
        return n
      }
      b.show = b.show.map(farOn(other))
      if (r.gridId === other && !b.sources) {
        b.show = b.show.map(name)
        b.only = eachCond(b.only, c => ({ ...c, column: name(c.column) }))
        if (b.period) b.period = { ...b.period, column: name(b.period.column) }
        if (b.sort) b.sort = { ...b.sort, column: name(b.sort.column) }
        b.totals = b.totals.map(name)
        if (b.running) b.running = { ...b.running, column: name(b.running.column), minus: b.running.minus === null ? null : name(b.running.minus) }
      }
      // A merged table's links each name columns of their own list
      if (b.sources && ref.sources) {
        b.sources = b.sources.map((s, i) => {
          const og = ref.sources![i]?.otherGrid ?? null
          const about = s.about === null ? null : farOn(og)(s.about)
          if (r.gridId !== og) return { ...s, about }
          return { ...s, date: name(s.date), amount: name(s.amount), about: about === null ? null : name(about), only: eachCond(s.only, c => ({ ...c, column: name(c.column) })) }
        })
      }
      if (r.gridId === ownGrid) {
        b.then = b.then.map(t => ({ ...t, column: name(t.column) }))
        if (b.period?.from !== undefined) b.period = { ...b.period, from: name(b.period.from) }
        if (b.period?.to !== undefined) b.period = { ...b.period, to: name(b.period.to) }
        if (b.carried?.from) b.carried = { ...b.carried, from: name(b.carried.from) }
      }
    }
    if (r.kind === 'choice') {
      const colName = ctx.columnName(r.columnId)
      if (colName === undefined) continue
      const choice = (c: TableCondition): TableCondition => {
        if (norm(c.column) !== norm(colName)) return c
        if (c.values) {
          if (!c.values.some(v => norm(v) === norm(r.from))) return c
          changed = true
          return { ...c, values: c.values.map(v => norm(v) === norm(r.from) ? r.to : v) }
        }
        if (c.value === null || norm(c.value) !== norm(r.from)) return c
        changed = true
        return { ...c, value: r.to }
      }
      if (r.gridId === other && !b.sources) b.only = eachCond(b.only, choice)
      if (b.sources && ref.sources) b.sources = b.sources.map((s, i) => ref.sources![i]?.otherGrid === r.gridId ? { ...s, only: eachCond(s.only, choice) } : s)
    }
  }
  return changed ? b : null
}

/**
 * Whether a table block names this column (of list `column.gridId`) anywhere: shown, picked by,
 * sorted, totalled, a line under it. The same reading a rename of the column uses, so the
 * column's delete warning and a rename can't disagree about which tables use it.
 */
export function tableNamesColumn(ref: Extract<PlaceholderRef, { kind: 'table' }>, ownGrid: number, column: { id: number; gridId: number; name: string }): boolean {
  const probe: Renamed = { kind: 'column', columnId: column.id, gridId: column.gridId, from: column.name, to: '\u0000' }
  return renamedTable(ref, ownGrid, [probe], { lists: [], scope: placeholderScope, columnName: () => undefined }) !== null
}

/** The placeholder with the renames applied, as a whole `{{…}}`; null when it isn't about what's renamed */
function renamedPlaceholder(ref: PlaceholderRef, ownGrid: number, renames: Renamed[], ctx: LetterCtx): string | null {
  switch (ref.kind) {
    case 'other': return null
    case 'column': {
      const r = renames.find(x => x.kind === 'column' && x.columnId === ref.columnId)
      return r ? `{{${ref.form === 'snake' ? 'field' : ref.form}:${r.to}}}` : null
    }
    case 'linked': {
      const link = renames.find(x => x.kind === 'link' && x.linkTypeId === ref.linkTypeId && x.side === ref.side)
      const col = ref.columnId === null ? undefined : renames.find(x => x.kind === 'column' && x.columnId === ref.columnId)
      if (!link && !col) return null
      return `{{linked:${link ? link.to : ref.label}.${col ? col.to : ref.field}}}`
    }
    case 'if': {
      const inner = renamedPlaceholder(ref.inner, ownGrid, renames, ctx)
      return inner ? `{{if ${inner.slice(2, -2)}}}` : null
    }
    case 'table': {
      const b = renamedTable(ref, ownGrid, renames, ctx)
      return b ? writeTableBlock(b) : null
    }
  }
}

/**
 * What each letter becomes. A placeholder is rewritten when, in every list
 * the letter could be for, it means exactly the thing renamed; when it means
 * that in one list and something else in another, it's left and reported.
 * A letter's lists are those it fills in for completely, or every list when
 * it fills in for none (a placeholder typed wrong elsewhere in it).
 */
function planLetters(renames: Renamed[], ctx: LetterCtx): { changes: Change[]; fixes: Change[]; left: LeftBehind[] } {
  const changes: Change[] = [], fixes: Change[] = [], left: LeftBehind[] = []
  const letters = getDb().prepare('SELECT id, name, content FROM letter_templates ORDER BY id').all() as Array<{ id: number; name: string; content: string }>
  for (const letter of letters) {
    const keys = placeholderKeys(letter.content)
    const relevant = keys.filter(k => mentions(k, renames))
    if (!relevant.length) continue
    const fitting = ctx.lists.filter(l => keys.every(k => placeholderKnown(k, ctx.scope(l.id))))
    const candidates = fitting.length ? fitting : ctx.lists
    const sure = new Map<string, string>(), unsure = new Map<string, string>()
    const alsoIn = new Set<string>()
    for (const key of relevant) {
      const touching: string[] = []
      const others: string[] = []
      for (const l of candidates) {
        const ref = placeholderRef(key, ctx.scope(l.id))
        if (!ref) continue
        const next = renamedPlaceholder(ref, l.id, renames, ctx)
        if (next === null) others.push(l.name)
        else touching.push(next)
      }
      if (!touching.length) continue
      if (!others.length && new Set(touching).size === 1) sure.set(key, touching[0]!)
      else { unsure.set(key, touching[0]!); others.forEach(o => alsoIn.add(o)) }
    }
    const auto = sure.size ? replacePlaceholders(letter.content, k => sure.get(k) ?? null) : letter.content
    if (auto !== letter.content) changes.push({ store: 'letter', key: letter.id, before: letter.content, after: auto, follower: 'letter' })
    if (unsure.size) {
      const fixed = replacePlaceholders(auto, k => unsure.get(k) ?? null)
      if (fixed !== auto) {
        fixes.push({ store: 'letter', key: letter.id, before: auto, after: fixed, follower: 'letter' })
        const where = [...alsoIn]
        left.push({
          kind: 'letter', id: letter.id, name: letter.name,
          why: where.length ? `It could also be about ${where.length === 1 ? `“${where[0]}”` : `${where.slice(0, -1).map(w => `“${w}”`).join(', ')} and “${where[where.length - 1]}”`}, which has its own “${renames[0]!.from}”.` : `Pulse can't tell which one it means.`,
        })
      }
    }
  }
  return { changes, fixes, left }
}

/**
 * {{dob}}, {{age}} and {{medicaid_cin}} find their column by a pattern in its
 * name (patternColumns), so they can't simply follow a rename. They're kept
 * for the letters that use them; when a rename takes the column out of the
 * pattern, the letter is listed with why, and "Fix them" makes {{dob}} and
 * {{medicaid_cin}} name the column itself ({{age}} has no such form: it says so).
 */
function planPatternPlaceholders(renames: Array<Extract<Renamed, { kind: 'column' }>>, ctx: LetterCtx, changes: Change[], fixes: Change[], left: LeftBehind[]): void {
  if (!renames.length) return
  const letters = getDb().prepare('SELECT id, name, content FROM letter_templates ORDER BY id').all() as Array<{ id: number; name: string; content: string }>
  for (const r of renames) {
    const cols = ctx.scope(r.gridId).columns
    const before = patternColumns(cols)
    const after = patternColumns(cols.map(c => (c.id === r.columnId ? { ...c, name: r.to } : c)))
    const lost = {
      dob: before.dob?.id === r.columnId && after.dob?.id !== r.columnId ? after.dob ?? null : undefined,
      cin: before.cin?.id === r.columnId && after.cin?.id !== r.columnId ? after.cin ?? null : undefined,
    }
    if (lost.dob === undefined && lost.cin === undefined) continue
    for (const letter of letters) {
      const keys = placeholderKeys(letter.content)
      const uses = { dob: lost.dob !== undefined && keys.includes('dob'), age: lost.dob !== undefined && keys.includes('age'), cin: lost.cin !== undefined && keys.includes('medicaid_cin') }
      if (!uses.dob && !uses.age && !uses.cin) continue
      // Only a letter that fills in for this list (or for none, as letters are matched elsewhere)
      const fits = ctx.lists.filter(l => keys.every(k => placeholderKnown(k, ctx.scope(l.id))))
      if (fits.length && !fits.some(l => l.id === r.gridId)) continue
      const instead = (c: { name: string } | null | undefined) => (c ? `, so it would use “${c.name}” instead` : ', so it would be blank')
      const parts: string[] = []
      if (uses.dob || uses.age) parts.push(`It uses ${[uses.dob ? '{{dob}}' : '', uses.age ? '{{age}}' : ''].filter(Boolean).join(' and ')}, which find the birth date by a column with “birth” or “DOB” in its name; “${r.to}” has neither${instead(lost.dob)}.`)
      if (uses.cin) parts.push(`It uses {{medicaid_cin}}, which finds a column with “Medicaid” or “CIN” in its name; “${r.to}” has neither${instead(lost.cin)}.`)
      if (uses.dob || uses.cin) parts.push(`“Fix them” makes ${uses.dob && uses.cin ? 'them' : 'it'} name “${r.to}” itself.`)
      if (uses.age) parts.push(`{{age}} can't name a column: keep “birth” or “DOB” in the name, or add an Age column and use it instead.`)
      left.push({ kind: 'letter', id: letter.id, name: letter.name, why: parts.join(' ') })
      if (!uses.dob && !uses.cin) continue
      const field = `{{field:${r.to}}}`
      const fixOf = fixes.find(f => f.store === 'letter' && f.key === letter.id)
      const base = fixOf?.after ?? changes.find(c => c.store === 'letter' && c.key === letter.id)?.after ?? letter.content
      const fixed = replacePlaceholders(base, k => (uses.dob && k === 'dob') || (uses.cin && k === 'medicaid_cin') ? field : null)
      if (fixed === base) continue
      if (fixOf) fixOf.after = fixed
      else fixes.push({ store: 'letter', key: letter.id, before: base, after: fixed, follower: 'letter' })
    }
  }
}

// ── Values kept in settings (JSON) ─────────────────────────────────────────

const parse = (raw: string | null): unknown => { if (!raw) return undefined; try { return JSON.parse(raw) as unknown } catch { return undefined } }

/** Filters and color rules that compare a whole value (equals / is), so a renamed choice is still the one they mean */
const WHOLE_VALUE_OPS = new Set(['equals', 'not_equals', 'is', 'is_not', 'on_date'])

/**
 * A copy of `v` with the renamed choices of `columnId` changed wherever the
 * setup holds one: `values` beside a column id (rule conditions, a summary's
 * "only where", a form's "only when"), a filter's or color rule's `value`, a
 * grouping's buckets, a form question's fixed and offered answers. `self`: a
 * color rule kept on the column itself tests that column.
 */
function mapChoices(v: unknown, columnId: number, map: Map<string, string>, self = false): unknown {
  const m = (s: unknown): unknown => typeof s === 'string' && map.has(norm(s)) ? map.get(norm(s)) : s
  if (Array.isArray(v)) return v.map(x => mapChoices(x, columnId, map, self))
  if (!v || typeof v !== 'object') return v
  const o: Record<string, unknown> = { ...(v as Record<string, unknown>) }
  const cid = o.columnId ?? o.column_id ?? o.sourceColumnId ?? (self && o.sourceType === 'self' ? columnId : undefined)
  if (cid === columnId) {
    if (Array.isArray(o.values)) o.values = o.values.map(m)
    if (typeof o.value === 'string' && typeof o.operator === 'string' && WHOLE_VALUE_OPS.has(o.operator)) o.value = m(o.value)
    if (Array.isArray(o.buckets)) o.buckets = o.buckets.map(b => b && typeof b === 'object' && Array.isArray((b as { values?: unknown }).values) ? { ...b, values: (b as { values: unknown[] }).values.map(m) } : b)
    if (o.kind === 'column') {
      if (typeof o.fixed === 'string') o.fixed = m(o.fixed)
      if (Array.isArray(o.offer)) o.offer = o.offer.map(m)
    }
  }
  for (const [k, x] of Object.entries(o)) {
    if (x && typeof x === 'object' && !(cid === columnId && (k === 'values' || k === 'buckets' || k === 'offer'))) o[k] = mapChoices(x, columnId, map, self)
  }
  return o
}

/** A report's filters with `fn` applied to each (field, value) of a whole-value filter */
function mapReportFilters(cfg: unknown, fn: (field: string, value: string) => string): unknown {
  if (!cfg || typeof cfg !== 'object') return cfg
  const o = { ...(cfg as Record<string, unknown>) }
  const each = (fs: unknown) => Array.isArray(fs) ? fs.map(f => {
    if (!f || typeof f !== 'object') return f
    const x = f as { field?: unknown; operator?: unknown; value?: unknown }
    if (typeof x.field !== 'string' || typeof x.value !== 'string' || typeof x.operator !== 'string' || !WHOLE_VALUE_OPS.has(x.operator)) return f
    const next = fn(x.field, x.value)
    return next === x.value ? f : { ...x, value: next }
  }) : fs
  if ('filters' in o) o.filters = each(o.filters)
  if ('anyOf' in o) o.anyOf = each(o.anyOf)
  return o
}

/** Collects JSON rewrites: each stored value read (or as an earlier step left it), changed, and kept only when it changed */
function jsonChange(out: Change[], store: Store, key: number | string, raw: string | null, follower: FollowerKind, fn: (v: unknown) => unknown, quiet = false): void {
  if (raw === null) return
  const prev = out.find(c => c.store === store && c.key === key)
  const v = parse(prev ? prev.after : raw)
  if (v === undefined) return
  const after = JSON.stringify(fn(v))
  if (after === JSON.stringify(v)) return
  if (prev) prev.after = after
  else out.push({ store, key, before: raw, after, follower, ...(quiet ? { quiet: true as const } : {}) })
}

function planChoices(renames: Array<Extract<Renamed, { kind: 'choice' }>>, out: Change[]): void {
  const db = getDb()
  const byColumn = new Map<number, { gridId: number; map: Map<string, string> }>()
  for (const r of renames) {
    const e = byColumn.get(r.columnId) ?? { gridId: r.gridId, map: new Map<string, string>() }
    e.map.set(norm(r.from), r.to)
    byColumn.set(r.columnId, e)
  }
  for (const [columnId, { gridId, map }] of byColumn) {
    const choices = (v: unknown) => mapChoices(v, columnId, map)
    for (const r of db.prepare('SELECT id, rule_condition FROM alert_rules WHERE rule_condition IS NOT NULL').all() as Array<{ id: number; rule_condition: string }>) jsonChange(out, 'rule', r.id, r.rule_condition, 'rule', choices)
    // "Show as missing only when Role is Volunteer" (missingWhen, and its `and`) lives in the rule's settings
    for (const r of db.prepare('SELECT id, rule_config FROM alert_rules WHERE rule_config IS NOT NULL').all() as Array<{ id: number; rule_config: string }>) jsonChange(out, 'ruleConfig', r.id, r.rule_config, 'rule', choices)
    for (const c of db.prepare("SELECT id, config FROM columns WHERE column_type = 'summary'").all() as Array<{ id: number; config: string | null }>) jsonChange(out, 'columnConfig', c.id, c.config, 'column', choices)
    for (const f of db.prepare('SELECT id, fields FROM forms').all() as Array<{ id: number; fields: string }>) jsonChange(out, 'form', f.id, f.fields, 'form', choices)
    // A form's moves name stages of the list they move records on
    const stageColumnOfList = new Map<number, number | null>()
    const stageColumn = (g: number): number | null => {
      if (!stageColumnOfList.has(g)) stageColumnOfList.set(g, stageColumnOf(db.prepare('SELECT id, column_type, config FROM columns WHERE grid_id = ? ORDER BY position').all(g) as Array<{ id: number; column_type: string; config: string | null }>)?.id ?? null)
      return stageColumnOfList.get(g)!
    }
    const otherOf = (linkColumnId: number): number | null => {
      const c = db.prepare("SELECT c.grid_id, c.config FROM columns c WHERE c.id = ? AND c.column_type = 'link'").get(linkColumnId) as { grid_id: number; config: string | null } | undefined
      const cfg = parse(c?.config ?? null) as { link_type_id?: number; direction?: string } | undefined
      if (!cfg?.link_type_id) return null
      const lt = db.prepare('SELECT from_grid_id, to_grid_id FROM link_types WHERE id = ?').get(cfg.link_type_id) as { from_grid_id: number; to_grid_id: number } | undefined
      return lt ? (cfg.direction === 'backward' ? lt.from_grid_id : lt.to_grid_id) : null
    }
    const m = (s: unknown) => typeof s === 'string' && map.has(norm(s)) ? map.get(norm(s)) : s
    const moves = db.prepare('SELECT key, value FROM settings WHERE substr(key, 1, ?) = ?').all(FORM_MOVE_PREFIX.length, FORM_MOVE_PREFIX) as Array<{ key: string; value: string }>
    for (const s of moves) {
      const formGrid = (db.prepare('SELECT grid_id FROM forms WHERE id = ?').get(Number(s.key.slice(FORM_MOVE_PREFIX.length))) as { grid_id: number } | undefined)?.grid_id
      if (formGrid === undefined) continue
      // Kept as one move, or a list of them
      const move = (mv: unknown): unknown => {
        if (!mv || typeof mv !== 'object') return mv
        const x = mv as { linkColumnId?: number; stage?: unknown; onlyFrom?: unknown }
        const target = typeof x.linkColumnId === 'number' ? otherOf(x.linkColumnId) : formGrid
        if (target === null || stageColumn(target) !== columnId) return mv
        return { ...x, stage: m(x.stage), ...(Array.isArray(x.onlyFrom) ? { onlyFrom: x.onlyFrom.map(m) } : {}) }
      }
      jsonChange(out, 'setting', s.key, s.value, 'form', v => choices(Array.isArray(v) ? v.map(move) : move(v)))
    }
    // A form's emptying "only when Status is Paid" names a choice of a question on the form
    for (const s of db.prepare('SELECT key, value FROM settings WHERE substr(key, 1, ?) = ?').all(FORM_CLEAR_PREFIX.length, FORM_CLEAR_PREFIX) as Array<{ key: string; value: string }>) {
      jsonChange(out, 'setting', s.key, s.value, 'form', choices)
    }
    // Report filters on this column, on this list or through a link
    // "col:12", or "lnk:7:12" (column 12 through link column 7)
    const isField = (f: string): boolean => {
      const parts = f.split(':')
      return (parts[0] === 'col' && parts[1] === String(columnId)) || (parts[0] === 'lnk' && parts[2] === String(columnId))
    }
    for (const r of db.prepare('SELECT id, config FROM report_definitions').all() as Array<{ id: number; config: string }>) {
      jsonChange(out, 'report', r.id, r.config, 'report', v => mapReportFilters(v, (f, value) => isField(f) && map.has(norm(value)) ? map.get(norm(value))! : value))
    }
    for (const r of db.prepare('SELECT id, config FROM saved_views WHERE grid_id = ?').all(gridId) as Array<{ id: number; config: string }>) jsonChange(out, 'view', r.id, r.config, 'view', choices)
    for (const r of db.prepare('SELECT id, filter_config FROM saved_filters WHERE grid_id = ?').all(gridId) as Array<{ id: number; filter_config: string }>) jsonChange(out, 'filter', r.id, r.filter_config, 'filter', choices)
    const groups = db.prepare('SELECT value FROM settings WHERE key = ?').get(`custom_groups_${gridId}`) as { value: string } | undefined
    jsonChange(out, 'setting', `custom_groups_${gridId}`, groups?.value ?? null, 'group', choices)
    for (const c of db.prepare('SELECT id, conditional_format FROM columns WHERE grid_id = ?').all(gridId) as Array<{ id: number; conditional_format: string | null }>) {
      jsonChange(out, 'columnFormat', c.id, c.conditional_format, 'format', v => mapChoices(v, columnId, map, c.id === columnId))
    }
    for (const f of db.prepare('SELECT cf.rowid AS k, cf.column_id, cf.rules FROM cell_formats cf JOIN rows r ON r.id = cf.row_id WHERE r.grid_id = ?').all(gridId) as Array<{ k: number; column_id: number; rules: string }>) {
      jsonChange(out, 'cellFormat', f.k, f.rules, 'format', v => mapChoices(v, columnId, map, f.column_id === columnId))
    }
  }
}

// ── A renamed stage: the moves' ledger and log ──────────────────────────────

/** A ledger key's move part ends with the stage it goes to: "12|o:5:Past due", "12|s:5:1:Past due", "12|n:5:lte:0:Past due" */
const LEDGER_KEY = /^(\d+\|(?:o:\d+|s:\d+:\d+|n:\d+:[a-z]+:[^:]+):)(.*)$/s
/** The same, for a log entry's `move` (no record id) */
const MOVE_KEY = /^((?:o:\d+|s:\d+:\d+|n:\d+:[a-z]+:[^:]+):)(.*)$/s

function planBoardMoves(renames: Array<Extract<Renamed, { kind: 'choice' }>>, out: Change[]): void {
  const db = getDb()
  for (const columnId of new Set(renames.map(r => r.columnId))) {
    const gridId = renames.find(r => r.columnId === columnId)!.gridId
    const stageCol = stageColumnOf(db.prepare('SELECT id, column_type, config FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Array<{ id: number; column_type: string; config: string | null }>)
    if (stageCol?.id !== columnId) continue
    const map = new Map(renames.filter(r => r.columnId === columnId).map(r => [r.from, r.to]))
    const stage = (s: unknown) => (typeof s === 'string' && map.has(s) ? map.get(s)! : s)
    const key = (k: string, re: RegExp) => { const m = re.exec(k); return m && map.has(m[2]!) ? `${m[1]}${map.get(m[2]!)}` : k }
    const ledgerKey = `${AUTO_MOVE_LEDGER_PREFIX}${columnId}`
    const ledger = db.prepare('SELECT value FROM settings WHERE key = ?').get(ledgerKey) as { value: string } | undefined
    jsonChange(out, 'setting', ledgerKey, ledger?.value ?? null, 'column', v => (v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [key(k, LEDGER_KEY), x])) : v), true)
    const logs = db.prepare('SELECT key, value FROM settings WHERE substr(key, 1, ?) = ?').all(AUTO_MOVE_LOG_PREFIX.length, AUTO_MOVE_LOG_PREFIX) as Array<{ key: string; value: string }>
    for (const l of logs) {
      jsonChange(out, 'setting', l.key, l.value, 'column', v => {
        const e = v as { columnId?: unknown; to?: unknown; from?: unknown; move?: unknown; result?: { previous?: unknown } } | null
        if (!e || typeof e !== 'object' || e.columnId !== columnId) return v
        return {
          ...e, to: stage(e.to), from: stage(e.from),
          ...(typeof e.move === 'string' ? { move: key(e.move, MOVE_KEY) } : {}),
          ...(e.result && typeof e.result === 'object' ? { result: { ...e.result, previous: stage(e.result.previous) } } : {}),
        }
      }, true)
    }
  }
}

// ── Help topics a setup carries, and help notes written here ────────────────

interface TipTarget { list?: string; column?: string; form?: string; stage?: string; report?: string; firstRecord?: boolean }
interface TipPartsLike { list?: string; steps?: Array<{ target?: TipTarget }>; covers?: string[] }

/**
 * Template tips and help notes point at things by name. Each rename is
 * matched to the list it is in (a step names its list), so a column "Status"
 * renamed in Units doesn't touch a step at "Status" in Renters. `covers`
 * names have no list: one follows only when nothing else here has that name.
 */
function planHelpTips(renames: Renamed[], out: Change[]): void {
  const db = getDb()
  const tips = db.prepare('SELECT id, guide FROM template_tips WHERE guide IS NOT NULL ORDER BY id').all() as Array<{ id: number; guide: string }>
  if (!tips.length) return
  const gridName = (id: number): string | undefined => (db.prepare('SELECT name FROM grids WHERE id = ?').get(id) as { name: string } | undefined)?.name
  // Every name a `covers` entry could mean, and how many things have it
  const names = new Map<string, number>()
  const count = (n: string | null | undefined) => { if (n) names.set(norm(n), (names.get(norm(n)) ?? 0) + 1) }
  for (const sql of [
    `SELECT name AS n FROM forms`, `SELECT name AS n FROM report_definitions`, `SELECT name AS n FROM alert_rules`,
    `SELECT name AS n FROM letter_templates`, `SELECT name AS n FROM checklist_templates`, "SELECT name AS n FROM columns WHERE column_type != 'link'",
  ]) for (const r of db.prepare(sql).all() as Array<{ n: string | null }>) count(r.n)
  for (const c of db.prepare("SELECT column_type, config FROM columns WHERE config IS NOT NULL").all() as Array<{ column_type: string; config: string | null }>) {
    if (stageConfigOf(c)) for (const v of columnOptionLabels(c)) count(v)
  }
  const unique = (n: string) => (names.get(norm(n)) ?? 0) === 1
  // What each rename means for a step's target: the list it is in, and which field names it
  type Hit = { list: string | null; field: 'list' | 'column' | 'form' | 'stage' | 'report'; from: string; to: string; covers: boolean }
  const hits: Hit[] = []
  for (const r of renames) {
    switch (r.kind) {
      case 'list': hits.push({ list: null, field: 'list', from: r.from, to: r.to, covers: false }); break
      case 'column': hits.push({ list: gridName(r.gridId) ?? null, field: 'column', from: r.from, to: r.to, covers: unique(r.from) }); break
      case 'link': {
        const lt = db.prepare('SELECT from_grid_id, to_grid_id FROM link_types WHERE id = ?').get(r.linkTypeId) as { from_grid_id: number; to_grid_id: number } | undefined
        if (lt) hits.push({ list: gridName(r.side === 'forward' ? lt.from_grid_id : lt.to_grid_id) ?? null, field: 'column', from: r.from, to: r.to, covers: false })
        break
      }
      case 'choice': {
        const stageCol = stageColumnOf(db.prepare('SELECT id, column_type, config FROM columns WHERE grid_id = ? ORDER BY position').all(r.gridId) as Array<{ id: number; column_type: string; config: string | null }>)
        if (stageCol?.id === r.columnId) hits.push({ list: gridName(r.gridId) ?? null, field: 'stage', from: r.from, to: r.to, covers: unique(r.from) })
        break
      }
      case 'form': {
        const f = db.prepare('SELECT grid_id FROM forms WHERE id = ?').get(r.formId) as { grid_id: number } | undefined
        if (f) hits.push({ list: gridName(f.grid_id) ?? null, field: 'form', from: r.from, to: r.to, covers: unique(r.from) })
        break
      }
      case 'report': {
        const reports = (db.prepare('SELECT name FROM report_definitions').all() as Array<{ name: string }>).filter(x => norm(x.name) === norm(r.from)).length
        hits.push({ list: null, field: 'report', from: r.from, to: r.to, covers: reports === 1 && unique(r.from) })
        break
      }
      case 'note_type': break
    }
  }
  if (!hits.length) return
  const same = (a: string | undefined, b: string) => a !== undefined && norm(a) === norm(b)
  for (const tip of tips) {
    jsonChange(out, 'tip', tip.id, tip.guide, 'tip', v => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return v
      const p = structuredClone(v) as TipPartsLike
      for (const h of hits) {
        if (h.field === 'list' && same(p.list, h.from)) p.list = h.to
        for (const step of p.steps ?? []) {
          const t = step.target
          if (!t || typeof t !== 'object') continue
          if (h.field === 'list') { if (same(t.list, h.from)) t.list = h.to; continue }
          if (h.field === 'report') { if (same(t.report, h.from)) t.report = h.to; continue }
          if (h.list === null || !same(t.list, h.list)) continue
          if (same(t[h.field], h.from)) t[h.field] = h.to
        }
        if (h.covers && Array.isArray(p.covers)) p.covers = p.covers.map(c => (typeof c === 'string' && same(c, h.from) ? h.to : c))
      }
      return p
    })
  }
}

/** Report filters that name a deadline, a list or a note type, by its name */
function planReportNames(renames: Renamed[], out: Change[], left: LeftBehind[], fixes: Change[]): void {
  const db = getDb()
  const reports = db.prepare('SELECT id, name, grid_id, config FROM report_definitions ORDER BY id').all() as Array<{ id: number; name: string; grid_id: number; config: string }>
  const deadlineCols = (gridIds: number[]) => (db.prepare(`SELECT id, name, column_type, config FROM columns WHERE grid_id IN (${gridIds.map(() => '?').join(',')})`).all(...gridIds) as Array<{ id: number; name: string; column_type: string; config: string | null }>)
    .filter(c => c.column_type === 'deadline' || /"alert_rule_id"\s*:\s*\d/.test(c.config ?? ''))
  for (const rep of reports) {
    const cfg = parse(rep.config) as { lists?: unknown } | undefined
    if (!cfg) continue
    const lists = [rep.grid_id, ...(Array.isArray(cfg.lists) ? cfg.lists.filter((x): x is number => typeof x === 'number') : [])]
    let ambiguous = false
    const fn = (sure: boolean) => (field: string, value: string): string => {
      for (const r of renames) {
        if (norm(value) !== norm(r.from)) continue
        if (r.kind === 'column' && field === 'dl:rule' && lists.includes(r.gridId)) {
          const cols = deadlineCols(lists)
          if (!cols.some(c => c.id === r.columnId)) continue
          // Another deadline of these lists by the same name: the filter means both
          if (cols.some(c => c.id !== r.columnId && norm(c.name) === norm(r.from))) { ambiguous = true; if (sure) continue }
          return r.to
        }
        if (r.kind === 'list' && field === 'dl:list') return r.to
        if (r.kind === 'note_type' && (field === 'act:type' || field === 'appt:type')) return r.to
      }
      return value
    }
    jsonChange(out, 'report', rep.id, rep.config, 'report', v => mapReportFilters(v, fn(true)))
    if (ambiguous) {
      const auto = out.find(c => c.store === 'report' && c.key === rep.id)?.after ?? rep.config
      const fix: Change[] = []
      jsonChange(fix, 'report', rep.id, auto, 'report', v => mapReportFilters(v, fn(false)))
      if (fix.length) {
        fixes.push(...fix)
        left.push({ kind: 'report', id: rep.id, name: rep.name, why: `Its filter on “${renames[0]!.from}” also matches another deadline with that name.` })
      }
    }
  }
}

// ── Following, undoing, redoing ─────────────────────────────────────────────

function letterContext(): LetterCtx {
  const db = getDb()
  const lists = db.prepare(`SELECT id, name FROM grids g WHERE ${liveGrid('g')} ORDER BY position, id`).all() as Array<{ id: number; name: string }>
  const scopes = new Map<number, PlaceholderScope>()
  const names = new Map<number, string | undefined>()
  return {
    lists,
    scope: id => { let s = scopes.get(id); if (!s) { s = placeholderScope(id); scopes.set(id, s) } return s },
    columnName: id => {
      if (!names.has(id)) names.set(id, (db.prepare('SELECT name FROM columns WHERE id = ?').get(id) as { name: string } | undefined)?.name)
      return names.get(id)
    },
  }
}

/** Everything that names what's renamed, read before the rename */
function plan(renames: Renamed[]): { changes: Change[]; fixes: Change[]; left: LeftBehind[] } {
  const changes: Change[] = [], fixes: Change[] = [], left: LeftBehind[] = []
  const placeholderKinds = renames.filter(r => r.kind === 'column' || r.kind === 'link' || r.kind === 'choice')
  if (placeholderKinds.length) {
    const ctx = letterContext()
    const letters = planLetters(placeholderKinds, ctx)
    changes.push(...letters.changes); fixes.push(...letters.fixes); left.push(...letters.left)
    planPatternPlaceholders(renames.filter((r): r is Extract<Renamed, { kind: 'column' }> => r.kind === 'column'), ctx, changes, fixes, left)
  }
  const choices = renames.filter((r): r is Extract<Renamed, { kind: 'choice' }> => r.kind === 'choice')
  if (choices.length) { planChoices(choices, changes); planBoardMoves(choices, changes) }
  // One row changed by two steps is one change (jsonChange builds on the earlier one)
  if (renames.some(r => r.kind === 'column' || r.kind === 'list' || r.kind === 'note_type')) planReportNames(renames, changes, left, fixes)
  planHelpTips(renames, changes)
  return { changes, fixes, left }
}

function counts(changes: Change[]): RenameNotice['followed'] {
  const seen = new Map<FollowerKind, Set<string>>()
  for (const c of changes) {
    if (c.quiet) continue
    const s = seen.get(c.follower) ?? new Set<string>()
    // A form's moves are kept beside it, but it's one form
    const moves = c.store === 'setting' && String(c.key).startsWith(FORM_MOVE_PREFIX)
    s.add(moves ? `form:${String(c.key).slice(FORM_MOVE_PREFIX.length)}` : c.store === 'form' ? `form:${c.key}` : `${c.store}:${c.key}`)
    seen.set(c.follower, s)
  }
  return FOLLOWER_KINDS.filter(k => seen.has(k)).map(kind => ({ kind, count: seen.get(kind)!.size }))
}

/** Put kept rows back ('back': to before) or forward again; a row changed since is left alone */
function replay(changes: Change[], way: 'back' | 'forward'): Set<string> {
  const done = new Set<string>()
  const list = way === 'back' ? [...changes].reverse() : changes
  for (const c of list) {
    const now = readStore(c.store, c.key)
    if (now !== (way === 'back' ? c.after : c.before)) continue
    writeStore(c.store, c.key, way === 'back' ? c.before : c.after)
    done.add(`${c.store}:${c.key}`)
  }
  return done
}

/** The kept rename this one undoes, or redoes */
function matchKept(renames: Renamed[]): { token: string; entry: Kept; way: 'back' | 'forward' } | null {
  const entries = [...kept.entries()].reverse()
  for (const [token, entry] of entries) {
    if (entry.state === 'done' && sameRenames(renames, entry.renames.map(r => ({ k: renameKey(r), from: r.to, to: r.from })))) return { token, entry, way: 'back' }
  }
  for (const [token, entry] of entries) {
    if (entry.state === 'undone' && sameRenames(renames, entry.renames.map(r => ({ k: renameKey(r), from: r.from, to: r.to })))) return { token, entry, way: 'forward' }
  }
  return null
}

/**
 * Rename (`apply`) with everything that names the old name following, in one
 * transaction. Returns what `apply` returns. A notice goes to the window when
 * something followed or was left.
 */
export function followRenames<T>(renames: Renamed[], apply: () => T): T {
  const real = renames.filter(r => r.from !== r.to && r.from.trim() !== '' && r.to.trim() !== '')
  if (!real.length) return apply()
  const db = getDb()
  const after: { notice: RenameNotice | null; settle: (() => void) | null } = { notice: null, settle: null }
  const result = db.transaction(() => {
    const again = matchKept(real)
    const planned = plan(real)
    const out = apply()
    if (again) {
      // Undo or Redo: the kept rows go back exactly; anything else that names it (changed since) follows as usual
      const replayed = replay(again.entry.changes, again.way)
      for (const c of planned.changes) if (!replayed.has(`${c.store}:${c.key}`) && readStore(c.store, c.key) === c.before) writeStore(c.store, c.key, c.after)
      after.settle = () => { again.entry.state = again.way === 'back' ? 'undone' : 'done' }
      return out
    }
    for (const c of planned.changes) writeStore(c.store, c.key, c.after)
    const targets = new Set(real.map(renameKey))
    const entry: Kept = { renames: real, changes: planned.changes, fixes: planned.fixes, state: 'done' }
    const token = randomUUID()
    if (planned.changes.length || planned.left.length) {
      const first = real[0]!
      after.notice = { token, thing: first.kind satisfies RenamedKind, from: first.from, to: first.to, followed: counts(planned.changes), left: planned.left }
    }
    after.settle = () => {
      // A new rename of the same thing: what was undone before can't be redone any more
      for (const [t, e] of kept) if (e.state === 'undone' && e.renames.some(r => targets.has(renameKey(r)))) kept.delete(t)
      if (!entry.changes.length && !entry.fixes.length) return
      kept.set(token, entry)
      while (kept.size > MAX_KEPT) {
        const oldest = kept.keys().next().value
        if (oldest === undefined) break
        kept.delete(oldest)
      }
    }
    return out
  })()
  // Only once it's saved: a rename that failed leaves nothing kept and says nothing
  after.settle?.()
  if (after.notice && sink) sink(after.notice)
  return result
}

/**
 * "Fix them": the rewrites a rename left for things that might mean something
 * else too. They join the rename's Undo. Returns how many were changed.
 */
export function fixLeftBehind(token: string): number {
  const entry = kept.get(token)
  if (!entry || entry.state !== 'done') return 0
  const db = getDb()
  return db.transaction(() => {
    let n = 0
    for (const c of entry.fixes) {
      if (readStore(c.store, c.key) !== c.before) continue
      writeStore(c.store, c.key, c.after)
      entry.changes.push(c)
      n++
    }
    entry.fixes = []
    return n
  })()
}

/** For tests: forget every kept rename */
export function forgetRenames(): void { kept.clear() }

// ── For an update from a template file ──────────────────────────────────────

/** One thing given the file's name for the length of an update: the rename as it follows, and the two writes */
export interface QuietRename { renamed: Renamed; there: () => void; back: () => void }

const reversed = (r: Renamed): Renamed => ({ ...r, from: r.to, to: r.from })

/**
 * An update from a template file (starter-update.ts) matches by the file's
 * names. Something renamed here (by the person, or paired with "This is the
 * same as…") is given the file's name for the length of `work`, with what
 * names it following (letters, report filters, help topics), so the update
 * reads the setup as the template knows it; then it gets its own name back
 * the same way. Rows nothing in `work` changed go back byte for byte; rows
 * it wrote or added follow the rename back, so they use this setup's names.
 * Run inside the caller's transaction. Nothing is kept for Undo (the update
 * has its own) and no notice is sent; what may still mean the file's name
 * comes back as `left`.
 */
export function underFileNames<T>(renames: QuietRename[], work: () => T): { result: T; left: LeftBehind[] } {
  const real = renames.filter(r => r.renamed.from !== r.renamed.to && r.renamed.from.trim() !== '' && r.renamed.to.trim() !== '')
  if (!real.length) return { result: work(), left: [] }
  const forward = plan(real.map(r => r.renamed))
  for (const r of real) r.there()
  for (const c of forward.changes) writeStore(c.store, c.key, c.after)
  const result = work()
  const backward = plan(real.map(r => reversed(r.renamed)))
  for (const r of [...real].reverse()) r.back()
  const replayed = replay(forward.changes, 'back')
  for (const c of backward.changes) if (!replayed.has(`${c.store}:${c.key}`) && readStore(c.store, c.key) === c.before) writeStore(c.store, c.key, c.after)
  return { result, left: backward.left }
}

/** Names a column had earlier in this session (renames kept for Undo, newest first), for "This is the same as…" suggestions */
export function earlierColumnNames(columnId: number): string[] {
  const out: string[] = []
  for (const e of [...kept.values()].reverse()) {
    if (e.state !== 'done') continue
    for (const r of e.renames) if (r.kind === 'column' && r.columnId === columnId && !out.includes(r.from)) out.push(r.from)
  }
  return out
}
