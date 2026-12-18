import React, { useState } from 'react'
import { ListChecks } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useVocab } from '../../hooks/useVocab'
import type { ChecklistDueItem } from '../../../shared/types'
import { tickChecklistItem } from '../../utils/checklistTick'
import { classifyDeadline, daysAwayLabel } from '../../../shared/deadlineTiles'
import { TIER_TEXT, TIER_BAR } from '../../utils/dueTiers'
import { CompleteButton, DueRow, PriorityMark } from './DueRow'
import { shortYmd } from '../../../shared/dates'

export function ChecklistDueRow({
  item,
  daysUntil,
  onComplete,
  onRestore,
}: {
  item: ChecklistDueItem
  daysUntil: number
  onComplete: (id: number) => void
  onRestore?: (item: ChecklistDueItem) => void
}): React.ReactElement {
  const [completing, setCompleting] = useState(false)
  const navigate = useNavigate()
  const { t } = useVocab(item.grid_id)
  const name = item.client_name || `Unnamed ${t('record')}`

  const tier = classifyDeadline(daysUntil)
  const urgencyLabel = daysAwayLabel(daysUntil)
  const urgencyColor = TIER_TEXT[tier]
  const barColor = tier === 'future' ? 'bg-slate-200 dark:bg-slate-600' : TIER_BAR[tier]

  const dueDateFormatted = shortYmd(item.due_date!)

  async function handleComplete() {
    setCompleting(true)
    try {
      // A repeating item stays open with its next due date, so it's shown at that
      // date instead of dropping off until the next visit (bug sweep S2)
      const repeat = { nextDue: null as string | null }
      const showAt = (due: string) => { onComplete(item.id); onRestore?.({ ...item, due_date: due }) }
      const done = await tickChecklistItem(item, {
        onUndo: () => { if (repeat.nextDue && item.due_date) showAt(item.due_date); else onRestore?.(item) },
        onRedo: () => { if (repeat.nextDue) showAt(repeat.nextDue); else onComplete(item.id) },
        onRepeat: next => { repeat.nextDue = next },
      })
      if (done) {
        if (repeat.nextDue) showAt(repeat.nextDue)
        else onComplete(item.id)
      }
    } catch { /* ignore */ } finally {
      setCompleting(false)
    }
  }

  return (
    <DueRow date={dueDateFormatted} urgency={urgencyLabel} urgencyColor={urgencyColor} barColor={barColor}
      actions={<CompleteButton label="Mark complete" description={`${item.title} for ${name}`} busy={completing} onClick={handleComplete} />}
    >
      <div className="flex flex-wrap items-center gap-x-2">
        <PriorityMark priority={item.priority} />
        <span className="font-medium text-slate-800 dark:text-slate-100">{item.title}</span>
        <span className="inline-flex items-center gap-1 text-sm bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 px-2 rounded-full"><ListChecks className="w-3.5 h-3.5" aria-hidden="true" />checklist</span>
      </div>
      <div>
        <button
          onClick={() => navigate(`/profile/${item.row_id}?gridId=${item.grid_id}`)}
          className="hit-44 max-w-full text-left hover:underline focus-visible:ring-3 focus-visible:ring-blue-500 rounded-lg"
        >{name}</button>
        {' · '}{item.grid_name}
      </div>
    </DueRow>
  )
}
