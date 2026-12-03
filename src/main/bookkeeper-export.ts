/**
 * "Export for your bookkeeper…" (formats in src/shared/bookkeeper.ts and
 * docs/bookkeeper-export-formats.md): a list's money records as a file a
 * bookkeeper imports into their own software and checks. Pulse doesn't do
 * the books.
 *
 * Only live records (not archived, not in the Trash), sample records only
 * when asked, read in one pivot query. Text gets the same formula guard as
 * every spreadsheet export; amounts are plain numbers. Presets are kept per
 * list in a `settings` row (`bookkeeper_presets:<list id>`), by column id;
 * template files carry them by column name.
 */
import Papa from 'papaparse'
import type { Database } from 'better-sqlite3-multiple-ciphers'
import { getDb } from './database'
import { loadValues, type Rec } from './record-values'
import { BOOKKEEPER_PREFIX } from './purge-hooks'
import type { WorkedOutColumn } from './worked-out'
import { savedDateFormat, sanitizeCsvFormula } from './export-shared'
import { word } from './vocab'
import { liveGrid, liveRow } from '../shared/liveRecords'
import { cellText, formatDateAs } from '../shared/cellText'
import { actsAs, workedOutText } from '../shared/workedOut'
import { parseNumberCell } from '../shared/numbers'
import { tableKindOf } from '../shared/letterTable'
import { presetRange } from '../shared/reports'
import { localDateString, yearStartMonth, YEAR_START_KEY } from '../shared/dates'
import { unhandledCase } from '../shared/assertNever'
import {
  BOOKKEEPER_DESTINATIONS, BOOKKEEPER_ROLES, DESTINATIONS, ROLE_WORDS, MAX_PRESETS, roleTakes, bookkeeperPresetSchema, portableBookkeeperSchema,
  type BookkeeperColumnInfo, type BookkeeperDestination, type BookkeeperMatch, type BookkeeperOptions, type BookkeeperPreset,
  type BookkeeperPreview, type BookkeeperRole, type BookkeeperSpec, type PortableBookkeeper,
} from '../shared/bookkeeper'

export class BookkeeperError extends Error {}

interface Col extends WorkedOutColumn { position: number; is_name_column: number }

const low = (s: string): string => s.trim().toLowerCase()

function listColumns(db: Database, gridId: number): Col[] {
  return db.prepare('SELECT id, grid_id, name, column_type, config, position, is_name_column FROM columns WHERE grid_id = ? ORDER BY position, id').all(gridId) as Col[]
}

const info = (c: Col): BookkeeperColumnInfo => ({ id: c.id, name: c.name, kind: tableKindOf(c) })

// ── Guessing the match ────────────────────────────────────────────────────────

const NAME_HINTS: Record<BookkeeperRole, RegExp> = {
  date: /date|paid on|received on|\bon\b|when|day/i,
  amount: /amount|total|paid|price|fee|charge|sum|cost/i,
  moneyIn: /received|payment|paid in|deposit|credit|\bin\b|income/i,
  moneyOut: /spent|expense|refund|paid out|debit|\bout\b|cost/i,
  payee: /payee|from|\bto\b|customer|member|tenant|owner|client|vendor|who|name|paid by/i,
  description: /description|item|what|\bfor\b|memo|details|service/i,
  reference: /ref|receipt|invoice|check|cheque|number|\bno\.?$|#/i,
  category: /category|account|type|kind|class/i,
  due: /due/i,
}

/** Pulse's guess for one destination: a column of the right kind, by name when one fits */
export function guessMatch(columns: BookkeeperColumnInfo[], destination: BookkeeperDestination, linkColumnIds: Set<number> = new Set()): BookkeeperMatch {
  const d = DESTINATIONS[destination]
  const taken = new Set<number>()
  const pick = (role: BookkeeperRole, prefer?: (c: BookkeeperColumnInfo) => boolean): number | null => {
    const ok = columns.filter(c => !taken.has(c.id) && roleTakes(role, c.kind))
    const hit = (prefer && ok.find(prefer)) ?? ok.find(c => NAME_HINTS[role].test(c.name)) ?? (role === 'date' || role === 'amount' ? ok[0] : undefined)
    if (hit) taken.add(hit.id)
    return hit?.id ?? null
  }
  const m: BookkeeperMatch = {}
  m.date = pick('date', c => /paid|received|date/i.test(c.name) && !/due/i.test(c.name))
  const money = columns.filter(c => roleTakes('amount', c.kind))
  const ins = money.filter(c => NAME_HINTS.moneyIn.test(c.name) && !NAME_HINTS.moneyOut.test(c.name))
  const outs = money.filter(c => NAME_HINTS.moneyOut.test(c.name) && !NAME_HINTS.moneyIn.test(c.name))
  if (ins.length && outs.length) { m.moneyIn = ins[0]!.id; m.moneyOut = outs[0]!.id; taken.add(ins[0]!.id); taken.add(outs[0]!.id) }
  else m.amount = pick('amount', c => c.kind === 'money')
  for (const role of d.roles) {
    if (role === 'date') continue
    if (role === 'due' && destination !== 'qbo_invoices') continue
    // Who: a link to the person or business first
    const v = pick(role, role === 'payee' ? (c => linkColumnIds.has(c.id) || PAYEE_FIRST.test(c.name)) : undefined)
    if (v !== null) m[role] = v
  }
  return m
}

/** Who-words that beat a plain "Name" column */
const PAYEE_FIRST = /payee|from|paid by|customer|member|tenant|owner|client|vendor|who/i

// ── Presets ───────────────────────────────────────────────────────────────────

// Removed with the list when it is deleted for good (pruneAfterPurge in purge-hooks.ts)
const presetKey = (gridId: number): string => `${BOOKKEEPER_PREFIX}${Math.trunc(gridId)}`

/** A list's saved matches; anything stored that can't be read is left out, never thrown */
export function listPresets(gridId: number, db: Database = getDb()): BookkeeperPreset[] {
  const raw = (db.prepare('SELECT value FROM settings WHERE key = ?').get(presetKey(gridId)) as { value: string } | undefined)?.value
  if (!raw) return []
  try {
    const arr = JSON.parse(raw) as unknown
    if (!Array.isArray(arr)) return []
    return arr.flatMap(x => { const p = bookkeeperPresetSchema.safeParse(x); return p.success ? [p.data] : [] })
  } catch { return [] }
}

function writePresets(db: Database, gridId: number, presets: BookkeeperPreset[]): void {
  if (presets.length === 0) db.prepare('DELETE FROM settings WHERE key = ?').run(presetKey(gridId))
  else db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(presetKey(gridId), JSON.stringify(presets))
}

/** Save (or replace, by name) a preset */
export function savePreset(gridId: number, preset: BookkeeperPreset, db: Database = getDb()): BookkeeperPreset[] {
  const ids = new Set(listColumns(db, gridId).map(c => c.id))
  for (const role of BOOKKEEPER_ROLES) {
    const v = preset.match[role]
    if (typeof v === 'number' && !ids.has(v)) throw new BookkeeperError(`One of the chosen columns is no longer in this ${word('list', {}, gridId)}. Choose again and save.`)
  }
  return db.transaction(() => {
    const others = listPresets(gridId, db).filter(p => low(p.name) !== low(preset.name))
    if (others.length >= MAX_PRESETS) throw new BookkeeperError(`${word('list', { cap: true, article: true }, gridId)} can keep up to ${MAX_PRESETS} of these. Delete one first.`)
    const next = [...others, preset].sort((a, b) => a.name.localeCompare(b.name))
    writePresets(db, gridId, next)
    return next
  })()
}

export function deletePreset(gridId: number, name: string, db: Database = getDb()): BookkeeperPreset[] {
  return db.transaction(() => {
    const next = listPresets(gridId, db).filter(p => low(p.name) !== low(name))
    writePresets(db, gridId, next)
    return next
  })()
}

// ── Template files: presets by column name ───────────────────────────────────

/** A list's presets as a template file carries them; a preset naming a column that's gone is left behind */
export function portablePresets(db: Database, gridId: number): PortableBookkeeper[] {
  const names = new Map(listColumns(db, gridId).map(c => [c.id, c.name]))
  return listPresets(gridId, db).flatMap(p => {
    const columns: PortableBookkeeper['columns'] = {}
    for (const role of BOOKKEEPER_ROLES) {
      const v = p.match[role]
      if (typeof v !== 'number') continue
      const n = names.get(v)
      if (!n) return []
      columns[role] = n
    }
    if (p.match.amountIsOut) columns.amountIsOut = true
    return [{ name: p.name, destination: p.destination, columns, ...(p.range ? { range: p.range } : {}) }]
  })
}

/** A file's preset against a list here: its columns by name; null with why when one isn't there */
export function presetFromFile(db: Database, gridId: number, entry: PortableBookkeeper): { preset: BookkeeperPreset | null; problem: string | null } {
  const cols = listColumns(db, gridId)
  const match: BookkeeperMatch = {}
  for (const role of BOOKKEEPER_ROLES) {
    const n = entry.columns[role]
    if (typeof n !== 'string') continue
    const c = cols.find(x => low(x.name) === low(n))
    if (!c) return { preset: null, problem: `“${entry.name}” for your bookkeeper names a column “${n}” the list doesn't have, so it wasn't added.` }
    match[role] = c.id
  }
  if (entry.columns.amountIsOut) match.amountIsOut = true
  return { preset: { name: entry.name, destination: entry.destination, match, ...(entry.range ? { range: entry.range } : {}) }, problem: null }
}

/** Add a file's presets to a list (by name: one already there is replaced); returns warnings */
export function applyPortablePresets(db: Database, gridId: number, entries: PortableBookkeeper[]): string[] {
  const warnings: string[] = []
  for (const e of entries) {
    const p = portableBookkeeperSchema.safeParse(e)
    if (!p.success) continue
    const { preset, problem } = presetFromFile(db, gridId, p.data)
    if (problem) { warnings.push(problem); continue }
    try { savePreset(gridId, preset!, db) } catch (err) { if (err instanceof BookkeeperError) warnings.push(err.message); else throw err }
  }
  return warnings
}

// ── Options, preview and the file ─────────────────────────────────────────────

const ymdOf = (raw: string | null | undefined): string | null => raw && /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null

export function bookkeeperOptions(gridId: number, db: Database = getDb()): BookkeeperOptions {
  const grid = db.prepare(`SELECT name FROM grids g WHERE id = ? AND ${liveGrid('g')}`).get(gridId) as { name: string } | undefined
  if (!grid) throw new BookkeeperError(`That ${word('list', {}, gridId)} is in the Trash or was deleted.`)
  const cols = listColumns(db, gridId)
  const columns = cols.map(info).filter(c => c.kind !== null)
  const links = new Set(cols.filter(c => c.column_type === 'link').map(c => c.id))
  const guesses = Object.fromEntries(BOOKKEEPER_DESTINATIONS.map(d => [d, guessMatch(columns, d, links)])) as Record<BookkeeperDestination, BookkeeperMatch>
  const hasSample = !!db.prepare(`SELECT 1 FROM sample_rows s JOIN rows r ON r.id = s.row_id WHERE r.grid_id = ? AND ${liveRow('r')} LIMIT 1`).get(gridId)
  return { listName: grid.name, columns, guesses, presets: listPresets(gridId, db), dateExample: formatDateAs('2026-03-31', savedDateFormat()), hasSample }
}

function rangeOf(db: Database, spec: BookkeeperSpec, today: Date): { from: string; to: string } | null {
  const r = spec.range
  if ('all' in r) return null
  if ('from' in r) return { from: r.from <= r.to ? r.from : r.to, to: r.from <= r.to ? r.to : r.from }
  const raw = (db.prepare('SELECT value FROM settings WHERE key = ?').get(YEAR_START_KEY) as { value: string } | undefined)?.value
  return presetRange(r.preset, today, r.days, yearStartMonth(raw))
}

/** Text of a column as the bookkeeper sees it (a link by its names, a calculation as shown) */
function textOf(col: Col | undefined, rec: Rec): string {
  if (!col) return ''
  const raw = rec.values.get(col.id) ?? null
  if (raw === null || raw === '') return ''
  if (col.column_type === 'summary' || col.column_type === 'formula') return workedOutText(col, raw)
  return cellText(actsAs(col), raw, { dateFormat: 'iso' }).replace(/\s*\r?\n\s*/g, ' ').trim()
}

const amount = (n: number): string => (Math.round(n * 100) / 100).toFixed(2)

export interface BookkeeperFile extends BookkeeperPreview { allRows: string[][]; csv: string; bom: boolean }

/** The whole file for a list and a choice of destination, match and range; refusals when it can't be made */
export function buildBookkeeperFile(gridId: number, spec: BookkeeperSpec, today: Date = new Date(), db: Database = getDb()): BookkeeperFile {
  const d = DESTINATIONS[spec.destination]
  const cols = listColumns(db, gridId)
  const byId = new Map(cols.map(c => [c.id, c]))
  const refusals: string[] = []
  const m = spec.match
  const listWord = word('list', {}, gridId)
  const chosen = (role: BookkeeperRole): Col | undefined => {
    const v = m[role]
    if (typeof v !== 'number') return undefined
    const c = byId.get(v)
    if (!c) { refusals.push(`The column chosen for “${ROLE_WORDS[role].label}” is no longer in this ${listWord}. Choose another.`); return undefined }
    if (!roleTakes(role, tableKindOf(c))) { refusals.push(`“${c.name}” can't be “${ROLE_WORDS[role].label}”. Choose another column.`); return undefined }
    return c
  }
  const need = (role: BookkeeperRole, col: Col | undefined): void => {
    if (col || typeof m[role] === 'number') return
    const any = cols.some(c => roleTakes(role, tableKindOf(c)))
    refusals.push(any
      ? `Choose the column for “${ROLE_WORDS[role].label}”: ${d.label} needs it.`
      : `${d.label} needs “${ROLE_WORDS[role].label}”, and this ${listWord} has no column that could be it. Add one, or choose “Any accountant: plain CSV”.`)
  }
  // The money columns and the roles this destination uses; a column chosen for another role is ignored
  const used = new Set<BookkeeperRole>(['amount', 'moneyIn', 'moneyOut', ...d.roles])
  const roleCol = Object.fromEntries(BOOKKEEPER_ROLES.map(r => [r, used.has(r) ? chosen(r) : undefined])) as Record<BookkeeperRole, Col | undefined>
  for (const role of d.required) need(role, roleCol[role])
  const two = !!(roleCol.moneyIn || roleCol.moneyOut)
  if (!roleCol.amount && !two) {
    const any = cols.some(c => roleTakes('amount', tableKindOf(c)))
    refusals.push(any ? 'Choose the column with the money: one amount, or money in and money out.' : `${d.label} needs an amount, and this ${listWord} has no number or money column.`)
  }

  const headers = [...d.headers]
  const empty: BookkeeperFile = { headers, rows: [], allRows: [], count: 0, skipped: { noDate: 0, noAmount: 0, negative: 0, incomplete: 0 }, refusals, csv: '', bom: d.bom }
  if (refusals.length) return empty

  const wanted = [...new Map(Object.values(roleCol).filter((c): c is Col => !!c).map(c => [c.id, c])).values()]
  const where = `r.grid_id = ${Math.trunc(gridId)} AND ${liveRow('r')}${spec.includeSample ? '' : ' AND r.id NOT IN (SELECT row_id FROM sample_rows)'}`
  const recs = loadValues(db, wanted, { where, today: localDateString(today) })
  const range = rangeOf(db, spec, today)
  const fmt = d.dates === 'iso' ? 'iso' : savedDateFormat()
  const skipped = { noDate: 0, noAmount: 0, negative: 0, incomplete: 0 }
  const lines: Array<{ ymd: string; pos: number; id: number; cells: string[]; doc: string }> = []
  for (const rec of recs) {
    const ymd = ymdOf(rec.values.get(roleCol.date!.id))
    if (!ymd) { skipped.noDate++; continue }
    if (range && (ymd < range.from || ymd > range.to)) continue
    const num = (c: Col | undefined) => c ? parseNumberCell(rec.values.get(c.id) ?? null) : null
    let money: number | null
    if (two) {
      const a = num(roleCol.moneyIn), b = num(roleCol.moneyOut)
      money = a === null && b === null ? null : (a ?? 0) - (b ?? 0)
    } else {
      const a = num(roleCol.amount)
      money = a === null ? null : m.amountIsOut ? -a : a
    }
    // Zero is left out: the vendors want those cells blank, and a line of nothing books nothing
    if (money === null || Math.round(money * 100) === 0) { skipped.noAmount++; continue }
    const guard = (s: string) => sanitizeCsvFormula(s)
    const date = formatDateAs(ymd, fmt)
    const what = textOf(roleCol.description, rec)
    const who = textOf(roleCol.payee, rec)
    const name = rec.name ?? ''
    let cells: string[]
    switch (d.money) {
      case 'signed':
        cells = spec.destination === 'plain'
          ? [date, guard(what || name), guard(textOf(roleCol.category, rec)), amount(money), guard(who), guard(textOf(roleCol.reference, rec))]
          : [date, guard([who, what].filter(Boolean).join(' – ') || name), amount(money)]
        break
      case 'in_out':
        cells = [date, guard([who, what].filter(Boolean).join(' – ') || name), money > 0 ? amount(money) : '', money < 0 ? amount(-money) : '']
        break
      case 'charge': {
        if (money < 0) { skipped.negative++; continue }
        const due = ymdOf(roleCol.due ? rec.values.get(roleCol.due.id) : null) ?? ymd
        const ref = textOf(roleCol.reference, rec)
        const customer = textOf(roleCol.payee, rec)
        if (!ref || !customer) { skipped.incomplete++; continue }
        cells = [guard(ref), guard(customer), date, formatDateAs(due, fmt), amount(money), guard(what || name)]
        break
      }
      default: unhandledCase(d.money); continue
    }
    lines.push({ ymd, pos: rec.position, id: rec.id, cells, doc: textOf(roleCol.reference, rec) })
  }
  lines.sort((a, b) => a.ymd.localeCompare(b.ymd) || a.pos - b.pos || a.id - b.id)
  const allRows = lines.map(l => l.cells)
  const csv = Papa.unparse({ fields: headers, data: allRows }, { newline: '\r\n' })
  const who = d.vendor || 'The file'
  if (allRows.length === 0) refusals.push('There is nothing to export for those dates. Choose a longer period, or check the date column.')
  if (d.maxRows !== null && allRows.length > d.maxRows) refusals.push(`${who} takes up to ${d.maxRows.toLocaleString('en-US')} lines in one file, and this would have ${allRows.length.toLocaleString('en-US')}. Choose a shorter period and make two files.`)
  if (d.maxDocuments !== null && new Set(lines.map(l => l.doc)).size > d.maxDocuments) refusals.push(`${who} takes up to ${d.maxDocuments} invoices in one file. Choose a shorter period and make two files.`)
  if (d.maxBytes !== null && Buffer.byteLength(csv, 'utf8') > d.maxBytes) refusals.push(`${who} takes files up to ${Math.round(d.maxBytes / 1024)} KB, and this would be bigger. Choose a shorter period and make two files.`)
  return { headers, rows: allRows.slice(0, 10), allRows, count: allRows.length, skipped, refusals, csv: refusals.length ? '' : csv, bom: d.bom }
}

/** The file's bytes: UTF-8, with a byte-order mark when the destination wants one */
export function bookkeeperBytes(file: BookkeeperFile): Buffer {
  return Buffer.from(`${file.bom ? '\uFEFF' : ''}${file.csv}\r\n`, 'utf8')
}

export function previewOf(file: BookkeeperFile): BookkeeperPreview {
  return { headers: file.headers, rows: file.rows, count: file.count, skipped: file.skipped, refusals: file.refusals }
}
