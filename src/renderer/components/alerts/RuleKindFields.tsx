/**
 * Rule editor v2 (W05 §6): "How is this deadline worked out?" cards, the
 * fields for each kind, "Only when…", and a live preview on a real record.
 */
import { actsAs } from '../../../shared/workedOut'
import React, { useId, useMemo, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import type { Column, GridRow, ParsedAlertRule } from '../../../shared/types'
import { RULE_KINDS, INTERVAL_UNITS, CONDITION_OPS, NUMBER_OPS, type RuleKind, type IntervalUnit, type ConditionOp } from '../../../shared/deadlineEngine'
import { evaluateRuleForRow } from '../../utils/deadlineCalc'
import { getClientName } from '../../utils/clientName'
import { useActivityTypes } from '../../hooks/useActivityTypes'
import { useVocab } from '../../hooks/useVocab'
import { draftToConfig, draftToCondition, offersEmptyMissing, type RuleDraft, type Anchor, type OffsetUnit } from './ruleDraft'

/** Examples carry {word} tokens so they read in the workspace's own words (E-30) */
const KIND_CARD_TEXT = {
  interval: { title: 'After the date in this column', example: 'Every 30 days, 6 months, 1 year' },
  relative: { title: 'From another date', example: '45 days after Referral date · 60 days before Lease end' },
  calendar: { title: 'On fixed dates', example: 'Every Mar 31 · quarterly on the 15th' },
  meter: { title: 'By usage', example: 'Every 5,000 miles or 6 months, whichever is first' },
  quota: { title: 'A limited number of {activity:many}', example: '12 {activity:many} until the authorization ends' },
  sequence: { title: 'A series of steps', example: '30-day review, 90-day review, then every year' },
  missing: { title: 'Due while this is empty', example: 'Late until it is entered · until one is linked' },
} satisfies Record<RuleKind, { title: string; example: string }>

/** One card per rule kind, in RULE_KINDS order */
export const KIND_CARDS: Array<{ kind: RuleKind; title: string; example: string }> = RULE_KINDS.map(kind => ({ kind, ...KIND_CARD_TEXT[kind] }))

/**
 * Why a kind can't be used with these columns (null when it can), so the card
 * is greyed out with the reason instead of leading to "add a column first" (E-30).
 */
export function kindUnavailable(columns: Column[]): Record<RuleKind, string | null> {
  const dates = columns.filter(c => c.column_type === 'date').length
  const numbers = columns.filter(c => c.column_type === 'number' || c.column_type === 'currency').length
  return {
    interval: null,
    relative: null,
    calendar: null,
    meter: numbers < 2 ? 'Needs two number columns in this {list}: the current reading and the reading at the last service.' : null,
    quota: dates === 0 ? 'Needs a start and an end date column in this {list}.' : null,
    sequence: null,
    missing: null,
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const UNIT_LABELS: Record<OffsetUnit, string> = { days: 'days', months: 'months', businessDays: 'working days' }

const label = 'block text-base font-medium text-slate-700 dark:text-slate-300 mb-1'
const hint = 'text-sm text-slate-500 dark:text-slate-400'

type Set = (patch: Partial<RuleDraft>) => void

export function KindCards({ value, onChange, disabled, columns }: {
  value: RuleKind; onChange: (k: RuleKind) => void; disabled: boolean
  /** The list's columns; kinds they can't support are greyed out with the reason (the chosen kind stays usable) */
  columns?: Column[]
}): React.ReactElement {
  const { f } = useVocab(null)
  const unavailable = columns ? kindUnavailable(columns) : null
  return (
    <div role="radiogroup" aria-label="How is this deadline worked out?" className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      {KIND_CARDS.map(c => {
        const reason = value === c.kind ? null : unavailable?.[c.kind] ?? null
        return (
          <button key={c.kind} type="button" role="radio" aria-checked={value === c.kind} disabled={disabled || reason !== null} onClick={() => onChange(c.kind)}
            title={reason ? f(reason) : undefined}
            className={`text-left px-3 py-2 rounded-lg border-2 transition-colors focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 disabled:cursor-not-allowed ${
              value === c.kind ? 'border-blue-600 bg-blue-50 dark:bg-blue-900/30' : reason ? 'border-slate-200 dark:border-slate-700 opacity-60' : 'border-slate-200 dark:border-slate-600 hover:border-blue-400'
            }`} style={{ minHeight: 44 }}>
            <span className="block text-base font-medium text-slate-800 dark:text-slate-100">{f(c.title)}</span>
            <span className={`block ${hint}`}>{reason ? f(reason) : f(c.example)}</span>
          </button>
        )
      })}
    </div>
  )
}

function ColumnSelect({ value, onChange, columns, ariaLabel, allowSelf, disabled, placeholder = 'Choose a column…' }: {
  value: Anchor; onChange: (v: Anchor) => void; columns: Column[]; ariaLabel: string; allowSelf?: boolean; disabled: boolean; placeholder?: string
}): React.ReactElement {
  // A saved column that isn't here any more (deleted, or the wrong kind): say so in red (D-25)
  const missing = typeof value === 'number' && !columns.some(c => c.id === value)
  const msgId = useId()
  return (
    <span className="inline-flex flex-col gap-1 max-w-full">
      <select className={`input ${missing ? 'border-red-500 dark:border-red-400 text-red-700 dark:text-red-300' : ''}`} aria-label={ariaLabel} disabled={disabled}
        aria-invalid={missing || undefined} aria-describedby={missing ? msgId : undefined}
        value={value === null ? '' : String(value)}
        onChange={e => onChange(e.target.value === '' ? null : e.target.value === 'self' ? 'self' : Number(e.target.value))}>
        <option value="">{placeholder}</option>
        {missing && <option value={String(value)}>Missing column</option>}
        {allowSelf && <option value="self">This column (the one the rule is on)</option>}
        {columns.map(c => <option key={c.id} value={c.id}>{c.name}{c.is_visible === 0 ? ' (hidden)' : ''}</option>)}
      </select>
      {missing && <span id={msgId} role="alert" className="text-sm text-red-700 dark:text-red-300">The column this used is gone. Choose another, or the deadline won't work.</span>}
    </span>
  )
}

function NoColumns({ kind }: { kind: string }): React.ReactElement {
  const { t } = useVocab(null)
  return <p className={hint}>This {t('list')} has no {kind} columns yet. Add one first, then come back.</p>
}

function OffsetInput({ amount, unit, onAmount, onUnit, disabled, ariaPrefix }: {
  amount: string; unit: OffsetUnit; onAmount: (v: string) => void; onUnit: (u: OffsetUnit) => void; disabled: boolean; ariaPrefix: string
}): React.ReactElement {
  return (
    <>
      <input type="number" min={0} className="input w-24" aria-label={`${ariaPrefix} amount`} disabled={disabled} value={amount} onChange={e => onAmount(e.target.value)} />
      <select className="input w-40" aria-label={`${ariaPrefix} unit`} disabled={disabled} value={unit} onChange={e => onUnit(e.target.value as OffsetUnit)}>
        {(Object.keys(UNIT_LABELS) as OffsetUnit[]).map(u => <option key={u} value={u}>{UNIT_LABELS[u]}</option>)}
      </select>
    </>
  )
}

/** Fields for the chosen kind (interval keeps the editor's own presets). */
export function KindFields({ d, set, columns, disabled, own }: {
  d: RuleDraft; set: Set; columns: Column[]; disabled: boolean
  /** The column the rule is on, when known: a summary count offers "fewer than" first */
  own?: Column
}): React.ReactElement | null {
  const dates = columns.filter(c => c.column_type === 'date')
  const numbers = columns.filter(c => c.column_type === 'number' || c.column_type === 'currency')
  // A summary that counts linked records can be what a limited number counts
  const counts = columns.filter(c => c.column_type === 'summary' && actsAs(c) === 'number')
  const { active: noteTypes } = useActivityTypes()
  const { t } = useVocab(null)

  switch (d.kind) {
    case 'interval':
      return null
    case 'relative':
      return (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <OffsetInput amount={d.relAmount} unit={d.relUnit} onAmount={v => set({ relAmount: v })} onUnit={u => set({ relUnit: u })} disabled={disabled} ariaPrefix="Offset" />
            <select className="input w-28" aria-label="Before or after" disabled={disabled} value={d.relDirection} onChange={e => set({ relDirection: e.target.value as 'after' | 'before' })}>
              <option value="after">after</option>
              <option value="before">before</option>
            </select>
          </div>
          {dates.length === 0 ? <NoColumns kind="date" /> : (
            <ColumnSelect ariaLabel="Worked out from" value={d.relAnchor} onChange={v => set({ relAnchor: v })} columns={dates} allowSelf disabled={disabled} placeholder="Choose the date…" />
          )}
          {numbers.length > 0 && (
            <>
              <label className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-300 cursor-pointer">
                <input type="checkbox" className="w-5 h-5" disabled={disabled} checked={d.relFromColumn !== null}
                  onChange={e => set({ relFromColumn: e.target.checked ? numbers[0]?.id ?? null : null })} />
                Each {t('record')} can say how many, in a number column
              </label>
              {d.relFromColumn !== null && (
                <div className="flex flex-wrap items-center gap-2 pl-8">
                  <ColumnSelect ariaLabel="How many comes from" value={d.relFromColumn} onChange={v => set({ relFromColumn: typeof v === 'number' ? v : null })} columns={numbers} disabled={disabled} placeholder="Choose the number…" />
                  <span className={hint}>{UNIT_LABELS[d.relUnit]} {d.relDirection}. Where it's blank, zero or not a number, the {d.relAmount || '0'} above is used.</span>
                </div>
              )}
            </>
          )}
          <p className={hint}>A date typed in this rule's own column counts as done for that cycle.</p>
        </div>
      )
    case 'calendar':
      return (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-4">
            {(['fixed', 'anniversary'] as const).map(m => (
              <label key={m} className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-300 cursor-pointer" style={{ minHeight: 44 }}>
                <input type="radio" name="cal-mode" className="w-5 h-5" disabled={disabled} checked={d.calMode === m} onChange={() => set({ calMode: m })} />
                {m === 'fixed' ? 'Same dates every year' : 'Every year on the date in a column'}
              </label>
            ))}
          </div>
          {d.calMode === 'fixed' ? (
            <>
              <fieldset>
                <legend className={label}>Months</legend>
                <div className="flex flex-wrap gap-1.5">
                  {MONTHS.map((m, i) => {
                    const on = d.calMonths.includes(i + 1)
                    return (
                      <button key={m} type="button" aria-pressed={on} disabled={disabled}
                        onClick={() => set({ calMonths: on ? d.calMonths.filter(x => x !== i + 1) : [...d.calMonths, i + 1] })}
                        className={`hit-44 w-14 py-1.5 rounded-lg border text-base focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 ${on ? 'bg-blue-600 border-blue-600 text-white' : 'border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-300'}`}>
                        {m}
                      </button>
                    )
                  })}
                </div>
              </fieldset>
              <label className="flex flex-wrap items-center gap-2 text-base text-slate-700 dark:text-slate-300">
                Day
                <select className="input w-40" disabled={disabled} value={d.calDay} onChange={e => set({ calDay: e.target.value })}>
                  {Array.from({ length: 31 }, (_, i) => <option key={i} value={String(i + 1)}>{i + 1}</option>)}
                  <option value="last">Last day of the month</option>
                </select>
              </label>
            </>
          ) : dates.length === 0 ? <NoColumns kind="date" /> : (
            <ColumnSelect ariaLabel="Repeat the date in" value={d.calFromColumn} onChange={v => set({ calFromColumn: typeof v === 'number' ? v : null })} columns={dates} disabled={disabled} placeholder="Choose the date…" />
          )}
          <label className="flex flex-wrap items-center gap-2 text-base text-slate-700 dark:text-slate-300">
            Start showing
            <input type="number" min={0} className="input w-24" disabled={disabled} value={d.calLead} onChange={e => set({ calLead: e.target.value })} />
            days ahead
          </label>
        </div>
      )
    case 'meter':
      return (
        <div className="space-y-2">
          {numbers.length < 2 ? <NoColumns kind="number" /> : (
            <>
              <label className={label}>Current reading <ColumnSelect ariaLabel="Current reading column" value={d.meterReading} onChange={v => set({ meterReading: typeof v === 'number' ? v : null })} columns={numbers} disabled={disabled} /></label>
              <label className={label}>Reading at the last service <ColumnSelect ariaLabel="Last service reading column" value={d.meterLast} onChange={v => set({ meterLast: typeof v === 'number' ? v : null })} columns={numbers} disabled={disabled} /></label>
            </>
          )}
          <div className="flex flex-wrap items-center gap-2 text-base text-slate-700 dark:text-slate-300">
            Every
            <input type="text" inputMode="decimal" className="input w-28" aria-label="Every" disabled={disabled} value={d.meterEvery} onChange={e => set({ meterEvery: e.target.value })} />
            <input type="text" className="input w-24" aria-label="Unit" disabled={disabled} value={d.meterUnit} onChange={e => set({ meterUnit: e.target.value })} placeholder="mi" />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-base text-slate-700 dark:text-slate-300">
            or every
            <input type="number" min={0} className="input w-24" aria-label="Time limit" disabled={disabled} value={d.meterFallbackAmount} onChange={e => set({ meterFallbackAmount: e.target.value })} />
            <select className="input w-32" aria-label="Time limit unit" disabled={disabled} value={d.meterFallbackUnit} onChange={e => set({ meterFallbackUnit: e.target.value as 'days' | 'months' })}>
              <option value="days">days</option>
              <option value="months">months</option>
            </select>
            whichever is first <span className={hint}>(optional, counted from this column's date)</span>
          </div>
          {numbers.length > 0 && <MeterFromColumns d={d} set={set} numbers={numbers} disabled={disabled} />}
          <label className="flex flex-wrap items-center gap-2 text-base text-slate-700 dark:text-slate-300">
            Typical use per day
            <input type="text" inputMode="decimal" className="input w-24" disabled={disabled} value={d.meterTypical} onChange={e => set({ meterTypical: e.target.value })} />
            <span className={hint}>until there are enough readings to tell</span>
          </label>
        </div>
      )
    case 'quota':
      return (
        <div className="space-y-2">
          {counts.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-base text-slate-700 dark:text-slate-300">
              Count
              <select className="input w-auto" aria-label="What counts" disabled={disabled} value={d.quotaCountFrom} onChange={e => set({ quotaCountFrom: e.target.value as 'notes' | 'column' })}>
                <option value="notes">{t('activity', { many: true })} of these kinds</option>
                <option value="column">linked {t('record', { many: true })}, from a summary column</option>
              </select>
              {d.quotaCountFrom === 'column' && <ColumnSelect ariaLabel="Summary column that counts" value={d.quotaCountColumn} onChange={v => set({ quotaCountColumn: typeof v === 'number' ? v : null })} columns={counts} disabled={disabled} />}
            </div>
          )}
          {d.quotaCountFrom === 'column' && counts.length > 0 && (
            <p className={hint}>The summary's own settings choose which linked {t('record', { many: true })} count, and in which period.</p>
          )}
          {(d.quotaCountFrom !== 'column' || counts.length === 0) && <fieldset>
            <legend className={label}>{t('activity', { many: true, cap: true })} that count</legend>
            <div className="flex flex-wrap gap-x-4">
              {noteTypes.map(nt => (
                <label key={nt.key} className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-300 cursor-pointer" style={{ minHeight: 44 }}>
                  <input type="checkbox" className="w-5 h-5" disabled={disabled} checked={d.quotaTypes.includes(nt.key)}
                    onChange={e => set({ quotaTypes: e.target.checked ? [...d.quotaTypes, nt.key] : d.quotaTypes.filter(k => k !== nt.key) })} />
                  {nt.icon ? `${nt.icon} ` : ''}{nt.label}
                </label>
              ))}
            </div>
          </fieldset>}
          <div className="flex flex-wrap items-center gap-2 text-base text-slate-700 dark:text-slate-300">
            Allowed
            <select className="input w-44" aria-label="How many are allowed" disabled={disabled} value={d.quotaLimitMode} onChange={e => set({ quotaLimitMode: e.target.value as 'fixed' | 'column' })}>
              <option value="fixed">a fixed number</option>
              <option value="column">from a column</option>
            </select>
            {d.quotaLimitMode === 'fixed'
              ? <input type="number" min={1} className="input w-24" aria-label="Number allowed" disabled={disabled} value={d.quotaLimit} onChange={e => set({ quotaLimit: e.target.value })} />
              : <ColumnSelect ariaLabel="Number allowed column" value={d.quotaLimitColumn} onChange={v => set({ quotaLimitColumn: typeof v === 'number' ? v : null })} columns={numbers} disabled={disabled} />}
          </div>
          {dates.length === 0 ? <NoColumns kind="date" /> : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className={label}>Starts <ColumnSelect ariaLabel="Start date column" value={d.quotaStart} onChange={v => set({ quotaStart: typeof v === 'number' ? v : null })} columns={dates} disabled={disabled} /></label>
              <label className={label}>Ends <ColumnSelect ariaLabel="End date column" value={d.quotaEnd} onChange={v => set({ quotaEnd: typeof v === 'number' ? v : null })} columns={dates} disabled={disabled} /></label>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 text-base text-slate-700 dark:text-slate-300">
            Warn when
            <input type="number" min={0} className="input w-20" aria-label="Warn when this many are left" disabled={disabled} value={d.quotaWarnRemaining} onChange={e => set({ quotaWarnRemaining: e.target.value })} />
            or fewer are left, or
            <input type="number" min={0} className="input w-20" aria-label="Warn this many days before the end" disabled={disabled} value={d.quotaWarnDays} onChange={e => set({ quotaWarnDays: e.target.value })} />
            days before the end
          </div>
        </div>
      )
    case 'sequence':
      return (
        <div className="space-y-2">
          {dates.length === 0
            ? <ColumnSelect ariaLabel="Steps count from" value={d.seqAnchor} onChange={v => set({ seqAnchor: v })} columns={[]} allowSelf disabled={disabled} placeholder="Choose the date…" />
            : <label className={label}>Steps count from <ColumnSelect ariaLabel="Steps count from" value={d.seqAnchor} onChange={v => set({ seqAnchor: v })} columns={dates} allowSelf disabled={disabled} placeholder="Choose the date…" /></label>}
          <ol className="space-y-2">
            {d.seqSteps.map((s, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2">
                <span className="text-base text-slate-500 dark:text-slate-400 w-6">{i + 1}.</span>
                <input type="text" className="input flex-1 min-w-[10rem]" aria-label={`Step ${i + 1} name`} disabled={disabled} value={s.label} placeholder="e.g. 30-day review"
                  onChange={e => set({ seqSteps: d.seqSteps.map((x, j) => j === i ? { ...x, label: e.target.value } : x) })} />
                <OffsetInput amount={s.amount} unit={s.unit} disabled={disabled} ariaPrefix={`Step ${i + 1}`}
                  onAmount={v => set({ seqSteps: d.seqSteps.map((x, j) => j === i ? { ...x, amount: v } : x) })}
                  onUnit={u => set({ seqSteps: d.seqSteps.map((x, j) => j === i ? { ...x, unit: u } : x) })} />
                <span className="text-base text-slate-600 dark:text-slate-300">after</span>
                {d.seqSteps.length > 1 && (
                  <button type="button" aria-label={`Remove step ${i + 1}`} disabled={disabled} onClick={() => set({ seqSteps: d.seqSteps.filter((_, j) => j !== i) })}
                    className="hit-44 p-2 rounded-sm text-slate-500 hover:text-red-600 focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </li>
            ))}
          </ol>
          {d.seqSteps.length < 20 && (
            <button type="button" disabled={disabled} onClick={() => set({ seqSteps: [...d.seqSteps, { label: '', amount: '', unit: 'days' }] })}
              className="hit-44 flex items-center gap-1 text-base text-blue-600 dark:text-blue-400 hover:underline focus:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 rounded-sm">
              <Plus className="w-4 h-4" />Add a step
            </button>
          )}
          <div className="flex flex-wrap items-center gap-2 text-base text-slate-700 dark:text-slate-300">
            <label className="flex items-center gap-2 cursor-pointer" style={{ minHeight: 44 }}>
              <input type="checkbox" className="w-5 h-5" disabled={disabled} checked={d.seqRepeat} onChange={e => set({ seqRepeat: e.target.checked })} />
              After the last step, repeat every
            </label>
            <input type="number" min={1} className="input w-20" aria-label="Repeat every" disabled={disabled || !d.seqRepeat} value={d.seqRepeatAmount} onChange={e => set({ seqRepeatAmount: e.target.value })} />
            <select className="input w-32" aria-label="Repeat unit" disabled={disabled || !d.seqRepeat} value={d.seqRepeatUnit} onChange={e => set({ seqRepeatUnit: e.target.value as 'days' | 'months' })}>
              <option value="days">days</option>
              <option value="months">months</option>
            </select>
          </div>
        </div>
      )
    case 'missing':
      return <MissingFields d={d} set={set} dates={dates} disabled={disabled} own={own} />
  }
}

/**
 * "Due while this is empty": what counts as missing (the column blank, or
 * fewer than N linked on a summary count) and how long is allowed.
 */
function MissingFields({ d, set, dates, disabled, own }: { d: RuleDraft; set: Set; dates: Column[]; disabled: boolean; own?: Column }): React.ReactElement {
  const { t } = useVocab(null)
  const ownIsCount = !!own && own.column_type === 'summary' && actsAs(own) === 'number'
  return (
    <div className="space-y-2" data-testid="rule-missing">
      <fieldset className="space-y-1">
        <legend className={label}>It is due while</legend>
        <label className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-300 cursor-pointer" style={{ minHeight: 44 }}>
          <input type="radio" name="missing-what" className="w-5 h-5" disabled={disabled} checked={!d.misCount} onChange={() => set({ misCount: false })} />
          this column is empty
        </label>
        <div className="flex flex-wrap items-center gap-2 text-base text-slate-700 dark:text-slate-300">
          <label className="flex items-center gap-2 cursor-pointer" style={{ minHeight: 44 }}>
            <input type="radio" name="missing-what" className="w-5 h-5" disabled={disabled} checked={d.misCount} onChange={() => set({ misCount: true })} />
            fewer than
          </label>
          <input type="number" min={1} className="input w-20" aria-label="How many are needed" disabled={disabled || !d.misCount} value={d.misFewer} onChange={e => set({ misFewer: e.target.value })} />
          <span>linked {t('record', { many: true })} (on a summary that counts them)</span>
        </div>
      </fieldset>
      {d.misCount && !ownIsCount && own && <p className={hint}>This column isn't a summary that counts linked {t('record', { many: true })}, so its number is read as the count.</p>}
      <div className="flex flex-wrap items-center gap-2 text-base text-slate-700 dark:text-slate-300">
        Allow
        <input type="number" min={0} className="input w-20" aria-label="Days allowed" disabled={disabled} value={d.misAllow} onChange={e => set({ misAllow: e.target.value })} placeholder="0" />
        days from
        <select className="input w-auto" aria-label="Days allowed are counted from" disabled={disabled || !(Number(d.misAllow) > 0)} value={d.misFrom === null ? '' : String(d.misFrom)}
          onChange={e => set({ misFrom: e.target.value === '' ? null : Number(e.target.value) })}>
          <option value="">the day the {t('record')} was added</option>
          {dates.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
      <p className={hint}>
        It shows as overdue{Number(d.misAllow) > 0 ? ' once the days allowed have passed' : ` from the day the ${t('record')} was added`}, on the {t('list')}, the dashboard, the calendar and in reports, and goes away as soon as it is entered. Done isn't offered: entering it is what clears it. Extend… still gives more time.
      </p>
    </div>
  )
}

/**
 * "Also count it as missing while the date is empty": on a rule that counts
 * from a date, a blank date is due the way "Due while this is empty" is.
 */
export function EmptyMissingFields({ d, set, columns, disabled }: { d: RuleDraft; set: Set; columns: Column[]; disabled: boolean }): React.ReactElement | null {
  const { t } = useVocab(null)
  if (!offersEmptyMissing(d)) return null
  const sourceId = d.kind === 'relative' ? d.relAnchor : d.kind === 'sequence' ? d.seqAnchor : d.kind === 'calendar' ? d.calFromColumn
    : d.kind === 'meter' ? d.meterReading : d.kind === 'quota' ? d.quotaEnd : 'self'
  const sourceName = sourceId === 'self' || sourceId === null ? null : columns.find(c => c.id === sourceId)?.name ?? null
  const dates = columns.filter(c => (c.column_type === 'date' || c.column_type === 'deadline') && c.id !== sourceId)
  const which = sourceName ?? (d.kind === 'meter' ? 'the current reading' : d.kind === 'quota' ? 'the end date' : 'this date')
  return (
    <div className="space-y-2" data-testid="rule-empty-missing">
      <label className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-300 cursor-pointer">
        <input type="checkbox" className="w-5 h-5" disabled={disabled} checked={d.emptyMissing} onChange={e => set({ emptyMissing: e.target.checked })} />
        {/* A usage rule's blank is its current reading, not a date */}
        {d.kind === 'meter' ? 'Also count it as missing while the current reading is empty' : 'Also count it as missing while the date is empty'}
      </label>
      {d.emptyMissing && (
        <div className="space-y-2 pl-8">
          <div className="flex flex-wrap items-center gap-2 text-base text-slate-700 dark:text-slate-300">
            Allow
            <input type="number" min={0} className="input w-20" aria-label="Days allowed while the date is empty" disabled={disabled} value={d.emptyAllow} onChange={e => set({ emptyAllow: e.target.value })} placeholder="0" />
            days from
            <select className="input w-auto" aria-label="Days allowed while empty are counted from" disabled={disabled || !(Number(d.emptyAllow) > 0)} value={d.emptyFrom === null ? '' : String(d.emptyFrom)}
              onChange={e => set({ emptyFrom: e.target.value === '' ? null : Number(e.target.value) })}>
              <option value="">the day the {t('record')} was added</option>
              {dates.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <MissingWhenFields d={d} set={set} columns={columns} disabled={disabled} />
        </div>
      )}
      <p className={hint}>
        {d.emptyMissing
          ? `While ${which} is empty, ${t('record', { article: true })} shows "Missing" and is overdue${Number(d.emptyAllow) > 0 ? ' once the days allowed have passed' : ` from the day it was added`}, on the ${t('list')}, the dashboard, the calendar and in reports, the way "Due while this is empty" does. "Only when…" applies to it too. Entering ${d.kind === 'meter' ? 'a reading' : 'the date'} clears it.`
          : `Leave it off and ${t('record', { article: true })} with ${which} empty shows nothing, as if all were well.`}
      </p>
    </div>
  )
}

/**
 * "Show as missing only when…": the tick's own test, for a date only some
 * records need (a yearly report only for the permits that have one). The
 * same boxes as "Only when…"; a blank in the column tested doesn't count.
 */
function MissingWhenFields({ d, set, columns, disabled }: { d: RuleDraft; set: Set; columns: Column[]; disabled: boolean }): React.ReactElement {
  const { t } = useVocab(null)
  const usable = columns.filter(conditionColumn)
  const anyText = [d.emptyWhenOp, d.emptyWhen2On ? d.emptyWhen2Op : null].some(o => o === 'is' || o === 'is_not')
  return (
    <div className="space-y-2" data-testid="rule-missing-when">
      <label className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-300 cursor-pointer">
        <input type="checkbox" className="w-5 h-5" disabled={disabled} checked={d.emptyWhenOn} onChange={e => set({ emptyWhenOn: e.target.checked })} />
        Show as missing only when…
      </label>
      {d.emptyWhenOn && (
        <div className="space-y-2 pl-8">
          <ConditionPartFields prefix="Show as missing only when" columnId={d.emptyWhenColumn} op={d.emptyWhenOp} values={d.emptyWhenValues} number={d.emptyWhenNumber} columns={usable} disabled={disabled}
            onChange={p => set({
              ...(p.columnId !== undefined ? { emptyWhenColumn: p.columnId } : {}), ...(p.op ? { emptyWhenOp: p.op } : {}),
              ...(p.values !== undefined ? { emptyWhenValues: p.values } : {}), ...(p.number !== undefined ? { emptyWhenNumber: p.number } : {}),
            })} />
          <label className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-300 cursor-pointer">
            <input type="checkbox" className="w-5 h-5" disabled={disabled} checked={d.emptyWhen2On} onChange={e => set({ emptyWhen2On: e.target.checked })} />
            And also…
          </label>
          {d.emptyWhen2On && (
            <ConditionPartFields prefix="Show as missing and also" columnId={d.emptyWhen2Column} op={d.emptyWhen2Op} values={d.emptyWhen2Values} number={d.emptyWhen2Number} columns={usable} disabled={disabled}
              onChange={p => set({
                ...(p.columnId !== undefined ? { emptyWhen2Column: p.columnId } : {}), ...(p.op ? { emptyWhen2Op: p.op } : {}),
                ...(p.values !== undefined ? { emptyWhen2Values: p.values } : {}), ...(p.number !== undefined ? { emptyWhen2Number: p.number } : {}),
              })} />
          )}
          {anyText && <p className={hint}>Separate more than one value with commas. Capital letters and extra spaces don't matter.</p>}
        </div>
      )}
      <p className={hint}>
        {d.emptyWhenOn
          ? `Only ${t('record', { many: true })} where this is true show "Missing" while the date is empty. A blank in that column doesn't count, and the others show nothing until a date is entered.`
          : `Leave it off to show every empty date as missing wherever the rule applies.`}
      </p>
    </div>
  )
}

/** A column "Only when…" can test */
function conditionColumn(c: Column): boolean {
  return c.column_type !== 'deadline' && c.column_type !== 'calculated_days' && c.column_type !== 'age_from_dob'
}

/**
 * A meter rule read from each record: its own "every" and its own time
 * limit, each from a number column, with the rule's numbers above where the
 * record's is blank (maintenance that differs per vehicle).
 */
function MeterFromColumns({ d, set, numbers, disabled }: { d: RuleDraft; set: Set; numbers: Column[]; disabled: boolean }): React.ReactElement {
  const { t } = useVocab(null)
  const usable = numbers.filter(c => c.id !== d.meterReading && c.id !== d.meterLast)
  const everyCol = usable.find(c => c.id === d.meterEveryColumn)
  const timeCol = usable.find(c => c.id === d.meterTimeColumn)
  return (
    <div className="space-y-2" data-testid="rule-meter-columns">
      <label className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-300 cursor-pointer">
        <input type="checkbox" className="w-5 h-5" disabled={disabled || usable.length === 0} checked={d.meterEveryColumn !== null}
          onChange={e => set({ meterEveryColumn: e.target.checked ? usable[0]?.id ?? null : null })} />
        Each {t('record')} can say how much use, in a number column
      </label>
      {d.meterEveryColumn !== null && (
        <div className="flex flex-wrap items-center gap-2 pl-8 text-base text-slate-700 dark:text-slate-300">
          Every
          <ColumnSelect ariaLabel="How much use comes from" value={d.meterEveryColumn} onChange={v => set({ meterEveryColumn: typeof v === 'number' ? v : null })} columns={usable} disabled={disabled} placeholder="Choose the number…" />
          {d.meterUnit.trim() || 'units'}
        </div>
      )}
      <label className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-300 cursor-pointer">
        <input type="checkbox" className="w-5 h-5" disabled={disabled || usable.length === 0} checked={d.meterTimeColumn !== null}
          onChange={e => set({ meterTimeColumn: e.target.checked ? usable[0]?.id ?? null : null })} />
        Each {t('record')} can say its time limit, in a number column
      </label>
      {d.meterTimeColumn !== null && (
        <div className="flex flex-wrap items-center gap-2 pl-8 text-base text-slate-700 dark:text-slate-300">
          or every
          <ColumnSelect ariaLabel="Time limit comes from" value={d.meterTimeColumn} onChange={v => set({ meterTimeColumn: typeof v === 'number' ? v : null })} columns={usable} disabled={disabled} placeholder="Choose the number…" />
          <select className="input w-32" aria-label="Time limit is counted in" disabled={disabled} value={d.meterTimeUnit} onChange={e => set({ meterTimeUnit: INTERVAL_UNITS.find(u => u === e.target.value) ?? 'months' })}>
            {INTERVAL_UNITS.map(u => <option key={u} value={u}>{EVERY_UNIT_LABELS[u]}</option>)}
          </select>
        </div>
      )}
      {(everyCol || timeCol) && (
        <p className={hint}>
          Where {[everyCol?.name, timeCol?.name].filter(Boolean).join(' or ')} is blank, zero or not a number, the numbers above are used.
        </p>
      )}
    </div>
  )
}

function optionsOf(col: Column | undefined): string[] {
  if (!col || (col.column_type !== 'dropdown' && col.column_type !== 'status')) return []
  try {
    const opts = (JSON.parse(col.config || '{}') as { options?: Array<string | { label: string }> }).options ?? []
    return opts.map(o => typeof o === 'string' ? o : o.label).filter(Boolean)
  } catch { return [] }
}

/** What a column can be tested for in "Only when…", by its kind; a saved op the column no longer suits is still offered */
const OP_LABELS: Record<ConditionOp, string> = {
  is: 'is', is_not: 'is not', empty: 'is empty', not_empty: 'is filled in', has_date: 'has a date',
  gt: 'is above', gte: 'is at least', lt: 'is below', lte: 'is at most', eq: 'is exactly',
}
function opsFor(col: Column | undefined): ConditionOp[] {
  if (!col) return ['is', 'is_not', 'empty', 'not_empty']
  if (col.column_type === 'date' || (col.column_type === 'summary' && actsAs(col) === 'date')) return ['has_date', 'empty']
  if (howOftenColumn(col) || col.column_type === 'file_count') return ['gt', 'gte', 'lt', 'lte', 'eq', 'empty', 'not_empty']
  return ['is', 'is_not', 'empty', 'not_empty']
}

/** One test of "Only when…": a column, how it's tested, and the value or number */
function ConditionPartFields({ columnId, op, values, number, onChange, columns, disabled, prefix }: {
  columnId: number | null; op: ConditionOp; values: string; number: string
  onChange: (p: { columnId?: number | null; op?: ConditionOp; values?: string; number?: string }) => void
  columns: Column[]; disabled: boolean; prefix: string
}): React.ReactElement {
  const listId = useId()
  const col = columns.find(c => c.id === columnId)
  const options = optionsOf(col)
  // A checkbox is stored as true/1, which nobody would think to type (D-26)
  const isCheckbox = col?.column_type === 'checkbox'
  const ops = opsFor(col)
  const shownOps = ops.includes(op) ? ops : [op, ...ops]
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ColumnSelect ariaLabel={`${prefix} column`} value={columnId} disabled={disabled} columns={columns}
        onChange={v => {
          const next = columns.find(c => c.id === v)
          // Picking a checkbox starts at "is checked"; another kind of column starts at its first test
          if (next?.column_type === 'checkbox') onChange({ columnId: next.id, op: op === 'is_not' ? 'is_not' : 'is', values: 'true, 1' })
          else onChange({ columnId: typeof v === 'number' ? v : null, ...(next && !opsFor(next).includes(op) ? { op: opsFor(next)[0]! } : {}) })
        }} />
      {isCheckbox ? (
        <select className="input w-44" aria-label={`${prefix} test`} disabled={disabled} value={op === 'is_not' ? 'unchecked' : 'checked'}
          onChange={e => onChange({ op: e.target.value === 'unchecked' ? 'is_not' : 'is', values: 'true, 1' })}>
          <option value="checked">is checked</option>
          <option value="unchecked">is not checked</option>
        </select>
      ) : (
        <select className="input w-40" aria-label={`${prefix} test`} disabled={disabled} value={op} onChange={e => onChange({ op: CONDITION_OPS.find(o => o === e.target.value) ?? 'is' })}>
          {shownOps.map(o => <option key={o} value={o}>{OP_LABELS[o]}</option>)}
        </select>
      )}
      {!isCheckbox && (op === 'is' || op === 'is_not') && (
        <>
          <input type="text" className="input flex-1 min-w-[8rem]" aria-label={`${prefix} value`} list={listId} disabled={disabled}
            value={values} onChange={e => onChange({ values: e.target.value })} placeholder="e.g. Active" />
          <datalist id={listId}>{options.map(o => <option key={o} value={o} />)}</datalist>
        </>
      )}
      {(NUMBER_OPS as readonly string[]).includes(op) && (
        <input type="text" inputMode="decimal" className="input w-28" aria-label={`${prefix} number`} disabled={disabled} value={number} onChange={e => onChange({ number: e.target.value })} />
      )}
    </div>
  )
}

/** "Only when…": the rule hides or pauses unless a column says so (W05 §3.7); "And also…" adds a second test. */
export function ConditionFields({ d, set, columns, disabled }: { d: RuleDraft; set: Set; columns: Column[]; disabled: boolean }): React.ReactElement {
  const usable = columns.filter(conditionColumn)
  const condCol = columns.find(c => c.id === d.condColumn)
  const anyText = [d.condOp, d.cond2On ? d.cond2Op : null].some(o => o === 'is' || o === 'is_not') && condCol?.column_type !== 'checkbox'
  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 text-base font-medium text-slate-700 dark:text-slate-300 cursor-pointer" style={{ minHeight: 44 }}>
        <input type="checkbox" className="w-5 h-5" disabled={disabled} checked={d.condOn} onChange={e => set({ condOn: e.target.checked })} />
        Only when…
      </label>
      {d.condOn && (
        <div className="space-y-2 pl-8">
          <ConditionPartFields prefix="Only when" columnId={d.condColumn} op={d.condOp} values={d.condValues} number={d.condNumber} columns={usable} disabled={disabled}
            onChange={p => set({
              ...(p.columnId !== undefined ? { condColumn: p.columnId } : {}), ...(p.op ? { condOp: p.op } : {}),
              ...(p.values !== undefined ? { condValues: p.values } : {}), ...(p.number !== undefined ? { condNumber: p.number } : {}),
            })} />
          <label className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-300 cursor-pointer" style={{ minHeight: 44 }}>
            <input type="checkbox" className="w-5 h-5" disabled={disabled} checked={d.cond2On} onChange={e => set({ cond2On: e.target.checked })} />
            And also…
          </label>
          {d.cond2On && (
            <ConditionPartFields prefix="And also" columnId={d.cond2Column} op={d.cond2Op} values={d.cond2Values} number={d.cond2Number} columns={usable} disabled={disabled}
              onChange={p => set({
                ...(p.columnId !== undefined ? { cond2Column: p.columnId } : {}), ...(p.op ? { cond2Op: p.op } : {}),
                ...(p.values !== undefined ? { cond2Values: p.values } : {}), ...(p.number !== undefined ? { cond2Number: p.number } : {}),
              })} />
          )}
          {anyText && <p className={hint}>Separate more than one value with commas. Capital letters and extra spaces don't matter.</p>}
          <p className={hint}>Both must be true{d.cond2On ? '' : ' when you add a second one'}. A blank column still counts the deadline, and says so, unless the test is "is empty" or "has a date".</p>
          <div className="flex flex-wrap gap-4">
            {(['pause', 'hide'] as const).map(w => (
              <label key={w} className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-300 cursor-pointer" style={{ minHeight: 44 }}>
                <input type="radio" name="cond-when-false" className="w-5 h-5" disabled={disabled} checked={d.condWhenFalse === w} onChange={() => set({ condWhenFalse: w })} />
                {w === 'pause' ? 'Otherwise show it as paused' : 'Otherwise hide it'}
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

const EVERY_UNIT_LABELS: Record<IntervalUnit, string> = { days: 'days', weeks: 'weeks', months: 'months', years: 'years' }

/** A column "how often" can be read from: a number or money column, or a calculation or summary that works one out */
export function howOftenColumn(c: Column): boolean {
  if (c.column_type === 'number' || c.column_type === 'currency') return true
  if (c.column_type !== 'summary' && c.column_type !== 'formula') return false
  const as = actsAs(c)
  return as === 'number' || as === 'currency'
}

/**
 * "After the date in this column", with how often read from each record:
 * a number column and its unit. The rule's own interval (the presets above)
 * is what a record with that column blank gets.
 */
export function IntervalFromColumn({ d, set, columns, disabled, fallback }: {
  d: RuleDraft; set: Set; columns: Column[]; disabled: boolean
  /** The rule's own interval in words ("Every 12 months"), used where the column is blank */
  fallback: string | null
}): React.ReactElement {
  const { t } = useVocab(null)
  // A calculation, or a summary's count or total, works too: the rule reads the number the list shows
  const numbers = columns.filter(howOftenColumn)
  const chosen = numbers.find(c => c.id === d.ivColumn)
  return (
    <div className="mt-3 space-y-2" data-testid="rule-every-column">
      <label className="flex items-center gap-2 min-h-[44px] text-base text-slate-700 dark:text-slate-300 cursor-pointer">
        <input type="checkbox" className="w-5 h-5" checked={d.ivFromColumn} disabled={disabled || (numbers.length === 0 && !d.ivFromColumn)}
          onChange={e => set({ ivFromColumn: e.target.checked })} />
        Each {t('record')} can say how often, in a number column
      </label>
      {d.ivFromColumn && (numbers.length === 0 ? <NoColumns kind="number" /> : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base text-slate-700 dark:text-slate-300">Every</span>
            <ColumnSelect ariaLabel="How often comes from" value={d.ivColumn} onChange={v => set({ ivColumn: typeof v === 'number' ? v : null })} columns={numbers} disabled={disabled} placeholder="Choose the number…" />
            <select className="input w-32" aria-label="How often is counted in" disabled={disabled} value={d.ivUnit} onChange={e => set({ ivUnit: INTERVAL_UNITS.find(u => u === e.target.value) ?? 'months' })}>
              {INTERVAL_UNITS.map(u => <option key={u} value={u}>{EVERY_UNIT_LABELS[u]}</option>)}
            </select>
          </div>
          <p className={hint}>
            {chosen
              ? `${t('record', { article: true, cap: true })} with 2 in ${chosen.name} is due 2 ${EVERY_UNIT_LABELS[d.ivUnit]} after the date entered. Where ${chosen.name} is blank, zero or not a number, the choice above is used${fallback ? ` (${fallback.toLowerCase()})` : ''}.`
              : `Choose the number column. Where it is blank, zero or not a number, the choice above is used.`}
          </p>
        </>
      ))}
    </div>
  )
}

/** The rule as the editor would save it, for the preview. */
export function previewRule(d: RuleDraft, base: Omit<ParsedAlertRule, 'kind' | 'rule_config' | 'rule_condition' | 'business_days'>, businessDays: boolean | 0 | 1 | 2): ParsedAlertRule | { error: string } {
  const cfg = draftToConfig(d)
  if (!cfg.ok) return { error: cfg.error }
  const cond = draftToCondition(d)
  if (!cond.ok) return { error: cond.error }
  return {
    ...base, kind: d.kind, business_days: businessDays === 2 ? 2 : businessDays ? 1 : 0,
    rule_config: cfg.value ? JSON.stringify(cfg.value) : null,
    rule_condition: cond.value ? JSON.stringify(cond.value) : null,
  }
}

/** One line for the preview: "For Jane Smith: Due Mar 3, 2027 (…)". */
export function previewText(rule: ParsedAlertRule, row: GridRow, columns: Column[], columnId: number | undefined): string {
  const name = getClientName(row, columns)
  const own = columnId !== undefined ? (row[`col_${columnId}`] ?? null) : null
  const res = evaluateRuleForRow(rule, own, row, columnId)
  if (res.state === 'paused') return `For ${name}: ${res.detail || 'paused'}`
  if (res.state === 'done') return `For ${name}: done${res.detail ? ` (${res.detail})` : ''}`
  if (!res.due) return `For ${name}: nothing due${res.detail ? ` (${res.detail})` : ''}`
  return `For ${name}: ${res.detail}${res.label && !res.detail.includes(res.label) ? ` · ${res.label}` : ''}`
}

/** Live preview: pick a record (the first one with data by default) and see what the rule says. */
export function RulePreview({ rule, rows, columns, columnId }: {
  rule: ParsedAlertRule | { error: string }; rows: GridRow[]; columns: Column[]; columnId?: number
}): React.ReactElement {
  const { t } = useVocab(null)
  // Default to the first record the rule has something to say about
  const firstWithData = useMemo(() => {
    if ('error' in rule) return rows[0]?.row_id ?? null
    const own = (r: GridRow) => columnId !== undefined ? (r[`col_${columnId}`] ?? null) : null
    const hit = rows.slice(0, 200).find(r => evaluateRuleForRow(rule, own(r), r, columnId).due !== null)
    return (hit ?? rows[0])?.row_id ?? null
  }, [rows, columnId, rule])
  const [picked, setPicked] = useState<number | null>(null)
  const rowId = picked ?? firstWithData
  const row = rows.find(r => r.row_id === rowId)

  let text: string
  if ('error' in rule) text = rule.error
  else if (!row) text = `Add ${t('record', { article: true })} to see a preview.`
  else text = previewText(rule, row, columns, columnId)

  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-600 p-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-base font-medium text-slate-700 dark:text-slate-300">Preview</span>
        {rows.length > 0 && (
          <select className="input flex-1 min-w-[10rem]" aria-label={`Preview ${t('record')}`} value={rowId ?? ''} onChange={e => setPicked(Number(e.target.value))}>
            {rows.slice(0, 500).map(r => <option key={r.row_id} value={r.row_id}>{getClientName(r, columns)}</option>)}
          </select>
        )}
      </div>
      <p className={`text-base ${'error' in rule ? 'text-slate-500 dark:text-slate-400' : 'text-blue-800 dark:text-blue-200'}`} aria-live="polite" data-testid="rule-preview">{text}</p>
    </div>
  )
}
