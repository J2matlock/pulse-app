import React, { useState } from 'react'
import { ClipboardList } from 'lucide-react'
import type { CaseloadTask } from '../../../shared/types'
import { useTaskStore } from '../../stores/taskStore'
import { classifyDeadline, daysAwayLabel } from '../../../shared/deadlineTiles'
import { TIER_TEXT, TIER_BAR } from '../../utils/dueTiers'
import { CompleteButton, DueRow, PriorityMark } from './DueRow'
import { shortYmd } from '../../../shared/dates'

export function TaskRow({
  task,
  daysUntil,
  onComplete,
  onRestore,
}: {
  task: CaseloadTask
  daysUntil: number
  onComplete: (id: number) => void
  onRestore?: (task: CaseloadTask) => void
}): React.ReactElement {
  const [completing, setCompleting] = useState(false)

  const tier = classifyDeadline(daysUntil)
  const urgencyLabel = daysAwayLabel(daysUntil)
  const urgencyColor = TIER_TEXT[tier]
  const barColor = tier === 'future' ? 'bg-slate-200 dark:bg-slate-600' : TIER_BAR[tier]

  const dueDateFormatted = task.due_date
    ? shortYmd(task.due_date!)
    : '—'

  async function handleComplete() {
    setCompleting(true)
    try {
      // completeTask pushes the one undo step (with its toast); undo reopens the
      // task through TASK_UNCOMPLETE, due date and all
      const done = await useTaskStore.getState().completeTask(task.id, {
        task, toast: true,
        onUndo: () => onRestore?.(task),
        onRedo: () => onComplete(task.id),
      })
      if (done) onComplete(task.id)
    } finally {
      setCompleting(false)
    }
  }

  return (
    <DueRow date={dueDateFormatted} urgency={urgencyLabel} urgencyColor={urgencyColor} barColor={barColor}
      actions={<CompleteButton label="Mark complete" description={task.title} busy={completing} onClick={handleComplete} />}
    >
      <div className="flex flex-wrap items-center gap-x-2">
        <PriorityMark priority={task.priority} />
        <span className="font-medium text-slate-800 dark:text-slate-100">{task.title}</span>
        <span className="inline-flex items-center gap-1 text-sm bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 px-2 rounded-full"><ClipboardList className="w-3.5 h-3.5" aria-hidden="true" />task</span>
      </div>
      {task.category && <div>{task.category}</div>}
    </DueRow>
  )
}
