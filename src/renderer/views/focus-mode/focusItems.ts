import type { AlertThreshold } from '../../../shared/types'
import { toRuleInterval } from '../../../shared/ruleInterval'
import { ymdToDate, isUsedUp } from '../../../shared/deadlineEngine'
import { getMatchingThreshold } from '../../utils/deadlineCalc'
import { wordNow } from '../../utils/vocab'
import type { RawDeadlineRow, FocusItem } from './types'

/**
 * What Focus mode covers ("what needs your attention today"): anything late or
 * due today, and a deadline whose warning color has started. Tasks, follow-ups
 * and checklist items with a date count once that date has come; an urgent
 * checklist item with no date counts straight away. Nothing is cut off here:
 * each section shows FOCUS_SHOWN at first with "Show all N", so the count is
 * the real one and "all caught up" means nothing is left.
 */
export const FOCUS_SHOWN = 20

/** Whole days from `today` to a 'YYYY-MM-DD' date (negative once it has passed), on the calendar, not by hours */
export function daysFromToday(ymd: string, today: string): number {
  const utc = (d: string) => { const [y, m, day] = d.slice(0, 10).split('-').map(Number); return Date.UTC(y!, m! - 1, day!) }
  return Math.round((utc(ymd) - utc(today)) / 86_400_000)
}

/** A dated task, follow-up or checklist item is Focus mode's once its day has come */
export function dueByToday(daysUntil: number): boolean {
  return daysUntil <= 0
}

/** An urgent checklist item is Focus mode's when it has no date, or its date has come */
export function urgentItemDue(dueDate: string | null | undefined, today: string): boolean {
  return !dueDate || dueByToday(daysFromToday(dueDate, today))
}

/**
 * Focus Mode's deadline list, straight from the engine's results (main works
 * out `due` and `daysUntil` for every kind of rule, with extensions and days
 * off). Shows what's late or due today, and anything a color threshold has
 * reached; all of them, soonest first as main sends them.
 */
export function focusDeadlineItems(rows: RawDeadlineRow[]): FocusItem[] {
  return rows
    .flatMap(r => {
      if (!r.due || r.daysUntil === null || r.daysUntil === undefined) return []
      let thresholds: AlertThreshold[] = []
      try { thresholds = r.alert_thresholds ? JSON.parse(r.alert_thresholds) as AlertThreshold[] : [] } catch { /* ignore malformed */ }
      // A used-up quota is late even though its date hasn't come (A21a-06)
      const usedUp = isUsedUp({ state: r.state, daysUntil: r.daysUntil })
      return [{ r, due: r.due, daysUntil: r.daysUntil, thresholds, usedUp }]
    })
    .filter(x => x.usedUp || x.daysUntil <= 0 || (x.thresholds.length > 0 && getMatchingThreshold(x.daysUntil, x.thresholds) !== undefined))
    .map(({ r, due, daysUntil, usedUp }) => {
      let checklistTemplateId: number | null = null
      try { checklistTemplateId = (JSON.parse(r.column_config || '{}') as { done_checklist_id?: number }).done_checklist_id ?? null } catch { /* none */ }
      return {
        id: `${r.row_id}-${r.column_id}`,
        rowId: r.row_id,
        gridId: r.grid_id,
        columnId: r.column_id,
        clientName: r.client_name ?? `Unknown ${wordNow('record', {}, r.grid_id)}`,
        label: r.label && !usedUp ? `${r.column_name}: ${r.label}` : r.column_name,
        columnName: r.column_name,
        subLabel: r.grid_name,
        urgency: usedUp || daysUntil < 0 ? 'overdue' as const : daysUntil === 0 ? 'today' as const : 'upcoming' as const,
        ...(usedUp ? { usedUpLabel: r.label || 'Used up' } : {}),
        type: 'client' as const,
        daysUntil,
        dueDateStr: ymdToDate(due).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }),
        dateValue: r.date_value,
        ruleKind: r.rule_kind ?? 'interval',
        interval: toRuleInterval(r),
        step: r.step,
        checklistTemplateId,
        meter: r.meter,
        dueYmd: due,
        ...(r.worked_out ? { workedOut: true } : {}),
      }
    })
}
