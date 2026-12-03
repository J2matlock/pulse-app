/**
 * In the board's settings (PLAN 6b-3): "When <a number, summary or calculated
 * column> reaches / goes above / goes below <a number>, move it to: <stage>,
 * only from: <stages>" (rent owed reaches 0: back to Rented). The moves set
 * on deadline rules are listed under them, to change on their rules.
 */
import React, { useId } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import type { Column } from '../../../shared/types'
import { AUTO_MOVE_OPS, AUTO_MOVE_OP_WORDS, describeAutoMove, type AutoMove, type AutoMoveOp } from '../../../shared/autoMoves'
import { formulaInputKind } from '../../../shared/workedOut'
import { engineRuleFrom, type SequenceConfig } from '../../../shared/deadlineEngine'
import { useVocab } from '../../hooks/useVocab'
import { useAlertStore } from '../../stores/alertStore'
import { SecondaryButton, IconButton } from '../ui/Button'

export interface FigureDraft {
  columnId: number | null
  op: AutoMoveOp
  number: string
  to: string
  from: string[]
}

export function figureDrafts(moves: AutoMove[]): FigureDraft[] {
  return moves.flatMap(m => m.when === 'number' ? [{ columnId: m.columnId, op: m.op, number: String(m.number), to: m.to, from: m.from }] : [])
}

/** The drafts as moves, or the first thing missing, in words */
export function figureMovesFrom(drafts: FigureDraft[]): { ok: true; moves: AutoMove[] } | { ok: false; error: string } {
  const moves: AutoMove[] = []
  for (const d of drafts) {
    const n = Number(d.number.replace(/[$,\s]/g, ''))
    if (d.columnId === null) return { ok: false, error: 'Choose the column each move watches.' }
    if (d.number.trim() === '' || !Number.isFinite(n)) return { ok: false, error: 'Enter the number each move compares with.' }
    if (!d.to) return { ok: false, error: 'Choose where each move takes it.' }
    if (!d.from.length) return { ok: false, error: 'Tick at least one "only from" for each move.' }
    moves.push({ when: 'number', columnId: d.columnId, op: d.op, number: n, to: d.to, from: d.from })
  }
  return { ok: true, moves }
}

interface Props {
  columns: Column[]
  stages: string[]
  drafts: FigureDraft[]
  onChange: (drafts: FigureDraft[]) => void
  /** The moves set on deadline rules, listed to change there */
  deadlineMoves: AutoMove[]
}

export function AutoMoveFigureFields({ columns, stages, drafts, onChange, deadlineMoves }: Props): React.ReactElement {
  const { t } = useVocab()
  const id = useId()
  const rules = useAlertStore(s => s.rules)
  const figureColumns = columns.filter(c => formulaInputKind(c) === 'number')
  const patch = (i: number, p: Partial<FigureDraft>) => onChange(drafts.map((d, j) => j === i ? { ...d, ...p } : d))
  const name = (columnId: number) => columns.find(c => c.id === columnId)?.name ?? 'a column that was removed'
  const stepName = (m: AutoMove): string | undefined => {
    if (m.when !== 'step') return undefined
    const col = columns.find(c => c.id === m.columnId)
    let ruleId: unknown
    try { ruleId = (JSON.parse(col?.config || '{}') as { alert_rule_id?: unknown }).alert_rule_id } catch { ruleId = undefined }
    const rule = rules.find(r => r.id === Number(ruleId))
    const parsed = rule ? engineRuleFrom(rule) : null
    return parsed?.kind === 'sequence' ? (parsed.config as SequenceConfig | null)?.steps[m.step]?.label : undefined
  }

  return (
    <section className="space-y-2" aria-labelledby={`${id}-h`} data-testid="stage-auto-moves">
      <h3 id={`${id}-h`} className="text-base font-medium text-slate-800 dark:text-slate-100">Move by itself</h3>
      <p className="text-base text-slate-600 dark:text-slate-300">
        Pulse can move {t('record', { article: true })} to {t('stage', { article: true })} when a number changes, such as when what's owed reaches 0. It moves it once, as if you had dragged it, and writes {t('activity', { article: true })} saying why. If you move it back yourself, it stays there until the number goes back over the line and crosses it again.
      </p>
      {drafts.map((d, i) => (
        <div key={i} className="rounded-lg border border-slate-200 dark:border-slate-700 p-2 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={`${id}-${i}-col`} className="text-base text-slate-700 dark:text-slate-200">When</label>
            <select id={`${id}-${i}-col`} className="input w-48" value={d.columnId ?? ''} onChange={e => patch(i, { columnId: Number(e.target.value) || null })}>
              <option value="">Choose a column</option>
              {figureColumns.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <select className="input w-56" aria-label="How it compares" value={d.op} onChange={e => patch(i, { op: e.target.value as AutoMoveOp })}>
              {AUTO_MOVE_OPS.map(op => <option key={op} value={op}>{AUTO_MOVE_OP_WORDS[op]}</option>)}
            </select>
            <input type="text" inputMode="decimal" className="input w-28" aria-label="The number" value={d.number} onChange={e => patch(i, { number: e.target.value })} />
            <label htmlFor={`${id}-${i}-to`} className="text-base text-slate-700 dark:text-slate-200">move it to</label>
            <select id={`${id}-${i}-to`} className="input w-40" value={d.to} onChange={e => patch(i, { to: e.target.value, from: d.from.filter(s => s !== e.target.value) })}>
              <option value="">Choose {t('stage', { article: true })}</option>
              {stages.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
            <IconButton label="Remove this move" icon={<Trash2 className="w-4 h-4" />} onClick={() => onChange(drafts.filter((_, j) => j !== i))} />
          </div>
          <fieldset>
            <legend className="text-base text-slate-700 dark:text-slate-200">Only from</legend>
            <div className="flex flex-wrap gap-x-4">
              {stages.filter(s => s !== d.to).map(s => (
                <label key={s} className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 cursor-pointer" style={{ minHeight: 44 }}>
                  <input type="checkbox" className="w-5 h-5" checked={d.from.includes(s)}
                    onChange={e => patch(i, { from: e.target.checked ? stages.filter(x => x === s || d.from.includes(x)) : d.from.filter(x => x !== s) })} />
                  {s}
                </label>
              ))}
            </div>
          </fieldset>
        </div>
      ))}
      {figureColumns.length === 0
        ? <p className="text-sm text-slate-600 dark:text-slate-300">This {t('list')} has no number, money, summary or calculated column to watch.</p>
        : <SecondaryButton size="compact" icon={<Plus className="w-4 h-4" />}
            onClick={() => onChange([...drafts, { columnId: figureColumns[0]!.id, op: 'lte', number: '0', to: '', from: [] }])}>Add a move</SecondaryButton>}
      {deadlineMoves.length > 0 && (
        <div>
          <p className="text-base text-slate-700 dark:text-slate-200">Set on deadline rules (change them in the rule of the column):</p>
          <ul className="list-disc pl-6 text-base text-slate-600 dark:text-slate-300">
            {deadlineMoves.map((m, i) => <li key={i}>{describeAutoMove(m, { column: `"${name(m.columnId)}"`, step: stepName(m), record: t('record') })}</li>)}
          </ul>
        </div>
      )}
    </section>
  )
}
