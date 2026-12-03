/**
 * Calendar-date helpers shared by main and renderer.
 *
 * Deadlines, due dates, and follow-ups are local calendar dates (YYYY-MM-DD).
 * Never derive one with `toISOString().slice(0, 10)`: that converts to UTC, so
 * "today" flips to tomorrow in US evenings and dates shift a day early east of UTC.
 */

/** Local calendar date of `d` as YYYY-MM-DD. */
export function localDateString(d: Date = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Local calendar date `days` from today (negative for the past). */
export function localDateFromToday(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return localDateString(d)
}

// Built from the date's own local parts: toLocaleDateString with options makes a new Intl
// formatter on every call (costly for every deadline cell the list draws, UX pass Q9b), and a
// formatter cached once keeps the time zone it was made in, so a changed zone would shift days
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/** "Oct 14, 2026": the fixed US-English short date the app's labels use */
export function shortDate(d: Date): string {
  if (isNaN(d.getTime())) return String(d)
  return `${SHORT_MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`
}

/**
 * A 'YYYY-MM-DD' calendar date as a local Date (never shifted by UTC); a value
 * that isn't one gives an Invalid Date. (ymdToDate in ymd.ts is the deadline
 * engine's reader, which also keeps years below 100.)
 */
export function ymdLocalDate(ymd: string): Date {
  const [y = NaN, m = NaN, d = NaN] = ymd.split('-').map(Number)
  return new Date(y, m - 1, d)
}

/** A 'YYYY-MM-DD' calendar date as "Oct 14, 2026" */
export function shortYmd(ymd: string): string {
  return shortDate(ymdLocalDate(ymd))
}

/**
 * Parse a SQLite `datetime('now')` timestamp ("YYYY-MM-DD HH:MM:SS", stored in UTC
 * with no zone suffix) into a Date. `new Date()` alone would read it as local time
 * and shift it by the UTC offset. ISO strings that already carry a zone pass through.
 */
export function parseDbTimestamp(value: string): Date {
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(value)) {
    return new Date(value.replace(' ', 'T') + 'Z')
  }
  return new Date(value)
}

/** Whole years from a date of birth to today, or null when it can't be read or is in the future */
export function ageInYears(dobValue: string, today: Date = new Date()): number | null {
  const dob = new Date(dobValue.includes('T') ? dobValue : `${dobValue}T00:00:00`)
  if (isNaN(dob.getTime())) return null
  let age = today.getFullYear() - dob.getFullYear()
  const m = today.getMonth() - dob.getMonth()
  if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) age--
  return age < 0 ? null : age
}

// ── The workspace's own year ("Our year starts in", settings `year_start`) ────

/** Settings key: the month the workspace's year starts in, '1' (January) to '12'; absent means January */
export const YEAR_START_KEY = 'year_start'

/** The month a year starts in, 1–12, from a stored or typed value; anything else is January */
export function yearStartMonth(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{1,2}$/.test(raw.trim()) ? Number(raw.trim()) : NaN
  return Number.isInteger(n) && n >= 1 && n <= 12 ? n : 1
}

/** 'YYYY-MM-DD' of a local calendar day; months and days past the end roll over (month 13 is next January, day 0 the last of the month before) */
const ymdOf = (y: number, m: number, d: number): string => localDateString(new Date(y, m - 1, d))

/**
 * Which of the workspace's years a calendar month (1–12) of a year is in,
 * named by the calendar year it starts in: with a July start, March 2027 is
 * in the year that starts in 2026. With January it's the calendar year.
 */
export function ourYearOf(y: number, m: number, start: number): number {
  return m >= start ? y : y - 1
}

/** The quarter (1–4) of the workspace's year a calendar month is in, and that year */
export function ourQuarterOf(y: number, m: number, start: number): { year: number; quarter: 1 | 2 | 3 | 4 } {
  const into = (m - start + 12) % 12
  return { year: ourYearOf(y, m, start), quarter: (Math.floor(into / 3) + 1) as 1 | 2 | 3 | 4 }
}

/**
 * The first and last day ('YYYY-MM-DD') of the workspace's year `shift`
 * years from the one holding `today` ('YYYY-MM-DD'): 0 this year, -1 last
 * year. The one place a year's edges are worked out (reports' ranges and
 * groups, summaries' "this year").
 */
export function ourYearBounds(today: string, start: number, shift = 0): { from: string; to: string } {
  const [y = 1970, m = 1] = today.split('-').map(Number)
  const first = ourYearOf(y, m, start) + shift
  return { from: ymdOf(first, start, 1), to: ymdOf(first + 1, start, 0) }
}

/** The first and last day of the quarter of the workspace's year holding `today` */
export function ourQuarterBounds(today: string, start: number): { from: string; to: string } {
  const [y = 1970, m = 1] = today.split('-').map(Number)
  const { year, quarter } = ourQuarterOf(y, m, start)
  const firstMonth = start + (quarter - 1) * 3
  return { from: ymdOf(year, firstMonth, 1), to: ymdOf(year, firstMonth + 3, 0) }
}

/** "Jul 2026 – Jun 2027" for the year that starts in July 2026; with January, "2026" */
export function ourYearLabel(startYear: number, start: number): string {
  if (start === 1) return String(startYear)
  const end = ymdLocalDate(ymdOf(startYear + 1, start, 0))
  return `${SHORT_MONTHS[start - 1]} ${startYear} – ${SHORT_MONTHS[end.getMonth()]} ${end.getFullYear()}`
}

/** "Q1 (Jul – Sep 2026)" for the first quarter of the year that starts in July 2026 */
export function ourQuarterLabel(startYear: number, quarter: number, start: number): string {
  const first = ymdLocalDate(ymdOf(startYear, start + (quarter - 1) * 3, 1))
  const last = ymdLocalDate(ymdOf(startYear, start + (quarter - 1) * 3 + 3, 0))
  const a = SHORT_MONTHS[first.getMonth()], b = SHORT_MONTHS[last.getMonth()]
  return first.getFullYear() === last.getFullYear()
    ? `Q${quarter} (${a} – ${b} ${last.getFullYear()})`
    : `Q${quarter} (${a} ${first.getFullYear()} – ${b} ${last.getFullYear()})`
}

/** A month's full name (1 = January), for "Year, starting in July" */
export function monthName(m: number): string {
  return ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m - 1] ?? 'January'
}
