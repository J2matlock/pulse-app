/**
 * A form's "Also move a linked record" setting, and "Also move this record"
 * (forms, second round): on saving, the record at the other end of one of the
 * list's links, or the record the form is filled in on, moves to a stage, the
 * same move a drag on the board makes. When it happens (only when the form
 * adds a record, also the first time it's saved on one, or every time) and
 * "only when" an answer is one of some choices are part of it. Tucked behind
 * a disclosure like the questions' "Also update a linked record"; it opens by
 * itself when the form already has it.
 */
import React, { useEffect, useState } from 'react'
import { movePhrase, onPhrase, type FormMove, type FormOn, type FormWhen } from '../../../shared/forms'
import { stageColumnOf, stageConfigOf } from '../../../shared/stages'
import type { Column } from '../../../shared/types'
import { MoreSettings } from '../settings/MoreSettings'
import { SecondaryButton } from '../ui/Button'
import { useVocabByList } from '../../hooks/useVocab'
import type { AlsoLinkChoice } from './FormAlsoSettings'
import { FormOnSelect, FormWhenSettings, whenReady, whenText, type WhenQuestion } from './FormWhenSettings'

const small = 'block text-base font-medium text-slate-700 dark:text-slate-200'

/** A new move happens the first time the form is saved on a record too; one kept before that was a choice keeps "only when it adds" */
const NEW_MOVE_ON: FormOn = 'first'

export function FormMoveSettings({ label, gridId, move, links, self, otherColumns, ensureOther, questions, dateQuestions = [], onChange }: {
  label: string
  /** The form's own list, for its words */
  gridId: number
  move: FormMove | undefined
  links: AlsoLinkChoice[]
  /** Set: the move is of the record the form is filled in on (this list's columns, its stage among them) */
  self?: { columns: Column[] }
  otherColumns: (gridId: number) => Column[] | undefined
  ensureOther: (gridId: number) => void
  /** Questions on the form a condition can be on */
  questions: WhenQuestion[]
  /** Date questions on the form, whose answer the stage can fill in its date with */
  dateQuestions?: WhenQuestion[]
  onChange: (move: FormMove | undefined) => void
}): React.ReactElement {
  const tFor = useVocabByList()
  const [linkColumnId, setLinkColumnId] = useState(move?.linkColumnId ?? 0)
  const [stage, setStage] = useState(move?.stage ?? '')
  const [onlyFrom, setOnlyFrom] = useState<string[]>(move?.onlyFrom ?? [])
  const [on, setOn] = useState<FormOn>(move ? move.on ?? 'add' : NEW_MOVE_ON)
  const [when, setWhen] = useState<FormWhen | undefined>(move?.when)
  const [dateFrom, setDateFrom] = useState<number | undefined>(move?.dateFromColumnId)

  // Every linked list's columns, to know which have a board to move along
  const others = self ? '' : links.map(l => l.info.otherGridId).join(',')
  useEffect(() => { for (const id of others.split(',').filter(Boolean)) ensureOther(Number(id)) }, [others, ensureOther])

  const stagesIn = (columns: Column[]): string[] => {
    const col = stageColumnOf(columns)
    return col ? stageConfigOf(col)?.options.map(o => o.value) ?? [] : []
  }
  const stagesOf = (otherGridId: number): string[] => stagesIn(otherColumns(otherGridId) ?? [])
  const movable = self ? [] : links.filter(l => stagesOf(l.info.otherGridId).length > 0)
  const link = movable.find(l => l.column.id === linkColumnId)
  const stages = self ? stagesIn(self.columns) : link ? stagesOf(link.info.otherGridId) : []
  // The date the chosen stage fills in when it's entered (its "When moved here" date), if it has one
  const stageColumns = self ? self.columns : link ? otherColumns(link.info.otherGridId) ?? [] : []
  const stageCol = stageColumnOf(stageColumns)
  const stampId = stageCol ? stageConfigOf(stageCol)?.options.find(o => o.value === stage)?.onEnter?.stampColumnId : undefined
  const stampName = stampId !== undefined ? stageColumns.find(c => c.id === stampId)?.name : undefined
  const otherWord = self ? tFor(gridId)('record') : link ? tFor(link.info.otherGridId)('record') : ''
  const ready = self || link
  const id = `form-move-${self ? 'self' : 'link'}`

  const commit = (next: { linkColumnId: number; stage: string; onlyFrom: string[]; on: FormOn; when: FormWhen | undefined; dateFrom: number | undefined }) => {
    setLinkColumnId(next.linkColumnId); setStage(next.stage); setOnlyFrom(next.onlyFrom); setOn(next.on); setWhen(next.when); setDateFrom(next.dateFrom)
    // A date question since taken off the form isn't kept
    const date = next.dateFrom !== undefined && dateQuestions.some(q => q.column.id === next.dateFrom) ? next.dateFrom : undefined
    onChange((self || next.linkColumnId) && next.stage && whenReady(next.when)
      ? { ...(self ? {} : { linkColumnId: next.linkColumnId }), stage: next.stage, ...(next.onlyFrom.length ? { onlyFrom: next.onlyFrom } : {}), ...(next.on !== 'add' ? { on: next.on } : {}), ...(next.when ? { when: next.when } : {}), ...(date !== undefined ? { dateFromColumnId: date } : {}) }
      : undefined)
  }
  const now = { linkColumnId, stage, onlyFrom, on, when, dateFrom }
  const dateQuestion = dateQuestions.find(q => q.column.id === dateFrom)
  const toggleFrom = (s: string, checked: boolean) => commit({ ...now, onlyFrom: checked ? stages.filter(x => x === s || onlyFrom.includes(x)) : onlyFrom.filter(x => x !== s) })
  const condition = whenText(when, questions)

  return (
    <MoreSettings label={label} changed={!!move} data-testid={self ? 'form-move-self' : 'form-move'}>
      <div className="space-y-3">
        {!self && (movable.length === 0 ? (
          <p className="text-base text-slate-600 dark:text-slate-300">None of the linked {tFor(gridId)('list', { many: true })} has stages to move along.</p>
        ) : (
          <label className="block">
            <span className={small}>Link to follow for the move</span>
            <select className="input w-full" value={linkColumnId || ''} onChange={e => commit({ ...now, linkColumnId: Number(e.target.value) || 0, stage: '', onlyFrom: [] })}>
              <option value="">Choose a link…</option>
              {movable.map(l => <option key={l.column.id} value={l.column.id}>{l.column.name}</option>)}
            </select>
          </label>
        ))}
        {ready && (
          <>
            <label className="block">
              <span className={small}>{self ? `Also move this ${otherWord} to` : `Also move the linked ${otherWord} to`}</span>
              <select className="input w-full" value={stage} onChange={e => commit({ ...now, stage: e.target.value, onlyFrom: onlyFrom.filter(x => x !== e.target.value) })}>
                <option value="">Choose a stage…</option>
                {stages.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            {stage && (
              <fieldset>
                <legend className={small}>Only when it is now in <span className="font-normal text-slate-500 dark:text-slate-400">(optional)</span></legend>
                <div className="flex flex-wrap gap-x-4">
                  {stages.filter(s => s !== stage).map(s => (
                    <label key={s} className="flex items-center gap-2 text-base text-slate-700 dark:text-slate-200 cursor-pointer" style={{ minHeight: 44 }}>
                      <input type="checkbox" className="w-5 h-5" checked={onlyFrom.includes(s)} onChange={e => toggleFrom(s, e.target.checked)} />
                      {s}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            {stage && dateQuestions.length > 0 && (
              <div data-testid={`${id}-date`}>
                <label className="block">
                  <span className={small}>Date to fill in when it moves</span>
                  <select className="input w-full" value={dateQuestion ? String(dateQuestion.column.id) : ''} onChange={e => commit({ ...now, dateFrom: e.target.value ? Number(e.target.value) : undefined })}>
                    <option value="">Today's date</option>
                    {dateQuestions.map(q => <option key={q.column.id} value={q.column.id}>The answer to "{q.label}"</option>)}
                  </select>
                </label>
                <p className="text-base text-slate-600 dark:text-slate-300 mt-1">
                  {stampName
                    ? dateQuestion
                      ? `"${stampName}" is filled in with the date answered to "${dateQuestion.label}", so something that happened on another day keeps its own date. Left blank, today's date is used.`
                      : `"${stampName}" is filled in with today's date, as when it is dragged there.`
                    : `"${stage}" doesn't fill in a date by itself, so this only matters once it does.`}
                </p>
              </div>
            )}
            {stage && <FormOnSelect id={id} on={on} recordArticle={tFor(gridId)('record', { article: true })} onChange={o => commit({ ...now, on: o })} />}
            {stage && <FormWhenSettings id={id} questions={questions} when={when} onChange={w => commit({ ...now, when: w })} />}
            {stage && (
              <p className="text-base text-slate-600 dark:text-slate-300" data-testid={self ? 'form-move-self-sentence' : 'form-move-sentence'}>
                {movePhrase({ stage, onlyFrom }, otherWord, { self: !!self, when: condition })}, as if it were dragged there on the board: its date, checklist and note come with it. This happens {onPhrase(on, tFor(gridId)('record'))}{on === 'add' ? ', never when it changes one already saved' : ''}.
                {when && !when.values.length ? ' Tick at least one answer, or choose Always.' : ''}
              </p>
            )}
          </>
        )}
        {(move || linkColumnId !== 0 || (self && stage)) && <SecondaryButton size="compact" onClick={() => commit({ linkColumnId: 0, stage: '', onlyFrom: [], on: NEW_MOVE_ON, when: undefined, dateFrom: undefined })}>Remove this setting</SecondaryButton>}
      </div>
    </MoreSettings>
  )
}
