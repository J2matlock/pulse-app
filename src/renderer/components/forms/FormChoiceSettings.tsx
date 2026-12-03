/**
 * A dropdown question's "Fix or limit the answer" setting (forms, second
 * round): any of the column's choices (the usual), always one answer (the
 * question isn't shown, the answer is always saved), or only some choices.
 */
import React from 'react'
import { choicesPhrase } from '../../../shared/forms'
import { columnOptionLabels, stageConfigOf } from '../../../shared/stages'
import type { Column } from '../../../shared/types'
import { MoreSettings } from '../settings/MoreSettings'

const small = 'block text-base font-medium text-slate-700 dark:text-slate-200'

type Mode = 'any' | 'fixed' | 'offer'

export function FormChoiceSettings({ title, column, fixed, offer, onChange }: {
  title: string
  column: Column
  fixed: string | undefined
  offer: string[] | undefined
  onChange: (next: { fixed?: string; offer?: string[] }) => void
}): React.ReactElement {
  const options = columnOptionLabels(column)
  const [mode, setMode] = React.useState<Mode>(fixed !== undefined ? 'fixed' : offer ? 'offer' : 'any')
  // The stage can't be set by a fixed answer: a move does that, with its date, checklist and note
  const canFix = stageConfigOf(column) === null
  const id = `form-choice-${column.id}`
  const sentence = choicesPhrase({ ...(fixed !== undefined ? { fixed } : {}), ...(offer ? { offer } : {}) })
  return (
    <MoreSettings label="Fix or limit the answer" changed={fixed !== undefined || !!offer} data-testid="form-choice">
      <div className="space-y-3">
        <label className="block" htmlFor={`${id}-mode`}>
          <span className={small}>What {title} can be</span>
          <select id={`${id}-mode`} className="input w-full" value={mode} onChange={e => {
            const m = (['any', 'fixed', 'offer'] as const).find(x => x === e.target.value) ?? 'any'
            setMode(m)
            onChange(m === 'offer' ? { offer: options } : {})
          }}>
            <option value="any">Any of its choices</option>
            {canFix && <option value="fixed">Always the same answer</option>}
            <option value="offer">Only some of its choices</option>
          </select>
        </label>
        {mode === 'fixed' && (
          <label className="block" htmlFor={`${id}-fixed`}>
            <span className={small}>Always save</span>
            <select id={`${id}-fixed`} className="input w-full" value={fixed ?? ''} onChange={e => onChange(e.target.value ? { fixed: e.target.value } : {})}>
              <option value="">Choose…</option>
              {options.map(o => <option key={o} value={o}>{o}</option>)}
            </select>
          </label>
        )}
        {mode === 'offer' && (
          <fieldset>
            <legend className={small}>Offer only</legend>
            <div className="flex flex-wrap gap-x-4">
              {options.map(o => (
                <label key={o} className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 cursor-pointer" style={{ minHeight: 44 }}>
                  <input type="checkbox" className="w-5 h-5" checked={(offer ?? []).includes(o)}
                    onChange={e => {
                      const next = e.target.checked ? options.filter(x => x === o || (offer ?? []).includes(x)) : (offer ?? []).filter(x => x !== o)
                      onChange(next.length ? { offer: next } : {})
                    }} />
                  {o}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {sentence && <p className="text-base text-slate-600 dark:text-slate-300" data-testid="form-choice-sentence">{sentence}.</p>}
        {mode === 'offer' && !offer && <p className="text-base text-slate-600 dark:text-slate-300">Tick at least one answer to offer.</p>}
      </div>
    </MoreSettings>
  )
}
