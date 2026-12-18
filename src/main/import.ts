/**
 * import.ts — CSV and Excel (xlsx) import for the main process.
 * Steps: parse file → detect columns → map columns → import rows.
 *
 * Uses exceljs for Excel parsing (replaces xlsx/SheetJS which has unpatched CVEs).
 */

import { createHash } from 'node:crypto'
import { statSync } from 'fs'
import { readFile } from 'fs/promises'
import { TextDecoder } from 'util'
import Papa from 'papaparse'
import { parseDate, ymdFromParts, hasTwoDigitYear, looksLikeBirthColumn, analyzeDateOrder, type DateOrderAnalysis } from '../shared/parseDate'
import { localDateString } from '../shared/dates'
import { LAST_DONE_SUFFIX } from '../shared/constants'
import { VALID_COLUMN_TYPES, canImportInto } from '../shared/types'
import type { ColumnType } from '../shared/types'
import ExcelJS from 'exceljs'
import { unguardCsvFormula } from '../shared/csvGuard'
import { zipUncompressedSize } from './zip-size'

import { getDb } from './database'
import { invalidateColumnCache } from './column-cache'
import { logger } from './logger'
import type { Column } from '../shared/types'
import { startingWidth } from '../shared/columnTypes'
import { DEFAULT_AUTO_NUMBER } from '../shared/autoNumber'
import { isNameHeader, looksNonNameHeader } from '../shared/listWords'
import { hasDisplayFormat, isLastNameColumnName, refreshDisplayNames } from './display-names'
import { assignAutoNumbers, bumpAutoNumbersPastValues } from './auto-number'
import { addLink, createLinkedRecord, getLinkType, otherGridOf } from './links'
import { holdsOne, linkColumnSpecs, type LinkChange, type LinkDirection } from '../shared/links'
import { LIVE_ROW, NOT_TRASHED_ROW, liveGrid, notTrashedRow } from '../shared/liveRecords'
import { columnTraits } from '../shared/columnTraits'
import { MAX_STAGES, stageConfigOf } from '../shared/stages'
import { clearImportUndo, MAX_IMPORT_COLUMNS, MAX_IMPORT_ROWS, rememberImport, type ImportUndoRecord } from './import-undo'
import type { ColumnMapping, ImportOptions, ImportResult } from '../shared/ipc-contract'
import { trashColumn } from './list-trash'

const STATUS_COLORS = ['#22c55e', '#3b82f6', '#eab308', '#f97316', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899']

/** Type guard: checks if a string is a valid ColumnType. */
function isValidColumnType(s: string): s is ColumnType {
  return VALID_COLUMN_TYPES.has(s as ColumnType)
}

// ──────────────────────────────────────────────────────────────────────────────
// Types
// ──────────────────────────────────────────────────────────────────────────────

export interface DetectedColumn {
  index: number
  originalName: string
  /** 'notes' is long free text (case notes, comments): it keeps its line breaks and length */
  detectedType: 'text' | 'date' | 'number' | 'phone' | 'email' | 'currency' | 'checkbox' | 'notes'
  samples: string[]  // first 5 non-empty values
  /** Most values look like "Smith, Jane" (offered: import as "Jane Smith") */
  lastFirstNames?: boolean
  /** A date column: cells that say "TBD", "n/a" and the like instead of a date, in the whole file */
  placeholders?: { count: number; example: string }
  /** A date column: up to 200 of its dates as the import will store them (YYYY-MM-DD), to tell due dates from done dates (R4) */
  dateValues?: string[]
}

export interface ImportPreview {
  previewId: string
  /** Sheet names (Excel only) */
  sheets: string[]
  /** Selected sheet index */
  activeSheet: number
  headers: string[]
  /** First 20 data rows (as parallel string arrays) */
  rows: string[][]
  detectedColumns: DetectedColumn[]
  /** 0-based index of detected/selected header row */
  detectedHeaderRow: number
  /** Confidence of header detection */
  headerDetectionConfidence: 'high' | 'medium' | 'low'
  /** Total raw rows before header split */
  rawRowCount: number
  /** First ~20 raw rows for preview display */
  rawPreviewRows?: string[][]
  /** Things about the file itself worth checking (its text format, rows past the limit) */
  warnings?: string[]
  /** Data rows hidden in the spreadsheet (Excel only). They import unless skipHiddenRows is set (AUDIT-127) */
  hiddenRowCount?: number
  /** Headers of columns hidden in the spreadsheet (Excel only) */
  hiddenColumns?: string[]
  /** Data rows below the header row (blank lines and a "Total" line left out) */
  dataRowCount?: number
  /** Approximate row counts per sheet (Excel only) */
  sheetRowCounts?: Record<string, number>
}

export type { ColumnMapping, ImportOptions, ImportResult }

export interface HeaderDetectionResult {
  headerRowIndex: number    // 0-based index into raw rows array
  confidence: 'high' | 'medium' | 'low'
  reason: string
}

interface MergedCellInfo {
  row: number      // 0-based
  startCol: number
  endCol: number
  /** Row of the merge's top-left cell, which holds its value */
  anchorRow: number
}

// ──────────────────────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────────────────────

export { looksLikeBirthColumn }

/** An Excel date serial (5 digits, 1900–2100) */
function looksLikeDateSerial(s: string): boolean {
  const v = s.trim()
  if (!/^\d{5}$/.test(v)) return false
  const n = parseInt(v, 10)
  return n >= 1 && n <= 73050 // 73050 ≈ year 2100
}

/**
 * A written date. A bare 5-digit number counts only when `allowSerial` is set
 * (the header names a date): otherwise zip codes and ID numbers would be read
 * as dates. Real Excel date cells arrive as YYYY-MM-DD, not serials.
 */
function looksLikeDate(s: string, allowSerial = false): boolean {
  const v = s.trim()
  if (/^\d{5}$/.test(v)) return allowSerial && looksLikeDateSerial(v)
  return parseDate(v) !== null
}

/** Values that read as a ticked checkbox; anything else in CHECKBOX_FALSE is unticked */
const CHECKBOX_TRUE = new Set(['yes', 'y', 'true', '1', 'x', '✓', '✔', '☑', '✅', 'done', 'checked', 'complete', 'completed', 'on'])
const CHECKBOX_FALSE = new Set(['no', 'n', 'false', '0', 'off', 'unchecked', 'not done', 'incomplete', '✗', '✘', '☐'])
/** Values that make a column look like a checkbox (words like "done" are too common in text columns) */
const CHECKBOX_DETECT = new Set(['yes', 'no', 'y', 'n', 'true', 'false', '1', '0', 'x', '✓', '✔'])

/**
 * What people type in a date column when there's no date yet. They don't stop
 * the column being a date column; the cells are kept as typed. Compared
 * lower-cased and trimmed.
 */
export const DATE_PLACEHOLDERS: ReadonlySet<string> = new Set([
  'tbd', 'tba', 'n/a', 'na', 'none', '-', '—', '–', '?', 'pending', 'unknown', 'not yet', 'waiting', 'x',
])

export function isDatePlaceholder(value: string): boolean {
  return DATE_PLACEHOLDERS.has(value.trim().toLowerCase())
}

/** Share of a column's values (placeholders left out) that must read as dates (with at least 2) */
const DATE_SHARE = 0.8

/** Values written as dates, ignoring placeholders: all of them, or 80% and at least two */
function mostlyDates(values: string[], allowSerial = false): boolean {
  const real = values.filter(s => s.trim() !== '' && !isDatePlaceholder(s))
  if (real.length === 0) return false
  const dates = real.filter(s => looksLikeDate(s, allowSerial)).length
  return dates === real.length || (dates >= 2 && dates / real.length >= DATE_SHARE)
}

function isCurrencyNumberPart(part: string): boolean {
  const [intPart = '', ...decParts] = part.split('.')
  if (!/^\d[\d,]*$/.test(intPart)) return false
  return decParts.length === 0 || (decParts.length === 1 && /^\d{1,2}$/.test(decParts[0]!))
}

function isCurrencyText(raw: string): boolean {
  let v = raw.trim()
  if (!v) return false
  if (v.startsWith('(') || v.endsWith(')')) {
    if (!v.startsWith('(') || !v.endsWith(')')) return false
    v = v.slice(1, -1).trim()
    if (/^[$€£]/.test(v)) v = v.slice(1).trim()
    return isCurrencyNumberPart(v)
  }
  if (v.startsWith('-')) v = v.slice(1).trim()
  if (/^[$€£]/.test(v)) v = v.slice(1).trim()
  if (v.startsWith('-')) v = v.slice(1).trim()
  return isCurrencyNumberPart(v)
}

function detectColumnType(samples: string[]): DetectedColumn['detectedType'] {
  if (samples.length === 0) return 'text'

  const nonEmpty = samples.filter(s => s.trim() !== '')
  if (nonEmpty.length === 0) return 'text'

  // Phone: (xxx) xxx-xxxx or xxx-xxx-xxxx or 10 digits
  const phoneRe = /^(\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}$/
  if (nonEmpty.every(s => phoneRe.test(s.trim()))) return 'phone'

  // Email
  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  if (nonEmpty.every(s => emailRe.test(s.trim()))) return 'email'

  // Date: check before number so "2026-01-15" isn't caught as number. "TBD" or one
  // typo doesn't make a date column text
  if (mostlyDates(nonEmpty)) return 'date'

  // Checkbox: yes/no, y/n, true/false, x. A column of only 1s and 0s counts when it has both,
  // so a column of counts that happen to be 1 stays a number.
  const lower = nonEmpty.map(s => s.toLowerCase().trim())
  if (lower.every(v => CHECKBOX_DETECT.has(v))) {
    const onlyDigits = lower.every(v => v === '1' || v === '0')
    if (!onlyDigits || (lower.includes('1') && lower.includes('0'))) return 'checkbox'
  }

  // A leading zero (zip 02134, ID 0042) would be lost as a number
  if (nonEmpty.some(s => /^0\d+$/.test(s.trim()))) return 'text'

  // Money needs a currency sign ($/€/£), accounting negative parens with cents, or every value
  // written with two decimals. Plain whole numbers (household size, zip codes, IDs) stay numbers.
  if (nonEmpty.every(isCurrencyText)
    && (nonEmpty.some(s => /[$€£]/.test(s))
      || nonEmpty.every(s => /\.\d{2}\s*\)?$/.test(s.trim()))
      || nonEmpty.some(s => /^\(\s*\d[\d,]*\.\d{2}\s*\)$/.test(s.trim())))) {
    return 'currency'
  }

  // Number, with a decimal point or (every value agreeing) a decimal comma; anything else stays text
  const decimalComma = usesDecimalComma(nonEmpty)
  if (nonEmpty.every(s => readNumber(s, decimalComma) !== null || (!s.includes(',') && Number.isFinite(Number(s.trim()))))) return 'number'

  // Heuristic: if column name suggests a date AND most values parse as dates, treat as date
  // (handled at call site via header name check)

  return 'text'
}

/** Data rows read to decide a column's type, and how many filled values of them */
const TYPE_SCAN_ROWS = 100
/** Dates per date column the preview hands over, for "are these due dates?" (R4) */
const DATE_VALUE_SAMPLES = 200
const TYPE_SAMPLES = 20

/** Headers that name running notes; free text under them keeps its length */
const NOTES_HEADER_RE = /\b(notes?|comments?|remarks?|history|narrative)\b/i

/** Long free text: notes, comments, a history. Average over 80 characters, any over 300, or a notes header */
function looksLikeNotes(header: string, typing: string[], scanned: string[]): boolean {
  if (NOTES_HEADER_RE.test(header)) return true
  if (scanned.some(v => v.length > 300)) return true
  return typing.length > 0 && typing.reduce((n, v) => n + v.length, 0) / typing.length > 80
}

function isShortDistinctText(value: string): boolean {
  const v = value.trim()
  if (!v) return false
  if (v.length > 40) return false
  if (/^\d+\.?\d*$/.test(v)) return false  // purely numeric
  if (looksLikeDate(v)) return false
  return true
}

export function extractMergedRanges(ws: ExcelJS.Worksheet): MergedCellInfo[] {
  const result: MergedCellInfo[] = []
  // ExcelJS stores merged cells as an object with address-range keys
  // e.g. ws.model.merges = ['A1:D1', 'B3:E3']
  const merges: string[] = (ws.model as { merges?: string[] }).merges ?? []
  for (const range of merges) {
    // Parse "A1:D4" style ranges
    const match = range.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/)
    if (!match) continue
    const startCol = colLetterToIndex(match[1]!)
    const row = parseInt(match[2]!, 10) - 1  // 0-based
    const endCol = colLetterToIndex(match[3]!)
    const endRow = parseInt(match[4]!, 10) - 1
    // Add entry for each row in the merge
    for (let r = row; r <= endRow && r < MAX_RAW_ROWS; r++) {
      result.push({ row: r, startCol, endCol, anchorRow: row })
    }
  }
  return result
}

function colLetterToIndex(letters: string): number {
  let idx = 0
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64)
  }
  return idx - 1  // 0-based
}

export function detectHeaderRow(rawRows: string[][], mergedRanges?: MergedCellInfo[]): HeaderDetectionResult {
  const scanLimit = Math.min(rawRows.length, 20)

  let bestScore = -1
  let bestIndex = 0
  let bestReason = 'defaulted to row 1'

  // Determine total column count from widest row
  const totalCols = rawRows.reduce((max, r) => Math.max(max, r.length), 0)

  for (let i = 0; i < scanLimit; i++) {
    const row = rawRows[i]!

    // Skip completely empty rows
    const nonEmptyCells = row.filter(c => c.trim() !== '')
    const nonEmptyCount = nonEmptyCells.length
    if (nonEmptyCount === 0) continue

    // Skip rows with only 1 non-empty cell (likely a title row)
    if (nonEmptyCount === 1) continue

    // Skip rows with a merged cell spanning >50% of columns
    if (mergedRanges && totalCols > 0) {
      const rowMerges = mergedRanges.filter(m => m.row === i)
      const hasBigMerge = rowMerges.some(m => (m.endCol - m.startCol + 1) > totalCols * 0.5)
      if (hasBigMerge) continue
    }

    // Count "short distinct text" cells
    const textCount = row.filter(c => isShortDistinctText(c)).length

    // Must have at least 3 text cells and at least 50% text
    if (textCount < 3 || textCount < nonEmptyCount * 0.5) continue

    // Score the row
    const uniqueNonEmpty = new Set(nonEmptyCells.map(c => c.trim().toLowerCase()))
    const distinctRatio = uniqueNonEmpty.size / nonEmptyCount
    const textRatio = textCount / nonEmptyCount

    // Check next row for data-like content (mix of types)
    let nextRowDataScore = 0
    if (i + 1 < rawRows.length) {
      const nextRow = rawRows[i + 1]!
      const nextNonEmpty = nextRow.filter(c => c.trim() !== '')
      if (nextNonEmpty.length > 0) {
        let hasText = false, hasNumeric = false, hasDate = false
        for (const cell of nextNonEmpty) {
          const v = cell.trim()
          if (/^\d+\.?\d*$/.test(v)) hasNumeric = true
          else if (looksLikeDate(v)) hasDate = true
          else if (v) hasText = true
        }
        const typeCount = (hasText ? 1 : 0) + (hasNumeric ? 1 : 0) + (hasDate ? 1 : 0)
        nextRowDataScore = typeCount >= 2 ? 1.0 : typeCount === 1 ? 0.5 : 0
      }
    }

    const coverageRatio = totalCols > 0 ? Math.min(1, nonEmptyCount / totalCols) : 1
    const score = textRatio * 0.35 + distinctRatio * 0.25 + nextRowDataScore * 0.25 + coverageRatio * 0.15

    if (score > bestScore) {
      bestScore = score
      bestIndex = i
      bestReason = `row ${i + 1}: ${textCount} text headers, score ${score.toFixed(2)}`
    }
  }

  const confidence: HeaderDetectionResult['confidence'] =
    bestScore >= 0.8 ? 'high' : bestScore >= 0.5 ? 'medium' : 'low'

  return { headerRowIndex: bestIndex, confidence, reason: bestReason }
}

/** Normalize a phone number to (xxx) xxx-xxxx format */
function normalizePhone(value: string): string {
  const digits = value.replace(/\D/g, '')
  if (digits.length === 10) {
    return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`
  }
  if (digits.length === 11 && digits[0] === '1') {
    return `(${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`
  }
  return value
}

export { parseDate }

/**
 * Normalize a date to YYYY-MM-DD. Handles Excel serials, ISO dates (with or
 * without a time), M/D/Y with slashes, dashes or dots (2- or 4-digit years),
 * and written months ("Feb 19, 2026", "19 Feb 2026", "19-Feb-26").
 * `order` decides ambiguous numeric dates; a day over 12 settles it per value.
 * Anything unrecognized is returned unchanged.
 */
export function normalizeDate(value: string, order: 'mdy' | 'dmy' = 'mdy'): string {
  return parseDate(value, order, { allowSerial: true }) ?? value
}


// Day-first or month-first for a whole column: shared with changing a column's type (F-027)
export { detectDateOrder, analyzeDateOrder, type DateOrderAnalysis } from '../shared/parseDate'

/** What to tell the person when a column's date order was a guess or a vote (F-026); null when it was clear */
export function dateOrderWarning(column: string, a: DateOrderAnalysis): string | null {
  const how = a.order === 'dmy' ? 'day first' : 'month first'
  const other = a.order === 'dmy' ? 'month first' : 'day first'
  if (a.ambiguous === 0) return null
  const n = `${a.ambiguous} date${a.ambiguous === 1 ? '' : 's'}`
  const were = a.ambiguous === 1 ? 'was' : 'were'
  // Dates only one order can read are read that way; the either-way ones follow the majority
  // A short first sentence, then why: the import results show the first and keep the rest behind "Why?" (UX-B-35)
  if (a.dayFirst > 0 && a.monthFirst > 0) {
    return `"${column}" has dates written both ways. Some are day first (like ${a.examples.dayFirst}) and some month first (like ${a.examples.monthFirst}), so ${n} that could be read either way (like ${a.examples.ambiguous}) ${were} read ${how}. Check ${a.ambiguous === 1 ? 'it' : 'them'} in the list.`
  }
  if (a.settledBy === 'fallback') {
    const readAs = a.order === 'dmy' ? 'day/month' : 'month/day'
    return `"${column}": ${n} read as ${readAs}, like ${a.examples.ambiguous}. ${a.ambiguous === 1 ? 'It' : 'They'} could be read either way, so Pulse followed Settings → Appearance → Date format. If yours are written ${other}, change Date format and import again.`
  }
  return null
}

/** Column types that store a calendar date (a deadline column stores the date last done) */
function holdsDate(type: string): boolean {
  return type === 'date' || type === 'deadline'
}

/** Settings → Date format decides dates like 03/04/2026 that a column doesn't settle itself */
function preferredDateOrder(): 'mdy' | 'dmy' {
  try {
    const v = (getDb().prepare("SELECT value FROM settings WHERE key = 'date_format'").get() as { value: string } | undefined)?.value
    return v === 'eu' ? 'dmy' : 'mdy'
  } catch { return 'mdy' }
}

const LAST_FIRST_RE = /^([A-Za-z][A-Za-z'’ .-]*),\s*([A-Za-z][A-Za-z'’ .-]*)$/

/** "Smith, Jane" → "Jane Smith"; anything else unchanged. */
export function flipLastFirst(value: string): string {
  const m = value.trim().match(LAST_FIRST_RE)
  return m ? `${m[2]!.trim()} ${m[1]!.trim()}` : value
}

function looksLastFirst(samples: string[]): boolean {
  const vals = samples.filter(s => s.trim() !== '')
  return vals.length > 0 && vals.filter(s => LAST_FIRST_RE.test(s.trim())).length / vals.length >= 0.6
}

/**
 * Turn raw rows into headers + data:
 * - a merged group cell above the header row ("Annual Review" over "Due" and
 *   "Done") is prefixed to the headers it spans;
 * - merged cells in the data are copied into every cell they cover, so a
 *   "Program" merged down ten rows applies to all ten clients;
 * - blank headers become "Column N" and repeated ones get a number.
 */
export function buildTable(rawRows: string[][], headerIdx: number, mergedRanges?: MergedCellInfo[], hiddenRawRows?: ReadonlySet<number>): { headers: string[]; allRows: string[][]; hiddenRows: boolean[]; rowNumbers: number[] } {
  const rows = rawRows.map(r => [...r])
  for (const m of mergedRanges ?? []) {
    if (m.row <= headerIdx) continue
    const value = rawRows[m.anchorRow]?.[m.startCol] ?? ''
    if (!value) continue
    for (let c = m.startCol; c <= m.endCol && c < MAX_IMPORT_COLUMNS; c++) {
      if (rows[m.row] && !rows[m.row]![c]?.trim()) rows[m.row]![c] = value
    }
  }

  const width = rows.reduce((max, r) => Math.max(max, r.length), 0)
  const headerRow = rows[headerIdx] ?? []
  const groupRow = headerIdx > 0 ? rows[headerIdx - 1] : undefined
  const groupFor = (c: number): string => {
    if (!groupRow || !mergedRanges) return ''
    const m = mergedRanges.find(x => x.row === headerIdx - 1 && x.startCol <= c && c <= x.endCol && x.endCol > x.startCol)
    // Wide merges are titles, not groups
    if (!m || (m.endCol - m.startCol + 1) > width * 0.5) return ''
    return (rawRows[m.anchorRow]?.[m.startCol] ?? '').trim()
  }
  // A repeated header gets " 2", " 3"…, skipping any name already taken, so
  // ["Name", "Name", "Name 2"] can't give two "Name 2" columns (Q-080)
  const used = new Set<string>()
  const headers = Array.from({ length: Math.max(width, headerRow.length) }, (_, c) => {
    const sub = (headerRow[c] ?? '').trim()
    const group = groupFor(c)
    let h = group && sub && !sub.toLowerCase().includes(group.toLowerCase()) ? `${group} ${sub}` : (sub || group)
    if (!h) h = `Column ${c + 1}`
    let name = h
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${h} ${n}`
    used.add(name.toLowerCase())
    return name
  })
  // Trailing columns with no header and no data are just sheet width
  let keep = headers.length
  while (keep > 0 && !(headerRow[keep - 1] ?? '').trim() && !groupFor(keep - 1) && rows.slice(headerIdx + 1).every(r => !(r[keep - 1] ?? '').trim())) keep--
  const kept = rows.map((row, i) => ({ row, i })).slice(headerIdx + 1).filter(({ row }) => row.some(c => c.trim() !== ''))
  return {
    headers: headers.slice(0, keep),
    allRows: kept.map(k => k.row),
    // Parallel to allRows: which rows the spreadsheet hides
    hiddenRows: kept.map(k => hiddenRawRows?.has(k.i) ?? false),
    // Parallel to allRows: each row's line in the file, for messages (Q-041)
    rowNumbers: kept.map(k => k.i + 1),
  }
}

/** A total, count or money amount, as a sheet's "Total" line holds */
const TOTAL_VALUE_RE = /^[-(]?[$€£]?\s?[\d,]+(\.\d+)?%?\)?$/

/**
 * The last data row when it's a "Total" line (its first filled cell
 * is a totals label and every other filled cell is a number), or null. It adds up
 * the rows above, so it isn't a record.
 */
export function totalsRowLabel(rows: string[][]): string | null {
  const last = rows[rows.length - 1]
  if (!last || rows.length < 2) return null
  const filled = last.map(c => c.trim()).filter(Boolean)
  const first = filled[0]
  if (!first || !/^(grand\s+)?totals?\s*[:.\-–—]?$/i.test(first)) return null
  return filled.slice(1).every(v => TOTAL_VALUE_RE.test(v)) ? first : null
}

/** buildTable's result with a "Total" line at the bottom left out, and the warning that says so */
function withoutTotalsRow<T extends { allRows: string[][]; hiddenRows: boolean[]; rowNumbers: number[] }>(table: T): { table: T; warning: string | null } {
  const label = totalsRowLabel(table.allRows)
  if (label === null) return { table, warning: null }
  const n = table.allRows.length - 1
  return {
    table: { ...table, allRows: table.allRows.slice(0, n), hiddenRows: table.hiddenRows.slice(0, n), rowNumbers: table.rowNumbers.slice(0, n) },
    warning: `Left out the "${label.slice(0, 40)}" line at the bottom of the sheet. It adds up the lines above it, so it isn't one of them.`,
  }
}

/** Normalize a checkbox value to 'true' or 'false' (matching the app's internal format) */
function normalizeCheckbox(value: string): string {
  return CHECKBOX_TRUE.has(value.toLowerCase().trim()) ? 'true' : 'false'
}

/** A checkbox value that is neither clearly ticked nor clearly unticked */
function unclearCheckbox(value: string): boolean {
  const v = value.toLowerCase().trim()
  return v !== '' && !CHECKBOX_TRUE.has(v) && !CHECKBOX_FALSE.has(v)
}

/**
 * A money amount as a plain number: currency signs and spaces dropped,
 * accounting negatives "(50.00)" made negative, and a European "1.234,56"
 * read with a decimal comma. Anything else is left as typed.
 */
function normalizeCurrency(value: string): string {
  let v = value.replace(/[$€£¥\s]/g, '')
  let negative = false
  const paren = /^\((.*)\)$/.exec(v)
  if (paren) { negative = true; v = paren[1]! }
  if (/^-?\d{1,3}(\.\d{3})*,\d{1,2}$/.test(v) || (/^-?\d+,\d{1,2}$/.test(v) && !v.includes('.'))) {
    v = v.replace(/\./g, '').replace(',', '.')
  } else {
    v = v.replace(/,/g, '')
  }
  if (negative && !v.startsWith('-')) v = `-${v}`
  return v
}

/** "12,5" or "1.234,5": only a decimal comma reads these (a thousands group has 3 digits) */
const DECIMAL_COMMA_ONLY = /^[-+]?(\d+,\d{1,2}|\d{1,3}(\.\d{3})+,\d+)$/

/**
 * A column of numbers written with a decimal comma ("12,5", "1.234,5"): some
 * value can only be read that way and none needs a decimal point. "1,250"
 * alone stays a thousands separator.
 */
export function usesDecimalComma(values: string[]): boolean {
  const vs = values.map(v => v.trim()).filter(Boolean)
  return vs.some(v => DECIMAL_COMMA_ONLY.test(v)) && vs.every(v => readNumber(v, true) !== null)
}

/** A typed number as a plain one ("-1250.5"), or null when it can't be read with this decimal mark */
export function readNumber(value: string, decimalComma: boolean): string | null {
  const trimmed = value.trim()
  const sign = trimmed.startsWith('-') ? '-' : ''
  const unsigned = trimmed.startsWith('-') || trimmed.startsWith('+') ? trimmed.slice(1) : trimmed
  const [point, group] = decimalComma ? [',', '.'] : ['.', ',']
  const [intPart = '', ...decParts] = unsigned.split(point)
  if (decParts.length > 1 || (decParts.length === 1 && !/^\d+$/.test(decParts[0]!))) return null
  const validInt = intPart.includes(group)
    ? intPart.split(group).every((seg, idx) => idx === 0 ? /^\d{1,3}$/.test(seg) : /^\d{3}$/.test(seg))
    : /^\d+$/.test(intPart)
  if (!validInt) return null
  const dec = decParts.length === 1 ? `.${decParts[0]}` : ''
  return `${sign}${intPart.split(group).join('')}${dec}`
}

/** Separators dropped and a decimal comma made a point, so <input type="number"> never renders blank; unreadable text is kept as typed */
function normalizeNumber(value: string, decimalComma = false): string {
  return readNumber(value, decimalComma) ?? value
}

/** Format comma- or semicolon-separated tags into a JSON string array if not already one */
function normalizeTag(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (Array.isArray(parsed)) {
        const tags = [...new Set(parsed.map(t => String(t).trim()).filter(Boolean))]
        return tags.length > 0 ? JSON.stringify(tags) : ''
      }
    } catch { /* treat as delimited text */ }
  }
  const tags = [...new Set(trimmed.split(/[,;]/).map(s => s.trim()).filter(Boolean))]
  return tags.length > 0 ? JSON.stringify(tags) : ''
}

/** Normalize a cell value based on detected type */
function normalizeValue(value: string, type: string, cleanData: boolean, dateOrder: 'mdy' | 'dmy' = 'mdy', decimalComma = false): string {
  const v = cleanData ? value.trim() : value
  if (!v) return ''
  switch (type) {
    case 'phone': return cleanData ? normalizePhone(v) : v
    // Date columns always store YYYY-MM-DD; other text would sort and alert wrongly
    case 'date':
    case 'deadline': return normalizeDate(v, dateOrder)
    case 'checkbox': return normalizeCheckbox(v)
    case 'currency': return normalizeCurrency(v)
    case 'number': return normalizeNumber(v, decimalComma)
    case 'tag': return normalizeTag(v)
    default: return v
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// Parse file and return preview
// ──────────────────────────────────────────────────────────────────────────────

/** Maximum import file size: 100 MB */
const MAX_IMPORT_FILE_SIZE = 100 * 1024 * 1024

/** Maximum cell value length stored in the database */
const MAX_CELL_VALUE_LENGTH = 10_000

/** The first `max` UTF-16 units, without splitting an emoji or other surrogate pair in half (Q-081) */
export function cutToLength(text: string, max: number): string {
  if (text.length <= max) return text
  const last = text.charCodeAt(max - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)
}

/** The wizard accepts headings up to row 100. Read one extra to distinguish
 * a trailing Total from an additional record. The data cap is applied below. */
const MAX_RAW_ROWS = MAX_IMPORT_ROWS + 100 + 1
const TOO_WIDE = 'Pulse brings in up to 200 columns at a time. Split the file into narrower sheets and try again.'
/**
 * Files read as delimited text. Papa finds the delimiter, so .tsv and Excel's
 * "Unicode Text" (.txt: tab-separated UTF-16 with a byte order mark) read like a CSV (Q-081)
 */
const TEXT_IMPORT_EXTENSIONS = new Set(['csv', 'tsv', 'txt'])
/** An .xlsx is a zip; more than this unpacked is refused before reading (Q-043) */
const MAX_XLSX_UNPACKED_BYTES = 500 * 1024 * 1024

/**
 * A CSV file's bytes as text. A byte order mark settles it (UTF-8 or UTF-16);
 * otherwise bytes that are valid UTF-8 are UTF-8, and anything else is
 * Windows-1252, which is what Excel's "CSV (Comma delimited)" writes.
 */
export function decodeCsvBytes(buf: Uint8Array): { text: string; encoding: 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252' } {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(buf.subarray(3)), encoding: 'utf-8' }
  }
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: new TextDecoder('utf-16le', { ignoreBOM: true }).decode(buf.subarray(2)), encoding: 'utf-16le' }
  if (buf[0] === 0xfe && buf[1] === 0xff) return { text: new TextDecoder('utf-16be', { ignoreBOM: true }).decode(buf.subarray(2)), encoding: 'utf-16be' }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' }
  } catch {
    return { text: decodeWindows1252(buf), encoding: 'windows-1252' }
  }
}

/** Windows-1252 bytes 0x80–0x9F (curly quotes, dashes, €…); 0 = unused byte */
const CP1252_HIGH = [
  0x20ac, 0, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0, 0x017d, 0,
  0, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0, 0x017e, 0x0178,
]

/**
 * Decoded by hand: some Node builds treat TextDecoder('windows-1252') as
 * Latin-1, which turns Excel's curly quotes into invisible control characters.
 */
function decodeWindows1252(buf: Uint8Array): string {
  let out = ''
  for (let i = 0; i < buf.length; i += 8192) {
    const codes = Array.from(buf.subarray(i, i + 8192), b => (b >= 0x80 && b <= 0x9f ? CP1252_HIGH[b - 0x80] || b : b))
    out += String.fromCharCode(...codes)
  }
  return out
}

/** Thrown with a message written for the person importing */
export class ImportFileError extends Error {}

/**
 * Parse CSV text into raw rows (empty lines kept, so row indices stay stable
 * for header detection). A quote that isn't closed properly would swallow the
 * rest of the file into one cell, so it stops with the line to fix instead.
 */
function parseCsvText(text: string, delimiter?: string): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = []
  let truncated = false
  let rowStart = 0
  let badQuoteAt: number | null = null
  Papa.parse<string[]>(text, {
    delimiter,
    skipEmptyLines: false,
    header: false,
    step: (result, parser) => {
      if (result.errors.some(e => e.type === 'Quotes')) {
        badQuoteAt = rowStart
        parser.abort()
        return
      }
      if (rows.length >= MAX_RAW_ROWS) {
        if (result.data.some(c => c.trim() !== '')) {
          truncated = true
          parser.abort()
        }
        return
      }
      // Ignore blank trailing separators, but never silently lose a value.
      if (result.data.length > MAX_IMPORT_COLUMNS) {
        for (let c = MAX_IMPORT_COLUMNS; c < result.data.length; c++) {
          if (result.data[c]!.trim()) throw new ImportFileError(TOO_WIDE)
        }
        result.data.length = MAX_IMPORT_COLUMNS
      }
      // Undo the export's formula guard ('=1+1 back to =1+1) so Pulse files round-trip (AUDIT-037)
      rows.push(result.data.map(unguardCsvFormula))
      rowStart = result.meta.cursor
    },
  })
  if (badQuoteAt !== null) {
    const line = text.slice(0, badQuoteAt).split('\n').length
    throw new ImportFileError(`Line ${line} of the file has a quote mark (") that isn't closed properly, so Pulse can't tell where that line ends. Open the file, fix the quote marks on that line (or save it again from Excel), then try again.`)
  }
  return { rows, truncated }
}

// Cache parsed file data between preview and execute to avoid re-parsing
/** `sheet` is the sheet the rows came from, so going back and choosing another sheet re-reads it */
interface RawImport {
  filePath: string
  digest: string
  sheet: string
  rawRows: string[][]
  sheets: string[]
  sheetRowCounts?: Record<string, number>
  mergedRanges?: MergedCellInfo[]
  warnings: string[]
  hiddenRawRows: Set<number>
  hiddenCols: number[]
  truncated: boolean
}
let _parsedCache: RawImport | null = null
let _parsedCacheTimer: ReturnType<typeof setTimeout> | null = null
let _importInProgress = false // prevents concurrent executeImport calls
const IMPORT_CACHE_TTL_MS = 5 * 60 * 1000 // 5 minutes
const MAX_CACHE_ROWS = 10_000 // Don't cache parsed data exceeding this row count

/**
 * ExcelJS hands a date cell over as UTC midnight of that calendar day, so the
 * day is read with UTC getters. Local getters put it a day early west of UTC.
 */
function excelDateToYmd(d: Date): string {
  if (isNaN(d.getTime())) return ''
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

/** Cells an Excel read couldn't turn into a value, for the preview's warnings */
interface ExcelReadNotes { errors: number; noResult: number }

/** "9:30 AM" or "14:05", following the cell's format */
function excelTime(d: Date, numFmt: string): string {
  const h = d.getUTCHours(), m = String(d.getUTCMinutes()).padStart(2, '0')
  if (/AM\/PM|A\/P/i.test(numFmt)) return `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`
  return `${String(h).padStart(2, '0')}:${m}`
}

/** A number as the sheet shows it where that matters: zip codes with leading zeros, percents */
function excelNumber(n: number, numFmt: string): string {
  const fmt = numFmt.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '').split(';')[0] ?? ''
  if (/^0+$/.test(fmt) && Number.isInteger(n) && n >= 0) return String(n).padStart(fmt.length, '0')
  if (/%$/.test(fmt)) {
    const decimals = (/\.(0+)%$/.exec(fmt)?.[1] ?? '').length
    return `${Number((n * 100).toFixed(decimals))}%`
  }
  return String(n)
}

/** Convert an ExcelJS cell value to a plain string */
function excelValueToString(v: ExcelJS.CellValue | undefined, numFmt: string, notes: ExcelReadNotes, date1904 = false): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number') return excelNumber(v, numFmt)
  if (typeof v === 'boolean') return String(v)
  if (v instanceof Date) {
    if (isNaN(v.getTime())) return ''
    // A time with no date sits on Excel's day zero: 1899-12-30, or 1904-01-01 in a
    // workbook using the 1904 date system (older Mac Excel, A21b-08)
    const dayZero = date1904
      ? v.getUTCFullYear() === 1904 && v.getUTCMonth() === 0 && v.getUTCDate() === 1
      : v.getUTCFullYear() === 1899 && v.getUTCMonth() === 11 && v.getUTCDate() >= 30
    if (dayZero) return excelTime(v, numFmt)
    return excelDateToYmd(v)
  }
  if (typeof v !== 'object') return ''
  if ('error' in v) { notes.errors++; return '' }
  // ExcelJS rich text: { richText: [{text: '...'}] }
  if ('richText' in v && Array.isArray(v.richText)) return v.richText.map(r => r.text).join('')
  // Formulas: the value Excel saved. =A2+90, =EDATE(...) and =TODAY() give a Date result
  if ('formula' in v || 'sharedFormula' in v || 'result' in v) {
    const result = (v as { result?: ExcelJS.CellValue }).result
    if (result === undefined || result === null) { notes.noResult++; return '' }
    return excelValueToString(result, numFmt, notes, date1904)
  }
  // Hyperlinks: the text shown, which may itself be rich text
  if ('hyperlink' in v && 'text' in v) return excelValueToString((v as { text: ExcelJS.CellValue }).text, numFmt, notes, date1904)
  return ''
}

function excelReadWarnings(notes: ExcelReadNotes): string[] {
  const out: string[] = []
  const e = notes.errors, f = notes.noResult
  if (e > 0) out.push(`${e} cell${e === 1 ? '' : 's'} showed a spreadsheet error (like #N/A) and came in blank.`)
  if (f > 0) out.push(`${f} formula${f === 1 ? '' : 's'} had no saved value and came in blank. Open the file in Excel, save it, then import it again.`)
  return out
}

interface ParseResult {
  previewId: string
  headers: string[]
  allRows: string[][]
  sheets: string[]
  sheetRowCounts?: Record<string, number>
  rawRows: string[][]
  detectedHeaderRow: number
  headerDetectionConfidence: HeaderDetectionResult['confidence']
  mergedRanges?: MergedCellInfo[]
  warnings: string[]
  /** Parallel to allRows: hidden in the spreadsheet */
  hiddenRows: boolean[]
  /** Parallel to allRows: the row's line in the file (1-based) */
  rowNumbers: number[]
  /** 0-based indexes of hidden columns */
  hiddenCols: number[]
}

/** On lock or restore discard both the saved rows and any read still in flight. */
let importSession = 0
export function closeImportSession(): void {
  importSession++
  clearImportCache()
  clearImportUndo()
}

function checkImportSession(session: number): void {
  if (session !== importSession) throw new ImportFileError('Pulse closed the file. Choose it again to start a new import.')
}

function tableFromRaw(raw: RawImport, headerRowIndex?: number): ParseResult {
  const { rawRows, mergedRanges, hiddenRawRows, hiddenCols, sheets, sheetRowCounts, truncated } = raw
  const clampedIdx = headerRowIndex != null ? Math.min(headerRowIndex, Math.max(rawRows.length - 2, 0)) : undefined
  const detection = clampedIdx != null
    ? { headerRowIndex: clampedIdx, confidence: 'high' as const, reason: 'user override' }
    : detectHeaderRow(rawRows, mergedRanges)
  const built = buildTable(rawRows, detection.headerRowIndex, mergedRanges, hiddenRawRows)
  // A cut-off line is not the bottom of the sheet. Only examine a true last line.
  const { table, warning } = truncated ? { table: built, warning: null } : withoutTotalsRow(built)
  const warnings = [...raw.warnings]
  if (warning) warnings.push(warning)
  if (truncated || table.allRows.length > MAX_IMPORT_ROWS) {
    const n = Math.min(MAX_IMPORT_ROWS, table.allRows.length)
    const last = table.rowNumbers[n - 1] ?? rawRows.length
    warnings.push(`Pulse brings in up to ${MAX_IMPORT_ROWS.toLocaleString('en-US')} rows at a time. Rows after row ${last.toLocaleString('en-US')} weren't included. Split the file and import the rest separately.`)
    table.allRows.length = table.hiddenRows.length = table.rowNumbers.length = n
  }
  return {
    // Bind the chosen sheet and heading to the exact bytes that were parsed.
    previewId: createHash('sha256').update(JSON.stringify([importSession, raw.digest, raw.sheet, detection.headerRowIndex])).digest('hex'),
    ...table, hiddenCols: hiddenCols.filter(c => c < table.headers.length),
    sheets, sheetRowCounts, rawRows, mergedRanges, warnings,
    detectedHeaderRow: detection.headerRowIndex, headerDetectionConfidence: detection.confidence,
  }
}

async function getCachedOrParse(filePath: string, sheetName?: string, headerRowIndex?: number, sheetIndex = 0): Promise<ParseResult> {
  const session = importSession
  const ext = filePath.split('.').pop()?.toLowerCase() ?? ''
  const text = TEXT_IMPORT_EXTENSIONS.has(ext)
  const checkSize = (size: number) => {
    if (size > MAX_IMPORT_FILE_SIZE) {
      throw new Error(`File is too large (${Math.round(size / 1024 / 1024)} MB). Maximum size is 100 MB.`)
    }
    if (!text && size > 50 * 1024 * 1024) {
      throw new Error(`Excel file is too large (${Math.round(size / 1024 / 1024)} MB). Maximum size is 50 MB.`)
    }
  }
  checkSize(statSync(filePath).size)
  // A sync program can replace the file without changing its time or length.
  // Read once, including for Excel's unpacked-size check and parsing.
  const bytes = await readFile(filePath)
  checkImportSession(session)
  checkSize(bytes.length)
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (_parsedCache && _parsedCache.filePath === filePath && _parsedCache.digest === digest
    && _parsedCache.sheet === (sheetName || _parsedCache.sheets[sheetIndex] || '')) {
    return tableFromRaw(_parsedCache, headerRowIndex)
  }

  let truncated = false
  let rawRows: string[][] = []
  let sheets: string[] = []
  let sheetRowCounts: Record<string, number> | undefined
  let parsedSheet = ''
  let mergedRanges: MergedCellInfo[] | undefined
  const parseWarnings: string[] = []
  const hiddenRawRows = new Set<number>()
  const hiddenCols: number[] = []

  if (text) {
    // The whole file is decoded before parsing: decoding read-stream chunks one by one
    // broke a character split across two chunks, and Excel's "CSV" isn't UTF-8
    const decoded = decodeCsvBytes(bytes)
    if (decoded.encoding === 'windows-1252') {
      parseWarnings.push('This file wasn\'t saved in the usual text format, so Pulse converted it. Check that accented letters (like é or ñ) look right.')
    }
    // Papa's guess needs about two fields a line and otherwise falls back to commas, so a
    // two-column tab file would come in as one column: .tsv is tabs, and a .txt whose first
    // line has a tab is Excel's "Unicode Text"
    const firstLine = decoded.text.slice(0, decoded.text.search(/\r?\n|$/))
    const delimiter = ext === 'tsv' || (ext === 'txt' && firstLine.includes('\t')) ? '\t' : undefined
    const parsed = parseCsvText(decoded.text, delimiter)
    rawRows = parsed.rows
    truncated = parsed.truncated
    sheets = ['Sheet1']
    parsedSheet = 'Sheet1'
  } else {
    // exceljs unpacks the whole workbook into memory: the 50 MB above is the packed
    // size, so a small file that unpacks to gigabytes would crash Pulse (Q-043)
    const unpacked = await zipUncompressedSize(bytes)
    checkImportSession(session)
    if (unpacked !== null && unpacked > MAX_XLSX_UNPACKED_BYTES) {
      throw new ImportFileError('This Excel file is too big to import: it unpacks to more than 500 MB. Save just the sheet you need as a CSV file (or split it into smaller files), then import that.')
    }
    const wb = new ExcelJS.Workbook()
    // ExcelJS accepts an ArrayBuffer. Exclude any unrelated bytes from a pooled allocation.
    await wb.xlsx.load(bytes.byteOffset === 0 && bytes.length === bytes.buffer.byteLength
      ? bytes.buffer : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))
    checkImportSession(session)
    // Skip hidden/veryHidden lookup sheets unless every sheet in the workbook is hidden
    const visibleWorksheets = wb.worksheets.filter(s => (s.state ?? 'visible') === 'visible')
    const candidateWorksheets = visibleWorksheets.length > 0 ? visibleWorksheets : wb.worksheets
    sheets = candidateWorksheets.map(s => s.name)
    sheetRowCounts = Object.fromEntries(candidateWorksheets.map(s => [s.name, Math.max(0, s.actualRowCount || s.rowCount)]))
    const targetSheetName = sheetName || sheets[sheetIndex]
    const ws = candidateWorksheets.find(s => s.name === targetSheetName)
    if ((sheetName || sheetIndex > 0) && !ws) throw new ImportFileError("We couldn't find the selected sheet. Choose the file and sheet again.")
    parsedSheet = ws?.name ?? ''

    if (ws && ws.rowCount > 0) {
      mergedRanges = extractMergedRanges(ws)
      const colCount = Math.min(ws.columnCount, MAX_IMPORT_COLUMNS)
      const maxRow = Math.min(ws.rowCount, MAX_RAW_ROWS)
      truncated = ws.rowCount > MAX_RAW_ROWS
      const notes: ExcelReadNotes = { errors: 0, noResult: 0 }
      const date1904 = wb.properties?.date1904 === true
      for (let c = 1; c <= colCount; c++) if (ws.getColumn(c).hidden) hiddenCols.push(c - 1)
      for (let r = 1; r <= maxRow; r++) {
        const row = ws.getRow(r)
        if (row.hidden) hiddenRawRows.add(r - 1)
        // getCell creates missing cells. Walk only the occupied cells so a
        // single style at the far edge cannot expand every row to that width.
        const rowData = Array<string>(colCount).fill('')
        row.eachCell((cell, c) => {
          if (c > MAX_IMPORT_COLUMNS) {
            if (cell.master === cell && String(cell.value ?? '').trim()) throw new ImportFileError(TOO_WIDE)
            return
          }
          rowData[c - 1] = unguardCsvFormula(excelValueToString(cell.value, cell.numFmt ?? '', notes, date1904))
        })
        rawRows.push(rowData)
      }
      parseWarnings.push(...excelReadWarnings(notes))
    }
  }

  const raw = { filePath, digest, sheet: parsedSheet, rawRows, sheets, sheetRowCounts, mergedRanges, warnings: parseWarnings, hiddenRawRows, hiddenCols, truncated }
  const parsed = tableFromRaw(raw, headerRowIndex)
  if (rawRows.length <= MAX_CACHE_ROWS) {
    _parsedCache = raw
    resetImportCacheTTL()
  } else {
    clearImportCache()
  }
  return parsed
}

export function clearImportCache(): void {
  _parsedCache = null
  if (_parsedCacheTimer) {
    clearTimeout(_parsedCacheTimer)
    _parsedCacheTimer = null
  }
}

function resetImportCacheTTL(): void {
  if (_parsedCacheTimer) clearTimeout(_parsedCacheTimer)
  _parsedCacheTimer = setTimeout(() => clearImportCache(), IMPORT_CACHE_TTL_MS)
}

function importExtension(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? ''

  // ExcelJS reads only .xlsx; .xls and .ods failed with a raw zip error
  if (ext === 'xls' || ext === 'ods') {
    throw new Error('This is an older spreadsheet file. Open it in Excel (or LibreOffice) and choose "Save As" → "Excel Workbook (.xlsx)", then try again.')
  }
  if (!TEXT_IMPORT_EXTENSIONS.has(ext) && ext !== 'xlsx') {
    throw new Error(`Pulse can't read .${ext} files. Save it as a .csv or .xlsx file, then try again.`)
  }

  return ext
}

export async function parseImportFile(filePath: string, sheetIndex = 0, headerRowIndex?: number, sheetNameOverride?: string): Promise<ImportPreview> {
  const session = importSession
  const ext = importExtension(filePath)
  logger.info('import', 'Parsing import file', { format: ext })

  // Select the sheet before reading any rows. A wide or invalid first sheet
  // shouldn't prevent a person from choosing a different one.
  const isText = TEXT_IMPORT_EXTENSIONS.has(ext)
  const sheetName = isText ? undefined : sheetNameOverride
  const cached = await getCachedOrParse(filePath, sheetName, headerRowIndex, isText ? 0 : sheetIndex)
  checkImportSession(session)
  return previewFromTable(cached, sheetName || cached.sheets[sheetIndex])
}

function previewFromTable(cached: ParseResult, sheetName?: string): ImportPreview {
  const headers = cached.headers
  const dataRows = cached.allRows
  const sheets = cached.sheets
  const rawRows = cached.rawRows
  const sheetIndex = sheetName ? Math.max(0, sheets.indexOf(sheetName)) : 0
  const hiddenInfo = {
    previewId: cached.previewId,
    hiddenRowCount: cached.hiddenRows.filter(Boolean).length,
    hiddenColumns: cached.hiddenCols.map(c => headers[c] ?? `Column ${c + 1}`),
  }

  if (dataRows.length === 0) return {
    sheets, activeSheet: sheetIndex, headers, rows: [], detectedColumns: [],
    detectedHeaderRow: cached.detectedHeaderRow,
    headerDetectionConfidence: cached.headerDetectionConfidence,
    rawRowCount: rawRows.length,
    rawPreviewRows: rawRows.slice(0, Math.min(20, rawRows.length)),
    warnings: cached.warnings,
    ...hiddenInfo,
    dataRowCount: 0,
    ...(cached.sheetRowCounts ? { sheetRowCounts: cached.sheetRowCounts } : {}),
  }

  const previewRows = dataRows.slice(0, 20)

  const detectedColumns: DetectedColumn[] = headers.map((name, i) => {
    const filled = (rows: string[][]) => rows.map(row => String(row[i] || '').trim()).filter(s => s !== '')
    // Shown in the preview
    const samples = filled(dataRows.slice(0, 20)).slice(0, 5)
    // Read to decide the type: more than the five shown, so one odd value early on doesn't decide it
    const typing = filled(dataRows.slice(0, TYPE_SCAN_ROWS)).slice(0, TYPE_SAMPLES)
    let type = detectColumnType(typing)

    // Header-name hint: if the column name strongly suggests a date, and at least some
    // values (placeholders like "TBD" left out) parse as dates, override to 'date'
    const nameLower = name.toLowerCase()
    const dateKeywords = ['date', 'due', 'dob', 'birth', 'expir', 'review', 'deadline', 'assessment', 'contact due',
      'plan of care', 'last contact', 'start date', 'end date', 'created', 'updated', 'scheduled']
    const looksLikeDateCol = dateKeywords.some(kw => nameLower.includes(kw))
    if (looksLikeDateCol) {
      const meaningful = typing.filter(s => !isDatePlaceholder(s))
      if (type === 'text' && meaningful.length > 0 && meaningful.some(s => looksLikeDate(s, true))) {
        type = 'date'
      }
      // A date column saved as plain Excel serials (46096) reads as numbers. Only a header
      // that says "date" or "birth" counts here, so "Amount due" stays a number.
      if ((type === 'number' || type === 'currency') && (nameLower.includes('date') || looksLikeBirthColumn(name))
        && meaningful.length > 0 && meaningful.every(looksLikeDateSerial)) {
        type = 'date'
      }
    }

    // Zip codes and ID numbers are labels, not quantities
    if (type === 'number' && /\b(zip|postal|id|ssn|mrn|medicaid)\b|#/i.test(name) && typing.every(v => /^\d+$/.test(v))) {
      type = 'text'
    }

    // Long free text (case notes, comments) is a notes column, not a one-line text box
    if (type === 'text' && looksLikeNotes(name, typing, filled(dataRows.slice(0, TYPE_SCAN_ROWS)))) type = 'notes'

    const nameSamples = dataRows.slice(0, 50).map(row => String(row[i] || '').trim()).filter(Boolean)
    let placeholders: DetectedColumn['placeholders']
    let dateValues: string[] | undefined
    if (type === 'date') {
      const found = filled(dataRows).filter(isDatePlaceholder)
      if (found.length > 0) placeholders = { count: found.length, example: found[0]! }
      // Read the way the import reads them: the same day-first or month-first choice from every value
      const all = filled(dataRows)
      const order = analyzeDateOrder(all, preferredDateOrder()).order
      dateValues = all.slice(0, DATE_VALUE_SAMPLES).map(v => normalizeValue(v, 'date', true, order)).filter(v => /^\d{4}-\d{2}-\d{2}$/.test(v))
    }
    return {
      index: i,
      originalName: name,
      detectedType: type,
      samples,
      ...(type === 'text' && looksLastFirst(nameSamples) ? { lastFirstNames: true } : {}),
      ...(placeholders ? { placeholders } : {}),
      ...(dateValues?.length ? { dateValues } : {}),
    }
  })

  return {
    sheets,
    activeSheet: sheetIndex,
    headers,
    rows: previewRows.map(row => headers.map((_, i) => String(row[i] || ''))),
    detectedColumns,
    detectedHeaderRow: cached.detectedHeaderRow,
    headerDetectionConfidence: cached.headerDetectionConfidence,
    rawRowCount: rawRows.length,
    rawPreviewRows: rawRows.slice(0, Math.min(20, rawRows.length)),
    warnings: cached.warnings,
    ...hiddenInfo,
    dataRowCount: dataRows.length,
    ...(cached.sheetRowCounts ? { sheetRowCounts: cached.sheetRowCounts } : {}),
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// Auto-match source columns to existing grid columns by name
// ──────────────────────────────────────────────────────────────────────────────

export function autoMatchColumns(
  gridId: number,
  headers: string[],
  detectedColumns?: ReadonlyArray<{ index: number; detectedType: string }>,
): ColumnMapping[] {
  const db = getDb()
  const existingCols = (db.prepare('SELECT * FROM columns WHERE grid_id = ? ORDER BY position').all(gridId) as Column[])
    .filter(c => canImportInto(c.column_type))
  const usedColIds = new Set<number>()
  // Export All's "<deadline> (last done)" holds the stored date: it goes into the deadline
  // column, and the "<deadline>" column next to it (the "Due …" text) is left out (P-002)
  const lastDoneFor = (header: string): Column | undefined => {
    const h = header.toLowerCase().trim()
    if (!h.endsWith(LAST_DONE_SUFFIX.trim())) return undefined
    const base = h.slice(0, -LAST_DONE_SUFFIX.trim().length).trim()
    return existingCols.find(c => c.column_type === 'deadline' && c.name.toLowerCase().trim() === base)
  }
  const restored = new Set(headers.map(lastDoneFor).filter((c): c is Column => !!c).map(c => c.name.toLowerCase().trim()))

  const result = headers.map((header, i) => {
    const h = header.toLowerCase().trim()

    const lastDone = lastDoneFor(header)
    if (lastDone && !usedColIds.has(lastDone.id)) {
      usedColIds.add(lastDone.id)
      return { sourceIndex: i, action: lastDone.id as number }
    }
    if (restored.has(h)) return { sourceIndex: i, action: 'skip' as const }

    // 1. Exact match
    let match = existingCols.find(c => !usedColIds.has(c.id) && c.name.toLowerCase().trim() === h)

    // 2. Fuzzy: match if the existing column's name column flag aligns with a name-like header
    if (!match && isNameHeader(header)) {
      match = existingCols.find(c => !usedColIds.has(c.id) && c.is_name_column === 1)
    }

    // 3. Fuzzy: header contains or is contained by an existing column name
    if (!match) {
      match = existingCols.find(c => {
        if (usedColIds.has(c.id)) return false
        const cn = c.name.toLowerCase().trim()
        return (h.includes(cn) || cn.includes(h)) && cn.length > 1 && h.length > 1
      })
    }

    if (match) {
      usedColIds.add(match.id)
      return { sourceIndex: i, action: match.id as number }
    }

    // Skip columns with no meaningful header (e.g. Excel row-number columns)
    if (!header.trim()) {
      return { sourceIndex: i, action: 'skip' as const }
    }

    // Don't set newType here — let the renderer use the preview's detectedType
    return { sourceIndex: i, action: 'create' as const, newName: header }
  })

  // Fallback: if the grid's name column was never matched by any import header, prefer the
  // first plain text column (not a date, money amount, pure number or numeric ID) rather than
  // blindly hijacking Column 0 when Column 0 is a date/currency/number.
  const nameCol = existingCols.find(c => c.is_name_column === 1)
  if (nameCol && !usedColIds.has(nameCol.id)) {
    const typeAt = (idx: number): string | undefined => detectedColumns?.find(c => c.index === idx)?.detectedType
    const plainText = result.findIndex(m => {
      if (m.action !== 'create') return false
      const dt = typeAt(m.sourceIndex)
      if (dt !== undefined && dt !== 'text') return false
      return !looksNonNameHeader(headers[m.sourceIndex] ?? '')
    })
    const anyText = plainText !== -1 ? plainText : result.findIndex(m => {
      if (m.action !== 'create') return false
      const dt = typeAt(m.sourceIndex)
      return dt === 'text'
    })
    const fallbackIdx = anyText !== -1
      ? anyText
      : (detectedColumns === undefined ? result.findIndex(m => m.action === 'create') : -1)
    if (fallbackIdx !== -1) {
      result[fallbackIdx] = { sourceIndex: fallbackIdx, action: nameCol.id }
    }
  }

  return result
}

// ──────────────────────────────────────────────────────────────────────────────
// Execute the import
// ──────────────────────────────────────────────────────────────────────────────

const IMPORT_CHUNK_SIZE = 50

export async function executeImport(options: ImportOptions, suppliedPreview?: ImportPreview, onProgress?: (imported: number, total: number) => void): Promise<ImportResult> {
  const { gridId, filePath, sheetName, columnMappings, duplicateStrategy, duplicateColumnId, cleanData } = options
  const warnings: string[] = []
  /** The file line being saved, to name it if saving fails */
  let currentRow: number | null = null
  let began = false

  // Prevent concurrent imports — the cache and DB state are not safe for parallel access
  if (_importInProgress) throw new Error('An import is already in progress')
  const db = getDb()
  const session = importSession
  const ext = importExtension(filePath)
  const importStart = Date.now()
  _importInProgress = true
  try {
    // Read once for detection and execution. Another sign-in can have identical
    // list and column IDs, so checking that the list still exists isn't enough.
    const cached = await getCachedOrParse(filePath, sheetName, options.headerRowIndex)
    checkImportSession(session)
    if (db !== getDb()) throw new ImportFileError('Pulse closed the file. Choose it again to start a new import.')
    if (!db.prepare(`SELECT id FROM grids WHERE id = ? AND ${liveGrid('')}`).get(gridId)) throw new ImportFileError('That destination is no longer available. Choose where to import again.')
    const expected = options.previewId ?? suppliedPreview?.previewId
    if (expected !== undefined && expected !== cached.previewId) {
      throw new ImportFileError('The spreadsheet or the selected headings changed after the preview. Nothing was imported. Choose the file again and check the columns.')
    }
    const preview = suppliedPreview ?? previewFromTable(cached, sheetName)
    logger.info('import', 'Starting import', { format: ext, rowCount: cached.allRows.length })
    warnings.push(...cached.warnings)
    const sources = new Set<number>()
    const targets = new Set<number>()
    const validSource = (index: number) => Number.isInteger(index) && index >= 0 && index < cached.headers.length
    if (columnMappings.length > MAX_IMPORT_COLUMNS || !columnMappings.some(m => m.action !== 'skip')) {
      throw new ImportFileError('Choose between 1 and 200 columns to import.')
    }
    for (const m of columnMappings) {
      if (!validSource(m.sourceIndex) || sources.has(m.sourceIndex)) {
        throw new ImportFileError('The columns no longer match the file. Choose the file again and check the headings.')
      }
      sources.add(m.sourceIndex)
      if (typeof m.action === 'number') {
        if (targets.has(m.action)) throw new ImportFileError('Two columns are going into the same place. Match them to different columns or leave one out.')
        targets.add(m.action)
      }
    }
    const parts = options.combineNames
    if (parts && (!validSource(parts.firstIndex) || !validSource(parts.lastIndex) || parts.firstIndex === parts.lastIndex
      || !columnMappings.some(m => m.sourceIndex === parts.firstIndex && m.action !== 'skip'))) {
      throw new ImportFileError('Choose the first and last name columns again.')
    }
    // One transaction for the whole import (columns, rows, names, numbers): a failure
    // anywhere rolls all of it back. Nested db.transaction() calls become savepoints.
    db.exec('BEGIN')
    began = true
  const headers = cached.headers
  const allRows = options.skipHiddenRows ? cached.allRows.filter((_, i) => !cached.hiddenRows[i]) : cached.allRows
  const rowNumbers = options.skipHiddenRows ? cached.rowNumbers.filter((_, i) => !cached.hiddenRows[i]) : cached.rowNumbers
  /** The row's line in the file, as the person sees it in their spreadsheet */
  const lineOf = (i: number): number => rowNumbers[i] ?? i + 2
  const leftOutHidden = cached.allRows.length - allRows.length
  if (leftOutHidden > 0) warnings.push(`Left out ${leftOutHidden} row${leftOutHidden === 1 ? '' : 's'} hidden in the spreadsheet, as you chose.`)

  // Build column map: sourceIndex → {columnId, type}
  // Create new columns as needed
  const colMap = new Map<number, { columnId: number; type: string; name: string; created: boolean }>()
  const createdColumnIds: number[] = []

  // Get max existing column position
  const maxPosRow = db.prepare('SELECT MAX(position) as p FROM columns WHERE grid_id = ?').get(gridId) as { p: number | null }
  let nextPos = (maxPosRow.p ?? -1) + 1

  // --- Column creation + name column reassignment (small, fast — single transaction) ---
  let setAsideName: ImportUndoRecord['nameColumn'] = undefined
  const setupColumns = () => {
    const existingGridCols = db.prepare('SELECT id, name, column_type, is_name_column FROM columns WHERE grid_id = ?').all(gridId) as Array<Pick<Column, 'id' | 'name' | 'column_type' | 'is_name_column'>>
    const importable = new Map(existingGridCols.filter(c => canImportInto(c.column_type)).map(c => [c.id, c]))
    for (const id of targets) {
      if (!importable.has(id)) throw new ImportFileError('A column you chose is no longer available for import. Match the columns again.')
    }
    const existingNameCol = existingGridCols.find(c => c.is_name_column === 1)
    const willMapExistingName = existingNameCol
      ? columnMappings.some(m => m.action === existingNameCol.id)
      : false
    const willDeleteOrphanedName = !!existingNameCol && !willMapExistingName
      && columnMappings.some(m => m.action !== 'skip')
      && (db.prepare('SELECT COUNT(*) as c FROM cells WHERE column_id = ?').get(existingNameCol.id) as { c: number }).c === 0
      && (db.prepare('SELECT COUNT(*) as c FROM rows WHERE grid_id = ?').get(gridId) as { c: number }).c === 0

    const usedColNames = new Set<string>(
      existingGridCols
        .filter(c => !(willDeleteOrphanedName && c.id === existingNameCol?.id))
        .map(c => c.name.trim().toLowerCase()),
    )

    for (const mapping of columnMappings) {
      if (mapping.action === 'skip') continue
      if (mapping.action === 'create') {
        const detected = preview.detectedColumns[mapping.sourceIndex]
        const colType = mapping.newType || detected?.detectedType || 'text'
        if (!isValidColumnType(colType) || colType === 'link' || !canImportInto(colType)) {
          throw new ImportFileError('Choose a different type for the new column.')
        }
        const baseName = (mapping.newName || headers[mapping.sourceIndex] || `Column ${mapping.sourceIndex + 1}`).trim() || `Column ${mapping.sourceIndex + 1}`
        let colName = baseName
        for (let n = 2; usedColNames.has(colName.toLowerCase()); n++) {
          colName = `${baseName} ${n}`
        }
        if (colName.length > 200) throw new ImportFileError('Shorten the new column name to 200 characters or fewer.')
        usedColNames.add(colName.toLowerCase())

        const startConfig = colType === 'auto_number' ? JSON.stringify(DEFAULT_AUTO_NUMBER)
          : (colType === 'dropdown' || colType === 'status') ? JSON.stringify({ options: [] })
          : '{}'
        const width = startingWidth(colType, startConfig, undefined, { name: colName })
        const result = db.prepare(`
          INSERT INTO columns (grid_id, name, column_type, position, width, config, created_at)
          VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
        `).run(gridId, colName, colType, nextPos++, width, startConfig)
        const newColId = result.lastInsertRowid as number
        createdColumnIds.push(newColId)
        colMap.set(mapping.sourceIndex, { columnId: newColId, type: colType, name: colName, created: true })
      } else {
        const col = importable.get(mapping.action)!
        colMap.set(mapping.sourceIndex, { columnId: col.id, type: col.column_type, name: col.name, created: false })
      }
    }

    // --- Column reassignment safety net ---
    // If the name column was never consumed by any mapping (user overrode the
    // auto-suggestion) and the grid has no rows yet (truly fresh), the orphaned empty
    // Name column goes to the column Trash (Undo this import brings it back, with what
    // points at it) and the first imported column that can name a record takes over.
    // When none can (a notes column, a checkbox), the list keeps its own.
    let nameColIdInner = (db.prepare('SELECT id FROM columns WHERE grid_id = ? AND is_name_column = 1 LIMIT 1').get(gridId) as { id: number } | undefined)?.id
    if (nameColIdInner) {
      const nameColMapped = [...colMap.values()].some(info => info.columnId === nameColIdInner)
      const firstEntry = [...colMap.entries()].find(([, info]) => columnTraits(info.type).canName)
      if (!nameColMapped && firstEntry) {
        const nameColCellCount = (db.prepare('SELECT COUNT(*) as c FROM cells WHERE column_id = ?').get(nameColIdInner) as { c: number }).c
        const gridRowCount = (db.prepare('SELECT COUNT(*) as c FROM rows WHERE grid_id = ?').get(gridId) as { c: number }).c
        if (nameColCellCount === 0 && gridRowCount === 0) {
          const standIn = firstEntry[1].columnId
          const widthBefore = (db.prepare('SELECT width FROM columns WHERE id = ?').get(standIn) as { width: number | null }).width
          const deletedId = trashColumn(nameColIdInner, { standInId: standIn })
          db.prepare('DELETE FROM columns WHERE id = ?').run(nameColIdInner)
          const promotedWidth = startingWidth(firstEntry[1].type, undefined, undefined, { name: firstEntry[1].name, isName: true })
          db.prepare('UPDATE columns SET is_name_column = 1, width = MAX(COALESCE(width, 0), ?) WHERE id = ?').run(promotedWidth, standIn)
          setAsideName = { deletedId, standInId: standIn, standInWidth: widthBefore }
          nameColIdInner = standIn
        }
      }
    }
    return nameColIdInner
  }

  const nameColId = setupColumns()

    // Choice columns (dropdown & status, including Board stage columns): case-match incoming
    // values to existing option labels and register any new distinct values in columns.config
    interface ChoiceColState {
      columnId: number
      type: 'dropdown' | 'status'
      cfg: Record<string, unknown>
      labels: string[]
      byLower: Map<string, string>
      colors: Map<string, string>
      dirty: boolean
      /** Most choices it can hold: a Board's stage column has one lane per choice, and 30 lanes at most */
      cap: number
      /** New values kept on their records but not added as choices, past the cap */
      leftOut: number
      /** Its config before the import, for Undo */
      before: string | null
    }
    const choiceCols = new Map<number, ChoiceColState>()
    for (const [srcIdx, info] of colMap.entries()) {
      if (info.type !== 'dropdown' && info.type !== 'status') continue
      const rawCfg = (db.prepare('SELECT config FROM columns WHERE id = ?').get(info.columnId) as { config: string | null } | undefined)?.config ?? null
      let cfg: Record<string, unknown> = {}
      try {
        const parsed = JSON.parse(rawCfg || '{}') as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) cfg = parsed as Record<string, unknown>
      } catch { cfg = {} }
      const labels: string[] = []
      const byLower = new Map<string, string>()
      const colors = new Map<string, string>()
      const rawOpts = Array.isArray(cfg.options) ? cfg.options as Array<string | { label?: string; color?: string }> : []
      for (const opt of rawOpts) {
        const label = (typeof opt === 'string' ? opt : opt?.label ?? '').trim()
        if (!label) continue
        const key = label.toLowerCase()
        if (byLower.has(key)) continue
        byLower.set(key, label)
        labels.push(label)
        if (typeof opt === 'object' && opt !== null && typeof opt.color === 'string' && opt.color) {
          colors.set(label, opt.color)
        }
      }
      const cap = stageConfigOf({ column_type: info.type, config: rawCfg }) ? MAX_STAGES : 200
      choiceCols.set(srcIdx, { columnId: info.columnId, type: info.type, cfg, labels, byLower, colors, dirty: info.created, cap, leftOut: 0, before: rawCfg })
    }

    // First + last name into one (UX-A-07). A list's default name already adds a shown
    // "Last name" column to the name, which would read "Alice Johnson Johnson"
    let displayFormatChange: ImportUndoRecord['displayFormat'] = undefined
    const askedCombine = options.combineNames
    let combine = askedCombine && Number.isInteger(askedCombine.firstIndex) && Number.isInteger(askedCombine.lastIndex)
      && askedCombine.firstIndex >= 0 && askedCombine.lastIndex >= 0 && askedCombine.firstIndex !== askedCombine.lastIndex
      && colMap.has(askedCombine.firstIndex) ? askedCombine : null
    if (combine && nameColId && colMap.get(combine.firstIndex)!.columnId === nameColId && !hasDisplayFormat(gridId)) {
      const lastCol = (db.prepare('SELECT name FROM columns WHERE grid_id = ? AND is_visible = 1 AND id != ?').all(gridId, nameColId) as Array<{ name: string }>)
        .find(c => isLastNameColumnName(c.name))
      if (lastCol) {
        const nameColName = (db.prepare('SELECT name FROM columns WHERE id = ?').get(nameColId) as { name: string }).name.trim()
        const hadRows = (db.prepare('SELECT COUNT(*) AS c FROM rows WHERE grid_id = ?').get(gridId) as { c: number }).c > 0
        if (!hadRows && nameColName && !/[{}]/.test(nameColName)) {
          // A new list: its names come from the name column alone
          const before = (db.prepare('SELECT display_format FROM grids WHERE id = ?').get(gridId) as { display_format: string | null }).display_format
          displayFormatChange = { before, after: `{${nameColName}}` }
          db.prepare('UPDATE grids SET display_format = ? WHERE id = ?').run(displayFormatChange.after, gridId)
        } else {
          combine = null
          warnings.push(`First and last names were kept apart, because "${lastCol.name}" already adds the last name to each name.`)
        }
      }
    }

    // Find the name column mapping (source index for the name column in import)
    let nameSourceIndex: number | null = null
    for (const [srcIdx, info] of colMap.entries()) {
      if (info.columnId === nameColId) {
        nameSourceIndex = srcIdx
        break
      }
    }
    const sourceFor = (columnId: number | undefined): number | null => {
      if (columnId === undefined) return null
      for (const [srcIdx, info] of colMap.entries()) if (info.columnId === columnId) return srcIdx
      return null
    }

    // Birth-date columns: a two-digit year that would land in the future means the 1900s
    const birthCols = new Set<number>()
    for (const [srcIdx, info] of colMap.entries()) {
      if (info.type !== 'date') continue
      const target = db.prepare('SELECT name FROM columns WHERE id = ?').get(info.columnId) as { name: string } | undefined
      if (looksLikeBirthColumn(headers[srcIdx] ?? '') || looksLikeBirthColumn(target?.name ?? '')) birthCols.add(srcIdx)
    }

    // Duplicate detection. Keys are compared lower-cased and trimmed; rows in
    // Trash and sample rows don't count, and each imported row joins the lookup
    // so the same record twice in one file is caught too.
    let dupKeys: Set<string> | null = null
    let dupKeyOf: ((row: string[]) => string | null) | null = null
    let dupLabelSrc: number | null = null
    if (duplicateStrategy !== 'none') {
      const existingCells = (columnId: number) => db.prepare(`
        SELECT r.id, c.value FROM rows r
        JOIN cells c ON c.row_id = r.id AND c.column_id = ?
        WHERE r.grid_id = ? AND ${LIVE_ROW} AND r.id NOT IN (SELECT row_id FROM sample_rows)
      `).all(columnId, gridId) as Array<{ id: number; value: string }>
      const norm = (v: string) => v.toLowerCase().trim()

      let keyColId: number | undefined = duplicateStrategy === 'by_column' ? (duplicateColumnId ?? nameColId) : nameColId
      let keySrc = sourceFor(keyColId)
      if (keySrc === null && duplicateStrategy === 'by_column') {
        warnings.push('The column chosen for spotting duplicates wasn\'t imported, so duplicates were matched by name.')
        keyColId = nameColId
        keySrc = nameSourceIndex
      }
      // A link keeps no value to compare, and a checkbox or notes can't tell records apart
      const keyTraits = keySrc === null ? null : columnTraits(colMap.get(keySrc)!.type)
      if (duplicateStrategy === 'by_column' && keyColId !== nameColId && keyTraits && !(keyTraits.storesCells && keyTraits.canName)) {
        warnings.push('The column chosen for spotting duplicates can\'t tell them apart, so duplicates were matched by name.')
        keyColId = nameColId
        keySrc = nameSourceIndex
      }

      let dobColId: number | undefined
      let dobSrc: number | null = null
      if (duplicateStrategy === 'name_and_dob') {
        for (const srcIdx of birthCols) { dobSrc = srcIdx; dobColId = colMap.get(srcIdx)!.columnId; break }
        if (dobSrc === null) {
          warnings.push('No date-of-birth column was imported, so duplicates were matched by name only.')
        }
      }

      if (keyColId && keySrc !== null) {
        dupKeys = new Set()
        const dobByRow = new Map<number, string>()
        if (dobColId) for (const c of existingCells(dobColId)) dobByRow.set(c.id, norm(c.value || ''))
        for (const c of existingCells(keyColId)) {
          dupKeys.add(dobColId ? `${norm(c.value || '')}|${dobByRow.get(c.id) ?? ''}` : norm(c.value || ''))
        }
        const src = keySrc
        dupLabelSrc = nameSourceIndex ?? keySrc
        // Compared as it will be stored ("555.123.4567" is kept as "(555) 123-4567",
        // "3/15/2026" as "2026-03-15"), since that's what the existing cells hold (Q-040)
        const stored = (row: string[], srcIdx: number): string => {
          const type = colMap.get(srcIdx)?.type
          const raw = cellValue(row, srcIdx)
          if (!type || !raw) return raw
          return holdsDate(type) ? importedDate(row, srcIdx) : normalizeValue(raw, type, cleanData, dateOrders.get(srcIdx), decimalCommas.has(srcIdx))
        }
        dupKeyOf = (row) => {
          const name = norm(stored(row, src))
          if (!name) return null
          if (dobSrc === null) return name
          return `${name}|${norm(importedDate(row, dobSrc))}`
        }
      }
    }

    let imported = 0
    let skipped = 0
    const skippedNames: string[] = []

    // Day-first or month-first, decided per date column from all of its values
    const dateOrders = new Map<number, 'mdy' | 'dmy'>()
    const dateOrderWarnings: string[] = []
    const fallbackOrder = preferredDateOrder()
    for (const [srcIdx, info] of colMap.entries()) {
      if (!holdsDate(info.type)) continue
      const a = analyzeDateOrder(allRows.map(r => String(r[srcIdx] ?? '')), fallbackOrder)
      dateOrders.set(srcIdx, a.order)
      const w = dateOrderWarning(headers[srcIdx] ?? `Column ${srcIdx + 1}`, a)
      if (w) dateOrderWarnings.push(w)
    }
    // Decimal comma or point, decided per number column from all of its values
    const decimalCommas = new Set<number>()
    for (const [srcIdx, info] of colMap.entries()) {
      if (info.type === 'number' && usesDecimalComma(allRows.map(r => String(r[srcIdx] ?? '')))) decimalCommas.add(srcIdx)
    }
    const flipCols = new Set(options.flipLastFirst
      ? preview.detectedColumns.filter(c => {
          const mappedType = colMap.get(c.index)?.type
          return c.lastFirstNames && mappedType !== 'link' && mappedType !== 'tag'
        }).map(c => c.index)
      : [])
    const unreadableDates = new Map<number, number>()
    /** "TBD", "n/a"… in a date column, per column: how many and the first one (kept as typed) */
    const placeholderDates = new Map<number, { count: number; example: string }>()
    const flippedCols = new Set<number>()
    const unclearChecks = new Map<number, number>()
    /** Cells cut to the length limit, per column: how many and the first file row (Q-081) */
    const cutCells = new Map<number, { n: number; firstRow: number }>()
    const cellValue = (row: string[], srcIdx: number): string => {
      const raw = String(row[srcIdx] || '').trim()
      if (combine && srcIdx === combine.firstIndex) return [raw, String(row[combine.lastIndex] || '').trim()].filter(Boolean).join(' ')
      if (!flipCols.has(srcIdx)) return raw
      const flipped = flipLastFirst(raw)
      if (flipped !== raw) flippedCols.add(srcIdx)
      return flipped
    }
    const birthAs1900s = new Map<number, number>()
    const today = localDateString()
    /** A date cell as stored: YYYY-MM-DD where readable, and a birthday never in the future */
    const importedDate = (row: string[], srcIdx: number, count = false): string => {
      const raw = cellValue(row, srcIdx)
      let v = normalizeValue(raw, 'date', cleanData, dateOrders.get(srcIdx))
      if (!birthCols.has(srcIdx) || !/^\d{4}-\d{2}-\d{2}$/.test(v) || !hasTwoDigitYear(raw)) return v
      if (v > today) {
        const earlier = ymdFromParts(Number(v.slice(0, 4)) - 100, Number(v.slice(5, 7)), Number(v.slice(8, 10)))
        if (earlier) v = earlier
      }
      if (count && v.startsWith('19')) birthAs1900s.set(srcIdx, (birthAs1900s.get(srcIdx) ?? 0) + 1)
      return v
    }

    // Link columns (W04): names are matched to the other list's records, exactly but ignoring case.
    // The names are read once every row of the file is in, so a list linked to itself matches
    // records of the same file instead of making them a second time.
    const linkCols = new Map<number, { typeId: number; direction: LinkDirection; single: boolean; otherGridId: number; label: string; byName: Map<string, number>; unmatched: Set<string> }>()
    const createdLinkedRowIds: number[] = []
    // Links a new one replaced where a record holds only one: Undo this import puts them back
    const replacedLinks: NonNullable<ImportUndoRecord['replacedLinks']> = []
    const replacedPerColumn = new Map<number, number>()
    const replacing = (srcIdx: number, change: LinkChange) => {
      if (!change.added || change.removed.length === 0) return
      replacedLinks.push({ added: change.added, removed: change.removed })
      replacedPerColumn.set(srcIdx, (replacedPerColumn.get(srcIdx) ?? 0) + change.removed.length)
    }
    const pendingLinks: Array<{ rowId: number; srcIdx: number; raw: string; line: number }> = []
    const readLinkTargets = () => {
      for (const [srcIdx, info] of colMap.entries()) {
        if (info.type !== 'link') continue
        const cfg = linkColumnSpecs([{ id: info.columnId, column_type: 'link', config: (db.prepare('SELECT config FROM columns WHERE id = ?').get(info.columnId) as { config: string | null } | undefined)?.config ?? null }])[0]
        const type = cfg ? getLinkType(cfg.typeId) : undefined
        if (!cfg || !type) throw new ImportFileError('A link column is no longer available. Match the columns again.')
        const otherGridId = otherGridOf(type, cfg.direction)
        const byName = new Map<string, number>()
        for (const r of db.prepare(`SELECT id, display_name FROM rows WHERE grid_id = ? AND ${notTrashedRow('')} AND COALESCE(display_name, '') != '' ORDER BY (id IN (SELECT row_id FROM sample_rows)) ASC, is_active DESC, id`).all(otherGridId) as Array<{ id: number; display_name: string }>) {
          const k = r.display_name.trim().toLowerCase()
          if (!byName.has(k)) byName.set(k, r.id)
        }
        linkCols.set(srcIdx, { typeId: type.id, direction: cfg.direction, single: holdsOne(type.cardinality, cfg.direction), otherGridId,
          label: cfg.direction === 'forward' ? type.label_forward : type.label_backward, byName, unmatched: new Set() })
      }
    }
    const importLinks = (rowId: number, srcIdx: number, raw: string) => {
      const lc = linkCols.get(srcIdx)
      if (!lc) return
      // A side that holds many takes "Jane Smith; Bob Lee", or CSV export's "Jane Smith, Bob Lee"
      // when every part is an existing name. Otherwise the cell is one name ("Smith, Jane",
      // "Acme, Inc."), so a missing record is never made out of the pieces of a name.
      let rawNames: string[]
      if (lc.single) {
        rawNames = [raw]
      } else if (raw.includes(';')) {
        rawNames = raw.split(';')
      } else if (raw.includes(',') && !lc.byName.has(raw.trim().toLowerCase())
        && raw.split(',').map(n => n.trim()).filter(Boolean).every(n => lc.byName.has(n.toLowerCase()))) {
        rawNames = raw.split(',')
      } else {
        rawNames = [raw]
      }
      const names = rawNames.map(n => n.trim()).filter(Boolean)
      for (const name of names) {
        const key = name.toLowerCase()
        let target = lc.byName.get(key)
        if (target === undefined && options.createMissingLinks) {
          if (createdLinkedRowIds.length >= MAX_IMPORT_ROWS) {
            throw new ImportFileError('Nothing was imported. This would add more than 50,000 linked entries. Split the file into smaller parts and try again.')
          }
          const made = createLinkedRecord(lc.typeId, lc.direction, rowId, name, { quiet: true })
          target = made.rowId
          replacing(srcIdx, made.change)
          createdLinkedRowIds.push(target)
          lc.byName.set(key, target)
          continue
        }
        if (target === undefined) { lc.unmatched.add(name); continue }
        replacing(srcIdx, lc.direction === 'forward' ? addLink(lc.typeId, rowId, target, { quiet: true }) : addLink(lc.typeId, target, rowId, { quiet: true }))
      }
    }

    const newRowIds: number[] = []

    // Get current max row position
    const maxRowPos = (db.prepare('SELECT MAX(position) as p FROM rows WHERE grid_id = ?').get(gridId) as { p: number | null }).p ?? -1
    let nextRowPos = maxRowPos + 1

    // Hoist prepared statements outside the loop — the SQL never changes,
    // so re-preparing per row wastes ~20–100µs × (rows × columns) of compilation time.
    const insertRow = db.prepare(
      `INSERT INTO rows (grid_id, position, created_at, updated_at) VALUES (?, ?, datetime('now'), datetime('now'))`
    )
    const insertCell = db.prepare(
      `INSERT OR REPLACE INTO cells (row_id, column_id, value, updated_at) VALUES (?, ?, ?, datetime('now'))`
    )

    // Every row goes in inside the one transaction around the whole import, so an import
    // that fails part-way leaves nothing behind. There's no await in here: a lock
    // (sleep, screen lock) waits until the import is done instead of closing the
    // database under it. Progress messages are still sent every 50 rows.
    for (let i = 0; i < allRows.length; i++) {
      currentRow = lineOf(i)
      if (onProgress && i > 0 && i % IMPORT_CHUNK_SIZE === 0) onProgress(imported, allRows.length)
      const importRow = allRows[i]!
      if (importRow.every(c => String(c).trim() === '')) continue // skip blank rows

      // Duplicate detection
      if (dupKeys && dupKeyOf) {
        const key = dupKeyOf(importRow)
        if (key !== null) {
          if (dupKeys.has(key)) {
            skippedNames.push(cellValue(importRow, dupLabelSrc ?? 0) || `Row ${lineOf(i)}`)
            skipped++
            continue
          }
          dupKeys.add(key)
        }
      }

      // Create row
      const rowResult = insertRow.run(gridId, nextRowPos++)
      const rowId = rowResult.lastInsertRowid as number
      newRowIds.push(rowId)

      // Insert cell values
      for (const [srcIdx, info] of colMap.entries()) {
        const rawVal = cellValue(importRow, srcIdx)
        if (!rawVal) continue
        if (info.type === 'link') { pendingLinks.push({ rowId, srcIdx, raw: rawVal, line: lineOf(i) }); continue }

        // The destination column's type decides the format (an existing date
        // column gets YYYY-MM-DD even if the samples looked like text)
        let normalized = holdsDate(info.type)
          ? importedDate(importRow, srcIdx, true)
          : normalizeValue(rawVal, info.type, cleanData, dateOrders.get(srcIdx), decimalCommas.has(srcIdx))

        // Match case against existing dropdown/status options and register any new distinct options
        const choiceCol = choiceCols.get(srcIdx)
        if (choiceCol) {
          const trimmedChoice = normalized.trim()
          if (trimmedChoice) {
            const lowerChoice = trimmedChoice.toLowerCase()
            const existingLabel = choiceCol.byLower.get(lowerChoice)
            if (existingLabel !== undefined) {
              normalized = existingLabel
            } else {
              normalized = trimmedChoice
              choiceCol.byLower.set(lowerChoice, trimmedChoice)
              if (choiceCol.labels.length < choiceCol.cap && trimmedChoice.length <= 200) {
                choiceCol.labels.push(trimmedChoice)
                choiceCol.dirty = true
              } else {
                choiceCol.leftOut++
              }
            }
          } else {
            normalized = ''
          }
        }

        if (holdsDate(info.type) && !/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
          if (isDatePlaceholder(normalized)) {
            const p = placeholderDates.get(srcIdx)
            if (p) p.count++
            else placeholderDates.set(srcIdx, { count: 1, example: normalized.trim() })
          } else {
            unreadableDates.set(srcIdx, (unreadableDates.get(srcIdx) ?? 0) + 1)
          }
        }
        if (info.type === 'checkbox' && unclearCheckbox(rawVal)) {
          unclearChecks.set(srcIdx, (unclearChecks.get(srcIdx) ?? 0) + 1)
        }

        if (normalized) {
          let cellValue = normalized
          if (cellValue.length > MAX_CELL_VALUE_LENGTH) {
            cellValue = cutToLength(cellValue, MAX_CELL_VALUE_LENGTH)
            const cut = cutCells.get(srcIdx)
            if (cut) cut.n++
            else cutCells.set(srcIdx, { n: 1, firstRow: lineOf(i) })
          }
          insertCell.run(rowId, info.columnId, cellValue)
        }
      }

      imported++
    }
    currentRow = null
    if (onProgress) onProgress(imported, allRows.length)

  // Persist updated options (and Board stage options) for dropdown & status columns
  const updatedConfigColIds: number[] = []
  const changedConfigs: ImportUndoRecord['configs'] = []
  const saveColConfig = db.prepare('UPDATE columns SET config = ? WHERE id = ?')
  for (const choiceCol of choiceCols.values()) {
    if (!choiceCol.dirty) continue
    const cfg = { ...choiceCol.cfg }
    cfg.options = choiceCol.type === 'status'
      ? choiceCol.labels.map((label, idx) => ({ label, color: choiceCol.colors.get(label) ?? STATUS_COLORS[idx % STATUS_COLORS.length]! }))
      : choiceCol.labels
    const stage = cfg.stage as { options?: Array<{ value: string }> } | undefined
    if (stage && typeof stage === 'object' && Array.isArray(stage.options)) {
      const stageOpts = [...stage.options]
      const seenStageLower = new Set(stageOpts.map(o => (typeof o?.value === 'string' ? o.value.trim().toLowerCase() : '')).filter(Boolean))
      for (const label of choiceCol.labels) {
        if (stageOpts.length >= MAX_STAGES) break
        const lower = label.toLowerCase()
        if (!seenStageLower.has(lower) && label.length <= 200) {
          seenStageLower.add(lower)
          stageOpts.push({ value: label })
        }
      }
      cfg.stage = { ...stage, options: stageOpts }
    }
    const after = JSON.stringify(cfg)
    saveColConfig.run(after, choiceCol.columnId)
    updatedConfigColIds.push(choiceCol.columnId)
    if (!createdColumnIds.includes(choiceCol.columnId)) changedConfigs.push({ columnId: choiceCol.columnId, before: choiceCol.before, after })
  }
  for (const [srcIdx, choiceCol] of choiceCols) {
    if (choiceCol.leftOut === 0) continue
    const n = choiceCol.leftOut
    const name = colMap.get(srcIdx)?.name ?? headers[srcIdx] ?? `Column ${srcIdx + 1}`
    warnings.push(choiceCol.cap === MAX_STAGES
      ? `"${name}" is your board's stage column, which can have up to ${MAX_STAGES} stages, so ${n} new value${n === 1 ? ' wasn\'t' : 's weren\'t'} added as ${n === 1 ? 'a stage' : 'stages'}. They're kept as typed; change them to a stage in the list.`
      : `"${name}" can have up to ${choiceCol.cap} choices, so ${n} new value${n === 1 ? ' wasn\'t' : 's weren\'t'} added as ${n === 1 ? 'a choice' : 'choices'}. They're kept as typed.`)
  }

  // Backfill display_name for all rows in this grid — the SQLite trigger fires on cell
  // INSERT/UPDATE, but if is_name_column was reassigned during import setup, rows inserted
  // before the reassignment may have stale display_name values.
  // Combines first-name (is_name_column) + last-name column when both exist.
  if (nameColId) {
    const backfillDisplayName = db.transaction(() => {
      db.prepare(`
        UPDATE rows SET display_name = COALESCE(
          (SELECT
            CASE WHEN last_c.value IS NOT NULL AND TRIM(last_c.value) != ''
              THEN TRIM(COALESCE(fn_c.value, '')) || ' ' || TRIM(last_c.value)
              ELSE TRIM(fn_c.value)
            END
           FROM cells fn_c
           JOIN columns fn_col ON fn_col.id = fn_c.column_id
             AND fn_col.grid_id = ? AND fn_col.is_name_column = 1
           LEFT JOIN columns last_col ON last_col.grid_id = fn_col.grid_id
             AND last_col.id != fn_col.id AND last_col.is_visible = 1
             AND LOWER(TRIM(last_col.name)) IN ('last','last name','lastname','surname','family name','lname')
           LEFT JOIN cells last_c ON last_c.row_id = rows.id AND last_c.column_id = last_col.id
           WHERE fn_c.row_id = rows.id
           LIMIT 1),
          display_name
        )
        WHERE grid_id = ?
      `).run(gridId, gridId)
    })
    backfillDisplayName()
  }
  // Imported numbers are kept; numbering carries on after the highest, and rows without one get one.
  // A number from the file that a record already has (or that comes twice in the file) isn't
  // kept: two records never share one. A new auto-number column numbers the list's own records
  // first, oldest position first, so none is left without a number it can't be given by hand.
  const newRowSet = new Set(newRowIds)
  db.transaction(() => {
    const clearCell = db.prepare('DELETE FROM cells WHERE row_id = ? AND column_id = ?')
    for (const [srcIdx, info] of colMap) {
      if (info.type !== 'auto_number') continue
      const cells = db.prepare('SELECT row_id, value FROM cells WHERE column_id = ?').all(info.columnId) as Array<{ row_id: number; value: string | null }>
      const held = new Set(cells.filter(c => !newRowSet.has(c.row_id) && c.value?.trim()).map(c => c.value!.trim().toLowerCase()))
      const valueOf = new Map(cells.map(c => [c.row_id, c.value?.trim().toLowerCase() ?? '']))
      let reused = 0
      for (const id of newRowIds) {
        const v = valueOf.get(id)
        if (!v) continue
        if (held.has(v)) { clearCell.run(id, info.columnId); reused++ } else held.add(v)
      }
      if (reused > 0) warnings.push(`${reused} number${reused === 1 ? '' : 's'} in "${headers[srcIdx] ?? info.name}" ${reused === 1 ? 'was' : 'were'} already in use, so ${reused === 1 ? 'it got a new one' : 'they got new ones'}.`)
    }
    bumpAutoNumbersPastValues(gridId)
    const createdAuto = new Set([...colMap.values()].filter(c => c.created && c.type === 'auto_number').map(c => c.columnId))
    if (createdAuto.size > 0) {
      const others = new Set((db.prepare("SELECT id FROM columns WHERE grid_id = ? AND column_type = 'auto_number'").all(gridId) as Array<{ id: number }>)
        .map(c => c.id).filter(id => !createdAuto.has(id)))
      const own = (db.prepare(`SELECT r.id FROM rows r WHERE r.grid_id = ? AND ${NOT_TRASHED_ROW} ORDER BY r.position, r.id`).all(gridId) as Array<{ id: number }>)
        .map(r => r.id).filter(id => !newRowSet.has(id))
      assignAutoNumbers(gridId, own, { keep: others })
    }
    assignAutoNumbers(gridId, newRowIds)
  })()
  if (hasDisplayFormat(gridId)) db.transaction(() => refreshDisplayNames(gridId))()
  // Links last, once every row of the file is in and named (a list linked to itself finds them)
  readLinkTargets()
  for (const p of pendingLinks) {
    currentRow = p.line
    importLinks(p.rowId, p.srcIdx, p.raw)
  }
  currentRow = null
  db.exec('COMMIT')
  began = false
  if (newRowIds.length || createdColumnIds.length || createdLinkedRowIds.length) rememberImport({ gridId, newRowIds, createdColumnIds, createdLinkedRowIds, configs: changedConfigs, ...(displayFormatChange ? { displayFormat: displayFormatChange } : {}),
    ...(replacedLinks.length ? { replacedLinks } : {}), ...(setAsideName ? { nameColumn: setAsideName } : {}) })

  for (const colId of new Set([...createdColumnIds, ...updatedConfigColIds])) {
    invalidateColumnCache(colId)
  }

  warnings.push(...dateOrderWarnings)
  for (const [srcIdx, n] of birthAs1900s) {
    warnings.push(`${n} date${n === 1 ? '' : 's'} in "${headers[srcIdx] ?? `Column ${srcIdx + 1}`}" read as 19xx. ${n === 1 ? 'It' : 'They'} had a two-digit year; check ${n === 1 ? 'it' : 'them'} in the list.`)
  }
  for (const [srcIdx, n] of unreadableDates) {
    warnings.push(`${n} value${n === 1 ? '' : 's'} in "${headers[srcIdx] ?? `Column ${srcIdx + 1}`}" didn't look like ${n === 1 ? 'a date' : 'dates'}, so ${n === 1 ? 'it was' : 'they were'} kept as typed; check ${n === 1 ? 'it' : 'them'} in the list.`)
  }

  for (const [srcIdx, { n, firstRow }] of cutCells) {
    warnings.push(`${n} value${n === 1 ? '' : 's'} in "${headers[srcIdx] ?? `Column ${srcIdx + 1}`}" ${n === 1 ? 'was' : 'were'} longer than ${MAX_CELL_VALUE_LENGTH.toLocaleString('en-US')} characters and ${n === 1 ? 'was' : 'were'} cut short${n === 1 ? ` (row ${firstRow})` : `, starting at row ${firstRow}`}.`)
  }
  for (const [srcIdx, n] of unclearChecks) {
    warnings.push(`${n} value${n === 1 ? '' : 's'} in "${headers[srcIdx] ?? `Column ${srcIdx + 1}`}" ${n === 1 ? 'wasn\'t' : 'weren\'t'} clearly yes or no, so ${n === 1 ? 'it was' : 'they were'} left unticked; check ${n === 1 ? 'it' : 'them'} in the list.`)
  }
  for (const [srcIdx, lc] of linkCols) {
    if (lc.unmatched.size === 0) continue
    const names = [...lc.unmatched]
    const shown = names.slice(0, 5).map(n => `"${n}"`).join(', ') + (names.length > 5 ? `, and ${names.length - 5} more` : '')
    warnings.push(`${names.length} name${names.length === 1 ? '' : 's'} in "${headers[srcIdx] ?? lc.label}" didn't match anyone, so ${names.length === 1 ? 'it wasn\'t' : 'they weren\'t'} linked: ${shown}.`)
  }
  for (const [srcIdx, n] of replacedPerColumn) {
    const label = headers[srcIdx] ?? linkCols.get(srcIdx)?.label ?? `Column ${srcIdx + 1}`
    warnings.push(`"${label}" from the file replaced ${n} link${n === 1 ? '' : 's'} that ${n === 1 ? 'was' : 'were'} already there, since that link holds only one. Undo this import puts ${n === 1 ? 'it' : 'them'} back.`)
  }
  // Clear cache after import to free memory
  clearImportCache()

  logger.info('import', 'Import complete', { rowsImported: imported, skipped, warningCount: warnings.length, durationMs: Date.now() - importStart })
  const columnName = (srcIdx: number): string => headers[srcIdx] ?? `Column ${srcIdx + 1}`
  return {
    imported, skipped, warnings, skippedNames, newRowIds,
    createdColumnIds,
    createdLinkedRowIds,
    columns: [...colMap.entries()].map(([sourceIndex, info]) => ({ sourceIndex, id: info.columnId, name: info.name, type: info.type, created: info.created })),
    combinedNames: !!combine,
    flippedColumns: [...flippedCols].map(columnName),
    placeholderDates: [...placeholderDates].map(([srcIdx, p]) => ({ column: columnName(srcIdx), count: p.count, example: p.example })),
    ...(sheetName ? { sheetName } : {}),
    headerRow: cached.detectedHeaderRow,
  }
  } catch (err) {
    logger.error('import', 'Import failed', { error: err instanceof Error ? err.message : String(err), row: currentRow === null ? undefined : currentRow })
    if (began) {
      try {
        if (db.inTransaction) db.exec('ROLLBACK')
      } catch (rollbackErr) {
        logger.warn('import', 'Rollback after failed import', { error: rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr) })
      }
    }
    // The SQLite text is in the log; the person sees which row to check
    if (currentRow !== null && !(err instanceof ImportFileError)) {
      throw new ImportFileError(`Nothing was imported, because row ${currentRow} couldn't be saved. Check that row in the file, then try again.`)
    }
    throw err
  } finally {
    _importInProgress = false
  }
}
