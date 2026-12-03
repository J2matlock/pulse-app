/**
 * In the deadline rule editor (PLAN 6b-3): "When this becomes overdue, move
 * the record to: <stage>", optionally only from some stages, and for a series
 * of steps "When <step> comes due, move it to: <stage>". Shown when the rule
 * is edited from a column of a list that has a board. The moves are kept
 * with the board's settings; the editor saves them through
 * AUTO_MOVES_SET_FOR_COLUMN after the rule itself.
 */
import React, { useId, useState } from 'react'
import type { Column } from '../../../shared/types'
import { stageColumnOf, stageConfigOf } from '../../../shared/stages'
import type { AutoMove } from '../../../shared/autoMoves'
import { useVocab } from '../../hooks/useVocab'

interface Props {
  /** The list's columns (hidden ones too) */
  columns: Column[]
  /** The column the rule is on */
  columnId: number
  /** The rule's steps, when it is a series of steps */
  steps: string[] | null
  disabled?: boolean
  /** Every change, as the column's whole set of moves */
  onChange: (moves: AutoMove[]) => void
}

/** The moves a column has now, from its list's board */
export function columnAutoMoves(columns: Column[], columnId: number): AutoMove[] {
  const stage = stageColumnOf(columns)
  const cfg = stage ? stageConfigOf(stage) : null
  return (cfg?.autoMoves ?? []).filter(m => m.when !== 'number' && m.columnId === columnId)
}

export function AutoMoveRuleFields({ columns, columnId, steps, disabled, onChange }: Props): React.ReactElement | null {
  const { t } = useVocab()
  const id = useId()
  const stageCol = stageColumnOf(columns)
  const cfg = stageCol ? stageConfigOf(stageCol) : null
  const [moves, setMoves] = useState<AutoMove[]>(() => columnAutoMoves(columns, columnId))
  if (!stageCol || !cfg) return null
  const stages = cfg.options.map(o => o.value)

  const overdue = moves.find((m): m is Extract<AutoMove, { when: 'overdue' }> => m.when === 'overdue')
  const stepTo = (i: number) => moves.find((m): m is Extract<AutoMove, { when: 'step' }> => m.when === 'step' && m.step === i)?.to ?? ''
  const change = (next: AutoMove[]) => { setMoves(next); onChange(next) }

  const setOverdue = (to: string, from?: string[]) => {
    const rest = moves.filter(m => m.when !== 'overdue')
    change(to ? [...rest, { when: 'overdue', columnId, to, ...(from?.filter(s => s !== to).length ? { from: from.filter(s => s !== to) } : {}) }] : rest)
  }
  const setStep = (i: number, to: string) => {
    const rest = moves.filter(m => !(m.when === 'step' && m.step === i))
    change(to ? [...rest, { when: 'step', columnId, step: i, to }] : rest)
  }
  const toggleFrom = (s: string, on: boolean) => {
    if (!overdue) return
    const from = new Set(overdue.from ?? [])
    if (on) from.add(s); else from.delete(s)
    setOverdue(overdue.to, stages.filter(x => from.has(x)))
  }

  return (
    <fieldset className="rounded-lg border border-slate-200 dark:border-slate-600 px-3 pb-3" data-testid="rule-auto-move">
      <legend className="px-1 text-base font-medium text-slate-700 dark:text-slate-300">Move on the board by itself</legend>
      <label htmlFor={`${id}-to`} className="block text-base text-slate-700 dark:text-slate-200 mb-1">
        When this becomes overdue, move the {t('record')} to
      </label>
      <select id={`${id}-to`} className="input w-full sm:w-72" value={overdue?.to ?? ''} disabled={disabled}
        onChange={e => setOverdue(e.target.value, overdue?.from)}>
        <option value="">Don't move it</option>
        {stages.map(s => <option key={s} value={s}>{s}</option>)}
      </select>
      {overdue && (
        <fieldset className="mt-2">
          <legend className="text-base text-slate-700 dark:text-slate-200">Only when it is now in</legend>
          <div className="flex flex-wrap gap-x-4">
            {stages.filter(s => s !== overdue.to).map(s => (
              <label key={s} className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 cursor-pointer" style={{ minHeight: 44 }}>
                <input type="checkbox" className="w-5 h-5" checked={!!overdue.from?.includes(s)} disabled={disabled} onChange={e => toggleFrom(s, e.target.checked)} />
                {s}
              </label>
            ))}
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-300">Tick none to move it from any {t('stage')}.</p>
        </fieldset>
      )}
      {steps?.map((label, i) => (
        <label key={i} className="block mt-3">
          <span className="block text-base text-slate-700 dark:text-slate-200 mb-1">When “{label || `Step ${i + 1}`}” comes due, move it to</span>
          <select className="input w-full sm:w-72" value={stepTo(i)} disabled={disabled} onChange={e => setStep(i, e.target.value)}>
            <option value="">Don't move it</option>
            {stages.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
      ))}
      <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
        Pulse moves it once, when the date passes, as if you had dragged it on the board, and writes {t('activity', { article: true })} saying why.
        If you move it back yourself, it stays where you put it until the next due date passes.
      </p>
    </fieldset>
  )
}
