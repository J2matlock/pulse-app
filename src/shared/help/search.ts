/**
 * Topics (built-in, and this setup's runtime ones) as the ranker sees them. Topics are
 * indexed in the general words ("record", "list", "note"); a question in the
 * workspace's own words ("customer", "caseload") is mapped back to them, so
 * the index is the same for every workspace.
 */
import { GENERIC_VOCAB, fillVocab, type Vocab, type VocabKey } from '../vocab'
import { wordRules, type PhraseRule, type RankDoc } from './rank'
import { SECTION_KINDS, sectionText, type HelpTopic, type SectionKind, type TopicSections } from './types'

/** Topic text in the general words */
const general = (text: string): string => fillVocab(text, GENERIC_VOCAB)

export function topicDocs(topics: readonly HelpTopic[]): RankDoc[] {
  return topics.map(t => ({
    id: t.id,
    title: general(t.title),
    asks: t.asks.map(general),
    words: (t.words ?? []).map(general),
    intro: general(t.intro),
    ...(t.sections ? { sections: sectionDocs(t.sections) } : {}),
    screens: t.screens,
  }))
}

/** Each section's text in the general words, for the ranker */
function sectionDocs(s: TopicSections): Partial<Record<SectionKind, string>> {
  const out: Partial<Record<SectionKind, string>> = {}
  for (const kind of SECTION_KINDS) {
    const text = sectionText(s, kind).filter(Boolean).join(' ')
    if (text.trim()) out[kind] = general(text)
  }
  return out
}

/** The workspace's words → the general ones ("case note" → "note", "clients" → "record") */
export function workspaceWords(vocab: Vocab): PhraseRule[] {
  const pairs: Array<[string, string]> = []
  for (const key of Object.keys(GENERIC_VOCAB) as VocabKey[]) {
    const mine = vocab[key]
    const gen = GENERIC_VOCAB[key]
    // The general word's own spelling after stemming is what topics hold
    for (const w of [mine.one, mine.many]) if (w && w.toLowerCase() !== gen.one && w.toLowerCase() !== gen.many) pairs.push([w, gen.one])
  }
  return wordRules(pairs)
}
