/**
 * A table of linked records in a letter: the written form of the
 * `{{table: … }}` placeholder, shared by the letter editor's dialog (which
 * writes it), main (which fills it in) and the template-file checks (which
 * read it against a file's lists). Everything is named, never numbered, so a
 * template file carries it as the letter's own text.
 *
 *   {{table: Charges | show Date, Item, Amount | only Paid is not ticked
 *     | period Date this month | sort Date oldest first | total Amount
 *     | running total Amount as Balance | carried forward as Opening balance
 *     | then Amount owed as Amount due | if none No charges this month.}}
 *
 * `show` may also name a column one link away on each listed record,
 * written "Link.Column" (a job's System.Address), where that link gives each
 * listed record at most one; any shown column may take its own heading
 * ("show Date, System.Address as Property, Amount"). `carried forward` (with
 * a running total and a period) starts the table with a line holding the
 * running total of everything before the period; `carried forward from
 * Opening balance` adds a number of the letter's own record to it.
 * `only` reads "A and B", "A or B" and "Status is one of Paid, Part paid".
 *
 * A table may also take its lines from up to three links, merged by date, a
 * statement's charges and payments in one running balance:
 *
 *   {{table: from Charges, date Date, about Item, adds Amount
 *     | from Payments, date Paid on, about Method, takes off Amount
 *     | period this month | running total as Balance | carried forward}}
 *
 * Each `from` part names a link and, for its records, the date, what the
 * line is about (optional), the amount and whether it adds or takes off, and
 * an `only` of its own (last). period, sort, total, running total and
 * carried forward then work over all of them; `headings` names the columns.
 *
 * (on one line). The first part is the link's name as this record shows it;
 * each other part starts with its word. Column names are matched against the
 * list's own (longest first), so they need no quotes.
 */
import { z } from 'zod'
import type { ColumnType } from './columnTraits'
import { textLength } from './textLength'
import { actsAs } from './workedOut'
import { parseNumberCell } from './numbers'

/** How a column behaves in a table */
export type TableKind = 'text' | 'number' | 'money' | 'date' | 'choice' | 'yesno'

/** What each column type is in a table; null: it can't be listed (worked out from today in the list itself) */
const KIND_OF_TYPE: Record<ColumnType, TableKind | null> = {
  text: 'text', date: 'date', number: 'number', checkbox: 'yesno', dropdown: 'choice', phone: 'text', email: 'text', tag: 'text',
  currency: 'money', url: 'text', notes: 'text', status: 'choice', address: 'text', age_from_dob: null, calculated_days: null,
  auto_number: 'text', deadline: 'date', link: 'text', file_count: 'number',
  // actsAs turns these into number, currency or date first
  summary: 'number', formula: 'number',
}

/** A column's kind in a table, worked-out columns by what they work out to; null when it can't be listed */
export function tableKindOf(col: { column_type: string; config: string | Record<string, unknown> | null }): TableKind | null {
  const as = actsAs(col)
  return (KIND_OF_TYPE as Record<string, TableKind | null | undefined>)[as] ?? null
}

export const isNumeric = (k: TableKind | null | undefined): boolean => k === 'number' || k === 'money'

export const TABLE_OPS = ['is', 'is_not', 'ticked', 'not_ticked', 'more', 'less', 'at_least', 'at_most'] as const
export type TableOp = typeof TABLE_OPS[number]
export const TABLE_PERIODS = ['through_today', 'month_to_date', 'this_month', 'last_month', 'this_year', 'last_days', 'between'] as const
export type TablePeriod = typeof TABLE_PERIODS[number]

/** All history through today has no earlier entries to carry forward. */
export const hasPeriodStart = (when: TablePeriod | undefined): boolean => !!when && when !== 'through_today'

export interface TableCondition {
  column: string
  op: TableOp
  value: string | null
  /** "is one of A, B" / "is not one of A, B" (op is or is_not): the values; `value` is then null */
  values?: string[]
  /** "A or B": other conditions, any one of which also lets a record in */
  or?: TableCondition[]
}

/** One link's records in a table that merges several by date (`from …` parts) */
export interface TableSource {
  link: string
  /** The date that places each record among the others */
  date: string
  /** What each line is about ("Item"), or null for none */
  about: string | null
  amount: string
  /** Whether the amount takes off the balance (a payment) rather than adding to it (a charge) */
  takesOff: boolean
  only: TableCondition[]
}

export interface TableBlock {
  /** The link's name as the letter's record shows it ("Charges") */
  link: string
  show: string[]
  only: TableCondition[]
  /** Which linked records count by a date of theirs; `between` uses two dates of the letter's own record */
  period: { column: string; when: TablePeriod; days?: number; from?: string; to?: string } | null
  sort: { column: string; newest: boolean } | null
  totals: string[]
  running: { column: string; minus: string | null; label: string | null } | null
  /**
   * A first line with the running total of everything before the period
   * ("Balance carried forward"); its label, or null for the usual one, and a
   * number of the letter's own record it starts from ("Opening balance")
   */
  carried?: { label: string | null; from?: string | null } | null
  /** Headings of the table's columns in order (`show … as …`, or a merged table's `headings`); null keeps the usual one */
  heads?: Array<string | null>
  /** A table merged from several links by date; `show` is then empty, and period, sort and running name no column */
  sources?: TableSource[]
  /** A merged table's total row under its amounts (`total`) */
  totalled?: boolean
  /** Lines under the table from the letter's own record ("Amount due") */
  then: Array<{ column: string; label: string | null }>
  /** Said instead of an empty table */
  empty: string | null
}

export const TABLE_LIMITS = { show: 8, only: 2, then: 4, days: 3650, text: 200, sources: 3, or: 4, oneOf: 20 } as const

/** The longest a whole table placeholder may be */
export const TABLE_MAX_LENGTH = 1500

const OP_WORDS: Record<TableOp, string> = {
  is: 'is', is_not: 'is not', ticked: 'is ticked', not_ticked: 'is not ticked',
  more: 'is more than', less: 'is less than', at_least: 'is at least', at_most: 'is at most',
}
export const opNeedsValue = (op: TableOp): boolean => op !== 'ticked' && op !== 'not_ticked'

/** Text a placeholder can't hold: its own separators and braces, and line breaks */
export const cleanTableText = (s: string): string => s.replace(/[|{}\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()

/** A label or heading as a placeholder can hold it (a heading also can't hold the comma between columns) */
const cleanHeading = (s: string): string => cleanTableText(s.replace(/,/g, ' '))

function conditionText(c: TableCondition): string {
  const one = (x: TableCondition): string => x.values
    ? `${x.column} ${x.op === 'is_not' ? 'is not' : 'is'} one of ${x.values.map(cleanHeading).join(', ')}`
    : `${x.column} ${OP_WORDS[x.op]}${opNeedsValue(x.op) ? ` ${cleanTableText(x.value ?? '')}` : ''}`
  return [c, ...(c.or ?? [])].map(one).join(' or ')
}

function periodText(p: NonNullable<TableBlock['period']>): string {
  const col = p.column ? `${p.column} ` : ''
  switch (p.when) {
    case 'through_today': return `${col}through today`
    case 'month_to_date': return `${col}month to date`
    case 'this_month': return `${col}this month`
    case 'last_month': return `${col}last month`
    case 'this_year': return `${col}this year`
    case 'last_days': return `${col}last ${p.days ?? 30} days`
    case 'between': return `${col}from ${p.from ?? ''} to ${p.to ?? ''}`
  }
}

const labelled = (name: string, label: string | null | undefined): string => label ? `${name} as ${cleanHeading(label)}` : name

function sourceText(s: TableSource): string {
  const items = [`from ${cleanTableText(s.link)}`, `date ${s.date}`]
  if (s.about) items.push(`about ${s.about}`)
  items.push(`${s.takesOff ? 'takes off' : 'adds'} ${s.amount}`)
  if (s.only.length) items.push(`only ${s.only.map(conditionText).join(' and ')}`)
  return items.join(', ')
}

function carriedText(c: NonNullable<TableBlock['carried']>): string {
  return `carried forward${c.from ? ` from ${c.from}` : ''}${c.label ? ` as ${cleanTableText(c.label)}` : ''}`
}

/** The placeholder for a table, as the letter editor inserts it */
export function writeTableBlock(b: TableBlock): string {
  if (b.sources?.length) {
    const parts = b.sources.map(sourceText)
    if (b.heads?.length) parts.push(`headings ${b.heads.map((h, i) => cleanHeading(h ?? '') || `Column ${i + 1}`).join(', ')}`)
    if (b.period) parts.push(`period ${periodText({ ...b.period, column: '' })}`)
    if (b.sort) parts.push(`sort ${b.sort.newest ? 'newest' : 'oldest'} first`)
    if (b.totalled) parts.push('total')
    if (b.running) parts.push(`running total${b.running.label ? ` as ${cleanTableText(b.running.label)}` : ''}`)
    if (b.carried) parts.push(carriedText(b.carried))
    for (const t of b.then) parts.push(`then ${t.column}${t.label ? ` as ${cleanTableText(t.label)}` : ''}`)
    if (b.empty) parts.push(`if none ${cleanTableText(b.empty)}`)
    return `{{table: ${parts.join(' | ')}}}`
  }
  const parts = [cleanTableText(b.link), `show ${b.show.map((n, i) => labelled(n, b.heads?.[i])).join(', ')}`]
  // "A or B" and another condition can't share a part ("A or B and C" reads two ways), so each gets its own
  if (b.only.some(c => c.or)) for (const c of b.only) parts.push(`only ${conditionText(c)}`)
  else if (b.only.length) parts.push(`only ${b.only.map(conditionText).join(' and ')}`)
  if (b.period) parts.push(`period ${periodText(b.period)}`)
  if (b.sort) parts.push(`sort ${b.sort.column} ${b.sort.newest ? 'newest' : 'oldest'} first`)
  if (b.totals.length) parts.push(`total ${b.totals.join(', ')}`)
  if (b.running) parts.push(`running total ${b.running.column}${b.running.minus ? ` minus ${b.running.minus}` : ''}${b.running.label ? ` as ${cleanTableText(b.running.label)}` : ''}`)
  if (b.carried) parts.push(carriedText(b.carried))
  for (const t of b.then) parts.push(`then ${t.column}${t.label ? ` as ${cleanTableText(t.label)}` : ''}`)
  if (b.empty) parts.push(`if none ${cleanTableText(b.empty)}`)
  return `{{table: ${parts.join(' | ')}}}`
}

/** Whether a placeholder key (what's between the braces) is a table */
export const isTableKey = (key: string): boolean => /^table\s*:/i.test(key.trim())

export interface TableColumnInfo { name: string; kind: TableKind | null }
/** A link of the linked list that gives each of its records at most one: its columns can be shown as "Link.Column" */
export interface TableFarLink { link: string; listName: string; columns: TableColumnInfo[] }
/** What a table can name: a link of the letter's list, the other list's columns and the letter's list's own */
export interface TableScope {
  links: Array<{ label: string; listName: string; columns: TableColumnInfo[]; far?: TableFarLink[] }>
  own: TableColumnInfo[]
}

/** The usual label of the line carried forward */
export const CARRIED_LABEL = 'Balance carried forward'

/** How a column one link away is written in a table: "System.Address" */
export const farName = (link: string, column: string): string => `${link.trim()}.${column.trim()}`

/** The columns one link away a table can show, by their written names */
export function farColumns(far: TableFarLink[] | undefined): TableColumnInfo[] {
  return (far ?? []).flatMap(g => g.columns.filter(c => c.kind !== null).map(c => ({ name: farName(g.link, c.name), kind: c.kind })))
}

export type TableParse = { ok: true; block: TableBlock } | { ok: false; message: string }
type Fail = { ok: false; message: string }

const low = (s: string): string => s.trim().toLowerCase()
const quote = (s: string): string => `“${s.trim()}”`

/** The longest column name `text` starts with (followed by its end, a space or a comma) */
function matchName(text: string, cols: TableColumnInfo[]): { col: TableColumnInfo; rest: string } | null {
  const t = text.trimStart()
  const lt = t.toLowerCase()
  let best: TableColumnInfo | null = null
  for (const c of cols) {
    const n = low(c.name)
    if (!n || !lt.startsWith(n)) continue
    const next = t.charAt(n.length)
    if (next !== '' && next !== ' ' && next !== ',') continue
    if (!best || n.length > low(best.name).length) best = c
  }
  return best ? { col: best, rest: t.slice(low(best.name).length) } : null
}

/** "Date, Item, Amount": each a column of `cols` */
function nameList(text: string, cols: TableColumnInfo[], where: string): { ok: true; cols: TableColumnInfo[] } | Fail {
  const out: TableColumnInfo[] = []
  let rest = text.trim()
  while (rest) {
    const m = matchName(rest, cols)
    if (!m) return { ok: false, message: `There's no column called ${quote(rest.split(',')[0]!)} in ${where}.` }
    out.push(m.col)
    rest = m.rest.trim()
    if (rest.startsWith(',')) rest = rest.slice(1).trim()
    else if (rest) return { ok: false, message: `Put a comma between the columns in ${quote(text)}.` }
  }
  return { ok: true, cols: out }
}

/** "Date, System.Address as Property, Amount": each a column of `cols`, each with its own heading or none */
function shownList(text: string, cols: TableColumnInfo[], where: string): { ok: true; cols: Array<{ col: TableColumnInfo; head: string | null }> } | Fail {
  const out: Array<{ col: TableColumnInfo; head: string | null }> = []
  let rest = text.trim()
  while (rest) {
    const m = matchName(rest, cols)
    if (!m) return { ok: false, message: `There's no column called ${quote(rest.split(',')[0]!.replace(/\s+as\s+.*$/i, ''))} in ${where}.` }
    rest = m.rest.trim()
    let head: string | null = null
    const as = /^as(?:\s+([^,]*))?(,|$)/i.exec(rest)
    if (as) {
      head = (as[1] ?? '').trim()
      if (!head) return { ok: false, message: `Write the heading after ${quote(`${m.col.name} as`)}, like ${quote(`${m.col.name} as Paid`)}.` }
      rest = rest.slice(as[0].length - as[2]!.length).trim()
    }
    out.push({ col: m.col, head })
    if (rest.startsWith(',')) rest = rest.slice(1).trim()
    else if (rest) return { ok: false, message: `Put a comma between the columns in ${quote(text)}.` }
  }
  return { ok: true, cols: out }
}

const OPS_IN_ORDER: Array<[string, TableOp]> = [
  ['is not ticked', 'not_ticked'], ['is ticked', 'ticked'], ['is more than', 'more'], ['is less than', 'less'],
  ['is at least', 'at_least'], ['is at most', 'at_most'], ['is not', 'is_not'], ['is', 'is'],
]

function condition(text: string, cols: TableColumnInfo[], where: string): { ok: true; cond: TableCondition } | Fail {
  const m = matchName(text, cols)
  const example = 'like “Status is Paid”, “Paid is ticked”, “Amount is more than 0” or “Status is one of Paid, Part paid”'
  if (!m) return { ok: false, message: `${quote(text)} doesn't start with a column of ${where} (${example}).` }
  const rest = m.rest.trim()
  const lr = rest.toLowerCase()
  const hit = OPS_IN_ORDER.find(([w]) => lr === w || lr.startsWith(w + ' '))
  if (!hit) return { ok: false, message: `Pulse can't read ${quote(text)}. Write it ${example}.` }
  const [w, op] = hit
  const value = rest.slice(w.length).trim()
  const kind = m.col.kind
  if (op === 'ticked' || op === 'not_ticked') {
    if (value) return { ok: false, message: `Pulse can't read ${quote(text)}. Write it ${example}.` }
    if (kind !== 'yesno') return { ok: false, message: `${quote(m.col.name)} isn't a checkbox, so it can't be ticked.` }
    return { ok: true, cond: { column: m.col.name, op, value: null } }
  }
  if (!value) return { ok: false, message: `Say what ${quote(m.col.name)} should be in ${quote(text)}.` }
  if (op !== 'is' && op !== 'is_not') {
    if (!isNumeric(kind)) return { ok: false, message: `${quote(m.col.name)} isn't a number, so it can't be more or less than something.` }
    if (parseNumberCell(value) === null) return { ok: false, message: `${quote(value)} isn't a number.` }
  }
  if (kind === 'yesno') return { ok: false, message: `For a checkbox, write ${quote(`${m.col.name} is ticked`)} or ${quote(`${m.col.name} is not ticked`)}.` }
  if (kind === null) return { ok: false, message: `${quote(m.col.name)} can't be used in a table.` }
  // "is one of Paid, Part paid": any of several values
  const oneOf = /^one\s+of(?:\s+(.*))?$/i.exec(value)
  if (oneOf) {
    const values = (oneOf[1] ?? '').split(',').map(v => v.trim()).filter(Boolean)
    if (values.length === 0) return { ok: false, message: `Say which values ${quote(m.col.name)} may be, like ${quote(`${m.col.name} is one of Paid, Part paid`)}.` }
    if (values.length > TABLE_LIMITS.oneOf) return { ok: false, message: `A table can check at most ${TABLE_LIMITS.oneOf} values at once.` }
    return { ok: true, cond: { column: m.col.name, op, value: null, values } }
  }
  return { ok: true, cond: { column: m.col.name, op, value } }
}

/**
 * "A or B or C": conditions any one of which lets a record in. Each "or" is
 * tried as a split (a value may itself hold "or"); every piece must read as a
 * whole condition, so "Status is Paid or part paid" stays one value.
 */
function orGroup(text: string, cols: TableColumnInfo[], where: string): { ok: true; cond: TableCondition } | Fail {
  const memo = new Map<number, TableCondition[] | null>()
  const from = (start: number): TableCondition[] | null => {
    if (memo.has(start)) return memo.get(start)!
    memo.set(start, null)
    const tail = text.slice(start)
    const re = /\s+or\s+/gi
    let found: TableCondition[] | null = null
    for (let m = re.exec(tail); m && !found; m = re.exec(tail)) {
      const a = condition(tail.slice(0, m.index), cols, where)
      if (!a.ok) continue
      const b = from(start + m.index + m[0].length)
      if (b) found = [a.cond, ...b]
    }
    if (!found) { const one = condition(tail, cols, where); if (one.ok) found = [one.cond] }
    memo.set(start, found)
    return found
  }
  const all = from(0)
  if (!all) return condition(text, cols, where)
  if (all.length > TABLE_LIMITS.or) return { ok: false, message: `A table can join at most ${TABLE_LIMITS.or} conditions with “or”.` }
  const [first, ...rest] = all
  return { ok: true, cond: rest.length ? { ...first!, or: rest } : first! }
}

const MIXED = 'Put the conditions joined by “or” in an “only” of their own, like “| only Status is Paid or Status is Part paid | only Amount is more than 0”; in a “from” part, use “is one of” instead, like “only Status is one of Paid, Part paid and Amount is more than 0”.'

/** One or two conditions joined by "and", each maybe "A or B" (a value may itself hold "and", so each split is tried) */
function conditions(text: string, cols: TableColumnInfo[], where: string): { ok: true; conds: TableCondition[] } | Fail {
  const re = /\s+and\s+/gi
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const a = orGroup(text.slice(0, m.index), cols, where)
    const b = orGroup(text.slice(m.index + m[0].length), cols, where)
    if (!a.ok || !b.ok) continue
    // "A or B and C" could mean two things: say how to write the one meant
    if (a.cond.or || b.cond.or) return { ok: false, message: `Pulse can't tell how ${quote(text)} is meant, because it joins conditions with both “and” and “or”. ${MIXED}` }
    return { ok: true, conds: [a.cond, b.cond] }
  }
  const one = orGroup(text, cols, where)
  return one.ok ? { ok: true, conds: [one.cond] } : one
}

/** "Name as Label" → the column and the label (the label is anything after the column's " as ") */
function withLabel(text: string, cols: TableColumnInfo[], where: string): { ok: true; col: TableColumnInfo; label: string | null; rest: string } | Fail {
  const m = matchName(text, cols)
  if (!m) return { ok: false, message: `There's no column called ${quote(text.replace(/\s+as\s+.*$/i, ''))} in ${where}.` }
  const rest = m.rest.trim()
  const as = /^(.*?)(?:^|\s)as\s+(.+)$/i.exec(rest)
  return { ok: true, col: m.col, label: as ? as[2]!.trim() : null, rest: as ? as[1]!.trim() : rest }
}

/** "this month", "last 30 days", "from Start to End" (two dates of the letter's own record): the period, without its column */
function periodWhen(w: string, scope: TableScope, ownListName: string): { ok: true; period: Omit<NonNullable<TableBlock['period']>, 'column'> } | Fail {
  const lw = w.trim().toLowerCase()
  const days = /^last\s+(\d{1,4})\s+days?$/.exec(lw)
  const between = /^from\s+(.+)$/i.exec(w.trim())
  if (lw === 'through today') return { ok: true, period: { when: 'through_today' } }
  if (lw === 'month to date') return { ok: true, period: { when: 'month_to_date' } }
  if (lw === 'this month') return { ok: true, period: { when: 'this_month' } }
  if (lw === 'last month') return { ok: true, period: { when: 'last_month' } }
  if (lw === 'this year') return { ok: true, period: { when: 'this_year' } }
  if (days) {
    const n = Number(days[1])
    if (n < 1 || n > TABLE_LIMITS.days) return { ok: false, message: `Choose 1 to ${TABLE_LIMITS.days} days.` }
    return { ok: true, period: { when: 'last_days', days: n } }
  }
  if (between) {
    const from = matchName(between[1]!, scope.own)
    const toPart = from ? /^\s*to\s+(.+)$/i.exec(from.rest) : null
    const to = toPart ? matchName(toPart[1]!, scope.own) : null
    if (!from || !to || to.rest.trim()) return { ok: false, message: `Write the dates as ${quote(`from Start date to End date`)}, two dates of ${ownListName}.` }
    if (from.col.kind !== 'date' || to.col.kind !== 'date') return { ok: false, message: `${quote(from.col.kind !== 'date' ? from.col.name : to.col.name)} isn't a date.` }
    return { ok: true, period: { when: 'between', from: from.col.name, to: to.col.name } }
  }
  return { ok: false, message: `Pulse can't read the period ${quote(w)}. Use through today, month to date, this month, last month, this year, last 30 days, or from one date to another.` }
}

/** "carried forward", "carried forward as Opening balance", "carried forward from Opening balance as Brought forward" */
function carriedPart(rest: string, scope: TableScope, ownListName: string): { ok: true; carried: NonNullable<TableBlock['carried']> } | Fail {
  const write = `Write it like ${quote('carried forward')}, ${quote('carried forward as Opening balance')} or ${quote('carried forward from Opening balance')}.`
  let tail = rest.trim()
  let from: string | null = null
  const fm = /^from\s+(.+)$/i.exec(tail)
  if (fm) {
    const m = matchName(fm[1]!, scope.own)
    if (!m) return { ok: false, message: `There's no column called ${quote(fm[1]!.replace(/\s+as\s+.*$/i, ''))} in ${ownListName}.` }
    if (!isNumeric(m.col.kind)) return { ok: false, message: `${quote(m.col.name)} isn't a number, so the balance can't start from it.` }
    from = m.col.name
    tail = m.rest.trim()
  }
  const as = /^as\s+(.+)$/i.exec(tail)
  if (tail && !as) return { ok: false, message: write }
  return { ok: true, carried: { label: as ? as[1]!.trim() : null, ...(from ? { from } : {}) } }
}

type ScopeLink = TableScope['links'][number]

/** What a link's records can show: its own columns, those one link away ("Site.Address"), and those written "Site: Address" */
function showableOf(link: ScopeLink): { cols: TableColumnInfo[]; spelled: Map<string, string> } {
  const far = farColumns(link.far)
  const spelled = new Map<string, string>()
  const colon = far.map(c => {
    const dot = c.name.indexOf('.')
    const alt = `${c.name.slice(0, dot)}: ${c.name.slice(dot + 1)}`
    spelled.set(low(alt), c.name)
    return { name: alt, kind: c.kind }
  })
  // The list's own first, so a column named like another's spelling wins
  return { cols: [...link.columns, ...far, ...colon], spelled }
}

/** "from Payments, date Paid on, about Method, takes off Amount, only …": one link's part of a merged table */
function sourcePart(text: string, scope: TableScope, ownListName: string): { ok: true; source: TableSource } | Fail {
  const example = '“from Payments, date Paid on, about Method, takes off Amount”'
  const t = text.trim()
  const lt = t.toLowerCase()
  const link = [...scope.links].sort((a, b) => low(b.label).length - low(a.label).length)
    .find(l => { const n = low(l.label); return !!n && lt.startsWith(n) && (t.length === n.length || t.charAt(n.length) === ',' || t.charAt(n.length) === ' ') })
  if (!link) return { ok: false, message: `There's no link called ${quote(t.split(',')[0]!)} on ${ownListName}. Each “from” names a link, like ${example}.` }
  const where = link.listName
  const { cols: showable, spelled } = showableOf(link)
  const s: Partial<TableSource> & { link: string; only: TableCondition[] } = { link: link.label, only: [] }
  let rest = t.slice(low(link.label).length).trim()
  const numeric = (c: TableColumnInfo, what: string): string | null => isNumeric(c.kind) ? null : `${quote(c.name)} isn't a number, so it can't be ${what}.`
  while (rest) {
    if (!rest.startsWith(',')) return { ok: false, message: `Put a comma between the parts of ${quote(text)}, like ${example}.` }
    rest = rest.slice(1).trim()
    const lr = rest.toLowerCase()
    const word = ['date', 'about', 'adds', 'add', 'takes off', 'take off', 'only'].find(w => lr === w || lr.startsWith(w + ' '))
    if (!word) return { ok: false, message: `Pulse doesn't know ${quote(rest.split(',')[0]!)} in ${quote(`from ${link.label}`)}. After the link come date, about, adds or takes off, and only, like ${example}.` }
    const after = rest.slice(word.length).trim()
    if (word === 'only') {
      const r = conditions(after, link.columns, where)
      if (!r.ok) return r
      if (r.conds.length > TABLE_LIMITS.only) return { ok: false, message: `A table can check at most ${TABLE_LIMITS.only} things about each record.` }
      s.only = r.conds
      break
    }
    const m = matchName(after, word === 'about' ? showable : link.columns)
    if (!m) return { ok: false, message: `There's no column called ${quote(after.split(',')[0]!)} in ${where}.` }
    const name = spelled.get(low(m.col.name)) ?? m.col.name
    if (word === 'date') {
      if (m.col.kind !== 'date') return { ok: false, message: `${quote(m.col.name)} isn't a date, so it can't put the lines in date order.` }
      if (s.date) return { ok: false, message: `Give ${quote(`from ${link.label}`)} one date.` }
      s.date = name
    } else if (word === 'about') {
      if (m.col.kind === null) return { ok: false, message: `${quote(m.col.name)} can't be listed in a table.` }
      if (s.about) return { ok: false, message: `Give ${quote(`from ${link.label}`)} one “about”.` }
      s.about = name
    } else {
      const bad = numeric(m.col, word.startsWith('add') ? 'added' : 'taken off')
      if (bad) return { ok: false, message: bad }
      if (s.amount) return { ok: false, message: `Give ${quote(`from ${link.label}`)} one amount: it either adds or takes off.` }
      s.amount = name
      s.takesOff = word.startsWith('take')
    }
    rest = m.rest.trim()
  }
  if (!s.date) return { ok: false, message: `Say which date of ${where} places each line, like ${quote(`from ${link.label}, date ${link.columns.find(c => c.kind === 'date')?.name ?? 'Date'}, adds Amount`)}.` }
  if (!s.amount) return { ok: false, message: `Say which amount ${quote(`from ${link.label}`)} adds or takes off, like ${quote(`adds Amount`)} or ${quote(`takes off Amount`)}.` }
  return { ok: true, source: { link: s.link, date: s.date, about: s.about ?? null, amount: s.amount, takesOff: s.takesOff ?? false, only: s.only } }
}

/** The usual headings of a merged table's columns, before any `headings`: date, about (if any), what adds, what takes off (if any) */
export function mergedColumns(sources: TableSource[]): Array<{ role: 'date' | 'about' | 'adds' | 'takes_off'; head: string }> {
  const shared = (names: string[], fallback: string): string => names.length && names.every(n => low(n) === low(names[0]!)) ? names[0]! : fallback
  const tail = (n: string): string => n.includes('.') ? n.slice(n.indexOf('.') + 1) : n
  const adds = sources.filter(s => !s.takesOff), off = sources.filter(s => s.takesOff)
  const out: Array<{ role: 'date' | 'about' | 'adds' | 'takes_off'; head: string }> = [{ role: 'date', head: shared(sources.map(s => s.date), 'Date') }]
  const abouts = sources.flatMap(s => s.about ? [tail(s.about)] : [])
  if (abouts.length) out.push({ role: 'about', head: shared(abouts, 'Details') })
  // An amount is headed by its column's name; by the link's when both sides would read the same ("Amount", "Amount")
  let a = adds.length === 1 ? adds[0]!.amount : shared(adds.map(s => s.amount), 'Added')
  let o = off.length === 1 ? off[0]!.amount : shared(off.map(s => s.amount), 'Taken off')
  if (adds.length && off.length && low(a) === low(o)) {
    a = adds.length === 1 ? adds[0]!.link : 'Added'
    o = off.length === 1 ? off[0]!.link : 'Taken off'
  }
  if (adds.length) out.push({ role: 'adds', head: a })
  if (off.length) out.push({ role: 'takes_off', head: o })
  return out
}

/** The parts every table may have under its lines: then and if none */
function tailPart(part: string, b: TableBlock, scope: TableScope, ownListName: string): Fail | null {
  const lp = part.toLowerCase()
  const after = (w: string) => part.slice(w.length).trim()
  if (lp.startsWith('then ')) {
    const r = withLabel(after('then'), scope.own, ownListName)
    if (!r.ok) return r
    if (r.rest) return { ok: false, message: `There's no column called ${quote(after('then').replace(/\s+as\s+.*$/i, ''))} in ${ownListName}.` }
    if (r.col.kind === null) return { ok: false, message: `${quote(r.col.name)} can't be shown under a table.` }
    if (b.then.length >= TABLE_LIMITS.then) return { ok: false, message: `A table can have at most ${TABLE_LIMITS.then} lines under it.` }
    b.then.push({ column: r.col.name, label: r.label })
    return null
  }
  b.empty = after('if none') || null
  return null
}

function checkOpening(b: TableBlock): Fail | null {
  if (!b.carried || (b.running && (hasPeriodStart(b.period?.when) || b.carried.from))) return null
  return { ok: false, message: 'A balance carried forward needs a running total and a period with a start date. To start from a number instead, use a running total with “carried forward from Opening balance”.' }
}

/** A table merged from several links by date (its first part starts with "from") */
function parseMerged(parts: string[], scope: TableScope, ownListName: string): TableParse {
  const b: TableBlock = { link: '', show: [], only: [], period: null, sort: null, totals: [], running: null, then: [], empty: null, sources: [] }
  let heads: string[] | null = null
  for (const part of parts) {
    const lp = part.toLowerCase()
    const after = (w: string) => part.slice(w.length).trim()
    if (lp.startsWith('from ')) {
      const r = sourcePart(after('from'), scope, ownListName)
      if (!r.ok) return r
      if (b.sources!.length >= TABLE_LIMITS.sources) return { ok: false, message: `A table can take its lines from at most ${TABLE_LIMITS.sources} links.` }
      b.sources!.push(r.source)
    } else if (lp.startsWith('headings ')) {
      heads = after('headings').split(',').map(h => h.trim())
      if (heads.some(h => !h)) return { ok: false, message: 'Put one heading between each comma in “headings”.' }
    } else if (lp.startsWith('period ')) {
      const r = periodWhen(after('period'), scope, ownListName)
      if (!r.ok) return r
      b.period = { column: '', ...r.period }
    } else if (lp.startsWith('sort ')) {
      const dir = after('sort').toLowerCase()
      if (dir !== 'oldest first' && dir !== 'newest first') return { ok: false, message: `In a table from several links, write the order as ${quote('sort oldest first')} or ${quote('sort newest first')}: each link's own date is used.` }
      b.sort = { column: '', newest: dir === 'newest first' }
    } else if (lp === 'total') {
      b.totalled = true
    } else if (lp === 'running total' || lp.startsWith('running total ')) {
      const rest = after('running total')
      const as = /^as\s+(.+)$/i.exec(rest)
      if (rest && !as) return { ok: false, message: `In a table from several links, write ${quote('running total')} or ${quote('running total as Balance')}: each link's “adds” or “takes off” says how its amount counts.` }
      b.running = { column: '', minus: null, label: as ? as[1]!.trim() : null }
    } else if (lp === 'carried forward' || lp.startsWith('carried forward ')) {
      const r = carriedPart(after('carried forward'), scope, ownListName)
      if (!r.ok) return r
      b.carried = r.carried
    } else if (lp.startsWith('then ') || lp.startsWith('if none')) {
      const bad = tailPart(part, b, scope, ownListName)
      if (bad) return bad
    } else if (lp.startsWith('total ')) {
      return { ok: false, message: 'In a table from several links, write just “total”: it adds up the amounts.' }
    } else if (lp === 'show' || lp.startsWith('show ') || lp.startsWith('only ')) {
      return { ok: false, message: `In a table from several links, each “from” says what it shows and its own “only”, like “from Payments, date Paid on, about Method, takes off Amount, only Bounced is not ticked”. Name the columns with “headings”.` }
    } else {
      return { ok: false, message: `Pulse doesn't know ${quote(part)}. In a table from several links each part starts with from, headings, period, sort, total, running total, carried forward, then or if none.` }
    }
  }
  const sources = b.sources!
  b.link = sources[0]!.link
  if (heads) {
    const cols = mergedColumns(sources)
    if (heads.length !== cols.length) return { ok: false, message: `This table has ${cols.length} columns before its running total (${cols.map(c => c.head).join(', ')}), so “headings” needs ${cols.length} names.` }
    b.heads = heads
  }
  return checkOpening(b) ?? { ok: true, block: b }
}

/**
 * Read a table placeholder (the key, "table: …") against what the letter's
 * list offers. Never throws: anything it can't read comes back as a sentence
 * saying what to fix.
 */
export function parseTableBlock(key: string, scope: TableScope, ownListName = 'this list'): TableParse {
  const body = key.trim().replace(/^table\s*:/i, '')
  const parts = body.split('|').map(p => p.trim())
  const label = parts[0] ?? ''
  if (!label) return { ok: false, message: 'Start the table with the name of a link, like {{table: Charges | show Date, Amount}}.' }
  const link = scope.links.find(l => low(l.label) === low(label))
  // "from Charges, date …": lines from one or more links, merged by date (a link really called "from …" still wins)
  if (!link && /^from\s/i.test(label)) return parseMerged(parts, scope, ownListName)
  if (!link) return { ok: false, message: `There's no link called ${quote(label)} on ${ownListName}.` }
  const where = link.listName
  const other = link.columns
  const b: TableBlock = { link: link.label, show: [], only: [], period: null, sort: null, totals: [], running: null, then: [], empty: null }
  const { cols: showable, spelled } = showableOf(link)
  const numeric = (c: TableColumnInfo, what: string): string | null => isNumeric(c.kind) ? null : `${quote(c.name)} isn't a number, so it can't be ${what}.`
  for (const part of parts.slice(1)) {
    const lp = part.toLowerCase()
    const after = (w: string) => part.slice(w.length).trim()
    if (lp === 'show' || lp.startsWith('show ')) {
      const r = shownList(after('show'), showable, where)
      if (!r.ok) return r
      const bad = r.cols.find(c => c.col.kind === null)
      if (bad) return { ok: false, message: `${quote(bad.col.name)} can't be listed in a table.` }
      b.show = r.cols.map(c => spelled.get(low(c.col.name)) ?? c.col.name)
      if (r.cols.some(c => c.head)) b.heads = r.cols.map(c => c.head)
      else delete b.heads
    } else if (lp.startsWith('only ')) {
      const r = conditions(after('only'), other, where)
      if (!r.ok) return r
      if (b.only.length + r.conds.length > TABLE_LIMITS.only) return { ok: false, message: `A table can check at most ${TABLE_LIMITS.only} things about each record.` }
      b.only.push(...r.conds)
    } else if (lp.startsWith('period ')) {
      const m = matchName(after('period'), other)
      if (!m) return { ok: false, message: `There's no date called ${quote(after('period'))} in ${where}.` }
      if (m.col.kind !== 'date') return { ok: false, message: `${quote(m.col.name)} isn't a date, so it can't choose a period.` }
      const r = periodWhen(m.rest, scope, ownListName)
      if (!r.ok) return r
      b.period = { column: m.col.name, ...r.period }
    } else if (lp.startsWith('sort ')) {
      const m = matchName(after('sort'), other)
      const dir = m?.rest.trim().toLowerCase()
      if (!m || (dir !== 'oldest first' && dir !== 'newest first')) return { ok: false, message: `Write the order like ${quote('sort Date oldest first')} or ${quote('sort Date newest first')}.` }
      if (m.col.kind !== 'date') return { ok: false, message: `${quote(m.col.name)} isn't a date, so it can't put them in date order.` }
      b.sort = { column: m.col.name, newest: dir === 'newest first' }
    } else if (lp.startsWith('running total ')) {
      const r = withLabel(after('running total'), other, where)
      if (!r.ok) return r
      const bad = numeric(r.col, 'added up')
      if (bad) return { ok: false, message: bad }
      let minus: string | null = null
      if (r.rest) {
        const mm = /^minus\s+(.+)$/i.exec(r.rest)
        const m2 = mm ? matchName(mm[1]!, other) : null
        if (!m2 || m2.rest.trim()) return { ok: false, message: `Write the running total like ${quote('running total Charge minus Payment')}.` }
        const bad2 = numeric(m2.col, 'taken off')
        if (bad2) return { ok: false, message: bad2 }
        minus = m2.col.name
      }
      b.running = { column: r.col.name, minus, label: r.label }
    } else if (lp === 'carried forward' || lp.startsWith('carried forward ')) {
      const r = carriedPart(after('carried forward'), scope, ownListName)
      if (!r.ok) return r
      b.carried = r.carried
    } else if (lp.startsWith('total ')) {
      const r = nameList(after('total'), other, where)
      if (!r.ok) return r
      const bad = r.cols.map(c => numeric(c, 'added up')).find(Boolean)
      if (bad) return { ok: false, message: bad }
      b.totals = r.cols.map(c => c.name)
    } else if (lp.startsWith('then ') || lp.startsWith('if none')) {
      const bad = tailPart(part, b, scope, ownListName)
      if (bad) return bad
    } else if (lp.startsWith('from ')) {
      return { ok: false, message: `A table that takes its lines from several links starts with its first “from”, like “{{table: from ${link.label}, date Date, adds Amount | from …}}”.` }
    } else {
      return { ok: false, message: `Pulse doesn't know ${quote(part)}. Each part starts with show, only, period, sort, total, running total, carried forward, then or if none.` }
    }
  }
  if (b.show.length === 0) return { ok: false, message: `Say which columns the table shows, like ${quote(`show ${other.slice(0, 2).map(c => c.name).join(', ') || 'Date, Amount'}`)}.` }
  if (b.show.length > TABLE_LIMITS.show) return { ok: false, message: `A table can show at most ${TABLE_LIMITS.show} columns, so it fits the page.` }
  return checkOpening(b) ?? { ok: true, block: b }
}

// ── What a filled-in table is ────────────────────────────────────────────────

/**
 * A table as filled in for one record. `text` is exactly what went into the
 * letter's text (aligned for a fixed-width font); a PDF finds it there and
 * draws a real table instead. With no records, `body` is empty and `text`
 * is the "if none" sentence and the lines under it.
 */
export interface LetterTable {
  text: string
  head: string[]
  body: string[][]
  /** The total row (if any), then the lines under the table: label, value */
  totals: string[] | null
  lines: Array<{ label: string; value: string }>
  align: Array<'left' | 'right'>
  empty: boolean
}

const cell = z.string().check(textLength({ max: 2000 }))
/** A filled-in table as the window hands it back for "Save as PDF…" (checked: it came from the window) */
export const letterTableSchema = z.object({
  text: z.string().check(textLength({ max: 200_000 })),
  head: z.array(cell).min(1).max(TABLE_LIMITS.show + 1),
  body: z.array(z.array(cell).max(TABLE_LIMITS.show + 1)).max(5000),
  totals: z.array(cell).max(TABLE_LIMITS.show + 1).nullable(),
  lines: z.array(z.object({ label: cell, value: cell })).max(TABLE_LIMITS.then + TABLE_LIMITS.show),
  align: z.array(z.enum(['left', 'right'])).max(TABLE_LIMITS.show + 1),
  empty: z.boolean(),
})

/** letter-table:preview — a table filled in for a real record in the letter editor */
export interface TablePreview {
  /** The filled-in table, or null when the placeholder can't be read */
  table: LetterTable | null
  problem: string | null
  /** The record it was filled in for */
  rowId: number | null
  recordName: string | null
}
