/**
 * A grouped report as horizontal bars: one line per group, bar length is the
 * number. One color (length carries the value), labels and values in text
 * colors, a tooltip per bar. The full builder has an accessible table below.
 * On a card, the labels and amounts are the only account of each group.
 */
import React from 'react'
import { formatReportCell, type ReportColumn, type ReportResult } from '../../../shared/reports'

/** The numbers a chart can draw; money first, since a total is usually the point */
export function chartValues(result: ReportResult): ReportColumn[] {
  const nums = result.columns.filter(c => /^v\d+$/.test(c.key) && (c.kind === 'number' || c.kind === 'currency'))
  return [...nums.filter(c => c.kind === 'currency'), ...nums.filter(c => c.kind !== 'currency')]
}

export function ReportChart({ result, valueKey, maxBars }: {
  result: ReportResult
  /** Which value to draw (defaults to the first number) */
  valueKey?: string
  /** Show only the first bars (dashboard cards) */
  maxBars?: number
}): React.ReactElement | null {
  const group = result.columns[0]
  const value = result.columns.find(c => c.key === valueKey) ?? chartValues(result)[0]
  if (!group || !value) return null
  // Months, weeks…: the latest are the ones worth a glance
  const latest = !!group.bucket
  const rows = !maxBars ? result.rows : latest ? result.rows.slice(-maxBars) : result.rows.slice(0, maxBars)
  const hidden = result.rows.length - rows.length
  const nums = rows.map(row => {
    const n = row[value.key]
    return typeof n === 'number' && Number.isFinite(n) ? n : 0
  })
  const low = Math.min(...nums, 0)
  const range = Math.max(...nums, 0) - low
  const zero = range ? -low / range * 100 : 0
  return (
    <span aria-hidden={maxBars ? undefined : true} className="block space-y-[2px]">
      <span className="block text-base text-slate-600 dark:text-slate-300 pb-1">{value.label}</span>
      {rows.map((r, i) => {
        const label = formatReportCell(r[group.key] ?? null, group.kind, group.bucket)
        const shown = formatReportCell(r[value.key] ?? null, value.kind)
        const pct = range ? nums[i]! / range * 100 : 0
        return (
          <span key={i} className="flex items-center gap-2 rounded-sm hover:bg-slate-50 dark:hover:bg-slate-800/60" title={`${label}: ${shown}`} style={{ minHeight: 30 }}>
            <span className="min-w-0 basis-1/3 truncate text-base text-slate-700 dark:text-slate-200">{label}</span>
            <span className="relative flex-1 min-w-0 h-5 overflow-hidden" aria-hidden="true">
              {pct !== 0 && <span className="absolute inset-y-0 rounded-sm bg-blue-600 dark:bg-blue-400"
                style={{ left: `${zero + Math.min(0, pct)}%`, width: `${Math.abs(pct)}%` }} />}
              {low < 0 && <span className="absolute inset-y-0 border-l border-slate-700 dark:border-slate-200" style={{ left: `min(${zero}%, calc(100% - 1px))` }} />}
            </span>
            <span className="min-w-0 basis-1/3 text-right tabular-nums text-base text-slate-800 dark:text-slate-100 [overflow-wrap:anywhere]">{shown}</span>
          </span>
        )
      })}
      {hidden > 0 && <span className="block text-base text-slate-600 dark:text-slate-300 pt-1">and {hidden} {latest ? 'earlier' : 'more'}…</span>}
    </span>
  )
}
