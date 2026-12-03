/**
 * A form's "Also empty columns on a linked record" setting, and "Also empty
 * columns on this record" (forms, second round): on saving, columns on the
 * record at the other end of one of the list's links, or on the record the
 * form is filled in on, are emptied, as if each were cleared by hand (a link
 * column there has its links taken away). When it happens and "only when" an
 * answer is one of some choices are part of it, as for a move. Undo puts
 * every value back.
 */
import React, { useEffect, useState } from 'react'
import { alsoTargetColumn, clearPhrase, formShowsOnly, onPhrase, type FormClear, type FormOn, type FormWhen } from '../../../shared/forms'
import { stageConfigOf } from '../../../shared/stages'
import type { Column } from '../../../shared/types'
import { MoreSettings } from '../settings/MoreSettings'
import { SecondaryButton } from '../ui/Button'
import { useVocabByList } from '../../hooks/useVocab'
import { useLinkStore } from '../../stores/linkStore'
import { linkColumnInfo } from '../../utils/linkColumns'
import type { AlsoLinkChoice } from './FormAlsoSettings'
import { FormOnSelect, FormWhenSettings, whenReady, whenText, type WhenQuestion } from './FormWhenSettings'

const small = 'block text-base font-medium text-slate-700 dark:text-slate-200'

export function FormClearSettings({ label, gridId, clear, links, self, otherColumns, ensureOther, questions, onChange }: {
  label: string
  gridId: number
  clear: FormClear | undefined
  links: AlsoLinkChoice[]
  /** Set: the columns emptied are on the record the form is filled in on (this list's columns the form doesn't ask) */
  self?: { columns: Column[] }
  otherColumns: (gridId: number) => Column[] | undefined
  ensureOther: (gridId: number) => void
  /** Questions on the form a condition can be on */
  questions: WhenQuestion[]
  onChange: (clear: FormClear | undefined) => void
}): React.ReactElement {
  const tFor = useVocabByList()
  const types = useLinkStore(s => s.types)
  const [linkColumnId, setLinkColumnId] = useState(clear?.linkColumnId ?? 0)
  const [columnIds, setColumnIds] = useState<number[]>(clear?.columnIds ?? [])
  const [on, setOn] = useState<FormOn>(clear ? clear.on ?? 'add' : 'first')
  const [when, setWhen] = useState<FormWhen | undefined>(clear?.when)
  const link = links.find(l => l.column.id === linkColumnId)
  const others = self ? self.columns : link ? otherColumns(link.info.otherGridId) : undefined
  const needsOther = !self && link && !others ? link.info.otherGridId : null
  useEffect(() => { if (needsOther !== null) ensureOther(needsOther) }, [needsOther, ensureOther])
  // What a form can empty: what people enter (not the stage, a worked-out column, or the link this form follows back)
  const emptiable = (others ?? []).filter(c => !formShowsOnly(c.column_type)
    && (c.column_type === 'link' ? self || linkColumnInfo(c, types)?.type.id !== link?.info.type.id : alsoTargetColumn(c) && !(self && stageConfigOf(c))))
  const word = self ? tFor(gridId)('record') : link ? tFor(link.info.otherGridId)('record') : ''
  const ready = !!self || !!link
  const commit = (next: { linkColumnId: number; columnIds: number[]; on: FormOn; when: FormWhen | undefined }) => {
    setLinkColumnId(next.linkColumnId); setColumnIds(next.columnIds); setOn(next.on); setWhen(next.when)
    onChange((self || next.linkColumnId) && next.columnIds.length && whenReady(next.when)
      ? { ...(self ? {} : { linkColumnId: next.linkColumnId }), columnIds: next.columnIds, ...(next.on !== 'add' ? { on: next.on } : {}), ...(next.when ? { when: next.when } : {}) }
      : undefined)
  }
  const now = { linkColumnId, columnIds, on, when }
  const names = emptiable.filter(c => columnIds.includes(c.id)).map(c => c.name)
  const id = `form-clear-${self ? 'self' : 'link'}`
  return (
    <MoreSettings label={label} changed={!!clear} data-testid={self ? 'form-clear-self' : 'form-clear'}>
      <div className="space-y-3">
        {!self && (
          <label className="block">
            <span className={small}>Empty columns through the link</span>
            <select className="input w-full" value={linkColumnId || ''} onChange={e => commit({ ...now, linkColumnId: Number(e.target.value) || 0, columnIds: [] })}>
              <option value="">Choose a link…</option>
              {links.map(l => <option key={l.column.id} value={l.column.id}>{l.column.name}</option>)}
            </select>
          </label>
        )}
        {ready && others && (
          <fieldset>
            <legend className={small}>{self ? `Columns to empty on this ${word}` : `Columns to empty on ${link!.info.otherGridName}`}</legend>
            {emptiable.length === 0 && <p className="text-base text-slate-600 dark:text-slate-300">Every column that can be emptied is asked on this form.</p>}
            <div className="flex flex-wrap gap-x-4">
              {emptiable.map(c => (
                <label key={c.id} className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 cursor-pointer" style={{ minHeight: 44 }}>
                  <input type="checkbox" className="w-5 h-5" checked={columnIds.includes(c.id)}
                    onChange={e => commit({ ...now, columnIds: e.target.checked ? emptiable.filter(x => x.id === c.id || columnIds.includes(x.id)).map(x => x.id) : columnIds.filter(x => x !== c.id) })} />
                  {c.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {ready && names.length > 0 && <FormOnSelect id={id} on={on} recordArticle={tFor(gridId)('record', { article: true })} onChange={o => commit({ ...now, on: o })} />}
        {ready && names.length > 0 && <FormWhenSettings id={id} questions={questions} when={when} onChange={w => commit({ ...now, when: w })} />}
        {ready && names.length > 0 && (
          <p className="text-base text-slate-600 dark:text-slate-300" data-testid={self ? 'form-clear-self-sentence' : 'form-clear-sentence'}>
            {clearPhrase(names, word, { self: !!self, when: whenText(when, questions) })}, as if each were cleared by hand: the change is noted, and Undo puts every value back. This happens {onPhrase(on, tFor(gridId)('record'))}.
            {when && !when.values.length ? ' Tick at least one answer, or choose Always.' : ''}
          </p>
        )}
        {(clear || linkColumnId !== 0 || (self && columnIds.length > 0)) && <SecondaryButton size="compact" onClick={() => commit({ linkColumnId: 0, columnIds: [], on: 'first', when: undefined })}>Remove this setting</SecondaryButton>}
      </div>
    </MoreSettings>
  )
}
