import { isWorkedOutType, workedOutText } from '../../../shared/workedOut'
import type { Column, GridRow } from '../../../shared/types'
import { isNotTypedColumnType } from '../../../shared/types'
import { parseDate, looksLikeBirthColumn } from '../../../shared/parseDate'
import { numberInputOk } from '../../../shared/numbers'
import { toYmd } from '../../../shared/ymd'
import { columnOptionLabels } from '../../../shared/stages'
import { cellText, deadlineText } from '../../../shared/cellText'
import { evaluateRuleForRow } from '../../utils/deadlineCalc'
import { computedColumnText, isComputedColumnType } from '../../utils/computedColumns'
import { useGridStore } from '../../stores/gridStore'
import { useAlertStore } from '../../stores/alertStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { wordNow } from '../../utils/vocab'

// ── Clipboard format helper ────────────────────────────────────────────────────

/** What a copied cell holds: the same text as exports (G-08); link cells copy names, not stored ids and separators */
export function formatCellForClipboard(column: Column, value: string | null, row?: GridRow): string {
  // Age and Days-until store nothing; copy what the cell shows (bug sweep S5)
  if (row && isComputedColumnType(column.column_type)) {
    const { columns, hiddenColumns } = useGridStore.getState()
    return computedColumnText(column, row, [...columns, ...hiddenColumns], useAlertStore.getState().rules)
  }
  // A summary or calculation copies what it shows ("$37.50", "Mar 4, 2026")
  if (isWorkedOutType(column.column_type)) return workedOutText(column, value)
  // A deadline cell holds when it was last done; copy when it's due, as the cell (and an export) says
  if (row && column.column_type === 'deadline') {
    let ruleId: unknown
    try { ruleId = (JSON.parse(column.config || '{}') as { alert_rule_id?: unknown }).alert_rule_id } catch { ruleId = undefined }
    const rule = typeof ruleId === 'number' ? useAlertStore.getState().rules.find(r => r.id === ruleId) : undefined
    if (rule) return deadlineText(evaluateRuleForRow(rule, value, row, column.id), value)
  }
  return cellText(column.column_type, value)
}

// ── Paste validation helper ───────────────────────────────────────────────────

export function validateForColumnType(value: string, column: Column): string | null {
  // Deadlines, auto numbers and worked-out columns change through their own actions, never by paste (G-15)
  if (isNotTypedColumnType(column.column_type)) return null
  const trimmed = value.trim()
  if (!trimmed) return trimmed // allow clearing
  switch (column.column_type) {
    case 'date':
      // Stored as YYYY-MM-DD, read the way Import reads dates; "March 3" (no year) is refused (G-14)
      // A birth-date column reads "3/15/40" as 1940, never next decade.
      // 06/10/2026 is 6 October with the DD/MM/YYYY date format, June 10 otherwise
      // Only years 1900–2999 are kept, the same as saving checks (AUDIT-112)
      return toYmd(parseDate(trimmed, useSettingsStore.getState().dateFormat === 'eu' ? 'dmy' : 'mdy', { birth: looksLikeBirthColumn(column.name) }))
    case 'number':
    case 'currency': {
      // Check grouping before removing it. “12,50” is not 1,250.
      return numberInputOk(trimmed) ? trimmed.replace(/[$,\s]/g, '') : null
    }
    case 'checkbox': {
      const lower = trimmed.toLowerCase()
      if (['true', 'yes', '1'].includes(lower)) return 'true'
      if (['false', 'no', '0'].includes(lower)) return 'false'
      return null
    }
    case 'dropdown':
    case 'status': {
      // Status choices are { label, color }; only an existing choice can be pasted (G-14)
      const match = columnOptionLabels(column).find(o => o.toLowerCase() === trimmed.toLowerCase())
      return match ?? null
    }
    default: return trimmed // text, phone, email, url, tag — accept anything
  }
}

/**
 * What a paste into one cell would store, or why it can't (G-14, G-15, G-29).
 * A block copied from a spreadsheet (tabs, or several lines in a one-line
 * column) is refused instead of being stuffed into one cell.
 */
export function checkPaste(text: string, column: Column): { value: string } | { error: string } {
  if (isNotTypedColumnType(column.column_type)) return { error: `"${column.name}" is filled in by Pulse, so it can't be pasted into.` }
  const multiLineOk = column.column_type === 'notes' || column.column_type === 'address'
  let body = text.replace(/\r?\n$/, '')
  // One spreadsheet cell holding a line break (or a tab or quote) arrives quoted:
  // "line 1\nline 2", with any quotes inside doubled. It's one value, not several cells.
  const quoted = /^"((?:[^"]|"")*)"$/.exec(body)
  if (quoted && /[\r\n\t]|""/.test(quoted[1]!)) {
    const inner = quoted[1]!.replace(/""/g, '"')
    body = multiLineOk ? inner : inner.replace(/\s*\r?\n\s*/g, ' ').replace(/\t/g, ' ')
  } else if (body.includes('\t') || (!multiLineOk && /\r?\n/.test(body))) {
    return { error: `That looks like several cells from a spreadsheet. To bring in many ${wordNow('record', { many: true }, column.grid_id)}, use Import.` }
  }
  const value = validateForColumnType(body, column)
  if (value === null) {
    if (column.column_type === 'number' || column.column_type === 'currency') return { error: `"${column.name}" needs a number. Use a period for decimals, like 12.50.` }
    if (column.column_type === 'date') return { error: `"${body.trim()}" isn't a full date. Try a form like 10/6/2026.` }
    if (column.column_type === 'dropdown' || column.column_type === 'status') return { error: `"${body.trim()}" isn't one of the choices in "${column.name}".` }
    return { error: `"${body.trim()}" doesn't fit the "${column.name}" column.` }
  }
  return { value }
}
