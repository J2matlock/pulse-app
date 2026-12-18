/**
 * Worked-out columns as SQL (summary of linked records, calculated).
 *
 * The one mechanism: each such column's value is a SQL expression built here
 * and placed inside whatever single query reads the records: the grid's pivot
 * query (grid, record page, reports, exports, letters, forms) and the deadline
 * loader's per-column query (rules on a summary date, a limited-number rule
 * counting from a summary). Nothing is stored, so there's nothing to keep in
 * step: a link added, a record archived or trashed, a list restored, a cell
 * edited or undone, an import or a backup restore all show at the next read,
 * and "this year" or "the last 30 days" move with the calendar.
 *
 * Anything that can't be worked out (a deleted input column or link, settings
 * that can't be read, a circle of columns that use each other) gives NULL:
 * the cell shows nothing and never throws on stored data. Blank inputs and a
 * division by zero are NULL too (SQLite's own NULL rules).
 *
 * Every value written into SQL is a checked integer, a number, or a quoted
 * literal with its quotes doubled; nothing typed by a person is pasted in raw.
 *
 * Must not import vocab.ts or database.ts (database.ts imports this).
 */
import type { Database } from 'better-sqlite3-multiple-ciphers'
import { liveGrid, liveRow, notTrashedRow } from '../shared/liveRecords'
import { formulaConfigOf, summaryConfigOf, periodBounds, limitBounds, actsAs, formulaInputKind as inputKind, type SummaryConfig } from '../shared/workedOut'
import { readStoredFormula, type FormulaNode } from '../shared/formula'
import { localDateString, yearStartMonth, YEAR_START_KEY } from '../shared/dates'
import { MIN_YEAR, MAX_YEAR } from '../shared/ymd'
import { linkColumnSpecs, linkValueSql } from '../shared/links'

export interface WorkedOutColumn { id: number; grid_id: number; name: string; column_type: string; config: string | null }

/**
 * "The next <deadline> due among linked records": due dates come from the
 * deadline engine in JavaScript, not from SQL. Before a query that needs
 * them, the deadline loader (deadlines.ts registers itself here; this file
 * can't import it) works out that column's due dates into a temporary table,
 * which the summary's SQL then reads inside the one query. A list that
 * doesn't use it never fills the table. The table is filled again when the
 * day or anything in the database has changed since (`total_changes()`), and
 * always inside a transaction, which could roll the rows back.
 */
export type NextDueProvider = (db: Database, columnId: number, today: string) => Array<{ rowId: number; due: string }> | null
let nextDueProvider: NextDueProvider | null = null
export function setNextDueProvider(fn: NextDueProvider): void { nextDueProvider = fn }
const nextDueFilled = new Map<number, { db: Database; today: string; changes: number }>()
/** Columns being worked out now: a deadline that reads the summary that reads it gives nothing, not a loop */
const nextDueComputing = new Set<number>()

export function clearWorkedOutCache(): void {
  nextDueFilled.clear()
  nextDueComputing.clear()
}

const changesNow = (db: Database): number => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n

/** Fill the due dates of a deadline column for `today`; false when they can't be worked out */
function fillNextDue(db: Database, columnId: number, today: string): boolean {
  if (!nextDueProvider || nextDueComputing.has(columnId)) return false
  const hit = nextDueFilled.get(columnId)
  if (hit && hit.db === db && hit.today === today && !db.inTransaction && hit.changes === changesNow(db)) return true
  nextDueComputing.add(columnId)
  try {
    const rows = nextDueProvider(db, columnId, today)
    if (!rows) return false
    const before = changesNow(db)
    db.exec('CREATE TEMP TABLE IF NOT EXISTS pulse_next_due (column_id INTEGER NOT NULL, row_id INTEGER NOT NULL, due TEXT NOT NULL, PRIMARY KEY (column_id, row_id)) WITHOUT ROWID')
    db.prepare('DELETE FROM temp.pulse_next_due WHERE column_id = ?').run(columnId)
    const ins = db.prepare('INSERT OR REPLACE INTO temp.pulse_next_due (column_id, row_id, due) VALUES (?, ?, ?)')
    for (const r of rows) ins.run(columnId, r.rowId, r.due)
    const after = changesNow(db)
    // Filling this table isn't a change to the data: other columns filled just before stay good
    for (const e of nextDueFilled.values()) if (e.db === db && e.changes === before) e.changes = after
    if (db.inTransaction) nextDueFilled.delete(columnId)
    else nextDueFilled.set(columnId, { db, today, changes: after })
    return true
  } finally {
    nextDueComputing.delete(columnId)
  }
}
interface LinkTypeRow { id: number; from_grid_id: number; to_grid_id: number; label_forward: string; label_backward: string }

/** How deep summaries of summaries and formulas of formulas may go */
const MAX_DEPTH = 10
/** Per-root-call expansion budget to bound acyclic diamond DAGs */
const MAX_EXPANSIONS = 400
/** Maximum generated SQL length (bytes/chars) for one worked-out expression */
const MAX_SQL_LENGTH = 65_536

type Kind = 'number' | 'date'
interface Expr { sql: string; kind: Kind }

/** How many files the record `alias` has, as the grid's query counts them */
function fileCountSql(alias: string): string {
  return `(SELECT COUNT(*) FROM attachments a WHERE a.row_id = ${alias}.id AND a.deleted_at IS NULL)`
}

/** A SQL string literal */
export function sqlText(s: string): string {
  return `'${s.replace(/\0/g, '').replace(/'/g, "''")}'`
}

/** A finite number as a REAL literal (so 5 / 2 is 2.5, not 2) */
function sqlNumber(v: number): string {
  if (!Number.isFinite(v)) return 'NULL'
  const s = String(v)
  return /^-?\d+$/.test(s) ? `${s}.0` : s
}

/** SQLite folds only ASCII letters with COLLATE NOCASE; do the same here */
const asciiLower = (s: string): string => s.replace(/[A-Z]/g, c => c.toLowerCase())

/**
 * A stored cell's text as a number, the way people type them ("$1,234.50",
 * "12 000"): NULL when it's blank or not a number ("TBD"). Matches
 * shared/numbers.ts parseNumberCell for everything a number column holds.
 */
export function numberSql(text: string): string {
  // CAST accepts just a numeric prefix. Check the whole mantissa and optional
  // exponent first so e.g. a retained "1-2" never contributes 1 to a total.
  const cleaned = ["'$'", "','", "' '", 'char(9)', 'char(10)', 'char(13)', 'char(160)', 'char(8239)']
    .reduce((sql, ch) => `replace(${sql},${ch},'')`, text)
  return `(SELECT CASE WHEN s GLOB '*[0-9]*' AND s NOT GLOB '*[^-+0-9.eE]*'
    AND s NOT GLOB '*[^eE][-+]*' AND s NOT GLOB '*.*.*'
    AND (s NOT GLOB '*[eE]*' OR (s GLOB '*[0-9]*[eE]*[0-9]' AND s NOT GLOB '*[eE]*[eE.]*'))
    AND abs(CAST(s AS REAL)) <= ${Number.MAX_VALUE} THEN CAST(s AS REAL) END
    FROM (SELECT ${cleaned} AS s))`
}

/** A stored cell's text as 'YYYY-MM-DD', or NULL when it isn't a date */
export function dateSql(text: string): string {
  // Round-trip the calendar date so SQLite's rollover of Feb 31 can't
  // win an earliest/latest comparison or silently change a day count.
  return `(SELECT CASE WHEN s BETWEEN '${MIN_YEAR}-01-01' AND '${MAX_YEAR}-12-31'
    AND date(s, '+0 days') = s THEN s END FROM (SELECT substr(${text}, 1, 10) AS s))`
}

export class WorkedOutBuilder {
  private readonly colsById = new Map<number, WorkedOutColumn | null>()
  private readonly linkTypes = new Map<number, LinkTypeRow | null>()
  private aliasCount = 0
  private remainingExpansions = 0

  private consumeExpansion(): boolean {
    if (this.remainingExpansions <= 0) return false
    this.remainingExpansions -= 1
    return true
  }

  /**
   * pivot: alias `r` is the grid's pivot query, whose cells come in as `c`
   * (MAX(CASE …) reads them without another lookup). Otherwise every cell is
   * read with its own indexed lookup.
   */
  constructor(private readonly db: Database, private readonly today: string, private readonly pivot: boolean) {}

  private yearStartMonth: number | null = null
  /** The month the workspace's year starts in (Settings), read once */
  private yearStart(): number {
    if (this.yearStartMonth === null) {
      const raw = (this.db.prepare('SELECT value FROM settings WHERE key = ?').get(YEAR_START_KEY) as { value: string } | undefined)?.value
      this.yearStartMonth = yearStartMonth(raw)
    }
    return this.yearStartMonth
  }

  /** Columns already loaded by the caller, so they aren't read again */
  remember(cols: WorkedOutColumn[]): this {
    for (const c of cols) this.colsById.set(c.id, c)
    return this
  }

  private column(id: number): WorkedOutColumn | null {
    if (!this.colsById.has(id)) {
      const c = this.db.prepare('SELECT id, grid_id, name, column_type, config FROM columns WHERE id = ?').get(id) as WorkedOutColumn | undefined
      this.colsById.set(id, c ?? null)
    }
    return this.colsById.get(id) ?? null
  }

  private linkType(id: number): LinkTypeRow | null {
    if (!this.linkTypes.has(id)) {
      const t = this.db.prepare('SELECT id, from_grid_id, to_grid_id, label_forward, label_backward FROM link_types WHERE id = ?').get(id) as LinkTypeRow | undefined
      this.linkTypes.set(id, t ?? null)
    }
    return this.linkTypes.get(id) ?? null
  }

  private cell(columnId: number, alias: string): string {
    const id = Math.trunc(columnId)
    return this.pivot && alias === 'r'
      ? `MAX(CASE WHEN c.column_id = ${id} THEN c.value END)`
      : `(SELECT value FROM cells WHERE row_id = ${alias}.id AND column_id = ${id})`
  }

  /** A column read as a number or a date, on the record `alias`; null when it can't be */
  private input(col: WorkedOutColumn, alias: string, depth: number, visiting: Set<number>): Expr | null {
    if (!this.consumeExpansion()) return null
    switch (col.column_type) {
      case 'number': case 'currency': return { sql: numberSql(this.cell(col.id, alias)), kind: 'number' }
      // A Deadline column's cell is a date too (the day it was done), the one a letter prints
      case 'date': case 'deadline': return { sql: dateSql(this.cell(col.id, alias)), kind: 'date' }
      case 'file_count': return { sql: fileCountSql(alias), kind: 'number' }
      case 'summary': case 'formula': {
        const kind = inputKind(col)
        const v = this.expandValue(col, alias, depth, visiting)
        if (!kind || !v) return null
        return { sql: kind === 'number' ? `CAST(${v} AS REAL)` : v, kind }
      }
      default: return null
    }
  }

  /** The SQL for a worked-out column's value on the record `alias` (text, or NULL); null when it can't be worked out */
  value(col: WorkedOutColumn, alias = 'r', depth = 0, visiting: Set<number> = new Set()): string | null {
    if (depth === 0) this.remainingExpansions = MAX_EXPANSIONS
    const out = this.expandValue(col, alias, depth, visiting)
    return out !== null && out.length <= MAX_SQL_LENGTH ? out : null
  }

  private expandValue(col: WorkedOutColumn, alias: string, depth: number, visiting: Set<number>): string | null {
    if (depth > MAX_DEPTH || visiting.has(col.id) || !this.consumeExpansion()) return null
    const next = new Set(visiting).add(col.id)
    let out: string | null = null
    if (col.column_type === 'summary') {
      const cfg = summaryConfigOf(col)
      out = cfg ? this.summary(col, cfg, alias, depth, next) : null
    } else if (col.column_type === 'formula') {
      const cfg = formulaConfigOf(col)
      const ast = cfg ? readStoredFormula(cfg.expr) : null
      if (!cfg || !ast) return null
      const e = this.formula(ast, col.grid_id, alias, depth, next, cfg.blank_zero === true)
      if (!e || e.kind !== 'number') return null
      const d = Math.trunc(cfg.decimals)
      out = `(SELECT CASE WHEN x IS NULL OR abs(x) > 1e15 THEN NULL ELSE printf('%.${d}f', x) END FROM (SELECT ROUND(${e.sql}, ${d}) + 0.0 AS x))`
    }
    return out !== null && out.length <= MAX_SQL_LENGTH ? out : null
  }

  /** blankZero: "treat a blank as 0", for each number column it reads (a blank date stays blank) */
  private formula(n: FormulaNode, gridId: number, alias: string, depth: number, visiting: Set<number>, blankZero = false): Expr | null {
    if (!this.consumeExpansion()) return null
    switch (n.t) {
      case 'num': return { sql: sqlNumber(n.v), kind: 'number' }
      // The day the value is read, a literal so the statement changes with the day
      case 'today': return { sql: sqlText(this.today), kind: 'date' }
      case 'col': {
        const c = this.column(n.id)
        // Only this record's own columns
        if (!c || c.grid_id !== gridId) return null
        const e = this.input(c, alias, depth + 1, visiting)
        if (!e) return null
        const res = blankZero && e.kind === 'number' ? { sql: `COALESCE(${e.sql}, 0.0)`, kind: 'number' as const } : e
        return res.sql.length <= MAX_SQL_LENGTH ? res : null
      }
      case 'neg': {
        const a = this.formula(n.a, gridId, alias, depth, visiting, blankZero)
        if (!a || a.kind !== 'number') return null
        const sql = `(-${a.sql})`
        return sql.length <= MAX_SQL_LENGTH ? { sql, kind: 'number' } : null
      }
      case 'bin': {
        const a = this.formula(n.a, gridId, alias, depth, visiting, blankZero)
        const b = this.formula(n.b, gridId, alias, depth, visiting, blankZero)
        if (!a || !b) return null
        let sql: string
        if (a.kind === 'date' && b.kind === 'date' && n.op === '-') sql = `(julianday(${a.sql}) - julianday(${b.sql}))`
        else if (a.kind === 'number' && b.kind === 'number') sql = `(${a.sql} ${n.op} ${b.sql})`
        else return null
        // SQLite gives NULL for a division by zero
        return sql.length <= MAX_SQL_LENGTH ? { sql, kind: 'number' } : null
      }
      default: { const never: never = n; return never }
    }
  }

  /** One of this record's own date columns, read with its own lookup (it can sit inside a summary's subquery) */
  private ownDate(col: WorkedOutColumn, id: number | undefined, alias: string): string | null | undefined {
    if (id === undefined) return undefined
    const c = this.column(id)
    if (!c || c.grid_id !== col.grid_id || c.column_type !== 'date') return null
    return dateSql(`(SELECT value FROM cells WHERE row_id = ${alias}.id AND column_id = ${Math.trunc(c.id)})`)
  }

  /** "between": the date `d` from this record's own start and end dates; a blank end is open */
  private between(col: WorkedOutColumn, cfg: SummaryConfig, d: string, alias: string): string | null {
    const from = this.ownDate(col, cfg.within?.from_column_id, alias)
    const to = this.ownDate(col, cfg.within?.to_column_id, alias)
    if (from === null || to === null) return null
    const parts = [from ? `(${from} IS NULL OR ${d} >= ${from})` : '', to ? `(${to} IS NULL OR ${d} <= ${to})` : ''].filter(Boolean)
    return parts.length ? parts.join(' AND ') : null
  }

  /** "How many lessons this one has": the record's own notes of the chosen kinds, maybe in a period */
  private noteCount(col: WorkedOutColumn, cfg: SummaryConfig, alias: string): string | null {
    const types = cfg.notes?.types ?? []
    if (types.length === 0) return null
    const k = ++this.aliasCount
    const n = `wn${k}`
    const day = `date(${n}.occurred_at, 'localtime')`
    const conds = [`${n}.row_id = ${alias}.id`, `${n}.voided_at IS NULL`, `${n}.log_type IN (${types.map(sqlText).join(', ')})`]
    if (cfg.within) {
      if (cfg.within.period === 'between') {
        const b = this.between(col, cfg, day, alias)
        if (!b) return null
        conds.push(b)
      } else {
        const { from, to } = periodBounds(cfg.within.period, this.today, cfg.within.days, this.yearStart())
        conds.push(`${day} BETWEEN ${sqlText(from)} AND ${sqlText(to)}`)
      }
    }
    return `(SELECT CAST(COUNT(*) AS TEXT) FROM case_log ${n} WHERE ${conds.join(' AND ')})`
  }

  /** A dropdown, status or checkbox condition on the linked record `t`, as SQL; null when it can't be read */
  private choiceCondition(w: NonNullable<SummaryConfig['where']>, wc: WorkedOutColumn | null, t: string): string | null {
    if (!wc) return null
    const raw = `COALESCE(${this.cell(wc.id, t)}, '')`
    if (wc.column_type === 'checkbox') {
      const ticked = w.values.includes('true')
      const isTicked = `${raw} IN ('true', '1')`
      return ticked === (w.op === 'is') ? isTicked : `NOT (${isTicked})`
    }
    if (wc.column_type === 'dropdown' || wc.column_type === 'status') {
      const list = w.values.map(v => sqlText(asciiLower(v.trim()))).join(', ')
      return `lower(trim(${raw})) ${w.op === 'is' ? 'IN' : 'NOT IN'} (${list})`
    }
    return null
  }

  private summary(col: WorkedOutColumn, cfg: SummaryConfig, alias: string, depth: number, visiting: Set<number>): string | null {
    if (!this.consumeExpansion()) return null
    if (cfg.notes) return cfg.show === 'count' ? this.noteCount(col, cfg, alias) : null
    if (cfg.link_type_id === undefined) return null
    const lt = this.linkType(cfg.link_type_id)
    if (!lt) return null
    const forward = cfg.direction === 'forward'
    if ((forward ? lt.from_grid_id : lt.to_grid_id) !== col.grid_id) return null
    const otherGrid = forward ? lt.to_grid_id : lt.from_grid_id
    const [mine, other] = forward ? ['from_row_id', 'to_row_id'] : ['to_row_id', 'from_row_id']
    const k = ++this.aliasCount
    const t = `wt${k}`, l = `wl${k}`, g = `wg${k}`
    const onOther = (id: number | undefined): WorkedOutColumn | null => {
      const c = id === undefined ? null : this.column(id)
      return c && c.grid_id === otherGrid ? c : null
    }
    // "Also count archived ones": only the Trash takes a linked record out
    const conds: string[] = [`${l}.link_type_id = ${Math.trunc(lt.id)}`, `${l}.${mine} = ${alias}.id`, cfg.archived && cfg.show !== 'next_due' ? notTrashedRow(t) : liveRow(t)]

    for (const w of [cfg.where, cfg.and]) {
      if (!w) continue
      const c = this.choiceCondition(w, onOther(w.column_id), t)
      if (!c) return null
      conds.push(c)
    }
    if (cfg.within) {
      const dc = onOther(cfg.within.column_id)
      if (!dc || dc.column_type !== 'date') return null
      const d = dateSql(this.cell(dc.id, t))
      if (cfg.within.period === 'between') {
        const b = this.between(col, cfg, d, alias)
        if (!b) return null
        // A linked record with no date isn't in any period
        conds.push(`${d} IS NOT NULL`, b)
      } else {
        const { from, to } = periodBounds(cfg.within.period, this.today, cfg.within.days, this.yearStart())
        conds.push(`${d} BETWEEN ${sqlText(from)} AND ${sqlText(to)}`)
      }
    }
    // A second date of the linked record, in its own limit (a blank date is in none)
    if (cfg.and_within) {
      const dc = onOther(cfg.and_within.column_id)
      if (!dc || dc.column_type !== 'date') return null
      const { from, to } = limitBounds(cfg.and_within.period, this.today, cfg.and_within.days, this.yearStart())
      conds.push(`${dateSql(this.cell(dc.id, t))} BETWEEN ${sqlText(from)} AND ${sqlText(to)}`)
    }
    const from = `FROM record_links ${l} JOIN rows ${t} ON ${t}.id = ${l}.${other} JOIN grids ${g} ON ${g}.id = ${t}.grid_id AND ${liveGrid(g)}
        WHERE ${conds.join(' AND ')}`

    switch (cfg.show) {
      case 'count': return `(SELECT CAST(COUNT(*) AS TEXT) ${from})`
      case 'total': {
        const vc = onOther(cfg.column_id)
        const v = vc ? this.input(vc, t, depth + 1, visiting) : null
        if (!vc || !v || v.kind !== 'number') return null
        return actsAs(vc) === 'currency'
          ? `(SELECT printf('%.2f', ROUND(TOTAL(${v.sql}), 2) + 0.0) ${from})`
          : `(SELECT printf('%.15g', TOTAL(${v.sql}) + 0.0) ${from})`
      }
      case 'earliest': case 'latest': {
        const vc = onOther(cfg.column_id)
        const v = vc ? this.input(vc, t, depth + 1, visiting) : null
        if (!v || v.kind !== 'date') return null
        return `(SELECT ${cfg.show === 'earliest' ? 'MIN' : 'MAX'}(${v.sql}) ${from})`
      }
      case 'next_due': {
        // The soonest due date the engine gives the linked records' deadline (a column with a rule)
        const vc = onOther(cfg.column_id)
        if (!vc || !hasRule(vc) || !fillNextDue(this.db, vc.id, this.today)) return null
        const n = `wd${k}`
        return `(SELECT MIN((SELECT ${n}.due FROM temp.pulse_next_due ${n} WHERE ${n}.column_id = ${Math.trunc(vc.id)} AND ${n}.row_id = ${t}.id)) ${from})`
      }
      case 'last_value': {
        // The linked record with the latest date in `by_column_id` (the newest of a tie), and its value
        const vc = onOther(cfg.column_id)
        const bc = onOther(cfg.by_column_id)
        if (!vc || !bc || bc.column_type !== 'date' || vc.column_type === 'link') return null
        const by = dateSql(this.cell(bc.id, t))
        let v: string | null
        if (vc.column_type === 'summary' || vc.column_type === 'formula' || vc.column_type === 'file_count' || vc.column_type === 'number' || vc.column_type === 'currency' || vc.column_type === 'date' || vc.column_type === 'deadline') {
          const e = this.input(vc, t, depth + 1, visiting)
          if (!e) return null
          v = e.kind === 'date' ? e.sql : actsAs(vc) === 'currency' ? `printf('%.2f', ROUND(${e.sql}, 2) + 0.0)` : `printf('%.15g', ${e.sql} + 0.0)`
          // A blank number stays blank, not 0
          if (e.kind === 'number') v = `(CASE WHEN ${e.sql} IS NULL THEN NULL ELSE ${v} END)`
        } else v = `NULLIF(${this.cell(vc.id, t)}, '')`
        return `(SELECT ${v} ${from} AND ${by} IS NOT NULL ORDER BY ${by} DESC, ${t}.id DESC LIMIT 1)`
      }
      default: {
        const never: never = cfg.show
        return never
      }
    }
  }
}

/** A column with a deadline rule on it */
export function hasRule(col: { config: string | null }): boolean {
  try {
    const id = Number((JSON.parse(col.config || '{}') as { alert_rule_id?: unknown }).alert_rule_id)
    return Number.isInteger(id) && id > 0
  } catch { return false }
}

/** The worked-out columns among these, each with the SQL for its value (NULL when it can't be worked out) */
export function workedOutSelects(db: Database, columns: WorkedOutColumn[], opts: { today: string; pivot: boolean }): Array<{ columnId: number; sql: string }> {
  const wanted = columns.filter(c => c.column_type === 'summary' || c.column_type === 'formula')
  if (wanted.length === 0) return []
  // The list's other columns too, so a formula's inputs are known without a lookup each
  const gridIds = [...new Set(wanted.map(c => c.grid_id))]
  const all = db.prepare(`SELECT id, grid_id, name, column_type, config FROM columns WHERE grid_id IN (${gridIds.map(() => '?').join(',')})`).all(...gridIds) as WorkedOutColumn[]
  const b = new WorkedOutBuilder(db, opts.today, opts.pivot).remember(all)
  return wanted.map(c => ({ columnId: c.id, sql: b.value(c) ?? 'NULL' }))
}

/** The worked-out columns among a list's columns, as SQL for its pivot query (periods from today) */
export function gridWorkedOut(db: Database, columns: Array<{ id: number; grid_id?: number; name?: string; column_type: string; config: string | null }>, gridId: number, today = localDateString()): Array<{ columnId: number; sql: string }> {
  if (!columns.some(c => c.column_type === 'summary' || c.column_type === 'formula')) return []
  return workedOutSelects(db, columns.map(c => ({ id: c.id, grid_id: c.grid_id ?? gridId, name: c.name ?? '', column_type: c.column_type, config: c.config })), { today, pivot: true })
}

/** A column's value on the record `r`, as SQL: its cell, or the SQL that works out a summary or calculation */
export function columnValueSql(db: Database, b: WorkedOutBuilder, columnId: number): string {
  const id = Math.trunc(columnId)
  const col = db.prepare('SELECT id, grid_id, name, column_type, config FROM columns WHERE id = ?').get(id) as WorkedOutColumn | undefined
  if (col && (col.column_type === 'summary' || col.column_type === 'formula')) return b.value(col) ?? 'NULL'
  // Links and file counts aren't cells: read them exactly as the grid's query does, so an
  // "only when Renter is empty" gives the same answer on the grid and everywhere else
  if (col?.column_type === 'link') {
    const spec = linkColumnSpecs([col])[0]
    return spec ? linkValueSql(spec) : 'NULL'
  }
  if (col?.column_type === 'file_count') return `CAST(${fileCountSql('r')} AS TEXT)`
  return `(SELECT value FROM cells WHERE row_id = r.id AND column_id = ${id})`
}

/**
 * One record's values of these columns, the way the list shows them: a cell's
 * value, or what a summary or calculation works out to. What a deadline rule
 * reads (an interval from a number, a count from a summary, an "only when").
 */
export function recordColumnValues(db: Database, rowId: number, columnIds: Iterable<number>, today: string = localDateString()): Record<number, string | null> {
  const ids = [...new Set(columnIds)].filter(id => Number.isInteger(id) && id > 0)
  const out: Record<number, string | null> = {}
  if (ids.length === 0) return out
  const b = new WorkedOutBuilder(db, today, false)
  const row = db.prepare(`SELECT ${ids.map((id, i) => `${columnValueSql(db, b, id)} AS v${i}`).join(', ')} FROM rows r WHERE r.id = ?`).get(rowId) as Record<string, unknown> | undefined
  ids.forEach((id, i) => {
    const v = row?.[`v${i}`]
    out[id] = v === null || v === undefined ? null : String(v)
  })
  return out
}

/** Part of a statement cache key that changes when a worked-out column's SQL does (its settings, or the day) */
export function workedOutKey(workedOut: Array<{ columnId: number; sql: string }>): string {
  return workedOut.map(w => `${w.columnId}=${w.sql}`).join('|')
}

/**
 * Columns a worked-out column reads, directly: a formula's columns, a
 * summary's columns on the linked list. For the cycle check and for "what
 * uses this column".
 */
export function workedOutInputs(col: { column_type: string; config: string | null }): number[] {
  if (col.column_type === 'formula') {
    const cfg = formulaConfigOf(col)
    const ast = cfg ? readStoredFormula(cfg.expr) : null
    if (!ast) return []
    const ids = new Set<number>()
    const walk = (n: FormulaNode): void => {
      if (n.t === 'col') ids.add(n.id)
      else if (n.t === 'neg') walk(n.a)
      else if (n.t === 'bin') { walk(n.a); walk(n.b) }
    }
    walk(ast)
    return [...ids]
  }
  if (col.column_type === 'summary') {
    const cfg = summaryConfigOf(col)
    if (!cfg) return []
    return [cfg.column_id, cfg.by_column_id, cfg.where?.column_id, cfg.and?.column_id, cfg.within?.column_id, cfg.within?.from_column_id, cfg.within?.to_column_id, cfg.and_within?.column_id].filter((v): v is number => typeof v === 'number')
  }
  return []
}

/**
 * Would this column, with these settings, end up using itself (directly or
 * through other worked-out columns, on this list or a linked one)? Returns
 * the names round the circle, or null.
 */
export function workedOutCycle(db: Database, columnId: number, column: { column_type: string; config: string | null }): string[] | null {
  const rows = db.prepare("SELECT id, name, column_type, config FROM columns WHERE column_type IN ('summary', 'formula')").all() as Array<{ id: number; name: string; column_type: string; config: string | null }>
  const edges = new Map<number, number[]>(rows.map(r => [r.id, workedOutInputs(r)]))
  const names = new Map(rows.map(r => [r.id, r.name]))
  edges.set(columnId, workedOutInputs(column))
  const path: number[] = []
  const seen = new Set<number>()
  const visit = (id: number): boolean => {
    if (id === columnId && path.length > 0) return true
    if (seen.has(id)) return false
    seen.add(id)
    path.push(id)
    for (const next of edges.get(id) ?? []) if (visit(next)) return true
    path.pop()
    return false
  }
  if (!visit(columnId)) return null
  return path.map(id => names.get(id) ?? (id === columnId ? 'this column' : 'another column'))
}
