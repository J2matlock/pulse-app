/**
 * Document placeholders (generalization W10 §3): `{{name}}`,
 * `{{field:Column}}`, `{{linked:Owner.Phone}}`, `{{my_name}}`, `{{today}}`,
 * `{{today+14}}` / `{{today-2}}` and `{{now}}` (what a snippet's {today+N} and
 * {now} become in a letter template, filled in when the letter is made),
 * `{{deadline:Column}}`, `{{used:Column}}` / `{{left:Column}}` (a limited
 * number's "6 of 10" and "4"), plus every placeholder older letters use, kept
 * forever. Unknown placeholders stay visible and are reported.
 *
 * `{{if field:Sales tax}}` anywhere on a line leaves that whole line out when
 * the placeholder it names comes out blank, or zero ("0", "$0.00"), and
 * prints nothing itself otherwise. It is known exactly when the placeholder
 * it names is, so an unknown one stays visible and reported, and its line is
 * kept.
 */
import { WorkedOutBuilder } from './worked-out'
import { actsAs, workedOutText } from '../shared/workedOut'
import { getDb } from './database'
import { loadDeadlines, type DeadlineItem } from './deadlines'
import { daysUntilText } from './export-shared'
import { listLinkTypes } from './links'
import { holdsOne, linkValueText, linkColumnSpecs, linkSelectSql, type LinkType } from '../shared/links'
import { formatDue } from '../shared/deadlineEngine'
import { formatTime } from '../shared/calendar'
import { clockFormatNow } from './clock-format'
import { featureOn, word } from './vocab'
import { tagText } from '../shared/tagValue'
import { notTrashedRow } from '../shared/liveRecords'
import { parseNumberCell } from '../shared/numbers'
import { addDays } from '../shared/ymd'
// ── Tables of linked records ({{table: … }}, letter-table.ts) ──
import { LetterTableLoader, readTable, tableContext, type TableContext } from './letter-table'
import { isTableKey, type LetterTable, type TableBlock } from '../shared/letterTable'
import type { ProfileField, ResolveResult } from '../shared/ipc-contract'

interface Col { id: number; grid_id: number; name: string; column_type: string; is_name_column: number; config: string | null }

const LONG = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric' })

function longDate(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd)
  if (!m) return ymd
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(d.getTime()) ? ymd : LONG.format(d)
}

/** A value as a document shows it */
function formatValue(value: string | null | undefined, type: string): string {
  // A box never ticked and one ticked and then unticked ('false') are both unticked
  if (type === 'checkbox') return value === 'true' || value === '1' ? 'Yes' : 'No'
  if (value == null || value === '') return ''
  switch (type) {
    case 'date': case 'deadline': return longDate(value)
    case 'currency': {
      const n = Number(value)
      return Number.isFinite(n) ? n.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : value
    }
    case 'link': return linkValueText(value)
    case 'tag': return tagText(value)
    default: return value
  }
}

/** Whole years from a "YYYY-MM-DD" birth date to `today`; '' when there's no date */
function ageOn(dob: string | null | undefined, today: Date): string {
  const m = dob ? /^(\d{4})-(\d{2})-(\d{2})/.exec(dob) : null
  if (!m) return ''
  let age = today.getFullYear() - Number(m[1])
  const month = today.getMonth() + 1, day = today.getDate()
  if (month < Number(m[2]) || (month === Number(m[2]) && day < Number(m[3]))) age--
  return age >= 0 ? String(age) : ''
}

/** "5 days", "Due today", "3 days overdue", as the list shows a Days-until column */
function daysText(target: string | null | undefined, today: Date): string {
  const m = target ? /^(\d{4})-(\d{2})-(\d{2})/.exec(target) : null
  if (!m) return ''
  const due = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  const now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  return daysUntilText(Math.round((due - now) / 86_400_000))
}

const sourceOf = (config: string | null): number | null => {
  try {
    const id = (JSON.parse(config || '{}') as { source_column_id?: unknown }).source_column_id
    return typeof id === 'number' ? id : null
  } catch { return null }
}

const snake = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
const norm = (s: string) => s.trim().toLowerCase()

export type { ProfileField, ResolveResult }

/** `{{my_name}}` / `{{case_manager_name}}` → the profile field it reads, and the hole shown when it's blank */
const MY_FIELDS: Record<string, { field: ProfileField; hole: string }> = {
  my_name: { field: 'name', hole: '[your name]' }, case_manager_name: { field: 'name', hole: '[your name]' },
  my_title: { field: 'title', hole: '[your title]' }, case_manager_title: { field: 'title', hole: '[your title]' },
  my_org: { field: 'org', hole: '[your organization]' }, case_manager_org: { field: 'org', hole: '[your organization]' },
  my_phone: { field: 'phone', hole: '[your phone]' }, case_manager_phone: { field: 'phone', hole: '[your phone]' },
  my_email: { field: 'email', hole: '[your email]' }, case_manager_email: { field: 'email', hole: '[your email]' },
}

/** The placeholders that find their column by a pattern in its name, not by the name itself */
export const PATTERN_KEYS = ['dob', 'age', 'medicaid_cin'] as const

/**
 * The columns {{dob}}/{{age}} and {{medicaid_cin}} use. {{dob}}/{{age}}: the
 * birth-date column, preferring a Date column, so a "Birth certificate
 * received" checkbox after it can't make {{dob}} print "Yes".
 * {{medicaid_cin}}: "CIN" as a whole word, so "Vaccine date" or "Medicine"
 * don't match; the first column wins.
 */
export function patternColumns<C extends { name: string; column_type: string }>(columns: C[]): { dob: C | undefined; cin: C | undefined } {
  const birthCols = columns.filter(c => /dob|birth/i.test(c.name) && c.column_type !== 'checkbox')
  return {
    dob: birthCols.find(c => c.column_type === 'date') ?? birthCols[0],
    cin: columns.find(c => /medicaid|\bcin\b/i.test(c.name)),
  }
}

/**
 * What `{{if …}}` names ("field:Sales tax"), '' when it names nothing it can
 * test (a table, another if), or null when the key isn't an if
 */
function ifInner(key: string): string | null {
  const m = /^if\s+(.+)$/i.exec(key.trim())
  if (!m) return null
  const inner = m[1]!.trim()
  return isTableKey(inner) || /^if\s/i.test(inner) ? '' : inner
}

/** Put where an `{{if …}}` leaves its line out; the lines holding it go once everything is filled in */
const DROP_LINE = '\u0000pulse-drop-line\u0000'

/** `{{ … }}` as a document spells it; the one pattern both filling and checking use */
// (a table, {{table: … }}, may run to TABLE_MAX_LENGTH: 1500)
const PLACEHOLDER_RE = /\{\{\s*(table\s*:[^{}\n]{1,1500}?|[^{}\n]{1,200}?)\s*\}\}/g

/** `{{today+14}}`, `{{today - 2}}`: a date that many days from the day the letter is made */
const TODAY_OFFSET_RE = /^today\s*([+-])\s*(\d{1,4})$/
/** As far as a snippet's {today+N} reaches (about ten years) */
const MAX_TODAY_OFFSET = 3650

/** The placeholders every list understands (the rest come from its own columns and links) */
const STATIC_KEYS = [
  'name', 'client_name',
  'my_name', 'my_title', 'my_org', 'my_phone', 'my_email',
  'case_manager_name', 'case_manager_title', 'case_manager_org', 'case_manager_phone', 'case_manager_email',
  'today', 'today:long', 'today_date', 'now',
  'dob', 'age', 'medicaid_cin',
  'appointment.date', 'appointment.time', 'appointment.location',
] as const

interface LinkSide { lt: LinkType; side: 'forward' | 'backward'; label: string }

/** What a list offers a document: its columns, its fixed names, and the links it holds one record on */
export interface PlaceholderScope { gridId: number; columns: Col[]; keys: Set<string>; sides: LinkSide[] }

export function placeholderScope(gridId: number): PlaceholderScope {
  const columns = getDb().prepare('SELECT id, grid_id, name, column_type, is_name_column, config FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Col[]
  // Older letters name columns in snake case ({{date_of_birth}}), beside the fixed names
  const keys = new Set<string>([...STATIC_KEYS, ...columns.map(c => snake(c.name))])
  const sides: LinkSide[] = []
  for (const lt of listLinkTypes(gridId)) {
    if (lt.from_grid_id === gridId && holdsOne(lt.cardinality, 'forward')) sides.push({ lt, side: 'forward', label: norm(lt.label_forward) })
    if (lt.to_grid_id === gridId && holdsOne(lt.cardinality, 'backward')) sides.push({ lt, side: 'backward', label: norm(lt.label_backward) })
  }
  // The longest label first, so "Owner" doesn't swallow "Owner.Billing"
  sides.sort((a, b) => b.label.length - a.label.length)
  return { gridId, columns, keys, sides }
}

type Hit =
  | { kind: 'fixed' }
  | { kind: 'field' | 'deadline' | 'used' | 'left'; col: Col }
  | { kind: 'linked'; link: LinkSide; otherGrid: number; field: 'name' | Col }
  | { kind: 'table'; block: TableBlock }
  | { kind: 'if'; inner: string }

/**
 * What a placeholder means in a list, or undefined when it means nothing there.
 * The one place that decides "known": filling a letter and asking whether a
 * template fits a list both go through it, so they can't disagree.
 */
function classify(key: string, scope: PlaceholderScope): Hit | undefined {
  if (isTableKey(key)) { const t = readTable(key, tableContextOf(scope)); return t.ok ? { kind: 'table', block: t.block } : undefined }
  const cond = ifInner(key)
  if (cond !== null) return cond && classify(cond, scope) ? { kind: 'if', inner: cond } : undefined
  if (scope.keys.has(key) || TODAY_OFFSET_RE.test(key)) return { kind: 'fixed' }
  const [kind, ...rest] = key.split(':')
  const arg = rest.join(':').trim()
  if (!arg) return undefined
  if (kind === 'field') {
    const col = scope.columns.find(x => norm(x.name) === norm(arg))
    return col ? { kind: 'field', col } : undefined
  }
  if (kind === 'deadline') {
    const col = scope.columns.find(x => norm(x.name) === norm(arg) && canBeDue(x))
    return col ? { kind: 'deadline', col } : undefined
  }
  if (kind === 'used' || kind === 'left') {
    // A column whose rule is a limited number ("12 sessions until the authorization ends")
    const col = scope.columns.find(x => norm(x.name) === norm(arg) && limitedNumberColumn(x))
    return col ? { kind, col } : undefined
  }
  if (kind === 'linked') {
    // "Owner.Phone": the record this one links to as its Owner, then its Phone.
    // The label is matched as a prefix, so a column named "D.O.B." or "Policy No." still works.
    const whole = norm(arg)
    for (const link of scope.sides) {
      if (!link.label || !whole.startsWith(link.label + '.')) continue
      const field = norm(whole.slice(link.label.length + 1))
      if (!field) continue
      const otherGrid = link.side === 'forward' ? link.lt.to_grid_id : link.lt.from_grid_id
      if (field === 'name') return { kind: 'linked', link, otherGrid, field: 'name' }
      const col = getDb().prepare('SELECT id, grid_id, name, column_type, is_name_column, config FROM columns WHERE grid_id = ? AND LOWER(TRIM(name)) = ?').get(otherGrid, field) as Col | undefined
      return col ? { kind: 'linked', link, otherGrid, field: col } : undefined
    }
  }
  return undefined
}

// ── What a placeholder points at, by id (rename-follow.ts) ──

/** A placeholder as the thing it names in a list, by id, so a rename can tell whether it's this one */
export type PlaceholderRef =
  | { kind: 'other' }
  /** `{{field:…}}` and the rest, or an older letter's snake-case name (`{{paid_through}}`) */
  | { kind: 'column'; form: 'field' | 'deadline' | 'used' | 'left' | 'snake'; columnId: number }
  /** `{{linked:Label.Column}}`: the label and the column as typed, the column's id (null for `.name`) */
  | { kind: 'linked'; linkTypeId: number; side: 'forward' | 'backward'; label: string; field: string; columnId: number | null }
  /** `{{if …}}`: what the placeholder it names refers to */
  | { kind: 'if'; inner: PlaceholderRef }
  /**
   * `{{table: …}}`: the block read, and the link it lists (null when no link of the list goes by its name);
   * a table merged from several links (`from …` parts) has each one's in `sources`, in order
   */
  | { kind: 'table'; block: TableBlock; link: TableLinkRef | null; sources?: Array<TableLinkRef | null> }

type TableLinkRef = { linkTypeId: number; side: 'forward' | 'backward'; otherGrid: number }

/**
 * What a placeholder refers to in a list, or undefined when it means nothing
 * there. Built on classify(), so it can't disagree with filling the letter.
 */
export function placeholderRef(key: string, scope: PlaceholderScope): PlaceholderRef | undefined {
  const hit = classify(key, scope)
  if (!hit) return undefined
  switch (hit.kind) {
    case 'fixed': {
      // A snake-case name is a column's only when no fixed placeholder has it (the first column wins, as filling does)
      if ((STATIC_KEYS as readonly string[]).includes(key)) return { kind: 'other' }
      const col = scope.columns.find(c => snake(c.name) === key)
      return col ? { kind: 'column', form: 'snake', columnId: col.id } : { kind: 'other' }
    }
    case 'field': case 'deadline': case 'used': case 'left':
      return { kind: 'column', form: hit.kind, columnId: hit.col.id }
    case 'linked': {
      const arg = key.split(':').slice(1).join(':').trim()
      return {
        kind: 'linked', linkTypeId: hit.link.lt.id, side: hit.link.side,
        label: arg.slice(0, hit.link.label.length), field: arg.slice(hit.link.label.length + 1),
        columnId: hit.field === 'name' ? null : hit.field.id,
      }
    }
    case 'if': {
      const inner = placeholderRef(hit.inner, scope)
      return inner ? { kind: 'if', inner } : undefined
    }
    case 'table': {
      const refOf = (label: string): TableLinkRef | null => {
        const l = tableContextOf(scope).links.find(x => x.label.trim().toLowerCase() === label.trim().toLowerCase())
        return l ? { linkTypeId: l.lt.id, side: l.side, otherGrid: l.otherGrid } : null
      }
      return { kind: 'table', block: hit.block, link: refOf(hit.block.link), ...(hit.block.sources ? { sources: hit.block.sources.map(src => refOf(src.link)) } : {}) }
    }
  }
}

/** Replace placeholders in `content`: `fn` gets each one's key and whole text and returns its new whole text (or null to keep it) */
export function replacePlaceholders(content: string, fn: (key: string, whole: string) => string | null): string {
  return content.replace(PLACEHOLDER_RE, (whole: string, key: string) => fn(key.trim(), whole) ?? whole)
}

const hasRuleId = (c: { config: string | null }): boolean => {
  try { return typeof (JSON.parse(c.config || '{}') as { alert_rule_id?: unknown }).alert_rule_id === 'number' } catch { return false }
}

/**
 * Whether `{{deadline:…}}` can name a column: a date or Deadline column, or a
 * summary that works out a date and carries a deadline rule (the grid, the
 * dashboard and reports show its due state too)
 */
function canBeDue(c: { column_type: string; config: string | null }): boolean {
  if (c.column_type === 'date' || c.column_type === 'deadline') return true
  return c.column_type === 'summary' && actsAs(c) === 'date' && hasRuleId(c)
}

/** A name a placeholder can't spell: `{{field:Rent {monthly}}}` would never be read */
const hasBrace = (name: string): boolean => /[{}]/.test(name)

/** Whether a column's deadline rule is a limited number (so it has a "6 of 10" to show) */
function limitedNumberColumn(c: Col): boolean {
  let ruleId: unknown
  try { ruleId = (JSON.parse(c.config || '{}') as { alert_rule_id?: unknown }).alert_rule_id } catch { return false }
  if (typeof ruleId !== 'number') return false
  return (getDb().prepare('SELECT kind FROM alert_rules WHERE id = ?').get(ruleId) as { kind: string | null } | undefined)?.kind === 'quota'
}

/** The placeholder keys in `content` (what's between the braces, trimmed), each once */
export function placeholderKeys(content: string): string[] {
  return [...new Set(Array.from(content.matchAll(PLACEHOLDER_RE), m => m[1]!.trim()))]
}

/** Whether a list fills in this placeholder key (the same test filling a letter makes) */
export function placeholderKnown(key: string, scope: PlaceholderScope): boolean {
  return classify(key, scope) !== undefined
}

/** The placeholders in `content` a list wouldn't fill in, as typed. No record needed. */
export function unknownPlaceholders(content: string, scope: PlaceholderScope): string[] {
  const unknown = new Set<string>()
  for (const m of content.matchAll(PLACEHOLDER_RE)) if (!classify(m[1]!.trim(), scope)) unknown.add(m[0])
  for (const s of strayPlaceholders(content)) unknown.add(s)
  return [...unknown]
}

/** `{{ … }}` text the placeholder pattern can't read (a brace inside, as in "Rent {monthly}") */
const STRAY_RE = /\{\{[^\n]{0,1500}?\}\}/g

/**
 * Text that looks like a placeholder but can never be read, so it would be
 * printed as typed without a word: `{{field:Rent {monthly}}}`. Each once, as
 * typed up to its first `}}`. In no list does it fit.
 */
export function strayPlaceholders(content: string): string[] {
  if (!content.includes('{{')) return []
  // The placeholders that can be read are blanked out first, keeping every position
  const rest = content.replace(PLACEHOLDER_RE, m => ' '.repeat(m.length))
  return [...new Set(Array.from(rest.matchAll(STRAY_RE), m => content.slice(m.index, m.index + m[0].length)))]
}

/** Fill a document's placeholders for one record. */
export function resolvePlaceholders(content: string, rowId: number, gridId: number, today = new Date(), opts: ResolveOptions = {}): ResolveResult {
  const db = getDb()
  const scope = placeholderScope(gridId)
  const columns = scope.columns
  const cellsOfRow = (id: number) => new Map((db.prepare('SELECT column_id, value FROM cells WHERE row_id = ?').all(id) as Array<{ column_id: number; value: string | null }>).map(c => [c.column_id, c.value]))
  const cells = cellsOfRow(rowId)
  const ymdToday = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  // A Days-until column whose source date has a deadline rule counts to when
  // it's due, as the list and the exports do, not to the date itself
  const ruled = new Map<number, boolean>()
  const hasRule = (columnId: number): boolean => {
    let r = ruled.get(columnId)
    if (r === undefined) {
      const config = (db.prepare('SELECT config FROM columns WHERE id = ?').get(columnId) as { config: string | null } | undefined)?.config ?? null
      try { r = typeof (JSON.parse(config || '{}') as { alert_rule_id?: unknown }).alert_rule_id === 'number' } catch { r = false }
      ruled.set(columnId, r)
    }
    return r
  }
  const workedOut = new WorkedOutBuilder(db, ymdToday, false)
  const rowDeadlines = new Map<number, Map<number, DeadlineItem>>()
  const deadlineItem = (id: number, columnId: number): DeadlineItem | undefined => {
    let m = rowDeadlines.get(id)
    if (!m) {
      m = new Map(loadDeadlines({ rowIds: [id], today: ymdToday, includeDone: true, includePaused: true }).map(d => [d.column_id, d]))
      rowDeadlines.set(id, m)
    }
    return m.get(columnId)
  }
  /**
   * A column's value as the document shows it. Links, file counts, Age and
   * Days-until have no cell of their own; they're worked out here, as the grid does.
   */
  const columnText = (c: Col, id: number, rowCells: Map<number, string | null>): string => {
    switch (c.column_type) {
      case 'link': {
        const specs = linkColumnSpecs([c])
        if (specs.length === 0) return ''
        const r = db.prepare(`SELECT ${linkSelectSql(specs)} FROM rows r WHERE r.id = ?`).get(id) as Record<string, string | null> | undefined
        return formatValue(r?.[`col_${Math.trunc(c.id)}`] ?? null, 'link')
      }
      case 'file_count':
        return String((db.prepare('SELECT COUNT(*) AS n FROM attachments WHERE row_id = ? AND deleted_at IS NULL').get(id) as { n: number }).n)
      // Worked out by the same SQL the list uses, shown as the list shows it ("$37.50", "Mar 4, 2026")
      case 'summary': case 'formula': {
        const sql = workedOut.value(c)
        if (!sql) return ''
        const v = (db.prepare(`SELECT ${sql} AS v FROM rows r WHERE r.id = ?`).get(id) as { v: string | null } | undefined)?.v ?? null
        return workedOutText(c, v)
      }
      case 'age_from_dob': {
        const src = sourceOf(c.config)
        return src ? ageOn(rowCells.get(src), today) : ''
      }
      case 'calculated_days': {
        const src = sourceOf(c.config)
        if (!src) return ''
        if (!hasRule(src)) return daysText(rowCells.get(src), today)
        const d = deadlineItem(id, src)
        return d && d.state !== 'done' && d.state !== 'paused' && d.daysUntil != null ? daysUntilText(d.daysUntil) : ''
      }
      default:
        return formatValue(rowCells.get(c.id) ?? null, c.column_type)
    }
  }
  const row = db.prepare('SELECT display_name FROM rows WHERE id = ?').get(rowId) as { display_name: string | null } | undefined
  const nameCol = columns.find(c => c.is_name_column === 1)
  // "(unnamed)" is the list's stand-in; a document leaves it blank
  const display = row?.display_name && row.display_name !== '(unnamed)' ? row.display_name : ''
  const name = display || (nameCol ? cells.get(nameCol.id) ?? '' : '')
  const profile = Object.fromEntries((db.prepare("SELECT key, value FROM settings WHERE substr(key, 1, 8) = 'profile_'").all() as Array<{ key: string; value: string }>).map(r => [r.key, r.value]))

  // The fixed placeholders, new names and old ones
  const fixed: Record<string, string> = {
    name, client_name: name,
    my_name: profile.profile_name ?? '', my_title: profile.profile_title ?? '', my_org: profile.profile_org ?? '',
    my_phone: profile.profile_phone ?? '', my_email: profile.profile_email ?? '',
    case_manager_name: profile.profile_name ?? '', case_manager_title: profile.profile_title ?? '', case_manager_org: profile.profile_org ?? '',
    case_manager_phone: profile.profile_phone ?? '', case_manager_email: profile.profile_email ?? '',
    today: formatDue(ymdToday), 'today:long': longDate(ymdToday), today_date: longDate(ymdToday),
    now: formatTime(`${ymdToday}T${String(today.getHours()).padStart(2, '0')}:${String(today.getMinutes()).padStart(2, '0')}`, clockFormatNow()),
  }
  // Older letters name columns in snake case ({{date_of_birth}}), with a few well-known extras
  for (const c of columns) fixed[snake(c.name)] ??= columnText(c, rowId, cells)
  // {{dob}}/{{age}} and {{medicaid_cin}} find their columns by a pattern (patternColumns)
  const { dob: dobCol, cin: cinCol } = patternColumns(columns)
  fixed.dob = dobCol ? formatValue(cells.get(dobCol.id) ?? null, dobCol.column_type) : ''
  fixed.age = dobCol ? ageOn(cells.get(dobCol.id), today) : ''
  fixed.medicaid_cin = cinCol ? cells.get(cinCol.id) ?? '' : ''

  // The record's next scheduled appointment (W07 §7)
  let nextAppt: { start_at: string; all_day: number; location: string | null } | null | undefined
  const appointment = () => {
    if (nextAppt === undefined) {
      const nowWall = `${ymdToday}T${String(today.getHours()).padStart(2, '0')}:${String(today.getMinutes()).padStart(2, '0')}`
      nextAppt = (db.prepare("SELECT start_at, all_day, location FROM appointments WHERE row_id = ? AND status = 'scheduled' AND (start_at >= ? OR (all_day = 1 AND start_at >= ?)) ORDER BY start_at LIMIT 1")
        .get(rowId, nowWall, ymdToday) as { start_at: string; all_day: number; location: string | null } | undefined) ?? null
    }
    return nextAppt
  }
  fixed['appointment.date'] = ''
  fixed['appointment.time'] = ''
  fixed['appointment.location'] = ''

  let deadlines: Map<number, string | null> | null = null
  const deadlineOf = (columnId: number): string | null => {
    deadlines ??= new Map(loadDeadlines({ rowIds: [rowId], includePaused: true }).map(d => [d.column_id, d.due]))
    return deadlines.get(columnId) ?? null
  }

  /** Whether a placeholder names a checkbox column: its own, a linked record's, or by an older snake-case name */
  const checkboxOf = (key: string): boolean => {
    const ref = placeholderRef(key, scope)
    const id = ref?.kind === 'column' ? ref.columnId : ref?.kind === 'linked' ? ref.columnId : null
    return id !== null && (db.prepare('SELECT column_type FROM columns WHERE id = ?').get(id) as { column_type: string } | undefined)?.column_type === 'checkbox'
  }
  const resolveOne = (key: string): string | undefined => {
    const hit = classify(key, scope)
    if (!hit) return undefined
    switch (hit.kind) {
      case 'fixed': {
        if (key.startsWith('appointment.')) {
          const a = appointment()
          if (!a) return ''
          if (key === 'appointment.date') return longDate(a.start_at)
          if (key === 'appointment.time') return a.all_day ? 'all day' : formatTime(a.start_at, clockFormatNow())
          return a.location ?? ''
        }
        const offset = TODAY_OFFSET_RE.exec(key)
        if (offset) return formatDue(addDays(ymdToday, (offset[1] === '-' ? -1 : 1) * Math.min(Number(offset[2]), MAX_TODAY_OFFSET)))
        return fixed[key] ?? ''
      }
      case 'field': return columnText(hit.col, rowId, cells)
      case 'deadline': {
        const due = deadlineOf(hit.col.id)
        return due ? longDate(due) : ''
      }
      // "6 of 10" and "4", as the deadline engine counts them; blank while its dates or limit aren't set
      case 'used': case 'left': {
        const p = deadlineItem(rowId, hit.col.id)?.progress
        if (!p) return ''
        return hit.kind === 'used' ? `${p.used} of ${p.limit}` : String(Math.max(0, p.limit - p.used))
      }
      // Blank or zero leaves the line out (DROP_LINE, taken out below); else the if itself prints nothing
      case 'if': {
        const v = resolveOne(hit.inner)
        if (v === undefined) return undefined
        // An unticked box ("No") leaves the line out, as a box never ticked does
        if (checkboxOf(hit.inner)) return v === 'Yes' ? '' : DROP_LINE
        return v.trim() === '' || parseNumberCell(v) === 0 ? DROP_LINE : ''
      }
      case 'table': {
        const filled = tableLoader().fill(hit.block, rowId)
        if ('problem' in filled) { problems.set(key, filled.problem); return undefined }
        tables.push(filled)
        return filled.text
      }
      case 'linked': {
        const { lt, side } = hit.link
        const target = (side === 'forward'
          ? db.prepare(`SELECT l.to_row_id AS id FROM record_links l JOIN rows t ON t.id = l.to_row_id WHERE l.link_type_id = ? AND l.from_row_id = ? AND ${notTrashedRow('t')}`).get(lt.id, rowId)
          : db.prepare(`SELECT l.from_row_id AS id FROM record_links l JOIN rows t ON t.id = l.from_row_id WHERE l.link_type_id = ? AND l.to_row_id = ? AND ${notTrashedRow('t')}`).get(lt.id, rowId)) as { id: number } | undefined
        if (hit.field === 'name') return target ? (db.prepare('SELECT display_name FROM rows WHERE id = ?').get(target.id) as { display_name: string | null }).display_name ?? '' : ''
        return target ? columnText(hit.field, target.id, cellsOfRow(target.id)) : ''
      }
    }
  }

  // Tables: one loader per letter, or the batch's, which reads every record's at once
  let loader: LetterTableLoader | undefined = opts.tables
  const tableLoader = (): LetterTableLoader => { loader ??= new LetterTableLoader(gridId, [rowId], ymdToday); return loader }
  const tables: LetterTable[] = []
  const problems = new Map<string, string>()
  const shownProblems = new Map<string, string>()

  const unknown = new Set<string>()
  const empty = new Set<ProfileField>()
  const filledText = content.replace(PLACEHOLDER_RE, (whole, key: string, offset: number) => {
    const k = key.trim()
    const v = resolveOne(k)
    if (v === undefined) {
      unknown.add(whole)
      if (isTableKey(k)) shownProblems.set(whole, problems.get(k) ?? tableProblem(k, scope))
      return whole
    }
    // A table starts and ends on a line of its own
    if (isTableKey(k)) return `${offset > 0 && content[offset - 1] !== '\n' ? '\n' : ''}${v}${content[offset + whole.length] !== undefined && content[offset + whole.length] !== '\n' ? '\n' : ''}`
    // A blank profile field leaves a visible hole, not "My name is , and…" (C-05)
    const mine = MY_FIELDS[k]
    if (mine && v === '') { empty.add(mine.field); return mine.hole }
    return v
  })
  // Placeholder-like text that can never be read stays as typed, and is said, not passed off as filled in
  for (const s of strayPlaceholders(content)) unknown.add(s)
  // A line an {{if …}} left out goes with its line break, so no gap is left
  const text = filledText.includes(DROP_LINE) ? filledText.split('\n').filter(line => !line.includes(DROP_LINE)).join('\n') : filledText
  return {
    text, unknown: [...unknown], empty: [...empty],
    ...(tables.length ? { tables } : {}),
    ...(shownProblems.size ? { problems: [...shownProblems].map(([placeholder, message]) => ({ placeholder, message })) } : {}),
  }
}

// ── Tables of linked records ({{table: … }}, letter-table.ts) ──

export interface ResolveOptions {
  /** A batch's table loader, made for all its records (export-documents.ts), so tables aren't read one letter at a time */
  tables?: LetterTableLoader
}

/** What a list's links offer a table, worked out once per scope */
const tableContexts = new WeakMap<PlaceholderScope, TableContext>()
function tableContextOf(scope: PlaceholderScope): TableContext {
  let c = tableContexts.get(scope)
  if (!c) { c = tableContext(scope.gridId); tableContexts.set(scope, c) }
  return c
}

/** Why a table placeholder means nothing in a list, in a sentence */
function tableProblem(key: string, scope: PlaceholderScope): string {
  const t = readTable(key, tableContextOf(scope))
  return t.ok ? "Pulse couldn't fill in this table." : t.message
}

/** Why each table placeholder in `content` can't be filled in for a list (no record needed) */
export function tableProblems(content: string, scope: PlaceholderScope): Array<{ placeholder: string; message: string }> {
  const out: Array<{ placeholder: string; message: string }> = []
  for (const m of content.matchAll(PLACEHOLDER_RE)) {
    const k = m[1]!.trim()
    if (!isTableKey(k)) continue
    const t = readTable(k, tableContextOf(scope))
    if (!t.ok && !out.some(o => o.placeholder === m[0])) out.push({ placeholder: m[0], message: t.message })
  }
  return out
}

export interface FieldGroup { label: string; items: Array<{ key: string; desc: string }> }

/** "Insert field" groups for a list: its columns, deadlines, and linked records' columns */
export function placeholderFields(gridId: number): FieldGroup[] {
  const db = getDb()
  // A name with a brace can't be spelled as a placeholder, so it isn't offered (it would print as typed)
  const columns = (db.prepare("SELECT id, name, column_type, config FROM columns WHERE grid_id = ? AND is_visible = 1 ORDER BY position").all(gridId) as Array<{ id: number; name: string; column_type: string; config: string | null }>)
    .filter(c => !hasBrace(c.name))
  // A Deadline column holds the day it was last done; when it's due is under Deadlines (as reports say it)
  const groups: FieldGroup[] = [{ label: 'Columns', items: columns.map(c => ({ key: `{{field:${c.name}}}`, desc: c.column_type === 'deadline' ? `${c.name} (last done)` : c.name })) }]
  const withRules = columns.filter(c => canBeDue(c) && hasRuleId(c))
  if (withRules.length) groups.push({ label: 'Deadlines', items: withRules.map(c => ({ key: `{{deadline:${c.name}}}`, desc: `When ${c.name} is due` })) })
  const limited = columns.filter(c => limitedNumberColumn({ ...c, grid_id: gridId, is_name_column: 0 }))
  if (limited.length) groups.push({ label: 'Limited numbers', items: limited.flatMap(c => [
    { key: `{{used:${c.name}}}`, desc: `${c.name}: how many are used ("6 of 10")` },
    { key: `{{left:${c.name}}}`, desc: `${c.name}: how many are left ("4")` },
  ]) })
  // Summaries and calculations are columns too ({{field:…}}); listed together so they're found
  const workedOut = columns.filter(c => c.column_type === 'summary' || c.column_type === 'formula')
  if (workedOut.length) groups.push({ label: 'Worked out', items: workedOut.map(c => ({ key: `{{field:${c.name}}}`, desc: `${c.name}, as the ${word('list', {}, gridId)} works it out` })) })
  const linked: FieldGroup['items'] = []
  for (const lt of listLinkTypes(gridId)) {
    for (const side of ['forward', 'backward'] as const) {
      const mine = side === 'forward' ? lt.from_grid_id : lt.to_grid_id
      if (mine !== gridId || !holdsOne(lt.cardinality, side)) continue
      const label = side === 'forward' ? lt.label_forward : lt.label_backward
      const other = side === 'forward' ? lt.to_grid_id : lt.from_grid_id
      if (hasBrace(label)) continue
      linked.push({ key: `{{linked:${label}.name}}`, desc: `${label}: name` })
      for (const c of db.prepare("SELECT name FROM columns WHERE grid_id = ? AND is_visible = 1 AND is_name_column = 0 AND column_type != 'link' ORDER BY position LIMIT 12").all(other) as Array<{ name: string }>) {
        if (hasBrace(c.name)) continue
        linked.push({ key: `{{linked:${label}.${c.name}}}`, desc: `${label}: ${c.name}` })
      }
    }
  }
  if (linked.length) groups.push({ label: 'Linked', items: linked })
  if (featureOn('appointments')) groups.push({ label: `Next ${word('appointment')}`, items: [
    { key: '{{appointment.date}}', desc: `Date of the next ${word('appointment')}` },
    { key: '{{appointment.time}}', desc: 'Its time' },
    { key: '{{appointment.location}}', desc: 'Where it is' },
  ] })
  return groups
}
