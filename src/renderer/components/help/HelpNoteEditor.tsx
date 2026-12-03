/**
 * "Write a help note for this setup…": a help topic of your own, written in
 * the help window for the people who use this workspace ("How we take a
 * deposit"). Title, what it is, the questions people would ask, the steps
 * (each pointing at one of the setup's own lists, columns, forms, stages or
 * reports, for "Show me"), when you would do it, and optional deeper parts.
 * Saved with the workspace, found by the search like any topic, and written
 * into "Save my setup as a template file…".
 *
 * It sits inside the help window (which floats above dialogs), so it needs no
 * layer of its own; the draft is kept in the help store, so closing the window
 * doesn't lose it.
 */
import React, { useId, useState } from 'react'
import { ArrowLeft, Plus, Trash2 } from 'lucide-react'
import { useHelpStore } from '../../stores/helpStore'
import { EMPTY_STEP, noteFromDraft, targetChoices, type DraftStep, type NoteDraft } from '../../../shared/help/noteDraft'
import { TIP_WHENS, TIP_WHEN_LABELS, SECTION_LABELS } from '../../../shared/help/types'
import { PrimaryButton, SecondaryButton, IconButton } from '../ui/Button'
import { saveNote } from './helpNotes'
import { NOTE_TOPIC_PREFIX, TIP_TOPIC_PREFIX } from '../../../shared/help/setup'

const LABEL = 'block text-base font-semibold text-slate-800 dark:text-slate-100'
const HINT = 'text-base text-slate-600 dark:text-slate-300'

export function HelpNoteEditor({ draft }: { draft: NoteDraft }): React.ReactElement {
  const setup = useHelpStore(s => s.setup)
  const tips = useHelpStore(s => s.tips)
  const { setNoteDraft, openTopic } = useHelpStore.getState()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [moreOpen, setMoreOpen] = useState(!!(draft.why || draft.fits || draft.mistakes || draft.not || draft.related))
  const id = useId()
  const choices = targetChoices(setup)

  const put = (patch: Partial<NoteDraft>) => setNoteDraft({ ...draft, ...patch })
  const putStep = (i: number, patch: Partial<DraftStep>) => put({ steps: draft.steps.map((s, k) => (k === i ? { ...s, ...patch } : s)) })
  const asksCount = draft.asks.split('\n').filter(x => x.trim()).length
  // A template's own tip, changed here: an update keeps this wording and adds its new version beside it
  const fromTemplate = draft.id !== null && tips.some(t => t.id === draft.id && !t.own)

  async function save() {
    const r = noteFromDraft(draft)
    if (!r.ok) { setError(r.error); return }
    setError(null)
    setBusy(true)
    try {
      const before = draft.id === null ? null : tips.find(t => t.id === draft.id) ?? null
      const saved = await saveNote(draft.id, r.note, before)
      if (!saved) return
      setNoteDraft(null)
      if (saved.id !== undefined) openTopic(`${saved.own ? NOTE_TOPIC_PREFIX : TIP_TOPIC_PREFIX}${saved.id}`)
    } finally {
      setBusy(false)
    }
  }

  const field = (key: 'title' | 'body' | 'asks', label: string, hint: string, rows?: number) => (
    <div className="space-y-1">
      <label htmlFor={`${id}-${key}`} className={LABEL}>{label}</label>
      {rows ? (
        <textarea id={`${id}-${key}`} className="input w-full" rows={rows} value={draft[key]} onChange={e => put({ [key]: e.target.value })} aria-describedby={`${id}-${key}-hint`} />
      ) : (
        <input id={`${id}-${key}`} className="input w-full" style={{ minHeight: 44 }} value={draft[key]} maxLength={100} onChange={e => put({ [key]: e.target.value })} aria-describedby={`${id}-${key}-hint`} />
      )}
      <p id={`${id}-${key}-hint`} className={HINT}>{hint}</p>
    </div>
  )

  return (
    <form className="space-y-4" aria-labelledby={`${id}-heading`} onSubmit={e => { e.preventDefault(); void save() }}>
      <SecondaryButton size="compact" icon={<ArrowLeft className="w-4 h-4" />} onClick={() => setNoteDraft(null)}>Back to the answers</SecondaryButton>
      <div className="space-y-1">
        <h2 id={`${id}-heading`} className="text-xl font-semibold text-slate-900 dark:text-slate-50">{draft.id === null ? 'Write a help note' : fromTemplate ? 'Change this tip from your template' : 'Change this help note'}</h2>
        <p className={HINT}>Write it for the people who use this setup. It is saved with your records, found when someone types a question, and goes into the template file when you save your setup as one.</p>
        {fromTemplate && <p className={HINT} data-testid="tip-change-kept">Your wording is kept when the template is updated: if the template&apos;s own version of this tip changes, it is added beside yours.</p>}
      </div>

      {field('title', 'Title', 'What it is for, the way you would say it: ‘How we take a deposit’.')}
      {field('body', 'What it is', 'A sentence or two: what this is and when someone would do it.', 3)}
      {field('asks', 'Questions people would ask', `One per line, in their own words: ‘take a deposit’, ‘customer is paying half now’. ${asksCount < 3 ? 'Three or more help the search find it.' : 'Good: the search will find it these ways.'}`, 3)}

      <div className="space-y-1">
        <label htmlFor={`${id}-when`} className={LABEL}>When you would do this</label>
        <select id={`${id}-when`} className="input w-full" style={{ minHeight: 44 }} value={draft.when} onChange={e => put({ when: e.target.value as NoteDraft['when'] })}>
          <option value="">Whenever it comes up</option>
          {TIP_WHENS.map(w => <option key={w} value={w}>{TIP_WHEN_LABELS[w]}</option>)}
        </select>
      </div>

      <fieldset className="space-y-3">
        <legend className={LABEL}>Steps</legend>
        <p className={HINT}>Each step says what to do, what it is for and what happens next. Choose what it points at, and "Show me" will show it on the screen.</p>
        {draft.steps.map((s, i) => (
          <div key={i} className="rounded-lg border border-slate-300 dark:border-slate-600 p-3 space-y-2" role="group" aria-label={`Step ${i + 1}`}>
            <div className="flex items-center justify-between gap-2">
              <p className="text-base font-semibold text-slate-900 dark:text-slate-50">Step {i + 1}</p>
              {draft.steps.length > 1 && (
                <IconButton label={`Remove step ${i + 1}`} icon={<Trash2 className="w-4 h-4" />} onClick={() => put({ steps: draft.steps.filter((_, k) => k !== i) })} />
              )}
            </div>
            {([['do', 'What to do'], ['why', 'What it is for'], ['next', 'What happens next']] as const).map(([k, l]) => (
              <div key={k} className="space-y-1">
                <label htmlFor={`${id}-s${i}-${k}`} className={LABEL}>{l}</label>
                <input id={`${id}-s${i}-${k}`} className="input w-full" style={{ minHeight: 44 }} maxLength={300} value={s[k]} onChange={e => putStep(i, { [k]: e.target.value })} />
              </div>
            ))}
            <div className="space-y-1">
              <label htmlFor={`${id}-s${i}-target`} className={LABEL}>What it points at</label>
              <select id={`${id}-s${i}-target`} className="input w-full" style={{ minHeight: 44 }} value={s.target} onChange={e => putStep(i, { target: e.target.value })}>
                <option value="">Nothing on the screen</option>
                {choices.map(g => (
                  <optgroup key={g.group} label={g.group}>
                    {g.options.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
                  </optgroup>
                ))}
              </select>
            </div>
          </div>
        ))}
        <SecondaryButton size="compact" icon={<Plus className="w-4 h-4" />} disabled={draft.steps.length >= 15} onClick={() => put({ steps: [...draft.steps, { ...EMPTY_STEP }] })}>Add a step</SecondaryButton>
      </fieldset>

      <div className="space-y-3">
        <SecondaryButton size="compact" aria-expanded={moreOpen} onClick={() => setMoreOpen(o => !o)}>
          {moreOpen ? 'Hide the extra parts' : 'Add more for those who want it'}
        </SecondaryButton>
        {moreOpen && (
          <div className="space-y-3">
            <p className={HINT}>Each part shows as a heading under the note that people open when they want more. Leave any of them empty. One paragraph per line.</p>
            {(['why', 'fits', 'mistakes', 'not', 'related'] as const).map(k => (
              <div key={k} className="space-y-1">
                <label htmlFor={`${id}-${k}`} className={LABEL}>{SECTION_LABELS[k]}</label>
                <textarea id={`${id}-${k}`} className="input w-full" rows={2} value={draft[k]} onChange={e => put({ [k]: e.target.value })} />
              </div>
            ))}
          </div>
        )}
      </div>

      {error && <p role="alert" className="text-base font-semibold text-red-700 dark:text-red-300">{error}</p>}
      <div className="flex gap-2 flex-wrap">
        <PrimaryButton type="submit" disabled={busy}>Save the help note</PrimaryButton>
        <SecondaryButton onClick={() => setNoteDraft(null)}>Cancel</SecondaryButton>
      </div>
    </form>
  )
}
