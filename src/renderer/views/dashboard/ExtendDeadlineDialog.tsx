import React, { useId, useState } from 'react'
import { Dialog } from '../../components/ui/Dialog'
import { PrimaryButton, SecondaryButton } from '../../components/ui/Button'
import { DateField } from '../../components/ui/DateField'
import { formatDue } from '../../../shared/deadlineEngine'
import { addDays } from '../../../shared/ymd'
import { localDateString } from '../../../shared/dates'
import { useVocab } from '../../hooks/useVocab'

/** "Extend…": a new due date and the reason, which is kept with the record's history (W05 §4). */
export function ExtendDeadlineDialog({ title, currentDue, gridId = null, onSave, onClose }: {
  title: string
  currentDue: string | null
  /** The record's list, for its own words; the workspace's when left out */
  gridId?: number | null
  onSave: (newDue: string, reason: string) => void
  onClose: () => void
}): React.ReactElement {
  const { t } = useVocab(gridId)
  const [date, setDate] = useState('')
  const [reason, setReason] = useState('')
  // A half-typed date keeps Extend off; the box says why (persona study D1)
  const [partial, setPartial] = useState(false)
  const id = useId()
  // An extension moves the date later; an earlier one isn't an extension (D-36)
  const minDate = currentDue ? addDays(currentDue, 1) : undefined
  const baseDate = (() => {
    const today = localDateString()
    return currentDue && currentDue > today ? currentDue : today
  })()
  const tooEarly = !!minDate && /^\d{4}-\d{2}-\d{2}$/.test(date) && date < minDate
  const valid = !partial && /^\d{4}-\d{2}-\d{2}$/.test(date) && reason.trim().length > 0 && !tooEarly

  return (
    <Dialog open onClose={onClose} title={`Extend: ${title}`} size="md"
      footer={<>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton disabled={!valid} onClick={() => onSave(date, reason.trim())}>Extend</PrimaryButton>
      </>}>
      <div className="space-y-4">
        {currentDue && <p className="text-base text-slate-600 dark:text-slate-300">Due now: {formatDue(currentDue)}</p>}
        <div>
          <label htmlFor={id} className="block text-base text-slate-700 dark:text-slate-200">New due date</label>
          <DateField id={id} className="input w-full mt-1" autoFocus value={date} min={minDate}
            onChange={(v, p) => { setDate(v ?? ''); setPartial(p) }}
            aria-invalid={tooEarly || undefined} aria-describedby={tooEarly ? 'extend-too-early' : undefined} />
          <div className="flex flex-wrap gap-2 mt-2" aria-label="Quick extend dates">
            {([['+3 days', 3], ['+1 week', 7], ['+2 weeks', 14], ['+1 month', 30]] as const).map(([lbl, days]) => (
              <SecondaryButton key={lbl} size="compact" onClick={() => { setDate(addDays(baseDate, days)); setPartial(false) }}>
                {lbl}
              </SecondaryButton>
            ))}
          </div>
        </div>
        {tooEarly && <p id="extend-too-early" role="alert" className="text-base text-red-700 dark:text-red-300">Choose a date after {formatDue(currentDue!)}.</p>}
        <div>
          <label className="block text-base text-slate-700 dark:text-slate-200">
            Reason <span className="text-slate-500 dark:text-slate-400">(required — kept with the {t('record')}'s history)</span>
            <textarea className="input w-full mt-1" rows={3} maxLength={500} value={reason} onChange={e => setReason(e.target.value)}
              placeholder="e.g. Rescheduled by phone or waiting on paperwork" />
          </label>
          <div className="flex flex-wrap gap-2 mt-2" aria-label="Quick reasons">
            {(['Rescheduled by phone', 'Left message', 'Waiting on paperwork'] as const).map(chip => (
              <SecondaryButton key={chip} size="compact" onClick={() => setReason(chip)}>
                {chip}
              </SecondaryButton>
            ))}
          </div>
        </div>
        {/* What the row does next: it stops showing as late (UX D-22) */}
        <p className="text-base text-slate-600 dark:text-slate-300">Until the new date this deadline counts as on time. You can remove the extension later.</p>
      </div>
    </Dialog>
  )
}
