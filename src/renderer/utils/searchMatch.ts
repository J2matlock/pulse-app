/**
 * What the search box looks in (audit G-25), shared by the table, the board
 * and Find & Replace so they agree: every column that holds text. Phone
 * numbers match on their digits, so "555-0113" finds "(555) 555-0113".
 */
import type { Column, GridRow } from '../../shared/types'
import { linkValueText } from '../../shared/links'
import { cellText } from '../../shared/cellText'
import { phoneDigits, searchTerms, type SearchTerms } from '../../shared/searchTerms'

export const SEARCHABLE_TYPES = new Set<string>([
  'text', 'number', 'dropdown', 'phone', 'email', 'url', 'notes', 'status', 'address', 'currency', 'tag', 'auto_number', 'link',
])

/** "$1,200.50" as 1200.5, the way paste and filters read an amount; null when it isn't one */
function amountOf(text: string): number | null {
  const cleaned = text.replace(/[$,\s]/g, '')
  if (cleaned === '') return null
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : null
}

/** Whether a number or money cell holds the amount typed ("$1,200.00" finds 1200), for Find */
export function sameAmount(cell: string, query: string): boolean {
  const a = amountOf(cell), b = amountOf(query)
  return a !== null && b !== null && a === b
}

const AMOUNT_TYPES = new Set(['number', 'currency'])

/** A cell as the list shows it: a link by its records' names, never their ids */
export function shownCellText(col: Pick<Column, 'column_type'>, raw: string): string {
  return col.column_type === 'link' ? linkValueText(raw) : cellText(col.column_type, raw)
}

/**
 * Whether one cell holds the search (src/shared/searchTerms.ts, which main's searches follow too):
 * what it shows, a phone number's digits, or the amount a number or money cell keeps
 */
export function cellMatchesSearch(col: Pick<Column, 'column_type'>, raw: string, shown: string, terms: SearchTerms): boolean {
  if (col.column_type === 'phone' && terms.digits && phoneDigits(raw).includes(terms.digits)) return true
  if (shown.toLowerCase().includes(terms.text)) return true
  // Money shows as "$1,200.00" but is kept as 1200: "1200", "$1,200" and "$1,200.00" all find it
  return AMOUNT_TYPES.has(col.column_type) && terms.amount !== null && raw.includes(terms.amount)
}

export function rowMatchesSearch(row: GridRow, columns: Column[], query: string, rowTagsMap?: Map<number, string[]>): boolean {
  const terms = searchTerms(query)
  if (!terms.text) return true
  for (const col of columns) {
    if (!col.is_name_column && !SEARCHABLE_TYPES.has(col.column_type)) continue
    const raw = row[`col_${col.id}` as keyof GridRow] as string | null | undefined
    if (raw == null || raw === '') continue
    if (cellMatchesSearch(col, raw, shownCellText(col, raw), terms)) return true
  }
  return (rowTagsMap?.get(row.row_id) ?? []).some(t => t.toLowerCase().includes(terms.text))
}
