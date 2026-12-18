/**
 * What a cell says, as plain text (audit G-08): one function for copying a
 * cell, exports and printouts, so none of them shows stored values the
 * screen never does (JSON tag lists, link separators, "last done" dates).
 */
import { linkValueText } from './links'
import { formatDue, isUsedUp, type DeadlineResult } from './deadlineEngine'
import { parseNumberCell } from './numbers'
import { toYmd } from './ymd'

export type DateFormat = 'iso' | 'us' | 'eu'

/** A YYYY-MM-DD (or ISO date-time) value in the chosen format; anything else unchanged */
export function formatDateAs(value: string, fmt: DateFormat): string {
  const date = toYmd(value)
  if (!date) return value
  if (fmt === 'iso') return date
  const [y, mo, d] = date.split('-')
  if (fmt === 'us') return `${mo}/${d}/${y}`
  return `${d}/${mo}/${y}`
}

/**
 * One formatter for every money cell: toLocaleString with options builds a new
 * Intl.NumberFormat on each call, which was most of a large CSV export's time
 */
const USD = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** The text of a cell; deadline columns need their worked-out result (see deadlineText) */
export function cellText(columnType: string, raw: string | number | null, opts: { dateFormat?: DateFormat } = {}): string {
  if (raw === null || raw === undefined || raw === '') return ''
  // Counts (file counts, summaries) come from the query as numbers
  const value = String(raw)
  switch (columnType) {
    case 'checkbox': return (value === 'true' || value === '1') ? 'Yes' : 'No'
    case 'date': return formatDateAs(value, opts.dateFormat ?? 'iso')
    case 'currency': {
      const n = parseNumberCell(value)
      return n === null ? value : '$' + USD.format(n)
    }
    case 'tag': {
      try {
        const arr = JSON.parse(value) as unknown
        if (Array.isArray(arr)) return arr.map(String).join(', ')
      } catch { /* plain text */ }
      return value
    }
    case 'link': return linkValueText(value)
    default: return value
  }
}

/** A deadline cell as the table shows it: "Oct 6, 2026 · in 361 days", "Done Oct 2, 2026", "Paused" */
export function deadlineText(res: DeadlineResult | undefined, lastDone: string | null): string {
  if (!res) return ''
  if (res.state === 'done') return `Done${lastDone ? ` ${formatDue(lastDone.slice(0, 10))}` : ''}`
  if (res.state === 'paused') return 'Paused'
  if (!res.due && res.upcoming) return `Next ${formatDue(res.upcoming)}`
  if (!res.due || res.daysUntil === null) return ''
  if (isUsedUp(res)) return res.missing ? res.label ?? 'Missing' : `${res.label ?? 'All used'} · ends ${formatDue(res.due)}`
  const d = res.daysUntil
  const when = d < 0 ? `${-d} day${d === -1 ? '' : 's'} late` : d === 0 ? 'today' : `in ${d} day${d === 1 ? '' : 's'}`
  if (res.missing) return `${res.label ?? 'Missing'} · ${when}`
  return `${res.label ? `${res.label} · ` : ''}${formatDue(res.due)} · ${when}${res.estimated ? ' (estimated)' : ''}`
}
