/**
 * The top of a column's settings: "What this column is for" (its description,
 * shown when you point at its name, on the record page and on forms) and
 * "Start new … with" (the value a new record starts with, typed to the
 * column: today or blank for a date, one of the choices, ticked or not, a
 * number). Each saves when you leave it; main checks both again
 * (shared/columnDefault.ts). Summary and calculated columns are worked out,
 * so they get no starting value.
 */
import React, { useEffect, useId, useState } from 'react'
import type { Column } from '../../../shared/types'
import { DESCRIPTION_MAX, DEFAULT_MAX, TODAY_DEFAULT, defaultProblem, takesDefault } from '../../../shared/columnDefault'
import { columnOptionLabels } from '../../../shared/stages'
import { useVocab } from '../../hooks/useVocab'

export interface ColumnAboutFieldsProps {
  column: Column
  /** Save a change to the column; resolves to whether it saved */
  onSave: (updates: Partial<Column>) => Promise<boolean>
}

const labelClass = 'block text-base font-semibold text-slate-800 dark:text-slate-100 mb-1'
const hintClass = 'text-base text-slate-600 dark:text-slate-300 mt-1'

export function ColumnAboutFields({ column, onSave }: ColumnAboutFieldsProps): React.ReactElement {
  const { t } = useVocab()
  const ids = useId()
  const [description, setDescription] = useState(column.description ?? '')
  const [start, setStart] = useState(column.default_value ?? '')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { setDescription(column.description ?? '') }, [column.description])
  useEffect(() => { setStart(column.default_value ?? '') }, [column.default_value])

  const saveDescription = () => {
    if (description.trim() === (column.description ?? '').trim()) return
    void onSave({ description: description.trim() || null })
  }
  const saveStart = (value: string) => {
    const v = value.trim()
    if (v === (column.default_value ?? '').trim()) { setError(null); return }
    const problem = defaultProblem({ ...column, default_value: v }, v)
    if (problem) { setError(problem); return }
    setError(null)
    void onSave({ default_value: v || null }).then(saved => { if (!saved) setStart(column.default_value ?? '') })
  }

  const type = column.column_type
  const startLabel = `Start new ${t('record', { many: true })} with`
  const choose = (value: string) => { setStart(value); saveStart(value) }
  let startInput: React.ReactNode = null
  if (takesDefault(type)) {
    const id = `${ids}-start`
    if (type === 'date') {
      const v = start.trim().toLowerCase() === TODAY_DEFAULT ? TODAY_DEFAULT : start.trim()
      startInput = (
        <select id={id} className="input w-full" value={v} onChange={e => choose(e.target.value)}>
          <option value="">Nothing (leave it blank)</option>
          <option value={TODAY_DEFAULT}>The day it's added</option>
          {v && v !== TODAY_DEFAULT && <option value={v}>{v}</option>}
        </select>
      )
    } else if (type === 'checkbox') {
      startInput = (
        <select id={id} className="input w-full" value={start === 'true' || start === '1' ? 'true' : ''} onChange={e => choose(e.target.value)}>
          <option value="">Not ticked</option>
          <option value="true">Ticked</option>
        </select>
      )
    } else if (type === 'dropdown' || type === 'status') {
      const options = columnOptionLabels(column)
      startInput = (
        <select id={id} className="input w-full" value={start} onChange={e => choose(e.target.value)}>
          <option value="">Nothing (leave it blank)</option>
          {options.map(o => <option key={o} value={o}>{o}</option>)}
          {start && !options.includes(start) && <option value={start}>{start}</option>}
        </select>
      )
    } else {
      const numeric = type === 'number' || type === 'currency'
      startInput = (
        <input id={id} className="input w-full" value={start} maxLength={DEFAULT_MAX} inputMode={numeric ? 'decimal' : undefined}
          placeholder="Leave blank to start empty"
          onChange={e => setStart(e.target.value)} onBlur={() => saveStart(start)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveStart(start) } }} />
      )
    }
  }

  return (
    <div className="mb-3 space-y-4" data-testid="column-about">
      <div>
        <label htmlFor={`${ids}-about`} className={labelClass}>What this column is for</label>
        <textarea id={`${ids}-about`} className="input w-full" rows={2} maxLength={DESCRIPTION_MAX} value={description}
          placeholder="A sentence for whoever fills it in"
          onChange={e => setDescription(e.target.value)} onBlur={saveDescription} />
        <p className={hintClass}>Shown when you point at the column's name, on each {t('record')}'s page and on forms.</p>
      </div>
      {startInput && (
        <div>
          <label htmlFor={`${ids}-start`} className={labelClass}>{startLabel}</label>
          {startInput}
          <p className={hintClass}>A new {t('record')} added in the {t('list')}, on a page or with a form starts with this. It never replaces a value.</p>
          {error && <p role="alert" className="text-base text-red-600 dark:text-red-400 mt-1">{error}</p>}
        </div>
      )}
    </div>
  )
}
