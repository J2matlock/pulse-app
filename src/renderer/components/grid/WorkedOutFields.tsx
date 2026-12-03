/**
 * Setting up a worked-out column: "Summary of linked records" (what to show
 * about the records linked through one link, optionally only some of them)
 * and "Calculated" (a small formula over this record's columns, checked as
 * it's typed with the same parser main uses). Used by Add a column and by
 * "How it's worked out…" in the column's menu.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Column } from '../../../shared/types'
import type { WorkedOutSource } from '../../../shared/ipc-contract'
import { IPC } from '../../../shared/ipc-channels'
import { safeInvoke } from '../../utils/safeInvoke'
import { SecondaryButton } from '../ui/Button'
import { useVocab } from '../../hooks/useVocab'
import { ToggleRow } from '../ui/Toggle'
import { useActivityTypes } from '../../hooks/useActivityTypes'
import { useGridStore } from '../../stores/gridStore'
import { useShallow } from 'zustand/react/shallow'
import {
  FORMULA_MAX_DECIMALS, SUMMARY_PERIODS, SUMMARY_LIMITS, describeSummary, formulaColumns, formulaConfigOf, summaryConfigOf,
  type FormulaResult, type SummaryConfig, type SummaryPeriod, type SummaryLimit, type SummaryShow,
} from '../../../shared/workedOut'
import { formulaText, parseFormula, type FormulaColumn } from '../../../shared/formula'

// ── Summary ──────────────────────────────────────────────────────────────────

/** The link choice that counts the record's own notes instead of linked records */
export const NOTES_SOURCE = 'notes'

interface ChoiceDraft { on: boolean; columnId: number | null; op: 'is' | 'is_not'; values: string[] }

export interface SummaryDraft {
  /** `${linkTypeId}:${direction}`, or NOTES_SOURCE */
  link: string
  show: SummaryShow
  columnId: number | null
  /** "The most recent": by this date on the linked list */
  byColumnId: number | null
  /** Counting notes: of these kinds */
  noteTypes: string[]
  where: ChoiceDraft
  /** A second condition: both must hold */
  and: ChoiceDraft
  within: { on: boolean; columnId: number | null; period: SummaryPeriod; days: number; fromColumnId: number | null; toColumnId: number | null }
  /** A second date of the linked records, in its own limit */
  andWithin: { on: boolean; columnId: number | null; period: SummaryLimit; days: number }
  /**
   * "Also count archived ones". Null on a new summary until it's chosen: then a
   * total counts them (archiving a paid charge mustn't change a balance) and
   * other kinds don't. A saved summary always has its own answer.
   */
  archived: boolean | null
}

const NO_CHOICE: ChoiceDraft = { on: false, columnId: null, op: 'is', values: [] }

export const EMPTY_SUMMARY: SummaryDraft = {
  link: '', show: 'count', columnId: null, byColumnId: null, noteTypes: [],
  where: NO_CHOICE, and: NO_CHOICE,
  within: { on: false, columnId: null, period: 'this_year', days: 30, fromColumnId: null, toColumnId: null },
  andWithin: { on: false, columnId: null, period: 'to_today', days: 30 },
  archived: null,
}

/** Whether a summary counts archived linked records: as chosen, or for a new one, a total does */
export function countsArchived(d: Pick<SummaryDraft, 'archived' | 'show' | 'link'>): boolean {
  if (d.link === NOTES_SOURCE || d.show === 'next_due') return false
  return d.archived ?? d.show === 'total'
}

export function summaryDraftOf(col: Pick<Column, 'column_type' | 'config'>): SummaryDraft {
  const cfg = summaryConfigOf(col)
  if (!cfg) return EMPTY_SUMMARY
  const choice = (w: SummaryConfig['where']): ChoiceDraft => w ? { on: true, columnId: w.column_id, op: w.op, values: w.values } : NO_CHOICE
  return {
    link: cfg.notes ? NOTES_SOURCE : `${cfg.link_type_id ?? ''}:${cfg.direction ?? ''}`, show: cfg.show, columnId: cfg.column_id ?? null,
    byColumnId: cfg.by_column_id ?? null, noteTypes: cfg.notes?.types ?? [],
    where: choice(cfg.where), and: choice(cfg.and),
    within: cfg.within ? {
      on: true, columnId: cfg.within.column_id ?? null, period: cfg.within.period, days: cfg.within.days ?? 30,
      fromColumnId: cfg.within.from_column_id ?? null, toColumnId: cfg.within.to_column_id ?? null,
    } : EMPTY_SUMMARY.within,
    andWithin: cfg.and_within ? { on: true, columnId: cfg.and_within.column_id, period: cfg.and_within.period, days: cfg.and_within.days ?? 30 } : EMPTY_SUMMARY.andWithin,
    archived: cfg.archived === true,
  }
}

/** The draft as stored settings, or what's still to choose */
export function summaryFromDraft(d: SummaryDraft): { ok: true; summary: SummaryConfig } | { ok: false; error: string } {
  const notes = d.link === NOTES_SOURCE
  const [typeId, direction] = d.link.split(':')
  if (!notes && (!typeId || (direction !== 'forward' && direction !== 'backward'))) return { ok: false, error: 'Choose the link to sum up.' }
  if (notes && d.noteTypes.length === 0) return { ok: false, error: 'Choose which kinds count.' }
  if (!notes && d.show !== 'count' && d.columnId === null) return { ok: false, error: 'Choose which column to use.' }
  if (!notes && d.show === 'last_value' && d.byColumnId === null) return { ok: false, error: 'Choose the date that says which is the most recent.' }
  for (const w of [d.where, d.and]) {
    if (!notes && w.on && (w.columnId === null || w.values.length === 0)) return { ok: false, error: 'Choose which ones count, or turn off "Count only some of them".' }
  }
  const between = d.within.period === 'between'
  if (d.within.on && !between && !notes && d.within.columnId === null) return { ok: false, error: 'Choose the date for the period, or turn off "Only those in a period".' }
  if (d.within.on && between && (!notes && d.within.columnId === null)) return { ok: false, error: 'Choose the date for the period, or turn off "Only those in a period".' }
  if (d.within.on && between && d.within.fromColumnId === null && d.within.toColumnId === null) return { ok: false, error: 'Choose the dates the period runs between.' }
  const needsDays = d.within.period === 'last_days' || d.within.period === 'next_days'
  const within = d.within.on ? {
    within: {
      ...(!notes && d.within.columnId !== null ? { column_id: d.within.columnId } : {}), period: d.within.period,
      ...(needsDays ? { days: Math.max(1, Math.min(3650, Math.trunc(d.within.days) || 30)) } : {}),
      ...(between && d.within.fromColumnId !== null ? { from_column_id: d.within.fromColumnId } : {}),
      ...(between && d.within.toColumnId !== null ? { to_column_id: d.within.toColumnId } : {}),
    },
  } : {}
  if (notes) return { ok: true, summary: { notes: { types: d.noteTypes }, show: 'count', ...within } }
  if (d.andWithin.on && d.andWithin.columnId === null) return { ok: false, error: 'Choose the second date, or turn off "And also a second date".' }
  if (d.andWithin.on && d.within.on && d.andWithin.columnId === d.within.columnId) return { ok: false, error: 'Choose a different date for the second limit.' }
  const limitDays = d.andWithin.period === 'last_days' || d.andWithin.period === 'next_days'
  const andWithin = d.andWithin.on && d.andWithin.columnId !== null ? {
    and_within: { column_id: d.andWithin.columnId, period: d.andWithin.period, ...(limitDays ? { days: Math.max(1, Math.min(3650, Math.trunc(d.andWithin.days) || 30)) } : {}) },
  } : {}
  const choice = (w: ChoiceDraft) => w.on && w.columnId !== null ? { column_id: w.columnId, op: w.op, values: w.values } : null
  const where = choice(d.where), and = d.where.on ? choice(d.and) : null
  return {
    ok: true,
    summary: {
      link_type_id: Number(typeId), direction: direction === 'forward' ? 'forward' : 'backward', show: d.show,
      ...(d.show !== 'count' && d.columnId !== null ? { column_id: d.columnId } : {}),
      ...(d.show === 'last_value' && d.byColumnId !== null ? { by_column_id: d.byColumnId } : {}),
      ...(where ? { where } : {}),
      ...(and ? { and } : {}),
      ...within,
      ...andWithin,
      ...(countsArchived(d) ? { archived: true } : {}),
    },
  }
}

/** The links from a list and the other lists' columns (null while loading) */
export function useWorkedOutSources(gridId: number | null): WorkedOutSource[] | null {
  const [sources, setSources] = useState<WorkedOutSource[] | null>(null)
  useEffect(() => {
    if (!gridId) return
    let live = true
    void safeInvoke<WorkedOutSource[]>(IPC.COLUMN_WORKED_OUT_SOURCES, gridId).then(r => { if (live) setSources(r.ok ? r.data : []) })
    return () => { live = false }
  }, [gridId])
  return sources
}

const SHOW_LABELS: Record<SummaryShow, string> = {
  count: 'How many there are',
  total: 'The total of a number or money column',
  earliest: 'The earliest date',
  latest: 'The latest date',
  last_value: 'A value from the most recent one',
  next_due: 'The next due date of a deadline',
}

const PERIOD_LABELS: Record<SummaryPeriod, string> = {
  this_month: 'This month',
  this_year: 'This year',
  last_days: 'The last … days, up to today',
  next_days: 'The next … days, from today',
  between: 'Between two dates of this one',
}

/** The second date limit's choices, read after "And its <date> is" */
const LIMIT_LABELS: Record<SummaryLimit, string> = {
  to_today: 'today or earlier',
  from_today: 'today or later',
  this_month: 'in this month',
  this_year: 'in this year',
  last_days: 'in the last … days, up to today',
  next_days: 'in the next … days, from today',
}

const label = 'block text-base font-medium text-slate-700 dark:text-slate-300 mb-1'
const help = 'mt-1 text-base text-slate-500 dark:text-slate-400'

type SourceColumn = WorkedOutSource['columns'][number]

/** "Where Status is Active": a dropdown, status or checkbox and the values that count */
function ChoiceFields({ draft, cols, otherGridName, onChange, idBase, legend }: {
  draft: ChoiceDraft; cols: SourceColumn[]; otherGridName: string; onChange: (w: ChoiceDraft) => void; idBase: string; legend: string
}): React.ReactElement {
  const choiceCols = cols.filter(c => c.as === 'choice')
  const whereCol = cols.find(c => c.id === draft.columnId)
  return (
    <div className="space-y-2 pl-4">
      <div className="flex flex-wrap gap-2 items-end">
        <div>
          <label htmlFor={`${idBase}-wcol`} className={label}>{legend}</label>
          <select id={`${idBase}-wcol`} className="input" value={draft.columnId ?? ''}
            onChange={e => {
              const c = cols.find(x => x.id === Number(e.target.value))
              onChange({ ...draft, columnId: c ? c.id : null, values: c?.column_type === 'checkbox' ? ['true'] : [] })
            }}>
            <option value="">Choose…</option>
            {choiceCols.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={`${idBase}-wop`} className="sr-only">Is or is not</label>
          <select id={`${idBase}-wop`} className="input" value={draft.op} onChange={e => onChange({ ...draft, op: e.target.value as 'is' | 'is_not' })}>
            <option value="is">{whereCol?.column_type === 'checkbox' ? 'is ticked' : 'is'}</option>
            <option value="is_not">{whereCol?.column_type === 'checkbox' ? 'is not ticked' : 'is not'}</option>
          </select>
        </div>
      </div>
      {choiceCols.length === 0 && <p className={help}>{otherGridName} has no dropdown, status or checkbox column to choose by.</p>}
      {whereCol && whereCol.column_type !== 'checkbox' && (
        <fieldset>
          <legend className={label}>One of these</legend>
          <div className="flex flex-wrap gap-x-4">
            {(whereCol.options ?? []).map(o => (
              <label key={o} className="flex items-center gap-2 min-h-11 text-base text-slate-700 dark:text-slate-200 cursor-pointer">
                <input type="checkbox" className="w-5 h-5" checked={draft.values.includes(o)}
                  onChange={e => onChange({ ...draft, values: e.target.checked ? [...draft.values, o] : draft.values.filter(v => v !== o) })} />
                {o}
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </div>
  )
}

export function SummaryFields({ sources, draft, onChange }: {
  sources: WorkedOutSource[] | null
  draft: SummaryDraft
  onChange: (d: SummaryDraft) => void
}): React.ReactElement {
  const id = useId()
  const { t } = useVocab()
  const { active: noteKinds, label: noteLabel } = useActivityTypes()
  // This list's own dates: the ends of a period "between two dates of this one"
  const ownDates = useGridStore(useShallow(s => [...s.columns, ...s.hiddenColumns].filter(c => c.column_type === 'date')))
  if (sources === null) return <p className={help}>Loading the links…</p>
  const notes = draft.link === NOTES_SOURCE
  const src = sources.find(s => `${s.linkTypeId}:${s.direction}` === draft.link)
  const cols = src?.columns ?? []
  const valueCols = cols.filter(c => draft.show === 'total' ? c.as === 'number' || c.as === 'currency'
    : draft.show === 'last_value' ? c.column_type !== 'checkbox'
    : draft.show === 'next_due' ? c.deadline === true
    : c.as === 'date')
  const dateCols = cols.filter(c => c.as === 'date' && c.column_type === 'date')
  const records = notes ? t('activity', { many: true }) : src?.records ?? t('record', { many: true })
  const set = (patch: Partial<SummaryDraft>) => onChange({ ...draft, ...patch })
  const done = summaryFromDraft(draft)
  const nameOf = (cid: number | undefined) => (cid === undefined ? null : cols.find(c => c.id === cid)?.name ?? null)
  const ownName = (cid: number | undefined) => (cid === undefined ? null : ownDates.find(c => c.id === cid)?.name ?? null)
  const showSource = notes || !!src

  return (
    <div className="space-y-3">
      <div>
        <label htmlFor={`${id}-link`} className={label}>Linked through</label>
        <select id={`${id}-link`} className="input" value={draft.link}
          onChange={e => onChange({ ...EMPTY_SUMMARY, show: e.target.value === NOTES_SOURCE ? 'count' : draft.show, link: e.target.value })}>
          <option value="">Choose a link…</option>
          {sources.map(s => <option key={`${s.linkTypeId}:${s.direction}`} value={`${s.linkTypeId}:${s.direction}`}>{s.label} ({s.otherGridName})</option>)}
          <option value={NOTES_SOURCE}>This {t('record')}'s own {t('activity', { many: true })}</option>
        </select>
        {sources.length === 0 && !notes && <p className={help}>This {t('list')} isn't linked to another one yet. Add a link column to sum one up, or count this {t('record')}'s own {t('activity', { many: true })}.</p>}
      </div>
      {notes ? (
        <fieldset>
          <legend className={label}>Count the {t('activity', { many: true })} of these kinds</legend>
          <div className="flex flex-wrap gap-x-4">
            {noteKinds.map(nt => (
              <label key={nt.key} className="flex items-center gap-2 min-h-11 text-base text-slate-700 dark:text-slate-200 cursor-pointer">
                <input type="checkbox" className="w-5 h-5" checked={draft.noteTypes.includes(nt.key)}
                  onChange={e => set({ noteTypes: e.target.checked ? [...draft.noteTypes, nt.key] : draft.noteTypes.filter(k => k !== nt.key) })} />
                {nt.label}
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <div>
          <label htmlFor={`${id}-show`} className={label}>Show</label>
          <select id={`${id}-show`} className="input" value={draft.show}
            onChange={e => set({ show: e.target.value as SummaryShow, columnId: null, byColumnId: null })}>
            {(Object.keys(SHOW_LABELS) as SummaryShow[]).map(s => <option key={s} value={s}>{SHOW_LABELS[s]}</option>)}
          </select>
        </div>
      )}
      {!notes && draft.show !== 'count' && src && (
        <div>
          <label htmlFor={`${id}-col`} className={label}>{draft.show === 'total' ? 'Add up' : draft.show === 'last_value' ? 'Show its' : draft.show === 'next_due' ? 'The next due date of' : 'Of the date'}</label>
          <select id={`${id}-col`} className="input" value={draft.columnId ?? ''} onChange={e => set({ columnId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">Choose a column of {src.otherGridName}…</option>
            {valueCols.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          {valueCols.length === 0 && <p className={help}>{src.otherGridName} has no {draft.show === 'total' ? 'number or money' : draft.show === 'next_due' ? 'column with a deadline rule' : 'date'} column to use.</p>}
          {draft.show === 'next_due' && <p className={help}>The soonest date it is due among the linked {records}, worked out the same way as everywhere else (each one's own rule, "only when", done dates and extensions). Overdue ones count; paused and finished ones don't. It can have a deadline rule of its own, and be used in reports and letters like any date.</p>}
        </div>
      )}
      {!notes && draft.show === 'last_value' && src && (
        <div>
          <label htmlFor={`${id}-by`} className={label}>The most recent by</label>
          <select id={`${id}-by`} className="input" value={draft.byColumnId ?? ''} onChange={e => set({ byColumnId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">Choose a date…</option>
            {dateCols.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <p className={help}>The linked {records} with the latest date here is the one shown; those with this date blank are left out.</p>
        </div>
      )}
      {showSource && (
        <>
          {!notes && src && (
            <>
              <ToggleRow label="Count only some of them" description={`Only the linked ${records} where a choice is, or isn't, one you pick.`}
                checked={draft.where.on} onChange={on => set({ where: { ...draft.where, on }, ...(on ? {} : { and: NO_CHOICE }) })} />
              {draft.where.on && (
                <>
                  <ChoiceFields draft={draft.where} cols={cols} otherGridName={src.otherGridName} onChange={where => set({ where })} idBase={`${id}-w`} legend="Where" />
                  <ToggleRow label="And also where" description={`A second choice: only the linked ${records} that match both count.`}
                    checked={draft.and.on} onChange={on => set({ and: { ...draft.and, on } })} />
                  {draft.and.on && <ChoiceFields draft={draft.and} cols={cols} otherGridName={src.otherGridName} onChange={and => set({ and })} idBase={`${id}-a`} legend="And where" />}
                </>
              )}
            </>
          )}
          <ToggleRow label="Only those in a period" description={notes
            ? `Only the ${records} that happened in the period.`
            : `Only the linked ${records} whose date falls in the period, worked out from today each time.`}
            checked={draft.within.on} onChange={on => set({ within: { ...draft.within, on } })} />
          {draft.within.on && (
            <div className="flex flex-wrap gap-2 items-end pl-4">
              {!notes && (
                <div>
                  <label htmlFor={`${id}-dcol`} className={label}>Whose</label>
                  <select id={`${id}-dcol`} className="input" value={draft.within.columnId ?? ''} onChange={e => set({ within: { ...draft.within, columnId: e.target.value ? Number(e.target.value) : null } })}>
                    <option value="">Choose a date…</option>
                    {dateCols.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
              )}
              <div>
                <label htmlFor={`${id}-period`} className={label}>is in</label>
                <select id={`${id}-period`} className="input" value={draft.within.period} onChange={e => set({ within: { ...draft.within, period: e.target.value as SummaryPeriod } })}>
                  {SUMMARY_PERIODS.map(p => <option key={p} value={p}>{PERIOD_LABELS[p]}</option>)}
                </select>
              </div>
              {(draft.within.period === 'last_days' || draft.within.period === 'next_days') && (
                <div className="w-28">
                  <label htmlFor={`${id}-days`} className={label}>Days</label>
                  <input id={`${id}-days`} className="input" inputMode="numeric" value={String(draft.within.days)}
                    onChange={e => set({ within: { ...draft.within, days: Number(e.target.value.replace(/\D/g, '')) || 0 } })} />
                </div>
              )}
              {draft.within.period === 'between' && (
                <>
                  <div>
                    <label htmlFor={`${id}-from`} className={label}>From this one's</label>
                    <select id={`${id}-from`} className="input" value={draft.within.fromColumnId ?? ''} onChange={e => set({ within: { ...draft.within, fromColumnId: e.target.value ? Number(e.target.value) : null } })}>
                      <option value="">No start</option>
                      {ownDates.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor={`${id}-to`} className={label}>To this one's</label>
                    <select id={`${id}-to`} className="input" value={draft.within.toColumnId ?? ''} onChange={e => set({ within: { ...draft.within, toColumnId: e.target.value ? Number(e.target.value) : null } })}>
                      <option value="">No end</option>
                      {ownDates.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                  <p className={`${help} w-full`}>{t('record', { article: true, cap: true })} with one of these dates blank counts from the start, or to the end, without it.</p>
                </>
              )}
            </div>
          )}
          {!notes && src && (
            <ToggleRow label="And also a second date" description={`Only the linked ${records} whose second date is also in its limit: ending today or later and already started, say.`}
              checked={draft.andWithin.on} onChange={on => set({ andWithin: { ...draft.andWithin, on } })} />
          )}
          {!notes && src && draft.andWithin.on && (
            <div className="flex flex-wrap gap-2 items-end pl-4" data-testid="summary-and-within">
              <div>
                <label htmlFor={`${id}-acol`} className={label}>And its</label>
                <select id={`${id}-acol`} className="input" value={draft.andWithin.columnId ?? ''} onChange={e => set({ andWithin: { ...draft.andWithin, columnId: e.target.value ? Number(e.target.value) : null } })}>
                  <option value="">Choose a date…</option>
                  {dateCols.filter(c => !draft.within.on || c.id !== draft.within.columnId).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor={`${id}-alimit`} className={label}>is</label>
                <select id={`${id}-alimit`} className="input" value={draft.andWithin.period} onChange={e => set({ andWithin: { ...draft.andWithin, period: SUMMARY_LIMITS.find(p => p === e.target.value) ?? 'to_today' } })}>
                  {SUMMARY_LIMITS.map(p => <option key={p} value={p}>{LIMIT_LABELS[p]}</option>)}
                </select>
              </div>
              {(draft.andWithin.period === 'last_days' || draft.andWithin.period === 'next_days') && (
                <div className="w-28">
                  <label htmlFor={`${id}-adays`} className={label}>Days</label>
                  <input id={`${id}-adays`} className="input" inputMode="numeric" value={String(draft.andWithin.days)}
                    onChange={e => set({ andWithin: { ...draft.andWithin, days: Number(e.target.value.replace(/\D/g, '')) || 0 } })} />
                </div>
              )}
              <p className={`${help} w-full`}>One with this date blank doesn&apos;t count.</p>
            </div>
          )}
          {!notes && src && draft.show !== 'next_due' && (
            <ToggleRow label={`Also count archived ${records}`} description={countsArchived(draft)
              ? `Archived ${records} count too, so archiving an old payment or charge doesn't change the ${draft.show === 'total' ? 'total' : 'answer'}. Only the Trash takes one out.`
              : `Archived ${records} and those in the Trash don't count.`}
              checked={countsArchived(draft)} onChange={on => set({ archived: on })} />
          )}
        </>
      )}
      <p className="text-base text-slate-700 dark:text-slate-200" data-testid="summary-explained">
        {done.ok
          ? describeSummary(done.summary, {
            link: src?.label ?? null, column: nameOf(done.summary.column_id), whereColumn: nameOf(done.summary.where?.column_id), withinColumn: nameOf(done.summary.within?.column_id),
            andColumn: nameOf(done.summary.and?.column_id), byColumn: nameOf(done.summary.by_column_id), andWithinColumn: nameOf(done.summary.and_within?.column_id),
            fromColumn: ownName(done.summary.within?.from_column_id), toColumn: ownName(done.summary.within?.to_column_id),
            noteKinds: done.summary.notes ? done.summary.notes.types.map(noteLabel).join(' or ') : null,
          }, records)
          : done.error}
      </p>
    </div>
  )
}

// ── Calculated ───────────────────────────────────────────────────────────────

export interface FormulaDraft { text: string; result: FormulaResult; decimals: number; blankZero?: boolean }

export const EMPTY_FORMULA: FormulaDraft = { text: '', result: 'number', decimals: 2, blankZero: false }

/** A calculated column's settings as the box shows them: names, not ids */
export function formulaDraftOf(col: Pick<Column, 'column_type' | 'config'>, columns: Column[]): FormulaDraft {
  const cfg = formulaConfigOf(col)
  if (!cfg) return EMPTY_FORMULA
  return { text: formulaText(cfg.expr, formulaColumns(columns)), result: cfg.result, decimals: cfg.decimals, blankZero: cfg.blank_zero === true }
}

/** How a column's name is put into the box: bare when it reads back as that column, else in [ ] */
function nameToInsert(c: FormulaColumn, all: FormulaColumn[]): string {
  const bare = c.name.trim()
  const back = parseFormula(bare, all.map(x => ({ ...x, kind: 'number' as const })))
  return back.ok && back.ast.t === 'col' && back.ast.id === c.id && !/[[\]]/.test(bare) ? bare : `[${bare}]`
}

export function FormulaFields({ columns, selfId, draft, onChange }: {
  /** The list's columns, hidden ones too */
  columns: Column[]
  /** The column being changed (null while adding one) */
  selfId: number | null
  draft: FormulaDraft
  onChange: (d: FormulaDraft) => void
}): React.ReactElement {
  const id = useId()
  const boxRef = useRef<HTMLInputElement>(null)
  const fc = useMemo(() => formulaColumns(columns), [columns])
  const usable = fc.filter(c => c.kind && c.id !== selfId)
  const parsed = draft.text.trim() ? parseFormula(draft.text, fc, selfId ?? undefined) : null
  const insert = (piece: string) => {
    const el = boxRef.current
    const start = el?.selectionStart ?? draft.text.length
    const end = el?.selectionEnd ?? draft.text.length
    const before = draft.text.slice(0, start), after = draft.text.slice(end)
    const glue = `${before && !/\s$/.test(before) ? ' ' : ''}${piece}${after && !/^\s/.test(after) ? ' ' : ''}`
    onChange({ ...draft, text: before + glue + after })
    requestAnimationFrame(() => { el?.focus(); const at = before.length + glue.length; el?.setSelectionRange(at, at) })
  }

  return (
    <div className="space-y-3">
      <div>
        <label htmlFor={`${id}-text`} className={label}>Work out</label>
        <input id={`${id}-text`} ref={boxRef} className="input font-mono" value={draft.text} autoComplete="off" spellCheck={false}
          placeholder="e.g. (This reading - Last reading) × Rate"
          aria-describedby={`${id}-check ${id}-help`} aria-invalid={parsed && !parsed.ok ? true : undefined}
          onChange={e => onChange({ ...draft, text: e.target.value })} />
        <p id={`${id}-help`} className={help}>Use column names, numbers, + − × ÷ and brackets. One date minus another gives the days between them; Today is today&apos;s date, so Today − Due date gives the days late.</p>
        {parsed && !parsed.ok && <p id={`${id}-check`} role="alert" className="mt-1 text-base text-red-700 dark:text-red-300" data-testid="formula-error">{parsed.error}</p>}
        {parsed?.ok && <p id={`${id}-check`} className="mt-1 text-base text-green-700 dark:text-green-300" data-testid="formula-ok">Pulse can work this out.</p>}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <label htmlFor={`${id}-pick`} className={label}>Put in a column</label>
          <select id={`${id}-pick`} className="input" value="" onChange={e => {
            const c = usable.find(x => x.id === Number(e.target.value))
            if (c) insert(nameToInsert(c, fc))
          }}>
            <option value="">Choose…</option>
            {usable.map(c => <option key={c.id} value={c.id}>{c.name}{c.kind === 'date' ? ' (date)' : ''}</option>)}
          </select>
        </div>
        <SecondaryButton size="compact" onClick={() => insert('Today')} title="Today's date, worked out on the day it's read">Today</SecondaryButton>
        {([['+', 'Plus'], ['−', 'Minus'], ['×', 'Times'], ['÷', 'Divided by'], ['(', 'Open bracket'], [')', 'Close bracket']] as const).map(([sym, name]) => (
          <SecondaryButton key={sym} size="compact" aria-label={name} onClick={() => insert(sym)}>{sym}</SecondaryButton>
        ))}
      </div>
      <div className="flex flex-wrap gap-3">
        <div>
          <label htmlFor={`${id}-result`} className={label}>Show it as</label>
          <select id={`${id}-result`} className="input" value={draft.result} onChange={e => onChange({ ...draft, result: e.target.value as FormulaResult })}>
            <option value="number">A number</option>
            <option value="currency">Money ($)</option>
          </select>
        </div>
        {draft.result === 'number' && (
          <div>
            <label htmlFor={`${id}-dec`} className={label}>Decimal places</label>
            <select id={`${id}-dec`} className="input" value={draft.decimals} onChange={e => onChange({ ...draft, decimals: Number(e.target.value) })}>
              {Array.from({ length: FORMULA_MAX_DECIMALS + 1 }, (_, i) => <option key={i} value={i}>{i === 0 ? 'None (a whole number)' : i}</option>)}
            </select>
          </div>
        )}
      </div>
      <ToggleRow label="Treat a blank as 0" description="A blank number it uses counts as 0, so optional charges still add up. Off: it stays blank until everything it uses is filled in."
        checked={draft.blankZero === true} onChange={on => onChange({ ...draft, blankZero: on })} />
      <p className={help}>It's worked out again whenever something it uses changes, and stays blank while {draft.blankZero ? 'a date it uses' : 'one of them'} is blank or it would divide by zero.</p>
    </div>
  )
}

/** The draft as stored settings (canonical [#id] text), or the problem to fix */
export function formulaFromDraft(d: FormulaDraft, columns: Column[], selfId: number | null): { ok: true; formula: { expr: string; result: FormulaResult; decimals: number; blank_zero?: boolean } } | { ok: false; error: string } {
  const p = parseFormula(d.text, formulaColumns(columns), selfId ?? undefined)
  if (!p.ok) return { ok: false, error: p.error }
  return { ok: true, formula: { expr: p.canonical, result: d.result, decimals: d.result === 'currency' ? 2 : d.decimals, ...(d.blankZero ? { blank_zero: true } : {}) } }
}
