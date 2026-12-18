/**
 * The help box's search as the renderer uses it: the topics (with the old
 * FAQ's questions folded in as extra words), this setup's own topics and its
 * template's tips, the workspace's words and the screen the person is on.
 */
import { useMemo } from 'react'
import { CATALOG_TOPICS, catalogTopic } from '../../../shared/help/catalog'
import { HELP_TOPICS, helpTopic } from '../../../shared/help/topics'
import { buildIndex, type HelpIndex } from '../../../shared/help/rank'
import { isReadyMade, rankHelp, topicDocs, workspaceWords } from '../../../shared/help/search'
import type { HelpScreen, HelpTopic, SectionKind } from '../../../shared/help/types'
import { fillVocab, GENERIC_VOCAB } from '../../../shared/vocab'
import { FAQ_ITEMS } from '../../views/help/faqData'
import { FAQ_TOPIC } from '../../views/help/faqFold'
import { useHelpStore } from '../../stores/helpStore'
import { useVocab } from '../../hooks/useVocab'
import { useHereScreen } from './findTarget'

/**
 * A search answer; `section` when the question was found in one of its sections, which then opens;
 * `readyMade` for a ready-made setup, listed apart after the how-to answers
 */
export interface HelpHit { topic: HelpTopic; score: number; section?: SectionKind; readyMade?: true }

/** Count answers separately from the ready-made setups shown below them. */
export function searchSpeech(hits: readonly HelpHit[]): string {
  if (!hits.length) return "I couldn't match that question. Try fewer words or choose a common step below."
  const count = hits.filter(h => !h.readyMade).length
  if (!count) return 'I found ready-made setups. For instructions, try asking about one task at a time.'
  return count === 1 ? 'I found one answer. Open it to read more.' : `I found ${count} answers. The closest match comes first.`
}

/** Each topic's FAQ entries, by topic id */
export function faqFor(topicId: string): typeof FAQ_ITEMS {
  return FAQ_ITEMS.filter(i => FAQ_TOPIC[i.id] === topicId)
}

const indices = new WeakMap<readonly HelpTopic[], HelpIndex>()

/** The built-in topics (with the FAQ's questions as extra words) and this setup's own, in one index */
export function helpIndex(runtime: readonly HelpTopic[]): HelpIndex {
  // Once a lock discards the workspace topics, the index must be collectible too.
  const cached = indices.get(runtime)
  if (cached) return cached
  const docs = topicDocs(HELP_TOPICS).map(d => {
    const faq = faqFor(d.id)
    if (faq.length === 0) return d
    const extra = faq.flatMap(i => [i.question, ...(i.keywords ?? [])]).map(w => fillVocab(w, GENERIC_VOCAB))
    return { ...d, words: [...(d.words ?? []), ...extra] }
  })
  const index = buildIndex([...topicDocs(runtime), ...docs, ...topicDocs(CATALOG_TOPICS)])
  indices.set(runtime, index)
  return index
}

/** Ranked answers to a question, in the workspace's words, nudged by the screen the person is on; ready-made setups come last */
export function useHelpResults(query: string, limit = 8): HelpHit[] {
  const runtime = useHelpStore(s => s.runtimeTopics)
  const { v } = useVocab(null)
  const screen = useHereScreen()
  return useMemo(() => {
    if (!query.trim()) return []
    const byId = new Map(runtime.map(t => [t.id, t]))
    return rankHelp(helpIndex(runtime), query, { screen, words: workspaceWords(v), limit })
      .flatMap((h): HelpHit[] => {
        const topic = byId.get(h.id) ?? catalogTopic(h.id) ?? helpTopic(h.id)
        if (!topic) return []
        return [{ topic, score: h.score, ...(h.section ? { section: h.section } : {}), ...(isReadyMade(h.id) ? { readyMade: true as const } : {}) }]
      })
  }, [query, runtime, screen, v, limit])
}

/** Topics most likely wanted on this screen, before anything is typed */
export function topicsForScreen(screen: HelpScreen | null, limit = 6): HelpTopic[] {
  if (!screen) return []
  return HELP_TOPICS.filter(t => t.screens?.includes(screen)).slice(0, limit)
}
