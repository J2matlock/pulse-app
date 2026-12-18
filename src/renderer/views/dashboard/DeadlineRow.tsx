import React from 'react'
import { useNavigate } from 'react-router-dom'
import { computeEffectiveDeadline, formatDeadlineTooltip } from '../../utils/deadlineCalc'
import { classifyDeadline, daysAwayLabel, daysOverdueLabel } from '../../../shared/deadlineTiles'
import { TIER_TEXT } from '../../utils/dueTiers'
import { DueRow } from './DueRow'
import type { ExtendedDeadlineInfo } from './types'
import { ymdToDate, isUsedUp } from '../../../shared/deadlineEngine'
import { shortDate } from '../../../shared/dates'
import { deadlineTraits } from './useDeadlineActions'
import { DeadlineCardContent } from '../../components/deadlines/DeadlineCardContent'

export function DeadlineRow({ deadline, onMarkDone, onUndoneMarkDone, selected, onToggleSelect }: {
  deadline: ExtendedDeadlineInfo
  onMarkDone?: (rowId: number, columnId: number) => void
  onUndoneMarkDone?: () => Promise<void>
  /** Bulk selection (dashboard): checkbox shown when onToggleSelect is given */
  selected?: boolean
  onToggleSelect?: () => void
}): React.ReactElement {
  const navigate = useNavigate()
  const { daysUntil, threshold, clientName, columnName, gridName, dateValue, rowId, gridId } = deadline
  // What's due ("Appeal window"); Done fills in the column ("Appeal filed") (R6)
  const title = deadline.title ?? columnName
  const { ruleKind, ruleInterval, recurring } = deadlineTraits(deadline)
  const usedUp = isUsedUp({ state: deadline.state, daysUntil })
  const bucket = usedUp ? 'overdue' : classifyDeadline(daysUntil)

  // A used-up quota is late whatever its end date: its label, or "N days overdue"
  const urgencyLabel =
    usedUp ? deadline.label || daysOverdueLabel(daysUntil) :
    daysAwayLabel(daysUntil)

  // Deadlines further out than a month keep the this-month text color
  const urgencyColor = TIER_TEXT[bucket === 'future' ? 'this-month' : bucket]

  const storedDateFormatted = (() => {
    try {
      const d = new Date(dateValue.includes('T') ? dateValue : `${dateValue}T00:00:00`)
      return shortDate(d)
    } catch { return dateValue }
  })()

  const deadlineFormatted = (() => {
    if (deadline.due) return shortDate(ymdToDate(deadline.due))
    if (!recurring) return storedDateFormatted
    try {
      // Calendar-day math (setDate) — adding raw milliseconds drifts across DST changes
      const eff = computeEffectiveDeadline(dateValue, ruleInterval)
      if (!eff) return storedDateFormatted
      return shortDate(eff)
    } catch { return storedDateFormatted }
  })()

  // The engine's own words, for every kind: they include a working-day move and an extension
  const engineWords = deadline.detail || formatDeadlineTooltip(dateValue, ruleInterval, daysUntil)
  const tooltip = title !== columnName ? `${engineWords}\nWhen it's done, the date goes in ${columnName}.` : engineWords

  const barColor = bucket === 'overdue' || bucket === 'today' ? 'bg-red-500' :
    bucket === 'this-week' ? 'bg-orange-400' :
    bucket === 'this-month' ? 'bg-yellow-400' : 'bg-slate-200 dark:bg-slate-600'

  return (
    <DueRow date={deadlineFormatted} urgency={urgencyLabel} urgencyColor={urgencyColor}
      barColor={barColor} tint={threshold?.bgClass} tooltip={tooltip}
      selection={onToggleSelect && (
        <label className="flex shrink-0 items-center justify-center size-[44px] -mx-3 cursor-pointer">
          <input
            type="checkbox"
            checked={!!selected}
            onChange={onToggleSelect}
            aria-label={`Select ${title} for ${clientName}`}
            className="w-5 h-5 rounded-sm border-slate-400 dark:border-slate-500 text-blue-600 focus:ring-3 focus:ring-blue-500 cursor-pointer"
          />
        </label>
      )}
      actions={onMarkDone && <DeadlineCardContent info={deadline} where="dashboard" layout="row" onDone={onMarkDone} onChanged={onUndoneMarkDone} />}
    >
      <div>
        <button
          onClick={() => navigate(`/profile/${rowId}?gridId=${gridId}`)}
          className="hit-44 max-w-full font-medium text-slate-800 dark:text-slate-100 hover:underline text-left focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 rounded-lg"
        >{clientName}</button>
        {' · '}<span>{title}</span>
      </div>
      <div>
        {gridName}
        {recurring && <span> · last done {storedDateFormatted}</span>}
        {/* Show the full step here, leaving the Done button the same width in every row. */}
        {ruleKind !== 'interval' && deadline.label && !usedUp && <span> · {deadline.label}</span>}
      </div>
    </DueRow>
  )
}
