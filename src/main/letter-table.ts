/**
 * Tables of linked records in letters (`{{table: … }}`, written form in
 * src/shared/letterTable.ts): what a list's links offer a table, and filling
 * one in for a record.
 *
 * A loader is made for every record a batch of letters covers and reads each
 * table's data for all of them at once: the links (one query), the linked
 * records' values (one pivot query, summaries and calculations worked out in
 * it) and the letter records' own values (one more). So 200 letters cost the
 * same three queries per table as one letter, never one per record.
 *
 * Trashed linked records, and those of a list in the Trash, are left out;
 * archived ones too, except in a table that keeps a balance (they still
 * count toward what is owed). Never throws on stored data: a column or link removed later makes
 * the placeholder unknown, with a sentence saying why.
 */
import type { Database } from 'better-sqlite3-multiple-ciphers'
import { getDb } from './database'
import { listLinkTypes } from './links'
import type { WorkedOutColumn } from './worked-out'
import { loadValues, type Raw, type Rec } from './record-values'
import { savedDateFormat } from './export-shared'
import { word } from './vocab'
import { holdsOne, linkColumnSpecs, type Cardinality, type LinkType } from '../shared/links'
import { liveGrid, liveRow, notTrashedRow } from '../shared/liveRecords'
import { cellText, formatDateAs, type DateFormat } from '../shared/cellText'
import { actsAs, periodBounds, workedOutDecimals, workedOutText } from '../shared/workedOut'
import { parseNumberCell } from '../shared/numbers'
import { yearStartMonth, YEAR_START_KEY } from '../shared/dates'
import {
  parseTableBlock, tableKindOf, isNumeric, farName, mergedColumns, CARRIED_LABEL,
  type LetterTable, type TablePreview, type TableBlock, type TableKind, type TableScope, type TableCondition, type TableSource,
} from '../shared/letterTable'

interface Col extends WorkedOutColumn { position: number }

/** A link column of the linked list that gives each of its records at most one: its columns can be shown as "Link.Column" */
export interface FarLink { column: Col; typeId: number; direction: 'forward' | 'backward'; farGrid: number; farName: string }

/** A link as the letter's record sees it: the other list and the name it goes by here */
export interface TableLink { lt: LinkType; side: 'forward' | 'backward'; label: string; otherGrid: number; otherName: string; far: FarLink[] }

export interface TableContext {
  gridId: number
  gridName: string
  links: TableLink[]
  own: Col[]
  columnsOf: Map<number, Col[]>
  scope: TableScope
}

const low = (s: string): string => s.trim().toLowerCase()
const COLS = 'SELECT id, grid_id, name, column_type, config, position FROM columns'

/** Every link of a list, each way it's seen from there (a list linked to itself twice), its other list not in the Trash */
export function tableContext(gridId: number, db: Database = getDb()): TableContext {
  const grid = db.prepare('SELECT name FROM grids WHERE id = ?').get(gridId) as { name: string } | undefined
  const live = new Map((db.prepare(`SELECT id, name FROM grids g WHERE ${liveGrid('g')}`).all() as Array<{ id: number; name: string }>).map(g => [g.id, g.name]))
  const links: TableLink[] = []
  for (const lt of listLinkTypes(gridId)) {
    if (lt.from_grid_id === gridId && live.has(lt.to_grid_id)) links.push({ lt, side: 'forward', label: lt.label_forward, otherGrid: lt.to_grid_id, otherName: live.get(lt.to_grid_id)!, far: [] })
    if (lt.to_grid_id === gridId && live.has(lt.from_grid_id)) links.push({ lt, side: 'backward', label: lt.label_backward, otherGrid: lt.from_grid_id, otherName: live.get(lt.from_grid_id)!, far: [] })
  }
  const near = [...new Set([gridId, ...links.map(l => l.otherGrid)])]
  const nearCols = db.prepare(`${COLS} WHERE grid_id IN (${near.map(() => '?').join(',')}) ORDER BY position, id`).all(...near) as Col[]
  // One link further: the linked list's own link columns that give each of its records at most one (a job's System)
  const types = new Map(db.prepare('SELECT id, from_grid_id, to_grid_id, cardinality FROM link_types').all().map(t => [(t as { id: number }).id, t as { id: number; from_grid_id: number; to_grid_id: number; cardinality: Cardinality }]))
  for (const l of links) {
    for (const c of nearCols) {
      if (c.grid_id !== l.otherGrid || c.column_type !== 'link') continue
      const spec = linkColumnSpecs([c])[0]
      const type = spec ? types.get(spec.typeId) : undefined
      if (!spec || !type || !holdsOne(type.cardinality, spec.direction)) continue
      const farGrid = spec.direction === 'forward' ? type.to_grid_id : type.from_grid_id
      if (live.has(farGrid)) l.far.push({ column: c, typeId: type.id, direction: spec.direction, farGrid, farName: live.get(farGrid)! })
    }
  }
  const farIds = [...new Set(links.flatMap(l => l.far.map(f => f.farGrid)))].filter(id => !near.includes(id))
  const all = farIds.length ? [...nearCols, ...db.prepare(`${COLS} WHERE grid_id IN (${farIds.map(() => '?').join(',')}) ORDER BY position, id`).all(...farIds) as Col[]] : nearCols
  const ids = [...near, ...farIds]
  const columnsOf = new Map<number, Col[]>(ids.map(id => [id, all.filter(c => c.grid_id === id)]))
  const info = (c: Col) => ({ name: c.name, kind: tableKindOf(c) })
  const own = columnsOf.get(gridId) ?? []
  // A far list's columns, without its own links (one link away only)
  const farInfo = (f: FarLink) => ({ link: f.column.name, listName: f.farName, columns: (columnsOf.get(f.farGrid) ?? []).filter(c => c.column_type !== 'link').map(info) })
  return {
    gridId, gridName: grid?.name ?? '', links, own, columnsOf,
    scope: {
      links: links.map(l => ({ label: l.label, listName: l.otherName, columns: (columnsOf.get(l.otherGrid) ?? []).map(info), ...(l.far.length ? { far: l.far.map(farInfo) } : {}) })),
      own: own.map(info),
    },
  }
}

/** Read a table placeholder against a list: the block, or why it can't be filled in */
export function readTable(key: string, ctx: TableContext): { ok: true; block: TableBlock } | { ok: false; message: string } {
  try { return parseTableBlock(key, ctx.scope, ctx.gridName ? `“${ctx.gridName}”` : 'this list') } catch {
    return { ok: false, message: "Pulse can't read this table." }
  }
}

// ── Values ──────────────────────────────────────────────────────────────────


const MONEY = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const moneyText = (n: number): string => `${n < 0 ? '-' : ''}$${MONEY.format(Math.abs(n))}`

function numberText(n: number, decimals: number): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

/** A value as the table shows it, in the workspace's date format; money as "$1,234.50" / "-$12.00" */
function shown(col: Col, raw: Raw, fmt: DateFormat): string {
  if (raw === null || raw === '') return col.column_type === 'file_count' ? '0' : ''
  const kind = tableKindOf(col)
  if (kind === 'money') {
    const n = parseNumberCell(raw)
    return n === null ? raw : moneyText(n)
  }
  if (col.column_type === 'summary' || col.column_type === 'formula') {
    return actsAs(col) === 'date' ? (/^\d{4}-\d{2}-\d{2}/.test(raw) ? formatDateAs(raw, fmt) : '') : workedOutText(col, raw)
  }
  if (col.column_type === 'deadline') return formatDateAs(raw, fmt)
  return cellText(col.column_type, raw, { dateFormat: fmt })
}

const ymdOf = (raw: Raw): string | null => raw && /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null

function meets(cond: TableCondition, col: Col, raw: Raw, fmt: DateFormat): boolean {
  const kind = tableKindOf(col)
  switch (cond.op) {
    case 'ticked': return raw === 'true' || raw === '1'
    case 'not_ticked': return !(raw === 'true' || raw === '1')
    case 'is': case 'is_not': {
      const sameAs = (v: string | null): boolean => isNumeric(kind)
        ? parseNumberCell(raw) !== null && parseNumberCell(raw) === parseNumberCell(v)
        : low(shown(col, raw, fmt)) === low(v ?? '') || low(raw ?? '') === low(v ?? '')
      // "is one of Paid, Part paid": any of them
      const same = cond.values ? cond.values.some(sameAs) : sameAs(cond.value)
      return cond.op === 'is' ? same : !same
    }
    case 'more': case 'less': case 'at_least': case 'at_most': {
      const n = parseNumberCell(raw), v = parseNumberCell(cond.value)
      if (n === null || v === null) return false
      return cond.op === 'more' ? n > v : cond.op === 'less' ? n < v : cond.op === 'at_least' ? n >= v : n <= v
    }
  }
}

function lastMonth(today: string): { from: string; to: string } {
  const [y, m] = today.split('-').map(Number) as [number, number]
  const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return { from: ymd(new Date(y, m - 2, 1)), to: ymd(new Date(y, m - 1, 0)) }
}

// ── Text and layout ─────────────────────────────────────────────────────────

/** The widest a text column gets in the letter's plain text before it wraps */
const TEXT_WIDTH = 28
const GAP = '  '

function wrap(text: string, width: number): string[] {
  const out: string[] = []
  for (const para of text.split(/\r?\n/)) {
    let line = ''
    for (const w of para.split(/\s+/).filter(Boolean)) {
      let wordLeft = w
      while (wordLeft.length > width) {
        if (line) { out.push(line); line = '' }
        out.push(wordLeft.slice(0, width)); wordLeft = wordLeft.slice(width)
      }
      if (!line) line = wordLeft
      else if (line.length + 1 + wordLeft.length <= width) line += ' ' + wordLeft
      else { out.push(line); line = wordLeft }
    }
    out.push(line)
  }
  return out.length ? out : ['']
}

/** The table as aligned text for a fixed-width font: what copying and the on-screen letter show */
export function tableAsText(t: Omit<LetterTable, 'text'>, emptyText: string): string {
  const lineText = (l: { label: string; value: string }) => `${l.label}: ${l.value}`
  if (t.empty) return [emptyText, ...t.lines.map(lineText)].join('\n')
  const n = t.head.length
  const widths = t.head.map((h, i) => {
    const cells = [h, ...t.body.map(r => r[i] ?? ''), ...(t.totals ? [t.totals[i] ?? ''] : []), ...(i === n - 1 ? t.lines.map(l => l.value) : [])]
    const longest = Math.max(1, ...cells.map(c => c.length))
    return t.align[i] === 'left' ? Math.min(TEXT_WIDTH, longest) : longest
  })
  const pad = (s: string, i: number) => t.align[i] === 'right' ? s.padStart(widths[i]!) : s.padEnd(widths[i]!)
  const rowLines = (cells: string[]): string[] => {
    const wrapped = cells.map((c, i) => t.align[i] === 'left' ? wrap(c, widths[i]!) : [c])
    const tall = Math.max(...wrapped.map(w => w.length))
    return Array.from({ length: tall }, (_, k) => wrapped.map((w, i) => pad(w[k] ?? '', i)).join(GAP).trimEnd())
  }
  const rule = widths.map(w => '-'.repeat(w)).join(GAP)
  const out = [...rowLines(t.head), rule, ...t.body.flatMap(rowLines)]
  if (t.totals || t.lines.length) out.push(rule)
  if (t.totals) out.push(...rowLines(t.totals))
  if (t.lines.length) {
    const before = widths.slice(0, -1).reduce((a, w) => a + w + GAP.length, 0)
    for (const l of t.lines) {
      out.push(n === 1 ? lineText(l) : `${l.label.padStart(Math.max(0, before - GAP.length))}${GAP}${l.value.padStart(widths[n - 1]!)}`)
    }
  }
  return out.join('\n')
}

// ── Filling tables in, for a whole batch at once ────────────────────────────

/** Conditions any one of which lets a record in ("A or B"), each with its column */
type Alt = Array<{ cond: TableCondition; col: Col }>

/** A column one link away, standing in as a column of the linked list with an id below 0 */
type FarCols = Map<number, { link: FarLink; col: Col }>

interface OwnLoaded { then: Array<{ col: Col; label: string }>; from: Col | null; to: Col | null; carriedFrom: Col | null }

interface OneLoaded {
  kind: 'one'
  link: TableLink
  cols: { show: Col[]; sort: Col | null; period: Col | null; totals: Col[]; running: Col | null; minus: Col | null; only: Alt[] }
  far: FarCols
  linked: Map<number, Rec[]>
}

interface SourceLoaded { src: TableSource; date: Col; about: Col | null; amount: Col; only: Alt[]; linked: Map<number, Rec[]> }

interface MergedLoaded { kind: 'merged'; sources: SourceLoaded[] }

type Loaded = (OneLoaded | MergedLoaded) & { own: OwnLoaded; ownValues: Map<number, Rec>; records: string }

/** One line of a merged table, before it's shown */
interface Entry { date: string | null; src: number; rec: Rec; source: SourceLoaded; amount: number }

/**
 * Fills in tables for the records of one list. Made once per letter, or once
 * for a whole batch of letters (`rowIds` all of them), so each table's data
 * is read in a few queries for everyone.
 *
 * A table that keeps a balance (a running total or a balance carried
 * forward) counts archived linked records too, and lists those in its period:
 * archiving a paid charge mustn't change what is owed. Other tables leave
 * archived records out. Records in the Trash never count.
 */
export class LetterTableLoader {
  private ctx: TableContext | null = null
  private readonly loaded = new Map<string, Loaded | string>()
  private fmt: DateFormat | null = null
  private yearStart: number | null = null
  /** How many queries the loader has run (tests check a batch doesn't run one per record) */
  queries = 0

  constructor(private readonly gridId: number, private readonly rowIds: number[], private readonly today: string, private readonly db: Database = getDb()) {}

  context(): TableContext {
    if (!this.ctx) { this.ctx = tableContext(this.gridId, this.db); this.queries += 3 }
    return this.ctx
  }

  private dateFormat(): DateFormat {
    this.fmt ??= savedDateFormat()
    return this.fmt
  }

  private ourYear(): number {
    if (this.yearStart === null) {
      const raw = (this.db.prepare('SELECT value FROM settings WHERE key = ?').get(YEAR_START_KEY) as { value: string } | undefined)?.value
      this.yearStart = yearStartMonth(raw)
    }
    return this.yearStart
  }

  /** The columns of a link's records by name, one link away ("System.Address") included; throws when one is gone */
  private namer(link: TableLink): { named: (name: string | null | undefined) => Col | null; need: (name: string) => Col; far: FarCols } {
    const ctx = this.context()
    const other = ctx.columnsOf.get(link.otherGrid) ?? []
    const named = (name: string | null | undefined): Col | null => name ? other.find(c => low(c.name) === low(name)) ?? null : null
    const far: FarCols = new Map()
    const need = (name: string): Col => {
      const plain = named(name)
      if (plain) return plain
      for (const f of link.far) {
        const head = `${low(f.column.name)}.`
        if (!low(name).startsWith(head)) continue
        const fc = (ctx.columnsOf.get(f.farGrid) ?? []).find(c => low(c.name) === low(name.trim().slice(head.length)))
        if (!fc || fc.column_type === 'link') continue
        const id = -(far.size + 1)
        far.set(id, { link: f, col: fc })
        return { ...fc, id, name: farName(f.column.name, fc.name) }
      }
      throw new Error('A column the table names is gone')
    }
    return { named, need, far }
  }

  /** Each letter record's linked records through `link`, with the values of `cols` (and those one link away) */
  private linkedRecords(link: TableLink, cols: Array<Col | null>, far: FarCols, withArchived: boolean): Map<number, Rec[]> {
    const mine = link.side === 'forward' ? 'from_row_id' : 'to_row_id'
    const theirs = link.side === 'forward' ? 'to_row_id' : 'from_row_id'
    const pairs = this.db.prepare(`SELECT ${mine} AS owner, ${theirs} AS other FROM record_links
      WHERE link_type_id = ? AND ${mine} IN (SELECT value FROM json_each(?)) ORDER BY id`).all(link.lt.id, JSON.stringify(this.rowIds)) as Array<{ owner: number; other: number }>
    const otherCols = [...new Map(cols.filter((c): c is Col => !!c && c.id > 0).map(c => [c.id, c])).values()]
    const alive = withArchived ? notTrashedRow('r') : liveRow('r')
    const recs = new Map(loadValues(this.db, otherCols, { ids: [...new Set(pairs.map(p => p.other))], today: this.today, where: `${alive} AND r.grid_id = ${Math.trunc(link.otherGrid)}` }).map(r => [r.id, r]))
    this.queries += 2
    const linked = new Map<number, Rec[]>()
    for (const p of pairs) {
      const r = recs.get(p.other)
      if (!r) continue
      const list = linked.get(p.owner) ?? []
      if (!list.includes(r)) list.push(r)
      linked.set(p.owner, list)
    }
    this.loadFar(far, [...recs.values()])
    return linked
  }

  /** Everything one table needs, for every record of the batch; a string says why it can't be filled in */
  private load(block: TableBlock): Loaded | string {
    const ctx = this.context()
    const linkOf = (label: string) => ctx.links.find(l => low(l.label) === low(label))
    const ownNamed = (name: string | null | undefined): Col | null => name ? ctx.own.find(c => low(c.name) === low(name)) ?? null : null
    const own: OwnLoaded = {
      then: block.then.map(t => ({ col: ownNamed(t.column)!, label: t.label ?? t.column })),
      from: ownNamed(block.period?.from), to: ownNamed(block.period?.to), carriedFrom: ownNamed(block.carried?.from),
    }
    if (own.then.some(t => !t.col) || (block.carried?.from && !own.carriedFrom)) throw new Error('A column the table names is gone')
    const balance = !!(block.running || block.carried)
    const alts = (only: TableCondition[], need: (name: string) => Col): Alt[] => only.map(c => [c, ...(c.or ?? [])].map(cond => ({ cond, col: need(cond.column) })))
    let shape: OneLoaded | MergedLoaded
    if (block.sources?.length) {
      const sources: SourceLoaded[] = []
      for (const src of block.sources) {
        const link = linkOf(src.link)
        if (!link) return `There's no link called “${src.link}”.`
        const { named, need, far } = this.namer(link)
        const date = named(src.date), amount = named(src.amount)
        if (!date || !amount) throw new Error('A column the table names is gone')
        const about = src.about ? need(src.about) : null
        const only = alts(src.only, need)
        const linked = this.linkedRecords(link, [date, amount, about, ...only.flat().map(o => o.col)], far, true)
        sources.push({ src, date, about, amount, only, linked })
      }
      shape = { kind: 'merged', sources }
    } else {
      const link = linkOf(block.link)
      if (!link) return `There's no link called “${block.link}”.`
      const { named, need, far } = this.namer(link)
      const cols: OneLoaded['cols'] = {
        show: block.show.map(need), sort: named(block.sort?.column), period: named(block.period?.column),
        totals: block.totals.map(need), running: named(block.running?.column), minus: named(block.running?.minus),
        only: alts(block.only, need),
      }
      const linked = this.linkedRecords(link, [...cols.show, cols.sort, cols.period, ...cols.totals, cols.running, cols.minus, ...cols.only.flat().map(o => o.col)], far, balance)
      shape = { kind: 'one', link, cols, far, linked }
    }
    const ownCols = [...new Map([...own.then.map(t => t.col), own.from, own.to, own.carriedFrom].filter((c): c is Col => !!c).map(c => [c.id, c])).values()]
    const ownValues = new Map(ownCols.length ? loadValues(this.db, ownCols, { ids: this.rowIds, today: this.today, where: notTrashedRow('r') }).map(r => [r.id, r]) : [])
    if (ownCols.length) this.queries += 1
    const firstGrid = shape.kind === 'one' ? shape.link.otherGrid : linkOf(shape.sources[0]!.src.link)!.otherGrid
    return { ...shape, own, ownValues, records: word('record', { many: true }, firstGrid) }
  }

  /**
   * The values of columns one link away, onto each listed record under its
   * stand-in id: per far link, the links (one query) and the far records'
   * values (one pivot query), for every listed record of the batch at once.
   * A far record archived or in the Trash shows nothing.
   */
  private loadFar(far: FarCols, recs: Rec[]): void {
    if (far.size === 0 || recs.length === 0) return
    const byLink = new Map<number, Array<[number, Col]>>()
    for (const [id, f] of far) byLink.set(f.link.column.id, [...(byLink.get(f.link.column.id) ?? []), [id, f.col]])
    const recIds = JSON.stringify(recs.map(r => r.id))
    for (const entries of byLink.values()) {
      const f = far.get(entries[0]![0])!.link
      const [mine, theirs] = f.direction === 'forward' ? ['from_row_id', 'to_row_id'] : ['to_row_id', 'from_row_id']
      const pairs = this.db.prepare(`SELECT ${mine} AS rec, ${theirs} AS other FROM record_links
        WHERE link_type_id = ? AND ${mine} IN (SELECT value FROM json_each(?)) ORDER BY id`).all(f.typeId, recIds) as Array<{ rec: number; other: number }>
      const farCols = [...new Map(entries.map(([, c]) => [c.id, c])).values()]
      const farRecs = new Map(loadValues(this.db, farCols, { ids: [...new Set(pairs.map(p => p.other))], today: this.today, where: `${liveRow('r')} AND r.grid_id = ${Math.trunc(f.farGrid)}` }).map(r => [r.id, r]))
      this.queries += 2
      const byId = new Map(recs.map(r => [r.id, r]))
      for (const p of pairs) {
        const fr = farRecs.get(p.other), r = byId.get(p.rec)
        if (!fr || !r || r.values.has(entries[0]![0])) continue
        for (const [id, c] of entries) r.values.set(id, fr.values.get(c.id) ?? null)
      }
    }
  }

  /** The table for one record of the batch, or why it can't be filled in */
  fill(block: TableBlock, rowId: number): LetterTable | { problem: string } {
    const key = JSON.stringify(block)
    let l = this.loaded.get(key)
    if (l === undefined) {
      try { l = this.load(block) } catch { l = "Pulse couldn't read this table's records." }
      this.loaded.set(key, l)
    }
    if (typeof l === 'string') return { problem: l }
    return l.kind === 'merged' ? this.buildMerged(block, l, rowId) : this.build(block, l, rowId)
  }

  /** Which dates the table's period covers, for one letter record; null when it has none */
  private rangeFor(block: TableBlock, own: OwnLoaded, ownRaw: (c: Col | null) => Raw): { from: string | null; to: string | null } | null {
    const p = block.period
    if (!p) return null
    switch (p.when) {
      case 'through_today': return { from: null, to: this.today }
      case 'month_to_date': return { from: periodBounds('this_month', this.today).from, to: this.today }
      case 'this_month': case 'this_year': case 'last_days': return periodBounds(p.when, this.today, p.days, this.ourYear())
      case 'last_month': return lastMonth(this.today)
      // A blank start or end leaves that side open
      case 'between': return { from: ymdOf(ownRaw(own.from)), to: ymdOf(ownRaw(own.to)) }
    }
  }

  private build(block: TableBlock, l: OneLoaded & { own: OwnLoaded; ownValues: Map<number, Rec>; records: string }, rowId: number): LetterTable {
    const fmt = this.dateFormat()
    const { cols, own } = l
    const mineRec = l.ownValues.get(rowId)
    const ownRaw = (c: Col | null): Raw => c ? mineRec?.values.get(c.id) ?? null : null
    const range = cols.period ? this.rangeFor(block, own, ownRaw) : null
    let recs = (l.linked.get(rowId) ?? []).filter(r => cols.only.every(alt => alt.some(o => meets(o.cond, o.col, r.values.get(o.col.id) ?? null, fmt))))
    // "carried forward": the record's own opening number, plus the running total of everything dated before the period, on a first line
    let carried: number | null = null
    if (block.carried && block.running && cols.running) {
      const rc = cols.running, mc = cols.minus
      const opening = own.carriedFrom ? parseNumberCell(ownRaw(own.carriedFrom)) ?? 0 : null
      let before: number | null = null
      if (cols.period && range?.from) {
        const pc = cols.period, from = range.from
        before = recs.filter(r => { const d = ymdOf(r.values.get(pc.id) ?? null); return d !== null && d < from })
          .reduce((a, r) => a + (parseNumberCell(r.values.get(rc.id) ?? null) ?? 0) - (mc ? parseNumberCell(r.values.get(mc.id) ?? null) ?? 0 : 0), 0)
      }
      if (opening !== null || before !== null) carried = (opening ?? 0) + (before ?? 0)
    }
    if (range && cols.period) {
      const pc = cols.period
      recs = recs.filter(r => {
        const d = ymdOf(r.values.get(pc.id) ?? null)
        return d !== null && (!range.from || d >= range.from) && (!range.to || d <= range.to)
      })
    }
    recs = [...recs].sort((a, b) => a.position - b.position || a.id - b.id)
    if (block.sort && cols.sort) {
      const sc = cols.sort, dir = block.sort.newest ? -1 : 1
      // Records without the date go last either way
      recs.sort((a, b) => {
        const x = ymdOf(a.values.get(sc.id) ?? null), y = ymdOf(b.values.get(sc.id) ?? null)
        if (x === y) return 0
        if (x === null) return 1
        if (y === null) return -1
        return x < y ? -dir : dir
      })
    }
    const kinds: TableKind[] = cols.show.map(c => tableKindOf(c) ?? 'text')
    // A column one link away is headed by its own name ("Address"), or "System: Address" when another column reads the same
    const plainHead = (c: Col): string => c.id < 0 ? l.far.get(c.id)?.col.name ?? c.name : c.name
    const head = cols.show.map((c, i) => {
      const mine = block.heads?.[i]
      if (mine) return mine
      if (c.id > 0) return c.name
      const clash = cols.show.some((o, k) => k !== i && low(block.heads?.[k] || plainHead(o)) === low(plainHead(c)))
      return clash ? c.name.replace('.', ': ') : plainHead(c)
    })
    const align: Array<'left' | 'right'> = kinds.map(k => isNumeric(k) ? 'right' : 'left')
    const body = recs.map(r => cols.show.map(c => shown(c, r.values.get(c.id) ?? null, fmt)))
    if (block.running && cols.running) {
      const rc = cols.running, mc = cols.minus
      const money = tableKindOf(rc) === 'money' || (mc !== null && tableKindOf(mc) === 'money') || (own.carriedFrom !== null && tableKindOf(own.carriedFrom) === 'money')
      const decimals = money ? 2 : Math.max(this.decimalsOf(rc, recs), mc ? this.decimalsOf(mc, recs) : 0)
      let sum = carried ?? 0
      head.push(block.running.label ?? 'Running total')
      align.push('right')
      recs.forEach((r, i) => {
        sum += (parseNumberCell(r.values.get(rc.id) ?? null) ?? 0) - (mc ? parseNumberCell(r.values.get(mc.id) ?? null) ?? 0 : 0)
        body[i]!.push(money ? moneyText(sum) : numberText(sum, decimals))
      })
      if (carried !== null) body.unshift([...cols.show.map((_, i) => i === 0 ? block.carried?.label ?? CARRIED_LABEL : ''), money ? moneyText(carried) : numberText(carried, decimals)])
    }
    let totals: string[] | null = null
    // A total of a column the table doesn't show goes in as a line under it
    const hiddenTotals: Array<{ label: string; value: string }> = []
    if (cols.totals.length && recs.length) {
      const row = head.map(() => '')
      for (const tc of cols.totals) {
        const i = cols.show.findIndex(c => c.id === tc.id)
        const sum = recs.reduce((a, r) => a + (parseNumberCell(r.values.get(tc.id) ?? null) ?? 0), 0)
        const text = tableKindOf(tc) === 'money' ? moneyText(sum) : numberText(sum, this.decimalsOf(tc, recs))
        if (i >= 0) row[i] = text
        else hiddenTotals.push({ label: `Total ${tc.name}`, value: text })
      }
      if (row.some(v => v !== '')) {
        const labelAt = row.findIndex((v, i) => v === '' && i < cols.show.length)
        if (labelAt >= 0) row[labelAt] = 'Total'
        totals = row
      }
    }
    return this.finish(block, l, head, body, totals, align, hiddenTotals, ownRaw)
  }

  /**
   * A table merged from several links: each link's records (by its own
   * `only`), placed by their own date, oldest first unless `sort newest
   * first`; on the same day, in the order the links are written, then the
   * records' own order. Undated records go last, and out of any period.
   */
  private buildMerged(block: TableBlock, l: MergedLoaded & { own: OwnLoaded; ownValues: Map<number, Rec>; records: string }, rowId: number): LetterTable {
    const fmt = this.dateFormat()
    const own = l.own
    const mineRec = l.ownValues.get(rowId)
    const ownRaw = (c: Col | null): Raw => c ? mineRec?.values.get(c.id) ?? null : null
    const range = this.rangeFor(block, own, ownRaw)
    let entries: Entry[] = l.sources.flatMap((s, src) => (s.linked.get(rowId) ?? [])
      .filter(r => s.only.every(alt => alt.some(o => meets(o.cond, o.col, r.values.get(o.col.id) ?? null, fmt))))
      .map(rec => {
        const n = parseNumberCell(rec.values.get(s.amount.id) ?? null) ?? 0
        return { date: ymdOf(rec.values.get(s.date.id) ?? null), src, rec, source: s, amount: s.src.takesOff ? -n : n }
      }))
    let carried: number | null = null
    if (block.carried && block.running) {
      const opening = own.carriedFrom ? parseNumberCell(ownRaw(own.carriedFrom)) ?? 0 : null
      const from = range?.from ?? null
      const before = from ? entries.filter(e => e.date !== null && e.date < from).reduce((a, e) => a + e.amount, 0) : null
      if (opening !== null || before !== null) carried = (opening ?? 0) + (before ?? 0)
    }
    if (range) entries = entries.filter(e => e.date !== null && (!range.from || e.date >= range.from) && (!range.to || e.date <= range.to))
    const dir = block.sort?.newest ? -1 : 1
    entries.sort((a, b) => {
      if (a.date !== b.date) {
        if (a.date === null) return 1
        if (b.date === null) return -1
        return a.date < b.date ? -dir : dir
      }
      return a.src - b.src || a.rec.position - b.rec.position || a.rec.id - b.rec.id
    })
    const layout = mergedColumns(l.sources.map(s => s.src))
    const head = layout.map((c, i) => block.heads?.[i] || c.head)
    const align: Array<'left' | 'right'> = layout.map(c => c.role === 'adds' || c.role === 'takes_off' ? 'right' : 'left')
    const body = entries.map(e => layout.map(c => {
      const raw = (col: Col) => e.rec.values.get(col.id) ?? null
      switch (c.role) {
        case 'date': return shown(e.source.date, raw(e.source.date), fmt)
        case 'about': return e.source.about ? shown(e.source.about, raw(e.source.about), fmt) : ''
        case 'adds': return e.source.src.takesOff ? '' : shown(e.source.amount, raw(e.source.amount), fmt)
        case 'takes_off': return e.source.src.takesOff ? shown(e.source.amount, raw(e.source.amount), fmt) : ''
      }
    }))
    const money = l.sources.some(s => tableKindOf(s.amount) === 'money') || (own.carriedFrom !== null && tableKindOf(own.carriedFrom) === 'money')
    const decimalsOf = (sources: SourceLoaded[]): number => Math.max(0, ...sources.map(s => this.decimalsOf(s.amount, entries.filter(e => e.source === s).map(e => e.rec))))
    const amountText = (n: number, sources: SourceLoaded[]): string => money ? moneyText(n) : numberText(n, decimalsOf(sources))
    if (block.running) {
      let sum = carried ?? 0
      head.push(block.running.label ?? 'Running total')
      align.push('right')
      entries.forEach((e, i) => { sum += e.amount; body[i]!.push(amountText(sum, l.sources)) })
      if (carried !== null) body.unshift([...layout.map((_, i) => i === 0 ? block.carried?.label ?? CARRIED_LABEL : ''), amountText(carried, l.sources)])
    }
    let totals: string[] | null = null
    if (block.totalled && entries.length) {
      totals = head.map(() => '')
      layout.forEach((c, i) => {
        if (c.role !== 'adds' && c.role !== 'takes_off') return
        const off = c.role === 'takes_off'
        const sources = l.sources.filter(s => s.src.takesOff === off)
        // Entered as they were: a payment's column adds up what was paid
        const sum = entries.filter(e => e.source.src.takesOff === off).reduce((a, e) => a + (off ? -e.amount : e.amount), 0)
        totals![i] = amountText(sum, sources)
      })
      totals[0] = 'Total'
    }
    return this.finish(block, l, head, body, totals, align, [], ownRaw)
  }

  /** The lines under the table and its text */
  private finish(block: TableBlock, l: { own: OwnLoaded; records: string }, head: string[], body: string[][], totals: string[] | null, align: Array<'left' | 'right'>,
    hiddenTotals: Array<{ label: string; value: string }>, ownRaw: (c: Col | null) => Raw): LetterTable {
    const fmt = this.dateFormat()
    const lines = [...hiddenTotals, ...l.own.then.map(t => ({ label: t.label, value: shown(t.col, ownRaw(t.col), fmt) }))]
    const t: Omit<LetterTable, 'text'> = { head, body, totals, lines, align, empty: body.length === 0 }
    return { ...t, text: tableAsText(t, block.empty ?? `No ${l.records} to list.`) }
  }

  /** Decimals for a total of a plain number: the column's own, else the most any value has (up to 4) */
  private decimalsOf(col: Col, recs: Rec[]): number {
    const own = workedOutDecimals(col)
    if (own !== null) return own
    let d = 0
    for (const r of recs) {
      const m = /\.(\d+)/.exec((r.values.get(col.id) ?? '').replace(/[$,\s]/g, ''))
      if (m) d = Math.max(d, Math.min(4, m[1]!.length))
    }
    return d
  }
}

// ── The letter editor's table dialog ─────────────────────────────────────────

/**
 * A table placeholder filled in for a real record of the list: the one given,
 * else the first by name that has something linked that way (else the first).
 */
export function previewTable(gridId: number, key: string, rowId: number | null, today: string): TablePreview {
  const db = getDb()
  const ctx = tableContext(gridId, db)
  const read = readTable(key, ctx)
  if (!read.ok) return { table: null, problem: read.message, rowId: null, recordName: null }
  const link = ctx.links.find(l => low(l.label) === low(read.block.link))!
  const mine = link.side === 'forward' ? 'from_row_id' : 'to_row_id'
  const pick = rowId ?? (db.prepare(`SELECT r.id FROM rows r WHERE r.grid_id = ? AND ${liveRow('r')}
    ORDER BY EXISTS (SELECT 1 FROM record_links l WHERE l.link_type_id = ? AND l.${mine} = r.id) DESC,
      COALESCE(NULLIF(r.display_name, ''), '~') COLLATE NOCASE, r.id LIMIT 1`).get(gridId, link.lt.id) as { id: number } | undefined)?.id ?? null
  if (pick === null) return { table: null, problem: null, rowId: null, recordName: null }
  const name = (db.prepare('SELECT display_name FROM rows WHERE id = ?').get(pick) as { display_name: string | null } | undefined)?.display_name ?? null
  const filled = new LetterTableLoader(gridId, [pick], today, db).fill(read.block, pick)
  return 'problem' in filled
    ? { table: null, problem: filled.problem, rowId: pick, recordName: name }
    : { table: filled, problem: null, rowId: pick, recordName: name }
}
