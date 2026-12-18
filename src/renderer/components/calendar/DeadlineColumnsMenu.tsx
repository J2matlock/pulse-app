/**
 * "Which deadlines…" beside the Calendar's Deadlines chip: every deadline
 * column, grouped by list, each with a checkbox. Unticked columns are left
 * off the Calendar (the setting holds the hidden ones, so new columns show).
 */
import React, { useEffect, useRef, useState } from 'react'
import { ChevronDown, CalendarDays } from 'lucide-react'
import { IPC } from '../../../shared/ipc-channels'
import type { AlertRuleUse } from '../../../shared/types'
import { safeInvoke } from '../../utils/safeInvoke'
import { createPortal } from 'react-dom'
import { Dialog } from '../ui/Dialog'
import { PrimaryButton, SecondaryButton } from '../ui/Button'
import { EmptyState } from '../shared/EmptyState'

export interface DeadlineColumnsMenuProps {
  hidden: Set<number>
  /** The Deadlines layer is off: the button stays, greyed, so the choice isn't lost (UX D-09) */
  disabled?: boolean
  onChange: (hidden: Set<number>) => void
}

export function DeadlineColumnsMenu({ hidden, disabled = false, onChange }: DeadlineColumnsMenuProps): React.ReactElement {
  const [open, setOpen] = useState(false)
  const [columns, setColumns] = useState<AlertRuleUse[] | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const close = () => { setOpen(false); buttonRef.current?.focus() }

  useEffect(() => {
    if (!open) return
    let live = true
    void safeInvoke(IPC.ALERT_RULE_USAGE).then(r => { if (live) setColumns(r.ok ? r.data : []) })
    return () => { live = false }
  }, [open])

  const groups = new Map<number, { name: string; columns: AlertRuleUse[] }>()
  for (const c of columns ?? []) {
    const g = groups.get(c.grid_id) ?? { name: c.grid_name, columns: [] }
    g.columns.push(c)
    groups.set(c.grid_id, g)
  }
  const shownCount = (columns ?? []).filter(c => !hidden.has(c.column_id)).length

  function toggle(columnId: number) {
    const next = new Set(hidden)
    if (next.has(columnId)) next.delete(columnId); else next.add(columnId)
    onChange(next)
  }
  function setAll(show: boolean) {
    const next = new Set(hidden)
    for (const c of columns ?? []) { if (show) next.delete(c.column_id); else next.add(c.column_id) }
    onChange(next)
  }

  return (
    <div className="relative">
      <button ref={buttonRef} type="button" aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => setOpen(o => !o)}
        title={disabled ? 'Turn on "Deadlines" to choose which show' : undefined}
        className="hit-44 px-3 rounded-full border text-sm border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center gap-1 focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent" style={{ minHeight: 32 }}>
        Which deadlines{hidden.size > 0 ? ` (${hidden.size} hidden)` : ''}…<ChevronDown className="w-4 h-4" aria-hidden="true" />
      </button>
      {open && createPortal(
        <Dialog open onClose={close} title="Deadlines on the Calendar"
          footer={<>
            {!!columns?.length && <>
              <SecondaryButton onClick={() => setAll(true)}>Show all</SecondaryButton>
              <SecondaryButton onClick={() => setAll(false)}>Hide all</SecondaryButton>
            </>}
            <PrimaryButton className="ml-auto" onClick={close}>Done</PrimaryButton>
          </>}>
          {columns === null ? (
            <p className="text-base text-slate-600 dark:text-slate-300">Loading…</p>
          ) : columns.length === 0 ? (
            <EmptyState size="panel" heading="p" icon={<CalendarDays />} title="No columns have deadline rules yet"
              description={'Give a date column one (its ⋯ menu, "Deadline rule…") and its dates show on the Calendar.'} />
          ) : (
            <>
              <p className="text-sm text-slate-600 dark:text-slate-300">{shownCount} of {columns.length} shown. New deadline columns show until you turn them off.</p>
              {[...groups.entries()].map(([gridId, g]) => (
                <fieldset key={gridId} className="min-w-0 [overflow-wrap:anywhere] space-y-0.5">
                  {groups.size > 1 && <legend className="text-sm font-semibold text-slate-600 dark:text-slate-300 mb-1">{g.name}</legend>}
                  {g.columns.map(c => (
                    <label key={c.column_id} className="flex items-center gap-3 px-1 rounded-md text-base text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer" style={{ minHeight: 44 }}>
                      <input type="checkbox" className="w-5 h-5" checked={!hidden.has(c.column_id)} onChange={() => toggle(c.column_id)}
                        aria-label={groups.size > 1 ? `${c.column_name} (${g.name})` : c.column_name} />
                      <span className="flex-1">{c.column_name}{c.hidden && <span className="text-sm text-slate-500 dark:text-slate-400"> (hidden in the list)</span>}</span>
                    </label>
                  ))}
                </fieldset>
              ))}
            </>
          )}
        </Dialog>, document.body
      )}
    </div>
  )
}
