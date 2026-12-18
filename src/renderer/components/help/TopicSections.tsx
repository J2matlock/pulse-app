/**
 * A topic's deeper sections, under its short version: "Why you would use
 * this", "How it fits with the rest", "The options, one by one", "Examples",
 * "Common mistakes and how to undo them", "What it does not do" and
 * "Related things you can ask". Only the ones the topic has; closed to
 * start with, one open at a time. "Explain these options" and a search hit
 * inside a section open that one; otherwise the kind the person opens most
 * often starts open. Each heading is a button (Enter or Space opens it; the
 * up and down arrows move between headings), and its part is a region named
 * by the heading.
 */
import React, { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useVocab } from '../../hooks/useVocab'
import { useHelpStore, findTopic, habitSection } from '../../stores/helpStore'
import { modHelp } from '../../utils/keys'
import { SECTION_LABELS, topicSectionKinds, type HelpTopic, type SectionKind } from '../../../shared/help/types'
import { SecondaryButton } from '../ui/Button'

const LINK = 'hit-44 text-left text-base text-blue-700 dark:text-blue-300 underline hover:no-underline rounded-lg focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500'

export function TopicSections({ topic, initial }: { topic: HelpTopic; initial: SectionKind | null }): React.ReactElement | null {
  const kinds = topicSectionKinds(topic)
  const start = initial && kinds.includes(initial) ? initial : habitSection(useHelpStore.getState().sectionOpens, kinds)
  const [open, setOpen] = useState<SectionKind | null>(start)
  const refs = useRef<Partial<Record<SectionKind, HTMLElement | null>>>({})

  // A different topic, or the same one asked for at another section: start again there
  useEffect(() => {
    setOpen(start)
    if (initial && start === initial) {
      const section = refs.current[initial]
      section?.querySelector('button')?.focus({ preventScroll: true })
      section?.scrollIntoView?.({ block: 'start' })
    }
  }, [topic.id, initial, start])

  if (kinds.length === 0) return null

  function toggle(kind: SectionKind) {
    if (open === kind) { setOpen(null); return }
    setOpen(kind)
    useHelpStore.getState().noteSectionOpened(kind)
  }

  function onHeadingKey(e: React.KeyboardEvent, i: number) {
    const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? kinds.length - 1 : null
    if (to === null || to < 0 || to >= kinds.length) return
    e.preventDefault()
    refs.current[kinds[to]!]?.querySelector('button')?.focus()
  }

  return (
    <div className="border-t border-slate-200 dark:border-slate-700 pt-3 space-y-1" data-topic-sections="">
      {kinds.map((kind, i) => {
        const id = `help-section-${topic.id}-${kind}`.replace(/[^a-zA-Z0-9_-]/g, '-')
        const isOpen = open === kind
        return (
          <section key={kind} ref={el => { refs.current[kind] = el }} className="rounded-lg border border-slate-200 dark:border-slate-700">
            <h3 className="text-base font-semibold">
              <button type="button" id={`${id}-h`} aria-expanded={isOpen} aria-controls={id} data-section={kind}
                onClick={() => toggle(kind)} onKeyDown={e => onHeadingKey(e, i)}
                className="min-h-11 w-full flex items-center gap-2 px-3 text-left text-slate-900 dark:text-slate-50 rounded-lg focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-blue-500">
                {isOpen ? <ChevronDown className="w-4 h-4 shrink-0" aria-hidden="true" /> : <ChevronRight className="w-4 h-4 shrink-0" aria-hidden="true" />}
                {SECTION_LABELS[kind]}
              </button>
            </h3>
            <div id={id} role="region" aria-labelledby={`${id}-h`} hidden={!isOpen} className="px-3 pb-3 space-y-3">
              {isOpen && <SectionBody topic={topic} kind={kind} />}
            </div>
          </section>
        )
      })}
    </div>
  )
}

function SectionBody({ topic, kind }: { topic: HelpTopic; kind: SectionKind }): React.ReactElement {
  const { f } = useVocab(null)
  const { openTopic, startGuide, ask } = useHelpStore.getState()
  const s = topic.sections ?? {}
  const paras = (xs: string[] | undefined) => (xs ?? []).map((x, i) => (
    <p key={i} className="text-base leading-relaxed text-slate-800 dark:text-slate-100">{modHelp(f(x))}</p>
  ))
  switch (kind) {
    case 'why': return <>{paras(s.why)}</>
    case 'fits': return <>{paras(s.fits)}</>
    case 'mistakes': return <>{paras(s.mistakes)}</>
    case 'not': return <>{paras(s.not)}</>
    case 'options': return (
      <dl className="space-y-3">
        {(s.options ?? []).map(o => (
          <div key={o.label} className="space-y-1">
            <dt className="text-base font-semibold text-slate-900 dark:text-slate-50">{f(o.label)}</dt>
            <dd className="text-base text-slate-800 dark:text-slate-100">{modHelp(f(o.does))}</dd>
            <dd className="text-base text-slate-700 dark:text-slate-200"><span className="font-semibold">When you&apos;d want it: </span>{f(o.when)}</dd>
            {o.elsewhere && <dd className="text-base text-slate-700 dark:text-slate-200"><span className="font-semibold">Elsewhere: </span>{f(o.elsewhere)}</dd>}
            {o.not && <dd className="text-base text-slate-700 dark:text-slate-200"><span className="font-semibold">What it doesn&apos;t do: </span>{f(o.not)}</dd>}
          </div>
        ))}
      </dl>
    )
    case 'examples': return (
      <>
        {(s.examples ?? []).map(r => (
          <div key={r.goal} className="rounded-lg border border-slate-200 dark:border-slate-700 p-3 space-y-2">
            <h4 className="text-base font-semibold text-slate-900 dark:text-slate-50">{f(r.goal)}</h4>
            {r.steps.length > 0 && (
              <ol className="list-decimal pl-6 space-y-1 text-base text-slate-800 dark:text-slate-100">
                {r.steps.map((x, i) => <li key={i}>{f(x)}</li>)}
              </ol>
            )}
            <div className="rounded-lg bg-slate-100 dark:bg-slate-800 px-3 py-2">
              <p className="text-base font-semibold text-slate-900 dark:text-slate-50">For example</p>
              {r.example.map((e, i) => <p key={i} className="text-base text-slate-800 dark:text-slate-100">{f(e)}</p>)}
            </div>
            {r.tryTopic && (
              <SecondaryButton size="compact" onClick={() => startGuide(r.tryTopic!)}>Try it on a real column</SecondaryButton>
            )}
          </div>
        ))}
      </>
    )
    case 'related': return (
      <ul className="space-y-1" aria-label={SECTION_LABELS.related}>
        {(topic.related ?? []).map(id => {
          const r = findTopic(id)
          return r ? (
            <li key={id}><button type="button" className={LINK} onClick={() => openTopic(id)}>{f(r.title)}</button></li>
          ) : null
        })}
        {(s.related ?? []).map(q => (
          <li key={q}><button type="button" className={LINK} onClick={() => ask(f(q))}>{f(q)}</button></li>
        ))}
      </ul>
    )
  }
}
