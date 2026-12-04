/**
 * How a search box's text is matched, shared by the list's own search
 * (renderer utils/searchMatch.ts: table, board, Ctrl+K's open list) and main's
 * searches of other lists, the Trash and the archive, so they agree on phone
 * numbers and money: a phone number is found by its digits ("5550113" finds
 * "(555) 555-0113"), and an amount however it is written ("1200", "$1,200" and
 * "$1,200.00" all find a balance kept as "1200").
 */
export interface SearchTerms {
  /** The text, trimmed and small, looked for anywhere in what a cell shows */
  text: string
  /** Its digits, when there are at least PHONE_DIGITS_MIN, looked for among a phone number's digits */
  digits: string | null
  /** The amount it names, as a number or money cell stores one ("$1,200.00" → "1200"), when it is one */
  amount: string | null
}

/** Fewer digits than this would find almost every phone number */
export const PHONE_DIGITS_MIN = 3

export function searchTerms(query: string): SearchTerms {
  const text = query.trim().toLowerCase()
  const digits = text.replace(/\D/g, '')
  const cleaned = text.replace(/[$,\s]/g, '')
  const isAmount = cleaned !== '' && Number.isFinite(Number(cleaned))
  return {
    text,
    digits: digits.length >= PHONE_DIGITS_MIN ? digits : null,
    // Without the cents' trailing zeros, as an amount is stored ("1200", "1200.5"), so a stored "1200" holds it
    amount: isAmount ? cleaned.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : null,
  }
}

/** A phone number's digits, the way searchTerms reads them */
export function phoneDigits(value: string): string {
  return value.replace(/\D/g, '')
}

/** The marks a phone number is written with; main takes them out in SQL to compare digits */
const PHONE_MARKS = ['(', ')', '-', ' ', '.', '+', '/']

/** SQL for a stored phone number with its marks taken out, to compare with SearchTerms.digits */
export function phoneDigitsSql(expr: string): string {
  return PHONE_MARKS.reduce((sql, mark) => `replace(${sql}, '${mark}', '')`, expr)
}

/** A LIKE pattern finding `text` anywhere, with %, _ and \ taken literally (ESCAPE '\') */
export function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, c => `\\${c}`)}%`
}
