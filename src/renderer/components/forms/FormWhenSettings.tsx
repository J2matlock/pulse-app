/**
 * Two choices the form builder's "also" settings share (forms, second round):
 * "Only when" an answer on this form is one of some choices, and on which
 * saves a move or emptying happens.
 */
import React from 'react'
import { whenable, whenPhrase, FORM_ONS, type FormOn, type FormWhen } from '../../../shared/forms'
import { columnOptionLabels } from '../../../shared/stages'
import type { Column } from '../../../shared/types'

const small = 'block text-base font-medium text-slate-700 dark:text-slate-200'

/** A question a condition can be on: a dropdown, status or checkbox asked on this form, and what it's called there */
export interface WhenQuestion { column: Column; label: string }

/** The questions on a form a condition can be on */
export function whenQuestions(fields: Array<{ kind: string; columnId?: number; label?: string }>, colById: Map<number, Column>): WhenQuestion[] {
  return fields.flatMap(f => {
    const c = f.kind === 'column' && f.columnId !== undefined ? colById.get(f.columnId) : undefined
    return c && whenable(c.column_type) ? [{ column: c, label: f.label || c.name }] : []
  })
}

/** A condition in words, with the question as the form names it; null when its question isn't on the form */
export function whenText(when: FormWhen | undefined, questions: WhenQuestion[]): string | undefined {
  if (!when) return undefined
  const q = questions.find(x => x.column.id === when.columnId)
  return q ? whenPhrase(when, q.label, q.column.column_type) : undefined
}

const choicesOf = (c: Column): Array<{ value: string; label: string }> =>
  c.column_type === 'checkbox' ? [{ value: 'true', label: 'Ticked' }, { value: 'false', label: 'Not ticked' }] : columnOptionLabels(c).map(v => ({ value: v, label: v }))

/** "Only when <question> is one of …": no question chosen means always */
export function FormWhenSettings({ id, questions, when, onChange }: {
  /** Makes the controls' ids unique on the page */
  id: string
  questions: WhenQuestion[]
  when: FormWhen | undefined
  onChange: (when: FormWhen | undefined) => void
}): React.ReactElement | null {
  if (!questions.length && !when) return null
  const q = when ? questions.find(x => x.column.id === when.columnId) : undefined
  return (
    <div className="space-y-2">
      <label className="block" htmlFor={`${id}-when`}>
        <span className={small}>Only when</span>
        <select id={`${id}-when`} className="input w-full" value={q ? q.column.id : ''}
          onChange={e => {
            const next = questions.find(x => x.column.id === Number(e.target.value))
            // A new question starts with no answers picked; nothing happens until one is
            onChange(next ? { columnId: next.column.id, values: [] } : undefined)
          }}>
          <option value="">Always</option>
          {questions.map(x => <option key={x.column.id} value={x.column.id}>{x.label} is…</option>)}
        </select>
      </label>
      {q && (
        <fieldset>
          <legend className={small}>{q.label} is</legend>
          <div className="flex flex-wrap gap-x-4">
            {choicesOf(q.column).map(o => (
              <label key={o.value} className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 cursor-pointer" style={{ minHeight: 44 }}>
                <input type="checkbox" className="w-5 h-5" checked={when!.values.includes(o.value)}
                  onChange={e => onChange({ columnId: q.column.id, values: e.target.checked ? [...when!.values, o.value] : when!.values.filter(v => v !== o.value) })} />
                {o.label}
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </div>
  )
}

/** A condition that can be saved: a question and at least one answer */
export const whenReady = (when: FormWhen | undefined): boolean => !when || when.values.length > 0

const ON_LABEL = (a: string): Record<FormOn, string> => ({
  add: `Only when the form adds ${a}`,
  first: `When the form adds ${a}, or the first time it is saved on one`,
  every: 'Every time the form is saved',
})

/** On which saves a move or emptying happens */
export function FormOnSelect({ id, on, recordArticle, onChange }: {
  id: string
  on: FormOn
  /** The form's own list's record word with its article ("a payment") */
  recordArticle: string
  onChange: (on: FormOn) => void
}): React.ReactElement {
  const labels = ON_LABEL(recordArticle)
  return (
    <label className="block" htmlFor={`${id}-on`}>
      <span className={small}>When to do it</span>
      <select id={`${id}-on`} className="input w-full" value={on} onChange={e => onChange(FORM_ONS.find(o => o === e.target.value) ?? 'add')}>
        {FORM_ONS.map(o => <option key={o} value={o}>{labels[o]}</option>)}
      </select>
    </label>
  )
}
