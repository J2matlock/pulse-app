/**
 * A form question's "Also update a linked record" setting (linked forms,
 * A1), and "Also update this record" (forms, second round): which link to
 * follow (or none, for another column of this record), which column takes
 * the answer, how, and optionally only when another answer says so. One
 * answer can go to several places ("Add another place"). Tucked behind a
 * disclosure because it is set rarely; it opens by itself when a question
 * already has it.
 */
import React, { useEffect, useState } from 'react'
import { ALSO_HOWS, MAX_ALSO, alsoFits, alsoPhrase, alsoTargetColumn, type AlsoHow, type FormAlso, type FormWhen } from '../../../shared/forms'
import type { Column } from '../../../shared/types'
import type { LinkColumnInfo } from '../../utils/linkColumns'
import { MoreSettings } from '../settings/MoreSettings'
import { SecondaryButton } from '../ui/Button'
import { useVocabByList } from '../../hooks/useVocab'
import { FormWhenSettings, whenReady, whenText, type WhenQuestion } from './FormWhenSettings'

const HOW_LABEL: Record<AlsoHow, string> = {
  copy: 'Copy this answer there',
  later: 'Keep the later date',
  subtract: 'Take this amount off',
  add: 'Add this amount on',
}

const small = 'block text-base font-medium text-slate-700 dark:text-slate-200'

export interface AlsoLinkChoice { column: Column; info: LinkColumnInfo }

/** One place being set: the link (0 while unchosen; unused for this record), the column (0), the way ('') and the condition */
interface Draft { linkColumnId: number; columnId: number; how: AlsoHow | ''; when: FormWhen | undefined }

const draftOf = (a: FormAlso): Draft => ({ linkColumnId: a.linkColumnId ?? 0, columnId: a.columnId, how: a.how, when: a.when })
const emptyDraft = (): Draft => ({ linkColumnId: 0, columnId: 0, how: '', when: undefined })

export function FormAlsoSettings({ label, title, entries, column, links, self, otherColumns, ensureOther, questions, onChange }: {
  /** The disclosure's words, with the other list's record word filled in */
  label: string
  /** The question's name, so each control says which question it belongs to */
  title: string
  /** The question's "also" entries this setting owns (linked ones, or this record's) */
  entries: FormAlso[]
  /** The column this question fills */
  column: Column
  links: AlsoLinkChoice[]
  /** Set: the entries update other columns of this record (these, with its record word) */
  self?: { columns: Column[]; recordWord: string }
  /** The other list's columns once loaded */
  otherColumns: (gridId: number) => Column[] | undefined
  /** Ask for a list's columns (read when the disclosure is first needed) */
  ensureOther: (gridId: number) => void
  /** Questions on the form a condition can be on (not this one) */
  questions: WhenQuestion[]
  onChange: (entries: FormAlso[]) => void
}): React.ReactElement {
  const [drafts, setDrafts] = useState<Draft[]>(() => (entries.length ? entries.map(draftOf) : [emptyDraft()]))
  const commit = (next: Draft[]) => {
    setDrafts(next.length ? next : [emptyDraft()])
    onChange(next.flatMap(d => (((self || d.linkColumnId) && d.columnId && d.how && whenReady(d.when))
      ? [{ ...(self ? {} : { linkColumnId: d.linkColumnId }), columnId: d.columnId, how: d.how, ...(d.when ? { when: d.when } : {}) }] : [])))
  }
  const setAt = (i: number, d: Draft) => commit(drafts.map((x, j) => (j === i ? d : x)))
  const removeAt = (i: number) => commit(drafts.filter((_, j) => j !== i))
  const complete = (d: Draft) => !!((self || d.linkColumnId) && d.columnId && d.how)
  const anySet = entries.length > 0
  return (
    <MoreSettings label={label} changed={anySet} data-testid={self ? 'form-also-self' : 'form-also'}>
      <div className="space-y-4">
        {drafts.map((d, i) => (
          <AlsoEntry key={i} index={i} title={title} draft={d} column={column} links={links} self={self} otherColumns={otherColumns} ensureOther={ensureOther}
            questions={questions} onChange={nd => setAt(i, nd)} onRemove={complete(d) || d.linkColumnId !== 0 || drafts.length > 1 ? () => removeAt(i) : null} />
        ))}
        {drafts.length < MAX_ALSO && drafts.every(complete) && (
          <SecondaryButton size="compact" onClick={() => setDrafts([...drafts, emptyDraft()])}>Add another place for this answer</SecondaryButton>
        )}
      </div>
    </MoreSettings>
  )
}

function AlsoEntry({ index, title, draft, column, links, self, otherColumns, ensureOther, questions, onChange, onRemove }: {
  index: number
  title: string
  draft: Draft
  column: Column
  links: AlsoLinkChoice[]
  self?: { columns: Column[]; recordWord: string }
  otherColumns: (gridId: number) => Column[] | undefined
  ensureOther: (gridId: number) => void
  questions: WhenQuestion[]
  onChange: (d: Draft) => void
  onRemove: (() => void) | null
}): React.ReactElement {
  const tFor = useVocabByList()
  const { linkColumnId, columnId, how } = draft
  const link = self ? undefined : links.find(l => l.column.id === linkColumnId)
  const targets = self ? self.columns : link ? otherColumns(link.info.otherGridId) : undefined
  const needsOther = link && !targets ? link.info.otherGridId : null
  useEffect(() => { if (needsOther !== null) ensureOther(needsOther) }, [needsOther, ensureOther])
  const from = column.column_type
  const target = targets?.find(c => c.id === columnId)
  const where = self ? `this ${self.recordWord}` : link?.info.otherGridName ?? ''

  // The stage isn't offered: moving it also adds its note, checklist and date, which only a stage move does
  const writable = (targets ?? []).filter(alsoTargetColumn)
  const columnChoices = writable.filter(c => (how ? alsoFits(how, from, c.column_type) : ALSO_HOWS.some(h => alsoFits(h, from, c.column_type))))
  const howChoices = ALSO_HOWS.filter(h => (target ? alsoFits(h, from, target.column_type) : writable.some(c => alsoFits(h, from, c.column_type))))
  const id = `form-also-${self ? 'self' : 'link'}-${column.id}-${index}`
  const recordWord = self ? self.recordWord : link ? tFor(link.info.otherGridId)('record') : ''
  const condition = whenText(draft.when, questions)

  return (
    <div className="space-y-3">
      {!self && (
        <label className="block">
          <span className={small}>Link to follow for {title}</span>
          <select className="input w-full" value={linkColumnId || ''} onChange={e => {
            // Another link leads to another list: the column and the way chosen no longer apply
            onChange({ ...draft, linkColumnId: Number(e.target.value) || 0, columnId: 0, how: '' })
          }}>
            <option value="">Choose a link…</option>
            {links.map(l => <option key={l.column.id} value={l.column.id}>{l.column.name}</option>)}
          </select>
        </label>
      )}
      {(self || (link && targets)) && (
        <>
          <label className="block">
            <span className={small}>{self ? `Column on this ${self.recordWord} to update` : `Column to update on ${where}`}</span>
            <select className="input w-full" value={columnId || ''} onChange={e => onChange({ ...draft, columnId: Number(e.target.value) || 0 })}>
              <option value="">Choose a column…</option>
              {columnChoices.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="block">
            <span className={small}>{self ? 'What to do there' : 'What to do with this answer'}</span>
            <select className="input w-full" value={how} onChange={e => onChange({ ...draft, how: ALSO_HOWS.find(h => h === e.target.value) ?? '' })}>
              <option value="">Choose…</option>
              {howChoices.map(h => <option key={h} value={h}>{HOW_LABEL[h]}</option>)}
            </select>
          </label>
          {columnChoices.length === 0 && <p className="text-base text-slate-600 dark:text-slate-300">Nothing on {where} can take this answer.</p>}
          {target && how && <FormWhenSettings id={id} questions={questions} when={draft.when} onChange={when => onChange({ ...draft, when })} />}
          {/* What it will do, in the words the person filling in the form sees */}
          {target && how && (
            <p className="text-base text-slate-600 dark:text-slate-300" data-testid="form-also-sentence">
              {alsoPhrase(how, target.name, recordWord, { self: !!self, when: condition })}
              {how === 'subtract' || how === 'add'
                ? condition ? '. Changing that answer later can apply or reverse the amount.' : ', once, when the amount is first entered.'
                : '.'}
              {draft.when && !draft.when.values.length ? ' Tick at least one answer, or choose Always.' : ''}
            </p>
          )}
        </>
      )}
      {onRemove && <SecondaryButton size="compact" onClick={onRemove}>Remove this setting</SecondaryButton>}
    </div>
  )
}
