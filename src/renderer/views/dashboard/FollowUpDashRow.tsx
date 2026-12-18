import React, { useState } from 'react'
import { CalendarClock } from 'lucide-react'
import { CompleteButton, DueRow } from './DueRow'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useVocab } from '../../hooks/useVocab'
import type { FollowUpRow } from './types'
import { completeFollowUp } from './completeFollowUp'
import { classifyDeadline, daysAwayLabel } from '../../../shared/deadlineTiles'
import { TIER_TEXT, TIER_BAR } from '../../utils/dueTiers'
import { shortDate } from '../../../shared/dates'

export function FollowUpDashRow({ followUp, daysUntil, onComplete, onReloadFollowUps }: {
  followUp: FollowUpRow
  daysUntil: number
  onComplete: (id: number) => void
  onReloadFollowUps?: () => Promise<void>
}): React.ReactElement {
  const navigate = useNavigate()
  const { t } = useVocab(followUp.grid_id)
  const name = followUp.client_name || `Unnamed ${t('record')}`
  const [completing, setCompleting] = useState(false)

  // Follow-ups further out than a month keep the this-month color
  const tier = classifyDeadline(daysUntil)
  const near = tier === 'future' ? 'this-month' : tier
  const urgencyLabel = daysAwayLabel(daysUntil)
  const urgencyColor = TIER_TEXT[near]
  const barColor = TIER_BAR[near]

  const dateFormatted = shortDate(new Date(followUp.follow_up_date + 'T00:00:00'))

  async function handleComplete() {
    setCompleting(true)
    try {
      if (await completeFollowUp(followUp, onReloadFollowUps)) onComplete(followUp.id)
      else toast.error("We couldn't complete the follow-up — try again")
    } finally {
      setCompleting(false)
    }
  }

  const preview = followUp.content.slice(0, 80) + (followUp.content.length > 80 ? '…' : '')

  return (
    <DueRow date={dateFormatted} urgency={urgencyLabel} urgencyColor={urgencyColor} barColor={barColor}
      actions={<CompleteButton label="Mark follow-up complete" description={`${name} · ${preview}`} busy={completing} onClick={handleComplete} />}
    >
      <div className="flex flex-wrap items-center gap-x-2">
        <button
          onClick={() => navigate(`/profile/${followUp.row_id}?gridId=${followUp.grid_id}`)}
          className="hit-44 max-w-full font-medium text-slate-800 dark:text-slate-100 hover:underline text-left focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 rounded-lg"
        >{name}</button>
        <span className="inline-flex items-center gap-1 text-sm bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 px-2 rounded-full"><CalendarClock className="w-3.5 h-3.5" aria-hidden="true" />follow-up</span>
      </div>
      <div>{followUp.grid_name} · {preview}</div>
    </DueRow>
  )
}
