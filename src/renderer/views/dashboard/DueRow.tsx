import React from 'react'
import { Check } from 'lucide-react'
import type { Priority } from '../../../shared/types'
import { SecondaryButton } from '../../components/ui/Button'
import { resolveAlertColor } from '../../utils/alertColors'

/**
 * Keep the name and the deadline together. Wrap the actions as a group before
 * they squeeze the details, then put the date below the name on narrow panels.
 * The space available varies with the sidebar, selection and the buttons a rule allows.
 */
export function DueRow({ children, selection, actions, date, urgency, urgencyColor, barColor, tint, tooltip }: {
  children: React.ReactNode
  selection?: React.ReactNode
  actions?: React.ReactNode
  date: string
  urgency: string
  urgencyColor: string
  barColor: string
  tint?: string
  tooltip?: string
}): React.ReactElement {
  const alert = tint ? resolveAlertColor(tint) : undefined
  return (
    <div
      role="listitem"
      title={tooltip}
      className={`flex items-center gap-4 px-4 border-b border-slate-100 dark:border-slate-700/50 last:border-0
                  hover:bg-slate-50 dark:hover:bg-slate-700/30 transition-colors ${alert?.className ?? ''}`}
      style={{ minHeight: 52, ...alert?.style }}
    >
      {selection}
      <div className={`w-1 self-stretch rounded-full ${barColor}`} />
      <div className="min-w-0 flex-1 flex flex-wrap items-center gap-x-4 gap-y-2 py-1">
        <div className="@container flex-[1_1_23rem] min-w-0">
          <div className="flex flex-col gap-y-1 @min-[23rem]:flex-row @min-[23rem]:items-center gap-x-4">
            <div className="flex-1 min-w-0 wrap-anywhere text-sm text-slate-600 dark:text-slate-300">
              {children}
            </div>
            <div className="flex flex-wrap gap-x-2 wrap-anywhere @min-[23rem]:block @min-[23rem]:text-right">
              <div className="text-sm text-slate-600 dark:text-slate-300 tabular-nums">{date}</div>
              <div className={`text-sm ${urgencyColor} tabular-nums`}>{urgency}</div>
            </div>
          </div>
        </div>
        {actions}
      </div>
    </div>
  )
}

export function CompleteButton({ label, description, busy, onClick }: {
  label: string
  description: string
  busy: boolean
  onClick: () => void
}): React.ReactElement {
  return (
    <SecondaryButton size="compact" busy={busy} icon={<Check className="w-4 h-4" />}
      aria-label={label} aria-description={description} onClick={onClick}>
      Complete
    </SecondaryButton>
  )
}

export function PriorityMark({ priority }: { priority: Priority }): React.ReactElement {
  const word = priority === 'urgent' ? 'Urgent' : priority === 'high' ? 'High priority' : priority === 'low' ? 'Low priority' : 'Normal priority'
  const important = priority === 'high' || priority === 'urgent'
  return (
    <span title={word}>
      <span aria-hidden="true">{important ? '🔴' : priority === 'normal' ? '🟡' : '⚪'}</span>
      <span className={important ? 'ml-1 font-medium' : 'sr-only'}>{word}</span>
    </span>
  )
}
