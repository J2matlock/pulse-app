/**
 * "This setup", at the top of the help window: every list and what it holds,
 * its board, its deadline rules, its forms, the reports, checklists and
 * letters, the template's own tips and the help notes written here, all made
 * from the workspace itself. Each has "Take me there"; a note written here
 * can be changed or deleted (with Undo), a template's tip can be changed
 * (marked "Changed by you", which an update keeps), and "Write a help note
 * for this setup…" writes a new one.
 *
 * On a workspace with no lists yet it is a short "where to begin" path
 * instead: start a list, bring in a spreadsheet, or open a template file.
 */
import React, { useEffect, useId, useState } from 'react'
import { ChevronDown, ChevronRight, MapPin, MousePointer2, PenLine, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { useHelpStore, findTopic } from '../../stores/helpStore'
import { useVocab } from '../../hooks/useVocab'
import { NOTE_TOPIC_PREFIX, SETUP_PREFIX, TIP_TOPIC_PREFIX } from '../../../shared/help/setup'
import { TIP_WHENS, TIP_WHEN_LABELS, type HelpTopic } from '../../../shared/help/types'
import { IconButton, SecondaryButton } from '../ui/Button'
import { goToPlace } from './TopicView'
import { currentSession } from '../../utils/workspaceSession'
import { deleteNote } from './helpNotes'

const GROUPS: Array<{ prefix: string; title: string }> = [
  { prefix: TIP_TOPIC_PREFIX, title: 'Tips from your template' },
  { prefix: NOTE_TOPIC_PREFIX, title: 'Your help notes' },
  { prefix: `${SETUP_PREFIX}list:`, title: '{List:many}' },
  { prefix: `${SETUP_PREFIX}form:`, title: 'Forms' },
  { prefix: `${SETUP_PREFIX}board:`, title: 'Boards' },
  { prefix: `${SETUP_PREFIX}report:`, title: 'Reports' },
  { prefix: `${SETUP_PREFIX}checklist:`, title: 'Checklists' },
  { prefix: `${SETUP_PREFIX}letter:`, title: 'Letters' },
  { prefix: `${SETUP_PREFIX}bookkeeper:`, title: 'Files for your bookkeeper' },
  { prefix: `${SETUP_PREFIX}rule:`, title: 'Deadline rules' },
  { prefix: `${SETUP_PREFIX}calc:`, title: 'Calculated & summary columns' },
]

function sortGroupItems(prefix: string, items: HelpTopic[]): HelpTopic[] {
  if (prefix !== TIP_TOPIC_PREFIX) return items
  return items
    .map((item, idx) => ({
      item,
      idx,
      rank: item.when ? TIP_WHENS.indexOf(item.when) : TIP_WHENS.length,
    }))
    .sort((a, b) => (a.rank - b.rank) || (a.idx - b.idx))
    .map(entry => entry.item)
}

/** The first steps on a workspace with nothing in it: each a topic whose "Show me" walks through it */
export const BEGIN_TOPICS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'list-new', label: 'Start {a list} of your own' },
  { id: 'import-spreadsheet', label: 'Bring in a spreadsheet you already keep' },
  { id: 'start-template-file', label: 'Open a template file someone gave you' },
]

const LINK = 'hit-44 flex-1 text-left text-base text-blue-700 dark:text-blue-300 underline hover:no-underline rounded-lg focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500'

export function SetupSection({ startOpen }: { startOpen: boolean }): React.ReactElement {
  const { f, t } = useVocab(null)
  const headingId = useId()
  const topics = useHelpStore(s => s.runtimeTopics)
  const tips = useHelpStore(s => s.tips)
  const hasLists = useHelpStore(s => s.setup.lists.length > 0)
  const hasTips = topics.some(x => x.id.startsWith(TIP_TOPIC_PREFIX))
  const [open, setOpen] = useState(startOpen)
  const { openTopic, startGuide, editNote } = useHelpStore.getState()
  // The question box emptied again: This setup is what is shown first
  useEffect(() => { if (startOpen) setOpen(true) }, [startOpen])

  async function takeMeThere(topic: HelpTopic) {
    const active = currentSession()
    if (await goToPlace(topic.go) || !active()) return
    toast(topic.go.list ? `There's no ${t('list')} called "${topic.go.list}" in this setup any more.` : `Add ${t('record', { article: true })} first; its page is where this is.`)
  }
  const noteOf = (topicId: string) => tips.find(x => x.own && `${NOTE_TOPIC_PREFIX}${x.id}` === topicId)
  // A template's own tip can be changed here too (an update then keeps yours and adds its new version beside it)
  const tipOf = (topicId: string) => tips.find(x => !x.own && x.id !== undefined && `${TIP_TOPIC_PREFIX}${x.id}` === topicId)

  return (
    <section aria-labelledby={headingId} className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900">
      <h3 id={headingId} className="text-base font-semibold">
        <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
          className="min-h-11 w-full flex items-center gap-2 px-3 text-left text-slate-900 dark:text-slate-50 rounded-lg focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">
          {open ? <ChevronDown className="w-4 h-4" aria-hidden="true" /> : <ChevronRight className="w-4 h-4" aria-hidden="true" />}
          This setup
        </button>
      </h3>
      {open && !hasLists && (
        <div className="px-3 pb-3 space-y-3">
          <p className="text-base text-slate-700 dark:text-slate-200">Nothing is set up yet. Here is where to begin; each one shows you on the screen, step by step.</p>
          <ol className="list-decimal pl-6 space-y-1">
            {BEGIN_TOPICS.filter(b => findTopic(b.id)).map(b => (
              <li key={b.id}>
                <div className="flex items-center gap-2">
                  <button type="button" className={LINK} onClick={() => openTopic(b.id)}>{f(b.label)}</button>
                  <SecondaryButton size="compact" icon={<MousePointer2 className="w-4 h-4" />} aria-label={`Show me: ${f(b.label)}`} onClick={() => startGuide(b.id)}>
                    Show me
                  </SecondaryButton>
                </div>
              </li>
            ))}
          </ol>
          <p className="text-base text-slate-700 dark:text-slate-200">Or type any question above: if it needs something you haven&apos;t made yet, the answer shows you how to make that first.</p>
        </div>
      )}
      {open && hasLists && (
        <div className="px-3 pb-3 space-y-3">
          <p className="text-base text-slate-700 dark:text-slate-200">
            {hasTips
              ? `Start with the step-by-step guides from your setup below, or browse what your ${t('list', { many: true })} are set up to do.`
              : `What your ${t('list', { many: true })} are set up to do, read from the setup itself.`}
          </p>
          {GROUPS.map(g => {
            const items = sortGroupItems(g.prefix, topics.filter(x => x.id.startsWith(g.prefix)))
            if (items.length === 0) return null
            return (
              <div key={g.prefix} className="space-y-1">
                <h4 className="text-base font-semibold text-slate-700 dark:text-slate-200">{f(g.title)}</h4>
                <ul className="space-y-1">
                  {items.map(x => {
                    const note = noteOf(x.id)
                    const tip = tipOf(x.id)
                    const canShowGuide = (g.prefix === TIP_TOPIC_PREFIX || g.prefix === NOTE_TOPIC_PREFIX) && x.guide.length > 0
                    return (
                      <li key={x.id} className="flex items-center gap-2 flex-wrap">
                        <button type="button" onClick={() => openTopic(x.id)} className={LINK}>{f(x.title)}</button>
                        {x.when && (
                          <span className="text-base font-medium px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                            {TIP_WHEN_LABELS[x.when]}
                          </span>
                        )}
                        {tip?.changed && <span className="text-base text-slate-600 dark:text-slate-300" data-testid="tip-changed">Changed by you</span>}
                        {tip && <IconButton label={`Change the tip ${x.title}`} icon={<PenLine className="w-4 h-4" />} onClick={() => editNote(tip)} />}
                        {canShowGuide && (
                          <SecondaryButton size="compact" icon={<MousePointer2 className="w-4 h-4" />} aria-label={`Show me: ${f(x.title)}`} onClick={() => startGuide(x.id)}>
                            Show me
                          </SecondaryButton>
                        )}
                        {note ? (
                          <>
                            <IconButton label={`Change the help note ${x.title}`} icon={<PenLine className="w-4 h-4" />} onClick={() => editNote(note)} />
                            <IconButton label={`Delete the help note ${x.title}`} icon={<Trash2 className="w-4 h-4" />} onClick={() => void deleteNote(note)} />
                          </>
                        ) : (
                          <SecondaryButton size="compact" icon={<MapPin className="w-4 h-4" />} aria-label={`Take me there: ${f(x.title)}`} onClick={() => takeMeThere(x)}>
                            Take me there
                          </SecondaryButton>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </div>
            )
          })}
          <div className="border-t border-slate-200 dark:border-slate-700 pt-3 space-y-1">
            <SecondaryButton className="max-w-full" icon={<PenLine className="w-4 h-4" />} onClick={() => editNote()}>Write a help note for this setup…</SecondaryButton>
            <p className="text-base text-slate-600 dark:text-slate-300">Your own how-to for the people who use this setup, like ‘How we take a deposit’. It goes into the template file when you save your setup as one.</p>
          </div>
        </div>
      )}
    </section>
  )
}
