/**
 * export-shared.ts — Shared helpers, types, and jsPDF setup used by all export modules.
 */

import { writeFileSync, renameSync, unlinkSync, openSync, fsyncSync, closeSync, readFileSync, existsSync } from 'fs'
import { writeFile, rename, unlink } from 'fs/promises'
import { join } from 'path'

import type { Column, GridRow, Grid } from '../shared/types'
import { getDb, buildGridQuery } from './database'
import { gridWorkedOut } from './worked-out'
import { linkColumnSpecs } from '../shared/links'
import { fileCountColumnIds } from '../shared/attachments'
import { logNonFatal } from './ipc/ipc-utils'
import { featureOn, word } from './vocab'
import { hasDisplayFormat } from './display-names'
import { cellText, deadlineText, type DateFormat } from '../shared/cellText'
import { ageInYears, localDateString } from '../shared/dates'
import { daysBetween } from '../shared/ymd'
import { columnTypesWhere } from '../shared/columnTraits'
import { htmlToText } from '../shared/htmlText'
import { joinRecordName } from '../shared/recordName'
import { loadDeadlines, type DeadlineItem } from './deadlines'
import { sanitizeCsvFormula } from '../shared/csvGuard'

// jsPDF is a CJS module; use require() to avoid ESM/CJS interop issues in Electron main.
const { jsPDF } = require('jspdf') as typeof import('jspdf')
// jspdf-autotable v5 requires explicit plugin registration (no longer auto-patches on require)
const { applyPlugin: applyAutoTablePlugin } = require('jspdf-autotable') as { applyPlugin: (jsPDFClass: typeof jsPDF) => void }
applyAutoTablePlugin(jsPDF)

// ── Re-export jsPDF so submodules don't need to repeat the CJS require dance ──
export { jsPDF }

// ── Names outside Windows-1252 (AUDIT-009) ──
// jsPDF's built-in Helvetica only knows Windows-1252: "Łukasz", "Иван" or "Nguyễn"
// came out as spaced-out garbage. Text with any other character is drawn and
// measured with Liberation Sans (SIL OFL 1.1, build/fonts), which has Helvetica's
// widths, so layout doesn't change. Plain text keeps Helvetica, so most PDFs stay
// small and embed no font. CJK and Arabic aren't in Liberation Sans.

export const UNICODE_FONT = 'LiberationSans'
const UNICODE_FONT_FILES = { normal: 'LiberationSans-Regular.ttf', bold: 'LiberationSans-Bold.ttf', italic: 'LiberationSans-Italic.ttf' } as const
type UnicodeStyle = keyof typeof UNICODE_FONT_FILES

/** Windows-1252 characters above U+00FF (the rest of it is U+0000–U+007F and U+00A0–U+00FF) */
const WIN_ANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ')

function outsideWinAnsi(text: unknown): boolean {
  if (Array.isArray(text)) return text.some(outsideWinAnsi)
  if (typeof text !== 'string') return false
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0
    if (c > 0x7f && (c < 0xa0 || c > 0xff) && !WIN_ANSI_EXTRA.has(ch)) return true
  }
  return false
}

/** The font files, read once: from resources/fonts when packaged, build/fonts in development and tests */
let unicodeFontData: Record<UnicodeStyle, string> | null | undefined
function unicodeFontFiles(): Record<UnicodeStyle, string> | null {
  if (unicodeFontData !== undefined) return unicodeFontData
  try {
    const packaged = typeof process.resourcesPath === 'string' ? join(process.resourcesPath, 'fonts') : ''
    const dir = packaged && existsSync(join(packaged, UNICODE_FONT_FILES.normal)) ? packaged : join(__dirname, '../../build/fonts')
    const read = (file: string) => readFileSync(join(dir, file)).toString('base64')
    unicodeFontData = { normal: read(UNICODE_FONT_FILES.normal), bold: read(UNICODE_FONT_FILES.bold), italic: read(UNICODE_FONT_FILES.italic) }
  } catch (err) {
    // Without the files, exports still work; only names outside Windows-1252 print badly
    logNonFatal('export', 'load PDF Unicode font', err)
    unicodeFontData = null
  }
  return unicodeFontData
}

type PdfDoc = InstanceType<typeof jsPDF>

function addUnicodeFont(doc: PdfDoc): boolean {
  if (doc.getFontList()[UNICODE_FONT]) return true
  const files = unicodeFontFiles()
  if (!files) return false
  for (const style of Object.keys(UNICODE_FONT_FILES) as UnicodeStyle[]) {
    doc.addFileToVFS(UNICODE_FONT_FILES[style], files[style])
    doc.addFont(UNICODE_FONT_FILES[style], UNICODE_FONT, style)
  }
  return true
}

type TextMethod = (text: unknown, ...rest: unknown[]) => unknown

/** Draw or measure text in the Unicode font when it has characters Helvetica can't show */
function useUnicodeFontWhenNeeded(doc: PdfDoc): void {
  const methods = doc as unknown as Record<string, TextMethod | undefined>
  for (const name of ['text', 'splitTextToSize', 'getStringUnitWidth', 'getTextWidth']) {
    const original = methods[name]
    if (typeof original !== 'function') continue
    methods[name] = function (text: unknown, ...rest: unknown[]) {
      if (!outsideWinAnsi(text) || !addUnicodeFont(doc)) return original.call(doc, text, ...rest)
      const prev = doc.getFont()
      const style: UnicodeStyle = prev.fontStyle.includes('bold') ? 'bold' : prev.fontStyle.includes('italic') ? 'italic' : 'normal'
      doc.setFont(UNICODE_FONT, style)
      try { return original.call(doc, text, ...rest) } finally { doc.setFont(prev.fontName, prev.fontStyle) }
    }
  }
}

// Every document made anywhere in the app, including autoTable's cells, which draw through doc.text
;(jsPDF.API as unknown as { events: Array<[string, (this: PdfDoc) => void]> }).events.push(['initialized', function (this: PdfDoc) { useUnicodeFontWhenNeeded(this) }])

// ── Typed wrappers for jspdf-autotable (avoids `as any` at every call site) ──
export type AutoTableDoc = InstanceType<typeof jsPDF>
export interface AutoTableOptions {
  head?: string[][]
  body?: string[][]
  startY?: number
  styles?: Record<string, unknown>
  headStyles?: Record<string, unknown>
  alternateRowStyles?: Record<string, unknown>
  columnStyles?: Record<number | string, Record<string, unknown>>
  margin?: Record<string, number>
  didDrawPage?: (data: Record<string, unknown>) => void
  pageBreak?: string
  [key: string]: unknown
}
export function autoTable(doc: AutoTableDoc, opts: AutoTableOptions): void {
  (doc as unknown as { autoTable: (opts: AutoTableOptions) => void }).autoTable(opts)
}
export function lastTableY(doc: AutoTableDoc): number {
  return (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY
}

/** How far one line of text at the current font size moves down, in the document's units (mm) */
export function lineHeight(doc: AutoTableDoc): number {
  return doc.getFontSize() * doc.getLineHeightFactor() / doc.internal.scaleFactor
}

// ──────────────────────────────────────────────────────────────────────────────
// Types
// ──────────────────────────────────────────────────────────────────────────────

export interface CsvExportOptions {
  gridId: number
  /** Column IDs to include (hidden ones too); empty = all visible columns */
  columnIds: number[]
  /** Only these rows, in this order (what's on screen); empty = all */
  activeRowIds: number[]
  /** Output file path (provided by renderer via save dialog) */
  destPath: string
  /** Date format; the saved setting when left out */
  dateFormat?: 'iso' | 'us' | 'eu'
  /** With no columns named, include hidden ones too (Export All) */
  includeHidden?: boolean
  /** Archived records too, with a Status column saying which (Export All) */
  includeArchived?: boolean
  /**
   * Next to each deadline column's text, a "<column> (last done)" column with the
   * stored date, so Import can bring the deadline back (Export All, P-002)
   */
  storedDeadlineDates?: boolean
}

export interface PdfProfileOptions {
  rowId: number
  gridId: number
  destPath: string
  /** Sections to include */
  includeSections: {
    deadlines: boolean
    checklist: boolean
    caseLog: boolean
    scratchPad: boolean
    contactInfo: boolean
    gridData: boolean
    /** Every note instead of the 10 most recent (C-21); left out = the last 10 */
    allNotes?: boolean
  }
}

export interface PdfGridOptions {
  gridId: number
  columnIds: number[]
  activeRowIds: number[]
  destPath: string
  title?: string
  /** With no records named, archived ones too ("Show archived" on) */
  includeArchived?: boolean
}

export interface SupervisorReportOptions {
  gridId: number
  dateRange: { start: string; end: string }
  columnIds: number[]
  includeActivityLog: boolean
  includeSystemActivity: boolean
  includeTaskSummary: boolean
  format: 'pdf' | 'csv'
  destPath: string
  workerName?: string
  workerTitle?: string
  workerOrg?: string
}

// ──────────────────────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────────────────────

/**
 * The optional parts that exports may print, from Settings → Words & features. A
 * switched-off feature is hidden in the app (features.ts), so no PDF, packet,
 * summary report or calendar file carries it either. Every exporter asks here.
 */
export interface ExportParts {
  checklists: boolean
  tasks: boolean
  /** The linked contacts from the contacts page */
  contacts: boolean
  /** Files attached to records */
  files: boolean
  priority: boolean
}

export function exportParts(): ExportParts {
  return {
    checklists: featureOn('checklists'),
    tasks: featureOn('tasks'),
    contacts: featureOn('contactsDirectory'),
    files: featureOn('attachments'),
    priority: featureOn('priority'),
  }
}

/** Rich text as plain text: one line per paragraph or list item (see htmlToText) */
export const stripHtml = htmlToText

/**
 * Atomic write: write to temp file, fsync, then rename.
 * Prevents truncated files on disk full or power loss.
 */
export function atomicWriteFileSync(dest: string, data: Buffer | string, encoding?: BufferEncoding): void {
  const tmp = dest + '.tmp'
  try {
    writeFileSync(tmp, data, encoding)
    const fd = openSync(tmp, 'r+')
    try { fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(tmp, dest)
  } catch (err) {
    try { unlinkSync(tmp) } catch (err2) { logNonFatal('export', 'atomicWriteFileSync cleanup tmp', err2) }
    throw err
  }
}

export async function atomicWriteFileAsync(dest: string, data: Buffer | string, encoding?: BufferEncoding): Promise<void> {
  const { open } = await import('fs/promises')
  const tmp = dest + '.tmp'
  try {
    await writeFile(tmp, data, encoding)
    // fsync before rename to ensure data is flushed to disk (prevents corrupt files on power loss)
    const fh = await open(tmp, 'r+')
    try { await fh.sync() } finally { await fh.close() }
    await rename(tmp, dest)
  } catch (err) {
    try { await unlink(tmp) } catch (err2) { logNonFatal('export', 'atomicWriteFileAsync cleanup tmp', err2) }
    throw err
  }
}

export function formatDate(value: string | null, fmt: 'iso' | 'us' | 'eu'): string {
  if (!value) return ''
  // Accept YYYY-MM-DD or ISO datetime
  const d = new Date(value.length === 10 ? value + 'T00:00:00' : value)
  if (isNaN(d.getTime())) return value
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  if (fmt === 'iso') return `${y}-${m}-${day}`
  if (fmt === 'us') return `${m}/${day}/${y}`
  return `${day}/${m}/${y}`
}

export { sanitizeCsvFormula, unguardCsvFormula } from '../shared/csvGuard'

/** Columns whose text is a number or a date: a leading "-" there is a negative number, not a formula (X-21) */
const NON_TEXT_TYPES = new Set<string>(columnTypesWhere(t => t.numericText))

/** "-12.50", "$-1,234.00", "1e3": a number, so a leading "-" or "+" is a sign, not a formula */
const NUMBER_TEXT = /^[-+]?\$?[-+]?(?:\d[\d,]*(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/

/**
 * A cell as a PDF or printout shows it: the same text as copying the cell (G-08),
 * with nothing added. Dates follow the date format setting unless one is given.
 */
export function cellDisplayText(value: string | number | null, columnType: string, dateFormat: DateFormat = savedDateFormat()): string {
  return cellText(columnType, value, { dateFormat })
}

/**
 * A cell as a CSV export writes it: the display text, guarded against formula
 * injection. A number or date column can still hold any text (an import keeps
 * what it couldn't read, a type change keeps the old text), so only text that
 * really is a number skips the guard (AUDIT-008).
 */
export function formatCellValue(value: string | number | null, columnType: string, dateFormat: DateFormat = savedDateFormat()): string {
  const text = cellDisplayText(value, columnType, dateFormat)
  if (!text) return ''
  if (NON_TEXT_TYPES.has(columnType) && NUMBER_TEXT.test(text)) return text
  return sanitizeCsvFormula(text)
}

/** Settings → Appearance → Date format, for every export (X-20) */
export function savedDateFormat(): DateFormat {
  try {
    const v = (getDb().prepare("SELECT value FROM settings WHERE key = 'date_format'").get() as { value: string } | undefined)?.value
    return v === 'iso' || v === 'eu' ? v : 'us'
  } catch { return 'us' }
}

/** What a Days-until cell says ("12 days", "Due today", "3 days overdue") */
export function daysUntilText(n: number): string {
  if (n === 0) return 'Due today'
  const abs = Math.abs(n)
  const days = `${abs} day${abs === 1 ? '' : 's'}`
  return n < 0 ? `${days} overdue` : days
}

function wholeDaysFromToday(value: string): number | null {
  const ymd = value.slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null
  return daysBetween(localDateString(), ymd)
}

/**
 * Age and Days-until columns store nothing: the table works them out from
 * their source date. Exports show the same thing (bug sweep S5). Days-until
 * counts to when the source is due when the source date has a deadline rule.
 */
function showComputedAsText(gridId: number, columns: Column[], rows: GridRow[]): void {
  const computed = columns.filter(c => c.column_type === 'age_from_dob' || c.column_type === 'calculated_days')
  if (!computed.length || !rows.length) return
  const configOf = (config: string | null | undefined): Record<string, unknown> => {
    try { return JSON.parse(config || '{}') as Record<string, unknown> } catch { return {} }
  }
  let due: Map<string, DeadlineItem> | null = null
  for (const c of computed) {
    const src = configOf(c.config).source_column_id
    if (typeof src !== 'number') continue
    const srcConfig = (getDb().prepare('SELECT config FROM columns WHERE id = ?').get(src) as { config: string | null } | undefined)?.config
    const ruled = typeof configOf(srcConfig).alert_rule_id === 'number'
    if (ruled && !due) {
      due = new Map()
      for (const d of loadDeadlines({ gridId, includeDone: true, includePaused: true, includeArchived: rows.some(r => r.is_active === 0) })) due.set(`${d.row_id}:${d.column_id}`, d)
    }
    for (const row of rows) {
      const value = (row[`col_${src}` as const] as string | null | undefined) || null
      let text = ''
      if (c.column_type === 'age_from_dob') {
        const age = value ? ageInYears(value) : null
        if (age !== null) text = `${age} yrs`
      } else {
        const d = ruled ? due!.get(`${row.row_id}:${src}`) : undefined
        const n = ruled
          ? (d && d.state !== 'done' && d.state !== 'paused' ? d.daysUntil : null)
          : value ? wholeDaysFromToday(value) : null
        if (n !== null && n !== undefined) text = daysUntilText(n)
      }
      row[`col_${c.id}` as const] = text || null
    }
  }
}

/** Deadline columns hold the date last done; exports show what the table shows instead (G-08) */
export function showDeadlinesAsText(gridId: number, columns: Column[], rows: GridRow[]): void {
  // First, while the source dates are still dates
  showComputedAsText(gridId, columns, rows)
  const deadlineCols = columns.filter(c => c.column_type === 'deadline')
  if (!deadlineCols.length || !rows.length) return
  const results = new Map<string, DeadlineItem>()
  // An export that prints archived records shows their deadlines as the table does, not blank (F-020)
  for (const d of loadDeadlines({ gridId, includeDone: true, includePaused: true, includeArchived: rows.some(r => r.is_active === 0) })) results.set(`${d.row_id}:${d.column_id}`, d)
  for (const row of rows) {
    for (const c of deadlineCols) {
      const key = `col_${c.id}` as const
      row[key] = deadlineText(results.get(`${row.row_id}:${c.id}`), row[key] as string | null) || null
    }
  }
}

/**
 * The rows an export asked for, in the order it asked (the on-screen sort);
 * every row, in list order, when it named none (G-07).
 */
export function pickRows(rows: GridRow[], activeRowIds: number[]): GridRow[] {
  if (activeRowIds.length === 0) return rows
  const byId = new Map(rows.map(r => [r.row_id, r]))
  return activeRowIds.map(id => byId.get(id)).filter((r): r is GridRow => r !== undefined)
}

/** The columns an export asked for, in list order; the visible ones (or all) when it named none */
export function pickColumns(columns: Column[], columnIds: number[], includeHidden = false): Column[] {
  return columnIds.length > 0 ? columns.filter(c => columnIds.includes(c.id)) : columns.filter(c => includeHidden || c.is_visible !== 0)
}

/**
 * Load grid data needed for exports (includeHidden: hidden columns too, so they
 * can be chosen; includeArchived: archived records too, never ones in the Trash)
 */
export function loadGridData(gridId: number, opts: { includeHidden?: boolean; includeArchived?: boolean } = {}): {
  grid: Grid
  columns: Column[]
  rows: GridRow[]
} {
  const db = getDb()
  const grid = db.prepare('SELECT * FROM grids WHERE id = ?').get(gridId) as Grid
  const columns = db.prepare(`SELECT * FROM columns WHERE grid_id = ?${opts.includeHidden ? '' : ' AND is_visible = 1'} ORDER BY position`).all(gridId) as Column[]

  // Pivot query for rows (uses shared buildGridQuery so deleted rows are excluded)
  if (columns.length === 0) return { grid, columns, rows: [] }

  const links = linkColumnSpecs(columns)
  // A calculation works from every column of the list, shown or not (worked-out.ts reads them itself)
  const rows = db.prepare(buildGridQuery(columns.map(c => c.id), opts.includeArchived ?? false, links, fileCountColumnIds(columns), gridWorkedOut(db, columns, gridId))).all(gridId) as GridRow[]
  // Link cells keep their stored form: cellText('link') turns them into names, once,
  // for every export (turning them into names here too made every export blank)
  return { grid, columns, rows }
}

/** Build the full client name from cells (first + last name columns).
 *  Always queries cells directly so we get first AND last name even when
 *  the materialized display_name only stored the first name.  */
export function getClientName(db: ReturnType<typeof getDb>, rowId: number, gridId: number): string {
  const row = db.prepare('SELECT display_name, grid_id FROM rows WHERE id = ?').get(rowId) as { display_name: string | null; grid_id: number } | undefined
  if (!row) return `${word('record', { cap: true }, gridId)} #${rowId}`

  const gid = gridId || row.grid_id

  // A list with a display format keeps the finished name on the row
  const formatted = row.display_name?.trim()
  if (formatted && formatted !== '(unnamed)' && hasDisplayFormat(row.grid_id)) return formatted

  // Single query: get the name-column value and a matching last-name column value
  const nameResult = db.prepare(`
    SELECT fn_c.value AS first_name, last_c.value AS last_name
    FROM columns fn_col
    JOIN cells fn_c ON fn_c.row_id = ? AND fn_c.column_id = fn_col.id
    LEFT JOIN columns last_col ON last_col.grid_id = fn_col.grid_id
      AND last_col.id != fn_col.id AND last_col.is_visible = 1
      AND LOWER(TRIM(last_col.name)) IN ('last','last name','lastname','surname','family name','lname')
    LEFT JOIN cells last_c ON last_c.row_id = ? AND last_c.column_id = last_col.id
    WHERE fn_col.grid_id = ? AND fn_col.is_name_column = 1
    LIMIT 1
  `).get(rowId, rowId, gid) as { first_name: string | null; last_name: string | null } | undefined

  const joined = nameResult ? joinRecordName(nameResult.first_name, nameResult.last_name) : ''
  if (joined) return joined

  // Fallback to display_name if no name column found
  const dn = row.display_name?.trim()
  if (dn && dn !== '(unnamed)') return dn

  return `${word('record', { cap: true }, gid)} #${rowId}`
}

/** Pre-fetch client names for a set of row IDs to avoid N+1 queries. */
export function batchGetClientNames(db: ReturnType<typeof getDb>, rowIds: number[], gridId: number): Map<number, string> {
  const Rec = word('record', { cap: true }, gridId)
  const nameMap = new Map<number, string>()
  if (rowIds.length === 0) return nameMap

  // Get display_name for all rows in one query
  const uniqueIds = [...new Set(rowIds)]
  const placeholders = uniqueIds.map(() => '?').join(',')
  const rows = db.prepare(`SELECT id, display_name FROM rows WHERE id IN (${placeholders})`).all(...uniqueIds) as Array<{id: number; display_name: string | null}>

  // Get name column value for all rows (a list with a display format already has finished names)
  const nameColRow = hasDisplayFormat(gridId)
    ? undefined
    : db.prepare('SELECT id FROM columns WHERE grid_id = ? AND is_name_column = 1 LIMIT 1').get(gridId) as {id: number} | undefined

  if (nameColRow) {
    const cells = db.prepare(`SELECT row_id, value FROM cells WHERE column_id = ? AND row_id IN (${placeholders})`).all(nameColRow.id, ...uniqueIds) as Array<{row_id: number; value: string | null}>
    const cellMap = new Map(cells.map(c => [c.row_id, c.value]))

    // Also try to find last name column
    const lastNameCol = db.prepare(`SELECT id FROM columns WHERE grid_id = ? AND is_name_column = 0 AND is_visible = 1 AND LOWER(TRIM(name)) IN ('last','last name','lastname','surname','family name','lname') LIMIT 1`).get(gridId) as {id: number} | undefined
    let lastNameMap = new Map<number, string | null>()
    if (lastNameCol) {
      const lastCells = db.prepare(`SELECT row_id, value FROM cells WHERE column_id = ? AND row_id IN (${placeholders})`).all(lastNameCol.id, ...uniqueIds) as Array<{row_id: number; value: string | null}>
      lastNameMap = new Map(lastCells.map(c => [c.row_id, c.value]))
    }

    for (const row of rows) {
      const firstName = cellMap.get(row.id)?.trim() || ''
      const lastName = lastNameMap.get(row.id)?.trim() || ''
      if (firstName && lastName) nameMap.set(row.id, `${firstName} ${lastName}`)
      else if (firstName) nameMap.set(row.id, firstName)
      else if (lastName) nameMap.set(row.id, lastName)
      else {
        const dn = row.display_name?.trim()
        nameMap.set(row.id, (dn && dn !== '(unnamed)') ? dn : `${Rec} #${row.id}`)
      }
    }
  } else {
    for (const row of rows) {
      const dn = row.display_name?.trim()
      nameMap.set(row.id, (dn && dn !== '(unnamed)') ? dn : `${Rec} #${row.id}`)
    }
  }

  // Ensure all requested IDs have entries
  for (const id of uniqueIds) {
    if (!nameMap.has(id)) nameMap.set(id, `${Rec} #${id}`)
  }

  return nameMap
}
