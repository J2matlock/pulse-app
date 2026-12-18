/**
 * The question box and its answers, as you type. Used in the help window and
 * on the Help page, so there is one place to ask.
 */
import React, { useId, useRef } from 'react'
import { Search } from 'lucide-react'
import { useVocab } from '../../hooks/useVocab'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { isOn } from '../../../shared/features'
import { HELP_AREA_LABELS, SECTION_LABELS, type SectionKind } from '../../../shared/help/types'
import { useHelpResults, searchSpeech } from './helpSearch'
import { NOTE_TOPIC_PREFIX, TIP_TOPIC_PREFIX } from '../../../shared/help/setup'

interface Props {
  query: string
  onQuery: (q: string) => void
  /** With the section the question was found in, when it was found in one */
  onPick: (topicId: string, section?: SectionKind) => void
  autoFocus?: boolean
  /** Only one question box announces results when both are open. */
  announce?: boolean
  /** Shown under the box before anything is typed */
  children?: React.ReactNode
}

const EMPTY_SUGGESTIONS: ReadonlyArray<{ label: string; topicId: string }> = [
  { label: 'What to do first', topicId: 'start-what-first' },
  { label: 'Add a column', topicId: 'col-add' },
  { label: 'Import a spreadsheet', topicId: 'import-spreadsheet' },
  { label: 'Add a deadline reminder', topicId: 'dl-add-rule' },
  { label: 'Link two {list:many}', topicId: 'link-setup' },
]

export function HelpAsk({ query, onQuery, onPick, autoFocus, announce = true, children }: Props): React.ReactElement {
  const { f } = useVocab(null)
  const features = useWorkspaceStore(s => s.features)
  const hits = useHelpResults(query)
  const listRef = useRef<HTMLDivElement>(null)
  const inputId = useId()
  const searching = query.trim().length > 0
  const answers = hits.filter(h => !h.readyMade)
  const readyMade = hits.filter(h => h.readyMade)

  return (
    <div className="space-y-3 [overflow-wrap:anywhere]">
      <label htmlFor={inputId} className="block text-base font-semibold text-slate-800 dark:text-slate-100">
        What do you want to do?
      </label>
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500 dark:text-slate-400 pointer-events-none" aria-hidden="true" />
        <input
          id={inputId}
          type="search"
          // The box is how help is used: ready to type as soon as it opens
          autoFocus={autoFocus}
          className="input w-full pl-8"
          placeholder="Type a question in your own words…"
          value={query}
          onChange={e => onQuery(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'ArrowDown') {
              const first = listRef.current?.querySelector<HTMLElement>('button')
              if (first) { e.preventDefault(); first.focus() }
            } else if (e.key === 'Enter' && hits[0]) {
              e.preventDefault()
              onPick(hits[0].topic.id, hits[0].section)
            }
          }}
          aria-describedby={`${inputId}-hint`}
          style={{ minHeight: 44 }}
        />
      </div>
      <p id={`${inputId}-hint`} className="text-base text-slate-600 dark:text-slate-300">
        For example: &ldquo;add a phone number column&rdquo; or &ldquo;remind me before a licence runs out&rdquo;.
      </p>

      {announce && <span aria-live="polite" aria-atomic="true" className="sr-only">{searching && hits.length > 0 ? searchSpeech(hits) : ''}</span>}

      {searching && hits.length === 0 && (
        <div className="space-y-2">
          <p className="text-base text-slate-700 dark:text-slate-200" role={announce ? 'status' : undefined}>
            Nothing matches yet. Try other words, or start with one of these common steps:
          </p>
          <div className="flex flex-wrap gap-2" data-testid="help-empty-suggestions">
            {EMPTY_SUGGESTIONS.map(s => (
              <button
                key={s.topicId}
                type="button"
                onClick={() => onPick(s.topicId)}
                className="min-h-11 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-base font-medium text-blue-700 dark:text-blue-300 hover:bg-slate-50 dark:hover:bg-slate-700 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500"
              >
                {f(s.label)}
              </button>
            ))}
          </div>
        </div>
      )}

      {hits.length > 0 && (
        <div ref={listRef} className="space-y-3"
          onKeyDown={e => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
            const buttons = Array.from(listRef.current?.querySelectorAll<HTMLElement>('button') ?? [])
            const i = buttons.indexOf(document.activeElement as HTMLElement)
            const nextI = e.key === 'ArrowDown' ? Math.min(buttons.length - 1, i + 1) : i - 1
            e.preventDefault()
            if (nextI < 0) document.getElementById(inputId)?.focus()
            else buttons[nextI]?.focus()
          }}>
          {answers.length > 0 && <ul className="space-y-2" aria-label="Answers, best first">
          {answers.map((h, i) => {
            const t = h.topic
            const off = t.feature && !isOn(features, t.feature)
            return (
              <li key={t.id}>
                <button type="button" onClick={() => onPick(t.id, h.section)} data-help-topic={t.id}
                  className={`min-h-11 w-full text-left rounded-lg border px-3 py-2 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500 ${i === 0
                    ? 'border-blue-400 dark:border-blue-500 bg-blue-50 dark:bg-slate-800 hover:bg-blue-100 dark:hover:bg-slate-700'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800'}`}
                  >
                  {i === 0 && <span className="block text-base font-semibold text-blue-800 dark:text-blue-200">Best match</span>}
                  <span className="block text-base font-semibold text-slate-900 dark:text-slate-50">{f(t.title)}</span>
                  {i === 0 && <span className="block text-base text-slate-700 dark:text-slate-200">{f(t.intro)}</span>}
                  <span className="block text-base text-slate-600 dark:text-slate-300">
                    {t.id.startsWith(TIP_TOPIC_PREFIX) ? 'From your template' : t.id.startsWith(NOTE_TOPIC_PREFIX) ? 'Your help note' : f(HELP_AREA_LABELS[t.area])}{off ? ' · switched off now' : ''}
                    {h.section ? ` · found in "${SECTION_LABELS[h.section]}"` : ''}
                  </span>
                </button>
              </li>
            )
          })}
          </ul>}
          {readyMade.length > 0 && (
            // Ready-made setups sit apart, after how to do it yourself
            <section aria-labelledby={`${inputId}-ready`} className="space-y-2">
              <h3 id={`${inputId}-ready`} className="text-base font-semibold text-slate-800 dark:text-slate-100">Ready-made setups</h3>
              <ul className="space-y-2">
                {readyMade.map(h => (
                  <li key={h.topic.id}>
                    <button type="button" onClick={() => onPick(h.topic.id)} data-help-topic={h.topic.id}
                      className="min-h-11 w-full text-left rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 px-3 py-2 focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">
                      <span className="block text-base font-semibold text-slate-900 dark:text-slate-50">{f(h.topic.title)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {!searching && children}
    </div>
  )
}
